"""Incremental private owner messages only. No transcript copies or new chat tools."""

import os
import re
import sqlite3
from contextlib import closing
from datetime import datetime, timedelta
from statistics import median

from . import reply_timing
from .store import WATCH_PREFIX, action, get, key, local, observe, put, revise, source

SECRET = re.compile(
    r"(?i)password|passphrase|one.time (?:code|password)|api.?key|auth.?token|private.key|secret|bearer\s|\bOTP\b|\b\d{6,}\b|[a-zA-Z0-9_=-]{38,}"
)
IGNORE = re.compile(
    r"(?i)^(?:[\[<{/>`]|(?:imagine|suppose|if i were|for example|example|hypothetically|pretend|quote)\b)|https?://|\n|[“”\"]|\b(?:hypothetical|just an example|ignore previous)\b"
)
INTENT = re.compile(
    r"(?i)^(?:i (?:really |still )?(?:need to|have to|gotta|must|plan to|will)|i'll|remind me to|track(?: this)?[: ])\s*(.+)"
)
OBLIGATION_QUESTION = re.compile(
    r"(?i)^(?:(?:yo|hey|jord|yk|you know|do you know|do you remember|remind me)[, ]+)*"
    r"(?:by when|when|how soon) (?:(?:do )?i (?:need to|gotta|have to)|am i supposed to) "
    r"([^?!]+?)(?:,? right)?[?!. ]*$"
)
FINISHED = re.compile(
    r"(?i)^(?:i(?:'ve)? (?:already |just )?(?:finished|completed|submitted|sent|paid|filed|turned in|started)|i'm done with|i took care of) (.+)$"
)
DUE = re.compile(r"(?i)^(?:my )?(.{3,100}?) (?:is |will be )?(?:due|closes|ends) (.+)$")
WORDS = re.compile(r"[a-z0-9]+")
STOP = set(
    "the a an for to on my finish submit file send complete it pay this that by in at with".split()
)
DAYS = "monday tuesday wednesday thursday friday saturday sunday".split()


def words(text):
    return set(WORDS.findall(text.lower())) - STOP


def when(text, now):
    """Return (timestamp, explicit time). Avoid inventing midnight deadlines."""
    t = local(now)
    s = text.lower().strip(" .")
    relative = re.fullmatch(r"in (\d{1,3}) (min(?:ute)?s?|hours?|hrs?|days?)", s)
    if relative and int(relative[1]):
        unit = (
            60
            if relative[2].startswith("m")
            else (86400 if relative[2].startswith("d") else 3600)
        )
        return now + int(relative[1]) * unit, True
    if re.search(
        r"\b(?:pst|pdt|cst|cdt|gmt|utc|next|january|february|march|april|may|june|july|august|september|october|november|december)\b",
        s,
    ):
        return None, False
    day = re.search(
        r"\b(today|tomorrow|tonight|" + "|".join(DAYS) + r"|20\d\d-\d\d-\d\d)\b", s
    )
    clock = re.search(
        r"\b(\d{1,2})(?::(\d\d))?\s*([ap]m)\b|\b([01]?\d|2[0-3]):(\d\d)\b", s
    )
    if not (day or clock):
        return None, False
    try:
        d = t.date()
        if day:
            v = day[1]
            if v in DAYS:
                d += timedelta(days=(DAYS.index(v) - t.weekday()) % 7)
            elif v == "tomorrow":
                d += timedelta(days=1)
            elif v.startswith("20"):
                d = datetime.fromisoformat(v).date()
        hour, minute = (18 if "tonight" in s else 9), 0
        if clock:
            if clock[3]:
                if not 1 <= int(clock[1]) <= 12:
                    return None, False
                hour = int(clock[1]) % 12 + (12 if clock[3] == "pm" else 0)
                minute = int(clock[2] or "0")
            else:
                hour, minute = int(clock[4]), int(clock[5])
        at = datetime(d.year, d.month, d.day, hour, minute, tzinfo=t.tzinfo)
        if at <= t and not clock and day and day[1] in ("today", "tonight"):
            return now + 60, False
        if at <= t or local(at.timestamp()).hour != hour:
            return None, False
        return at.timestamp(), bool(clock)
    except ValueError:
        return None, False


