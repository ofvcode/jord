"""Streaming text, tools and local or optional model-generated progress labels."""

from __future__ import annotations

import asyncio
import run_host as host
import json
import re
import time
from typing import Any, Dict, Optional

from run_state import SessionRun
from status_narrator import RunNarratorState


class RunStream:
    """Translate ACP events into incremental chat frames and a resumable snapshot."""

    def __init__(self, broadcast, has_viewers):
        self.broadcast = broadcast
        self.has_viewers = has_viewers

    async def _status(self, run: SessionRun, label: str, mood: str, source: str) -> None:
        run.live_status = label
        run.live_mood = mood
        run.live_status_source = source
        await self.broadcast(
            run.session_id,
            {
                "type": "status_update",
                "runId": run.run_id,
                "status": label,
                "mood": mood,
                "source": source,
            },
        )

    @staticmethod
    def hydrate_context(session_id: str, state: RunNarratorState, *, refresh_subagents: bool = False) -> None:
        """Populate macro chat context (title, recent assistant progress, child subagent counts) from state.db."""
        if state.context_loaded and not refresh_subagents:
            return
        state.subagents_done = state.subagents_total = 0
        try:
            profile = host._profile_for_session(session_id)
            conn = host._open_state_db(profile)
            if conn is None:
                state.context_loaded = True
                return
            try:
                if not state.context_loaded:
                    meta = host._load_meta()
                    chat_meta = (meta.get("chatMeta") or {}).get(session_id) or {}
                    custom_title = str(chat_meta.get("title") or "").strip()
                    srow = conn.execute("SELECT title FROM sessions WHERE id = ?", (session_id,)).fetchone()
                    db_title = str((srow["title"] if srow else "") or "").strip()
                    state.chat_title = custom_title or db_title
                    arows = []
                    prompt_low = (state.user_prompt or "").strip().lower()
                    is_continuation = (
                        not prompt_low
                        or len(prompt_low) <= 28
                        and bool(
                            re.search(
                                r"\b(?:continue|keep going|resume|go on|finish|next|rest|more|proceed|carry on|k)\b",
                                prompt_low,
                            )
                        )
                    )
                    if is_continuation:
                        arows = conn.execute(
                            "SELECT content FROM messages WHERE session_id = ? AND role = 'assistant' "
                            "AND content IS NOT NULL AND TRIM(content) != '' ORDER BY id DESC LIMIT 2",
                            (session_id,),
                        ).fetchall()
                    snippets = [
                        str(r["content"]).strip()
                        for r in reversed(arows)
                        if str(r["content"]).strip()
                        and str(r["content"]).strip() not in ("[SILENT]", "NO_REPLY", "[NO_REPLY]")
                    ]
                    if snippets:
                        state.recent_progress = "\n".join(snippets)[-600:]
                # Forks and compacted sessions also have parents and can stay open indefinitely.
                total, done = conn.execute(
                    "SELECT COUNT(*), COUNT(ended_at) FROM sessions "
                    "WHERE parent_session_id = ? AND source = 'subagent' AND started_at >= ?",
                    (session_id, state.turn_started_at),
                ).fetchone()
                if done < total:
                    state.subagents_done = done
                    state.subagents_total = total
                state.context_loaded = True
            finally:
                conn.close()
        except Exception:
            state.context_loaded = True

    async def narrate(
        self,
        session_id: str,
        run: SessionRun,
        *,
        event: str,
        tool: Optional[Dict[str, Any]] = None,
    ) -> None:
        if run.status != "running" or run.narrator is None:
            return
        state = run.narrator
        self.hydrate_context(
            session_id,
            state,
            refresh_subagents=event in ("turn_start", "tool_start", "tool_update"),
        )
        t1 = host.status_narrator.apply_tier1(
            state,
            event=event,
            activity=run.activity,
            reasoning=run.reasoning,
            content=run.content,
            tool=tool,
        )
        if t1 is not None:
            await self._status(run, *t1)

        def still_relevant() -> bool:
            return (
                run.status == "running"
                and self.has_viewers(session_id)
                and not (state.active_todo or state.todo_total or state.subagents_total)
                and not (run.activity == "writing" and len(run.content.strip()) >= 40)
            )

        if (
            host.status_narrator.enhanced
            and still_relevant()
            and host.status_narrator.should_classify_async(
                state,
                event=event,
                activity=run.activity,
                tool_calls=run.tool_calls,
                reasoning=run.reasoning,
                content=run.content,
            )
        ):
            tools_copy = list(run.tool_calls)
            reasoning_copy = run.reasoning

            async def _run_classify() -> None:
                try:
                    if not still_relevant():
                        return

                    await host.status_narrator.classify_and_apply(
                        state,
                        tool_calls=tools_copy,
                        reasoning=reasoning_copy,
                        is_still_running=still_relevant,
                        on_update=lambda *args: self._status(run, *args),
                    )
                except asyncio.CancelledError:
                    pass
                except Exception:
                    host.logger.debug("Async status narration failed for %s", session_id, exc_info=True)

            state.classify_task = asyncio.create_task(_run_classify())

    async def apply(self, session_id: str, run: SessionRun, update: dict[str, Any]) -> None:
        kind = update.get("sessionUpdate")
        if kind == "agent_message_chunk":
            content = update.get("content") or {}
            chunk_text = content.get("text") if isinstance(content, dict) else str(content)
            if chunk_text:
                vis_text, hid_thought = run.think_splitter.feed(chunk_text)
                if hid_thought:
                    run.activity = "thinking"
                    run.reasoning += hid_thought
                    await self.broadcast(
                        session_id,
                        {
                            "type": "thought",
                            "runId": run.run_id,
                            "text": hid_thought,
                        },
                    )
                    await self.narrate(session_id, run, event="thought")
                if vis_text:
                    if run.tool_stream is not None:
                        run.tool_stream = None
                        await self.broadcast(
                            session_id, {"type": "tool_stream", "runId": run.run_id, "clear": True}
                        )
                    msg_id = update.get("messageId")
                    if (
                        msg_id
                        and run.last_message_id
                        and msg_id != run.last_message_id
                        and run.content
                        and not run.content.endswith("\n\n")
                        and not vis_text.startswith("\n")
                    ):
                        vis_text = ("\n" if run.content.endswith("\n") else "\n\n") + vis_text
                    if msg_id:
                        run.last_message_id = str(msg_id)
                    run.activity = "writing"
                    run.content += vis_text
                    await self.broadcast(
                        session_id,
                        {
                            "type": "delta",
                            "runId": run.run_id,
                            "text": vis_text,
                            "messageId": msg_id,
                        },
                    )
                    await self.narrate(session_id, run, event="delta")
        elif kind == "agent_thought_chunk":
            content = update.get("content") or {}
            chunk_text = content.get("text") if isinstance(content, dict) else str(content)
            if chunk_text:
                if run.tool_stream is not None:
                    run.tool_stream = None
                    await self.broadcast(
                        session_id, {"type": "tool_stream", "runId": run.run_id, "clear": True}
                    )
                run.activity = "thinking"
                run.reasoning += chunk_text
                await self.broadcast(
                    session_id,
                    {
                        "type": "thought",
                        "runId": run.run_id,
                        "text": chunk_text,
                    },
                )
                await self.narrate(session_id, run, event="thought")
        elif kind == "tool_stream":
            run.activity = "casting"
            stream_payload = {
                "tool": str(update.get("tool") or ""),
                "path": str(update.get("path") or ""),
                "text": str(update.get("text") or ""),
                "mode": str(update.get("mode") or "cmd"),
            }
            run.tool_stream = stream_payload
            await self.broadcast(
                session_id,
                {
                    "type": "tool_stream",
                    "runId": run.run_id,
                    **stream_payload,
                },
            )
        elif kind == "plan":
            entries = update.get("entries")
            if run.narrator is not None and isinstance(entries, list):
                self.hydrate_context(session_id, run.narrator)
                res = host.status_narrator.apply_plan_update(run.narrator, entries)
                if res is not None:
                    await self._status(run, *res)
        elif kind == "tool_call":
            if run.tool_stream is not None:
                run.tool_stream = None
                await self.broadcast(session_id, {"type": "tool_stream", "runId": run.run_id, "clear": True})
            run.activity = "casting"
            tc_id = update.get("toolCallId") or f"tc-{int(time.time() * 1000)}"
            tc_title = update.get("title") or "Running tool"
            tc_entry = {
                "id": tc_id,
                "name": tc_title,
                "title": tc_title,
                "kind": update.get("kind"),
                "args": update.get("rawInput"),
                "status": update.get("status") or "in_progress",
            }
            run.tool_calls.append(tc_entry)
            await self.broadcast(
                session_id,
                {
                    "type": "tool_start",
                    "runId": run.run_id,
                    "toolCallId": tc_id,
                    "title": tc_title,
                    "kind": update.get("kind"),
                    "status": tc_entry["status"],
                    "rawInput": update.get("rawInput"),
                },
            )
            await self.narrate(session_id, run, event="tool_start", tool=tc_entry)
        elif kind == "tool_call_update":
            tc_id = update.get("toolCallId")
            raw_out = update.get("rawOutput")
            out_text = (
                raw_out
                if isinstance(raw_out, str)
                else (json.dumps(raw_out, indent=2, ensure_ascii=False) if raw_out else None)
            )
            if out_text is not None and len(out_text) > 8000:
                out_text = out_text[:8000] + "\n… [truncated]"
            matched_tc: Optional[Dict[str, Any]] = None
            for tc in run.tool_calls:
                if tc.get("id") == tc_id:
                    if update.get("title"):
                        tc["title"] = update["title"]
                    if update.get("status"):
                        tc["status"] = update["status"]
                    if out_text is not None:
                        tc["output"] = out_text
                    matched_tc = tc
                    break
            await self.broadcast(
                session_id,
                {
                    "type": "tool_update",
                    "runId": run.run_id,
                    "toolCallId": tc_id,
                    "title": update.get("title"),
                    "status": update.get("status"),
                    "rawOutput": raw_out,
                    "content": update.get("content"),
                },
            )
            if matched_tc is not None:
                await self.narrate(session_id, run, event="tool_update", tool=matched_tc)
        elif kind == "usage_update":
            run.used_tokens = update.get("used", 0)
            run.context_window = update.get("size") or host._estimate_context_window(run.model)
            await self.broadcast(
                session_id,
                {
                    "type": "usage",
                    "runId": run.run_id,
                    "usedTokens": run.used_tokens,
                    "contextWindow": run.context_window,
                },
            )
