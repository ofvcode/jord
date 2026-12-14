"""Owner-local state. Only this database holds decisions. Chats are evidence."""

import hashlib
import json
import os
import sqlite3
import time
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

EASTERN = ZoneInfo(os.environ.get("TZ") or "UTC")
DAY = 86400
WATCH_PREFIX = "Waiting for owner to say · "
TERMINAL = {"done", "dropped", "expired"}
MODES = {"shadow", "cards", "live", "paused"}


def key(*parts):
    return hashlib.sha256(json.dumps(parts).encode()).hexdigest()[:28]


def local(at):
    return datetime.fromtimestamp(at, EASTERN)


def label(at):
    return local(at).strftime("%a %b %-d, %-I:%M %p %Z")


def home():
    return Path(os.environ.get("HERMES_HOME", str(Path.home() / ".hermes")))


def database():
    return home() / "attention" / "active.db"


SCHEMA = """
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events(
 id TEXT PRIMARY KEY, source TEXT NOT NULL, at REAL NOT NULL, item TEXT, reason TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS items(
 id TEXT PRIMARY KEY, scope TEXT NOT NULL, title TEXT NOT NULL, origin TEXT NOT NULL,
 status TEXT NOT NULL, kind TEXT NOT NULL, due REAL, check_at REAL, minutes INTEGER NOT NULL,
 impact TEXT NOT NULL, condition TEXT NOT NULL, evidence TEXT NOT NULL, observed REAL NOT NULL,
 updated REAL NOT NULL, revision INTEGER NOT NULL, ack INTEGER DEFAULT 0, snooze REAL,
 source_ref TEXT NOT NULL, verified TEXT NOT NULL, seen_session TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS scheduled ON items(check_at);
CREATE TABLE IF NOT EXISTS notices(
 id TEXT PRIMARY KEY, item TEXT NOT NULL, revision INTEGER NOT NULL, stage TEXT NOT NULL,
 mode TEXT NOT NULL, body TEXT NOT NULL, reason TEXT NOT NULL, at REAL NOT NULL,
 state TEXT NOT NULL, push TEXT NOT NULL DEFAULT 'none', claimed REAL,
 FOREIGN KEY(item) REFERENCES items(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS notice_item ON notices(item);
CREATE TABLE IF NOT EXISTS audit(
 id INTEGER PRIMARY KEY, item TEXT, at REAL NOT NULL, decision TEXT NOT NULL, reason TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS audit_item ON audit(item,at);
CREATE TABLE IF NOT EXISTS excluded(session TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS sources(
 name TEXT PRIMARY KEY, last_ok REAL, checked REAL, detail TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS jobs(
 id TEXT PRIMARY KEY, session TEXT NOT NULL, message_id INTEGER NOT NULL, at REAL NOT NULL);
CREATE TABLE IF NOT EXISTS reply_wait(
 item TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE, revision INTEGER NOT NULL,
 session TEXT NOT NULL, message_id INTEGER NOT NULL, at REAL NOT NULL);
CREATE TABLE IF NOT EXISTS reply_dates(
 item TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE, owner_id INTEGER NOT NULL,
 reply_id INTEGER NOT NULL, reply_at REAL NOT NULL, reported TEXT, suggested TEXT, summary TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS activity(
 day TEXT PRIMARY KEY, hour REAL NOT NULL);
CREATE TABLE IF NOT EXISTS plans(
 id TEXT PRIMARY KEY, revision INTEGER, advice TEXT, at REAL);
CREATE TABLE IF NOT EXISTS decisions(
 id INTEGER PRIMARY KEY AUTOINCREMENT, item TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL, at REAL NOT NULL, signature TEXT NOT NULL, mode TEXT NOT NULL,
 phase TEXT NOT NULL, next_at REAL NOT NULL, scores TEXT, threshold REAL,
 note TEXT, watch TEXT, feedback TEXT, handoff TEXT, finished REAL);
CREATE INDEX IF NOT EXISTS decision_item ON decisions(item,revision,id);
CREATE INDEX IF NOT EXISTS decision_time ON decisions(at);
CREATE TABLE IF NOT EXISTS investigations(
 item TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE, revision INTEGER NOT NULL,
 question TEXT NOT NULL, requested REAL NOT NULL, state TEXT NOT NULL, updated REAL NOT NULL, result TEXT);
CREATE TRIGGER IF NOT EXISTS retire_investigation AFTER UPDATE OF revision ON items
 WHEN NEW.revision != OLD.revision BEGIN
 DELETE FROM investigations WHERE item=OLD.id;
END;
CREATE TABLE IF NOT EXISTS expectations(
 item TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE, expected REAL NOT NULL);

"""