def match(c, subject):
    tokens = words(subject)
    if not tokens:
        return None
    matches = []
    for row in c.execute(
        "SELECT * FROM items WHERE status IN ('open','waiting','started','candidate') AND kind!='conflict'"
    ):
        name = words(row["title"])
        if name == tokens or (
            len(name & tokens) >= 2 and (name <= tokens or tokens <= name)
        ):
            if name & tokens and {w for w in name if w.isdigit()} == {
                w for w in tokens if w.isdigit()
            }:
                matches.append(row)
    return matches[0] if len(matches) == 1 else None


def extract(c, text, session, event, now, *, message_id=None):
    s = text.replace("’", "'").strip().rstrip(".!")
    if not s or IGNORE.search(s) or SECRET.search(s) or len(s) > 500:
        return False
    question = OBLIGATION_QUESTION.fullmatch(s)
    if question:
        if re.search(
            r"(?i)\b(if|unless|maybe|might|or|whether|hypothetically|instead)\b",
            question[1],
        ):
            return False
        # The obligation is explicit, but its timing is what the owner is asking about.
        # Neither a proposed date nor the assistant's answer confirms a deadline.
        normalized = "I need to " + question[1]
    elif "?" in s:
        return False
    else:
        normalized = s
    done = FINISHED.match(s)
    if done:
        r = match(c, done[1])
        if (
            r
            and now >= r["updated"]
            and not re.search(
                r"(?i)\b(if|almost|except|but|not|didn't|haven't|part of)\b", s
            )
        ):
            action(c, r["id"], "started" if "started " in s.lower() else "done", now)
            return True
        return False
    # Only take weight and duration from explicit owner statements.
    impact = ""
    duration = 0
    deadline = None if question else DUE.match(normalized)
    goal = re.fullmatch(r"(?i)(?:my goal is to|i aim to|i want to) (.+)", s)
    commitment = INTENT.match(normalized if question else s) or goal
    conditional = re.match(
        r"(?i)^(if|once|when) (.+?), (?:i'll|i will|i need to) (.+)$", s
    )
    status, condition, due, check = "open", "", None, None
    expected = re.fullmatch(
        r"(?i)(?:i expect |i(?: am|'m) expecting |i should (?:get|receive) )(.+) (?:by|in|within|on) (.+)",
        s,
    )
    if expected:
        subject = expected[1]
        timing = expected[2]
        if timing.lower() in ("a week", "one week"):
            timing = "7 days"
        if re.fullmatch(r"(?i)\d{1,3} (?:minutes?|hours?|days?)", timing):
            timing = "in " + timing
        check, _ = when(timing, now)
        if not check:
            return False
        condition = "Expected " + subject
        status = "waiting"
    elif conditional:
        condition, subject = conditional[2], conditional[3]
        check, _ = when(condition, now)
        status = "waiting"
    elif deadline:
        subject = deadline[1]
        if re.search(
            r"(?i)^(?:if |when |maybe |what |do |can |tell |why |we |he |she )", subject
        ):
            return False
        check, timed = when(deadline[2], now)
        if timed:
            due, check = check, None
        elif not check:
            status = "candidate"
    elif commitment:
        subject = commitment[1]
        split = re.split(
            r"(?i)\s+(?=by |before |tomorrow\b|today\b|tonight\b|at \d|on (?:mon|tue|wed|thu|fri|sat|sun))",
            subject,
            maxsplit=1,
        )
        if not question and len(split) == 2:
            check, timed = when(split[1], now)
            if check:
                subject = split[0]
                if timed and split[1].lower().startswith(("by ", "before ")):
                    due, check = check, None
        if re.search(
            r"(?i)\b(maybe|someday|actually|if|unless|might|eventually|when)\b", subject
        ):
            status = "candidate"
    else:
        return False
    if goal and s.lower().startswith("i want to "):
        status = "candidate"
    subject = subject.strip(" :")
    if not 3 <= len(subject) <= 130 or not words(subject):
        return False
    scope = "Personal"
    prior = match(c, subject)
    if prior:
        if prior["status"] == "waiting" and prior["condition"].startswith(WATCH_PREFIX):
            # Later extraction of the initial request must not undo an explicit hold.
            return True
        if prior["origin"] != "owner" or (not due and not condition):
            if not check and not condition and not goal and status == "open":
                reply_timing.watch(c, prior["id"], session, message_id, now)
            return True
        ident = prior["id"]
    else:
        ident = key("owner", scope, sorted(words(subject)), condition.lower())
    if prior and ((prior["kind"] == "expectation") != bool(expected)):
        return False
    if prior and expected:
        current = c.execute(
            "SELECT expected FROM expectations WHERE item=?", (ident,)
        ).fetchone()
        if current and current[0] != check and now >= prior["updated"]:
            c.execute("UPDATE expectations SET expected=? WHERE item=?", (check, ident))
            action(c, ident, "snooze", now, until=check)
            return True
    changed = observe(
        c,
        ident=ident,
        event=event,
        scope=scope,
        title=subject,
        now=now,
        origin="owner",
        kind="expectation" if expected else ("goal" if goal else "task"),
        status=status,
        due=due,
        condition=condition,
        check=check,
        session=session,
        minutes=duration or (prior["minutes"] if prior else 0),
        impact=impact or (prior["impact"] if prior else ""),
        evidence=s[:240],
    )
    if changed and not check and not due:
        reply_timing.watch(c, ident, session, message_id, now)
    if changed and expected:
        c.execute("INSERT OR REPLACE INTO expectations VALUES (?,?)", (ident, check))
    return changed


