"""
map_matching.py – Map matching of the walked tracks

A walked track (table actual_track) is matched to the OSM footpath network
with a hidden Markov model (HMM, library leuvenmapmatching).
The result is a connected route on the network. It is written to the
table matched_track (one row per track).

Steps of match_track(track_id):
  1. Read the raw track from actual_track (MultiLineString, EPSG:4326)
  2. Convert to LV95 (EPSG:2056, metres) and thin out the points
  3. Get the part of the OSM footpath network around the track
  4. Match each part separately, close the gaps between the parts
     with the shortest path on the network
  5. Store the route in matched_track (overwrites an existing entry)

The OSM network of the city of Zurich is downloaded on the first call
(takes a few minutes) and saved in data/zurich_walk.graphml.
After that, only this file is read.
If WALK_FILTER is changed, this file must be deleted so that the
network is downloaded again with the new filter.

Functions:
  get_city_graph()            Load the Zurich footpath network (once, then kept in memory)
  graph_around(geom)          Network section around a track (also outside Zurich)
  build_inmem_map(G)          osmnx graph → map for leuvenmapmatching
  load_track_parts(track_id)  Read the raw track from actual_track, parts in EPSG:2056
  thin_points(points)         Thin out points (removes GPS jitter)
  match_points(map, points)   HMM matching of a sequence of points
  connect(G, route, nodes)    Append a node sequence to the route, close gaps
  match_track(track_id)       Whole procedure for one track (called by app.py)
  save_matched_track(...)     Write the result to matched_track
  unmatched_track_ids()       Tracks that are not matched yet

Errors:
  MapMatchingError            Track cannot be matched (→ HTTP 422)
  TrackNotFound               Track does not exist (→ HTTP 404)
"""
import os
import threading

import geopandas as gpd
import networkx as nx
import osmnx as ox
from leuvenmapmatching.map.inmem import InMemMap
from leuvenmapmatching.matcher.distance import DistanceMatcher
from shapely import wkt
from shapely.geometry import LineString, MultiLineString, Point
from concurrent.futures import ThreadPoolExecutor

import db

# ------- Settings -------

SCHEMA = "gta26_g1"
CRS_WGS84 = "EPSG:4326"   # how the app stores the geometries
CRS_METRIC = "EPSG:2056"  # LV95, unit metres – for all calculations

PLACE = "Zürich, Switzerland"
DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")
GRAPH_FILE = os.path.join(DATA_DIR, "zurich_walk.graphml")

# Which OSM ways belong to the footpath network (Overpass filter).
# Same as the osmnx default for network_type="walk", with two differences:
#   - Areas (area=yes, e.g. pedestrian squares) are included. In the graph,
#     an area is represented only by its outline (you walk along the edge).
#   - Cycleways (highway=cycleway) are included. In Zurich, many shared
#     foot and cycle paths are mapped this way, as are some crossings.
# Still excluded: motorways ("motor"), construction sites, private ways and
# all ways with foot=no.
WALK_FILTER = (
    '["highway"]["access"!~"private"]'
    '["highway"!~"abandoned|bus_guideway|construction|motor|no|planned|platform|'
    'proposed|raceway|razed"]'
    '["foot"!~"no"]["service"!~"private"]'
)

MIN_POINT_DIST = 10   # m: points closer together than this are skipped
GRAPH_BUFFER = 300    # m: how much network around the track is used

# HMM parameters – adjust to the GPS accuracy of the phones
MAX_DIST = 50         # m: maximum distance GPS point -> way
OBS_NOISE = 15        # m: expected GPS inaccuracy
MIN_PROB_NORM = 0.5   # how strictly unlikely paths are discarded


# ------- Errors -------

class MapMatchingError(Exception):
    """Track cannot be matched (too short, no geometry, ...)."""


class TrackNotFound(MapMatchingError):
    """There is no track with this track_id."""


# ------- OSM footpath network -------

_city_graph = None
_city_bounds = None
_graph_lock = threading.Lock()


