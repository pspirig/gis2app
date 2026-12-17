"""
prossecing_unsafepoints.py – Counting-Algorithmus 1: Unsafe Points entlang der Wege

Für jeden Weg, der gematcht ist UND einen kürzesten Weg hat, wird gezählt,
wie viele Unsafe Points innerhalb von BUFFER_M Metern liegen – einmal entlang
des tatsächlichen (gematchten) Wegs, einmal entlang des kürzesten Wegs.

Welche Unsafe Points zählen (Entscheid siehe «Vorgehen bei der Analyse»):
  - ONLY_BEFORE_TRACK:  nur Punkte, die VOR dem Start des Wegs gemeldet wurden.
                        Die Person konnte nur diese «kennen». Zeitlich sauber.
  - EXCLUDE_SAME_TRACK: Punkte, die während DESSELBEN Wegs gemeldet wurden,
                        werden nicht gezählt. Sie liegen per Definition auf dem
                        tatsächlichen Weg und würden dessen Zählung künstlich erhöhen.
                        Sie werden aber separat ausgewiesen (Spalte in der CSV).
  Punkte ohne Zeitstempel werden bei ONLY_BEFORE_TRACK nicht gezählt.

Weil der tatsächliche Weg meist länger ist, erfasst sein Buffer schon rein
zufällig mehr Punkte. Darum wird die Dichte (Punkte pro km) verwendet.

Ablauf:
  1. Unsafe Points aus der Datenbank lesen (-> EPSG:2056), mit Zeit und track_id
  2. Gematchte und kürzeste Wege mit Startzeit aus der Datenbank lesen (-> EPSG:2056)
  3. Beide Wege mit BUFFER_M puffern
  4. Punkte im Buffer finden (Spatial Join), Filter anwenden, zählen
     (jeder Punkt max. 1x pro Weg)
  5. Pro Weg: Punkte pro km in routeanalysis schreiben (UPDATE der Zeile,
     die shortest_path.py angelegt hat)
  6. Über alle Wege: Kennzahlen und Wilcoxon-Test in eine CSV schreiben,
     dazu eine CSV mit den Werten pro Weg

Das Skript rechnet immer ALLE Wege neu – die Unsafe Points werden mit der
Zeit mehr. Es kann also beliebig oft ausgeführt werden.

Eingabe:  Datenbank (unsafe_point, matched_track, shortest_path, actual_track)
Ausgabe:  routeanalysis.unsafepoint_exposure_*,
          results_unsafepoints_summary.csv, results_unsafepoints_per_track.csv

Funktionen:
  load_unsafe_points()                 Unsafe Points mit Zeit und track_id aus der DB lesen
  load_routes()                        Gematchte und kürzeste Wege mit Startzeit lesen
  apply_filters(joined)                Entscheidet, welche Punkte gezählt werden
  count_in_buffer(routes, points)      Anzahl und Punkte pro km im Buffer, pro Weg
  compute_exposure()                   Dichte für beide Wege und Differenz, pro Weg
  save_to_db(result)                   Werte pro Weg in routeanalysis schreiben
  wilcoxon_test(diff)                  Gepaarter Wilcoxon-Test auf die Differenzen
  summarize(result, n_points_total)    Kennzahlen über alle Wege als Tabelle
  main()                               Ganzer Ablauf

Starten (im Ordner processing/):
    python prossecing_unsafepoints.py
"""
import os
import sys
from datetime import datetime

import geopandas as gpd
import pandas as pd
from scipy.stats import wilcoxon

# db.py aus dem Backend wiederverwenden (Login-Daten nur an einer Stelle)
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)          # Projektordner gis2app/
sys.path.insert(0, ROOT)              # damit «backend» gefunden wird, egal wie gestartet
from backend.db import read_sql, execute

# ------- Einstellungen -------

SCHEMA = "gta26_g1"
CRS_METRIC = "EPSG:2056"   # LV95, Meter
BUFFER_M = 50              # m: Abstand Weg -> Unsafe Point
MIN_TRACKS_FOR_TEST = 10   # ab so vielen Wegen wird der Wilcoxon-Test gerechnet

ONLY_BEFORE_TRACK = True   # nur Punkte zählen, die vor dem Start des Wegs gemeldet wurden
EXCLUDE_SAME_TRACK = True  # Punkte, die während desselben Wegs gemeldet wurden, nicht zählen

SUMMARY_CSV = os.path.join(HERE, "results_unsafepoints_summary.csv")
PER_TRACK_CSV = os.path.join(HERE, "results_unsafepoints_per_track.csv")


# ------- Daten laden -------

