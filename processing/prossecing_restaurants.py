"""
prossecing_restaurants.py – Counting-Algorithmus 2: Restaurants entlang der Wege

Für jeden Weg, der gematcht ist UND einen kürzesten Weg hat, wird gezählt,
wie viele Gastwirtschaftsbetriebe innerhalb von BUFFER_M Metern liegen –
einmal entlang des tatsächlichen (gematchten) Wegs, einmal entlang des
kürzesten Wegs.

Weil der tatsächliche Weg meist länger ist, erfasst sein Buffer schon rein
zufällig mehr Betriebe. Darum wird die Dichte (Betriebe pro km) verwendet.

Ablauf:
  1. Restaurants aus dem GeoPackage lesen (EPSG:2056), alle Betriebsarten,
     kein Filter nach Öffnungszeiten
  2. Gematchte und kürzeste Wege aus der Datenbank lesen (-> EPSG:2056)
  3. Beide Wege mit BUFFER_M puffern
  4. Betriebe im Buffer zählen (Spatial Join), jeder Betrieb max. 1x pro Weg
  5. Pro Weg: Betriebe pro km in routeanalysis schreiben (UPDATE der Zeile,
     die shortest_path.py angelegt hat)
  6. Über alle Wege: Kennzahlen und Wilcoxon-Test in eine CSV schreiben

Das Skript rechnet immer ALLE Wege neu. Es kann also beliebig oft
ausgeführt werden, z. B. nachdem neue Wege dazugekommen sind.

Eingabe:  gastwirtschaftsbetriebe_zuerich.gpkg, Datenbank (matched_track, shortest_path)
Ausgabe:  routeanalysis.gastro_exposure_*, results_restaurants_summary.csv

Funktionen:
  load_restaurants()                   Gastwirtschaftsbetriebe aus dem GeoPackage lesen
  load_routes()                        Gematchte und kürzeste Wege aus der DB lesen
  density_in_buffer(routes, rest.)     Betriebe pro km im Buffer, pro Weg
  compute_exposure()                   Dichte für beide Wege und Differenz, pro Weg
  save_to_db(result)                   Werte pro Weg in routeanalysis schreiben
  wilcoxon_test(diff)                  Gepaarter Wilcoxon-Test auf die Differenzen
  summarize(result)                    Kennzahlen über alle Wege als Tabelle
  main()                               Ganzer Ablauf

Starten (im Ordner processing/):
    python prossecing_restaurants.py
"""
import os
from datetime import datetime
import sys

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
BUFFER_M = 25              # m: Abstand Weg -> Betrieb
MIN_TRACKS_FOR_TEST = 10   # ab so vielen Wegen wird der Wilcoxon-Test gerechnet

GPKG_FILE = os.path.join(HERE, "gastwirtschaftsbetriebe_zuerich.gpkg")
GPKG_LAYER = "stp.gastwirtschaftsbetriebe"
SUMMARY_CSV = os.path.join(HERE, "results_restaurants_summary.csv")


# ------- Daten laden -------

def load_restaurants():
    """Liest alle Gastwirtschaftsbetriebe (Punkte, EPSG:2056)."""
    gdf = gpd.read_file(GPKG_FILE, layer=GPKG_LAYER)
    gdf = gdf.to_crs(CRS_METRIC)  # ist schon 2056, schadet aber nicht
    return gdf[["geometry"]]