def get_city_graph():
    """Returns the footpath network of Zurich (EPSG:2056).
    It is loaded only once and then kept in memory."""
    global _city_graph, _city_bounds
    with _graph_lock:
        if _city_graph is None:
            if os.path.exists(GRAPH_FILE):
                G = ox.load_graphml(GRAPH_FILE)
            else:
                # simplify=False: every vertex stays a node. The HMM treats
                # edges as straight lines, otherwise curves would be cut off.
                # custom_filter selects the ways, network_type="walk" makes sure
                # that one-way streets can be walked in both directions.
                G = ox.graph_from_place(PLACE, network_type="walk",
                                        custom_filter=WALK_FILTER, simplify=False)
                G = ox.project_graph(G, to_crs=CRS_METRIC)
                os.makedirs(DATA_DIR, exist_ok=True)
                ox.save_graphml(G, GRAPH_FILE)
            xs = [d["x"] for _, d in G.nodes(data=True)]
            ys = [d["y"] for _, d in G.nodes(data=True)]
            _city_bounds = (min(xs), min(ys), max(xs), max(ys))
            _city_graph = G
    return _city_graph


# For tracks outside Zurich, a network section is downloaded from OSM.
# If Overpass is overloaded, osmnx would otherwise wait forever -> time limit.
_osm_pool = ThreadPoolExecutor(max_workers=1)
OSM_TIMEOUT = 90  # seconds


def graph_around(geom_metric):
    """Section of the footpath network around a geometry (EPSG:2056).
    If the track is not entirely in Zurich, the section is downloaded from OSM.
    If that does not work within OSM_TIMEOUT, only the Zurich network is used."""
    G = get_city_graph()
    minx, miny, maxx, maxy = geom_metric.buffer(GRAPH_BUFFER).bounds
    cminx, cminy, cmaxx, cmaxy = _city_bounds

    def city_subgraph():
        """Section of the (already loaded) Zurich network."""
        nodes = [n for n, d in G.nodes(data=True)
                 if minx <= d["x"] <= maxx and miny <= d["y"] <= maxy]
        return G.subgraph(nodes).copy()

    if minx >= cminx and miny >= cminy and maxx <= cmaxx and maxy <= cmaxy:
        return city_subgraph()

    area = gpd.GeoSeries([geom_metric.buffer(GRAPH_BUFFER)], crs=CRS_METRIC).to_crs(CRS_WGS84).iloc[0]

    def download():
        """Download the section directly from OSM (for tracks outside Zurich)."""
        G_local = ox.graph_from_polygon(area, network_type="walk",
                                        custom_filter=WALK_FILTER, simplify=False)
        return ox.project_graph(G_local, to_crs=CRS_METRIC)

    try:
        return _osm_pool.submit(download).result(timeout=OSM_TIMEOUT)
    except Exception as e:
        print(f"[graph_around] OSM-Download nicht möglich ({type(e).__name__}), "
              f"verwende nur das Zürcher Netz", flush=True)
        return city_subgraph()


def build_inmem_map(G):
    """Transfers the osmnx graph into the map of leuvenmapmatching.
    The node IDs stay the OSM IDs."""
    m = InMemMap("osm_walk", use_latlon=False, use_rtree=True, index_edges=True)
    for nid, d in G.nodes(data=True):
        m.add_node(nid, (d["y"], d["x"]))  # order (y, x)!
    for u, v in G.edges():
        if u != v:
            m.add_edge(u, v)
            m.add_edge(v, u)  # walkable in both directions
    return m


# ------- Read the raw track -------

def load_track_parts(track_id):
    """Reads a track from actual_track and returns its parts as
    lists of points in EPSG:2056 (a track with gaps has several parts)."""
    df = db.read_sql(
        f"SELECT ST_AsText(geometry) AS wkt FROM {SCHEMA}.actual_track WHERE track_id = %(track_id)s",
        params={"track_id": track_id},
    )
    if df.empty:
        raise TrackNotFound(f"Weg {track_id} existiert nicht.")
    if df["wkt"].iloc[0] is None:
        raise MapMatchingError(f"Weg {track_id} hat keine Geometrie.")

    # ST_AsText returns the coordinates without a coordinate system. The app
    # always sends EPSG:4326 – so it does not matter which SRID is set in the DB.
    geom = wkt.loads(df["wkt"].iloc[0])
    lines = list(geom.geoms) if isinstance(geom, MultiLineString) else [geom]

    parts = []
    for line in lines:
        pts = gpd.GeoSeries([Point(c[0], c[1]) for c in line.coords], crs=CRS_WGS84).to_crs(CRS_METRIC)
        parts.append(list(pts))
    return parts


