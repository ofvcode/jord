"""Discover configured adapters, schedule isolated checks and apply ordinary task facts."""

import json
import logging
import math
import pkgutil
from functools import cache
from importlib import import_module

import followup_sources
from followup_sources import Adapter

from .policy import start_by
from .store import get, home, item, key, observe, put, source


@cache
def installed():
    result = {}
    for mod in pkgutil.iter_modules(followup_sources.__path__):
        if mod.name.startswith("_"):
            continue
        try:
            adapter = import_module(f"{followup_sources.__name__}.{mod.name}").ADAPTER
            if not isinstance(adapter, Adapter) or adapter.interval < 60:
                raise ValueError("Invalid source definition")
            result[mod.name] = adapter
        except Exception:
            logging.getLogger(__name__).warning(
                "Skipping unavailable adapter %s", mod.name
            )
    return result


def config_path(slug):
    return home() / "attention" / "sources" / (slug + ".json")


def configured():
    # Only deployed Python modules can be selected. A file or API input alone cannot load code.
    return {slug: a for slug, a in installed().items() if config_path(slug).is_file()}


def read(slug):
    adapter = configured().get(slug)
    if not adapter:
        raise ValueError("Unknown source")
    try:
        return adapter.read(json.loads(config_path(slug).read_text()))
    except Exception as exc:
        return {"failure": str(exc) if str(exc) in adapter.errors else "unavailable"}


def settings(c, slug):
    return get(
        c, "source:" + slug, {"enabled": False, "next_check": 0, "generation": 0}
    )


def initialize(c):
    for slug, adapter in installed().items():
        previous = adapter.legacy_key
        if (
            previous
            and get(c, "source:" + slug) is None
            and get(c, previous) is not None
        ):
            put(
                c,
                "source:" + slug,
                {
                    "enabled": get(c, previous),
                    "next_check": get(c, previous + "_after", 0),
                    "generation": 0,
                },
            )
            c.execute(
                "DELETE FROM meta WHERE k IN (?,?)", (previous, previous + "_after")
            )


def describe(c):
    health = {row["name"]: dict(row) for row in c.execute("SELECT * FROM sources")}
    result = []
    available = configured()
    for slug, adapter in installed().items():
        status = health.pop(
            adapter.name, {"checked": None, "last_ok": None, "detail": ""}
        )
        if slug in available:
            cfg = settings(c, slug)
            result.append(
                dict(
                    status,
                    id=slug,
                    name=adapter.name,
                    description=adapter.description,
                    enabled=cfg["enabled"],
                    next_check=cfg["next_check"],
                )
            )
    return result + sorted(health.values(), key=lambda entry: entry["name"])


def change(c, slug, op, now):
    adapter = configured().get(slug)
    if not adapter or op not in ("check", "on", "off"):
        raise ValueError("Unknown source or operation")
    cfg = settings(c, slug)
    if op == "check" and (not cfg["enabled"] or get(c, "mode") == "paused"):
        raise ValueError("Enable this source and resume checks first")
    if op != "check":
        cfg["enabled"] = op == "on"
        cfg["generation"] += 1
    if op == "off":
        c.execute("DELETE FROM sources WHERE name=?", (adapter.name,))
    cfg["next_check"] = now
    put(c, "source:" + slug, cfg)


def reserve(c, now):
    if get(c, "mode") == "paused":
        return
    due = []
    for slug, adapter in configured().items():
        cfg = settings(c, slug)
        if cfg["enabled"] and cfg["next_check"] <= now:
            due.append((cfg["next_check"], slug))
    if due:
        _, slug = min(due)
        cfg = settings(c, slug)
        cfg["next_check"] = now + installed()[slug].interval
        put(c, "source:" + slug, cfg)
        return slug, cfg["generation"]


def finish(c, ticket, data, now):
    slug, generation = ticket
    cfg = settings(c, slug)
    adapter = configured().get(slug)
    if (
        not adapter
        or not cfg["enabled"]
        or generation != cfg["generation"]
        or get(c, "mode") == "paused"
    ):
        return
    if "failure" in data:
        detail, delay = adapter.errors.get(
            data["failure"], ("Check unavailable. Will retry.", adapter.interval)
        )
        source(c, adapter.name, now, detail, False)
        cfg["next_check"] = now + delay
    else:
        apply_facts(c, slug, data["facts"], now)
        source(c, adapter.name, now, data["detail"][:240])
        # Refresh before preparation time without hot polling.
        checks = [
            start_by(r) - 180
            for r in c.execute(
                "SELECT due,minutes FROM items WHERE origin=? AND status='open' AND due>?",
                (slug, now),
            )
        ]
        cfg["next_check"] = min(
            [now + adapter.interval] + [t for t in checks if t > now + 120]
        )
    put(c, "source:" + slug, cfg)


def apply_facts(c, slug, facts, now):
    for fact in facts:
        parts = fact["identity"]
        status = fact.get("status", "open")
        due = fact.get("due")
        if (
            not isinstance(parts, list)
            or not parts
            or status not in ("open", "waiting", "done", "dropped")
            or (
                due is not None and (not math.isfinite(due) or not 0 < due < 4102444800)
            )
        ):
            raise ValueError("Invalid source observation")
        ident = key(slug, *parts)
        prior = item(c, ident)
        if not prior and (
            status in ("done", "dropped") or (due is not None and due <= now)
        ):
            continue
        observe(
            c,
            ident=ident,
            event=key(ident, now),
            now=now,
            origin=slug,
            title=fact["title"],
            scope=fact["scope"],
            due=due,
            status=status,
            condition=fact.get("condition", ""),
            kind=fact.get("kind", "task"),
            minutes=prior["minutes"] if prior else 0,
            impact=prior["impact"] if prior else "",
            ref=fact.get("ref", ""),
            evidence=fact.get("evidence", ""),
            verified=fact.get("verified", "unknown"),
        )
