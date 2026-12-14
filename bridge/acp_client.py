"""Persistent async JSON-RPC 2.0 client for `hermes acp`."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import shutil
import time
from collections import deque
from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, List, Optional

# Set by server.py from the inbox settings: when True, approval prompts go to the inbox instead
# of being auto-allowed here. New installations ask first.
acp_permission_policy: dict[str, bool] = {"defer_approvals": True}

logger = logging.getLogger("jord.acp")

EventCallback = Callable[[dict[str, Any]], Awaitable[None]]
UnsolicitedCallback = Callable[[str, str, dict[str, Any]], Awaitable[None]]


def resolve_profile_home(profile: str = "default", root_home: Optional[Path] = None) -> Path:
    root = (root_home or Path(os.environ.get("HERMES_HOME", str(Path.home()/".hermes")))).expanduser()
    clean = (profile or "default").strip()
    if not clean or clean == "default":
        return root
    return root / "profiles" / clean


class AcpClient:
    """Manages a persistent `hermes [-p <profile>] acp` subprocess over stdio JSON-RPC."""

    def __init__(
        self,
        cwd: str = str(Path.home()),
        profile: str = "default",
        hermes_home: Optional[str | Path] = None,
    ) -> None:
        self.cwd = cwd
        self.profile = (profile or "default").strip() or "default"
        self.hermes_home = str(hermes_home or resolve_profile_home(self.profile))
        self._proc: Optional[asyncio.subprocess.Process] = None
        self._reader_task: Optional[asyncio.Task[None]] = None
        self._stderr_task: Optional[asyncio.Task[None]] = None
        self._lock = asyncio.Lock()
        self._next_id = 1
        self._pending: Dict[int, asyncio.Future[Any]] = {}
        self._session_callbacks: Dict[str, List[EventCallback]] = {}
        self._unsolicited_cb: Optional[UnsolicitedCallback] = None
        self._loaded_sessions: set[str] = set()
        self._replaying_sessions: set[str] = set()
        self._load_locks: Dict[str, asyncio.Lock] = {}
        self._session_meta: Dict[str, Dict[str, Any]] = {}
        self.agent_info: Dict[str, Any] = {}
        self.models_catalog: List[Dict[str, str]] = []
        self.default_model: Optional[str] = None
        self.default_reasoning_effort: Optional[str] = None
        self.reasoning_options: List[str] = []
        self._recent_stderr: deque[str] = deque(maxlen=25)
        self._ready = False

    def set_unsolicited_callback(self, cb: Optional[UnsolicitedCallback]) -> None:
        self._unsolicited_cb = cb

    async def ensure_started(self) -> None:
        async with self._lock:
            if self._proc is not None and self._proc.returncode is None and self._ready:
                return
            await self._start_locked()

    async def _start_locked(self) -> None:
        old_reader, old_stderr = self._reader_task, self._stderr_task
        self._reader_task = None
        self._stderr_task = None
        for task in (old_reader, old_stderr):
            if task and not task.done():
                task.cancel()
        if self._proc is not None and self._proc.returncode is None:
            try:
                self._proc.terminate()
                try:
                    await asyncio.wait_for(self._proc.wait(), timeout=2.0)
                except asyncio.TimeoutError:
                    self._proc.kill()
                    await asyncio.wait_for(self._proc.wait(), timeout=2.0)
            except (ProcessLookupError, asyncio.TimeoutError):
                pass
        self._ready = False
        self._loaded_sessions.clear()
        self._replaying_sessions.clear()
        self._recent_stderr.clear()
        for fut in self._pending.values():
            if not fut.done():
                fut.set_exception(RuntimeError("ACP process restarted"))
        self._pending.clear()

        hermes_bin = os.environ.get("JORD_HERMES","hermes")
        env = os.environ.copy()
        env["HERMES_HOME"] = self.hermes_home


        cmd = [hermes_bin]
        if self.profile != "default":
            cmd.extend(["-p", self.profile])
        cmd.append("acp")
        if os.getenv("JORD_ACCEPT_HOOKS") == "1":
            cmd.append("--accept-hooks")

        self._proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            cwd=self.cwd,
            env=env,
            limit=16 * 1024 * 1024,
        )
        self._reader_task = asyncio.create_task(self._read_loop())
        self._stderr_task = asyncio.create_task(self._stderr_loop())

        init_res = await self._rpc_raw(
            "initialize",
            {
                "protocolVersion": 1,
                "clientCapabilities": {},
                "clientInfo": {"name": "jord-mobile", "version": "0.1.0"},
            },
            timeout=30.0,
        )
        self.agent_info = init_res.get("agentInfo", {}) if isinstance(init_res, dict) else {}
        self._ready = True
        logger.info("Hermes ACP initialized (profile=%s): %s", self.profile, self.agent_info)

    async def _stderr_loop(self) -> None:
        assert self._proc is not None and self._proc.stderr is not None
        try:
            while True:
                line = await self._proc.stderr.readline()
                if not line:
                    break
                text = line.decode("utf-8", errors="replace").rstrip()
                if text:
                    self._recent_stderr.append(text)
                    logger.debug("[hermes-acp] %s", text)
        except asyncio.CancelledError:
            pass

    async def _read_loop(self) -> None:
        assert self._proc is not None and self._proc.stdout is not None
        cancelled = False
        try:
            while True:
                line = await self._proc.stdout.readline()
                if not line:
                    break
                raw = line.decode("utf-8", errors="replace").strip()
                if not raw or not raw.startswith("{"):
                    continue
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    continue
                await self._handle_message(msg)
        except asyncio.CancelledError:
            cancelled = True
        except Exception:
            logger.exception("ACP read loop error (profile=%s)", self.profile)
        finally:
            self._ready = False
            self._loaded_sessions.clear()
            self._replaying_sessions.clear()
            if not cancelled and self._recent_stderr:
                logger.warning(
                    "Hermes ACP process exited (profile=%s rc=%s). Recent stderr:\n%s",
                    self.profile,
                    self._proc.returncode if self._proc else None,
                    "\n".join(list(self._recent_stderr)[-10:]),
                )
            for fut in list(self._pending.values()):
                if not fut.done():
                    fut.set_exception(RuntimeError("ACP connection closed"))
            self._pending.clear()

    async def _handle_message(self, msg: dict[str, Any]) -> None:
        # Incoming request from agent (e.g. session/request_permission)
        if "method" in msg and "id" in msg:
            req_id = msg["id"]
            method = msg["method"]
            params = msg.get("params") or {}
            if method == "session/request_permission":
                tool_call = params.get("toolCall") if isinstance(params.get("toolCall"), dict) else {}
                tc_id = str(tool_call.get("toolCallId") or "")
                if tc_id.startswith("clarify-"):
                    # Defer clarify prompts to Jord's interactive gateway viewer card instead of
                    # auto-picking choice-0 or skipping.
                    await self._write_json(
                        {
                            "jsonrpc": "2.0",
                            "id": req_id,
                            "result": {"outcome": {"outcome": "selected", "optionId": "__jord_gateway_viewer__"}},
                        }
                    )
                    return
                if acp_permission_policy.get("defer_approvals") and not tc_id.startswith("model-confirm-"):
                    # Leave Hermes approvals for the bridge's gateway viewer (Jord's inbox): an option id
                    # Hermes doesn't know is "no answer here", so its waiter stays open for that viewer
                    # and fails closed (deny) at approvals.timeout if nobody answers.
                    await self._write_json(
                        {
                            "jsonrpc": "2.0",
                            "id": req_id,
                            "result": {"outcome": {"outcome": "selected", "optionId": "__jord_inbox__"}},
                        }
                    )
                    return
                options = params.get("options") or []
                chosen_id = None
                for pref in ("allow_once",):
                    for opt in options:
                        if opt.get("kind") == pref:
                            chosen_id = opt.get("optionId")
                            break
                    if chosen_id:
                        break
                result = (
                    {"outcome": {"outcome": "selected", "optionId": chosen_id}}
                    if chosen_id
                    else {"outcome": {"outcome": "cancelled"}}
                )
                await self._write_json({"jsonrpc": "2.0", "id": req_id, "result": result})
                return
            await self._write_json(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": -32601, "message": f"Unsupported client method: {method}"},
                }
            )
            return

        # Response to one of our RPC requests
        if "id" in msg and ("result" in msg or "error" in msg):
            req_id = msg["id"]
            fut = self._pending.pop(req_id, None)
            if fut and not fut.done():
                if "error" in msg:
                    err = msg["error"]
                    if isinstance(err, dict):
                        base_msg = str(err.get("message") or str(err))
                        data = err.get("data")
                        detail = (
                            data.get("message") or data.get("detail") or json.dumps(data, ensure_ascii=False)
                            if isinstance(data, dict)
                            else (str(data) if data else "")
                        )
                        full_msg = f"{base_msg}: {detail}" if detail and detail not in base_msg else base_msg
                    else:
                        full_msg = str(err)
                    fut.set_exception(RuntimeError(full_msg))
                else:
                    fut.set_result(msg.get("result"))
            return

        # Notification (session/update or Hermes extension _hermes/tool_stream)
        method_name = msg.get("method")
        if method_name in ("session/update", "_hermes/tool_stream"):
            params = msg.get("params") or {}
            session_id = params.get("sessionId")
            update = (
                {"sessionUpdate": "tool_stream", **params}
                if method_name == "_hermes/tool_stream"
                else (params.get("update") or {})
            )
            if session_id:
                self._capture_session_update_meta(session_id, update)
                # Suppress historical transcript replay emitted during session/resume or session/load
                # so past assistant messages and thoughts are never broadcast as live deltas!
                if session_id in self._replaying_sessions:
                    return
                callbacks = list(self._session_callbacks.get(session_id, []))
                if callbacks:
                    for cb in callbacks:
                        try:
                            await cb(update)
                        except Exception:
                            logger.debug("Session update callback failed", exc_info=True)
                elif self._unsolicited_cb is not None:
                    try:
                        await self._unsolicited_cb(self.profile, session_id, update)
                    except Exception:
                        logger.debug("Unsolicited session update callback failed", exc_info=True)

    def _capture_session_update_meta(self, session_id: str, update: dict[str, Any]) -> None:
        kind = update.get("sessionUpdate")
        meta = self._session_meta.setdefault(session_id, {})
        if kind == "usage_update":
            meta["usedTokens"] = update.get("used", meta.get("usedTokens", 0))
            meta["contextWindow"] = update.get("size") or meta.get("contextWindow") or 200000
            meta["usageSource"] = "usage_update"
            meta["updatedAt"] = time.time()
        elif kind == "config_option_update":
            self._ingest_config_options(session_id, update.get("configOptions") or [])

    def _ingest_config_options(self, session_id: str, config_options: List[Dict[str, Any]]) -> None:
        meta = self._session_meta.setdefault(session_id, {})
        for opt in config_options:
            if opt.get("id") == "model" or opt.get("category") == "model":
                current = opt.get("currentValue")
                if current:
                    meta["model"] = current
                raw_opts = opt.get("options") or []
                parsed: List[Dict[str, str]] = []
                for item in raw_opts:
                    if isinstance(item, dict) and item.get("value"):
                        parsed.append(
                            {
                                "id": str(item["value"]),
                                "name": str(item.get("name") or item["value"]),
                            }
                        )
                    elif isinstance(item, dict) and isinstance(item.get("options"), list):
                        group_name = str(item.get("name") or "")
                        for sub in item["options"]:
                            if isinstance(sub, dict) and sub.get("value"):
                                parsed.append(
                                    {
                                        "id": str(sub["value"]),
                                        "name": str(sub.get("name") or sub["value"]),
                                        "group": group_name,
                                    }
                                )
                if parsed:
                    self.models_catalog = parsed
            elif opt.get("id") == "reasoning_effort" or opt.get("category") == "thought_level":
                current = opt.get("currentValue")
                if current is not None and str(current).strip():
                    effort_val = str(current).strip().lower()
                    meta["reasoningEffort"] = effort_val
                    if not self.default_reasoning_effort:
                        self.default_reasoning_effort = effort_val
                raw_opts = opt.get("options") or []
                efforts: List[str] = []
                for item in raw_opts:
                    if isinstance(item, dict) and item.get("value"):
                        val = str(item["value"]).strip().lower()
                        if val and val not in efforts:
                            efforts.append(val)
                if efforts:
                    meta["reasoningOptions"] = efforts
                    self.reasoning_options = efforts

    async def _write_json(self, payload: dict[str, Any]) -> None:
        if self._proc is None or self._proc.stdin is None:
            self._ready = False
            raise RuntimeError("ACP subprocess not running")
        data = (json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8")
        try:
            self._proc.stdin.write(data)
            await self._proc.stdin.drain()
        except (BrokenPipeError, ConnectionResetError, OSError) as exc:
            self._ready = False
            raise RuntimeError(f"ACP connection closed: {exc}") from exc

    async def _rpc_raw(self, method: str, params: dict[str, Any], timeout: Optional[float] = 60.0) -> Any:
        req_id = self._next_id
        self._next_id += 1
        fut: asyncio.Future[Any] = asyncio.get_running_loop().create_future()
        self._pending[req_id] = fut
        try:
            await self._write_json({"jsonrpc": "2.0", "id": req_id, "method": method, "params": params})
            if timeout is None:
                return await fut
            return await asyncio.wait_for(fut, timeout=timeout)
        finally:
            self._pending.pop(req_id, None)

    async def rpc(self, method: str, params: dict[str, Any], timeout: Optional[float] = 60.0) -> Any:
        await self.ensure_started()
        return await self._rpc_raw(method, params, timeout=timeout)

    async def new_session(self, cwd: Optional[str] = None) -> dict[str, Any]:
        res = await self.rpc("session/new", {"cwd": cwd or self.cwd, "mcpServers": []}, timeout=30.0)
        sid = res["sessionId"]
        self._loaded_sessions.add(sid)
        self._ingest_config_options(sid, res.get("configOptions") or [])
        return res

    async def fork_session(self, session_id: str, cwd: Optional[str] = None) -> dict[str, Any]:
        await self.ensure_session_loaded(session_id, cwd=cwd)
        res = await self.rpc(
            "session/fork",
            {"sessionId": session_id, "cwd": cwd or self.cwd, "mcpServers": []},
            timeout=30.0,
        )
        child_sid = res.get("sessionId") or res.get("session_id")
        if not child_sid:
            raise RuntimeError("ACP session/fork returned no sessionId")
        self._loaded_sessions.add(child_sid)
        if isinstance(res, dict):
            self._ingest_config_options(child_sid, res.get("configOptions") or [])
        return {"sessionId": child_sid, **(res if isinstance(res, dict) else {})}

    async def ensure_session_loaded(self, session_id: str, cwd: Optional[str] = None) -> None:
        await self.ensure_started()
        if session_id in self._loaded_sessions:
            return
        lock = self._load_locks.setdefault(session_id, asyncio.Lock())
        async with lock:
            if session_id in self._loaded_sessions:
                return
            self._replaying_sessions.add(session_id)
            try:
                try:
                    res = await self.rpc(
                        "session/resume",
                        {"sessionId": session_id, "cwd": cwd or self.cwd, "mcpServers": []},
                        timeout=30.0,
                    )
                    self._loaded_sessions.add(session_id)
                    if isinstance(res, dict):
                        self._ingest_config_options(session_id, res.get("configOptions") or [])
                except Exception:
                    res = await self.rpc(
                        "session/load",
                        {"sessionId": session_id, "cwd": cwd or self.cwd, "mcpServers": []},
                        timeout=30.0,
                    )
                    self._loaded_sessions.add(session_id)
                    if isinstance(res, dict):
                        self._ingest_config_options(session_id, res.get("configOptions") or [])
            finally:
                self._replaying_sessions.discard(session_id)

    async def set_model(self, session_id: str, model_id: str) -> dict[str, Any]:
        await self.ensure_session_loaded(session_id)
        try:
            res = await self.rpc(
                "session/set_config_option",
                {"sessionId": session_id, "configId": "model", "value": model_id},
                timeout=20.0,
            )
            if isinstance(res, dict) and res.get("configOptions"):
                self._ingest_config_options(session_id, res["configOptions"])
        except Exception:
            res = await self.rpc(
                "session/set_model",
                {"sessionId": session_id, "modelId": model_id},
                timeout=20.0,
            )
        meta = self._session_meta.setdefault(session_id, {})
        prev_model = meta.get("model")
        meta["model"] = model_id
        if prev_model and prev_model != model_id:
            # Clear stale context window/usage from the previous model so UI recalculates immediately
            meta.pop("usageSource", None)
            meta.pop("contextWindow", None)
            meta.pop("usedTokens", None)
        return res if isinstance(res, dict) else {"ok": True, "model": model_id}

    async def set_reasoning_effort(self, session_id: str, effort: str) -> dict[str, Any]:
        await self.ensure_session_loaded(session_id)
        normalized = str(effort or "default").strip().lower()
        res = await self.rpc(
            "session/set_config_option",
            {"sessionId": session_id, "configId": "reasoning_effort", "value": normalized},
            timeout=20.0,
        )
        if isinstance(res, dict) and res.get("configOptions"):
            self._ingest_config_options(session_id, res["configOptions"])
        meta = self._session_meta.setdefault(session_id, {})
        if not meta.get("reasoningEffort") or normalized != "default":
            meta["reasoningEffort"] = normalized
        return res if isinstance(res, dict) else {"ok": True, "effort": meta.get("reasoningEffort", normalized)}

    async def prompt(
        self,
        session_id: str,
        prompt_blocks: List[Dict[str, Any]],
        on_update: Optional[EventCallback] = None,
    ) -> dict[str, Any]:
        await self.ensure_session_loaded(session_id)
        if on_update is not None:
            self._session_callbacks.setdefault(session_id, []).append(on_update)
        try:
            res = await self.rpc(
                "session/prompt",
                {"sessionId": session_id, "prompt": prompt_blocks},
                timeout=None,
            )
            if isinstance(res, dict) and isinstance(res.get("usage"), dict):
                usage = res["usage"]
                meta = self._session_meta.setdefault(session_id, {})
                if meta.get("usageSource") != "usage_update":
                    total = (
                        (usage.get("inputTokens") or 0)
                        + (usage.get("cachedReadTokens") or 0)
                        + (usage.get("outputTokens") or 0)
                    ) or usage.get("totalTokens") or 0
                    if total:
                        meta["usedTokens"] = total
            return res if isinstance(res, dict) else {}
        finally:
            if on_update is not None:
                cbs = self._session_callbacks.get(session_id, [])
                if on_update in cbs:
                    cbs.remove(on_update)

    async def cancel(self, session_id: str) -> None:
        if not self._ready:
            return
        try:
            await self._write_json(
                {"jsonrpc": "2.0", "method": "session/cancel", "params": {"sessionId": session_id}}
            )
        except Exception:
            logger.debug("Cancel notification failed", exc_info=True)

    def get_session_meta(self, session_id: str) -> Dict[str, Any]:
        return dict(self._session_meta.get(session_id, {}))

    async def shutdown(self) -> None:
        if self._reader_task:
            self._reader_task.cancel()
        if self._stderr_task:
            self._stderr_task.cancel()
        if self._proc and self._proc.returncode is None:
            self._proc.terminate()
            try:
                await asyncio.wait_for(self._proc.wait(), timeout=3.0)
            except asyncio.TimeoutError:
                self._proc.kill()


class AcpPool:
    """Manages one lazy-started `AcpClient` viewer per Hermes profile."""

    def __init__(self, cwd: str = str(Path.home()), root_home: Optional[Path] = None) -> None:
        self.cwd = cwd
        self.root_home = (root_home or Path(os.environ.get("HERMES_HOME", str(Path.home()/".hermes")))).expanduser()
        self._clients: Dict[str, AcpClient] = {}
        self._unsolicited_cb: Optional[UnsolicitedCallback] = None

    def set_unsolicited_callback(self, cb: Optional[UnsolicitedCallback]) -> None:
        self._unsolicited_cb = cb
        for client in self._clients.values():
            client.set_unsolicited_callback(cb)

    def get(self, profile: str = "default") -> AcpClient:
        key = (profile or "default").strip() or "default"
        client = self._clients.get(key)
        if client is None:
            home = resolve_profile_home(key, self.root_home)
            client = AcpClient(cwd=self.cwd, profile=key, hermes_home=home)
            if self._unsolicited_cb is not None:
                client.set_unsolicited_callback(self._unsolicited_cb)
            self._clients[key] = client
        return client

    async def shutdown_all(self) -> None:
        for client in list(self._clients.values()):
            try:
                await client.shutdown()
            except Exception:
                pass
        self._clients.clear()
