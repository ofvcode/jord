"""Bot Chat activity lives outside transcripts and is addressed by item, never session."""

import asyncio
import json
import logging
import socket
import time
import uuid
from urllib.parse import urlparse

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from . import decisions, sources
from .policy import claim_push, tick
from .store import (
    action,
    cancel_decisions,
    cancel_investigations,
    database,
    get,
    item,
    key,
    observe,
    put,
    set_mode,
    transaction,
)

router = APIRouter(prefix="/api/attention")
log = logging.getLogger("jord.attention")


class Change(BaseModel):
    op: str
    id: str = ""
    revision: int | None = None
    decision: int | None = None
    kind: str = "task"
    value: str = Field(default="", max_length=190)
    scope: str = Field(default="Personal", max_length=80)
    due: float | None = Field(default=None, gt=0, lt=4102444800)
    minutes: int = Field(default=0, ge=0, le=1440)
    impact: str = Field(default="", max_length=80)


def state(c):
    mode = get(c, "mode")
    return {
        "mode": mode,
        "since": get(c, "since"),
        "heartbeat": get(c, "heartbeat"),
        "model": get(c, "model", False),
        "reply_context": get(c, "reply_context", False),
        "decisions": get(c, "decisions", False),
        "has_key": decisions.credential().is_file(),
        "wake": get(c, "wake", False),
        "judgments": [
            dict(dict(d), scores=json.loads(d["scores"]))
            for d in c.execute("""
          SELECT d.id,d.item,i.title,d.phase,d.at,d.next_at,d.scores,d.threshold,d.note,d.handoff,d.feedback,d.watch,
          (SELECT a.decision FROM audit a WHERE a.item=d.item AND a.at>=d.at
           AND a.reason='Owner response' ORDER BY a.id LIMIT 1) AS outcome,
          (i.revision=d.revision AND i.status IN ('open','waiting') AND NOT i.ack) AS current
          FROM decisions d JOIN items i ON i.id=d.item WHERE d.scores IS NOT NULL
          ORDER BY d.id DESC LIMIT 50""")
        ],
        "night_push": get(c, "night_push", False),
        "sources": sources.describe(c),
        "items": [
            dict(r)
            for r in c.execute("""SELECT i.id,i.scope,i.title,i.origin,i.kind,
                i.status,i.due,i.minutes,i.impact,i.check_at,i.ack,i.snooze,i.evidence,i.condition,i.revision,
                i.observed,e.expected,p.advice,rt.summary AS reply_timing,rt.reported AS reported_date,
                rt.suggested AS suggested_date,rt.reply_at,n.body,n.reason,n.push,n.mode AS delivery,n.stage,n.at
                FROM items i LEFT JOIN reply_dates rt ON rt.item=i.id LEFT JOIN expectations e ON e.item=i.id LEFT JOIN plans p ON i.id=p.id AND i.revision=p.revision LEFT JOIN notices n ON i.id=n.item AND n.state='open'
                ORDER BY i.status IN ('done','dropped','expired'), n.at IS NULL,
                i.due IS NULL,i.due,i.updated DESC LIMIT 250""")
        ],
        "audit": [
            dict(r)
            for r in c.execute("""SELECT a.*,i.title FROM audit a
                LEFT JOIN items i ON i.id=a.item ORDER BY a.id DESC LIMIT 40""")
        ],
    }


def change(c, req, now):
    if req.op == "mode":
        set_mode(c, req.value, now)
    elif req.op == "feedback":
        decisions.rate(c, req.id, req.decision, req.value, now)
    elif req.op == "source":
        sources.change(c, req.id, req.value, now)
    elif req.op in ("model", "reply_context", "night_push", "decisions", "wake"):
        if req.value not in ("on", "off"):
            raise ValueError("Choose on or off")
        if (
            req.op == "decisions"
            and req.value == "on"
            and not decisions.credential().is_file()
        ):
            raise ValueError("Install the private OpenRouter key first")
        if (
            req.op == "wake"
            and req.value == "on"
            and not (
                get(c, "mode") == "live" and get(c, "model") and decisions.enabled(c)
            )
        ):
            raise ValueError("Live mode and both review models are required")
        if req.op in ("decisions", "model", "wake") and req.value == "off":
            put(c, "wake", False)
            cancel_decisions(c, now)
        put(c, req.op, req.value == "on")
        if req.op == "model" and req.value == "off":
            cancel_investigations(c)
            put(c, "reply_context", False)
            c.execute("DELETE FROM jobs")
    elif req.op == "add":
        if (
            not req.value.strip()
            or not req.scope.strip()
            or (req.due and req.due <= now)
        ):
            raise ValueError(
                "Provide a scope, a task and optionally a future deadline."
            )
        if req.kind not in ("task", "expectation", "goal") or (
            req.kind == "expectation" and not req.due
        ):
            raise ValueError("An expectation needs a time to check")
        ident = uuid.uuid4().hex
        observe(
            c,
            ident=ident,
            event=key(ident),
            scope=req.scope.strip(),
            title=req.value.strip(),
            now=now,
            kind=req.kind,
            status="waiting" if req.kind == "expectation" else "open",
            condition="Expected " + req.value if req.kind == "expectation" else "",
            check=req.due if req.kind == "expectation" else None,
            due=None if req.kind == "expectation" else req.due,
            minutes=req.minutes,
            impact=req.impact,
            evidence="Added in Bot Chat",
        )
        if req.kind == "expectation":
            c.execute("INSERT INTO expectations VALUES (?,?)", (ident, req.due))
    elif req.op == "timing":
        r = item(c, req.id)
        if (
            not r
            or r["revision"] != req.revision
            or r["status"] in ("done", "dropped", "expired")
        ):
            raise ValueError("Refresh this item before editing")
        if r["kind"] == "expectation":
            if not req.due or req.due <= now:
                raise ValueError("Choose a future time")
            c.execute(
                "UPDATE expectations SET expected=? WHERE item=?", (req.due, req.id)
            )
            action(c, req.id, "snooze", now, until=req.due, expected=req.revision)
            return
        if req.due and req.due <= now:
            raise ValueError("Choose a future time")
        observe(
            c,
            ident=req.id,
            event=uuid.uuid4().hex,
            scope=r["scope"],
            title=r["title"],
            now=now,
            origin=r["origin"],
            due=req.due or r["due"],
            minutes=req.minutes,
            impact=req.impact,
            evidence="Owner updated timing",
            status=r["status"],
            condition=r["condition"],
            kind=r["kind"],
            ref=r["source_ref"],
            session=r["seen_session"],
        )
    else:
        if req.revision is None:
            raise ValueError("Missing revision")
        action(c, req.id, req.op, now, until=req.due, expected=req.revision)
    tick(c, now)


