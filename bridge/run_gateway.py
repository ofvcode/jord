"""Discover, interrupt and steer Hermes gateway turns, including live subagents."""

from __future__ import annotations

import asyncio
import run_host as host
import time
from typing import Any, Callable, Dict, Optional


_gateway_active_cache: Dict[str, tuple[float, Dict[str, Dict[str, Any]]]] = {}
_GATEWAY_ACTIVE_STATUSES = {"working", "waiting", "starting"}


def _db_active_subagent_sessions(profile: str = "default") -> Dict[str, Dict[str, Any]]:
    """Detect currently running subagents (`source = 'subagent'` and `ended_at IS NULL`) from SQLite.
    Subagents execute in-process via `delegate_tool` rather than `session.active_list`, so Hermes's
    gateway active list omits them. Ignore stale orphaned rows untouched for >30 min."""
    db_path = host._profile_home(profile) / "state.db"
    if not db_path.exists():
        return {}
    now = time.time()
    out: Dict[str, Dict[str, Any]] = {}
    try:
        conn = host._open_state_db(profile)
        rows = conn.execute(
            """
            SELECT s.id, s.model, s.started_at, s.message_count,
                   (SELECT MAX(m.timestamp) FROM messages m WHERE m.session_id = s.id) AS last_msg_ts,
                   (SELECT MAX(m.id) FROM messages m WHERE m.session_id = s.id) AS last_msg_id
            FROM sessions s
            WHERE s.source = 'subagent' AND s.ended_at IS NULL
            ORDER BY s.started_at DESC
            LIMIT 24
            """
        ).fetchall()
        conn.close()
        for r in rows:
            sid = str(r["id"] or "")
            if not sid:
                continue
            started_at = float(r["started_at"] or 0)
            last_ts = float(r["last_msg_ts"] or started_at or 0)
            if last_ts and (now - last_ts) > 1800:
                continue
            out[sid] = {
                "id": sid,
                "status": "working",
                "source": "subagent",
                "is_subagent": True,
                "model": r["model"],
                "started_at": started_at or now,
                "message_count": int(r["message_count"] or 0),
                "last_msg_id": int(r["last_msg_id"] or 0),
            }
    except Exception:
        host.logger.debug("Subagent active DB probe failed for %s", profile, exc_info=True)
    return out


async def _gateway_active_sessions(profile: str = "default", *, force: bool = False) -> Dict[str, Dict[str, Any]]:
    """Return `{session_id: entry}` for all currently active (working/waiting/starting) turns on the
    profile's live Hermes gateway authority plus live in-process subagents. Cached for 1.5s."""
    now = time.time()
    cached = _gateway_active_cache.get(profile)
    if not force and cached and (now - cached[0]) < 1.5:
        return dict(cached[1])
    home = host._profile_home(profile).resolve()
    active: Dict[str, Dict[str, Any]] = {}
    try:
        from hermes_cli.gateway_client import (
            GATEWAY_WS_PROTOCOL,
            GatewayClient,
            _session_ticket,
            gateway_ws_target,
        )
        from hermes_cli.gateway_runtime import discover_gateway_endpoint
        from websockets.asyncio.client import connect
        discovery = await asyncio.to_thread(discover_gateway_endpoint, home, timeout=3)
        if discovery.state == "ready" and discovery.endpoint is not None:
            endpoint = discovery.endpoint
            ticket = await asyncio.to_thread(_session_ticket, home, endpoint)
            url, protocols = gateway_ws_target(endpoint, ticket)
            async with connect(url, subprotocols=protocols, open_timeout=5, proxy=None) as ws:
                if ws.subprotocol == GATEWAY_WS_PROTOCOL:
                    async with GatewayClient(ws) as client:
                        res = await client.rpc("session.active_list")
                    for item in (res or {}).get("sessions") or []:
                        if isinstance(item, dict) and item.get("status") in _GATEWAY_ACTIVE_STATUSES:
                            sid = str(item.get("id") or item.get("session_key") or "")
                            if sid:
                                active[sid] = item
    except Exception:
        host.logger.debug("Gateway active_list probe failed for %s", profile, exc_info=True)
        if cached:
            active.update(cached[1])
    # Merge live subagents from SQLite so delegate children show live "Working for …" + auto-updates
    subagents = await asyncio.to_thread(_db_active_subagent_sessions, profile)
    for sid, entry in subagents.items():
        active.setdefault(sid, entry)
    _gateway_active_cache[profile] = (time.time(), active)
    return dict(active)