def load_unsafe_points():
    """Liest alle Unsafe Points mit Zeitstempel und track_id (Punkte, EPSG:2056).
    track_id heisst hier report_track_id, damit sie beim Spatial Join nicht
    mit der track_id des Wegs verwechselt wird."""
    query = f"""
        SELECT unsafe_point_id,
               track_id  AS report_track_id,
               timestamp AS reported_at,
               ST_AsText(ST_Transform(ST_SetSRID(geometry, 4326), 2056)) AS wkt
        FROM {SCHEMA}.unsafe_point
        WHERE geometry IS NOT NULL
    """
    df = read_sql(query)
    df["reported_at"] = pd.to_datetime(df["reported_at"], utc=True)
    return gpd.GeoDataFrame(
        df.drop(columns="wkt"), geometry=gpd.GeoSeries.from_wkt(df["wkt"]), crs=CRS_METRIC
    )


def load_routes():
    """Liest pro Weg den gematchten und den kürzesten Weg (beide in EPSG:2056)
    sowie die Startzeit des Wegs. Nur Wege, für die beides existiert (INNER JOIN).
    ST_SetSRID, weil die Spalten den allgemeinen Typ geometry haben.
    Die App speichert immer 4326."""
    query = f"""
        SELECT m.track_id,
               a.start_time,
               ST_AsText(ST_Transform(ST_SetSRID(m.geometry, 4326), 2056)) AS matched_wkt,
               ST_AsText(ST_Transform(ST_SetSRID(s.geometry, 4326), 2056)) AS shortest_wkt
        FROM {SCHEMA}.matched_track m
        JOIN {SCHEMA}.shortest_path s ON s.track_id = m.track_id
        JOIN {SCHEMA}.actual_track a ON a.track_id = m.track_id
        WHERE m.geometry IS NOT NULL AND s.geometry IS NOT NULL
        ORDER BY m.track_id
    """
    df = read_sql(query)
    df["start_time"] = pd.to_datetime(df["start_time"], utc=True)
    cols = ["track_id", "start_time"]
    matched = gpd.GeoDataFrame(
        df[cols], geometry=gpd.GeoSeries.from_wkt(df["matched_wkt"]), crs=CRS_METRIC
    )
    shortest = gpd.GeoDataFrame(
        df[cols], geometry=gpd.GeoSeries.from_wkt(df["shortest_wkt"]), crs=CRS_METRIC
    )
    return matched, shortest


# ------- Filter: welche Punkte zählen -------

def apply_filters(joined):
    """Bekommt alle Paare (Punkt im Buffer eines Wegs) und gibt zurück:
      - counted:    Paare, die gezählt werden
      - same_track: Paare, bei denen der Punkt während desselben Wegs gemeldet wurde
    Spalten: track_id, start_time, unsafe_point_id, report_track_id, reported_at."""
    # Meldung ohne Weg (report_track_id leer) ist nie «derselbe Weg»
    same = (joined["report_track_id"] == joined["track_id"]).fillna(False).astype(bool)
    keep = pd.Series(True, index=joined.index)

    if EXCLUDE_SAME_TRACK:
        keep &= ~same
    if ONLY_BEFORE_TRACK:
        # Punkte ohne Zeitstempel: unbekannt, wann gemeldet -> nicht zählen
        keep &= joined["reported_at"].notna() & (joined["reported_at"] < joined["start_time"])

    return joined[keep], joined[same]


# ------- Zählen -------

def count_in_buffer(routes, points):
    """Gibt pro Weg zurück: Anzahl gezählter Punkte, Punkte pro km und
    Anzahl Punkte desselben Wegs im Buffer (DataFrame, Index = track_id).

    Der Buffer ist EINE Fläche pro Weg: Liegt ein Punkt nahe an zwei Stellen
    des Wegs, wird er trotzdem nur einmal gezählt.
    """
    buffers = routes[["track_id", "start_time"]].copy()
    buffers["length_m"] = routes.geometry.length
    buffers = gpd.GeoDataFrame(buffers, geometry=routes.geometry.buffer(BUFFER_M), crs=CRS_METRIC)

    joined = gpd.sjoin(points, buffers[["track_id", "start_time", "geometry"]],
                       how="inner", predicate="within")
    counted, same_track = apply_filters(joined)

    n = buffers["track_id"].map(counted.groupby("track_id").size()).fillna(0)
    n_same = buffers["track_id"].map(same_track.groupby("track_id").size()).fillna(0)
    return pd.DataFrame({
        "count": n.values.astype(int),
        "per_km": (n / (buffers["length_m"] / 1000)).values,
        "same_track": n_same.values.astype(int),
        "length_m": buffers["length_m"].values,
    }, index=buffers["track_id"])