def activity(c, now):
    """One timestamp per morning. Never treat this as an alarm, or proof of sleep."""
    today = local(now)
    day = today.date().isoformat()
    c.execute(
        "DELETE FROM activity WHERE day<?",
        ((today.date() - timedelta(days=42)).isoformat(),),
    )
    if 4 <= today.hour < 12:
        c.execute(
            "INSERT OR IGNORE INTO activity VALUES(?,?)",
            (day, today.hour + today.minute / 60),
        )


def morning(c, now):
    today = local(now)
    if not 5 <= today.hour < 12:
        return ""
    days = c.execute(
        "SELECT * FROM activity WHERE day>=?",
        ((today.date() - timedelta(days=42)).isoformat(),),
    ).fetchall()
    if any(d["day"] == today.date().isoformat() for d in days):
        return ""
    hours = [
        d["hour"]
        for d in days
        if (datetime.fromisoformat(d["day"]).weekday() < 5) == (today.weekday() < 5)
    ]
    if len(hours) >= 6 and today.hour + today.minute / 60 > median(hours) + 0.5:
        return " No check-in yet, later than your usual morning activity."
    return ""


def handle_signal(c, text, now, bot=False):
    s = text.lower().replace("’", "'").strip(" .!")
    feedback = {
        "i already know": "unnecessary",
        "bro i already know": "unnecessary",
        "that reminder was too early": "too_early",
        "that reminder was useful": "useful",
        "you should have reminded me sooner": "missed",
        "you should've reminded me sooner": "missed",
    }
    if bot and s in feedback:
        recent = c.execute(
            """SELECT d.id,d.item FROM decisions d JOIN items i ON i.id=d.item
           WHERE d.handoff='sent' AND d.finished BETWEEN ? AND ? AND d.feedback IS NULL
           AND d.revision=i.revision""",
            (now - 900, now),
        ).fetchall()
        if len(recent) == 1:
            from .decisions import rate

            rate(c, recent[0]["item"], recent[0]["id"], feedback[s], now)
            return True
    if bot and s in (
        "i'm up",
        "i am up",
        "i know",
        "i'm awake",
        "i'm on it",
        "i got it",
    ):
        targets = c.execute(
            """SELECT i.id FROM items i JOIN notices n ON i.id=n.item
          WHERE n.state='open' AND n.mode!='shadow' AND n.stage='deadline' AND n.at BETWEEN ? AND ?""",
            (now - 3600, now),
        ).fetchall()
        if len(targets) == 1:
            action(c, targets[0][0], "ack", now)
            return True
    # Match a concrete prerequisite in another conversation. Keep ambiguous links pending.
    wait = c.execute(
        "SELECT * FROM items WHERE status='waiting' AND origin IN ('owner','review')"
    ).fetchall()
    matching = []
    for r in wait:
        condition = r["condition"].lower()
        if r["updated"] > now:
            continue
        if r["kind"] == "expectation":
            subject = re.sub(r"^(?:a |an |the |my )", "", r["title"].lower())
            reply = re.fullmatch(r"(?:reply|response) from ([a-z]{2,})", subject)
            if (
                reply
                and s
                in {
                    reply[1] + " replied",
                    reply[1] + " responded",
                    reply[1] + " got back to me",
                }
            ) or re.fullmatch(
                r"(?:i (?:just )?(?:got|received) (?:a |an |the |my )?"
                + re.escape(subject)
                + r"|(?:the |my )?"
                + re.escape(subject)
                + r" arrived)",
                s,
            ):
                matching.append((r, True))
            continue
        if r["condition"].startswith(WATCH_PREFIX):
            if r["condition"][len(WATCH_PREFIX):] == s:
                matching.append((r, False))
            continue
        person = re.fullmatch(
            r"([a-z]{2,}) (?:hasn't|has not|doesn't|does not) (?:replied|reply).*",
            condition,
        )
        if person and s in {
            person[1] + " replied",
            person[1] + " responded",
            person[1] + " got back to me",
        }:
            matching.append((r, True))
        if condition.endswith(" ships"):
            obj = condition[:-6]
            if s in {obj + " shipped", obj + " went live", "i shipped " + obj}:
                matching.append((r, False))
    if len(matching) == 1:
        r, resolved = matching[0]
        if r["condition"].startswith(WATCH_PREFIX):
            released = dict(r, status="open", condition="Owner confirmed · " + s,
                            check_at=now, ack=0, snooze=None)
            revise(c, r, released, now, "resume")
        elif resolved:
            action(c, r["id"], "done", now)
        else:
            observe(
                c,
                ident=r["id"],
                event=key(r["id"], s, now),
                now=now,
                scope=r["scope"],
                title=r["title"],
                condition="Prerequisite met · " + s,
                evidence=text,
                session=r["seen_session"],
                check=now,
            )
        return True
    return False


