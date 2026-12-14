"""Local timing hints from the final answer to an owner commitment.

Keep calendar dates and provenance, never the reply text. A hint can schedule
a check on an existing task, never a hard deadline, push or new task.
"""

import calendar
import re
from datetime import date, datetime, time, timedelta

from .store import DAY, EASTERN, local, record, suppress

_MONTHS = {
    name.lower(): i
    for names in (calendar.month_name, calendar.month_abbr)
    for i, name in enumerate(names)
    if i
}
_DATE = re.compile(
    r"\b(?:(?P<iso>20\d\d-\d\d-\d\d)|(?P<month>"
    + "|".join(_MONTHS)
    + r")\.?\s+(?P<day>\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(?P<year>20\d\d))?)\b",
    re.I,
)
_REPORTED = {
    "Trial ends": r"(?:free )?trial (?:ends|expires)",
    "Renewal": r"(?:renews|renewal(?: date)?|auto-renews|next billing date)",
    "Expiration": r"(?:expires|expiration date)",
    "Deadline": r"(?:deadline|due date|due|closes|cutoff)",
}
_UNCERTAIN = re.compile(
    r"\b(?:if|maybe|possibly|probably|might|guess|hypothetical|example|not|never|unsure|unverified|could be|or)\b|n't\b|[?]",
    re.I,
)


def _day(match, today):
    if match["iso"]:
        result = date.fromisoformat(match["iso"])
    else:
        month = _MONTHS[match["month"].lower()]
        day = int(match["day"])
        year = int(match["year"] or today.year)
        if not match["year"] and (month, day) < (today.month, today.day):
            year += 1
        result = date(year, month, day)
        if not match["year"] and (result - today).days > 183:
            return None
    return result if result >= today else None


def parse_dates(title, answer, at):
    """Accept one clearly labeled event and/or a matching suggested action."""
    text = answer.replace("’", "'").replace("*", "").replace("_", "")
    if _UNCERTAIN.search(text) or re.search(
        r"\d\s*[-–—/]\s*\d{1,2}\b(?!-)", _DATE.sub(" DATE ", text)
    ):
        return None
    matches = list(_DATE.finditer(text))
    if not 1 <= len(matches) <= 2:
        return None
    verb = re.escape(title.split()[0].lower())
    reported = suggested = label = None
    for match in matches:
        try:
            day = _day(match, local(at).date())
        except ValueError:
            return None
        if not day or re.match(
            r"\s*(?:[-–—/]\s*\d|to\s+\d|,?\s*\d{4}\b)", text[match.end() :]
        ):
            return None
        before = text[: match.start()].lower().rstrip(" :\n")
        if re.search(rf"\b{verb}(?: it| this| that)? (?:by|before|on)$", before):
            if suggested:
                return None
            suggested = day
            continue
        kind = next(
            (
                key
                for key, pattern in _REPORTED.items()
                if re.search(rf"\b{pattern}(?: is)?(?: on)?$", before)
            ),
            None,
        )
        if not kind or reported:
            return None
        reported, label = day, kind
    if suggested and reported and suggested > reported:
        return None
    return label, reported, suggested


def watch(c, ident, session, message_id, at):
    """Only the latest matching turn can supply timing for an undated task."""
    if message_id is None:
        return
    c.execute(
        """INSERT INTO reply_wait(item,revision,session,message_id,at)
        SELECT id,revision,?,?,? FROM items WHERE id=? AND origin='owner'
        AND kind='task' AND status='open' AND due IS NULL AND condition=''
        AND ack=0 AND snooze IS NULL AND updated<=?
        AND (check_at=observed+? OR EXISTS (SELECT 1 FROM reply_dates WHERE item=items.id))
        ON CONFLICT(item) DO UPDATE SET revision=excluded.revision,session=excluded.session,
        message_id=excluded.message_id,at=excluded.at WHERE excluded.message_id>reply_wait.message_id""",
        (session, message_id, at, ident, at, DAY),
    )


def apply(c, pending, reply, now):
    task = c.execute(
        """SELECT * FROM items WHERE id=? AND revision=?
                    AND status='open' AND due IS NULL AND ack=0 AND snooze IS NULL""",
        (pending["item"], pending["revision"]),
    ).fetchone()
    if not task:
        return
    dates = parse_dates(task["title"], reply["content"], reply["timestamp"])
    if not dates:
        return
    label, reported, suggested = dates
    target = suggested or reported
    if target < local(now).date():
        return
    parts = []
    if reported:
        parts.append(f"{label} {reported:%b %-d, %Y}")
    if suggested:
        parts.append(f"Suggested action by {suggested:%b %-d, %Y}")
    summary = " · ".join(parts)
    ident = task["id"]
    old = c.execute("SELECT * FROM reply_dates WHERE item=?", (ident,)).fetchone()
    if old and (old["reply_id"] >= reply["id"] or old["summary"] == summary):
        return
    # Calendar arithmetic keeps a 9 am check across daylight-saving changes.
    check = max(
        now, datetime.combine(target - timedelta(days=1), time(9), EASTERN).timestamp()
    )
    c.execute(
        """INSERT OR REPLACE INTO reply_dates
        (item,owner_id,reply_id,reply_at,reported,suggested,summary) VALUES(?,?,?,?,?,?,?)""",
        (
            ident,
            pending["message_id"],
            reply["id"],
            reply["timestamp"],
            reported.isoformat() if reported else None,
            suggested.isoformat() if suggested else None,
            summary,
        ),
    )
    suppress(c, ident)
    c.execute(
        "UPDATE items SET check_at=?,updated=?,revision=revision+1 WHERE id=?",
        (check, now, ident),
    )
    c.execute(
        "UPDATE decisions SET handoff='cancelled' WHERE item=? AND handoff='pending'",
        (ident,),
    )
    record(c, ident, now, "timing", "Jord reply · unverified · " + summary)