def get(c, name, default=None):
    row = c.execute("SELECT v FROM meta WHERE k=?", (name,)).fetchone()
    return json.loads(row[0]) if row else default


def put(c, name, value):
    c.execute("INSERT OR REPLACE INTO meta VALUES (?,?)", (name, json.dumps(value)))


def source(c, name, at, detail, ok=True):
    c.execute(
        """INSERT INTO sources VALUES (?,?,?,?) ON CONFLICT(name) DO UPDATE SET
        last_ok=coalesce(excluded.last_ok,sources.last_ok),checked=excluded.checked,detail=excluded.detail""",
        (name, at if ok else None, at, detail),
    )


def record(c, item, now, decision, reason):
    c.execute(
        "INSERT INTO audit(item,at,decision,reason) VALUES (?,?,?,?)",
        (item, now, decision, reason),
    )


def item(c, ident):
    row = c.execute("SELECT * FROM items WHERE id=?", (ident,)).fetchone()
    return dict(row) if row else None


@contextmanager
def transaction(path=None, *, init=False, write=True):
    path = Path(path or database())
    if init:
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        path.touch(mode=0o600, exist_ok=True)
    db = sqlite3.connect(path.as_uri() + "?mode=rw", uri=True, timeout=4)
    try:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        if init:
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript(SCHEMA)
        db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
        if init and get(db, "mode") is None:
            put(db, "mode", "shadow")
            put(db, "since", time.time())
        yield db
        db.commit()
    finally:
        db.close()


def suppress(c, ident):
    c.execute(
        """UPDATE notices SET state='retired',push=CASE WHEN push='pending' THEN 'cancelled'
                 ELSE push END WHERE item=? AND state='open'""",
        (ident,),
    )


def revise(c, old, r, now, reason):
    """Keep an existing deadline receipt when only the task or its hold changes."""
    ident = r["id"]
    carry = c.execute(
        """SELECT id,body,stage FROM notices WHERE item=? AND state='open'
             AND revision=?""",
        (ident, old["revision"]),
    ).fetchone()
    if (
        carry
        and old["due"] == r["due"]
        and (
            carry["stage"] == "deadline"
            or all(
                old[k] == r[k] for k in ("status", "condition", "check_at", "minutes")
            )
        )
    ):
        body = carry["body"]
        if body.startswith(old["title"]):
            body = r["title"] + body[len(old["title"]) :]
        c.execute(
            "UPDATE notices SET revision=?,body=? WHERE id=?",
            (old["revision"] + 1, body, carry["id"]),
        )
        if carry["stage"] == "deadline":
            r["check_at"] = r["due"]
    else:
        suppress(c, ident)
    c.execute(
        """UPDATE items SET title=:title,scope=:scope,minutes=:minutes,impact=:impact,due=:due,
        status=:status,condition=:condition,check_at=:check_at,ack=:ack,snooze=:snooze,
        updated=:now,observed=:now,revision=revision+1 WHERE id=:id""",
        dict(r, now=now),
    )
    c.execute(
        "UPDATE decisions SET handoff='cancelled' WHERE item=? AND handoff='pending'",
        (ident,),
    )
    record(c, ident, now, reason, "Owner response")


def cancel_decisions(c, now):
    c.execute(
        "UPDATE decisions SET phase='cancelled' WHERE phase IN ('checking','queued','thinking')"
    )
    c.execute("UPDATE decisions SET handoff='cancelled' WHERE handoff='pending'")


def cancel_investigations(c):
    c.execute(
        "UPDATE investigations SET state='cancelled' WHERE state IN ('queued','running')"
    )


def set_mode(c, mode, now):
    if mode not in MODES:
        raise ValueError("Unknown mode")
    if get(c, "mode") == mode:
        return
    put(c, "mode", mode)
    put(c, "wake", False)
    cancel_decisions(c, now)
    c.execute("UPDATE notices SET push='cancelled' WHERE push='pending'")
    c.execute("DELETE FROM jobs")
    if mode == "paused":
        cancel_investigations(c)
        c.execute("DELETE FROM reply_wait")
        put(c, "paused_at", now)
    elif get(c, "paused_at"):
        put(c, "resume_at", now)
        put(c, "paused_at", None)
    record(c, None, now, "mode", mode)