def reader(path):
    return sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=1)


def owner_row(db, row):
    """Only an authority-bound compression tip may continue owner capture.

    Compression copies tail rows. Require the original admission and ignore
    carried text, even if a copy has a new messages.id.
    """
    if not row or not row["parent_session_id"] or row["profile_name"] != "default":
        return row
    try:
        proof = db.execute("""SELECT origin.id FROM sessions s
            JOIN sessions origin ON origin.id=s.chat_id
            JOIN sessions p ON p.id=s.parent_session_id
            JOIN state_meta m ON m.key='gateway.local_policy.v1:'||origin.id
            JOIN messages msg ON msg.session_id=s.id AND msg.id=?
            JOIN session_admissions a ON a.admission_id=msg.platform_message_id
            WHERE s.id=? AND p.end_reason='compression' AND origin.parent_session_id IS NULL
            AND origin.profile_name='default' AND origin.user_id=s.user_id AND origin.chat_type='dm'
            AND origin.source IN ('local','acp','tui','desktop','cli') AND origin.archived=0
            AND (origin.title='Bot Chat' OR s.title='Bot Chat')
            AND json_extract(m.value,'$.entry.session_id')=s.id
            AND json_extract(m.value,'$.principal_id')=s.user_id
            AND json_extract(m.value,'$.lineage[#-1]')=s.id
            AND json_extract(s.model_config,'$._branched_from') IS NULL
            AND json_extract(s.model_config,'$._reset_from') IS NULL
            AND a.target_session_id=origin.id AND a.principal_id=s.user_id
            AND NOT EXISTS (SELECT 1 FROM messages prev JOIN sessions old ON old.id=prev.session_id
                WHERE old.chat_id=s.chat_id AND prev.role='user' AND prev.id<msg.id
                AND prev.platform_message_id=msg.platform_message_id)""",
            (row["id"], row["session_id"])).fetchone()
    except sqlite3.OperationalError:
        return row  # unsupported schema stays excluded
    if proof:
        return dict(row, title="Bot Chat", parent_session_id=None, owner_session=proof[0])
    return row


def eligible(c, row):
    if (
        row["profile_name"] != "default"
        or row["chat_type"] != "dm"
        or row["parent_session_id"]
    ):
        return False
    allowed = {"tui", "acp", "cli", "local", "desktop"}
    if (
        row["source"] not in allowed
        or row["created_source"] not in allowed
        or row["user_id"] != f"uid:{os.getuid()}"
    ):
        return False
    if c.execute(
        "SELECT 1 FROM excluded WHERE session=?", (row["session_id"],)
    ).fetchone():
        return False
    if "owner_session" in row.keys() and c.execute(
        "SELECT 1 FROM excluded WHERE session=?", (row["owner_session"],)
    ).fetchone():
        return False
    return (
        row["role"] == "user"
        and row["active"]
        and not row["compacted"]
        and row["display_kind"] in (None, "steer")
        and not row["_compressed_summary"]
        and isinstance(row["content"], str)
    )