def check_request(request):
    origin = request.headers.get("origin")
    if origin and urlparse(origin).netloc != request.headers.get("host"):
        raise HTTPException(403, "Open Follow-ups on your Jord bridge")
    if not database().exists():
        raise HTTPException(503, "Attention worker is not installed")


@router.get("")
def read_state(request: Request):
    check_request(request)
    with transaction(write=False) as c:
        return state(c)


@router.post("")
def update(request: Request, req: Change):
    check_request(request)
    if request.headers.get("x-jord-attention") != "1":
        raise HTTPException(403, "Missing client header")
    try:
        with transaction() as c:
            change(c, req, time.time())
            data = state(c)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as sock:
            sock.setblocking(False)
            sock.sendto(b"1", str(database().parent / "changes.sock"))
    except OSError:
        pass
    return data


async def deliver_once(resolve, push):
    if not database().exists():
        return
    with transaction(write=False) as c:
        if (
            get(c, "mode") != "live"
            or not c.execute(
                "SELECT 1 FROM notices WHERE push IN ('pending','sending') LIMIT 1"
            ).fetchone()
        ):
            return
    if not await asyncio.to_thread(push.list_subscriptions):
        return
    sid = await asyncio.to_thread(resolve, "default")
    if not sid:
        return
    with transaction() as c:
        row = claim_push(c, time.time())
    if not row:
        return
    result = "uncertain"
    try:
        sent = await push.send_notification(
            title="Jord · Follow-up",
            body="A deadline needs your attention.",
            session_id=sid,
            tag="attention-" + row["item"],
            attention_id=row["item"],
        )
        result = (
            "sent"
            if sent["sent"]
            else ("pending" if not sent["total"] else "uncertain")
        )
    finally:
        with transaction() as c:
            if result == "pending" and get(c, "mode") != "live":
                result = "cancelled"
            c.execute(
                """UPDATE notices SET push=? WHERE id=? AND push='sending'""",
                (result, row["id"]),
            )


def valid_wake(ident):
    # A pending turn may have waited behind the owner. Re-check before dispatch.
    with transaction() as c:
        row = c.execute(
            "SELECT * FROM decisions WHERE id=? AND handoff='sent'", (ident,)
        ).fetchone()
        valid = (
            get(c, "mode") == "live"
            and get(c, "wake")
            and get(c, "model")
            and decisions.enabled(c)
            and decisions.still_relevant(c, row, time.time())
        )
        if not valid and row:
            c.execute("UPDATE decisions SET handoff='cancelled' WHERE id=?", (ident,))
        return bool(valid)


async def wake_once(resolve, enqueue):
    with transaction(write=False) as c:
        if (
            not get(c, "wake", False)
            or not c.execute(
                "SELECT 1 FROM decisions WHERE handoff='pending'"
            ).fetchone()
        ):
            return
    sid = await asyncio.to_thread(resolve, "default")
    if not sid:
        return
    with transaction() as c:
        job = decisions.claim(c, time.time())
    if job:
        disposition = "uncertain"
        try:
            enqueue(sid, job[1], profile="default", attention_id=job[0])
            disposition = "sent"
        finally:
            with transaction() as c:
                c.execute(
                    "UPDATE decisions SET handoff=? WHERE id=?", (disposition, job[0])
                )


async def deliver_loop(resolve, push, enqueue=None):
    while True:
        try:
            await deliver_once(resolve, push)
            if enqueue and database().exists():
                await wake_once(resolve, enqueue)
        except Exception as exc:
            log.warning("Attention delivery unavailable (%s)", type(exc).__name__)
        await asyncio.sleep(8)
