"""
app.py – Flask server of the Safe Steps backend

This file only contains the routes (URLs). The actual work happens in
separate files: db.py (database), map_matching.py (map matching) and
shortest_path.py (shortest path, circuity ratio).
Structured like app.py and backend.py in the Flask exercise.

Routes:
  GET       /                     Shows that the backend is running
  GET       /db_test              Checks the database connection
  GET/POST  /map_match/<track_id> Matches a track and computes the shortest path
  GET       /map_match_all        Same for all tracks that are not matched yet
  GET       /shortest_path_all    Recomputes the shortest path for all matched tracks

Functions:
  run_shortest_path(track_id)     Shortest path after matching, only reports errors
  create_app()                    Returns the Flask app (for the server)

Start (in the folder backend/):
    python app.py
Then test in the browser:
    http://localhost:8989/
    http://localhost:8989/db_test
    http://localhost:8989/map_match/1
"""
from flask import Flask, jsonify
from flask_cors import CORS  # pip install flask-cors

import db
import map_matching
import shortest_path

# ------- Settings -------

# Local: 8989 (as in the exercise).
# On the server: your number, e.g. 5012 for gta_u12.
PORT = 8989

app = Flask(__name__)
CORS(app, origins=["*", "null"])  # allow requests from the frontend (also from a locally opened HTML file)


# ------- Routes: status -------

@app.route("/", methods=["GET"])
def index_page():
    """Start page: shows that the backend is running."""
    return jsonify("Safe Steps Backend läuft!")


@app.route("/db_test", methods=["GET"])
def db_test():
    """Checks the connection to the database."""
    try:
        versions = db.test_connection()
        return jsonify({"status": "ok", **versions})
    except Exception as err:
        return jsonify({"status": "error", "message": str(err)}), 500


# ------- Routes: map matching and shortest path -------

@app.route("/map_match/<int:track_id>", methods=["GET", "POST"])
def map_match(track_id):
    """Matches a track to the OSM footpath network and stores it in matched_track.
    Called by the app after «Stop» (POST); for testing, the browser works too (GET)."""
    try:
        result = map_matching.match_track(track_id)
        result.update(run_shortest_path(track_id))
        return jsonify({"status": "ok", **result})
    except map_matching.TrackNotFound as err:
        return jsonify({"status": "error", "message": str(err)}), 404
    except map_matching.MapMatchingError as err:
        return jsonify({"status": "error", "message": str(err)}), 422
    except Exception as err:
        app.logger.exception("Map Matching für Weg %s fehlgeschlagen", track_id)
        return jsonify({"status": "error", "message": str(err)}), 500


@app.route("/map_match_all", methods=["GET"])
def map_match_all():
    """Matches all tracks that have no entry in matched_track yet
    (e.g. older tracks or tracks recorded while the backend was not running)."""
    results, errors = [], []
    for track_id in map_matching.unmatched_track_ids():
        try:
            result = map_matching.match_track(track_id)
            result.update(run_shortest_path(track_id))
            results.append(result)
        except Exception as err:
            errors.append({"track_id": track_id, "message": str(err)})
    return jsonify({"status": "ok", "matched": results, "errors": errors})


def run_shortest_path(track_id):
    """Shortest path and circuity ratio right after map matching.
    An error here (e.g. round trip) does not invalidate the matching:
    it is only reported in the response."""
    try:
        return shortest_path.compute_shortest_path(track_id)
    except map_matching.MapMatchingError as err:
        return {"shortest_path_error": str(err)}


@app.route("/shortest_path_all", methods=["GET"])
def shortest_path_all():
    """Recomputes the shortest path for all tracks that are already matched
    (e.g. for tracks matched before this function existed)."""
    df = db.read_sql(f"SELECT track_id FROM {map_matching.SCHEMA}.matched_track ORDER BY track_id")
    results = []
    for track_id in df["track_id"]:
        results.append({"track_id": int(track_id), **run_shortest_path(int(track_id))})
    return jsonify({"status": "ok", "results": results})


# ------- Start -------

def create_app():
    """Returns the Flask app (used by the server, not when starting locally)."""
    return app


if __name__ == "__main__":
    app.run(debug=True, host="localhost", port=PORT)