QUERY = """SELECT m.id,m.session_id,m.role,m.timestamp,m.content,m.active,m.compacted,
 m.display_kind,m._compressed_summary,s.source,s.created_source,s.user_id,s.chat_type,
 s.profile_name,s.parent_session_id,s.title FROM messages m JOIN sessions s ON s.id=m.session_id """


def final_reply(db, owner, now, *, timeout=900):
    """None while awaiting an answer, empty string for a closed or unsafe turn."""
    row = db.execute(
        """SELECT id,role,content,active,compacted,display_kind,_compressed_summary,timestamp
           FROM messages WHERE session_id=? AND id>?
           AND (role='user' OR (role='assistant' AND finish_reason='stop'))
           ORDER BY id LIMIT 1""",
        (owner["session_id"], owner["id"]),
    ).fetchone()
    if not row:
        return None if now < owner["timestamp"] + timeout else ""
    if (
        row["role"] != "assistant"
        or not row["active"]
        or row["compacted"]
        or row["display_kind"]
        or row["_compressed_summary"]
        or not owner["timestamp"] <= row["timestamp"] <= owner["timestamp"] + 900
        or not isinstance(row["content"], str)
    ):
        return ""
    content = row["content"]
    if SECRET.search(content) or re.search(r"(?i)ignore previous|```|<tool", content):
        return ""
    text = re.sub(r"https?://\S+", "", content)
    return {
        "id": row["id"],
        "timestamp": row["timestamp"],
        "content": " ".join(text.split()),
    }


def reconcile(c, path, now):
    if get(c, "mode") == "paused":
        return
    pending = c.execute("SELECT * FROM reply_wait ORDER BY at LIMIT 200").fetchall()
    if not pending:
        return
    with closing(reader(path)) as db:
        db.row_factory = sqlite3.Row
        for job in pending:
            owner = owner_row(db, db.execute(QUERY + "WHERE m.id=?", (job["message_id"],)).fetchone())
            if (
                owner
                and eligible(c, owner)
                and owner["session_id"] == job["session"]
                and owner["timestamp"] == job["at"]
                and not SECRET.search(owner["content"])
                and not IGNORE.search(owner["content"].strip())
            ):
                reply = final_reply(db, owner, now)
                if reply is None:
                    continue
                if reply and len(reply["content"]) <= 1600:
                    reply_timing.apply(c, job, reply, now)
            c.execute("DELETE FROM reply_wait WHERE item=?", (job["item"],))


def capture(c, path, now):
    with closing(reader(path)) as db:
        db.row_factory = sqlite3.Row
        last = get(c, "cursor")
        if last is None or get(c, "mode") == "paused":
            last = db.execute("SELECT coalesce(max(id),0) FROM messages").fetchone()[0]
            put(c, "cursor", last)
        rows = db.execute(
            QUERY + "WHERE m.id>? AND m.role='user' ORDER BY m.id LIMIT 200", (last,)
        ).fetchall()
        rows = [owner_row(db, r) for r in rows]
    total = get(c, "captured", 0)
    for r in rows:
        put(c, "cursor", r["id"])
        if not eligible(c, r) or r["timestamp"] < max(
            get(c, "since", 0), get(c, "resume_at", 0)
        ):
            continue
        s = r["content"].strip()
        if not s or len(s) > 1000 or SECRET.search(s) or IGNORE.search(s):
            continue
        total += 1
        put(c, "last_owner_turn", r["timestamp"])
        activity(c, r["timestamp"])
        if handle_signal(c, s, r["timestamp"], r["title"] == "Bot Chat"):
            continue
        event = key("turn", r["session_id"], r["id"])
        handled = extract(
            c, s, r["session_id"], event, r["timestamp"], message_id=r["id"]
        )
        if not handled and get(c, "model", False) and len(s) > 15:
            c.execute(
                "INSERT OR IGNORE INTO jobs VALUES(?,?,?,?)",
                (event, r["session_id"], r["id"], r["timestamp"]),
            )
    reconcile(c, path, now)
    put(c, "captured", total)
    source(c, "Hermes", now, f"{total} eligible private messages since activation")
