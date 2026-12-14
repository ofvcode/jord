"""Time and evidence drive delivery. Model output has no delivery privilege."""

from .capture import morning
from .store import DAY, WATCH_PREFIX, get, key, label, local, observe, record, suppress


def start_by(r):
    if not r["due"]:
        return None
    margin = 15 if r["minutes"] else 60
    return r["due"] - (margin + r["minutes"]) * 60


def notify(c, r, now, stage, body, why):
    mode = get(c, "mode")
    if mode == "paused" or r["ack"] or (r["snooze"] or 0) > now:
        return
    ident = key(r["id"], r["revision"], stage)
    if c.execute("SELECT 1 FROM notices WHERE id=?", (ident,)).fetchone():
        return
    urgent = stage == "deadline"
    allowed = 7 <= local(now).hour < 23 or get(c, "night_push", False)
    push = "pending" if mode == "live" and urgent else "none"
    if urgent and not allowed:
        why += " Quiet hours apply."
    suppress(c, r["id"])
    c.execute(
        """INSERT INTO notices(id,item,revision,stage,mode,body,reason,at,state,push)
                 VALUES(?,?,?,?,?,?,?,?,'open',?)""",
        (ident, r["id"], r["revision"], stage, mode, body, why, now, push),
    )
    record(c, r["id"], now, "would " + stage if mode == "shadow" else stage, why)


def review(c, r, now):
    due = r["due"]
    if due and now >= due:
        suppress(c, r["id"])
        c.execute(
            "UPDATE items SET status='expired',check_at=NULL,revision=revision+1 WHERE id=?",
            (r["id"],),
        )
        record(c, r["id"], now, "expired", "Cutoff passed. Completion unknown.")
        return
    if (r["snooze"] or 0) > now:
        nxt = r["snooze"]
    elif r["status"] == "candidate":
        # Suggestions stay in the local review list. Inference cannot trigger pushes.
        nxt = now + 7 * DAY
    elif r["ack"] or r["status"] == "started":
        nxt = due or now + 7 * DAY
    elif (r["status"] == "waiting" and r["condition"].startswith(WATCH_PREFIX)
          and (not due or now < start_by(r))):
        notify(c, r, now, "brief", r["title"], r["condition"] + ". Still unconfirmed.")
        nxt = min(now + DAY, start_by(r)) if due else now + DAY
    elif due:
        start = start_by(r)
        prep = start - DAY
        if now < prep:
            nxt = prep
        elif now < start:
            notify(
                c,
                r,
                now,
                "brief",
                f"{r['title']} · due {label(due)}",
                "Within a day of the preparation window.",
            )
            nxt = start
        else:
            verified = r["verified"] if now - r["observed"] <= 600 else "unknown"
            state = {
                "unstarted": "No attempt reported.",
                "draft": "Still a draft.",
            }.get(verified, "Completion is unconfirmed.")
            why = (
                f"Allow {r['minutes']} minutes plus 15 to prepare."
                if r["minutes"]
                else "Within an hour of the due time."
            )
            if r["impact"]:
                why += " " + r["impact"]
            if r["minutes"] and now + r["minutes"] * 60 > due:
                why += " Less time remains than your estimate."
            if get(c, "last_owner_turn", 0) < now - 1800:
                why += morning(c, now)
            notify(
                c, r, now, "deadline", f"{r['title']} · due {label(due)}. {state}", why
            )
            nxt = due
    elif r["status"] == "waiting":
        # An inactive connector is never evidence that a reply failed to arrive.
        if r["kind"] == "expectation":
            expected = c.execute(
                "SELECT expected FROM expectations WHERE item=?", (r["id"],)
            ).fetchone()
            if expected and now < expected[0]:
                nxt = expected[0]
            else:
                notify(
                    c,
                    r,
                    now,
                    "brief",
                    r["title"],
                    "Expected by now. No confirmation recorded. Did it arrive?",
                )
                nxt = now + DAY
            c.execute(
                "UPDATE items SET check_at=?,snooze=NULL WHERE id=?", (nxt, r["id"])
            )
            return
        if r["verified"] == "no_reply" and 0 <= now - r["observed"] <= 600:
            notify(
                c,
                r,
                now,
                "brief",
                r["title"],
                "The thread was checked and no reply was found.",
            )
        elif r["origin"] == "owner" and not r["condition"].endswith(" ships"):
            notify(
                c,
                r,
                now,
                "brief",
                r["title"],
                "Check this condition. No independent confirmation is available.",
            )
        nxt = now + DAY
    else:
        timing = c.execute(
            "SELECT summary FROM reply_dates WHERE item=?", (r["id"],)
        ).fetchone()
        notify(
            c,
            r,
            now,
            "brief",
            r["title"] + (" · " + timing[0] + " (unverified)" if timing else ""),
            "Based on Jord’s reply. Check the dates before acting."
            if timing
            else r["condition"] or "Time to revisit this open intention.",
        )
        nxt = now + 7 * DAY
    c.execute("UPDATE items SET snooze=NULL WHERE id=? AND snooze<=?", (r["id"], now))
    c.execute(
        "UPDATE items SET check_at=? WHERE id=?",
        (min(nxt, due) if due else nxt, r["id"]),
    )