def compute_exposure():
    """Unsafe Points pro km für den tatsächlichen und den kürzesten Weg, pro track_id."""
    points = load_unsafe_points()
    matched, shortest = load_routes()

    # Wege ohne Länge (defekte Geometrie) auslassen -> sonst Division durch 0
    ok = (matched.geometry.length > 0) & (shortest.geometry.length > 0)
    matched, shortest = matched[ok], shortest[ok]

    a = count_in_buffer(matched, points)
    s = count_in_buffer(shortest, points)
    result = pd.DataFrame({
        "actual": a["per_km"],
        "shortest": s["per_km"],
        "count_actual": a["count"],
        "count_shortest": s["count"],
        "length_actual_m": a["length_m"].round(1),
        "length_shortest_m": s["length_m"].round(1),
        # während des Wegs selbst gemeldet (nicht gezählt, nur zur Info)
        "same_track_points": a["same_track"],
    })
    # < 0 heisst: der gelaufene Weg führt an weniger Unsafe Points pro km vorbei
    result["diff"] = result["actual"] - result["shortest"]
    result.index.name = "track_id"
    return result.reset_index(), len(points)


# ------- Pro Weg: in die Datenbank -------

def save_to_db(result):
    """Schreibt die Unsafe-Point-Exposure (Punkte pro km) in routeanalysis.
    Die Zeile pro Weg existiert schon (angelegt von shortest_path.py),
    hier werden nur die drei Unsafe-Point-Spalten ergänzt."""
    for row in result.itertuples(index=False):
        execute(
            f"""
            UPDATE {SCHEMA}.routeanalysis
            SET unsafepoint_exposure_actual   = %(actual)s,
                unsafepoint_exposure_shortest = %(shortest)s,
                unsafepoint_exposure_diff     = %(diff)s
            WHERE track_id = %(track_id)s
            """,
            {
                "track_id": int(row.track_id),
                "actual": round(float(row.actual), 3),
                "shortest": round(float(row.shortest), 3),
                "diff": round(float(row.diff), 3),
            },
        )


# ------- Über alle Wege: Kennzahlen in die CSV -------

def wilcoxon_test(diff):
    """Gepaarter Wilcoxon-Vorzeichen-Rang-Test auf die Differenzen.
    H0: Kein Unterschied zwischen tatsächlichem und kürzestem Weg.
    Gibt (Statistik, p-Wert, Bemerkung) zurück."""
    if len(diff) < MIN_TRACKS_FOR_TEST:
        return None, None, f"zu wenige Wege für den Test (< {MIN_TRACKS_FOR_TEST})"
    if (diff == 0).all():
        return None, None, "alle Differenzen sind 0"
    stat, p = wilcoxon(diff)  # Differenzen = 0 werden ausgelassen (Standard)
    return float(stat), float(p), ""


def summarize(result, n_points_total):
    """Kennzahlen über alle Wege als Tabelle (Spalten: kennzahl, wert)."""
    stat, p, note = wilcoxon_test(result["diff"])
    rows = [
        ("berechnet_am", datetime.now().strftime("%Y-%m-%d %H:%M")),
        ("buffer_m", BUFFER_M),
        ("nur_punkte_vor_dem_weg", ONLY_BEFORE_TRACK),
        ("punkte_desselben_wegs_ausgeschlossen", EXCLUDE_SAME_TRACK),
        ("anzahl_unsafe_points_total", n_points_total),
        ("anzahl_wege", len(result)),
        ("anzahl_wege_ohne_gezaehlte_punkte",
         int(((result["count_actual"] == 0) & (result["count_shortest"] == 0)).sum())),
        ("anzahl_punkte_waehrend_eigenem_weg", int(result["same_track_points"].sum())),
    ]
    for col in ["actual", "shortest", "diff"]:
        rows.append((f"mittelwert_{col}_pro_km", round(result[col].mean(), 3)))
        rows.append((f"median_{col}_pro_km", round(result[col].median(), 3)))
    rows += [
        ("anteil_wege_diff_positiv", round((result["diff"] > 0).mean(), 3)),
        ("anteil_wege_diff_null", round((result["diff"] == 0).mean(), 3)),
        ("anteil_wege_diff_negativ", round((result["diff"] < 0).mean(), 3)),
        ("wilcoxon_statistik", stat),
        ("wilcoxon_p_wert", p),
        ("bemerkung", note),
    ]
    return pd.DataFrame(rows, columns=["kennzahl", "wert"])


# ------- Ablauf -------

def main():
    """Ganzer Ablauf: zählen, in die Datenbank schreiben, Kennzahlen in die CSV."""
    result, n_points_total = compute_exposure()
    if result.empty:
        print("Keine Wege mit gematchtem UND kürzestem Weg gefunden.")
        return

    save_to_db(result)
    print(f"routeanalysis aktualisiert: {len(result)} Wege")

    result.round(3).to_csv(PER_TRACK_CSV, index=False)
    summary = summarize(result, n_points_total)
    summary.to_csv(SUMMARY_CSV, index=False)
    print(summary.to_string(index=False))
    print(f"Gespeichert: {SUMMARY_CSV}")
    print(f"Gespeichert: {PER_TRACK_CSV}")


if __name__ == "__main__":
    main()