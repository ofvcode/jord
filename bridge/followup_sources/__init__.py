"""Installed read-only adapters. A source returns facts, never delivery instructions."""

from collections.abc import Callable
from dataclasses import dataclass, field


@dataclass(frozen=True)
class Adapter:
    name: str
    description: str
    read: Callable[[dict], dict]
    interval: int = 3600
    errors: dict[str, tuple[str, int]] = field(default_factory=dict)
    legacy_key: str | None = None
    shared_browser: bool = False
