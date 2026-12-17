# Safe Steps – GTA Projekt, Gruppe 1 (HS 2026)

Safe Steps ist eine Web-App, mit der Fussgängerinnen und Fussgänger ihren Heimweg aufzeichnen
und Orte melden, an denen sie sich unsicher fühlen. Die gesammelten Wege werden mit dem
kürzesten Weg verglichen, um diese Forschungsfragen zu beantworten:

1. Gehen Fussgänger auf dem Heimweg den kürzesten Weg, oder nehmen sie Umwege in Kauf, um
   gemeldete unsichere Orte (*Unsafe Points*) zu meiden?
2. Gehen sie den kürzesten Weg, oder bevorzugen sie Umwege durch belebte Gebiete
   (Gastwirtschaftsbetriebe)?

Gruppe: Paula Spirig, Finian Bedö, Laurin Hegi, Nico Durisch

---

## Inhalt

1. [Überblick: So fliessen die Daten](#1-überblick-so-fliessen-die-daten)
2. [Ordnerstruktur](#2-ordnerstruktur)
3. [Was finde ich wo?](#3-was-finde-ich-wo)
4. [Datenbank](#4-datenbank)
5. [Einrichten und Starten](#5-einrichten-und-starten)
6. [Aufbau des Codes (Konventionen)](#6-aufbau-des-codes-konventionen)
7. [Bekannte Einschränkungen](#7-bekannte-einschränkungen)

---

## 1. Überblick: So fliessen die Daten

```
 ┌──────────────┐   WFS-T (Insert)    ┌───────────┐        ┌───────────────────────────┐
 │  Frontend    │ ──────────────────▶ │ GeoServer │ ─────▶ │ PostGIS (Schema gta26_g1) │
 │  (Web-App)   │ ◀────────────────── │           │        │  user, unsafe_point,      │
 │              │   WFS (GetFeature)  └───────────┘        │  actual_track             │
 │              │                                          │                           │
 │              │   nach «Stop»:      ┌───────────┐        │  matched_track,           │
 │              │ ──────────────────▶ │  Backend  │ ─────▶ │  shortest_path,           │
 │              │   /map_match/<id>   │  (Flask)  │        │  routeanalysis            │
 └──────────────┘                     └───────────┘        │  (circuity_ratio)         │
                                                           │                           │
                    von Hand starten: ┌────────────┐       │  routeanalysis            │
                                      │ processing │ ────▶ │  (*_exposure_*)           │
                                      │ (Skripte)  │ ────▶ │  + CSV-Dateien            │
                                      └────────────┘       └───────────────────────────┘
```

Die Analyse läuft in drei Schritten:

| Schritt | Was passiert | Wo | Ergebnis |
|---|---|---|---|
| 1. Erfassen | Weg aufzeichnen, unsichere Orte melden, Angaben zur Person | `frontend/` → GeoServer | `actual_track`, `unsafe_point`, `user` |
| 2. Map Matching + kürzester Weg | Rohweg auf das OSM-Fussnetz matchen, kürzesten Weg zwischen Start und Ziel berechnen, Umweg-Faktor (Circuity Ratio) | `backend/` (automatisch nach «Stop») | `matched_track`, `shortest_path`, `routeanalysis.circuity_ratio` |
| 3. Zählen + Statistik | Unsafe Points bzw. Restaurants im Buffer um tatsächlichen und kürzesten Weg zählen (pro km), Wilcoxon-Test | `processing/` (von Hand) | `routeanalysis.*_exposure_*`, CSV-Dateien |

---

## 2. Ordnerstruktur

```
gis2app/
├── README.md                     ← diese Datei
├── .gitignore                    Dateien, die nicht auf GitHub gehören (Login-Daten, Cache, OSM-Netz)
│
├── frontend/                     Web-App (HTML, CSS, JavaScript) – läuft im Browser
│   ├── index.html                Aufbau der Seite: Karte, Leiste, Panel, alle Fenster
│   ├── css/
│   │   └── style.css             Aussehen (Farben, Layout, Knöpfe, Fenster)
│   └── js/
│       ├── config.js             Einstellungen: GeoServer-Adresse, Layer, Backend-Adresse
│       ├── wfs.js                Datenbank-Zugriff über GeoServer (Speichern + Laden)
│       └── app.js                App-Logik: Karte, Meldungen, Wegaufzeichnung, Profil
│
├── backend/                      Flask-Server für die Analyse direkt nach jedem Weg
│   ├── app.py                    Flask-Routen (URLs), sonst nichts
│   ├── db.py                     Verbindung zur Datenbank, read_sql() und execute()
│   ├── map_matching.py           Weg auf das OSM-Fussnetz matchen → matched_track
│   ├── shortest_path.py          Kürzester Weg + Circuity Ratio → shortest_path, routeanalysis
│   ├── requirements.txt          benötigte Python-Pakete
│   ├── db_login.json             eure Login-Daten (nicht auf GitHub, selbst anlegen)
│   └── data/zurich_walk.graphml  OSM-Fussnetz von Zürich (wird automatisch erstellt, nicht auf GitHub)
│
├── processing/                   Auswertung über alle Wege (Skripte von Hand starten)
│   ├── prossecing_unsafepoints.py        Counting-Algorithmus 1: Unsafe Points entlang der Wege
│   ├── prossecing_restaurants.py         Counting-Algorithmus 2: Restaurants entlang der Wege
│   ├── gastwirtschaftsbetriebe_zuerich.gpkg  Eingabe: Gastwirtschaftsbetriebe (Stadt Zürich, Open Data)
│   ├── results_unsafepoints_summary.csv      Ausgabe: Kennzahlen + Wilcoxon-Test (Unsafe Points)
│   ├── results_unsafepoints_per_track.csv    Ausgabe: Werte pro Weg (Unsafe Points)
│   └── results_restaurants_summary.csv       Ausgabe: Kennzahlen + Wilcoxon-Test (Restaurants)
│
└── docs/sql/                     SQL zum Einrichten der Datenbank (einmalig, in pgAdmin)
    ├── ids_automatisch.sql       IDs automatisch von der Datenbank vergeben lassen
    └── matched_track.sql         Tabelle matched_track anlegen
```

Jede Code-Datei beginnt mit einem Kopf, der erklärt, was in der Datei passiert, und alle
Funktionen kurz auflistet. Dort steht also jeweils das Detail, hier nur der Überblick.

---

## 3. Was finde ich wo?

| Ich möchte … | Datei | Stelle |
|---|---|---|
| GeoServer-Adresse, Workspace oder Layer-Namen ändern | `frontend/js/config.js` | `WFS_CONFIG` |
| Backend ein-/ausschalten oder Adresse ändern | `frontend/js/config.js` | `BACKEND_CONFIG` |
| Kategorien der Meldungen ändern | `frontend/index.html` | Fenster «Meldung erfassen» (Radio-Buttons) |
| Fragen im Start-Bildschirm / Datenschutztext ändern | `frontend/index.html` | Start-Bildschirm |
| Text der Anleitung («So funktioniert Safe Steps») ändern | `frontend/index.html` | Fenster «Info» |
| GPS-Filter, Auto-Stopp (30 min), Lücken-Erkennung ändern | `frontend/js/app.js` | Abschnitt «Einstellungen und Zustand» |
| Text der Rückmeldung zum Umweg nach «Stop» ändern | `frontend/js/app.js` | `routeFeedbackText()` |
| Welche Felder in welche Spalte gespeichert werden | `frontend/js/wfs.js` | `dbInsertUser/Report/Track()` |
| Farben, Grössen, Layout | `frontend/css/style.css` | Variablen in `:root` oben |
| GPS-Genauigkeit / Parameter des Map Matchings | `backend/map_matching.py` | Abschnitt «Einstellungen» |
| Welche OSM-Wege zum Fussnetz gehören | `backend/map_matching.py` | `WALK_FILTER` |
| Berechnung von kürzestem Weg und Circuity Ratio | `backend/shortest_path.py` | `compute_shortest_path()` |
| Buffer-Distanz (50 m Unsafe Points, 25 m Restaurants) | `processing/prossecing_*.py` | `BUFFER_M` |
| Welche Unsafe Points gezählt werden (nur vor dem Weg gemeldete usw.) | `processing/prossecing_unsafepoints.py` | `ONLY_BEFORE_TRACK`, `EXCLUDE_SAME_TRACK` |
| Statistischer Test | `processing/prossecing_*.py` | `wilcoxon_test()` |
| Datenbank-Login | `backend/db_login.json` | (siehe [Einrichten](#5-einrichten-und-starten)) |

---

## 4. Datenbank

PostGIS-Datenbank, Schema **`gta26_g1`**. Die App schreibt über den GeoServer (WFS-T),
Backend und Skripte direkt über `backend/db.py`.

| Tabelle | Inhalt | Geschrieben von | Wichtige Spalten |
|---|---|---|---|
| `user` | Angaben zur Person | App (`wfs.js`) | `user_id`, `username`, `gender`, `age`, `familiarity` |
| `unsafe_point` | Meldungen unsicherer Orte | App (`wfs.js`) | `unsafe_point_id`, `user_id`, `track_id`, `timestamp`, `reason_category`, `geometry` (Point) |
| `actual_track` | Aufgezeichnete Wege (roh) | App (`wfs.js`) | `track_id`, `user_id`, `start_time`, `end_time`, `length`, `geometry` (MultiLineString) |
| `matched_track` | Wege auf dem OSM-Fussnetz | Backend (`map_matching.py`) | `track_id` (eindeutig), `geometry`, `length`, `matched_fraction`, `calculated_at` |
| `shortest_path` | Kürzester Weg zwischen Start und Ziel | Backend (`shortest_path.py`) | `shortestpath_id`, `track_id`, `geometry`, `length`, `calculated_at` |
| `routeanalysis` | Ergebnisse pro Weg | Backend + `processing/` | `track_id`, `shortest_path_id`, `circuity_ratio`, `unsafepoint_exposure_actual/shortest/diff`, `gastro_exposure_actual/shortest/diff` |

Wichtig zu wissen:

- **Koordinatensystem:** Die App schickt immer Länge/Breite (**EPSG:4326**). Die Geometrie-Spalten
  haben den allgemeinen Typ `geometry` (ohne festen Typ und SRID). Darum setzen die Python-Skripte
  die SRID mit `ST_SetSRID(..., 4326)` und rechnen für Distanzen in **LV95 (EPSG:2056, Meter)**.
  Im GeoServer müssen die Layer als «Declared SRS» EPSG:4326 haben.
- **Wege mit Unterbrüchen** werden als `MultiLineString` gespeichert (ein Teilstück pro Abschnitt
  ohne Lücke, z. B. wenn die App im Hintergrund war).
- **Meldungen während einer Aufzeichnung** werden erst bei «Stop» gespeichert, damit sie die
  `track_id` des Wegs bekommen. Wird der Weg verworfen oder ist er zu kurz, werden sie mit
  `track_id = NULL` gespeichert.
- **IDs** (`user_id`, `track_id`, `unsafe_point_id`) vergibt die Datenbank selbst, sonst bekommt die
  App beim Speichern keine ID zurück. Einrichten mit `docs/sql/ids_automatisch.sql`.
  `shortest_path.py` vergibt seine IDs selbst (grösste ID + 1), braucht das also nicht.
- **Tabellenname `user`** ist ein reserviertes Wort. Im GeoServer kein Problem, in eigenem SQL aber
  immer `gta26_g1."user"` schreiben (ohne Anführungszeichen meint PostgreSQL den eingeloggten User).
- Die Spalte **`tackingactive`** (Tippfehler im Schema) wird von der App nicht verwendet.
- **Einwilligung** wird nicht gespeichert: Die App lässt sich nur mit Einwilligung starten.

---

## 5. Einrichten und Starten

### Datenbank (einmalig)

In pgAdmin → Query Tool ausführen:
1. `docs/sql/ids_automatisch.sql` (Anleitung in der Datei)
2. `docs/sql/matched_track.sql`

### Frontend

- Die Einstellungen stehen in `frontend/js/config.js`. Mit `enabled: false` läuft die App im
  **Platzhalter-Modus**: Es geht nichts an den Server, die Daten landen nur im Browser
  (in der Browser-Konsole anschauen mit `getPendingData()`).
- Zum Testen `frontend/index.html` im Browser öffnen. Für GPS auf dem Handy muss die Seite über
  **https** laufen.
- Läuft die App über https, muss auch das Backend über https erreichbar sein.

### Backend

1. Conda-Umgebung aktivieren: `conda activate gta26`
2. Fehlende Pakete installieren: `pip install -r backend/requirements.txt`
3. `backend/db_login.json` anlegen (wird an `psycopg2.connect()` übergeben, steht in `.gitignore`):
   ```json
   {
       "host": "…",
       "port": 5432,
       "dbname": "…",
       "user": "…",
       "password": "…"
   }
   ```
4. Starten:
   ```bash
   cd backend
   python app.py
   ```

| URL (lokal) | Was passiert |
|---|---|
| http://localhost:8989/ | `"Safe Steps Backend läuft!"` |
| http://localhost:8989/db_test | Verbindung zur Datenbank prüfen (zeigt PostgreSQL- und PostGIS-Version) |
| http://localhost:8989/map_match/1 | Weg 1 matchen, kürzesten Weg und Circuity Ratio berechnen und speichern |
| http://localhost:8989/map_match_all | alle Wege matchen, die noch nicht in `matched_track` stehen |
| http://localhost:8989/shortest_path_all | kürzesten Weg für alle schon gematchten Wege neu berechnen |

Hinweise zum Map Matching:
- Die App ruft `/map_match/<track_id>` automatisch nach «Stop» auf (wenn `BACKEND_CONFIG.enabled = true`)
  und zeigt danach an, wie gross der Umweg war.
- **Der erste Aufruf dauert einige Minuten:** Das OSM-Fussnetz von Zürich wird heruntergeladen und
  in `backend/data/zurich_walk.graphml` gespeichert. Am besten nach dem Starten einmal
  `/map_match/<eine bestehende track_id>` im Browser aufrufen. Danach geht es schnell.
- Netz neu laden (z. B. nach Änderung von `WALK_FILTER`): `backend/data/zurich_walk.graphml` löschen.
- Wege, die nicht ganz in Zürich liegen: Der Netzausschnitt wird direkt von OSM geladen
  (Zeitlimit 90 s, sonst nur das Zürcher Netz).

### Auswertung (processing)

Die Skripte rechnen immer **alle** Wege neu und können beliebig oft gestartet werden,
z. B. nachdem neue Wege dazugekommen sind. Voraussetzung: Die Wege sind gematcht und haben
einen kürzesten Weg (Schritt 2).

```bash
cd processing
python prossecing_unsafepoints.py
python prossecing_restaurants.py
```

Sie schreiben die Werte pro Weg in `routeanalysis` und die Kennzahlen über alle Wege
(Mittelwert, Median, Anteile, Wilcoxon-Test) in die `results_*.csv`-Dateien im selben Ordner.
Die Login-Daten kommen aus `backend/db_login.json` (die Skripte verwenden `backend/db.py`).

---

## 6. Aufbau des Codes (Konventionen)

Alle Code-Dateien sind gleich aufgebaut:

1. **Kopf** ganz oben: Dateiname – Zweck, was in der Datei passiert, Liste aller Funktionen
   (Python: Docstring `"""…"""`, JavaScript/SQL: Kommentarblock mit `=====`, CSS/HTML: Kommentarblock).
2. **Abschnitte**, markiert mit `------- Titel -------`
   (Python `# -------`, JavaScript `// -------`, CSS `/* ------- … ------- */`).
   Einstellungen (Konstanten) stehen immer im ersten Abschnitt.
3. **Jede Funktion** hat direkt darüber (JavaScript) bzw. direkt darunter (Python-Docstring)
   eine kurze Beschreibung, was sie macht und was sie zurückgibt.

Kommentare und Texte sind auf Deutsch, Namen im Code auf Englisch.

---

## 7. Bekannte Einschränkungen

- «Meine Angaben ändern» aktualisiert die Angaben nur im Browser, nicht in der Datenbank
  (dafür bräuchte es ein WFS-T Update).
- Daten, die im Platzhalter-Modus nur im Browser gespeichert wurden, werden nicht nachträglich hochgeladen.
- Wurde ein User angelegt, als die Datenbank nicht erreichbar war, hat er keine `user_id`.
  Seine Meldungen und Wege haben dann `user_id = NULL`.
- Rundwege (Start = Ziel) haben keinen kürzesten Weg und darum keine Circuity Ratio.