def conflicts(c, now):
    """A shared decision references the underlying tasks. Never close them together."""
    rows = c.execute(
        """SELECT * FROM items WHERE status='open' AND due>? AND due<=?
                        AND minutes>0 AND kind!='conflict' ORDER BY due LIMIT 40""",
        (now, now + DAY),
    ).fetchall()
    active = set()
    for i, b in enumerate(rows):
        for a in rows[:i]:
            if (a["minutes"] + b["minutes"]) * 60 <= b["due"] - now:
                continue
            ident = key("conflict", *sorted([a["id"], b["id"]]), a["due"], b["due"])
            active.add(ident)
            observe(
                c,
                ident=ident,
                event=key(ident, a["revision"], b["revision"]),
                scope="Planning",
                title=f"{a['title']} and {b['title']}",
                origin="planner",
                kind="conflict",
                now=now,
                check=now,
                condition=f"Estimated work exceeds time left before {label(b['due'])}. Review the order.",
                evidence="Two overlapping estimates. Individual deadlines stay independent.",
            )
            break
    for row in c.execute(
        "SELECT id FROM items WHERE kind='conflict' AND status='open'"
    ).fetchall():
        if row[0] not in active:
            suppress(c, row[0])
            c.execute(
                "UPDATE items SET status='expired',check_at=NULL WHERE id=?", (row[0],)
            )


def tick(c, now):
    if get(c, "mode") == "paused":
        return
    conflicts(c, now)
    for r in c.execute(
        "SELECT * FROM items WHERE check_at<=? ORDER BY check_at LIMIT 500", (now,)
    ).fetchall():
        review(c, r, now)


def claim_push(c, now):
    """Reserve at most once. Never replay uncertain external sends after a crash."""
    c.execute(
        "UPDATE notices SET push='uncertain' WHERE push='sending' AND claimed<?",
        (now - 120,),
    )
    if get(c, "mode") != "live":
        return
    row = c.execute(
        """SELECT n.* FROM notices n JOIN items i ON i.id=n.item
        WHERE n.push='pending' AND n.mode='live' AND n.state='open' AND n.revision=i.revision
        AND (i.status='open' OR (i.status='waiting' AND instr(i.condition,?)=1))
        AND i.ack=0 AND coalesce(i.snooze,0)<=? AND i.due>?
        ORDER BY i.due LIMIT 1""",
        (WATCH_PREFIX, now, now),
    ).fetchone()
    if row:
        if not (7 <= local(now).hour < 23 or get(c, "night_push", False)):
            return
        c.execute(
            "UPDATE notices SET push='sending',claimed=? WHERE id=?", (now, row["id"])
        )
        return dict(row)
