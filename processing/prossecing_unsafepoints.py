"""
prossecing_unsafepoints.py – Counting algorithm 1: unsafe points along the tracks

For every track that is matched AND has a shortest path, this script counts
how many unsafe points lie within BUFFER_M metres – once along the actual
(matched) track, once along the shortest path.

Which unsafe points are counted:
  - ONLY_BEFORE_TRACK:  only points reported BEFORE the start of the track.
                        These are the only ones the person could «know».
                        Clean in terms of time.
  - EXCLUDE_SAME_TRACK: points reported during the SAME track are not counted.
                        By definition they lie on the actual track and would
                        artificially increase its count.
                        They are reported separately though (column in the CSV).
  Points without a timestamp are not counted with ONLY_BEFORE_TRACK.

Because the actual track is usually longer, its buffer captures more
points purely by chance. That is why the density (points per km) is used.

Steps:
  1. Read the unsafe points from the database (-> EPSG:2056), with time and track_id
  2. Read matched tracks and shortest paths with start time from the database (-> EPSG:2056)
  3. Buffer both lines with BUFFER_M
  4. Find the points in the buffer (spatial join), apply the filters, count
     (each point at most once per track)
  5. Per track: write points per km to routeanalysis (UPDATE of the row
     created by shortest_path.py)
  6. Across all tracks: write key figures and a Wilcoxon test to a CSV,
     plus a CSV with the values per track

The script always recomputes ALL tracks – the number of unsafe points grows
over time. It can therefore be run as often as needed.

Input:   database (unsafe_point, matched_track, shortest_path, actual_track)
Output:  routeanalysis.unsafepoint_exposure_*,
         results_unsafepoints_summary.csv, results_unsafepoints_per_track.csv

Functions:
  load_unsafe_points()                 Read unsafe points with time and track_id from the DB
  load_routes()                        Read matched tracks and shortest paths with start time
  apply_filters(joined)                Decides which points are counted
  count_in_buffer(routes, points)      Count and points per km in the buffer, per track
  compute_exposure()                   Density for both lines and difference, per track
  save_to_db(result)                   Write the values per track to routeanalysis
  wilcoxon_test(diff)                  Paired Wilcoxon test on the differences
  summarize(result, n_points_total)    Key figures across all tracks as a table
  main()                               Whole procedure

Start (in the folder processing/):
    python prossecing_unsafepoints.py
"""
import os
import sys
from datetime import datetime

import geopandas as gpd
import pandas as pd
from scipy.stats import wilcoxon

# Reuse db.py from the backend (login data in one place only)
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)          # project folder gis2app/
sys.path.insert(0, ROOT)              # so that «backend» is found, no matter how the script is started
from backend.db import read_sql, execute

# ------- Settings -------

SCHEMA = "gta26_g1"
CRS_METRIC = "EPSG:2056"   # LV95, metres
BUFFER_M = 50              # m: distance track -> unsafe point
MIN_TRACKS_FOR_TEST = 10   # the Wilcoxon test is computed from this many tracks on

ONLY_BEFORE_TRACK = True   # only count points reported before the start of the track
EXCLUDE_SAME_TRACK = True  # do not count points reported during the same track

SUMMARY_CSV = os.path.join(HERE, "results_unsafepoints_summary.csv")
PER_TRACK_CSV = os.path.join(HERE, "results_unsafepoints_per_track.csv")


# ------- Load data -------

def load_unsafe_points():
    """Reads all unsafe points with timestamp and track_id (points, EPSG:2056).
    track_id is called report_track_id here, so that it is not confused
    with the track_id of the track in the spatial join."""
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
    """Reads the matched track and the shortest path per track (both in EPSG:2056)
    as well as the start time of the track. Only tracks for which both exist (INNER JOIN).
    ST_SetSRID, because the columns have the generic type geometry.
    The app always stores 4326."""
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


# ------- Filter: which points are counted -------

def apply_filters(joined):
    """Receives all pairs (point in the buffer of a track) and returns:
      - counted:    pairs that are counted
      - same_track: pairs where the point was reported during the same track
    Columns: track_id, start_time, unsafe_point_id, report_track_id, reported_at."""
    # A report without a track (empty report_track_id) is never «the same track»
    same = (joined["report_track_id"] == joined["track_id"]).fillna(False).astype(bool)
    keep = pd.Series(True, index=joined.index)

    if EXCLUDE_SAME_TRACK:
        keep &= ~same
    if ONLY_BEFORE_TRACK:
        # Points without timestamp: unknown when reported -> not counted
        keep &= joined["reported_at"].notna() & (joined["reported_at"] < joined["start_time"])

    return joined[keep], joined[same]


# ------- Counting -------

def count_in_buffer(routes, points):
    """Returns per track: number of counted points, points per km and
    number of points of the same track in the buffer (DataFrame, index = track_id).

    The buffer is ONE area per track: if a point is close to two parts
    of the track, it is still counted only once.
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
    """Unsafe points per km for the actual track and the shortest path, per track_id."""
    points = load_unsafe_points()
    matched, shortest = load_routes()

    # Skip tracks without length (broken geometry) -> otherwise division by 0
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
        # reported during the track itself (not counted, for information only)
        "same_track_points": a["same_track"],
    })
    # < 0 means: the walked track passes fewer unsafe points per km
    result["diff"] = result["actual"] - result["shortest"]
    result.index.name = "track_id"
    return result.reset_index(), len(points)


# ------- Per track: into the database -------

def save_to_db(result):
    """Writes the unsafe point exposure (points per km) to routeanalysis.
    The row per track already exists (created by shortest_path.py);
    only the three unsafe point columns are filled in here."""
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


# ------- Across all tracks: key figures into the CSV -------

def wilcoxon_test(diff):
    """Paired Wilcoxon signed-rank test on the differences.
    H0: no difference between actual track and shortest path.
    Returns (statistic, p-value, remark)."""
    if len(diff) < MIN_TRACKS_FOR_TEST:
        return None, None, f"zu wenige Wege für den Test (< {MIN_TRACKS_FOR_TEST})"
    if (diff == 0).all():
        return None, None, "alle Differenzen sind 0"
    stat, p = wilcoxon(diff)  # differences = 0 are left out (default)
    return float(stat), float(p), ""


def summarize(result, n_points_total):
    """Key figures across all tracks as a table (columns: kennzahl, wert)."""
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


# ------- Procedure -------

def main():
    """Whole procedure: count, write to the database, write key figures to the CSV."""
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
