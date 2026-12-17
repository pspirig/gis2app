# Safe Steps – GTA Project, Group 1 (HS 2026)

Safe Steps is a web app that lets pedestrians record their way home and report places where
they feel unsafe. The collected tracks are compared with the shortest path to answer these
research questions:

1. Do pedestrians choose the geometrically shortest path on their way home, or do they accept
   detours to avoid reported unsafe places (*unsafe points*)?
2. Do pedestrians choose the geometrically shortest path on their way home, or do they prefer
   detours through vibrant areas (food and beverage establishments)?

Group: Paula Spirig, Finian Bedö, Laurin Hegi, Nico Durisch

---

## Contents

1. [Overview: how the data flows](#1-overview-how-the-data-flows)
2. [Folder structure](#2-folder-structure)
3. [Where do I find what?](#3-where-do-i-find-what)
4. [Database](#4-database)
5. [Setup and start](#5-setup-and-start)
6. [Code structure (conventions)](#6-code-structure-conventions)
7. [Known limitations](#7-known-limitations)

---

## 1. Overview: how the data flows

```
 ┌──────────────┐   WFS-T (Insert)    ┌───────────┐        ┌───────────────────────────┐
 │  Frontend    │ ──────────────────▶ │ GeoServer │ ─────▶ │ PostGIS (schema gta26_g1) │
 │  (web app)   │ ◀────────────────── │           │        │  user, unsafe_point,      │
 │              │ WFS GetFeature, WMS └───────────┘        │  actual_track             │
 │              │                                          │                           │
 │              │   after «Stop»:     ┌───────────┐        │  matched_track,           │
 │              │ ──────────────────▶ │  Backend  │ ─────▶ │  shortest_path,           │
 │              │   /map_match/<id>   │  (Flask)  │        │  routeanalysis            │
 └──────────────┘                     └───────────┘        │  (circuity_ratio)         │
                                                           │                           │
                    started manually: ┌────────────┐       │  routeanalysis            │
                                      │ processing │ ────▶ │  (*_exposure_*)           │
                                      │ (scripts)  │ ────▶ │  + CSV files              │
                                      └────────────┘       └───────────────────────────┘
```

The analysis runs in three steps:

| Step | What happens | Where | Result |
|---|---|---|---|
| 1. Collect | Record a track, report unsafe places, personal details | `frontend/` → GeoServer | `actual_track`, `unsafe_point`, `user` |
| 2. Map matching + shortest path | Match the raw track to the OSM footpath network, compute the shortest path between start and destination, detour factor (circuity ratio) | `backend/` (automatically after «Stop») | `matched_track`, `shortest_path`, `routeanalysis.circuity_ratio` |
| 3. Counting + statistics | Count unsafe points or restaurants in a buffer around the actual track and the shortest path (per km), Wilcoxon test | `processing/` (manually) | `routeanalysis.*_exposure_*`, CSV files |

---

## 2. Folder structure

```
gis2app/
├── README.md                     ← this file
├── .gitignore                    Files that do not belong on GitHub (login data, cache, OSM network)
│
├── frontend/                     Web app (HTML, CSS, JavaScript) – runs in the browser
│   ├── index.html                Page structure: map, bar, panel, all windows
│   ├── css/
│   │   └── style.css             Appearance (colours, layout, buttons, windows)
│   └── js/
│       ├── config.js             Settings: GeoServer address, layers, backend address
│       ├── wfs.js                Database access via GeoServer (saving + loading)
│       └── app.js                App logic: map, reports, track recording, profile
│
├── backend/                      Flask server for the analysis right after each track
│   ├── app.py                    Flask routes (URLs), nothing else
│   ├── db.py                     Database connection, read_sql() and execute()
│   ├── map_matching.py           Match a track to the OSM footpath network → matched_track
│   ├── shortest_path.py          Shortest path + circuity ratio → shortest_path, routeanalysis
│   ├── requirements.txt          Required Python packages
│   ├── db_login.json             Your login data (not on GitHub, create it yourself)
│   └── data/zurich_walk.graphml  OSM footpath network of Zurich (created automatically, not on GitHub)
│
├── processing/                   Evaluation across all tracks (scripts started manually)
│   ├── prossecing_unsafepoints.py        Counting algorithm 1: unsafe points along the tracks
│   ├── prossecing_restaurants.py         Counting algorithm 2: restaurants along the tracks
│   ├── gastwirtschaftsbetriebe_zuerich.gpkg  Input: food and beverage establishments (City of Zurich, open data)
│   ├── results_unsafepoints_summary.csv      Output: key figures + Wilcoxon test (unsafe points)
│   ├── results_unsafepoints_per_track.csv    Output: values per track (unsafe points)
│   └── results_restaurants_summary.csv       Output: key figures + Wilcoxon test (restaurants)
│
└── docs/
    ├── sql/                      SQL to set up the database (once, in pgAdmin)
    │   ├── ids_automatisch.sql   Let the database assign IDs automatically
    │   └── matched_track.sql     Create the table matched_track
    └── sld/                      GeoServer styles for the result map after «Stop» (WMS)
        ├── safesteps_actual.sld      Recorded track: thin grey line
        ├── safesteps_matched.sld     Map-matched track: blue line
        └── safesteps_shortest.sld    Shortest path: wide orange dashed line
```

Every code file starts with a header that explains what happens in the file and briefly lists
all functions. The details are there; this README only gives the overview.

---

## 3. Where do I find what?

| I want to … | File | Location |
|---|---|---|
| Change the GeoServer address, workspace or layer names | `frontend/js/config.js` | `WFS_CONFIG` |
| Switch the backend on/off or change its address | `frontend/js/config.js` | `BACKEND_CONFIG` |
| Change the report categories | `frontend/index.html` | Window «Meldung erfassen» (radio buttons) |
| Change the questions on the welcome screen / privacy text | `frontend/index.html` | Welcome screen |
| Change the instructions («So funktioniert Safe Steps») | `frontend/index.html` | Window «Info» |
| Change the GPS filter, auto-stop (30 min), gap detection | `frontend/js/app.js` | Section «Settings and state» |
| Change the detour feedback text after «Stop» | `frontend/js/app.js` | `routeFeedbackText()` |
| Change the result map after «Stop» (WMS address, style names) | `frontend/js/config.js` | `WMS_CONFIG` |
| Change the colours of the result map | `docs/sld/*.sld` (upload again) + `frontend/css/style.css` | Legend `.legend-line` |
| See which fields are saved to which column | `frontend/js/wfs.js` | `dbInsertUser/Report/Track()` |
| Change colours, sizes, layout | `frontend/css/style.css` | Variables in `:root` at the top |
| Change the GPS accuracy / map matching parameters | `backend/map_matching.py` | Section «Settings» |
| Change which OSM ways belong to the footpath network | `backend/map_matching.py` | `WALK_FILTER` |
| See how the shortest path and circuity ratio are computed | `backend/shortest_path.py` | `compute_shortest_path()` |
| Change the buffer distance (50 m unsafe points, 25 m restaurants) | `processing/prossecing_*.py` | `BUFFER_M` |
| Change which unsafe points are counted (only those reported before the track, etc.) | `processing/prossecing_unsafepoints.py` | `ONLY_BEFORE_TRACK`, `EXCLUDE_SAME_TRACK` |
| See the statistical test | `processing/prossecing_*.py` | `wilcoxon_test()` |
| Set the database login | `backend/db_login.json` | (see [Setup](#5-setup-and-start)) |

---

## 4. Database

PostGIS database, schema **`gta26_g1`**. The app writes via the GeoServer (WFS-T),
the backend and the scripts write directly via `backend/db.py`.

| Table | Content | Written by | Important columns |
|---|---|---|---|
| `user` | Personal details | App (`wfs.js`) | `user_id`, `username`, `gender`, `age`, `familiarity` |
| `unsafe_point` | Reports of unsafe places | App (`wfs.js`) | `unsafe_point_id`, `user_id`, `track_id`, `timestamp`, `reason_category`, `geometry` (Point) |
| `actual_track` | Recorded tracks (raw) | App (`wfs.js`) | `track_id`, `user_id`, `start_time`, `end_time`, `length`, `geometry` (MultiLineString) |
| `matched_track` | Tracks on the OSM footpath network | Backend (`map_matching.py`) | `track_id` (unique), `geometry`, `length`, `matched_fraction`, `calculated_at` |
| `shortest_path` | Shortest path between start and destination | Backend (`shortest_path.py`) | `shortestpath_id`, `track_id`, `geometry`, `length`, `calculated_at` |
| `routeanalysis` | Results per track | Backend + `processing/` | `track_id`, `shortest_path_id`, `circuity_ratio`, `unsafepoint_exposure_actual/shortest/diff`, `gastro_exposure_actual/shortest/diff` |

Good to know:

- **Coordinate system:** The app always sends longitude/latitude (**EPSG:4326**). The geometry
  columns have the generic type `geometry` (no fixed type and no SRID). That is why the Python
  scripts set the SRID with `ST_SetSRID(..., 4326)` and compute distances in
  **LV95 (EPSG:2056, metres)**. In the GeoServer, the layers must have EPSG:4326 as «Declared SRS».
- **Tracks with interruptions** are stored as a `MultiLineString` (one part per section without
  a gap, e.g. when the app was in the background).
- **Reports made during a recording** are only saved at «Stop», so that they get the `track_id`
  of the track. If the track is discarded or too short, they are saved with `track_id = NULL`.
- **IDs** (`user_id`, `track_id`, `unsafe_point_id`) are assigned by the database itself, otherwise
  the app does not get an ID back when saving. Set up with `docs/sql/ids_automatisch.sql`.
  `shortest_path.py` assigns its IDs itself (largest ID + 1), so it does not need this.
- **Table name `user`** is a reserved word. No problem in the GeoServer, but in your own SQL always
  write `gta26_g1."user"` (without quotation marks, PostgreSQL means the logged-in database user).
- The column **`tackingactive`** (typo in the schema) is not used by the app.
- **Consent** is not stored: the app can only be started with consent.

---

## 5. Setup and start

### Database (once)

Run in pgAdmin → Query Tool:
1. `docs/sql/ids_automatisch.sql` (instructions in the file)
2. `docs/sql/matched_track.sql`

### GeoServer styles (once)

The result map after «Stop» (window «Dein Weg im Vergleich») loads the layers `actual_track`,
`matched_track` and `shortest_path` via WMS with their own styles:
1. In the GeoServer under «Styles» → «Add a new style»: workspace `GTA26_project`, format SLD,
   upload each file from `docs/sld/`. The style names must match `WMS_CONFIG.styles` in `config.js`.
2. The layers do not need these styles as default style: the app requests them by name.

### Frontend

- The settings are in `frontend/js/config.js`. With `enabled: false` the app runs in
  **placeholder mode**: nothing is sent to the server, the data is only stored in the browser
  (view it in the browser console with `getPendingData()`).
- For testing, open `frontend/index.html` in the browser. For GPS on a phone, the page must run
  over **https**.
- If the app runs over https, the backend must also be reachable over https.

### Backend

1. Activate the conda environment: `conda activate gta26`
2. Install missing packages: `pip install -r backend/requirements.txt`
3. Create `backend/db_login.json` (passed to `psycopg2.connect()`, listed in `.gitignore`):
   ```json
   {
       "host": "…",
       "port": 5432,
       "dbname": "…",
       "user": "…",
       "password": "…"
   }
   ```
4. Start:
   ```bash
   cd backend
   python app.py
   ```

| URL (local) | What happens |
|---|---|
| http://localhost:8989/ | `"Safe Steps Backend läuft!"` |
| http://localhost:8989/db_test | Check the database connection (shows the PostgreSQL and PostGIS versions) |
| http://localhost:8989/map_match/1 | Match track 1, compute and store the shortest path and circuity ratio |
| http://localhost:8989/map_match_all | Match all tracks that are not in `matched_track` yet |
| http://localhost:8989/shortest_path_all | Recompute the shortest path for all tracks that are already matched |

Notes on map matching:
- The app calls `/map_match/<track_id>` automatically after «Stop» (if `BACKEND_CONFIG.enabled = true`)
  and then shows how large the detour was.
- **The first call takes a few minutes:** the OSM footpath network of Zurich is downloaded and
  saved in `backend/data/zurich_walk.graphml`. Ideally, call `/map_match/<an existing track_id>`
  once in the browser after starting. After that it is fast.
- To reload the network (e.g. after changing `WALK_FILTER`): delete `backend/data/zurich_walk.graphml`.
- Tracks that are not entirely in Zurich: the network section is downloaded directly from OSM
  (time limit 90 s, otherwise only the Zurich network is used).

### Evaluation (processing)

The scripts always recompute **all** tracks and can be run as often as needed,
e.g. after new tracks have been added. Prerequisite: the tracks are matched and have
a shortest path (step 2).

```bash
cd processing
python prossecing_unsafepoints.py
python prossecing_restaurants.py
```

They write the values per track to `routeanalysis` and the key figures across all tracks
(mean, median, shares, Wilcoxon test) to the `results_*.csv` files in the same folder.
The login data comes from `backend/db_login.json` (the scripts use `backend/db.py`).

---

## 6. Code structure (conventions)

All code files are structured the same way:

1. **Header** at the very top: file name – purpose, what happens in the file, list of all
   functions (Python: docstring `"""…"""`, JavaScript/SQL: comment block with `=====`,
   CSS/HTML: comment block).
2. **Sections**, marked with `------- Title -------`
   (Python `# -------`, JavaScript `// -------`, CSS `/* ------- … ------- */`).
   Settings (constants) are always in the first section.
3. **Every function** has a short description of what it does and what it returns,
   directly above it (JavaScript) or directly below the definition (Python docstring).

Comments and documentation are in English. Texts that users see in the app (buttons,
messages, categories) and the messages from the backend and scripts are in German.

---

## 7. Known limitations

- «Meine Angaben ändern» (edit details) only updates the details in the browser, not in the
  database (that would need a WFS-T update).
- Data that was only stored in the browser in placeholder mode is not uploaded afterwards.
- If a user was created while the database was not reachable, they have no `user_id`.
  Their reports and tracks then have `user_id = NULL`.
- Round trips (start = destination) have no shortest path and therefore no circuity ratio.
- The result map (window «Dein Weg im Vergleich») is only shown right after «Stop», not for
  past tracks.
