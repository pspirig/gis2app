"""
prossecing_restaurants.py – Counting algorithm 2: restaurants along the tracks

For every track that is matched AND has a shortest path, this script counts
how many food and beverage establishments lie within BUFFER_M metres –
once along the actual (matched) track, once along the shortest path.

Because the actual track is usually longer, its buffer captures more
establishments purely by chance. That is why the density (establishments
per km) is used.

Steps:
  1. Read the restaurants from the GeoPackage (EPSG:2056), all types of
     establishment, no filter by opening hours
  2. Read matched tracks and shortest paths from the database (-> EPSG:2056)
  3. Buffer both lines with BUFFER_M
  4. Count the establishments in the buffer (spatial join), each one at most
     once per track
  5. Per track: write establishments per km to routeanalysis (UPDATE of the
     row created by shortest_path.py)
  6. Across all tracks: write key figures and a Wilcoxon test to a CSV

The script always recomputes ALL tracks. It can therefore be run as often
as needed, e.g. after new tracks have been added.

Input:   gastwirtschaftsbetriebe_zuerich.gpkg, database (matched_track, shortest_path)
Output:  routeanalysis.gastro_exposure_*, results_restaurants_summary.csv

Functions:
  load_restaurants()                   Read the establishments from the GeoPackage
  load_routes()                        Read matched tracks and shortest paths from the DB
  density_in_buffer(routes, rest.)     Establishments per km in the buffer, per track
  compute_exposure()                   Density for both lines and difference, per track
  save_to_db(result)                   Write the values per track to routeanalysis
  wilcoxon_test(diff)                  Paired Wilcoxon test on the differences
  summarize(result)                    Key figures across all tracks as a table
  main()                               Whole procedure

Start (in the folder processing/):
    python prossecing_restaurants.py
"""
import os
from datetime import datetime
import sys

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
BUFFER_M = 25              # m: distance track -> establishment
MIN_TRACKS_FOR_TEST = 10   # the Wilcoxon test is computed from this many tracks on

GPKG_FILE = os.path.join(HERE, "gastwirtschaftsbetriebe_zuerich.gpkg")
GPKG_LAYER = "stp.gastwirtschaftsbetriebe"
SUMMARY_CSV = os.path.join(HERE, "results_restaurants_summary.csv")


# ------- Load data -------

def load_restaurants():
    """Reads all food and beverage establishments (points, EPSG:2056)."""
    gdf = gpd.read_file(GPKG_FILE, layer=GPKG_LAYER)
    gdf = gdf.to_crs(CRS_METRIC)  # already 2056, but does no harm
    return gdf[["geometry"]]


def load_routes():
    """Reads the matched track and the shortest path per track (both in EPSG:2056).
    Only tracks for which both exist (INNER JOIN).
    ST_SetSRID, because the columns have the generic type geometry and the
    SRID does not have to be set for every entry. The app always stores 4326."""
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


# ------- Counting -------

def density_in_buffer(routes, restaurants):
    """Returns the number of establishments per km in the buffer per track (Series, index = track_id).

    The buffer is ONE area per track: if someone walks past the same
    restaurant twice, it is still counted only once.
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
    """Establishments per km for the actual track and the shortest path, per track_id."""
    restaurants = load_restaurants()
    matched, shortest = load_routes()

    # Skip tracks without length (broken geometry) -> otherwise division by 0
    ok = (matched.geometry.length > 0) & (shortest.geometry.length > 0)
    matched, shortest = matched[ok], shortest[ok]

    result = pd.DataFrame({
        "actual": density_in_buffer(matched, restaurants),
        "shortest": density_in_buffer(shortest, restaurants),
    })
    # > 0 means: the walked track passes more establishments per km
    result["diff"] = result["actual"] - result["shortest"]
    result.index.name = "track_id"
    return result.reset_index()


# ------- Per track: into the database -------

def save_to_db(result):
    """Writes the gastro exposure (establishments per km) to routeanalysis.
    The row per track already exists (created by shortest_path.py);
    only the three gastro columns are filled in here."""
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


def summarize(result):
    """Key figures across all tracks as a table (columns: kennzahl, wert)."""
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


# ------- Procedure -------

def main():
    """Whole procedure: count, write to the database, write key figures to the CSV."""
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
