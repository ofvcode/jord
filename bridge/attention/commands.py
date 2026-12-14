"""Bounded commands for the authenticated Hermes plugin, over local stdin only."""

import json
import sys
import time
from datetime import datetime
from pathlib import Path

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from attention import investigations, sources
from attention.capture import IGNORE, SECRET, match, words
from attention.policy import start_by
from attention.store import (
    DAY,
    TERMINAL,
    WATCH_PREFIX,
    action,
    get,
    item,
    key,
    local,
    observe,
    revise,
    transaction,
)


def iso(t):
    return local(t).isoformat(timespec="seconds") if t else None


def future(value, now):
    try:
        dt = datetime.fromisoformat(value)
        if dt.tzinfo and now < dt.timestamp() < 4102444800:
            return dt.timestamp()
    except (ValueError, OverflowError, OSError):
        pass
    raise ValueError("Use a future date and time with an explicit UTC offset.")


def describe(c, r):
    data = {
        k: r[k]
        for k in (
            "id",
            "revision",
            "title",
            "scope",
            "kind",
            "origin",
            "status",
            "condition",
            "minutes",
            "impact",
            "ack",
        )
        if r[k]
    }
    for k in ("check_at", "due", "snooze"):
        if r[k]:
            data[k] = iso(r[k])
    if r["kind"] == "expectation":
        expect = c.execute(
            "SELECT expected FROM expectations WHERE item=?", (r["id"],)
        ).fetchone()
        if expect:
            data["expected"] = iso(expect[0])
    if r["verified"] != "unknown":
        data.update(verified=r["verified"], observed=iso(r["observed"]))
    timing = c.execute(
        "SELECT summary FROM reply_dates WHERE item=?", (r["id"],)
    ).fetchone()
    if timing:
        data["unverified_jord_reply"] = timing[0]
    investigation = c.execute(
        "SELECT state,result,updated FROM investigations WHERE item=?", (r["id"],)
    ).fetchone()
    if investigation:
        data["review"] = dict(investigation, updated=iso(investigation["updated"]))
    return data


def status(c, a):
    where = []
    params = []
    if "id" in a:
        where.append("id=?")
        params.append(a["id"])
    elif not a.get("include_closed"):
        where.append("status IN ('open','started','waiting','candidate')")
    if "query" in a:
        where.append("instr(lower(scope||' '||title||' '||condition),lower(?))>0")
        params.append(a["query"])
    limit = a.get("limit", 6)
    rows = c.execute(
        "SELECT * FROM items WHERE "
        + (" AND ".join(where) or "1")
        + " ORDER BY status IN ('done','dropped','expired'), status='candidate',due IS NULL,due,updated DESC,id LIMIT ? OFFSET ?",
        [*params, limit + 1, a.get("offset", 0)],
    ).fetchall()
    health = [
        {
            **{k: s[k] for k in ("name", "id", "enabled") if k in s},
            "checked": iso(s.get("checked")),
            "last_ok": iso(s.get("last_ok")),
        }
        for s in sources.describe(c)
    ]
    return dict(
        mode=get(c, "mode"),
        heartbeat=iso(get(c, "heartbeat")),
        last_eligible_message=iso(get(c, "last_owner_turn")),
        wake_enabled=get(c, "wake", False),
        sources=health,
        items=[describe(c, r) for r in rows[:limit]],
        more=len(rows) > limit,
    )


def history(c, a):
    args = (a.get("id"), a.get("id"), a.get("limit", 4))
    events = c.execute(
        """SELECT item,at,decision,reason FROM audit WHERE (? IS NULL OR item=?)
        ORDER BY at DESC,id DESC LIMIT ?""",
        args,
    )
    rows = c.execute(
        """SELECT d.item,i.title,d.revision,d.at,d.phase,d.note,d.handoff,d.feedback,d.scores,d.threshold
        FROM decisions d JOIN items i ON d.item=i.id WHERE (? IS NULL OR d.item=?)
        ORDER BY d.id DESC LIMIT ?""",
        args,
    )
    return {
        "events": [dict(r, at=iso(r["at"])) for r in events],
        "decisions": [
            dict(
                r,
                at=iso(r["at"]),
                scores=json.loads(r["scores"]) if r["scores"] else None,
            )
            for r in rows
        ],
    }


def track(c, a, session, now):
    title = a["title"]
    scope = a.get("scope", "Personal")
    kind = a.get("kind", "task")
    if not words(title):
        raise ValueError("Use a specific task title.")
    expect = kind == "expectation"
    due, check = a.get("due"), a.get("check_at")
    if expect and (due or not check):
        raise ValueError("An expectation needs check_at and no hard deadline.")
    ident = key("owner", scope, sorted(words(title)), "")
    prior = item(c, ident) or match(c, title)
    if (
        prior
        and prior["id"] != ident
        and "scope" in a
        and scope.casefold() != prior["scope"].casefold()
    ):
        if prior["scope"] not in {"Personal", "Business"}:
            prior = None
    if prior:
        return {"existing": True, "item": describe(c, prior)}
    if due and check:
        raise ValueError("The deadline determines preparation checks. Omit check_at.")
    observe(
        c,
        ident=ident,
        event=key("astp", ident, now),
        title=title,
        scope=scope,
        kind=kind,
        now=now,
        status="waiting" if expect else "open",
        condition="Expected " + title if expect else "",
        minutes=a.get("minutes", 0),
        impact=a.get("impact", ""),
        due=due,
        check=check,
        evidence="Tracked through Bot Chat",
        session=session,
    )
    if expect:
        c.execute("INSERT INTO expectations VALUES (?,?)", (ident, check))
    return {"created": True, "item": describe(c, item(c, ident))}


