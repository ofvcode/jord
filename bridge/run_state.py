"""One chat turn and the snapshot shared by history and WebSocket clients."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

from status_narrator import RunNarratorState

_THINK_OPEN_TAGS = ("<think>", "<thought>")
_THINK_CLOSE_TAGS = ("</think>", "</thought>")


class _ThinkTagSplitter:
    """Stateful streaming filter that routes inline `<think>...</think>` / `<thought>...</thought>`
    blocks out of visible assistant deltas and into reasoning thoughts, even across chunk boundaries."""

    def __init__(self) -> None:
        self._in_think = False
        self._buf = ""

    def feed(self, chunk: str) -> tuple[str, str]:
        if not chunk:
            return "", ""
        data = self._buf + chunk
        self._buf = ""
        vis: List[str] = []
        hid: List[str] = []
        pos = 0
        n = len(data)
        while pos < n:
            lower = data.lower()
            if not self._in_think:
                idx = -1
                matched = ""
                for tag in _THINK_OPEN_TAGS:
                    j = lower.find(tag, pos)
                    if j != -1 and (idx == -1 or j < idx):
                        idx = j
                        matched = tag
                if idx != -1:
                    if idx > pos:
                        vis.append(data[pos:idx])
                    pos = idx + len(matched)
                    self._in_think = True
                    continue
                # Check if tail could be a partial open tag
                lt = data.rfind("<", pos)
                if lt != -1 and (n - lt) < 10:
                    tail = lower[lt:]
                    if any(tag.startswith(tail) for tag in _THINK_OPEN_TAGS):
                        if lt > pos:
                            vis.append(data[pos:lt])
                        self._buf = data[lt:]
                        break
                vis.append(data[pos:])
                break
            else:
                idx = -1
                matched = ""
                for tag in _THINK_CLOSE_TAGS:
                    j = lower.find(tag, pos)
                    if j != -1 and (idx == -1 or j < idx):
                        idx = j
                        matched = tag
                if idx != -1:
                    if idx > pos:
                        hid.append(data[pos:idx])
                    pos = idx + len(matched)
                    self._in_think = False
                    continue
                lt = data.rfind("<", pos)
                if lt != -1 and (n - lt) < 11:
                    tail = lower[lt:]
                    if any(tag.startswith(tail) for tag in _THINK_CLOSE_TAGS):
                        if lt > pos:
                            hid.append(data[pos:lt])
                        self._buf = data[lt:]
                        break
                hid.append(data[pos:])
                break
        return "".join(vis), "".join(hid)

    def flush(self) -> tuple[str, str]:
        rem = self._buf
        self._buf = ""
        if not rem:
            return "", ""
        return ("", rem) if self._in_think else (rem, "")



@dataclass
class SessionRun:
    run_id: str
    session_id: str
    started_at: float
    model: Optional[str]
    user_message: Dict[str, Any]
    status: str = "running"  # running | done | cancelled | error
    activity: str = "thinking"  # thinking | casting | writing | idle
    finished_at: Optional[float] = None
    content: str = ""
    reasoning: str = ""
    tool_calls: List[Dict[str, Any]] = field(default_factory=list)
    steers: List[Dict[str, Any]] = field(default_factory=list)
    used_tokens: Optional[int] = None
    context_window: Optional[int] = None
    error: Optional[str] = None
    task: Optional[asyncio.Task[None]] = None
    last_message_id: Optional[str] = None
    is_subagent: bool = False
    live_status: Optional[str] = None
    live_mood: Optional[str] = None
    live_status_source: Optional[str] = None
    tool_stream: Optional[Dict[str, Any]] = None
    quota_start: Optional[Dict[str, Any]] = None
    quota_delta: Optional[Dict[str, Any]] = None
    quota_task: Optional[asyncio.Task[None]] = field(default=None, repr=False)
    think_splitter: _ThinkTagSplitter = field(default_factory=_ThinkTagSplitter, repr=False)
    narrator: Optional[RunNarratorState] = field(default=None, repr=False)

    def __post_init__(self) -> None:
        if self.narrator is None:
            prompt_text = str((self.user_message or {}).get("content") or "")
            self.narrator = RunNarratorState(
                run_id=self.run_id, user_prompt=prompt_text, turn_started_at=self.started_at
            )

    def snapshot(self) -> Dict[str, Any]:
        return {
            "runId": self.run_id,
            "sessionId": self.session_id,
            "running": self.status == "running",
            "status": self.status,
            "activity": self.activity,
            "liveStatus": self.live_status,
            "liveMood": self.live_mood,
            "toolStream": self.tool_stream,
            "quotaDelta": self.quota_delta,
            "startedAt": self.started_at,
            "finishedAt": self.finished_at,
            "model": self.model,
            "userMessage": self.user_message,
            "content": self.content,
            "reasoning": self.reasoning,
            "toolCalls": list(self.tool_calls),
            "steers": list(self.steers),
            "usedTokens": self.used_tokens,
            "contextWindow": self.context_window,
            "error": self.error,
            "isSubagent": self.is_subagent,
        }


def turn_bounds(messages: List[Dict[str, Any]], started: float, until: float) -> Optional[tuple[int, int]]:
    """Find the first persisted prompt after admission, bounded by the next prompt."""
    start = None
    for i, row in enumerate(messages):
        if row.get("role") != "user" or row.get("steered"):
            continue
        if start is not None:
            return start, i
        if started <= (row.get("timestamp") or 0) <= until:
            start = i
    return (start, len(messages)) if start is not None else None


def mark_interrupted(messages: List[Dict[str, Any]], started: float, ended: float,
                     recent: Optional[SessionRun] = None) -> None:
    """Decorate only this turn. Hermes may save partial output as an ordinary reply."""
    bounds = turn_bounds(messages, started, ended)
    if not bounds:
        if not recent or not recent.user_message.get("id"):
            return
        if messages and (messages[-1].get("timestamp") or 0) >= started:
            return
        messages.append(dict(recent.user_message))
        bounds = len(messages) - 1, len(messages)
    start, end = bounds
    reply = next((row for row in reversed(messages[start + 1:end])
                  if row.get("role") == "assistant" and not row.get("compaction")), None)
    if reply is None:
        reply = {"role": "assistant", "id": f"stopped-{started}", "timestamp": ended,
                 "content": recent.content if recent else ""}
        messages.insert(end, reply)
    if not reply.get("turnStatus"):
        reply.update(interrupted=True, turnStatus={"kind": "interrupted", "label": "Interrupted"})
