"""Session-scoped run manager, gateway reconciliation, streaming, steering, and approvals."""

from __future__ import annotations

import asyncio
from collections import deque
import run_host as host
import base64
import json
import re
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import WebSocket
from run_gateway import (
    _gateway_active_sessions,
    _gateway_interrupt_session,
    _gateway_steer_session,
)
from run_quota import finalize_quota_tracker, start_quota_tracker
from run_state import SessionRun, mark_interrupted, turn_bounds
from run_stream import RunStream

_JORD_PROMPT_METHODS = frozenset({
    "secret",
    "sudo",
    "vault.unlock_prompt",
    "vault.save_login",
    "vault.code",
    "clarify",
    "approval",
})


class SessionRunManager:
    """Keeps Hermes ACP prompt runs alive independent of individual WebSockets
    so phone sleep, app reload, or Tailscale drops never kill or lose live turns."""

    def __init__(self) -> None:
        self._runs: Dict[str, SessionRun] = {}
        # UI receipts only. Never replay guidance or put it into the model transcript.
        self._receipts: deque[tuple[str, str, float, Dict[str, Any]]] = deque(maxlen=128)
        self._subscribers: Dict[str, set[WebSocket]] = {}
        self._hidden_viewers: set[WebSocket] = set()
        self.stream = RunStream(self.broadcast, self.has_viewers)
        self._passive_timers: Dict[str, tuple[str, asyncio.Task[None]]] = {}
        # Attached Hermes gateway viewers per active chat session for interactive srq-* prompts
        # (secret, sudo, vault.*, clarify, approval).
        self._prompt_watchers: Dict[str, asyncio.Task[None]] = {}
        self._prompt_clients: Dict[str, Any] = {}
        self._prompt_detach_timers: Dict[str, asyncio.Task[None]] = {}
        self._open_requests: Dict[str, Dict[str, Dict[str, Any]]] = {}
        self._request_seen_at: Dict[str, float] = {}
        # Live context-compression state per chat (drives the top-bar "Compressing memory…").
        self._compression: Dict[str, Dict[str, Any]] = {}
        # Serialized per-session FIFO queue for internal webhook wakes (never interrupts a live turn)
        self._wake_queues: Dict[str, asyncio.Queue[Dict[str, Any]]] = {}
        self._wake_workers: Dict[str, asyncio.Task[None]] = {}

    async def handle_unsolicited_update(self, profile: str, session_id: str, update: dict[str, Any]) -> None:
        """Forward unsolicited gateway updates (e.g. native `message_agent` background wake-up replies
        or incoming teammate DMs) live to any connected WebSocket viewing that Bot Chat."""
        kind = update.get("sessionUpdate")
        if kind not in (
            "user_message_chunk",
            "agent_message_chunk",
            "agent_thought_chunk",
            "tool_call",
            "tool_call_update",
            "tool_stream",
            "plan",
            "usage_update",
        ):
            return
        if not self._subscribers.get(session_id):
            return
        host._session_profiles[session_id] = profile
        run = self._runs.get(session_id)
        # If an active user-initiated turn owns this session, its own on_update handles it.
        if run and run.task and not run.task.done():
            return
        # A new user/background-wake message marks a clean turn boundary for any lingering passive run
        # whose idle watcher hasn't settled yet, preventing two turns' content from concatenating.
        if kind == "user_message_chunk":
            if run and run.status == "running" and run.task is None and (run.content or run.reasoning or run.tool_calls):
                run.status = "done"
                run.activity = "idle"
                run.finished_at = time.time()
                self._stop_narrator(run)
                finalize_quota_tracker(self.broadcast, session_id, run)
                self._runs.pop(session_id, None)
                await self.broadcast(
                    session_id,
                    {
                        "type": "done",
                        "runId": run.run_id,
                        "stopReason": "end_turn",
                        "timestamp": run.finished_at,
                        "usedTokens": run.used_tokens,
                        "contextWindow": run.context_window,
                        "model": run.model,
                    },
                )
            return
        if not run or run.status != "running":
            # Never spawn a ghost run solely from a trailing usage_update (e.g. right after turn completion
            # or session attach). Forward usage only if a run is already active, or broadcast directly.
            if kind == "usage_update":
                used = update.get("used", 0)
                size = update.get("size") or host._estimate_context_window(
                    host.acp_pool.get(profile).get_session_meta(session_id).get("model")
                )
                await self.broadcast(
                    session_id,
                    {"type": "usage", "usedTokens": used, "contextWindow": size},
                )
                return
            # Suppress trailing late chunks arriving within 1.2s of a just-finished turn unless it's a new tool_call
            if (
                run is not None
                and run.finished_at is not None
                and (time.time() - run.finished_at) < 1.2
                and kind != "tool_call"
            ):
                return
            now = time.time()
            run = SessionRun(
                run_id=f"bg-{uuid.uuid4().hex[:10]}",
                session_id=session_id,
                started_at=now,
                model=host.acp_pool.get(profile).get_session_meta(session_id).get("model"),
                user_message={"id": "", "role": "user", "content": "", "timestamp": now},
            )
            self._runs[session_id] = run
            await self.broadcast(
                session_id,
                {
                    "type": "turn_start",
                    "runId": run.run_id,
                    "timestamp": run.started_at,
                    "model": run.model,
                },
            )
            await self.stream.narrate(session_id, run, event="turn_start")
            start_quota_tracker(self.broadcast, session_id, run)
        await self.stream.apply(session_id, run, update)
        self._ensure_external_watcher(session_id, run.run_id)

    def _ensure_external_watcher(self, session_id: str, run_id: str) -> None:
        """Monitor a gateway-owned turn via `session.active_list` until it genuinely finishes
        (never prematurely marking it idle during long silent tool calls like browser_exec)."""
        existing = self._passive_timers.get(session_id)
        if existing:
            watched_id, task = existing
            if not task.done():
                if watched_id == run_id:
                    return
                task.cancel()

        async def _watch(rid: str) -> None:
            idle_strikes = 0
            last_sub_sig: Optional[tuple[int, int]] = None
            try:
                while True:
                    cur = self._runs.get(session_id)
                    poll_s = 2.5 if (cur and cur.is_subagent) else 2.0
                    await asyncio.sleep(poll_s)
                    cur = self._runs.get(session_id)
                    if not cur or cur.run_id != rid or cur.status != "running":
                        return
                    if cur.task is not None:
                        return
                    profile = host._profile_for_session(session_id)
                    active = await _gateway_active_sessions(profile, force=True)
                    if self._runs.get(session_id) is not cur or cur.status != "running":
                        return
                    entry = active.get(session_id)
                    if entry is not None:
                        idle_strikes = 0
                        if cur.is_subagent:
                            sig = (int(entry.get("message_count") or 0), int(entry.get("last_msg_id") or 0))
                            if last_sub_sig is not None and sig != last_sub_sig:
                                await self.broadcast(
                                    session_id,
                                    {
                                        "type": "subagent_progress",
                                        "runId": rid,
                                        "messageCount": sig[0],
                                        "lastMsgId": sig[1],
                                    },
                                )
                            last_sub_sig = sig
                        continue
                    idle_strikes += 1
                    has_active_tool = any(
                        tc.get("status") in ("in_progress", "pending") for tc in cur.tool_calls
                    )
                    # Subagents write ended_at atomically, and turns that already streamed final text
                    # with no active tool settle after 1 strike (~2s) so rapid background wakes never overlap.
                    required_strikes = (
                        1 if (cur.is_subagent or (not has_active_tool and bool(cur.content.strip()))) else 2
                    )
                    if idle_strikes < required_strikes:
                        continue
                    cur.status = "done"
                    cur.activity = "idle"
                    cur.finished_at = time.time()
                    self._stop_narrator(cur)
                    finalize_quota_tracker(self.broadcast, session_id, cur)
                    await self.broadcast(
                        session_id,
                        {
                            "type": "done",
                            "runId": rid,
                            "stopReason": "end_turn",
                            "timestamp": cur.finished_at,
                            "usedTokens": cur.used_tokens,
                            "contextWindow": cur.context_window,
                            "model": cur.model,
                        },
                    )
                    return
            except asyncio.CancelledError:
                pass
            finally:
                if self._passive_timers.get(session_id) == (rid, asyncio.current_task()):
                    self._passive_timers.pop(session_id, None)

        self._passive_timers[session_id] = (run_id, asyncio.create_task(_watch(run_id)))

    async def sync_gateway_run(self, session_id: str) -> Optional[SessionRun]:
        """Reconcile in-memory run tracking with the live Hermes gateway authority so turns
        started externally (Telegram, delegation wakeups, subagents, Bot Mode, or pre-restart)
        show as actively working in Jord and stream live updates."""
        cur = self._runs.get(session_id)
        if cur and cur.status == "running" and cur.task and not cur.task.done():
            return cur
        profile = host._profile_for_session(session_id)
        was_running = cur is not None and cur.status == "running"
        active_map = await _gateway_active_sessions(profile, force=True)
        # A new prompt may have started or finished while the gateway was answering.
        if self._runs.get(session_id) is not cur or (was_running and cur.status != "running"):
            return self._runs.get(session_id) if self._has_active_run(session_id) else None
        entry = active_map.get(session_id)
        if entry:
            # session.active_list can still report the stopped execution while it drains.
            if (cur and cur.status == "cancelled" and cur.finished_at
                    and time.time() - cur.finished_at < 10
                    and float(entry.get("turn_started_at") or 0) <= cur.finished_at):
                return None
            is_sub = bool(entry.get("is_subagent") or entry.get("source") == "subagent")
            if not is_sub:
                # Ensure the ACP viewer is attached to this session so live updates stream in
                async def _attach() -> None:
                    try:
                        await host.acp_pool.get(profile).ensure_session_loaded(session_id)
                    except Exception:
                        host.logger.debug("Background ACP attach failed for %s", session_id, exc_info=True)

                asyncio.create_task(_attach())

            if cur and cur.status == "running":
                if is_sub:
                    cur.is_subagent = True
                self._ensure_external_watcher(session_id, cur.run_id)
                return cur

            now = time.time()
            turn_ts = float(entry.get("turn_started_at") or 0)
            if not turn_ts:
                if is_sub:
                    turn_ts = float(entry.get("started_at") or now)
                else:
                    # `entry["started_at"]` from session.active_list is the SESSION creation time
                    # (potentially days ago), not the current turn's start time. Use the latest
                    # user message timestamp for this session so elapsed timers and message
                    # overlays stay anchored to the active turn.
                    latest_user_ts = 0.0
                    try:
                        conn = host._open_state_db(profile)
                        try:
                            urow = conn.execute(
                                "SELECT timestamp FROM messages WHERE session_id = ? AND role = 'user' "
                                "ORDER BY id DESC LIMIT 1",
                                (session_id,),
                            ).fetchone()
                            if urow and urow["timestamp"]:
                                latest_user_ts = float(urow["timestamp"])
                        finally:
                            conn.close()
                    except Exception:
                        latest_user_ts = 0.0
                    if latest_user_ts and (now - latest_user_ts) < 21600:
                        turn_ts = latest_user_ts
                    else:
                        last_act = float(entry.get("last_activity_at") or 0)
                        turn_ts = last_act if (last_act and (now - last_act) < 21600) else now
            started_at = turn_ts
            model = entry.get("model") or host.acp_pool.get(profile).get_session_meta(session_id).get("model")
            run = SessionRun(
                run_id=f"{'sub' if is_sub else 'gw'}-{uuid.uuid4().hex[:10]}",
                session_id=session_id,
                started_at=started_at,
                model=model,
                activity="thinking",
                user_message={"id": "", "role": "user", "content": "", "timestamp": started_at},
                is_subagent=is_sub,
            )
            if run.narrator is not None:
                run.live_status = run.narrator.default_thinking_phrase()
                run.live_mood = "thinking"
            self._runs[session_id] = run
            self._ensure_external_watcher(session_id, run.run_id)
            start_quota_tracker(self.broadcast, session_id, run)
            return run

        # Gateway reports idle: settle any stale external run
        if cur and cur.status == "running" and cur.task is None:
            cur.status = "done"
            cur.activity = "idle"
            cur.finished_at = time.time()
            self._stop_narrator(cur)
            finalize_quota_tracker(self.broadcast, session_id, cur)
        return None

    _hydrate_narrator_context = staticmethod(RunStream.hydrate_context)

    def _stop_narrator(self, run: Optional[SessionRun]) -> None:
        if not run or not run.narrator:
            return
        t = run.narrator.classify_task
        if t and not t.done():
            t.cancel()
        run.narrator.classify_task = None


    def has_viewers(self, session_id: str) -> bool:
        # The visible web sidebar also consumes labels for background chats.
        return host.app_events.has_subscribers or any(
            ws not in self._hidden_viewers for ws in self._subscribers.get(session_id, ())
        )

    def set_visible(self, session_id: str, ws: WebSocket, visible: bool) -> None:
        if visible:
            self._hidden_viewers.discard(ws)
        elif ws in self._subscribers.get(session_id, ()):
            self._hidden_viewers.add(ws)

    def subscribe(self, session_id: str, ws: WebSocket) -> None:
        self._subscribers.setdefault(session_id, set()).add(ws)
        detach = self._prompt_detach_timers.pop(session_id, None)
        if detach and not detach.done():
            detach.cancel()
        self.ensure_prompt_watcher(session_id)

    def _prune_old_runs(self, max_age_s: float = 1800.0) -> None:
        """Evict finished runs with no active WS subscribers so large buffered transcripts don't leak RAM."""
        cutoff = time.time() - max_age_s
        for sid in list(self._runs.keys()):
            r = self._runs.get(sid)
            if r is None or r.status == "running":
                continue
            if self._subscribers.get(sid):
                continue
            if float(r.finished_at or r.started_at or 0) < cutoff:
                self._runs.pop(sid, None)

    def unsubscribe(self, session_id: str, ws: WebSocket) -> None:
        self._hidden_viewers.discard(ws)
        subs = self._subscribers.get(session_id)
        if subs:
            subs.discard(ws)
            if not subs:
                self._subscribers.pop(session_id, None)
                self._schedule_prompt_watcher_stop(session_id)
        self._prune_old_runs()

    def ensure_prompt_watcher(self, session_id: str) -> None:
        """Keep a lightweight gateway viewer attached while any Jord client is viewing `session_id`
        so Hermes interactive prompts (`secret`, `sudo`, `vault.*`, `clarify`, `approval`) arrive live
        and can be answered directly on that subscribed gateway WebSocket."""
        if not self._watch_wanted(session_id):
            return
        existing = self._prompt_watchers.get(session_id)
        if existing and not existing.done():
            return
        self._prompt_watchers[session_id] = asyncio.create_task(self._prompt_watcher_loop(session_id))

    def _watch_wanted(self, session_id: str) -> bool:
        return bool(self._subscribers.get(session_id)) or self._has_active_run(session_id)

    def _schedule_prompt_watcher_stop(self, session_id: str) -> None:
        prev = self._prompt_detach_timers.pop(session_id, None)
        if prev and not prev.done():
            prev.cancel()

        async def _stop_after_grace() -> None:
            try:
                await asyncio.sleep(8.0)
                if self._watch_wanted(session_id):
                    return
                task = self._prompt_watchers.pop(session_id, None)
                if task and not task.done():
                    task.cancel()
                self._prompt_clients.pop(session_id, None)
                self._open_requests.pop(session_id, None)
            except asyncio.CancelledError:
                pass
            finally:
                if self._prompt_detach_timers.get(session_id) is asyncio.current_task():
                    self._prompt_detach_timers.pop(session_id, None)

        self._prompt_detach_timers[session_id] = asyncio.create_task(_stop_after_grace())

    def get_open_requests(self, session_id: str) -> List[Dict[str, Any]]:
        reqs = dict(self._open_requests.get(session_id) or {})
        # Also include any open Grok Bot prompts targeting this session (or broadcast)
        if host.GROK_BOTS_ENABLED:
            try:
                core = host._load_grok_core()
                for gp in core.list_open_prompts(session_id):
                    pid = gp["id"]
                    if pid not in reqs:
                        reqs[pid] = {
                            "id": pid,
                            "method": "clarify",
                            "params": {
                                "session_id": session_id,
                                "question": f"[{gp['bot_name']}] {gp['question']}",
                                "choices": gp.get("options") or [],
                                "allow_custom": bool(gp.get("allow_custom", True)),
                                "grok_bot": gp["bot_name"],
                            },
                        }
            except Exception:
                pass
        return list(reqs.values())

    async def push_grok_prompt(
        self,
        prompt_id: str,
        bot_name: str,
        question: str,
        options: List[str],
        allow_custom: bool,
        session_id: str = "",
    ) -> List[str]:
        item = {
            "id": prompt_id,
            "method": "clarify",
            "createdAt": self._stamp(prompt_id),
            "params": {
                "session_id": session_id,
                "question": f"[{bot_name}] {question}",
                "choices": options,
                "allow_custom": allow_custom,
                "grok_bot": bot_name,
            },
        }
        targets: List[str] = []
        if session_id and self._subscribers.get(session_id):
            targets = [session_id]
        else:
            targets = [sid for sid, subs in self._subscribers.items() if subs]
            if session_id and session_id not in targets:
                targets.append(session_id)
        for sid in targets:
            self._open_requests.setdefault(sid, {})[prompt_id] = item
            await self.broadcast(sid, {"type": "server_request", "request": item})
        return targets

    async def compression_started(self, session_id: str, text: str = "") -> None:
        cur = self._compression.get(session_id)
        if cur and cur.get("state") == "running":
            return
        m = re.search(r"~?([\d,]{4,}) tokens", text or "")
        before = int(m.group(1).replace(",", "")) if m else None
        before_sum_id = await asyncio.to_thread(host._latest_compaction_summary_id, session_id)
        state = {
            "state": "running",
            "startedAt": time.time(),
            "before": before,
            "beforeSummaryId": before_sum_id,
        }
        self._compression[session_id] = state
        await self.broadcast(session_id, {"type": "compression", **state})

    async def compression_finished(self, session_id: str) -> None:
        cur = self._compression.get(session_id)
        if not cur or cur.get("state") != "running":
            return
        stats = await asyncio.to_thread(
            host._compression_stats,
            session_id,
            cur.get("startedAt") or 0,
            cur.get("beforeSummaryId"),
        )
        done_at = time.time()
        state = {**cur, **stats, "state": "done", "doneAt": done_at}
        if not state.get("before") and stats.get("foldedTokens"):
            state["before"] = stats["foldedTokens"]
        if not stats.get("noop") and stats.get("summaryId"):
            try:
                meta = host._load_meta()
                anchors = meta.setdefault("compactionAnchors", {})
                sess_anchors = anchors.setdefault(session_id, {})
                sess_anchors[str(stats["summaryId"])] = {
                    "at": done_at,
                    "afterId": stats.get("afterId"),
                }
                host._save_meta(meta)
            except Exception:
                host.logger.debug("Could not persist compaction anchor for %s", session_id, exc_info=True)
        self._compression[session_id] = state
        await self.broadcast(session_id, {"type": "compression", **state})

    def compression_state(self, session_id: str) -> Optional[Dict[str, Any]]:
        cur = self._compression.get(session_id)
        if not cur:
            return None
        if cur.get("state") == "done" and time.time() - (cur.get("doneAt") or 0) > 8:
            return None
        if cur.get("state") == "running" and time.time() - (cur.get("startedAt") or 0) > 900:
            return None  # a lost "done" event must never leave the mascot squishing forever
        return {"type": "compression", **cur}

    def _stamp(self, request_id: str) -> float:
        seen = self._request_seen_at.get(request_id)
        if seen is None:
            seen = time.time()
            self._request_seen_at[request_id] = seen
        return seen

    async def _add_approval_prompt(self, session_id: str, prompt: Dict[str, Any]) -> None:
        pid = prompt.get("prompt_id")
        if prompt.get("kind", "approval") != "approval" or not isinstance(pid, str) or not pid:
            return
        rid = f"apr-{pid}"
        bucket = self._open_requests.setdefault(session_id, {})
        if rid in bucket:
            return
        params: Dict[str, Any] = {
            "session_id": session_id,
            "command": prompt.get("command") or "",
            "description": prompt.get("description") or "",
            "choices": prompt.get("choices") or ["once", "deny"],
            "prompt_id": pid,
            "execution_generation": prompt.get("execution_generation"),
        }
        if prompt.get("timeout_s"):
            params["timeout_s"] = prompt["timeout_s"]
        edit = prompt.get("edit")
        if isinstance(edit, dict):
            params["edit_path"] = str(edit.get("path") or edit.get("file_path") or "")
        item = {"id": rid, "method": "approval", "params": params, "createdAt": self._stamp(rid)}
        bucket[rid] = item
        await self.broadcast(session_id, {"type": "server_request", "request": item})

    async def _sync_approval_prompts(self, session_id: str, prompts: List[Any]) -> None:
        live_ids = set()
        for p in prompts:
            if isinstance(p, dict) and p.get("kind") == "approval" and p.get("prompt_id"):
                live_ids.add(f"apr-{p['prompt_id']}")
                await self._add_approval_prompt(session_id, p)
        for rid in [k for k in list((self._open_requests.get(session_id) or {}).keys()) if k.startswith("apr-")]:
            if rid not in live_ids:
                await self._drop_request(session_id, rid, "resolved")

    async def _drop_request(self, session_id: str, request_id: str, reason: str) -> None:
        bucket = self._open_requests.get(session_id)
        if bucket and bucket.pop(request_id, None) is not None:
            self._request_seen_at.pop(request_id, None)
            await self.broadcast(session_id, {"type": "server_request_cancel", "id": request_id, "reason": reason})

    def inbox_items(self) -> List[Dict[str, Any]]:
        """Every request waiting on the owner, across all chats (newest last)."""
        out: List[Dict[str, Any]] = []
        for sid, bucket in list(self._open_requests.items()):
            for rid, item in list(bucket.items()):
                out.append({"sessionId": sid, "createdAt": item.get("createdAt") or self._stamp(rid),
                            "request": {k: v for k, v in item.items() if k != "createdAt"}})
        out.sort(key=lambda x: x["createdAt"])
        return out

    async def respond_to_server_request(
        self,
        session_id: str,
        request_id: str,
        result: Dict[str, Any],
    ) -> bool:
        """Write a JSON-RPC response frame directly back onto the session's attached gateway WebSocket,
        or settle a Grok Bot interactive prompt (`gbp-*`).
        SECURITY: Never log or persist `result` (it may carry secrets, sudo passwords, or vault credentials)."""
        if not isinstance(request_id, str):
            return False
        if request_id.startswith("gbp-"):
            try:
                core = host._load_grok_core()
                cancelled = bool(result.get("cancelled"))
                answer = result.get("answer")
                if answer is None:
                    answer = result.get("value") or ""
                if isinstance(answer, (dict, list)):
                    answer = json.dumps(answer, ensure_ascii=False)
                core.resolve_pending_prompt(request_id, str(answer), cancelled=cancelled)
                for sid, bucket in list(self._open_requests.items()):
                    if request_id in bucket:
                        bucket.pop(request_id, None)
                        await self.broadcast(
                            sid,
                            {"type": "server_request_cancel", "id": request_id, "reason": "resolved"},
                        )
                return True
            except Exception:
                host.logger.debug("Failed resolving grok prompt %s", request_id, exc_info=True)
                return False
        if request_id.startswith("apr-"):
            item = (self._open_requests.get(session_id) or {}).get(request_id)
            client = self._prompt_clients.get(session_id)
            if not item or client is None:
                return False
            p = item["params"]
            choice = str(result.get("choice") or "deny")
            if choice not in (p.get("choices") or []):
                choice = "deny"
            try:
                await client.rpc("approval.respond", session_id=session_id, prompt_id=p["prompt_id"],
                                 execution_generation=p["execution_generation"], choice=choice)
            except Exception:
                host.logger.info("approval.respond failed for %s", session_id, exc_info=True)
                return False
            await self._drop_request(session_id, request_id, "resolved")
            return True
        if not request_id.startswith("srq-"):
            return False
        client = self._prompt_clients.get(session_id)
        if client is None:
            return False
        try:
            frame = json.dumps({"jsonrpc": "2.0", "id": request_id, "result": result}, ensure_ascii=False)
            await client.websocket.send(frame)
            reqs = self._open_requests.get(session_id)
            if reqs:
                reqs.pop(request_id, None)
            await self.broadcast(
                session_id,
                {"type": "server_request_cancel", "id": request_id, "reason": "resolved"},
            )
            host.logger.debug("Settled gateway server request %s for session %s", request_id, session_id)
            return True
        except Exception:
            host.logger.debug("Failed sending server request response %s for %s", request_id, session_id, exc_info=True)
            return False

    async def _prompt_watcher_loop(self, session_id: str) -> None:
        backoff = 1.5
        try:
            from hermes_cli.gateway_client import (
                GATEWAY_WS_PROTOCOL,
                GatewayClient,
                GatewayRPCError,
                _session_ticket,
                gateway_ws_target,
            )
            from hermes_cli.gateway_runtime import discover_gateway_endpoint
            from websockets.asyncio.client import connect
        except Exception:
            return

        try:
            while self._watch_wanted(session_id):
                profile = host._profile_for_session(session_id)
                home = host._profile_home(profile).resolve()
                try:
                    discovery = await asyncio.to_thread(discover_gateway_endpoint, home, timeout=4)
                    if discovery.state != "ready" or discovery.endpoint is None:
                        await asyncio.sleep(min(backoff, 6.0))
                        backoff = min(backoff * 1.5, 6.0)
                        continue
                    endpoint = discovery.endpoint
                    ticket = await asyncio.to_thread(_session_ticket, home, endpoint)
                    url, protocols = gateway_ws_target(endpoint, ticket)
                    async with connect(url, subprotocols=protocols, open_timeout=8, max_size=8 * 1024 * 1024, proxy=None) as ws:
                        if ws.subprotocol != GATEWAY_WS_PROTOCOL:
                            await asyncio.sleep(3.0)
                            continue
                        async with GatewayClient(ws) as client:
                            sub_id: Optional[str] = None
                            try:
                                resumed = await client.rpc("session.resume", session_id=session_id, omit_messages=True)
                                sub_id = resumed.get("subscription_id")
                                self._prompt_clients[session_id] = client
                                backoff = 1.5

                                # Replay any open interactive prompts currently waiting on this session
                                open_reqs = resumed.get("open_requests") or []
                                active_ids: set[str] = set()
                                bucket = self._open_requests.setdefault(session_id, {})
                                for entry in open_reqs:
                                    if not isinstance(entry, dict):
                                        continue
                                    rid = entry.get("id")
                                    method = entry.get("method")
                                    params = entry.get("params") if isinstance(entry.get("params"), dict) else {}
                                    if isinstance(rid, str) and rid.startswith("srq-") and method in _JORD_PROMPT_METHODS:
                                        active_ids.add(rid)
                                        item = {"id": rid, "method": method, "params": params, "createdAt": self._stamp(rid)}
                                        bucket[rid] = item
                                        await self.broadcast(session_id, {"type": "server_request", "request": item})
                                # Withdraw any stale cached requests that are no longer open on the authority
                                for stale_id in [k for k in list(bucket.keys()) if k not in active_ids]:
                                    bucket.pop(stale_id, None)
                                    await self.broadcast(
                                        session_id,
                                        {"type": "server_request_cancel", "id": stale_id, "reason": "resolved"},
                                    )

                                # Pending approvals (Hermes "controls") waiting on this session right now
                                await self._sync_approval_prompts(session_id, resumed.get("prompts") or [])

                                while self._watch_wanted(session_id):
                                    try:
                                        frame = await asyncio.wait_for(client.events.get(), 5.0)
                                    except asyncio.TimeoutError:
                                        continue
                                    if isinstance(frame, Exception):
                                        break
                                    if not isinstance(frame, dict):
                                        continue
                                    rid = frame.get("id")
                                    method = frame.get("method")
                                    if isinstance(rid, str) and rid.startswith("srq-") and method in _JORD_PROMPT_METHODS:
                                        params = frame.get("params") if isinstance(frame.get("params"), dict) else {}
                                        req_sid = params.get("session_id")
                                        if req_sid and req_sid != session_id:
                                            continue
                                        item = {"id": rid, "method": method, "params": params, "createdAt": self._stamp(rid)}
                                        self._open_requests.setdefault(session_id, {})[rid] = item
                                        await self.broadcast(session_id, {"type": "server_request", "request": item})
                                    elif method == "event":
                                        ev_params = frame.get("params") if isinstance(frame.get("params"), dict) else {}
                                        ev_type = ev_params.get("type")
                                        if ev_type == "status.update":
                                            payload = ev_params.get("payload") if isinstance(ev_params.get("payload"), dict) else {}
                                            kind = str(payload.get("kind") or "")
                                            if kind == "compacting":
                                                await self.compression_started(session_id, str(payload.get("text") or ""))
                                            elif kind == "compacted":
                                                await self.compression_finished(session_id)
                                            continue
                                        if ev_type in ("approval.request", "approval.settled"):
                                            ev_sid = ev_params.get("session_id")
                                            if ev_sid and ev_sid != session_id:
                                                continue
                                            payload = ev_params.get("payload") if isinstance(ev_params.get("payload"), dict) else {}
                                            if ev_type == "approval.request":
                                                await self._add_approval_prompt(session_id, payload)
                                            else:
                                                await self._drop_request(session_id, f"apr-{payload.get('prompt_id')}", "resolved")
                                            continue
                                        if ev_type == "request.cancel":
                                            ev_sid = ev_params.get("session_id")
                                            if ev_sid and ev_sid != session_id:
                                                continue
                                            payload = ev_params.get("payload") if isinstance(ev_params.get("payload"), dict) else {}
                                            cancel_id = payload.get("id")
                                            if isinstance(cancel_id, str) and cancel_id:
                                                bucket = self._open_requests.get(session_id)
                                                if bucket:
                                                    bucket.pop(cancel_id, None)
                                                await self.broadcast(
                                                    session_id,
                                                    {
                                                        "type": "server_request_cancel",
                                                        "id": cancel_id,
                                                        "reason": str(payload.get("reason") or "cancelled"),
                                                    },
                                                )
                            finally:
                                if self._prompt_clients.get(session_id) is client:
                                    self._prompt_clients.pop(session_id, None)
                                if sub_id:
                                    try:
                                        await asyncio.wait_for(
                                            client.rpc("session.detach", session_id=session_id, subscription_id=sub_id),
                                            timeout=2.0,
                                        )
                                    except Exception:
                                        pass
                except asyncio.CancelledError:
                    raise
                except GatewayRPCError as exc:
                    # e.g. brand-new session not yet persisted on gateway; retry quietly while viewed
                    host.logger.debug("Prompt watcher resume for %s returned %s", session_id, exc)
                    await asyncio.sleep(min(backoff, 5.0))
                    backoff = min(backoff * 1.5, 5.0)
                except Exception:
                    host.logger.debug("Prompt watcher loop error for %s", session_id, exc_info=True)
                    await asyncio.sleep(min(backoff, 5.0))
                    backoff = min(backoff * 1.5, 5.0)
        except asyncio.CancelledError:
            pass
        finally:
            if self._prompt_watchers.get(session_id) is asyncio.current_task():
                self._prompt_watchers.pop(session_id, None)

    def is_running(self, session_id: str) -> bool:
        return self._has_active_run(session_id)

    def run_started_at(self, session_id: str) -> Optional[float]:
        """When the app-started turn now running began (None for idle chats or gateway-owned turns)."""
        return self._runs[session_id].started_at if self._has_active_run(session_id) else None

    def get_run_model(self, session_id: str) -> Optional[str]:
        run = self._runs.get(session_id)
        return run.model if run else None

    def get_live_status(self, session_id: str) -> tuple[Optional[str], Optional[str]]:
        if self._has_active_run(session_id):
            run = self._runs[session_id]
            return run.live_status, run.live_mood
        return None, None

    def get_active_snapshot(self, session_id: str) -> Optional[Dict[str, Any]]:
        if self._has_active_run(session_id):
            return self._runs[session_id].snapshot()
        return None

    def get_ws_connect_state(self, session_id: str) -> Dict[str, Any]:
        run = self._runs.get(session_id)
        if self._has_active_run(session_id) and run is not None:
            return {"type": "run_state", **run.snapshot()}
        return {
            "type": "run_state",
            "sessionId": session_id,
            "running": False,
            "lastFinishedAt": run.finished_at if run else None,
            "lastRunId": run.run_id if run else None,
        }

    async def broadcast(self, session_id: str, payload: Dict[str, Any]) -> None:
        ptype = payload.get("type")
        if ptype in ("turn_start", "done", "cancelled", "error"):
            host.app_events.publish("chats", session_id, {"event": ptype})
            if ptype == "done":
                host.app_events.publish("quota", session_id)
        elif ptype in ("status_update", "status"):
            host.app_events.publish("status", session_id, {"text": payload.get("status") or payload.get("text")})
        elif ptype in ("server_request", "server_request_cancel"):
            host.app_events.publish("inbox", session_id)
        elif ptype == "wakeups_updated":
            host.app_events.publish("chats", session_id, {"event": "wakeups"})
        subs = list(self._subscribers.get(session_id) or ())
        if not subs:
            return
        raw = json.dumps(payload, ensure_ascii=False)
        dead: List[WebSocket] = []
        for ws in subs:
            try:
                await ws.send_text(raw)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.unsubscribe(session_id, ws)

    def reconcile_history(self, session_id: str, messages: List[Dict[str, Any]], cm: Dict[str, Any]) -> None:
        """Merge display-only state after reading the canonical Hermes transcript."""
        current = self._runs.get(session_id)
        stops = list(cm.get("interruptedTurns") or [])
        recent = None
        if current and current.status == "cancelled" and current.finished_at:
            stop = [current.started_at, current.finished_at]
            if stop not in stops:
                stops.append(stop)
            if time.time() - current.finished_at < 30:
                recent = current
        for started, ended in stops:
            mark_interrupted(messages, started, ended,
                             recent if recent and recent.started_at == started else None)

        used = set()
        for sid, rid, started, steer in self._receipts:
            if sid != session_id:
                continue
            if current and current.run_id == rid and current.status == "running" and steer in current.steers:
                continue  # active snapshot owns queued guidance
            bounds = turn_bounds(messages, started, steer["timestamp"])
            if not bounds:
                continue
            start, end = bounds
            insert = start + 1
            for index in range(start + 1, end):
                row = messages[index]
                if row.get("steered"):
                    insert = index + 1
                    if row.get("content", "").strip() == steer["text"] and id(row) not in used:
                        used.add(id(row))
                        break
            else:
                row = {"role": "user", "steered": True, "displayKind": "steer_unconfirmed",
                       "id": steer["id"], "content": steer["text"], "timestamp": steer["timestamp"]}
                used.add(id(row))
                messages.insert(insert, row)

    async def _finish_cancelled(self, run: SessionRun) -> None:
        if run.status != "running":
            return
        session_id = run.session_id
        run.status = "cancelled"
        run.activity = "idle"
        run.finished_at = time.time()
        self._stop_narrator(run)
        finalize_quota_tracker(self.broadcast, session_id, run)
        if self._runs.get(session_id) is run:
            host._active_wakeup_meta.pop(session_id, None)
        # Store only turn boundaries. Keep chat text and reasoning out of metadata.
        if run.user_message.get("content") or run.user_message.get("attachments"):
            try:
                meta = host._load_meta()
                cm = meta["chatMeta"].setdefault(session_id, {})
                stops = cm.setdefault("interruptedTurns", [])
                stops.append([run.started_at, run.finished_at])
                del stops[:-128]
                host._save_meta(meta)
            except (OSError, ValueError, TypeError):
                host.logger.warning("Could not save interruption marker", exc_info=True)
        await self.broadcast(session_id, {"type": "cancelled", "runId": run.run_id, "timestamp": run.finished_at})

    async def cancel_run(self, session_id: str, expected: Optional[str] = None) -> None:
        run = self._runs.get(session_id)
        if expected and (not run or expected != run.run_id or run.status != "running"):
            return
        await host._acp_for_session(session_id).cancel(session_id)
        if self._runs.get(session_id) is not run or (run and run.status != "running"):
            return
        if run and run.task and not run.task.done():
            run.task.cancel()
            await self._finish_cancelled(run)
            return
        interrupted = await _gateway_interrupt_session(
            host._profile_for_session(session_id), session_id,
            lambda: self._runs.get(session_id) is run and (not run or run.status == "running"),
        )
        if run:
            await self._finish_cancelled(run)
        elif interrupted and not self._runs.get(session_id):
            await self.broadcast(session_id, {"type": "cancelled", "runId": None, "timestamp": time.time()})

    def _has_active_run(self, session_id: str) -> bool:
        run = self._runs.get(session_id)
        if not run or run.status != "running":
            return False
        if run.task is not None:
            return not run.task.done()
        return True

    async def steer_run(
        self,
        session_id: str,
        raw_text: str,
        attachments: Optional[List[Dict[str, Any]]] = None,
        model_id: Optional[str] = None,
        *, expected: Optional[str] = None, client_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """A queue receipt never implies that the model consumed the instruction."""
        text = (raw_text or "").strip()
        if text.lower().startswith("/steer"):
            parts = text.split(None, 1)
            text = parts[1].strip() if len(parts) > 1 else ""
        if not text:
            await self.broadcast(session_id, {"type": "notice", "text": "Usage: /steer <guidance>"})
            return {"steered": False, "empty": True}

        profile = host._profile_for_session(session_id)
        run = self._runs.get(session_id)
        rid = expected or (run.run_id if run else None)
        steer = {"id": f"steer-{uuid.uuid4().hex[:10]}", "text": text, "timestamp": time.time()}

        def same_turn() -> bool:
            return self._runs.get(session_id) is run and (not expected or bool(
                run and run.run_id == expected and run.status == "running"))

        if run and run.run_id == rid and (expected or run.status == "running"):
            self._receipts.append((session_id, run.run_id, run.started_at, steer))
        res = await _gateway_steer_session(profile, session_id, text, same_turn) if same_turn() else {}
        if res.get("reason") == "not_running" and not expected and same_turn() and not self._has_active_run(session_id):
            await self.start_prompt(session_id, text, attachments or [], model_id, allow_steer=False)
            return {"steered": False, "fallback": "prompt"}

        queued = bool(res.get("steered"))
        if same_turn() and self._has_active_run(session_id) and res.get("reason") in ("authority_not_ready", "protocol_mismatch"):
            # Standalone ACP has no gateway receipt. Leave the request unconfirmed.
            async def side_steer() -> None:
                if not same_turn() or not self._has_active_run(session_id):
                    return
                try:
                    await host._acp_for_session(session_id).prompt(
                        session_id, [{"type": "text", "text": f"/steer {text}"}]
                    )
                except Exception:
                    host.logger.warning("Standalone steer failed")
            asyncio.create_task(side_steer())

        if queued and run and run.status == "running" and same_turn():
            run.steers.append(steer)
        await self.broadcast(session_id, {
            "type": "steer_ack" if queued else "steer_unconfirmed", "runId": rid, "clientId": client_id,
            "steer": steer, "text": text, "timestamp": steer["timestamp"],
        })
        return {"steered": queued, "steer": steer}

    async def send_midrun_command(self, session_id: str, text: str) -> None:
        """/steer, /queue, /btw while a reply streams: hand them to Hermes WITHOUT cancelling the
        running turn (start_prompt would). With no turn running they're just a normal prompt."""
        text = text.strip()
        cmd = text.split(maxsplit=1)[0].lstrip("/").lower() if text.startswith("/") else ""
        if cmd == "steer":
            await self.steer_run(session_id, text)
            return
        if cmd not in host.MIDRUN_COMMANDS or not self._has_active_run(session_id):
            await self.start_prompt(session_id, text, [], None)
            return

        async def _side() -> None:
            try:
                await host._acp_for_session(session_id).prompt(session_id, [{"type": "text", "text": text}])
            except Exception as exc:
                host.logger.info("mid-run /%s failed: %s", cmd, exc)

        asyncio.create_task(_side())
        await self.broadcast(session_id, {"type": "notice", "text": f"Sent /{cmd} to the running turn"})

    async def start_prompt(
        self,
        session_id: str,
        text: str,
        attachments: List[Dict[str, Any]],
        model_id: Optional[str],
        *,
        allow_steer: bool = True,
    ) -> Optional[SessionRun]:
        stripped = (text or "").strip()
        if allow_steer and not attachments and stripped:
            if stripped.lower().startswith("/steer"):
                await self.steer_run(session_id, stripped, attachments, model_id)
                return self._runs.get(session_id)
            if not stripped.startswith("/"):
                if not self._has_active_run(session_id):
                    await self.sync_gateway_run(session_id)
                if self._has_active_run(session_id):
                    await self.steer_run(session_id, stripped, attachments, model_id)
                    return self._runs.get(session_id)

        blocks: List[Dict[str, Any]] = []
        if stripped:
            blocks.append({"type": "text", "text": text})
        for att in attachments:
            mime = att.get("mimeType") or "application/octet-stream"
            path_str = att.get("path")
            if att.get("isImage") and path_str and Path(path_str).exists():
                img_bytes = Path(path_str).read_bytes()
                blocks.append(
                    {
                        "type": "image",
                        "mimeType": mime,
                        "data": base64.b64encode(img_bytes).decode("ascii"),
                    }
                )
            elif path_str and Path(path_str).exists():
                blocks.append(
                    {
                        "type": "resource_link",
                        "uri": Path(path_str).as_uri(),
                        "name": att.get("name") or Path(path_str).name,
                        "mimeType": mime,
                    }
                )
        if not blocks:
            return None

        client = host._acp_for_session(session_id)
        prev = self._runs.get(session_id)
        if prev and prev.task and not prev.task.done():
            await client.cancel(session_id)
            prev.task.cancel()

        now = time.time()
        run_id = f"run-{uuid.uuid4().hex[:12]}"
        resolved_model = (
            model_id
            or client.get_session_meta(session_id).get("model")
            or client.default_model
            or host._read_default_model_from_config()["fullId"]
        )
        user_msg: Dict[str, Any] = {
            "id": f"user-{run_id}",
            "role": "user",
            "content": text,
            "attachments": attachments,
            "timestamp": now,
        }
        note = host._classify_internal_user_message(text, None)
        if note is not None:
            user_msg["internalNote"] = note
        run = SessionRun(
            run_id=run_id,
            session_id=session_id,
            started_at=now,
            model=resolved_model,
            user_message=user_msg,
        )
        self._runs[session_id] = run
        start_quota_tracker(self.broadcast, session_id, run)
        run.task = asyncio.create_task(self._execute_run(run, blocks, model_id))
        if text.strip().lower().split(" ")[0] in ("/compress", "/compact"):
            await self.compression_started(session_id)

            async def _finish_after_run(task: "asyncio.Task[None]") -> None:
                try:
                    await asyncio.shield(task)
                except BaseException:
                    pass
                await self.compression_finished(session_id)

            asyncio.create_task(_finish_after_run(run.task))
        elif text.strip().lower().split(" ")[0] in ("/reload", "/reload-mcp", "/reload-skills"):
            host._commands_cache["data"] = None
            host._commands_cache["at"] = 0.0
        # Keep a gateway viewer on every app-started run (not just the open chat) so approvals,
        # codes and questions reach the inbox instead of timing out unseen.
        self.ensure_prompt_watcher(session_id)
        return run

    async def _execute_run(
        self,
        run: SessionRun,
        blocks: List[Dict[str, Any]],
        model_id: Optional[str],
    ) -> None:
        session_id = run.session_id
        profile = host._profile_for_session(session_id)
        client = host.acp_pool.get(profile)
        try:
            if model_id:
                await client.set_model(session_id, model_id)
                run.model = model_id

            async def on_update(update: dict[str, Any]) -> None:
                await self.stream.apply(session_id, run, update)

            await self.broadcast(
                session_id,
                {
                    "type": "turn_start",
                    "runId": run.run_id,
                    "timestamp": run.started_at,
                    "model": run.model,
                    "userMessage": run.user_message,
                },
            )
            await self.stream.narrate(session_id, run, event="turn_start")
            result = await client.prompt(session_id, blocks, on_update=on_update)
            rem_vis, rem_hid = run.think_splitter.flush()
            if rem_hid:
                run.reasoning += rem_hid
                await self.broadcast(session_id, {"type": "thought", "runId": run.run_id, "text": rem_hid})
            if rem_vis:
                run.content += rem_vis
                await self.broadcast(session_id, {"type": "delta", "runId": run.run_id, "text": rem_vis})
            if result.get("stopReason") == "cancelled":
                await self._finish_cancelled(run)
                return
            meta = client.get_session_meta(session_id)
            run.status = "done"
            run.activity = "idle"
            run.finished_at = time.time()
            self._stop_narrator(run)
            finalize_quota_tracker(self.broadcast, session_id, run)
            run.model = meta.get("model", run.model)
            meta_updated_at = float(meta.get("updatedAt") or 0)
            if meta.get("usageSource") == "usage_update" and meta_updated_at >= float(run.started_at or 0):
                run.used_tokens = meta.get("usedTokens", run.used_tokens)
                run.context_window = meta.get("contextWindow") or host._estimate_context_window(run.model)
            else:
                db_used, db_ctx = await asyncio.to_thread(host._db_session_usage, session_id, run.model, profile)
                if db_used is not None:
                    run.used_tokens = db_used
                run.context_window = db_ctx
            await self.broadcast(
                session_id,
                {
                    "type": "done",
                    "runId": run.run_id,
                    "stopReason": result.get("stopReason", "end_turn"),
                    "timestamp": run.finished_at,
                    "usedTokens": run.used_tokens,
                    "contextWindow": run.context_window,
                    "model": run.model,
                },
            )
            host._maybe_notify_run_finished(session_id, run, failed=False)
        except asyncio.CancelledError:
            await self._finish_cancelled(run)
        except Exception as exc:
            host.logger.exception("Prompt failed for session %s", session_id)
            run.status = "error"
            run.activity = "idle"
            run.error = str(exc)
            run.finished_at = time.time()
            self._stop_narrator(run)
            if run.quota_task and not run.quota_task.done():
                run.quota_task.cancel()
            run.quota_task = None
            host._active_wakeup_meta.pop(session_id, None)
            await self.broadcast(
                session_id,
                {
                    "type": "error",
                    "runId": run.run_id,
                    "message": str(exc),
                    "timestamp": run.finished_at,
                },
            )
            host._maybe_notify_run_finished(session_id, run, failed=True)

    def enqueue_wake(self, session_id: str, text: str, profile: Optional[str] = None, *, attention_id: Optional[int] = None) -> int:
        """Queue an internal wake turn for `session_id` without interrupting any running turn."""
        if profile:
            host._session_profiles[session_id] = profile
        q = self._wake_queues.get(session_id)
        if q is None:
            q = asyncio.Queue()
            self._wake_queues[session_id] = q
        q.put_nowait({"text": text, "profile": profile, "queued_at": time.time(), "attention_id": attention_id})
        worker = self._wake_workers.get(session_id)
        if worker is None or worker.done():
            self._wake_workers[session_id] = asyncio.create_task(self._wake_worker(session_id))
        return q.qsize()

    async def _wait_session_idle(self, session_id: str, profile: str, max_wait_s: float = 1200.0) -> None:
        deadline = time.time() + max_wait_s
        while time.time() < deadline:
            run = self._runs.get(session_id)
            if run and run.status == "running":
                if run.task is not None and not run.task.done():
                    try:
                        await asyncio.wait_for(asyncio.shield(run.task), timeout=5.0)
                    except (asyncio.TimeoutError, asyncio.CancelledError, Exception):
                        pass
                    continue
                # External run tracked without local task: verify against gateway
                live = await _gateway_active_sessions(profile, force=True)
                if session_id in live:
                    await asyncio.sleep(1.5)
                    continue
                run.status = "done"
                run.activity = "idle"
                run.finished_at = time.time()
                break
            live = await _gateway_active_sessions(profile, force=True)
            if session_id in live:
                await asyncio.sleep(1.5)
                continue
            break

    async def _wake_worker(self, session_id: str) -> None:
        q = self._wake_queues.get(session_id)
        if q is None:
            return
        try:
            while True:
                try:
                    item = q.get_nowait()
                except asyncio.QueueEmpty:
                    break
                text = str(item.get("text") or "").strip()
                profile = str(item.get("profile") or host._profile_for_session(session_id))
                if not text:
                    q.task_done()
                    continue
                try:
                    await self._wait_session_idle(session_id, profile)
                    if item.get("attention_id") is not None:
                        if (profile != "default"
                                or session_id != await asyncio.to_thread(host._native_bot_chat_tip, "default")
                                or not await asyncio.to_thread(host.attention_api.valid_wake, item["attention_id"])):
                            continue
                    run = await self.start_prompt(session_id, text, [], None, allow_steer=False)
                    if run and run.task is not None:
                        await run.task
                except asyncio.CancelledError:
                    raise
                except Exception:
                    host.logger.exception("Wake worker failed for session %s (%s)", session_id, profile)
                finally:
                    q.task_done()
        finally:
            if self._wake_workers.get(session_id) is asyncio.current_task():
                self._wake_workers.pop(session_id, None)
            if q.empty() and self._wake_queues.get(session_id) is q:
                self._wake_queues.pop(session_id, None)


run_manager = SessionRunManager()