async def _gateway_interrupt_session(
    profile: str, session_id: str, same_turn: Callable[[], bool],
) -> bool:
    """Interrupt any live gateway-owned turn on `session_id` (e.g. Telegram, delegation wakeup, or pre-restart)."""
    home = host._profile_home(profile).resolve()
    try:
        from hermes_cli.gateway_client import (
            GATEWAY_WS_PROTOCOL,
            GatewayClient,
            _session_ticket,
            gateway_ws_target,
        )
        from hermes_cli.gateway_runtime import discover_gateway_endpoint
        from websockets.asyncio.client import connect
        discovery = await asyncio.to_thread(discover_gateway_endpoint, home, timeout=3)
        if discovery.state != "ready" or discovery.endpoint is None:
            return False
        endpoint = discovery.endpoint
        ticket = await asyncio.to_thread(_session_ticket, home, endpoint)
        url, protocols = gateway_ws_target(endpoint, ticket)
        async with connect(url, subprotocols=protocols, open_timeout=5, proxy=None) as ws:
            if ws.subprotocol != GATEWAY_WS_PROTOCOL:
                return False
            async with GatewayClient(ws) as client:
                resumed = await client.rpc("session.resume", session_id=session_id, omit_messages=True)
                sub_id = resumed.get("subscription_id")
                try:
                    if not resumed.get("running") or not same_turn():
                        return False
                    gen = resumed.get("execution_generation")
                    params: Dict[str, Any] = {"session_id": session_id}
                    if isinstance(gen, int):
                        params["execution_generation"] = gen
                    await client.rpc("session.interrupt", **params)
                    return True
                finally:
                    if sub_id:
                        try:
                            await client.rpc("session.detach", session_id=session_id, subscription_id=sub_id)
                        except Exception:
                            pass
    except Exception:
        host.logger.debug("Gateway session.interrupt failed for %s", session_id, exc_info=True)
        return False


async def _gateway_steer_session(
    profile: str, session_id: str, text: str, same_turn: Callable[[], bool],
) -> Dict[str, Any]:
    """Send `session.steer` directly to the profile's live Hermes gateway authority.

    Going straight to the gateway avoids injecting ACP's `⏩ Steer queued...` confirmation
    into the streaming assistant message, works for any active turn (including background
    wakeups), and returns an exact accepted/not-running status so callers never drop input.
    """
    home = host._profile_home(profile).resolve()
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
    except Exception as exc:
        return {"steered": False, "reason": f"import_failed: {exc}"}

    try:
        discovery = await asyncio.to_thread(discover_gateway_endpoint, home, timeout=4)
        if discovery.state != "ready" or discovery.endpoint is None:
            return {"steered": False, "reason": "authority_not_ready"}
        endpoint = discovery.endpoint
        ticket = await asyncio.to_thread(_session_ticket, home, endpoint)
        url, protocols = gateway_ws_target(endpoint, ticket)
        async with connect(url, subprotocols=protocols, open_timeout=8, proxy=None) as ws:
            if ws.subprotocol != GATEWAY_WS_PROTOCOL:
                return {"steered": False, "reason": "protocol_mismatch"}
            async with GatewayClient(ws) as client:
                sub_id: Optional[str] = None
                try:
                    resumed: Dict[str, Any] = {}
                    # Retry briefly if the turn was just admitted and is still claiming execution.
                    for attempt in range(4):
                        resumed = await client.rpc("session.resume", session_id=session_id, omit_messages=True)
                        sub_id = resumed.get("subscription_id") or sub_id
                        running = bool(resumed.get("running"))
                        gen = resumed.get("execution_generation")
                        if not same_turn():
                            return {"steered": False, "reason": "stale_generation"}
                        if running and isinstance(gen, int):
                            try:
                                result = await client.rpc(
                                    "session.steer",
                                    session_id=session_id,
                                    text=text,
                                    execution_generation=gen,
                                )
                            except GatewayRPCError as exc:
                                if str(exc) == "stale_generation":
                                    return {"steered": False, "reason": "stale_generation"}
                                return {"steered": False, "reason": str(exc)}
                            if result.get("status") == "queued":
                                return {
                                    "steered": True,
                                    "status": "queued",
                                    "execution_generation": gen,
                                }
                            return {
                                "steered": False,
                                "reason": str(result.get("status") or "rejected"),
                                "delivered": result.get("delivered"),
                            }
                        pending = resumed.get("pending") or []
                        has_pending = any(
                            isinstance(p, dict) and p.get("status") in ("queued", "started")
                            for p in pending
                        )
                        if not has_pending or attempt == 3:
                            return {"steered": False, "reason": "not_running"}
                        await asyncio.sleep(0.25)
                    return {"steered": False, "reason": "not_running"}
                finally:
                    if sub_id:
                        try:
                            await client.rpc("session.detach", session_id=session_id, subscription_id=sub_id)
                        except Exception:
                            pass
    except Exception as exc:
        host.logger.warning("Direct gateway session.steer failed for %s (%s): %s", session_id, profile, exc)
        return {"steered": False, "reason": str(exc)}