def thin_points(points, min_dist=MIN_POINT_DIST):
    """Skips points that are closer than min_dist to the last kept point
    (removes GPS jitter while standing still). The last point is always kept."""
    if not points:
        return []
    keep = [points[0]]
    for p in points[1:]:
        if p.distance(keep[-1]) >= min_dist:
            keep.append(p)
    if keep[-1] is not points[-1] and len(points) > 1:
        keep.append(points[-1])
    return keep


# ------- Matching -------

def match_points(inmem_map, points):
    """HMM matching of a sequence of points.
    Returns: (node sequence, number of matched points)."""
    matcher = DistanceMatcher(
        inmem_map,
        max_dist=MAX_DIST,
        max_dist_init=MAX_DIST,
        obs_noise=OBS_NOISE,
        obs_noise_ne=OBS_NOISE * 2,
        min_prob_norm=MIN_PROB_NORM,
        non_emitting_states=True,  # allows edges without their own GPS point
        max_lattice_width=10,
    )
    _, last_idx = matcher.match([(p.y, p.x) for p in points])
    return list(matcher.path_pred_onlynodes), last_idx + 1


def connect(G_undirected, route, nodes):
    """Appends a node sequence to the route. Where two nodes are not directly
    connected, the gap is closed with the shortest path."""
    for n in nodes:
        if route and route[-1] == n:
            continue
        if route and not G_undirected.has_edge(route[-1], n):
            try:
                route += nx.shortest_path(G_undirected, route[-1], n, weight="length")[1:]
                continue
            except nx.NetworkXNoPath:
                pass  # no path in the section: append the node anyway
        route.append(n)
    return route


def match_track(track_id):
    """Matches a track and stores the result in matched_track.
    Returns a summary as a dict."""
    parts = [thin_points(p) for p in load_track_parts(track_id)]
    parts = [p for p in parts if len(p) >= 2]
    n_points = sum(len(p) for p in parts)
    if n_points < 2:
        raise MapMatchingError(f"Weg {track_id} hat zu wenige Punkte.")

    all_points = MultiLineString([LineString([(p.x, p.y) for p in part]) for part in parts])
    G = graph_around(all_points)
    if G.number_of_nodes() == 0:
        raise MapMatchingError(f"Kein OSM-Fussnetz rund um Weg {track_id} gefunden.")
    Gu = G.to_undirected()
    inmem_map = build_inmem_map(G)

    # Match each part separately: large gaps (app in the background)
    # would otherwise make the HMM stop.
    route, n_matched = [], 0
    for part in parts:
        nodes, n_ok = match_points(inmem_map, part)
        n_matched += n_ok
        route = connect(Gu, route, nodes)

    if len(route) < 2:
        raise MapMatchingError(f"Weg {track_id} konnte nicht auf das Netz gematcht werden.")

    line_metric = LineString([(G.nodes[n]["x"], G.nodes[n]["y"]) for n in route])
    line_wgs84 = gpd.GeoSeries([line_metric], crs=CRS_METRIC).to_crs(CRS_WGS84).iloc[0]
    result = {
        "track_id": track_id,
        "length_m": round(line_metric.length, 1),
        "matched_fraction": round(n_matched / n_points, 3),
        "num_points": n_points,
    }
    save_matched_track(track_id, line_wgs84, result["length_m"], result["matched_fraction"])
    return result


# ------- Save -------

def save_matched_track(track_id, line_wgs84, length_m, matched_fraction):
    """Writes the matched route to matched_track.
    If the track already has an entry, it is overwritten."""
    db.execute(
        f"""
        INSERT INTO {SCHEMA}.matched_track (track_id, geometry, length, matched_fraction, calculated_at)
        VALUES (%(track_id)s, ST_GeomFromText(%(wkt)s, 4326), %(length)s, %(fraction)s, now())
        ON CONFLICT (track_id) DO UPDATE SET
            geometry = EXCLUDED.geometry,
            length = EXCLUDED.length,
            matched_fraction = EXCLUDED.matched_fraction,
            calculated_at = now()
        """,
        {"track_id": track_id, "wkt": line_wgs84.wkt, "length": length_m, "fraction": matched_fraction},
    )


def unmatched_track_ids():
    """track_ids of all tracks that have no entry in matched_track yet."""
    df = db.read_sql(
        f"""
        SELECT a.track_id
        FROM {SCHEMA}.actual_track a
        LEFT JOIN {SCHEMA}.matched_track m ON m.track_id = a.track_id
        WHERE m.track_id IS NULL AND a.geometry IS NOT NULL
        ORDER BY a.track_id
        """
    )
    return [int(t) for t in df["track_id"]]
