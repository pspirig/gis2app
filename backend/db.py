"""
db.py – Datenbank-Zugriff für das Safe-Steps-Backend

Alle anderen Python-Dateien (Backend und processing/) holen sich die Daten
über diese Datei. So steht der Verbindungs-Code nur an einer Stelle.
Aufbau wie backend.py aus der Flask-Übung:
  - Login-Daten kommen aus db_login.json (nicht im Code, nicht auf GitHub)
  - Verbindung mit psycopg2
  - Abfragen mit pandas über eine SQLAlchemy-Engine

Funktionen:
  load_db_login()           Liest die Login-Daten aus db_login.json
  get_engine()              Gibt die Datenbank-Engine zurück (wird nur einmal erstellt)
  read_sql(query, params)   SELECT-Abfrage → pandas-DataFrame
  execute(query, params)    Schreibende Abfrage (INSERT, UPDATE, DELETE) mit commit
  test_connection()         PostgreSQL- und PostGIS-Version abfragen
"""
import json
import os

import pandas as pd
import psycopg2
from sqlalchemy import create_engine

# ------- Einstellungen -------

# Pfad relativ zu dieser Datei: funktioniert egal, aus welchem Ordner app.py gestartet wird
DB_LOGIN_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "db_login.json")

# Die Engine wird nur einmal erstellt und dann wiederverwendet
# (in der Übung wurde sie bei jedem Aufruf neu erstellt).
_engine = None


# ------- Verbindung -------

def load_db_login():
    """Liest die Login-Daten aus db_login.json."""
    with open(DB_LOGIN_FILE, "r", encoding="utf-8") as f:
        return json.load(f)


def get_engine():
    """Gibt die Datenbank-Engine zurück (wird beim ersten Aufruf erstellt)."""
    global _engine
    if _engine is None:
        dblogin = load_db_login()

        def get_con():
            """Öffnet eine neue Verbindung mit den Login-Daten."""
            return psycopg2.connect(**dblogin)

        _engine = create_engine("postgresql+psycopg2://", creator=get_con)
    return _engine


# ------- Abfragen -------

def read_sql(query, params=None):
    """Führt eine SELECT-Abfrage aus und gibt das Ergebnis als pandas-DataFrame zurück.

    Werte nie direkt in den SQL-Text einsetzen, sondern als params übergeben:
        read_sql("SELECT * FROM t WHERE id = %(id)s", params={"id": 5})
    """
    return pd.read_sql(query, get_engine(), params=params)


def execute(query, params=None):
    """Führt eine schreibende Abfrage aus (INSERT, UPDATE, DELETE).
    Die Änderung wird sofort gespeichert (commit). Parameter wie bei read_sql."""
    with get_engine().begin() as conn:
        conn.exec_driver_sql(query, params or {})


def test_connection():
    """Prüft, ob die Datenbank erreichbar ist, und gibt die PostgreSQL- und PostGIS-Version zurück."""
    df = read_sql("SELECT version() AS postgres, postgis_version() AS postgis")
    return {
        "postgres": df["postgres"].iloc[0],
        "postgis": df["postgis"].iloc[0],
    }