def load_routes():
    """Liest pro Weg den gematchten und den kürzesten Weg (beide in EPSG:2056).
    Nur Wege, für die beides existiert (INNER JOIN).
    ST_SetSRID, weil die Spalten den allgemeinen Typ geometry haben und die
    SRID nicht bei allen Einträgen gesetzt sein muss. Die App speichert immer 4326."""
    query = f"""
        SELECT m.track_id,
               ST_AsText(ST_Transform(ST_SetSRID(m.geometry, 4326), 2056)) AS matched_wkt,
               ST_AsText(ST_Transform(ST_SetSRID(s.geometry, 4326), 2056)) AS shortest_wkt
        FROM {SCHEMA}.matched_track m
        JOIN {SCHEMA}.shortest_path s ON s.track_id = m.track_id
        WHERE m.geometry IS NOT NULL AND s.geometry IS NOT NULL
        ORDER BY m.track_id
    """
    df = read_sql(query)
    matched = gpd.GeoDataFrame(
        df[["track_id"]], geometry=gpd.GeoSeries.from_wkt(df["matched_wkt"]), crs=CRS_METRIC
    )
    shortest = gpd.GeoDataFrame(
        df[["track_id"]], geometry=gpd.GeoSeries.from_wkt(df["shortest_wkt"]), crs=CRS_METRIC
    )
    return matched, shortest


# ------- Zählen -------

def density_in_buffer(routes, restaurants):
    """Gibt pro Weg die Anzahl Betriebe pro km im Buffer zurück (Series, Index = track_id).

    Der Buffer ist EINE Fläche pro Weg: Läuft jemand zweimal an demselben
    Restaurant vorbei, wird es trotzdem nur einmal gezählt.
    """
    buffers = routes[["track_id"]].copy()
    buffers["length_m"] = routes.geometry.length
    buffers = gpd.GeoDataFrame(buffers, geometry=routes.geometry.buffer(BUFFER_M), crs=CRS_METRIC)

    joined = gpd.sjoin(restaurants, buffers[["track_id", "geometry"]],
                       how="inner", predicate="within")
    counts = joined.groupby("track_id").size()

    n = buffers["track_id"].map(counts).fillna(0)
    per_km = n / (buffers["length_m"] / 1000)
    return pd.Series(per_km.values, index=buffers["track_id"])


def compute_exposure():
    """Betriebe pro km für den tatsächlichen und den kürzesten Weg, pro track_id."""
    restaurants = load_restaurants()
    matched, shortest = load_routes()

    # Wege ohne Länge (defekte Geometrie) auslassen -> sonst Division durch 0
    ok = (matched.geometry.length > 0) & (shortest.geometry.length > 0)
    matched, shortest = matched[ok], shortest[ok]

    result = pd.DataFrame({
        "actual": density_in_buffer(matched, restaurants),
        "shortest": density_in_buffer(shortest, restaurants),
    })
    # > 0 heisst: der gelaufene Weg führt an mehr Betrieben pro km vorbei
    result["diff"] = result["actual"] - result["shortest"]
    result.index.name = "track_id"
    return result.reset_index()


# ------- Pro Weg: in die Datenbank -------

def save_to_db(result):
    """Schreibt die Gastro-Exposure (Betriebe pro km) in routeanalysis.
    Die Zeile pro Weg existiert schon (angelegt von shortest_path.py),
    hier werden nur die drei Gastro-Spalten ergänzt."""
    for row in result.itertuples(index=False):
        execute(
            f"""
            UPDATE {SCHEMA}.routeanalysis
            SET gastro_exposure_actual   = %(actual)s,
                gastro_exposure_shortest = %(shortest)s,
                gastro_exposure_diff     = %(diff)s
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


def summarize(result):
    """Kennzahlen über alle Wege als Tabelle (Spalten: kennzahl, wert)."""
    stat, p, note = wilcoxon_test(result["diff"])
    rows = [
        ("berechnet_am", datetime.now().strftime("%Y-%m-%d %H:%M")),
        ("buffer_m", BUFFER_M),
        ("betriebsarten", "alle"),
        ("anzahl_wege", len(result)),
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
    result = compute_exposure()
    if result.empty:
        print("Keine Wege mit gematchtem UND kürzestem Weg gefunden.")
        return

    save_to_db(result)
    print(f"routeanalysis aktualisiert: {len(result)} Wege")

    summary = summarize(result)
    summary.to_csv(SUMMARY_CSV, index=False)
    print(summary.to_string(index=False))
    print(f"Gespeichert: {SUMMARY_CSV}")


if __name__ == "__main__":
    main()
