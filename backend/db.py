"""
db.py – Database access for the Safe Steps backend

All other Python files (backend and processing/) get their data through
this file, so the connection code exists in one place only.
Structured like backend.py from the Flask exercise:
  - Login data comes from db_login.json (not in the code, not on GitHub)
  - Connection with psycopg2
  - Queries with pandas via an SQLAlchemy engine

Functions:
  load_db_login()           Reads the login data from db_login.json
  get_engine()              Returns the database engine (created only once)
  read_sql(query, params)   SELECT query → pandas DataFrame
  execute(query, params)    Writing query (INSERT, UPDATE, DELETE) with commit
  test_connection()         Queries the PostgreSQL and PostGIS versions
"""
import json
import os

import pandas as pd
import psycopg2
from sqlalchemy import create_engine

# ------- Settings -------

# Path relative to this file: works no matter from which folder app.py is started
DB_LOGIN_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "db_login.json")

# The engine is created only once and then reused
# (in the exercise it was created anew on every call).
_engine = None


# ------- Connection -------

def load_db_login():
    """Reads the login data from db_login.json."""
    with open(DB_LOGIN_FILE, "r", encoding="utf-8") as f:
        return json.load(f)


def get_engine():
    """Returns the database engine (created on the first call)."""
    global _engine
    if _engine is None:
        dblogin = load_db_login()

        def get_con():
            """Opens a new connection with the login data."""
            return psycopg2.connect(**dblogin)

        _engine = create_engine("postgresql+psycopg2://", creator=get_con)
    return _engine


# ------- Queries -------

def read_sql(query, params=None):
    """Runs a SELECT query and returns the result as a pandas DataFrame.

    Never insert values directly into the SQL text, pass them as params:
        read_sql("SELECT * FROM t WHERE id = %(id)s", params={"id": 5})
    """
    return pd.read_sql(query, get_engine(), params=params)


def execute(query, params=None):
    """Runs a writing query (INSERT, UPDATE, DELETE).
    The change is saved immediately (commit). Parameters as in read_sql."""
    with get_engine().begin() as conn:
        conn.exec_driver_sql(query, params or {})


def test_connection():
    """Checks whether the database is reachable and returns the PostgreSQL and PostGIS versions."""
    df = read_sql("SELECT version() AS postgres, postgis_version() AS postgis")
    return {
        "postgres": df["postgres"].iloc[0],
        "postgis": df["postgis"].iloc[0],
    }