def action(c, ident, op, now, *, until=None, expected=None):
    r = item(c, ident)
    if not r or (expected is not None and r["revision"] != expected):
        raise ValueError("This item changed. Refresh before trying again.")
    if op == "forget":
        c.execute("DELETE FROM plans WHERE id=?", (ident,))
        c.execute("DELETE FROM items WHERE id=?", (ident,))
        c.execute("DELETE FROM audit WHERE item=?", (ident,))
        c.execute("UPDATE events SET item=NULL WHERE item=?", (ident,))
        return
    if op == "reopen":
        if r["due"] and r["due"] <= now:
            c.execute("UPDATE items SET due=NULL WHERE id=?", (ident,))
            status, check = "open", now + DAY
        else:
            status, check = "open", now
    elif r["status"] in TERMINAL:
        return
    elif op in ("done", "dropped"):
        status, check = op, None
    elif op in ("ack", "snooze", "started", "confirm"):
        status = {"started": "started", "confirm": "open"}.get(op, r["status"])
        check = r["check_at"]
        if op == "snooze":
            if not until or until <= now:
                raise ValueError("Choose a future time")
            check = min(until, r["due"] or until)
        elif op == "confirm":
            check = now
        elif (
            op == "ack"
            and r["due"]
            and now < r["due"] - (r["minutes"] + (15 if r["minutes"] else 60)) * 60
        ):
            # Acknowledging a briefing shouldn't consume the last useful start alert.
            op = "brief_ack"
            check = r["due"] - (r["minutes"] + (15 if r["minutes"] else 60)) * 60
        elif op == "started":
            check = r["due"] or now + DAY
    else:
        raise ValueError("Unknown response")
    suppress(c, ident)
    c.execute(
        """UPDATE items SET status=?,check_at=?,ack=?,snooze=?,updated=?,revision=revision+1
                 WHERE id=?""",
        (
            status,
            check,
            int(op in ("ack", "started")),
            until if op == "snooze" else None,
            now,
            ident,
        ),
    )
    c.execute(
        "UPDATE decisions SET handoff='cancelled' WHERE item=? AND handoff='pending'",
        (ident,),
    )
    record(c, ident, now, op, "Owner response")


def observe(
    c,
    *,
    ident,
    event,
    scope,
    title,
    now,
    origin="owner",
    kind="task",
    due=None,
    minutes=0,
    impact="",
    condition="",
    check=None,
    verified="unknown",
    evidence="",
    ref="",
    session="",
    status="open",
    occurred=None,
):
    """Attach a fact, preserving acknowledgments across freshness-only updates."""
    occurred = occurred if occurred is not None else now
    if not c.execute(
        "INSERT OR IGNORE INTO events VALUES (?,?,?,?,?)",
        (event, origin, occurred, ident, verified),
    ).rowcount:
        return False
    prev = item(c, ident)
    if prev:
        if prev["status"] in ("done", "dropped") or occurred < prev["observed"]:
            return False
        if (
            prev["status"] == "expired"
            and kind != "conflict"
            and (not due or due <= now)
        ):
            return False
        if prev["status"] == "started" and status == "open":
            status = "started"
        material = (
            prev["due"],
            prev["status"],
            prev["condition"],
            prev["minutes"],
            prev["impact"],
        ) != (due, status, condition, minutes, impact)
        if not material:
            c.execute(
                """UPDATE items SET verified=?,observed=?,evidence=?,seen_session=coalesce(nullif(?,''),seen_session)
                      WHERE id=?""",
                (verified, occurred, evidence[:320], session, ident),
            )
            return False
        suppress(c, ident)
        if due or condition:
            c.execute("DELETE FROM reply_dates WHERE item=?", (ident,))
    r = (prev["revision"] + 1) if prev else 1
    if status in TERMINAL:
        check = None
    elif check is None:
        check = now if due else now + (7 * DAY if condition else DAY)
    if check is not None and due:
        check = min(check, due)
    c.execute(
        """INSERT INTO items VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,NULL,?,?,?)
              ON CONFLICT(id) DO UPDATE SET title=excluded.title, status=excluded.status,
              due=excluded.due, check_at=excluded.check_at, minutes=excluded.minutes,
              impact=excluded.impact, condition=excluded.condition, evidence=excluded.evidence,
              observed=excluded.observed, updated=excluded.updated, revision=excluded.revision,
              ack=0,snooze=NULL, verified=excluded.verified, seen_session=excluded.seen_session,
              source_ref=excluded.source_ref,kind=excluded.kind""",
        (
            ident,
            scope[:90],
            title[:160],
            origin,
            status,
            kind,
            due,
            check,
            minutes,
            impact[:90],
            condition[:220],
            evidence[:320],
            occurred,
            now,
            r,
            ref,
            verified,
            session,
        ),
    )
    record(c, ident, now, status, "Updated evidence" if prev else "New responsibility")
    return True
