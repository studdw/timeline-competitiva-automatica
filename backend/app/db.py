"""Camada de banco: SQLite local/testes e Postgres (Neon) em produção, com pool de conexões."""
import sqlite3
from contextlib import contextmanager
from . import config

IS_PG = config.DATABASE_URL.startswith(("postgres://", "postgresql://"))
PK = "SERIAL PRIMARY KEY" if IS_PG else "INTEGER PRIMARY KEY AUTOINCREMENT"

SCHEMA = f"""
CREATE TABLE IF NOT EXISTS users(
  id {PK}, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, password_hash TEXT NOT NULL,
  role TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL,
  token_version INTEGER NOT NULL DEFAULT 0, must_change_password INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS companies(
  id {PK}, name TEXT UNIQUE NOT NULL, aliases TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS molecules(
  id {PK}, name TEXT UNIQUE NOT NULL, area TEXT NOT NULL, notes TEXT DEFAULT '',
  created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS products(
  id {PK}, molecule_id INTEGER NOT NULL REFERENCES molecules(id) ON DELETE CASCADE,
  company TEXT NOT NULL, brand TEXT DEFAULT '', product_type TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'Ordinária', label TEXT DEFAULT '', presentations TEXT DEFAULT '',
  grp TEXT NOT NULL DEFAULT 'Atual', is_libbs INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0, notes TEXT DEFAULT '', updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events(
  id {PK}, product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL, date TEXT NOT NULL, status TEXT NOT NULL, source TEXT NOT NULL,
  evidence_url TEXT DEFAULT '', notes TEXT DEFAULT '', created_by TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS launch_history(
  id {PK}, area TEXT NOT NULL, company TEXT NOT NULL, product_name TEXT NOT NULL, molecule TEXT NOT NULL,
  product_type TEXT NOT NULL, registration_date TEXT NOT NULL, launch_date TEXT NOT NULL,
  confirmed INTEGER NOT NULL DEFAULT 0, include INTEGER NOT NULL DEFAULT 1, source TEXT DEFAULT '',
  notes TEXT DEFAULT '', updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS market_products(
  id {PK}, area TEXT NOT NULL, company TEXT NOT NULL, product_name TEXT DEFAULT '', molecule TEXT NOT NULL,
  product_type TEXT NOT NULL DEFAULT 'Genérico', form TEXT NOT NULL DEFAULT 'Não informada',
  priority TEXT NOT NULL DEFAULT 'Ordinária', dates_json TEXT NOT NULL DEFAULT '{{}}',
  confirmed INTEGER NOT NULL DEFAULT 0, include INTEGER NOT NULL DEFAULT 1, source TEXT DEFAULT '',
  notes TEXT DEFAULT '', created_by TEXT NOT NULL, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL,
  deleted_at TEXT, deleted_by TEXT);
CREATE TABLE IF NOT EXISTS saved_timelines(
  id {PK}, title TEXT NOT NULL, area TEXT NOT NULL, auto_estimate INTEGER NOT NULL DEFAULT 0,
  include_premissas INTEGER NOT NULL DEFAULT 1, rows_json TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL,
  molecule TEXT NOT NULL DEFAULT '', deleted_at TEXT, deleted_by TEXT);
CREATE TABLE IF NOT EXISTS login_attempts(
  id {PK}, key TEXT NOT NULL, at BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS app_settings(
  key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit_log(
  id {PK}, at TEXT NOT NULL, user_email TEXT NOT NULL, action TEXT NOT NULL, entity TEXT NOT NULL,
  entity_id INTEGER, detail TEXT DEFAULT '');
CREATE INDEX IF NOT EXISTS ix_products_molecule ON products(molecule_id);
CREATE INDEX IF NOT EXISTS ix_events_product ON events(product_id);
CREATE INDEX IF NOT EXISTS ix_history_area ON launch_history(area);
CREATE INDEX IF NOT EXISTS ix_market_area ON market_products(area);
CREATE INDEX IF NOT EXISTS ix_timelines_updated ON saved_timelines(updated_at);
CREATE INDEX IF NOT EXISTS ix_login_key ON login_attempts(key);
"""

_pool = None

def _get_pool():
    global _pool
    if _pool is None:
        from psycopg.rows import dict_row
        from psycopg_pool import ConnectionPool
        _pool = ConnectionPool(
            config.DATABASE_URL, min_size=1, max_size=5, open=True,
            kwargs={"row_factory": dict_row, "prepare_threshold": None},  # obrigatório com o pooler do Neon
            check=ConnectionPool.check_connection, max_idle=240)
    return _pool

def close():
    global _pool
    if _pool is not None:
        _pool.close()
        _pool = None

@contextmanager
def tx():
    if IS_PG:
        with _get_pool().connection() as con:
            yield con
        return
    con = sqlite3.connect(config.DATABASE_URL.replace("sqlite:///", ""))
    con.row_factory = lambda c, r: {d[0]: r[i] for i, d in enumerate(c.description)}
    con.execute("PRAGMA foreign_keys=ON")
    try:
        yield con
        con.commit()
    except Exception:
        con.rollback()
        raise
    finally:
        con.close()

def _sql(s):
    return s.replace("?", "%s") if IS_PG else s

def all_(sql, params=()):
    with tx() as con:
        return con.execute(_sql(sql), params).fetchall()

def one(sql, params=()):
    rows = all_(sql, params)
    return rows[0] if rows else None

def run(sql, params=()):
    with tx() as con:
        cur = con.execute(_sql(sql), params)
        if "RETURNING" in sql.upper():
            return cur.fetchone()["id"]
        return cur.rowcount

def _add_column(con, table, col, ddl):
    """Adiciona coluna em bancos já existentes (deploys anteriores) sem perder dados."""
    if IS_PG:
        con.execute(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS {col} {ddl}")
    else:
        cols = [r["name"] for r in con.execute(f"PRAGMA table_info({table})").fetchall()]
        if col not in cols:
            con.execute(f"ALTER TABLE {table} ADD COLUMN {col} {ddl}")

def init():
    with tx() as con:
        for stmt in [s for s in SCHEMA.split(";") if s.strip()]:
            con.execute(stmt)
        _add_column(con, "users", "token_version", "INTEGER NOT NULL DEFAULT 0")
        _add_column(con, "users", "must_change_password", "INTEGER NOT NULL DEFAULT 0")
        _add_column(con, "saved_timelines", "molecule", "TEXT NOT NULL DEFAULT ''")
        _add_column(con, "saved_timelines", "deleted_at", "TEXT")
        _add_column(con, "saved_timelines", "deleted_by", "TEXT")
        _add_column(con, "market_products", "deleted_at", "TEXT")
        _add_column(con, "market_products", "deleted_by", "TEXT")
