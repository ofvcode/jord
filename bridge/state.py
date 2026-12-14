"""Local state. Only credential digests are retained on the server."""

import hashlib
import os
import secrets
import sqlite3
import time
from pathlib import Path


def digest(secret):
    return hashlib.sha256(secret.encode()).hexdigest()


def uid():
    return secrets.token_hex(16)


def database(root):
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    db = sqlite3.connect(root / "jord.sqlite3", isolation_level=None)
    db.row_factory = sqlite3.Row
    db.executescript("""
    CREATE TABLE IF NOT EXISTS codes(hash TEXT PRIMARY KEY, expires REAL, attempts INTEGER);
    CREATE TABLE IF NOT EXISTS devices(hash TEXT PRIMARY KEY, id TEXT UNIQUE, name TEXT, expires REAL);
    CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY, sid TEXT UNIQUE, title TEXT, model TEXT, updated REAL);
    CREATE TABLE IF NOT EXISTS lines(chat TEXT, body TEXT);
    CREATE INDEX IF NOT EXISTS transcript ON lines(chat);
    CREATE TABLE IF NOT EXISTS uploads(id TEXT PRIMARY KEY, device TEXT, name TEXT, mime TEXT, data BLOB, expires REAL);
    """)
    return db


def issue(db):
    code = secrets.token_hex(8).upper()
    db.execute("DELETE FROM codes")
    db.execute("INSERT INTO codes VALUES(?,?,8)", (digest(code), time.time() + 300))
    return code


def redeem(db, code, name):
    code = code.replace("-", "").strip().upper()
    db.execute("BEGIN IMMEDIATE")
    try:
        accepted = db.execute(
            "DELETE FROM codes WHERE hash=? AND expires>? AND attempts>0",
            (digest(code), time.time()),
        ).rowcount
        if not accepted:
            db.execute("UPDATE codes SET attempts=MAX(0,attempts-1)")
            return None
        token = secrets.token_urlsafe(32)
        db.execute(
            "INSERT INTO devices VALUES (?,?,?,?)",
            (digest(token), uid()[:12], name, time.time() + 90 * 86400),
        )
        return token
    finally:
        db.commit()


def root_dir():
    return (
        Path(os.environ.get("JORD_DATA", Path.home() / ".local/share/jord"))
        .expanduser()
        .resolve()
    )
