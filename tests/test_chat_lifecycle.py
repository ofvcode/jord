"""Exercise a real manager with stubbed upstreams and no network requests."""

import asyncio
import json
import unittest
from unittest.mock import AsyncMock, Mock, patch

import os
import tempfile


class ChatLifecycleTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        global server, StatusNarrator
        home = cls.enterClassContext(tempfile.TemporaryDirectory())
        cls.enterClassContext(patch.dict(os.environ, {
            "HOME": home, "HERMES_HOME": home + "/hermes", "JORD_DATA": home + "/data",
            "JORD_HERMES_ROOT": home + "/no-checkout", "JORD_WORKSPACE": home,
        }, clear=True))
        from bridge import server
        from status_narrator import StatusNarrator

    def setUp(self):
        self.manager = server.SessionRunManager()
        self.run = server.SessionRun("r", "s", 100, "model", {"content": "hello"})
        self.run.narrator.context_loaded = True
        self.manager._runs["s"] = self.run
        self.viewer = AsyncMock()
        self.manager._subscribers["s"] = {self.viewer}
        self.enterContext(patch.object(server.status_narrator, "enhanced", True))
        self.classify = self.enterContext(
            patch.object(
                server.status_narrator, "call_tier2_decision", new=AsyncMock(return_value=(None, False))
            )
        )

    async def update(self, kind, **fields):
        await self.manager.stream.apply("s", self.run, {"sessionUpdate": kind, **fields})

    async def test_snapshot_matches_stream_across_split_tags(self):
        for text in ["before<th", "ink>private</thi", "nk>after"]:
            await self.update("agent_message_chunk", content={"text": text})
        await self.update("usage_update", used=25, size=100)
        snap = self.manager.get_ws_connect_state("s")
        self.assertEqual(snap["content"], "beforeafter")
        self.assertEqual(snap["reasoning"], "private")
        self.assertEqual((snap["usedTokens"], snap["contextWindow"]), (25, 100))
        frames = [json.loads(c.args[0]) for c in self.viewer.send_text.call_args_list]
        self.assertEqual("".join(f["text"] for f in frames if f["type"] == "delta"), snap["content"])
        self.run.status = "done"
        self.assertFalse(self.manager.get_ws_connect_state("s")["running"])
        self.assertIsNone(self.manager.get_active_snapshot("s"))

    async def test_sidebar_receives_status_and_chat_gets_original_frame(self):
        q = server.app_events.subscribe()
        self.addCleanup(server.app_events.unsubscribe, q)
        frame = {"type": "status_update", "runId": "r", "status": "Reading", "mood": "search"}
        await self.manager.broadcast("sidebar-test", frame)
        self.assertFalse(q.empty())
        self.assertEqual(q.get_nowait()["text"], "Reading")
        await self.manager.broadcast("s", frame)
        self.assertEqual(json.loads(self.viewer.send_text.call_args.args[0]), frame)

    async def test_no_viewer_keeps_local_progress_without_model_call(self):
        self.manager._subscribers.clear()
        await self.update("agent_thought_chunk", content={"text": "thinking " * 40})
        await asyncio.sleep(0)
        self.classify.assert_not_awaited()
        self.assertTrue(self.run.reasoning)
        self.assertTrue(self.run.live_status)

    async def test_local_default_and_hidden_tabs_skip_models(self):
        with patch.dict("os.environ", {"JORD_NARRATOR_ENHANCED": "0"}):
            self.assertFalse(StatusNarrator().enhanced)
        with patch.object(server.status_narrator, "enhanced", False):
            await self.update("agent_thought_chunk", content={"text": "thinking " * 40})
            await asyncio.sleep(0)
            self.classify.assert_not_awaited()
        self.manager.set_visible("s", self.viewer, False)
        await self.update("agent_thought_chunk", content={"text": "still thinking"})
        await asyncio.sleep(0)
        self.classify.assert_not_awaited()
        self.assertTrue(self.viewer.send_text.called)
        self.manager.set_visible("s", self.viewer, True)
        self.assertTrue(self.manager.has_viewers("s"))

    async def test_viewer_still_gets_enhanced_status(self):
        await self.update("agent_thought_chunk", content={"text": "thinking " * 40})
        await asyncio.sleep(0)
        self.classify.assert_awaited_once()

    async def test_no_escalation_after_viewer_leaves(self):
        async def leave(_):
            self.manager._subscribers.clear()
            return None, True

        self.classify.side_effect = leave
        fallback = self.enterContext(
            patch.object(server.status_narrator, "call_tier3_escalation", new=AsyncMock())
        )
        await self.update("agent_thought_chunk", content={"text": "thinking " * 40})
        await asyncio.sleep(0)
        self.classify.assert_awaited_once()
        fallback.assert_not_awaited()

    async def test_insufficient_credit_pauses_fallback(self):
        narrator = StatusNarrator()
        client = AsyncMock()
        client.post.return_value = Mock(status_code=402)
        with (
            patch.object(narrator, "_get_client", return_value=client),
            patch.object(narrator, "_nanogpt_key", return_value="test"),
        ):
            await narrator.call_tier3_escalation({})
            with patch("status_narrator.time.time", return_value=narrator._nano_cooldown_until - 1):
                await narrator.call_tier3_escalation({})
        client.post.assert_awaited_once()
        self.assertGreater(narrator.diagnostics()["tier3"]["cooldownRemainingS"], 3500)

    async def test_delayed_gateway_response_cannot_replace_new_turn(self):
        newer = server.SessionRun("new", "s", 101, "model", {"content": "next"})

        async def respond(*args, **kwargs):
            self.manager._runs["s"] = newer
            return {"s": {"is_subagent": True}}

        self.manager._runs.clear()
        with (
            patch("run_manager._gateway_active_sessions", side_effect=respond),
            patch("run_manager.host._profile_for_session", return_value="default"),
        ):
            self.assertIs(await self.manager.sync_gateway_run("s"), newer)
        self.assertIs(self.manager._runs["s"], newer)

    async def test_watcher_follows_replacement_turn(self):
        self.manager._ensure_external_watcher("s", "r")
        _, previous = self.manager._passive_timers["s"]
        await asyncio.sleep(0)
        self.manager._ensure_external_watcher("s", "next")
        run_id, current = self.manager._passive_timers["s"]
        try:
            self.assertEqual(run_id, "next")
            await asyncio.gather(previous, return_exceptions=True)
            self.assertIs(self.manager._passive_timers["s"][1], current)
        finally:
            current.cancel()
            await asyncio.gather(current, return_exceptions=True)

    async def test_connect_and_resync_restore_same_state_without_starting_prompt(self):
        chats = server
        from starlette.websockets import WebSocketDisconnect, WebSocketState

        ws = AsyncMock(client_state=WebSocketState.CONNECTED)
        ws.state.paired = True
        ws.receive_text.side_effect = [
            '{"type":"visibility","visible":false}',
            '{"type":"sync"}',
            WebSocketDisconnect(),
        ]
        acp = AsyncMock()
        with (
            patch.object(chats, "_acp_for_session", return_value=acp),
            patch.object(chats, "run_manager", self.manager),
            patch.object(self.manager, "sync_gateway_run", new=AsyncMock()),
            patch.object(self.manager, "ensure_prompt_watcher"),
            patch.object(self.manager, "get_open_requests", return_value=[{"id": "request"}]),
            patch.object(self.manager, "compression_state", return_value={"type": "compression"}),
            patch.object(chats.wakeup_store, "list_wakeups", return_value=[{"id": "alarm"}]),
        ):
            await chats.chat_websocket(ws, "s")
            await asyncio.sleep(0)
        frames = [json.loads(c.args[0]) for c in ws.send_text.call_args_list]
        self.assertEqual(
            [frame["type"] for frame in frames[:4]],
            ["run_state", "compression", "server_request", "wakeups_updated"],
        )
        self.assertEqual(frames[:4], frames[4:])
        self.assertNotIn(ws, self.manager._hidden_viewers)
        self.assertNotIn(ws, self.manager._subscribers["s"])
        self.assertTrue(self.manager.is_running("s"))
        acp.prompt.assert_not_awaited()

    async def test_late_steer_stays_with_original_turn_until_saved(self):
        other = server.SessionRun("next", "s", 107, "model", {"content": "hello"})

        async def queued(*args, **kwargs):
            self.run.status = "done"
            self.manager._runs["s"] = other
            return {"steered": True, "status": "queued"}

        with patch("run_manager._gateway_steer_session", side_effect=queued):
            await self.manager.steer_run("s", "shorter")
        self.assertFalse(other.steers)
        self.assertEqual(json.loads(self.viewer.send_text.call_args.args[0])["runId"], "r")
        first = {"role": "user", "content": "hello", "timestamp": 100.2}
        second = dict(first, timestamp=107.1)
        reply = {"role": "assistant", "content": "original", "timestamp": 106}
        history = [first, reply, second]
        self.manager.reconcile_history("s", history, {})
        self.assertEqual(history[1]["displayKind"], "steer_unconfirmed")
        self.assertEqual(history[1]["content"], "shorter")
        saved = [first, {"role": "user", "content": "shorter", "steered": True}, reply, second]
        self.manager.reconcile_history("s", saved, {})
        self.assertEqual(len(saved), 4)

    async def test_uncertain_delivery_does_not_resubmit_or_cancel(self):
        with patch("run_manager._gateway_steer_session", return_value={"steered": False, "reason": "timeout"}), \
             patch.object(self.manager, "start_prompt") as start:
            await self.manager.steer_run("s", "shorter")
        start.assert_not_awaited()
        self.assertEqual(json.loads(self.viewer.send_text.call_args.args[0])["type"], "steer_unconfirmed")

    async def test_cancel_while_history_lags_and_partial_after_restart(self):
        import time
        start = self.run.started_at = time.time() - 4
        self.run.user_message.update(role="user", timestamp=start, id="q")
        self.run.content = "unfinished"
        meta = {"chatMeta": {}}
        with patch.object(server, "_acp_for_session", return_value=AsyncMock()), \
             patch.object(server, "_load_meta", return_value=meta), patch.object(server, "_save_meta"), \
             patch("run_manager._gateway_interrupt_session", return_value=True), \
             patch("run_manager._gateway_active_sessions", return_value={"s": {"started_at": 20}}):
            await self.manager.cancel_run("s")
            self.assertIsNone(await self.manager.sync_gateway_run("s"))
        history = [{"role": "assistant", "timestamp": 99, "content": "previous"}]
        cm = meta["chatMeta"]["s"]
        self.assertNotIn("unfinished", json.dumps(cm))
        self.manager.reconcile_history("s", history, cm)
        self.assertEqual([m["content"] for m in history], ["previous", "hello", "unfinished"])
        self.assertTrue(history[-1]["interrupted"])
        saved = [history[0], dict(self.run.user_message, timestamp=start + 0.2),
                 {"role": "assistant", "timestamp": start + 4, "content": "unfinished"},
                 {"role": "user", "timestamp": start + 5, "content": "again"},
                 {"role": "assistant", "timestamp": start + 6, "content": "complete"}]
        server.SessionRunManager().reconcile_history("s", saved, cm)
        self.assertEqual(saved[2]["turnStatus"]["label"], "Interrupted")
        self.assertNotIn("interrupted", saved[0])
        self.assertNotIn("interrupted", saved[-1])

    async def test_stale_controls_cannot_touch_another_turn(self):
        with patch.object(server, "_acp_for_session") as acp, patch("run_manager._gateway_steer_session") as steer:
            await self.manager.cancel_run("s", expected="previous")
            await self.manager.steer_run("s", "shorter", expected="previous")
        acp.assert_not_called()
        steer.assert_not_awaited()
        self.assertEqual(self.run.status, "running")
        self.assertFalse(self.run.steers)

    async def test_cancel_while_thinking_does_not_replace_prior_history(self):
        import time
        self.run.started_at = time.time() - 2
        self.run.user_message.update(role="user", timestamp=self.run.started_at, id="q")
        with patch.object(server, "_load_meta", return_value={"chatMeta": {}}), patch.object(server, "_save_meta"):
            await self.manager._finish_cancelled(self.run)
        rows = [{"role": "assistant", "timestamp": 50, "content": "previous"}]
        self.manager.reconcile_history("s", rows, {})
        self.assertEqual([m["content"] for m in rows], ["previous", "hello", ""])
        self.assertTrue(rows[-1]["interrupted"])
