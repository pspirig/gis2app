"""
shortest_path.py – Shortest path and circuity ratio

Called right after map matching (see app.py, /map_match/<track_id>).
Everything that depends only on this one track is computed and stored right away.
Data cleaning and the evaluation across all tracks happen later
in the scripts in processing/.

Steps of compute_shortest_path(track_id):
  1. Read the matched track from matched_track (written by map_matching.py)
  2. Start and destination = first and last network node of the matched track
     (not the raw GPS → both lines lie on the same network)
  3. Compute the shortest path on the same OSM footpath network
  4. Circuity ratio = length(matched) / length(shortest)
  5. Store in shortest_path and routeanalysis (old entries of the track are replaced)

Only existing tables and columns are used – the database does not need to be changed.

Functions:
  load_matched_line(track_id)       Read the matched track (→ EPSG:2056)
  nearest_node(G, x, y)             Network node closest to a point
  shortest_path_line(G, start, end) Shortest path on the network as a LineString
  compute_shortest_path(track_id)   Whole procedure for one track (called by app.py)
  save_results(...)                 Write to shortest_path and routeanalysis
"""
import geopandas as gpd
import networkx as nx
from shapely import wkt
from shapely.geometry import LineString

import db
import map_matching
from map_matching import SCHEMA, CRS_WGS84, CRS_METRIC


# ------- Read the matched track -------

def load_matched_line(track_id):
    """Reads the matched track from matched_track (EPSG:4326) and returns it in EPSG:2056 (metres)."""
    df = db.read_sql(
        f"SELECT ST_AsText(geometry) AS wkt FROM {SCHEMA}.matched_track WHERE track_id = %(track_id)s",
        params={"track_id": track_id},
    )
    if df.empty or df["wkt"].iloc[0] is None:
        raise map_matching.MapMatchingError(f"Weg {track_id} ist noch nicht gematcht.")
    line = wkt.loads(df["wkt"].iloc[0])
    return gpd.GeoSeries([line], crs=CRS_WGS84).to_crs(CRS_METRIC).iloc[0]


# ------- Shortest path on the network -------

def nearest_node(G, x, y):
    """Node in the graph closest to (x, y) (EPSG:2056).
    Start and destination of the matched track are network nodes themselves → distance 0."""
    return min(G.nodes, key=lambda n: (G.nodes[n]["x"] - x) ** 2 + (G.nodes[n]["y"] - y) ** 2)


def shortest_path_line(G, start_xy, end_xy):
    """Shortest path on network G between the nodes at start_xy and end_xy.
    Returns: LineString in EPSG:2056."""
    Gu = G.to_undirected()  # walkable in both directions (as in the matching)
    start = nearest_node(Gu, *start_xy)
    end = nearest_node(Gu, *end_xy)
    if start == end:
        raise map_matching.MapMatchingError("Start und Ziel sind derselbe Netzknoten (Rundweg).")
    try:
        nodes = nx.shortest_path(Gu, start, end, weight="length")
    except nx.NetworkXNoPath:
        raise map_matching.MapMatchingError("Kein Weg zwischen Start und Ziel im Netz-Ausschnitt.")
    return LineString([(Gu.nodes[n]["x"], Gu.nodes[n]["y"]) for n in nodes])


# ------- Procedure for one track -------

def compute_shortest_path(track_id):
    """Computes the shortest path and circuity ratio for a matched track,
    stores both and returns a summary."""
    matched_line = load_matched_line(track_id)

    # Same network as for the matching (section around the track)
    G = map_matching.graph_around(matched_line)
    sp_line = shortest_path_line(G, matched_line.coords[0], matched_line.coords[-1])

    # Both lengths measured the same way: straight pieces between network nodes,
    # in metres → truly comparable
    matched_len = matched_line.length
    shortest_len = sp_line.length
    ratio = matched_len / shortest_len

    sp_wgs84 = gpd.GeoSeries([sp_line], crs=CRS_METRIC).to_crs(CRS_WGS84).iloc[0]
    save_results(track_id, sp_wgs84, shortest_len, ratio)

    result = {
        "matched_length_m": round(matched_len, 1),
        "shortest_length_m": round(shortest_len, 1),
        "circuity_ratio": round(ratio, 3),
        "detour_percent": round((ratio - 1) * 100, 1),
    }
    if ratio < 0.99:
        result["warning"] = "Ratio < 1: Problem beim Matching oder Routing prüfen"
    return result


# ------- Save -------

def save_results(track_id, line_wgs84, length_m, ratio):
    """Writes the shortest path to shortest_path and the ratio to routeanalysis.

    Old entries of the same track are deleted first, so that there is only
    one row per track (e.g. when a track is computed again).
    The IDs are assigned as largest existing ID + 1 – so the database
    does not need to be changed.
    Everything runs in one transaction: either everything is saved or nothing.
    """
    db.execute(
        f"""
        DELETE FROM {SCHEMA}.routeanalysis WHERE track_id = %(track_id)s;
        DELETE FROM {SCHEMA}.shortest_path WHERE track_id = %(track_id)s;

        INSERT INTO {SCHEMA}.shortest_path (shortestpath_id, track_id, geometry, length, calculated_at)
        SELECT COALESCE(MAX(shortestpath_id), 0) + 1, %(track_id)s,
               ST_GeomFromText(%(wkt)s, 4326), %(length)s, now()
        FROM {SCHEMA}.shortest_path;

        INSERT INTO {SCHEMA}.routeanalysis (analysis_id, shortest_path_id, track_id, circuity_ratio)
        SELECT (SELECT COALESCE(MAX(analysis_id), 0) + 1 FROM {SCHEMA}.routeanalysis),
               s.shortestpath_id, %(track_id)s, %(ratio)s
        FROM {SCHEMA}.shortest_path s
        WHERE s.track_id = %(track_id)s;
        """,
        {"track_id": track_id, "wkt": line_wgs84.wkt, "length": round(length_m, 1), "ratio": round(ratio, 4)},
    )