def edit(c, r, a, now, watch=False):
    ident = r["id"]
    op = a.get("action")
    fields = a.keys() - {"id", "revision", "action"}
    if op and fields != ({"check_at"} if op == "snooze" else set()):
        raise ValueError("Use an action alone, with check_at only for snooze.")
    if op == "reopen":
        if (
            r["status"] not in TERMINAL
            or r["origin"] != "owner"
            or r["kind"] == "expectation"
        ):
            raise ValueError("Only closed owner tasks or goals can be reopened.")
        action(c, ident, op, now)
        return
    if r["status"] in TERMINAL:
        raise ValueError("Already closed.")
    if op in ("ack", "snooze", "started", "confirm"):
        if (op == "confirm") != (r["status"] == "candidate"):
            raise ValueError("Confirm only an accepted suggestion before editing it.")
        action(c, ident, op, now, until=a.get("check_at"))
        return
    if (
        r["origin"] not in ("owner", "review", "planner")
        or r["kind"] == "conflict"
        or r["status"] == "candidate"
    ):
        raise ValueError(
            "Edit only confirmed, locally tracked commitments. Refresh external facts at the source."
        )
    if r["kind"] == "expectation":
        if fields != {"check_at"}:
            raise ValueError("For an expectation, only its check_at can be edited.")
        c.execute(
            "UPDATE expectations SET expected=? WHERE item=?", (a["check_at"], ident)
        )
        action(c, ident, "snooze", now, until=a["check_at"])
        return
    old = r.copy()
    for k in ("title", "scope", "minutes", "impact", "due", "check_at"):
        if k in a:
            r[k] = a[k]
    if op == "clear_due":
        r["due"] = None
        r["check_at"] = now + DAY
    elif op == "resume":
        if r["status"] != "waiting":
            raise ValueError("This item is not waiting.")
        r.update(status="open", condition="", check_at=now)
    elif watch:
        signal = a["signal"].lower().replace("’", "'").strip(" .!")
        if (
            IGNORE.search(signal)
            or "?" in signal
            or len(signal.split()) < 2
            or not words(signal)
        ):
            raise ValueError("Use a specific affirmative statement as the signal.")
        if r["due"] and a["check_at"] >= r["due"]:
            raise ValueError("Choose a check before the existing deadline.")
        r.update(status="waiting", condition=WATCH_PREFIX + signal)
    elif not fields or (r["due"] and "check_at" in fields):
        raise ValueError(
            "Supply a correction. Use snooze to defer a deadline reminder."
        )
    if old == r:
        return
    if watch or op or old["due"] != r["due"] or "check_at" in fields:
        r.update(ack=0, snooze=None)
        c.execute("DELETE FROM reply_wait WHERE item=?", (ident,))
        c.execute("DELETE FROM reply_dates WHERE item=?", (ident,))
    if r["due"] and not r["snooze"]:
        lead = 0 if r["condition"].startswith(WATCH_PREFIX) else DAY
        r["check_at"] = min(r["check_at"] or now, max(now, start_by(r) - lead))
    revise(c, old, r, now, "watch" if watch else op or "update")


def execute(c, name, args, owner, tip, now):
    if c.execute(
        "SELECT 1 FROM excluded WHERE session IN (?,?)", (owner, tip)
    ).fetchone():
        raise ValueError("This conversation is excluded.")
    if get(c, "mode") == "paused":
        raise ValueError("Follow-ups are paused.")
    a = dict(args)
    for k, v in args.items():
        if k in ("due", "check_at"):
            a[k] = future(v, now)
        elif isinstance(v, str) and k not in ("id", "source"):
            if SECRET.search(v) or "\n" in v or "\r" in v or "://" in v:
                raise ValueError("Avoid credentials, links or multiline data.")
            a[k] = v.strip()
    if name == "astp_status":
        return status(c, a)
    if name == "astp_decisions":
        return history(c, a)
    if name == "astp_track":
        return track(c, a, tip, now)
    if name == "astp_investigate" and set(a) == {"source"}:
        sources.change(c, a["source"], "check", now)
        return {"requested": a["source"], "at": iso(now)}
    r = item(c, a.get("id"))
    if not r or r["revision"] != a.get("revision"):
        raise ValueError(
            "Use astp_status for the current id and revision before changing an item."
        )
    if name == "astp_investigate":
        if set(a) != {"id", "revision", "question"} or r["status"] in TERMINAL:
            raise ValueError(
                "Request one review on an active item or supply only a source."
            )
        return {"review": investigations.request(c, r, a["question"], now)}
    if name == "astp_resolve":
        if r["status"] in TERMINAL:
            raise ValueError("Already closed.")
        action(c, r["id"], a["outcome"], now, expected=r["revision"])
    elif name in ("astp_update", "astp_watch"):
        edit(c, r, a, now, watch=name == "astp_watch")
    else:
        raise ValueError("Unknown command.")
    return {"item": describe(c, item(c, r["id"]))}


if __name__ == "__main__":
    name = sys.argv[1]
    args, owner, tip = json.load(sys.stdin)
    try:
        with transaction(write=name not in ("astp_status", "astp_decisions")) as c:
            result = execute(c, name, args, owner, tip, time.time())
    except ValueError as error:
        result = {"error": str(error)}
    print(json.dumps(result))
