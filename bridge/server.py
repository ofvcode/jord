"""Jord Bridge — Lightweight FastAPI + WebSocket backend connecting the Jord mobile app
to your local Hermes agent, Live Screen (bot-desktop), Routines (cron), Hindsight memory,
Bots roster, Files, and Terminal.

Uses the local Hermes checkout and its own paired devices.
"""

from __future__ import annotations

import asyncio
import base64
from dataclasses import dataclass, field
import json
import logging
import mimetypes
import os
import re
import sqlite3
import subprocess
import sys
import threading
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

# Bootstrap Hermes runtime so FastAPI, uvicorn, PIL, httpx, and tools.bot_desktop are available.
BRIDGE_DIR = Path(__file__).resolve().parent
if str(BRIDGE_DIR) not in sys.path:
    sys.path.insert(0, str(BRIDGE_DIR))
HERMES_HOME = Path(os.environ.get("HERMES_HOME", Path.home() / ".hermes")).expanduser()
from bridge import runtime
WORKSPACE = Path(os.environ.get("JORD_WORKSPACE", Path.home())).expanduser()
os.environ["HERMES_HOME"] = str(HERMES_HOME)
runtime.load()

import httpx  # noqa: E402
from urllib.parse import quote, unquote, urlsplit
from fastapi import Body, FastAPI, File, HTTPException, Query, Request, UploadFile, WebSocket, WebSocketDisconnect  # noqa: E402
from starlette.websockets import WebSocketState  # noqa: E402
try:
    from starlette.websockets import WebSocketDisconnected  # noqa: E402
except ImportError:
    WebSocketDisconnected = WebSocketDisconnect  # type: ignore[misc,assignment]
from bridge.pairing import DeviceGate
from bridge.state import root_dir  # noqa: E402
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse  # noqa: E402
from fastapi.staticfiles import StaticFiles  # noqa: E402
from pydantic import BaseModel, Field  # noqa: E402

from acp_client import AcpClient, AcpPool, acp_permission_policy, resolve_profile_home  # noqa: E402
from attention import api as attention_api
from wakeups import WakeupScheduler, WakeupStore, build_wakeup_prompt, parse_wakeup_time  # noqa: E402
from push import WebPushManager  # noqa: E402
from status_narrator import RunNarratorState, status_narrator  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
logger = logging.getLogger("jord.bridge")

META_PATH = root_dir() / "jord_meta.json"
META_PATH.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
UPLOADS_DIR = HERMES_HOME / "jord-uploads"
UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
STATE_DB = HERMES_HOME / "state.db"
CRON_JOBS_PATH = HERMES_HOME / "cron" / "jobs.json"
CRON_OUTPUT_DIR = HERMES_HOME / "cron" / "output"
BOT_RELAY_ROSTER = HERMES_HOME / "bot_relay" / "roster.json"
CONFIG_YAML = HERMES_HOME / "config.yaml"
HINDSIGHT_BASE = os.environ.get("JORD_HINDSIGHT_URL", "http://127.0.0.1:9177")
WEB_DIST_DIR = BRIDGE_DIR.parent / "web" / "dist"
acp_pool = AcpPool(cwd=str(WORKSPACE), root_home=HERMES_HOME)
acp = acp_pool.get("default")
_session_profiles: Dict[str, str] = {}


def _profile_home(profile: str = "default") -> Path:
    return resolve_profile_home(profile, HERMES_HOME)


def _bot_id_to_profile(bot_id: str) -> str:
    clean = (bot_id or "jord").strip().lower()
    if clean in ("jord", "default", "hermes"):
        return "default"
    return clean


def _profile_to_bot_id(profile: str) -> str:
    clean = (profile or "default").strip().lower()
    return "jord" if clean == "default" else clean


def _list_live_profile_names() -> List[str]:
    try:
        from tools.bot_mode_probe import _roster

        return [name for name, _p in _roster(HERMES_HOME)]
    except Exception:
        names = ["default"]
        profs_dir = HERMES_HOME / "profiles"
        if profs_dir.is_dir():
            for child in sorted(profs_dir.iterdir()):
                if child.is_dir() and not child.name.startswith((".", "_")):
                    names.append(child.name)
        return names


def _profile_for_session(session_id: str) -> str:
    if not session_id:
        return "default"
    cached = _session_profiles.get(session_id)
    if cached:
        return cached
    for pname in _list_live_profile_names():
        db_path = _profile_home(pname) / "state.db"
        if not db_path.is_file():
            continue
        try:
            conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2.0)
            try:
                row = conn.execute("SELECT 1 FROM sessions WHERE id = ?", (session_id,)).fetchone()
                if row:
                    _session_profiles[session_id] = pname
                    return pname
            finally:
                conn.close()
        except Exception:
            continue
    return "default"


def _acp_for_session(session_id: str) -> AcpClient:
    return acp_pool.get(_profile_for_session(session_id))


def _load_meta() -> Dict[str, Any]:
    default_meta: Dict[str, Any] = {
        "mainSessionId": None,
        "folders": [],
        "chatMeta": {},  # session_id -> { title?, folderId?, pinned?, botId?, hidden? }
        "bots": [],
    }
    if not META_PATH.exists():
        META_PATH.write_text(json.dumps(default_meta, indent=2))
        return default_meta
    try:
        data = json.loads(META_PATH.read_text())
        for k, v in default_meta.items():
            data.setdefault(k, v)
        return data
    except Exception:
        return default_meta


_meta_file_lock = threading.Lock()


def _save_meta(meta: Dict[str, Any]) -> None:
    with _meta_file_lock:
        tmp = META_PATH.with_name(f"{META_PATH.name}.{os.getpid()}.{threading.get_ident()}.tmp")
        try:
            tmp.write_text(json.dumps(meta, indent=2), encoding="utf-8")
            os.replace(tmp, META_PATH)
        finally:
            try:
                if tmp.exists():
                    tmp.unlink()
            except OSError:
                pass


def _open_state_db(profile: str = "default") -> sqlite3.Connection:
    db_path = _profile_home(profile) / "state.db"
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=5.0)
    conn.row_factory = sqlite3.Row
    return conn


def _read_default_model_from_config() -> Dict[str, str]:
    default_model = "grok-4.7"
    provider = "xai-oauth"
    try:
        from hermes_cli.config import load_config

        cfg = load_config()
        m_cfg = cfg.get("model") if isinstance(cfg.get("model"), dict) else {}
        if m_cfg.get("default"):
            default_model = str(m_cfg["default"]).strip()
        if m_cfg.get("provider"):
            provider = str(m_cfg["provider"]).strip()
        user_provs = cfg.get("providers") if isinstance(cfg.get("providers"), dict) else {}
        if provider in user_provs and not provider.startswith("custom:"):
            full_id = f"custom:{provider}:{default_model}" if ":" not in default_model else default_model
        else:
            full_id = f"{provider}:{default_model}" if ":" not in default_model else default_model
        return {"model": default_model, "provider": provider, "fullId": full_id}
    except Exception:
        pass
    if CONFIG_YAML.exists():
        text = CONFIG_YAML.read_text(errors="replace")
        m_block = re.search(r"(?ms)^model:\s*\n((?:[ \t]+[^\n]*\n?)*)", text)
        if m_block:
            block = m_block.group(1)
            m_def = re.search(r"^\s+default:\s*['\"]?([^'\"\n#]+)", block, re.M)
            m_prov = re.search(r"^\s+provider:\s*['\"]?([^'\"\n#]+)", block, re.M)
            if m_def:
                default_model = m_def.group(1).strip()
            if m_prov:
                provider = m_prov.group(1).strip()
    return {
        "model": default_model,
        "provider": provider,
        "fullId": f"{provider}:{default_model}" if ":" not in default_model else default_model,
    }


def _split_model_id(model_id: str) -> tuple[str, str]:
    raw = str(model_id or "").strip()
    if ":" not in raw:
        return "", raw
    parts = raw.split(":")
    if parts[0] == "custom" and len(parts) >= 3:
        return parts[1].strip(), ":".join(parts[2:]).strip()
    return parts[0].strip(), ":".join(parts[1:]).strip()


def _persist_default_model_config(model_id: str) -> None:
    """Persist model.default, model.provider, model.base_url, and model.api_mode atomically
    via Hermes's canonical model_assignment helper so provider and model never drift apart."""
    _load_hermes_dotenv_once()
    provider, model = _split_model_id(model_id)
    if not model:
        return
    try:
        from hermes_cli.config import load_config, save_config
        from hermes_cli.model_assignment import (
            apply_main_model_assignment,
            validated_main_model_selection,
        )

        cfg = load_config()
        res = validated_main_model_selection(cfg, provider, model)
        cfg["model"] = apply_main_model_assignment(dict(cfg.get("model") or {}), res)
        save_config(cfg)
    except Exception as exc:
        logger.warning("Canonical model persist failed for %s: %s", model_id, exc)


def _session_model_with_provider(srow: Any, fallback: Optional[str] = None) -> Optional[str]:
    """Attach the session's recorded provider prefix when state.db stores a bare model name."""
    raw_model = str((srow["model"] if srow and "model" in srow.keys() else "") or "").strip()
    if not raw_model:
        return fallback
    if ":" in raw_model:
        return raw_model
    prov = ""
    try:
        if srow and "model_config" in srow.keys() and srow["model_config"]:
            mc = json.loads(srow["model_config"]) or {}
            prov = str(
                mc.get("provider")
                or ((mc.get("gateway_runtime") or {}).get("provider") if isinstance(mc.get("gateway_runtime"), dict) else "")
                or ""
            ).strip()
    except Exception:
        prov = ""
    if not prov and srow and "billing_provider" in srow.keys() and srow["billing_provider"]:
        prov = str(srow["billing_provider"]).strip()
    return f"{prov}:{raw_model}" if prov else raw_model


def _read_default_reasoning_from_config() -> str:
    if CONFIG_YAML.exists():
        text = CONFIG_YAML.read_text(errors="replace")
        m_block = re.search(r"(?ms)^agent:\s*\n((?:[ \t]+[^\n]*\n?)*)", text)
        if m_block:
            m_eff = re.search(r"^\s+reasoning_effort:\s*['\"]?([^'\"\n#]+)", m_block.group(1), re.M)
            if m_eff:
                val = m_eff.group(1).strip().lower()
                if val in ("false", "off", "none"):
                    return "none"
                if val:
                    return val
    return "medium"


def _reasoning_effort_from_db_row(srow: Any) -> Optional[str]:
    try:
        if not srow or "model_config" not in srow.keys() or not srow["model_config"]:
            return None
        mc = json.loads(srow["model_config"]) or {}
        rc = mc.get("reasoning_config")
        if isinstance(rc, dict):
            if rc.get("enabled") is False:
                return "none"
            eff = str(rc.get("effort") or "").strip().lower()
            if eff:
                return eff
        eff = str(mc.get("reasoning_effort") or "").strip().lower()
        return eff or None
    except Exception:
        return None


def _supported_reasoning_efforts(model_id: Optional[str]) -> List[str]:
    raw = str(model_id or "").strip()
    provider, model = ("", raw)
    if ":" in raw:
        parts = raw.split(":")
        if parts[0] == "custom" and len(parts) >= 3:
            provider, model = parts[1], ":".join(parts[2:])
        else:
            provider, model = parts[0], ":".join(parts[1:])
    prov_l = provider.lower()
    mod_l = model.lower()
    try:
        from providers import get_provider_profile

        profile = get_provider_profile(prov_l) if prov_l else None
        if profile is not None and hasattr(profile, "supported_reasoning_efforts"):
            prof_effs = profile.supported_reasoning_efforts(model)
            if prof_effs:
                return list(dict.fromkeys(str(e).strip().lower() for e in prof_effs if str(e).strip()))
    except Exception:
        pass
    try:
        from agent.reasoning_effort import (
            DEEPSEEK_V4_EFFORTS,
            GEMINI4_THINKING_LEVELS,
            XAI_GROK46_EFFORTS,
            route_supported_efforts,
        )

        if "grok" in mod_l or prov_l in ("xai", "xai-oauth"):
            return list(XAI_GROK46_EFFORTS)
        if "gemini" in mod_l:
            return list(GEMINI4_THINKING_LEVELS)
        if "claude" in mod_l or prov_l == "anthropic":
            return ["none", "low", "medium", "high", "xhigh", "max"]
        if "deepseek" in mod_l:
            return list(DEEPSEEK_V4_EFFORTS)
        return list(route_supported_efforts(prov_l or None, model or None))
    except Exception:
        return ["none", "low", "medium", "high", "xhigh", "max"]


def _resolve_session_reasoning(session_id: str, model_id: Optional[str], srow: Any = None) -> tuple[str, List[str]]:
    live_meta = acp.get_session_meta(session_id)
    effort = (
        live_meta.get("reasoningEffort")
        or _reasoning_effort_from_db_row(srow)
        or acp.default_reasoning_effort
        or _read_default_reasoning_from_config()
    )
    options = _supported_reasoning_efforts(model_id)
    if effort and effort != "default" and effort not in options:
        options = [*options, effort]
    return effort, options


_MODELS_DEV_CACHE = HERMES_HOME / "models_dev_cache.json"
_CTX_LEN_CACHE = HERMES_HOME / "context_length_cache.yaml"
_ctx_lookup_cache: Dict[str, Any] = {"mtimes": None, "models_dev": {}, "hermes": {}}


def _load_ctx_tables() -> tuple[Dict[str, int], Dict[str, int]]:
    """Context-window tables Hermes itself maintains (models.dev catalog + probed cache)."""
    try:
        mtimes = (
            _MODELS_DEV_CACHE.stat().st_mtime if _MODELS_DEV_CACHE.exists() else 0,
            _CTX_LEN_CACHE.stat().st_mtime if _CTX_LEN_CACHE.exists() else 0,
        )
    except OSError:
        mtimes = (0, 0)
    if _ctx_lookup_cache["mtimes"] == mtimes:
        return _ctx_lookup_cache["models_dev"], _ctx_lookup_cache["hermes"]

    models_dev: Dict[str, int] = {}
    try:
        data = json.loads(_MODELS_DEV_CACHE.read_text())
        for prov in data.values():
            for mid, m in ((prov or {}).get("models") or {}).items():
                ctx = ((m or {}).get("limit") or {}).get("context")
                if isinstance(ctx, int) and ctx > 0:
                    key = mid.lower()
                    models_dev[key] = max(models_dev.get(key, 0), ctx)
    except Exception:
        logger.debug("models.dev cache unreadable", exc_info=True)

    hermes: Dict[str, int] = {}
    try:
        for line in _CTX_LEN_CACHE.read_text().splitlines():
            m = re.match(r"^\s+(\S+?)@\S*:\s*(\d+)\s*$", line)
            if m:
                hermes[m.group(1).lower()] = int(m.group(2))
    except Exception:
        logger.debug("context_length_cache unreadable", exc_info=True)

    _ctx_lookup_cache.update({"mtimes": mtimes, "models_dev": models_dev, "hermes": hermes})
    return models_dev, hermes


def _estimate_context_window(model_name: Optional[str]) -> int:
    raw = (model_name or "").strip().lower()
    # Handle "custom:nanogpt:z-ai/glm-5.3", "anthropic:claude-opus-5-5", "antigravity-acp:gemini-4-neon"
    if raw.startswith("custom:"):
        parts = raw.split(":", 2)
        m = parts[2] if len(parts) >= 3 else (parts[1] if len(parts) == 2 else raw)
    elif re.match(r"^[a-z0-9_.-]+:", raw) and "/" not in raw.split(":", 1)[0]:
        m = raw.split(":", 1)[1]
    else:
        m = raw
    for suffix in (":thinking", ":free"):
        if m.endswith(suffix):
            m = m[: -len(suffix)]
    if m:
        models_dev, hermes = _load_ctx_tables()
        for key in (m, m.split("/")[-1]):
            if key in hermes:
                return hermes[key]
            if key in models_dev:
                return models_dev[key]
    if "gemini" in m:
        return 1_048_576
    if "grok" in m:
        return 256_000
    if "gpt-5" in m or "gpt-6" in m or "codex" in m:
        return 400_000
    if "claude" in m:
        return 1_000_000
    return 200_000


def _usage_anchor_tokens(srow: Any) -> int:
    """Real prompt size of the session's last API call, as recorded by Hermes."""
    try:
        if "model_config" not in srow.keys() or not srow["model_config"]:
            return 0
        anchor = (json.loads(srow["model_config"]) or {}).get("_usage_anchor") or {}
        return int(anchor.get("prompt_tokens") or 0) + int(anchor.get("completion_tokens") or 0)
    except Exception:
        return 0


def _session_context_window(live_meta: Dict[str, Any], model_name: Optional[str]) -> int:
    # Only trust live_meta contextWindow when its recorded model matches the effective model
    # (prevents stale window sizes persisting across a /model switch).
    if live_meta.get("usageSource") == "usage_update" and live_meta.get("contextWindow"):
        live_model = str(live_meta.get("model") or "").strip().lower()
        eff_model = str(model_name or "").strip().lower()
        if not eff_model or not live_model or live_model == eff_model or live_model.endswith(f":{eff_model}") or eff_model.endswith(f":{live_model}"):
            return int(live_meta["contextWindow"])
    return _estimate_context_window(model_name)


def _batch_compaction_status(conn: sqlite3.Connection, session_ids: List[str]) -> Dict[str, tuple[bool, float]]:
    """Return {session_id: (stale_after_compaction, latest_summary_ts)} in O(1) queries for a batch of sessions."""
    if not session_ids:
        return {}
    result: Dict[str, tuple[bool, float]] = {}
    try:
        placeholders = ",".join("?" * len(session_ids))
        latest_rows = conn.execute(
            f"""
            SELECT m.session_id, m.id, m.timestamp
            FROM messages m
            INNER JOIN (
                SELECT session_id, MAX(id) AS max_id
                FROM messages
                WHERE session_id IN ({placeholders}) AND _compressed_summary = 1
                GROUP BY session_id
            ) latest ON latest.session_id = m.session_id AND latest.max_id = m.id
            """,
            session_ids,
        ).fetchall()
        for row in latest_rows:
            sid, sum_id, sum_ts = row[0], row[1], float(row[2] or 0)
            replied_since = conn.execute(
                """
                SELECT 1 FROM messages m
                WHERE m.session_id = ? AND m.id > ? AND m.role = 'assistant'
                  AND (m.message_uid IS NULL OR m.message_uid NOT IN (
                       SELECT message_uid FROM messages WHERE session_id = ? AND id < ? AND message_uid IS NOT NULL))
                LIMIT 1
                """,
                (sid, sum_id, sid, sum_id),
            ).fetchone()
            result[sid] = (not replied_since, sum_ts)
    except Exception:
        logger.debug("batch compaction staleness check failed", exc_info=True)
    return result


def _estimate_active_context_tokens(
    conn: sqlite3.Connection,
    session_id: str,
    srow: Any,
    context_window: int,
    *,
    profile: Optional[str] = None,
    live_meta: Optional[Dict[str, Any]] = None,
    compaction_status: Optional[tuple[bool, float]] = None,
) -> int:
    """Estimate current active (non-compacted) context window tokens for a session.

    Hermes `sessions.input_tokens + output_tokens` is cumulative lifetime billing
    (and excludes Anthropic prompt-cached tokens), so it either undercounts cached
    sessions or exceeds the context window on long multi-turn sessions.
    """
    if live_meta is None:
        client = acp_pool.get(profile or _profile_for_session(session_id))
        live_meta = client.get_session_meta(session_id)
    live_used = live_meta.get("usedTokens")
    live_fresh = live_meta.get("usageSource") == "usage_update" and float(
        live_meta.get("updatedAt") or 0
    ) >= float((srow["last_activity_at"] if "last_activity_at" in srow.keys() else 0) or 0) - 5

    # Right after a compaction, both the live usage and Hermes' usage anchor still describe the
    # last API call BEFORE it (the old, full context). Until Jord answers again, measure what's left.
    stale_after_compaction = False
    if compaction_status is not None:
        stale_after_compaction, sum_ts = compaction_status
        if sum_ts > 0 and float(live_meta.get("updatedAt") or 0) < sum_ts:
            live_fresh = False
    else:
        try:
            latest = conn.execute(
                "SELECT id, timestamp FROM messages WHERE session_id = ? AND _compressed_summary = 1 ORDER BY id DESC LIMIT 1",
                (session_id,)).fetchone()
            if latest:
                replied_since = conn.execute(
                    """
                    SELECT 1 FROM messages m
                    WHERE m.session_id = ? AND m.id > ? AND m.role = 'assistant'
                      AND (m.message_uid IS NULL OR m.message_uid NOT IN (
                           SELECT message_uid FROM messages WHERE session_id = ? AND id < ? AND message_uid IS NOT NULL))
                    LIMIT 1
                    """,
                    (session_id, latest[0], session_id, latest[0])).fetchone()
                stale_after_compaction = not replied_since
                if float(live_meta.get("updatedAt") or 0) < float(latest[1] or 0):
                    live_fresh = False
        except Exception:
            logger.debug("compaction staleness check failed for %s", session_id, exc_info=True)

    if live_fresh and not stale_after_compaction and isinstance(live_used, (int, float)) and live_used > 0:
        return int(min(live_used, context_window))

    # Hermes records the true prompt size of the last API call — far better than char/4.
    anchor = 0 if stale_after_compaction else _usage_anchor_tokens(srow)
    if anchor > 0:
        return int(min(anchor, context_window))

    msg_count = int(srow["message_count"] or 0)
    if msg_count <= 0:
        return 0

    try:
        row = conn.execute(
            """
            SELECT SUM(
                COALESCE(length(content), 0)
                + COALESCE(length(tool_calls), 0)
                + COALESCE(length(reasoning), 0)
            ) AS active_chars
            FROM messages
            WHERE session_id = ?
              AND COALESCE(active, 1) = 1
              AND COALESCE(compacted, 0) = 0
            """,
            (session_id,),
        ).fetchone()
        active_chars = int((row["active_chars"] if row else 0) or 0)
    except Exception:
        active_chars = 0

    sp_chars = int(srow["sp_len"] or 0) if "sp_len" in srow.keys() else 0
    # Hermes injects ~4k tokens of system prompt + tool definitions when not stored verbatim
    sys_tokens = (sp_chars // 4) if sp_chars > 0 else 4000
    est = (active_chars // 4) + sys_tokens
    return int(max(0, min(est, context_window)))


def _db_session_usage(session_id: str, model_name: Optional[str], profile: Optional[str] = None) -> tuple[Optional[int], int]:
    """(usedTokens, contextWindow) for a session straight from the profile's Hermes state.db."""
    prof = profile or _profile_for_session(session_id)
    client = acp_pool.get(prof)
    live_meta = client.get_session_meta(session_id)
    ctx_win = _session_context_window(live_meta, model_name)
    try:
        conn = _open_state_db(prof)
        try:
            srow = conn.execute(
                "SELECT id, model, message_count, COALESCE(length(system_prompt), 0) AS sp_len, "
                "last_activity_at, model_config FROM sessions WHERE id = ?",
                (session_id,),
            ).fetchone()
            if not srow:
                return None, ctx_win
            ctx_win = _session_context_window(live_meta, model_name or srow["model"])
            return _estimate_active_context_tokens(conn, session_id, srow, ctx_win, profile=prof, live_meta=live_meta), ctx_win
        finally:
            conn.close()
    except Exception:
        logger.debug("state.db usage read failed", exc_info=True)
        return None, ctx_win


def _read_profile_yaml(home: Path) -> Dict[str, Any]:
    p = home / "profile.yaml"
    if not p.is_file():
        return {}
    try:
        import hermes_yaml

        data = hermes_yaml.safe_load(p.read_text(encoding="utf-8", errors="replace"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _write_profile_yaml(home: Path, data: Dict[str, Any]) -> None:
    import hermes_yaml

    p = home / "profile.yaml"
    p.write_text(hermes_yaml.safe_dump(data, sort_keys=False), encoding="utf-8")


def _read_profile_soul(home: Path) -> str:
    p = home / "SOUL.md"
    if not p.is_file():
        return ""
    try:
        return p.read_text(encoding="utf-8", errors="replace")
    except Exception:
        return ""


def _native_bot_chat_tip(profile: str) -> Optional[str]:
    """Return the canonical 'Bot Chat' tip session_id from this profile's state.db, if any."""
    home = _profile_home(profile)
    try:
        from tools.bot_live_delivery import _bot_chat_tip

        tip = _bot_chat_tip(home)
        if tip:
            _session_profiles[tip] = profile
        return tip
    except Exception:
        pass
    db_path = home / "state.db"
    if not db_path.is_file():
        return None
    try:
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=3.0)
        conn.row_factory = sqlite3.Row
        try:
            row = conn.execute(
                "SELECT id FROM sessions WHERE title = 'Bot Chat' "
                "ORDER BY COALESCE(last_activity_at, started_at) DESC LIMIT 1"
            ).fetchone()
            if row:
                sid = str(row["id"])
                _session_profiles[sid] = profile
                return sid
        finally:
            conn.close()
    except Exception:
        pass
    return None


def _discover_native_bots(meta: Optional[Dict[str, Any]] = None) -> List[Dict[str, Any]]:
    """Discover real Hermes Bot Mode profiles (`default` + `~/.hermes/profiles/*`) merged with Jord UI cosmetics."""
    meta = meta if meta is not None else _load_meta()
    ui_by_id = {str(b.get("id") or ""): b for b in meta.get("bots", [])}
    palette = ["#3B82F6", "#6366f1", "#10B981", "#F59E0B", "#EC4899", "#06B6D4"]
    out: List[Dict[str, Any]] = []
    profile_names = _list_live_profile_names()

    for idx, pname in enumerate(profile_names):
        home = _profile_home(pname)
        bid = _profile_to_bot_id(pname)
        ui = ui_by_id.get(bid) or ui_by_id.get(pname) or {}
        pyaml = _read_profile_yaml(home)
        hb_meta = (pyaml.get("ui_meta") or {}).get("hermes-bots") if isinstance(pyaml.get("ui_meta"), dict) else {}
        if not isinstance(hb_meta, dict):
            hb_meta = {}
        name = (
            str(hb_meta.get("title") or "").strip()
            or str(pyaml.get("display_name") or "").strip()
            or str(ui.get("name") or "").strip()
            or ("Jord" if pname == "default" else pname.replace("-", " ").title())
        )
        desc = str(pyaml.get("description") or "").strip() or str(ui.get("description") or "").strip()
        role = str(ui.get("role") or "").strip() or (
            "Primary Personal Agent" if pname == "default" else (desc[:64] if desc else "Hermes Bot")
        )
        handle = "hermes" if pname == "default" and "hermes" not in profile_names else pname
        tip_sid = _native_bot_chat_tip(pname)
        bot_obj: Dict[str, Any] = {
            "id": bid,
            "profile": pname,
            "handle": handle,
            "name": name,
            "role": role,
            "status": "online" if pname == "default" else "ready",
            "engine": "hermes",
            "color": str(ui.get("color") or palette[idx % len(palette)]),
            "description": desc,
            "systemPrompt": _read_profile_soul(home),
            "contextMode": "rolling",
            "includeRoutines": bool(ui.get("includeRoutines", pname == "default")),
        }
        if tip_sid:
            bot_obj["sessionId"] = tip_sid
        if ui.get("avatar"):
            bot_obj["avatar"] = ui["avatar"]
        elif pname != "default":
            bot_obj["avatar"] = {"kind": "mascot", "hue": (idx * 140) % 360}
        else:
            bot_obj["avatar"] = {"kind": "mascot", "hue": 0}
        out.append(bot_obj)
    return out


def _bot_session_map(meta: Optional[Dict[str, Any]] = None) -> Dict[str, Dict[str, Any]]:
    """Map canonical 'Bot Chat' session_id -> native bot dict across all Hermes profiles."""
    mapping: Dict[str, Dict[str, Any]] = {}
    for bot in _discover_native_bots(meta):
        sid = bot.get("sessionId")
        if sid:
            mapping[str(sid)] = bot
            _session_profiles[str(sid)] = str(bot["profile"])
    return mapping


def _find_bot_for_session(meta: Optional[Dict[str, Any]], session_id: str) -> Optional[Dict[str, Any]]:
    return _bot_session_map(meta).get(session_id)


def _build_bot_session_summary(
    bot: Dict[str, Any],
    sid: str,
    conn: Optional[sqlite3.Connection] = None,
) -> Dict[str, Any]:
    prof = str(bot.get("profile") or _bot_id_to_profile(str(bot.get("id") or "jord")))
    client = acp_pool.get(prof)
    live_meta = client.get_session_meta(sid)
    srow = None
    own_conn = None
    if conn is None:
        try:
            own_conn = _open_state_db(prof)
            conn = own_conn
        except Exception:
            conn = None
    try:
        if conn is not None:
            try:
                srow = conn.execute(
                    "SELECT id, source, title, model, billing_provider, message_count, input_tokens, output_tokens, "
                    "cache_read_tokens, COALESCE(length(system_prompt), 0) AS sp_len, "
                    "started_at, last_activity_at, pinned, model_config "
                    "FROM sessions WHERE id = ?",
                    (sid,),
                ).fetchone()
            except Exception:
                srow = None
        fallback_model = _read_default_model_from_config()["fullId"]
        eff_model = live_meta.get("model") or (_session_model_with_provider(srow, fallback_model) if srow else fallback_model)
        ctx_win = _session_context_window(live_meta, eff_model)
        used_tok = _estimate_active_context_tokens(conn, sid, srow, ctx_win, profile=prof, live_meta=live_meta) if (conn and srow) else live_meta.get("usedTokens", 0)
        eff_reasoning, eff_reasoning_opts = _resolve_session_reasoning(sid, eff_model, srow)
        return {
            "id": sid,
            "title": bot.get("name") or "Bot",
            "source": (srow["source"] if srow else "bot") or "bot",
            "model": eff_model,
            "reasoningEffort": eff_reasoning,
            "reasoningOptions": eff_reasoning_opts,
            "messageCount": (srow["message_count"] or 0) if srow else 0,
            "modelsUsed": [eff_model] if eff_model else [],
            "usedTokens": used_tok,
            "contextWindow": ctx_win,
            "lastActivityAt": (srow["last_activity_at"] or srow["started_at"] or time.time()) if srow else time.time(),
            "pinned": True,
            "isMain": True,
            "isBotChat": True,
            "botId": bot.get("id", "jord"),
            "botContextMode": "rolling",
            "isRunning": run_manager.is_running(sid),
            "runStartedAt": run_manager.run_started_at(sid),
            "liveStatus": run_manager.get_live_status(sid)[0],
            "liveMood": run_manager.get_live_status(sid)[1],
        }
    finally:
        if own_conn is not None:
            own_conn.close()


async def _ensure_native_bot_chat(profile: str) -> str:
    """Resolve or mint the canonical Hermes 'Bot Chat' session for *profile* via the multiplexed gateway authority."""
    existing = _native_bot_chat_tip(profile)
    if existing:
        _session_profiles[existing] = profile
        return existing

    home = _profile_home(profile)

    def _create_via_authority() -> Optional[str]:
        from tools.bot_live_delivery import _authority_rpc

        res = _authority_rpc(
            home,
            "session.create",
            {"title": "Bot Chat", "cwd": str(WORKSPACE), "accept_hooks": os.getenv("JORD_ACCEPT_HOOKS") == "1"},
        )
        if isinstance(res, dict):
            return str(res.get("session_id") or res.get("sessionId") or "") or None
        return None

    try:
        sid = await asyncio.to_thread(_create_via_authority)
        if sid:
            _session_profiles[sid] = profile
            return sid
    except Exception as exc:
        logger.warning("Gateway session.create for %s Bot Chat fell back to ACP: %s", profile, exc)

    client = acp_pool.get(profile)
    res = await client.new_session()
    sid = str(res["sessionId"])
    _session_profiles[sid] = profile
    try:
        await client.prompt(sid, [{"type": "text", "text": "/title Bot Chat"}])
    except Exception:
        try:
            from hermes_state import SessionDB

            db = SessionDB(db_path=home / "state.db")
            try:
                db.set_session_title(sid, "Bot Chat")
            finally:
                db.close()
        except Exception:
            logger.debug("Fallback set_session_title failed for %s", sid, exc_info=True)
    return sid


def _ensure_main_session_id() -> Optional[str]:
    tip = _native_bot_chat_tip("default")
    if tip:
        return tip
    meta = _load_meta()
    return meta.get("mainSessionId")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    try:
        acp_permission_policy["defer_approvals"] = bool(_load_meta().get("approvalsToInbox", True))
    except Exception:
        pass
    acp_pool.set_unsolicited_callback(run_manager.handle_unsolicited_update)
    # Local follow-up storage works independently of optional source adapters.
    with attention_api.transaction(init=True) as c:
        attention_api.sources.initialize(c)
    wakeup_scheduler.start()
    warm_task = asyncio.create_task(_warm_start())
    attention_task = asyncio.create_task(attention_api.deliver_loop(_native_bot_chat_tip, push_manager, run_manager.enqueue_wake))
    yield
    attention_task.cancel()
    await asyncio.gather(attention_task, return_exceptions=True)
    await wakeup_scheduler.stop()
    warm_task.cancel()
    await acp_pool.shutdown_all()


async def _warm_start() -> None:
    try:
        await acp.ensure_started()
        if not acp.models_catalog:
            await _prime_catalog()
    except Exception as exc:
        logger.warning("ACP warm start deferred: %s", exc)


async def _prime_catalog() -> None:
    try:
        sid = _ensure_main_session_id()
        if sid:
            await acp.ensure_session_loaded(sid)
        else:
            res = await acp.new_session()
            meta = _load_meta()
            meta["mainSessionId"] = res["sessionId"]
            meta["chatMeta"].setdefault(res["sessionId"], {})["title"] = "Jord"
            meta["chatMeta"][res["sessionId"]]["pinned"] = True
            _save_meta(meta)
    except Exception as exc:
        logger.warning("Failed to prime ACP catalog: %s", exc)


app = FastAPI(title="Jord Bridge", version="0.1.0", lifespan=lifespan)

app.include_router(attention_api.router)

app.add_middleware(DeviceGate)


@app.middleware("http")
async def cache_policy(request: Request, call_next):
    response = await call_next(request)
    if request.url.path in ("/", "/index.html", "/sw.js"):
        response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
        response.headers["Pragma"] = "no-cache"
        if request.url.path == "/sw.js":
            response.headers["Service-Worker-Allowed"] = "/"
    return response


# ---------------------------------------------------------------------------
# Health & Models
# ---------------------------------------------------------------------------

class AppEventBus:
    """Lightweight in-process pub/sub pushing real-time SSE events to all open Jord clients."""

    def __init__(self) -> None:
        self._subs: set[asyncio.Queue[Dict[str, Any]]] = set()
        self._last_status_at: Dict[str, float] = {}

    def subscribe(self) -> asyncio.Queue[Dict[str, Any]]:
        q: asyncio.Queue[Dict[str, Any]] = asyncio.Queue(maxsize=64)
        self._subs.add(q)
        return q

    def unsubscribe(self, q: asyncio.Queue[Dict[str, Any]]) -> None:
        self._subs.discard(q)

    def publish(self, event_type: str, session_id: Optional[str] = None, extra: Optional[Dict[str, Any]] = None) -> None:
        if not self._subs:
            return
        now = time.time()
        # Coalesce high-frequency status updates to at most 1/sec per session
        if event_type == "status" and session_id:
            if now - self._last_status_at.get(session_id, 0.0) < 1.0:
                return
            self._last_status_at[session_id] = now
        evt: Dict[str, Any] = {"type": event_type, "ts": now}
        if session_id:
            evt["sessionId"] = session_id
        if extra:
            evt.update(extra)
        for q in list(self._subs):
            try:
                if q.full():
                    try:
                        q.get_nowait()
                    except asyncio.QueueEmpty:
                        pass
                q.put_nowait(evt)
            except Exception:
                pass


app_events = AppEventBus()


@app.get("/api/events")
async def stream_app_events(request: Request) -> StreamingResponse:
    client_host = request.client.host if request.client else None
    if not request.state.paired:
        raise HTTPException(status_code=403, detail="Forbidden")
    q = app_events.subscribe()

    async def _gen():
        try:
            yield f"data: {json.dumps({'type': 'hello', 'ts': time.time()})}\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    evt = await asyncio.wait_for(q.get(), timeout=25.0)
                    yield f"data: {json.dumps(evt, ensure_ascii=False)}\n\n"
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        except asyncio.CancelledError:
            pass
        finally:
            app_events.unsubscribe(q)

    return StreamingResponse(
        _gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-store, must-revalidate",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.get("/api/health")
async def get_health() -> Dict[str, Any]:
    cfg = _read_default_model_from_config()
    screen_available = (HERMES_HOME / "bot-desktop" / "rfb.sock").exists()
    return {
        "ok": True,
        "name": "Jord",
        "hermes": acp.agent_info or {"name": "hermes-agent"},
        "defaultModel": cfg["fullId"] or acp.default_model,
        "defaultReasoningEffort": _read_default_reasoning_from_config() or acp.default_reasoning_effort,
        "screenAvailable": screen_available,
        "mainSessionId": _ensure_main_session_id(),
        "timestamp": time.time(),
    }


@app.get("/api/narrator/status")
async def get_narrator_status() -> Dict[str, Any]:
    return status_narrator.diagnostics()


@app.get("/api/models")
async def get_models() -> Dict[str, Any]:
    cfg = _read_default_model_from_config()
    if not acp.models_catalog:
        try:
            await _prime_catalog()
        except Exception:
            pass
    models = list(acp.models_catalog)
    if not models:
        models = [{"id": cfg["fullId"], "name": f"{cfg['provider']} · {cfg['model']}"}]
    default_model = cfg["fullId"] or acp.default_model
    return {
        "defaultModel": default_model,
        "defaultReasoningEffort": _read_default_reasoning_from_config() or acp.default_reasoning_effort,
        "reasoningOptions": _supported_reasoning_efforts(default_model),
        "configDefault": cfg,
        "models": models,
    }


class SetModelBody(BaseModel):
    modelId: str
    sessionId: Optional[str] = None
    setAsDefault: bool = False


@app.post("/api/models/select")
async def select_model(body: SetModelBody) -> Dict[str, Any]:
    target_sid = body.sessionId or _ensure_main_session_id()
    target_acp = _acp_for_session(target_sid) if target_sid else acp
    if target_sid:
        await target_acp.set_model(target_sid, body.modelId)
    if body.setAsDefault and target_acp.profile == "default":
        acp.default_model = body.modelId
        await asyncio.to_thread(_persist_default_model_config, body.modelId)
    effort, options = _resolve_session_reasoning(target_sid or "", body.modelId)
    used_tok, ctx_win = (
        await asyncio.to_thread(_db_session_usage, target_sid, body.modelId, target_acp.profile)
        if target_sid
        else (0, _estimate_context_window(body.modelId))
    )
    if target_sid:
        await run_manager.broadcast(
            target_sid,
            {
                "type": "usage",
                "usedTokens": used_tok or 0,
                "contextWindow": ctx_win,
            },
        )
    return {
        "ok": True,
        "modelId": body.modelId,
        "sessionId": target_sid,
        "reasoningEffort": effort,
        "reasoningOptions": options,
        "usedTokens": used_tok or 0,
        "contextWindow": ctx_win,
    }


class SetReasoningBody(BaseModel):
    effort: str
    sessionId: Optional[str] = None
    setAsDefault: bool = False


@app.post("/api/reasoning/select")
async def select_reasoning(body: SetReasoningBody) -> Dict[str, Any]:
    allowed = {"default", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"}
    effort = str(body.effort or "default").strip().lower()
    if effort not in allowed:
        raise HTTPException(status_code=400, detail=f"Unsupported reasoning effort: {effort}")
    target_sid = body.sessionId or _ensure_main_session_id()
    target_acp = _acp_for_session(target_sid) if target_sid else acp
    if target_sid:
        await target_acp.set_reasoning_effort(target_sid, effort)
    if body.setAsDefault and effort != "default" and target_acp.profile == "default":
        acp.default_reasoning_effort = effort
        try:
            await asyncio.to_thread(
                subprocess.run,
                ["hermes", "config", "set", "agent.reasoning_effort", effort],
                capture_output=True,
                timeout=10,
                check=False,
            )
        except Exception:
            pass
    live_meta = target_acp.get_session_meta(target_sid or "") if target_sid else {}
    model_id = live_meta.get("model") or target_acp.default_model or _read_default_model_from_config()["fullId"]
    resolved_effort, options = _resolve_session_reasoning(target_sid or "", model_id)
    if effort != "default":
        resolved_effort = live_meta.get("reasoningEffort") or effort
    return {
        "ok": True,
        "effort": resolved_effort,
        "reasoningOptions": options,
        "sessionId": target_sid,
    }


# ---------------------------------------------------------------------------
# Chats & Messages (Unified Main Jord Chat + Side Chats)
# ---------------------------------------------------------------------------

MEDIA_LINE_RE = re.compile(r"(?im)^\s*MEDIA:\s*(\S+)\s*$")
MD_LOCAL_IMG_RE = re.compile(r"!\[([^\]]*)\]\(((?:file://)?(?:/home/|/tmp/)[^)\s]+)\)")
MD_LOCAL_MEDIA_LINK_RE = re.compile(
    r"(?<!!)\[([^\]]*)\]\(((?:file://)?(?:/home/|/tmp/)[^)\s]+?\.(?:png|jpe?g|webp|gif|avif|bmp|svg|mp4|webm|mov|m4v))\)",
    re.IGNORECASE,
)
_USER_IMG_FALLBACK_RE = re.compile(
    r"\[The user sent an image[^\]]*?image_url:\s*((?:file://)?(?:/home/|/tmp/|https?://)[^\s\]]+)[^\]]*\]",
    re.IGNORECASE,
)
_USER_IMG_DESC_BLOCK_RE = re.compile(
    r"\[The user sent an image~\s*Here's what I can see[^\n]*\n.*?\](?:\s*\[If you need a closer look[^\]]*?image_url:\s*((?:file://)?(?:/home/|/tmp/|https?://)[^\s\]]+)[^\]]*\])?",
    re.IGNORECASE | re.DOTALL,
)
_USER_IMG_CLOSER_RE = re.compile(
    r"\[If you need a closer look[^\]]*?image_url:\s*((?:file://)?(?:/home/|/tmp/|https?://)[^\s\]]+)[^\]]*\]",
    re.IGNORECASE,
)
ALLOWED_MEDIA_ROOTS = (Path.home().resolve(), Path("/tmp").resolve())
PINNED_MEDIA_DIR = UPLOADS_DIR / "pinned"
PINNED_MEDIA_DIR.mkdir(parents=True, exist_ok=True)


def _pin_ephemeral_media(path: Path) -> Path:
    """Copy ephemeral Hermes cache images/videos into permanent `jord-uploads/pinned/` on first read
    so Hermes's cache cleaner never breaks older chat images."""
    s = str(path)
    if "/.hermes/cache/" not in s and "/browser-harness/tmp/" not in s:
        return path
    import hashlib
    import shutil

    ext = path.suffix.lower() if path.suffix else ".png"
    key = hashlib.sha256(s.encode("utf-8")).hexdigest()[:24]
    pinned = PINNED_MEDIA_DIR / f"{key}{ext}"
    if pinned.is_file():
        return pinned
    if path.is_file():
        try:
            tmp = pinned.with_suffix(pinned.suffix + ".tmp")
            shutil.copy2(path, tmp)
            tmp.replace(pinned)
            return pinned
        except Exception:
            return path
    return path


def _resolve_existing_media_url(raw_path: str) -> Optional[str]:
    """Return a servable `/api/media?path=...` (or remote/data) URL, pinning ephemeral cache
    files and returning None if a local file has already been pruned from disk."""
    clean = raw_path.strip()
    if clean.startswith("file://"):
        clean = unquote(clean[len("file://"):])
    if clean.startswith(("http://", "https://", "data:", "/api/")):
        return clean
    try:
        p = Path(clean).expanduser()
        pinned = _pin_ephemeral_media(p)
        if pinned.is_file():
            return f"/api/media?path={quote(str(pinned), safe='')}"
    except Exception:
        pass
    return None


def _local_path_to_media_url(raw_path: str) -> str:
    clean = raw_path.strip()
    if clean.startswith("file://"):
        clean = unquote(clean[len("file://"):])
    if clean.startswith(("http://", "https://", "data:", "/api/")):
        return clean
    resolved = _resolve_existing_media_url(clean)
    return resolved or f"/api/media?path={quote(clean, safe='')}"


def _extract_user_vision_images(text: str) -> tuple[str, List[str]]:
    """Unwrap Hermes's `[The user sent an image ... image_url: /home/...]` envelopes into
    real `images` entries + clean user text."""
    if not text or ("The user sent an image" not in text and "image_url:" not in text):
        return text, []
    found: List[str] = []
    expired_count = 0

    def _handle_url(raw: Optional[str]) -> str:
        nonlocal expired_count
        if raw:
            url = _resolve_existing_media_url(raw)
            if url:
                if url not in found:
                    found.append(url)
            else:
                expired_count += 1
        else:
            expired_count += 1
        return ""

    cleaned = _USER_IMG_FALLBACK_RE.sub(lambda m: _handle_url(m.group(1)), text)
    cleaned = _USER_IMG_DESC_BLOCK_RE.sub(lambda m: _handle_url(m.group(1)), cleaned)
    cleaned = _USER_IMG_CLOSER_RE.sub(lambda m: _handle_url(m.group(1)), cleaned)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()
    if not cleaned and not found and expired_count > 0:
        cleaned = "*[Image expired from cache]*"
    return cleaned, found


def _extract_media_lines(text: str) -> tuple[str, List[str]]:
    found: List[str] = []
    inline_imgs: set[str] = set()

    def _collect(match: re.Match[str]) -> str:
        raw = match.group(1).strip()
        if raw:
            url = _resolve_existing_media_url(raw)
            if url and url not in found:
                found.append(url)
        return ""

    def _rewrite_inline_img(match: re.Match[str]) -> str:
        url = _local_path_to_media_url(match.group(2))
        inline_imgs.add(url)
        return f"![{match.group(1)}]({url})"

    def _rewrite_media_link(match: re.Match[str]) -> str:
        raw = match.group(2)
        url = _resolve_existing_media_url(raw)
        if url:
            if url not in inline_imgs and url not in found:
                found.append(url)
            return f"[{match.group(1)}]({url})"
        return f"[{match.group(1)}]({_local_path_to_media_url(raw)})"

    cleaned = MEDIA_LINE_RE.sub(_collect, text)
    cleaned = MD_LOCAL_IMG_RE.sub(_rewrite_inline_img, cleaned)
    cleaned = MD_LOCAL_MEDIA_LINK_RE.sub(_rewrite_media_link, cleaned)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()
    return cleaned, found


_BOT_DM_MSG_RE = re.compile(
    r"^\s*Message from\s+(?:🤖\s*)?(.+?)\s*\(@([A-Za-z0-9_@.-]+)\):\s*(.*)",
    re.DOTALL,
)
_BG_PROC_RE = re.compile(r"^\s*\[IMPORTANT:\s*Background process\s+(\S+)\s+([^\n\]]+)", re.IGNORECASE)
_PROFILE_HOME_ARG_RE = re.compile(r"--profile-home\s+\S+/profiles/([A-Za-z0-9_-]+)")
_STEER_ENVELOPE_RE = re.compile(
    r"^\s*\[OUT-OF-BAND USER MESSAGE[^\]]*\]\s*\n?(.*?)\n?\s*\[/OUT-OF-BAND USER MESSAGE\]\s*$",
    re.DOTALL,
)


def _unwrap_steer_message(text: str) -> tuple[str, bool]:
    """Unwrap Hermes's `[OUT-OF-BAND USER MESSAGE ...]` steer wrapper into clean user text."""
    if not text or "[OUT-OF-BAND USER MESSAGE" not in text:
        return text, False
    m = _STEER_ENVELOPE_RE.match(text)
    if m:
        return m.group(1).strip(), True
    return text, False


def _friendly_bot_name(handle: str) -> str:
    clean = (handle or "").strip().lstrip("@").lower()
    if clean in ("hermes", "default", "jord"):
        return "Jord"
    try:
        for b in _discover_native_bots():
            if str(b.get("handle") or "").lower() == clean or str(b.get("id") or "").lower() == clean or str(b.get("profile") or "").lower() == clean:
                return str(b.get("name") or clean.title())
    except Exception:
        pass
    return clean.replace("-", " ").title() if clean else "Teammate"


def _classify_internal_user_message(text: str, display_kind: Optional[str]) -> Optional[Dict[str, Any]]:
    """Turn Hermes internal gateway notifications & teammate bot DMs into clean structured notes."""
    raw = (text or "").strip()
    dk = (display_kind or "").strip().lower()
    if not raw:
        return None

    # 1. Incoming teammate Bot DM: "Message from 🤖 Jord (@hermes): ..."
    dm_match = _BOT_DM_MSG_RE.match(raw)
    if dm_match:
        sender_name = dm_match.group(1).strip()
        sender_handle = dm_match.group(2).strip().lstrip("@")
        body = dm_match.group(3).strip()
        # Strip any trailing [INTERNAL NOTIFICATION ...] footer if present
        body = re.split(r"\n*\[INTERNAL NOTIFICATION\b", body, maxsplit=1)[0].strip()
        # Separate optional "Reply needed:" / "Constraints:" envelope lines cleanly
        meta_parts: List[str] = []
        clean_lines: List[str] = []
        for line in body.splitlines():
            if line.startswith(("Reply needed:", "Constraints:")):
                meta_parts.append(line.strip())
            else:
                clean_lines.append(line)
        clean_body = "\n".join(clean_lines).strip()
        # Strip [no reply needed] marker cleanly
        if clean_body.startswith("[no reply needed]"):
            clean_body = clean_body[len("[no reply needed]"):].strip()
        return {
            "kind": "bot_dm",
            "label": f"{sender_name} messaged",
            "actor": sender_name,
            "handle": sender_handle,
            "body": clean_body,
            "meta": " · ".join(meta_parts) if meta_parts else None,
        }

    # 1a. Self-scheduled session wakeup injected back into this chat
    if raw.startswith("[Session wakeup:"):
        m_reason = re.search(r"^Reason:\s*(.+)$", raw, re.M)
        reason = (m_reason.group(1).strip() if m_reason else "Scheduled wakeup") or "Scheduled wakeup"
        if len(reason) > 120:
            reason = reason[:117] + "…"
        return {
            "kind": "system_note",
            "label": f"Woke up · {reason}",
            "status": "ok",
        }

    # 1b. Webhook wake (e.g. Grok Bot ping routed back to this chat)
    if raw.startswith("[Webhook wake:"):
        m_route = re.match(r"^\[Webhook wake:\s*([^\]|]+)", raw)
        route_label = m_route.group(1).strip() if m_route else "webhook"
        if route_label == "grok-ping":
            m_bot = re.search(r"^Bot:\s*(.+)$", raw, re.M)
            m_urg = re.search(r"^Urgency:\s*(.+)$", raw, re.M)
            m_msg = re.search(r"^Message:\s*\n(.*?)(?:\n\nHandle it now|\Z)", raw, re.M | re.S)
            bot_name = (m_bot.group(1).strip() if m_bot else "Grok Bot") or "Grok Bot"
            urg = (m_urg.group(1).strip().lower() if m_urg else "normal")
            preview_raw = (m_msg.group(1).strip() if m_msg else "")
            return {
                "kind": "bot_reply",
                "label": f"{bot_name} pinged" + (" (urgent)" if urg.startswith("u") else ""),
                "actor": bot_name,
                "handle": re.sub(r"[^a-z0-9]+", "-", bot_name.lower()).strip("-") or "grok-bot",
                "status": "ok",
                "preview": (preview_raw[:180] + "…") if len(preview_raw) > 180 else preview_raw,
            }
        return {
            "kind": "system_note",
            "label": f"Webhook wake ({route_label})",
            "status": "ok",
        }

    # 2. Background process completion / internal gateway wake-up notification
    is_internal = (
        dk in ("process_complete", "internal_notification", "background_notification")
        or raw.startswith("[IMPORTANT: Background process ")
        or "[INTERNAL NOTIFICATION" in raw
    )
    if not is_internal:
        return None

    # Detect bot_mode_dm.py reply delivery wake-up
    if "bot_mode_dm.py" in raw or '"delivery_id"' in raw:
        out_json: Dict[str, Any] = {}
        out_idx = raw.find("Output:\n")
        if out_idx != -1:
            candidate = raw[out_idx + len("Output:\n"):]
            brace_start = candidate.find("{")
            if brace_start != -1:
                try:
                    out_json, _ = json.JSONDecoder().raw_decode(candidate, brace_start)
                except Exception:
                    out_json = {}
        outcome = str(out_json.get("outcome") or "").strip()
        status = str(out_json.get("status") or "settled").strip().lower()
        reply_text = str(out_json.get("reply") or "").strip()

        handle = ""
        m_at = re.search(r"@([A-Za-z0-9_-]+)", outcome)
        if m_at:
            handle = m_at.group(1)
        else:
            m_prof = _PROFILE_HOME_ARG_RE.search(raw)
            if m_prof:
                handle = m_prof.group(1)
        actor = _friendly_bot_name(handle)

        if status == "settled":
            label = f"{actor} replied"
        elif status in ("queued", "claimed"):
            label = f"Waiting on {actor}"
        else:
            label = outcome or f"{actor} couldn't reply"

        return {
            "kind": "bot_reply",
            "label": label,
            "actor": actor,
            "handle": handle or actor.lower(),
            "status": status,
            "preview": (reply_text[:180] + "…") if len(reply_text) > 180 else reply_text,
        }

    # Generic background process / gateway notice
    m_bg = _BG_PROC_RE.match(raw)
    if m_bg:
        summary = m_bg.group(2).strip().rstrip(".").rstrip("]")
        failed = "exit code 0" not in summary.lower() and ("fail" in summary.lower() or "error" in summary.lower() or "exit code" in summary.lower())
        return {
            "kind": "system_note",
            "label": "Background task failed" if failed else "Background task finished",
            "status": "error" if failed else "ok",
        }

    return {
        "kind": "system_note",
        "label": "Gateway notification",
        "status": "ok",
    }


_HERMES_INTERNAL_USER_PREFIXES = (
    "[System: Your previous response ",
    "[System: Your previous tool call ",
    "[System: The active model for this chat has changed ",
)

_HERMES_SILENT_SENTINELS = frozenset({"[SILENT]", "NO_REPLY", "[NO_REPLY]"})

_HERMES_FAILED_TURN_NOTICES = frozenset(
    {
        "This turn did not complete. Some actions may already have run; verify their effects before resending.",
        "Your request was not processed. Send it again if you still want me to carry it out.",
        "An automated delivery was interrupted and was not run again. Some actions may already have run; verify their effects.",
    }
)


def _classify_assistant_turn_status(
    text: str, display_kind: Optional[str], raw_metadata: Any
) -> tuple[Optional[Dict[str, Any]], bool]:
    """Turn Hermes's `failed_turn` / `interrupted` persistence into a clear UI status.

    Returns ``(turn_status, strip_boilerplate_content)``.
    Hermes writes the same generic ``display_kind="failed_turn"`` notice for both
    user-paused turns (``display_metadata`` empty) and real errors (``display_metadata``
    has ``error`` / ``error_surface``). Distinguishing them lets the UI show a clean
    "Interrupted" state on pause and the actual failure reason when something broke.
    """
    dk = (display_kind or "").strip().lower()
    stripped = (text or "").strip()
    meta: Dict[str, Any] = {}
    if isinstance(raw_metadata, dict):
        meta = raw_metadata
    elif isinstance(raw_metadata, str) and raw_metadata.strip():
        try:
            parsed = json.loads(raw_metadata)
            if isinstance(parsed, dict):
                meta = parsed
        except Exception:
            meta = {}

    is_failed_turn = dk == "failed_turn" or stripped in _HERMES_FAILED_TURN_NOTICES
    is_meta_interrupted = meta.get("interrupted") is True

    if not is_failed_turn and not is_meta_interrupted:
        return None, False

    err_text = str(meta.get("error") or "").strip()
    err_surface = meta.get("error_surface") if isinstance(meta.get("error_surface"), dict) else {}
    err_code = str(err_surface.get("code") or "").strip().lower()

    if err_text or err_surface:
        low_err = err_text.lower()
        if err_code == "rate_limit" or "http 429" in low_err or "rate limit" in low_err:
            label = "Rate limited"
        elif err_code == "auth" or "http 401" in low_err or "revoked" in low_err:
            label = "Auth error"
        elif err_code == "timeout" or "timed out" in low_err or "timeout" in low_err:
            label = "Timed out"
        elif err_code == "context_overflow":
            label = "Context limit reached"
        else:
            label = "Turn failed"
        return (
            {
                "kind": "error",
                "label": label,
                "detail": err_text or err_code or None,
                "code": err_code or None,
                "retryable": bool(err_surface.get("retryable", False)),
            },
            is_failed_turn,
        )

    detail: Optional[str] = None
    if stripped.lower().startswith("gateway shutting down:"):
        detail = "Gateway restarted"
    elif stripped.lower().startswith("an automated delivery was interrupted"):
        detail = "Automated run stopped"

    return (
        {
            "kind": "interrupted",
            "label": "Interrupted",
            "detail": detail,
        },
        is_failed_turn,
    )


def _parse_message_row(row: sqlite3.Row) -> Optional[Dict[str, Any]]:
    role = row["role"]
    content = row["content"] or ""
    if role == "system":
        return None
    keys = row.keys()
    if "_compressed_summary" in keys and row["_compressed_summary"]:
        # Hermes' context-compaction summary: shown as a one-line marker, never as a raw bubble.
        return {"id": str(row["id"]), "role": "user", "content": "", "images": [], "toolCalls": [],
                "timestamp": row["timestamp"] or 0, "compaction": {}}
    tool_calls_raw = row["tool_calls"]
    tool_calls: List[Dict[str, Any]] = []
    if tool_calls_raw:
        try:
            parsed = json.loads(tool_calls_raw)
            if isinstance(parsed, list):
                for tc in parsed:
                    fn = tc.get("function") or {}
                    tool_calls.append(
                        {
                            "id": tc.get("id") or str(uuid.uuid4()),
                            "name": fn.get("name") or tc.get("name") or "tool",
                            "args": fn.get("arguments") or tc.get("arguments") or "",
                            "status": "completed",
                        }
                    )
        except Exception:
            pass

    if role == "tool":
        return {
            "id": str(row["id"]),
            "role": "tool",
            "toolName": row["tool_name"] or "tool",
            "toolCallId": row["tool_call_id"],
            "content": content if isinstance(content, str) else json.dumps(content),
            "timestamp": row["timestamp"] or 0,
        }

    # Handle multimodal JSON content arrays
    text_content = ""
    images: List[str] = []
    if isinstance(content, str) and content.startswith("[") and '"type"' in content[:100]:
        try:
            parts = json.loads(content)
            if isinstance(parts, list):
                text_chunks = []
                for p in parts:
                    if isinstance(p, dict):
                        if p.get("type") == "text" and p.get("text"):
                            text_chunks.append(str(p["text"]))
                        elif p.get("type") == "image_url":
                            url = (p.get("image_url") or {}).get("url")
                            if url:
                                images.append(_local_path_to_media_url(str(url)))
                text_content = "\n".join(text_chunks)
            else:
                text_content = content
        except Exception:
            text_content = content
    else:
        text_content = str(content)

    steered = False
    if role == "user":
        text_content, steered = _unwrap_steer_message(text_content)
        text_content, vision_imgs = _extract_user_vision_images(text_content)
        for v_url in vision_imgs:
            if v_url not in images:
                images.append(v_url)

    text_content, extracted_media = _extract_media_lines(text_content)
    for m_url in extracted_media:
        if m_url not in images:
            images.append(m_url)

    raw_display_metadata = row["display_metadata"] if "display_metadata" in keys else None
    if isinstance(raw_display_metadata, str) and '"model_only"' in raw_display_metadata:
        try:
            dm_obj = json.loads(raw_display_metadata)
            if isinstance(dm_obj, dict) and dm_obj.get("model_only") is True:
                return None
        except Exception:
            pass

    dk_lower = str(row["display_kind"] or "").strip().lower()
    if role == "user" and not steered:
        stripped_user = text_content.strip()
        if dk_lower == "model_switch" or stripped_user.startswith(_HERMES_INTERNAL_USER_PREFIXES):
            return None

    event_note = _classify_internal_user_message(text_content, row["display_kind"]) if role == "user" and not steered else None
    if event_note is not None:
        # Keep clean body for bot DMs, hide giant raw gateway payloads for wake-up notes
        text_content = event_note.get("body") or ""

    turn_status = None
    if role == "assistant":
        if not tool_calls and not images and text_content.strip().upper() in _HERMES_SILENT_SENTINELS:
            return None
        turn_status, strip_boilerplate = _classify_assistant_turn_status(
            text_content, row["display_kind"], raw_display_metadata
        )
        if strip_boilerplate:
            text_content = ""

    reasoning_text = row["reasoning_content"] or row["reasoning"] or None
    # Skip empty assistant shells only if there's no text, no tools, no images, no reasoning, no event note, and no turn status
    if (
        not text_content.strip()
        and not tool_calls
        and not images
        and not reasoning_text
        and event_note is None
        and turn_status is None
    ):
        return None

    out: Dict[str, Any] = {
        "id": str(row["id"]),
        "role": role,
        "content": text_content,
        "images": images,
        "toolCalls": tool_calls,
        "reasoning": reasoning_text,
        "timestamp": row["timestamp"] or 0,
        "tokenCount": row["token_count"] or 0,
        "displayKind": row["display_kind"],
    }
    if turn_status is not None:
        out["turnStatus"] = turn_status
        if turn_status.get("kind") == "interrupted":
            out["interrupted"] = True
    if steered:
        out["steered"] = True
    if event_note is not None:
        out["eventNote"] = event_note
    if "compacted" in keys and row["compacted"]:
        out["compacted"] = True  # folded into a later summary: Jord no longer sees it
    return out


def _session_model_windows(conn: sqlite3.Connection, session_id: str) -> List[tuple]:
    """(first_seen, last_seen, "provider:model") for every model that answered in a session.
    Hermes doesn't record the model per message, but it does log each model's usage window."""
    try:
        rows = conn.execute(
            "SELECT model, billing_provider, first_seen, last_seen FROM session_model_usage "
            "WHERE session_id = ? AND COALESCE(task, '') = '' AND model IS NOT NULL",
            (session_id,),
        ).fetchall()
    except sqlite3.Error:
        return []
    out = []
    for r in rows:
        full = f"{r['billing_provider']}:{r['model']}" if r["billing_provider"] else r["model"]
        out.append((float(r["first_seen"] or 0), float(r["last_seen"] or 0), full))
    return out


def _model_at(windows: List[tuple], ts: float) -> Optional[str]:
    """The model active at ``ts``: among windows containing it (with slack for the message being
    saved just after the API call), the narrowest wins (so A→B→A attributes the B stretch to B);
    otherwise the window whose edge is nearest."""
    if not windows or not ts:
        return None
    slack = 180.0
    containing = [w for w in windows if w[0] - slack <= ts <= w[1] + slack]
    if containing:
        return min(containing, key=lambda w: w[1] - w[0])[2]
    return min(windows, key=lambda w: min(abs(ts - w[0]), abs(ts - w[1])))[2]


def _load_recent_cron_feed(limit: int = 8) -> List[Dict[str, Any]]:
    """Recent cronjob responses from state.db so the main Jord chat stays synced with routines."""
    items: List[Dict[str, Any]] = []
    try:
        conn = _open_state_db()
        rows = conn.execute(
            """
            SELECT s.id AS sid, s.title, s.model, m.id AS mid, m.content, m.timestamp
            FROM sessions s
            JOIN messages m ON m.session_id = s.id
            WHERE s.source = 'cron' AND m.role = 'assistant' AND m.content IS NOT NULL AND length(trim(m.content)) > 0
            ORDER BY m.timestamp DESC
            LIMIT ?
            """,
            (limit,),
        ).fetchall()
        conn.close()
        for r in reversed(rows):
            items.append(
                {
                    "id": f"cron-{r['mid']}",
                    "role": "assistant",
                    "content": str(r["content"]),
                    "timestamp": r["timestamp"] or 0,
                    "source": "routine",
                    "routineTitle": r["title"] or "Routine",
                    "model": r["model"],
                    "toolCalls": [],
                    "images": [],
                }
            )
    except Exception as exc:
        logger.debug("Cron feed load failed: %s", exc)
    return items


def _extract_subagent_parent(row: Any) -> Optional[str]:
    parent = str(row["parent_session_id"] or "").strip() if "parent_session_id" in row.keys() else ""
    if parent:
        return parent
    try:
        mc = json.loads(row["model_config"] or "{}") if "model_config" in row.keys() and row["model_config"] else {}
        df = str(mc.get("_delegate_from") or "").strip()
        return df or None
    except Exception:
        return None


def _clean_subagent_title(conn: sqlite3.Connection, sid: str, raw_title: Optional[str]) -> str:
    """Turn raw `Subagent: CONTEXT: #3` titles into a concise human-readable task label."""
    title = str(raw_title or "").strip()
    stripped = re.sub(r"^Subagent:\s*", "", title, flags=re.IGNORECASE).strip()
    is_generic = not stripped or bool(re.match(r"^(?:CONTEXT|TASK|GOAL|PROMPT)\s*:?(?:\s*#\d+)?$", stripped, re.IGNORECASE))
    if not is_generic:
        return stripped

    try:
        mrow = conn.execute(
            "SELECT content FROM messages WHERE session_id = ? AND role = 'user' ORDER BY id ASC LIMIT 1",
            (sid,),
        ).fetchone()
        raw_msg = str((mrow["content"] if mrow else "") or "")
    except Exception:
        raw_msg = ""

    if raw_msg:
        lines = [ln.strip() for ln in raw_msg.splitlines() if ln.strip()]
        # Prefer explicit TASK: / YOUR TASK: / GOAL: / Scope: sections
        picked = ""
        for i, ln in enumerate(lines):
            m_inline = re.match(r"^(?:YOUR\s+TASK|TASK|GOAL|OBJECTIVE|SCOPE)\s*:\s*(.+)$", ln, re.IGNORECASE)
            if m_inline:
                picked = m_inline.group(1).strip()
                break
            if re.match(r"^(?:YOUR\s+TASK|TASK|GOAL|OBJECTIVE)\s*:$", ln, re.IGNORECASE) and i + 1 < len(lines):
                picked = lines[i + 1].strip()
                break
        if not picked:
            for ln in lines:
                if re.match(r"^(?:CONTEXT|VIDEOS TO DO|HOW TO INSPECT|INSTRUCTIONS)\b.*:$", ln, re.IGNORECASE):
                    continue
                if ln.startswith(("Owner:", "Output dir:")):
                    continue
                picked = ln
                break
        if picked:
            picked = re.sub(r"^[-*•\d.)]+\s+", "", picked).strip()
            picked = re.sub(r"\s+", " ", picked)
            if len(picked) > 64:
                picked = picked[:63].rstrip() + "…"
            return picked

    return stripped or "Subagent task"


@app.get("/api/chats")
async def list_chats(limit: int = Query(60, ge=1, le=200)) -> Dict[str, Any]:
    meta = _load_meta()
    main_sid = _ensure_main_session_id()
    chat_meta_map = meta.get("chatMeta", {})
    bot_sessions = _bot_session_map(meta)
    live_gateway_active = await _gateway_active_sessions("default")

    def _query_chats_sync() -> List[Dict[str, Any]]:
        out: List[Dict[str, Any]] = []
        seen_ids: set[str] = set()
        conn = _open_state_db()
        try:
            rows = list(
                conn.execute(
                    """
                    SELECT id, source, title, model, billing_provider, message_count, input_tokens, output_tokens,
                           cache_read_tokens, COALESCE(length(system_prompt), 0) AS sp_len,
                           started_at, last_activity_at, pinned, archived, model_config, parent_session_id
                    FROM sessions
                    WHERE (archived IS NULL OR archived = 0)
                      AND (hidden IS NULL OR hidden = 0)
                      AND source != 'cron'
                    ORDER BY COALESCE(last_activity_at, started_at) DESC
                    LIMIT ?
                    """,
                    (limit,),
                ).fetchall()
            )
            # Also pull any subagents whose parent thread is in this page so parent drawers are complete
            row_ids = {r["id"] for r in rows}
            if row_ids:
                try:
                    sub_q = (
                        "SELECT id, source, title, model, billing_provider, message_count, input_tokens, output_tokens, "
                        "cache_read_tokens, COALESCE(length(system_prompt), 0) AS sp_len, "
                        "started_at, last_activity_at, pinned, archived, model_config, parent_session_id "
                        "FROM sessions "
                        "WHERE source = 'subagent' AND (archived IS NULL OR archived = 0) AND (hidden IS NULL OR hidden = 0) "
                        "AND parent_session_id IN (%s) "
                        "ORDER BY COALESCE(last_activity_at, started_at) DESC" % ",".join("?" * len(row_ids))
                    )
                    for sr in conn.execute(sub_q, list(row_ids)).fetchall():
                        if sr["id"] not in row_ids:
                            rows.append(sr)
                            row_ids.add(sr["id"])
                except Exception:
                    logger.debug("subagent child fetch failed", exc_info=True)

            sids = [r["id"] for r in rows]
            models_used: Dict[str, List[str]] = {}
            try:
                if sids:
                    q = (
                        "SELECT session_id, model, billing_provider FROM session_model_usage "
                        "WHERE COALESCE(task, '') = '' AND session_id IN (%s) "
                        "ORDER BY first_seen" % ",".join("?" * len(sids))
                    )
                    for u in conn.execute(q, sids).fetchall():
                        if not u["model"]:
                            continue
                        full = f"{u['billing_provider']}:{u['model']}" if u["billing_provider"] else u["model"]
                        lst = models_used.setdefault(u["session_id"], [])
                        if full not in lst:
                            lst.append(full)
            except Exception:
                logger.debug("session_model_usage read failed", exc_info=True)

            # Batch compaction staleness check once instead of 60-120 N+1 queries per sidebar poll
            compaction_map = _batch_compaction_status(conn, sids)

            # Batch-fetch latest user/assistant message snippet for clean sidebar previews
            previews: Dict[str, str] = {}
            try:
                if sids:
                    pq = (
                        "SELECT m.session_id, m.content FROM messages m "
                        "INNER JOIN ("
                        "  SELECT session_id, MAX(id) AS max_id FROM messages "
                        "  WHERE session_id IN (%s) AND role IN ('user', 'assistant') "
                        "    AND COALESCE(TRIM(content), '') != '' "
                        "    AND COALESCE(compacted, 0) = 0 "
                        "  GROUP BY session_id"
                        ") latest ON m.id = latest.max_id" % ",".join("?" * len(sids))
                    )
                    for pr in conn.execute(pq, sids).fetchall():
                        raw_c = str(pr["content"] or "").strip()
                        if not raw_c:
                            continue
                        # Strip leading timestamp header like "[Fri 2026-12-11 03:13:42 EST] "
                        cleaned = re.sub(r"^\[[^\]]{8,48}\]\s*", "", raw_c)
                        cleaned = re.sub(r"```[\s\S]*?```", " [code] ", cleaned)
                        cleaned = re.sub(r"\s+", " ", cleaned).strip()
                        if cleaned:
                            previews[pr["session_id"]] = cleaned[:110]
            except Exception:
                logger.debug("chat preview query failed", exc_info=True)

            for r in rows:
                sid = r["id"]
                cm = chat_meta_map.get(sid, {})
                if cm.get("hidden"):
                    continue
                bot_owner = bot_sessions.get(sid)
                is_bot_chat = bot_owner is not None
                is_main = is_bot_chat or sid == main_sid
                is_subagent = (not is_main) and (
                    (r["source"] == "subagent") or str(r["title"] or "").startswith("Subagent:")
                )
                parent_sid = _extract_subagent_parent(r) if is_subagent else None
                if not is_main and not is_subagent and (r["message_count"] or 0) == 0 and sid not in chat_meta_map:
                    continue
                prof = _profile_for_session(sid)
                live_meta = acp_pool.get(prof).get_session_meta(sid)
                eff_model = live_meta.get("model") or _session_model_with_provider(r)
                ctx_win = _session_context_window(live_meta, eff_model)
                used_tok = _estimate_active_context_tokens(
                    conn,
                    sid,
                    r,
                    ctx_win,
                    profile=prof,
                    live_meta=live_meta,
                    compaction_status=compaction_map.get(sid, (False, 0.0)),
                )
                eff_reasoning, eff_reasoning_opts = _resolve_session_reasoning(sid, eff_model, r)
                resolved_bot_id = bot_owner["id"] if bot_owner else cm.get("botId", "jord")
                if bot_owner:
                    default_title = bot_owner["name"]
                elif is_main:
                    default_title = "Jord"
                elif is_subagent:
                    default_title = _clean_subagent_title(conn, sid, r["title"])
                else:
                    default_title = r["title"] or "New chat"
                seen_ids.add(sid)
                live_status, live_mood = run_manager.get_live_status(sid)
                out.append(
                    {
                        "id": sid,
                        "title": bot_owner["name"] if bot_owner else (cm.get("title") or default_title),
                        "source": r["source"] or "local",
                        "model": eff_model,
                        "reasoningEffort": eff_reasoning,
                        "reasoningOptions": eff_reasoning_opts,
                        "messageCount": r["message_count"] or 0,
                        "modelsUsed": models_used.get(sid)
                        or ([live_meta.get("model") or r["model"]] if (live_meta.get("model") or r["model"]) else []),
                        "usedTokens": used_tok,
                        "contextWindow": ctx_win,
                        "lastActivityAt": r["last_activity_at"] or r["started_at"] or 0,
                        "pinned": bool(cm.get("pinned") or r["pinned"] or is_main),
                        "isMain": is_main,
                        "isBotChat": is_bot_chat,
                        "isSubagent": is_subagent,
                        "parentSessionId": parent_sid,
                        "folderId": cm.get("folderId"),
                        "botId": resolved_bot_id,
                        "botContextMode": bot_owner.get("contextMode") if bot_owner else None,
                        "isRunning": run_manager.is_running(sid) or (sid in live_gateway_active),
                        "runStartedAt": run_manager.run_started_at(sid),
                        "liveStatus": live_status,
                        "liveMood": live_mood,
                        "preview": previews.get(sid) or None,
                    }
                )
            # Ensure every native Hermes profile's canonical 'Bot Chat' appears in the list
            for sid, bot_owner in bot_sessions.items():
                if sid not in seen_ids:
                    out.append(_build_bot_session_summary(bot_owner, sid))
        finally:
            conn.close()
        return out

    chats: List[Dict[str, Any]] = []
    try:
        chats = await asyncio.to_thread(_query_chats_sync)
    except Exception as exc:
        logger.warning("Failed to list sessions from state.db: %s", exc)

    # Attach next armed wakeup + pending count onto every chat for sidebar countdowns
    try:
        all_pending = wakeup_store.list_wakeups(session_id=None, limit=200)
        by_sid: Dict[str, List[Dict[str, Any]]] = {}
        for wk in all_pending:
            by_sid.setdefault(str(wk["sessionId"]), []).append(wk)
        for ch in chats:
            wk_list = by_sid.get(str(ch.get("id") or "")) or []
            ch["wakeupCount"] = len(wk_list)
            ch["nextWakeup"] = wk_list[0] if wk_list else None
    except Exception:
        pass

    return {
        "mainSessionId": main_sid,
        "folders": meta.get("folders", []),
        "chats": chats,
    }


class CreateChatBody(BaseModel):
    title: Optional[str] = None
    folderId: Optional[str] = None
    botId: str = "jord"
    isMain: bool = False
    modelId: Optional[str] = None


@app.post("/api/chats")
async def create_chat(body: CreateChatBody) -> Dict[str, Any]:
    res = await acp.new_session()
    sid = res["sessionId"]
    desired_model = body.modelId or _read_default_model_from_config()["fullId"]
    if desired_model and acp.get_session_meta(sid).get("model") != desired_model:
        try:
            await acp.set_model(sid, desired_model)
        except Exception:
            pass
    meta = _load_meta()
    cm = meta["chatMeta"].setdefault(sid, {})
    if body.title:
        cm["title"] = body.title
    if body.folderId:
        cm["folderId"] = body.folderId
    cm["botId"] = body.botId
    if body.isMain or not meta.get("mainSessionId"):
        meta["mainSessionId"] = sid
        cm.setdefault("title", "Jord")
        cm["pinned"] = True
    _save_meta(meta)

    smeta = acp.get_session_meta(sid)
    created_model = smeta.get("model") or acp.default_model or _read_default_model_from_config()["fullId"]
    created_effort, created_effort_opts = _resolve_session_reasoning(sid, created_model)
    app_events.publish("chats", sid)
    return {
        "id": sid,
        "title": cm.get("title") or "New chat",
        "model": created_model,
        "reasoningEffort": created_effort,
        "reasoningOptions": created_effort_opts,
        "isMain": sid == meta.get("mainSessionId"),
        "folderId": cm.get("folderId"),
        "botId": cm.get("botId", "jord"),
        "usedTokens": 0,
        "contextWindow": _estimate_context_window(smeta.get("model")),
        "messageCount": 0,
        "lastActivityAt": time.time(),
    }


class PatchChatBody(BaseModel):
    title: Optional[str] = None
    folderId: Optional[str] = None
    pinned: Optional[bool] = None
    hidden: Optional[bool] = None
    isMain: Optional[bool] = None


@app.patch("/api/chats/{session_id}")
async def patch_chat(session_id: str, body: PatchChatBody) -> Dict[str, Any]:
    meta = _load_meta()
    cm = meta["chatMeta"].setdefault(session_id, {})
    if body.title is not None:
        cm["title"] = body.title
    if body.folderId is not None:
        cm["folderId"] = body.folderId or None
    if body.pinned is not None:
        cm["pinned"] = body.pinned
    if body.hidden is not None:
        cm["hidden"] = body.hidden
    if body.isMain:
        meta["mainSessionId"] = session_id
        cm["pinned"] = True
    _save_meta(meta)
    app_events.publish("chats", session_id)
    return {"ok": True, "id": session_id, "meta": cm}


@app.delete("/api/chats/{session_id}")
async def delete_chat(session_id: str, request: Request) -> Dict[str, Any]:
    """Permanently delete a chat from Hermes (owner only). The UI holds the request for its Undo window first."""
    if not request.state.paired:
        raise HTTPException(status_code=403, detail="Deleting chats is owner-only")
    if not re.fullmatch(r"[A-Za-z0-9_.:-]{1,200}", session_id):
        raise HTTPException(status_code=400, detail="bad session id")
    meta = _load_meta()
    if session_id == _ensure_main_session_id() or session_id in _bot_session_map(meta):
        raise HTTPException(status_code=400, detail="Bot chats can't be deleted")
    if run_manager.is_running(session_id) or session_id in await _gateway_active_sessions("default"):
        raise HTTPException(status_code=409, detail="That chat is still running; stop it first")

    import shutil as _shutil

    hermes_bin = os.environ.get("JORD_HERMES", "hermes")
    proc = await asyncio.create_subprocess_exec(
        hermes_bin, "sessions", "delete", session_id, "--yes",
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
    )
    try:
        out, _ = await asyncio.wait_for(proc.communicate(), timeout=90)
    except asyncio.TimeoutError:
        proc.kill()
        raise HTTPException(status_code=504, detail="Hermes took too long to delete the chat")
    text = (out or b"").decode("utf-8", "replace").strip()
    if proc.returncode != 0:
        logger.warning("hermes sessions delete %s failed (%s): %s", session_id, proc.returncode, text[-400:])
        raise HTTPException(status_code=500, detail=f"Hermes couldn't delete the chat: {text[-200:] or proc.returncode}")

    meta = _load_meta()
    if meta.get("chatMeta", {}).pop(session_id, None) is not None:
        _save_meta(meta)
    wakeup_store.cancel_all_for_session(session_id, reason="chat_deleted")
    wakeup_scheduler.poke()
    app_events.publish("chats", session_id)
    logger.info("deleted chat %s", session_id)
    return {"ok": True, "id": session_id}


class ForkChatBody(BaseModel):
    title: Optional[str] = None
    modelId: Optional[str] = None


@app.post("/api/chats/{session_id}/fork")
async def fork_chat(session_id: str, body: ForkChatBody = Body(default_factory=ForkChatBody)) -> Dict[str, Any]:
    """Branch an existing chat into a new independent Hermes session via ACP session/fork."""
    if not re.fullmatch(r"[A-Za-z0-9_.:-]{1,200}", session_id):
        raise HTTPException(status_code=400, detail="bad session id")
    target_acp = _acp_for_session(session_id)
    try:
        res = await target_acp.fork_session(session_id)
    except Exception as exc:
        logger.warning("session/fork failed for %s: %s", session_id, exc)
        raise HTTPException(status_code=500, detail=f"Could not fork chat: {exc}")
    child_sid = res["sessionId"]
    if body.modelId and target_acp.get_session_meta(child_sid).get("model") != body.modelId:
        try:
            await target_acp.set_model(child_sid, body.modelId)
        except Exception:
            pass
    meta = _load_meta()
    parent_cm = meta.get("chatMeta", {}).get(session_id, {})
    child_cm = meta["chatMeta"].setdefault(child_sid, {})
    if body.title and body.title.strip():
        child_cm["title"] = body.title.strip()
    else:
        base_title = str(parent_cm.get("title") or "").strip()
        if not base_title:
            try:
                conn = _open_state_db(target_acp.profile)
                try:
                    row = conn.execute("SELECT title FROM sessions WHERE id = ?", (session_id,)).fetchone()
                    if row and row["title"]:
                        base_title = str(row["title"]).strip()
                finally:
                    conn.close()
            except Exception:
                pass
        base_title = base_title or "Chat"
        child_cm["title"] = base_title if base_title.endswith("(branch)") else f"{base_title} (branch)"
    if parent_cm.get("folderId"):
        child_cm["folderId"] = parent_cm["folderId"]
    child_cm["botId"] = parent_cm.get("botId", "jord")
    _save_meta(meta)

    smeta = target_acp.get_session_meta(child_sid)
    created_model = smeta.get("model") or body.modelId or _read_default_model_from_config()["fullId"]
    created_effort, created_effort_opts = _resolve_session_reasoning(child_sid, created_model)
    used_tok, ctx_win = await asyncio.to_thread(_db_session_usage, child_sid, created_model, target_acp.profile)
    app_events.publish("chats", child_sid)
    return {
        "id": child_sid,
        "title": child_cm["title"],
        "model": created_model,
        "reasoningEffort": created_effort,
        "reasoningOptions": created_effort_opts,
        "isMain": False,
        "folderId": child_cm.get("folderId"),
        "botId": child_cm.get("botId", "jord"),
        "usedTokens": used_tok or 0,
        "contextWindow": ctx_win,
        "messageCount": 0,
        "lastActivityAt": time.time(),
    }


class CreateFolderBody(BaseModel):
    name: str
    icon: str = "folder"


@app.post("/api/folders")
async def create_folder(body: CreateFolderBody) -> Dict[str, Any]:
    meta = _load_meta()
    fid = re.sub(r"[^a-z0-9]+", "-", body.name.lower()).strip("-") or str(uuid.uuid4())[:8]
    folder = {"id": fid, "name": body.name.strip(), "icon": body.icon}
    meta["folders"] = [f for f in meta.get("folders", []) if f["id"] != fid] + [folder]
    _save_meta(meta)
    return folder


@app.get("/api/chats/{session_id}/messages")
async def get_chat_messages(
    session_id: str,
    limit: int = Query(150, ge=1, le=500),
    include_routines: bool = Query(True),
) -> Dict[str, Any]:
    meta = _load_meta()
    bot_owner = _find_bot_for_session(meta, session_id)
    profile = str(bot_owner["profile"]) if bot_owner else _profile_for_session(session_id)
    client = acp_pool.get(profile)
    is_bot_chat = bot_owner is not None
    is_main = is_bot_chat or session_id == _ensure_main_session_id()
    cm = meta.get("chatMeta", {}).get(session_id, {})
    resolved_bot_id = bot_owner["id"] if bot_owner else cm.get("botId", _profile_to_bot_id(profile))

    init_meta = client.get_session_meta(session_id)
    init_model = init_meta.get("model") or _read_default_model_from_config()["fullId"]
    init_effort, init_effort_opts = _resolve_session_reasoning(session_id, init_model)
    session_info: Dict[str, Any] = {
        "id": session_id,
        "title": bot_owner["name"] if bot_owner else (cm.get("title") or ("Jord" if is_main else "Chat")),
        "model": init_model,
        "reasoningEffort": init_effort,
        "reasoningOptions": init_effort_opts,
        "usedTokens": init_meta.get("usedTokens", 0),
        "contextWindow": _session_context_window(init_meta, init_meta.get("model")),
        "messageCount": 0,
        "isMain": is_main,
        "isBotChat": is_bot_chat,
        "botId": resolved_bot_id,
        "botContextMode": "rolling" if is_bot_chat else None,
    }
    messages: List[Dict[str, Any]] = []

    conn: Optional[sqlite3.Connection] = None
    try:
        conn = _open_state_db(profile)
        srow = conn.execute(
            "SELECT id, source, title, model, billing_provider, message_count, input_tokens, output_tokens, "
            "cache_read_tokens, COALESCE(length(system_prompt), 0) AS sp_len, "
            "last_activity_at, model_config, parent_session_id "
            "FROM sessions WHERE id = ?",
            (session_id,),
        ).fetchone()
        if srow:
            live_meta = client.get_session_meta(session_id)
            model_name = live_meta.get("model") or _session_model_with_provider(srow, session_info["model"])
            ctx_win = _session_context_window(live_meta, model_name)
            used_tokens = _estimate_active_context_tokens(conn, session_id, srow, ctx_win, profile=profile, live_meta=live_meta)
            eff_reasoning, eff_reasoning_opts = _resolve_session_reasoning(session_id, model_name, srow)
            is_sub = (not is_main) and (
                (srow["source"] == "subagent") or str(srow["title"] or "").startswith("Subagent:")
            )
            parent_sid = _extract_subagent_parent(srow) if is_sub else None
            resolved_title = (
                bot_owner["name"]
                if bot_owner
                else (
                    cm.get("title")
                    or ("Jord" if is_main else (_clean_subagent_title(conn, session_id, srow["title"]) if is_sub else (srow["title"] or "Chat")))
                )
            )
            session_info.update(
                {
                    "title": resolved_title,
                    "source": srow["source"],
                    "model": model_name,
                    "reasoningEffort": eff_reasoning,
                    "reasoningOptions": eff_reasoning_opts,
                    "messageCount": srow["message_count"] or 0,
                    "usedTokens": used_tokens,
                    "contextWindow": ctx_win,
                    "isSubagent": is_sub,
                    "parentSessionId": parent_sid,
                }
            )
        # Phase 1: Lightweight full-session metadata scan on idx_messages_session_id so we
        # deduplicate compaction copies (head/tail re-saves and demoted tool re-saves) BEFORE
        # applying LIMIT. Otherwise a large protected tail (>100 rows) pushes original rows
        # outside LIMIT, leaving orphaned older copies at high IDs AFTER the compaction marker.
        saved_anchors = (meta.get("compactionAnchors") or {}).get(session_id) or {}
        meta_rows = conn.execute(
            """
            SELECT id, role, tool_call_id, _compressed_summary, compacted, active,
                   display_order, message_uid, timestamp
            FROM messages
            WHERE session_id = ?
            ORDER BY id ASC
            """,
            (session_id,),
        ).fetchall()

        live_uids: set = set()
        seen_msg_uids: set = set()
        seen_tool_call_ids: set = set()
        seen_sum_uids: set = set()
        orig_ids: List[int] = []
        # Each unique compaction: (summary_row_id, last_original_id_before_summary, display_timestamp)
        all_compactions: List[tuple[int, Optional[int], float]] = []
        last_orig_id: Optional[int] = None
        last_orig_ts: float = 0.0

        for mr in meta_rows:
            rid_int = int(mr["id"])
            uid = mr["message_uid"]
            is_sum = bool(mr["_compressed_summary"])
            ts = float(mr["timestamp"] or 0)
            if not is_sum and uid and not mr["compacted"] and (mr["active"] is None or int(mr["active"]) != 0):
                live_uids.add(uid)
            if is_sum:
                # Skip re-saved copies of an earlier compaction summary row
                if uid and uid in seen_sum_uids:
                    continue
                if uid:
                    seen_sum_uids.add(uid)
                display_at = ts
                saved = saved_anchors.get(str(rid_int)) if isinstance(saved_anchors, dict) else None
                if isinstance(saved, dict) and isinstance(saved.get("at"), (int, float)) and float(saved["at"]) > display_at:
                    display_at = float(saved["at"])
                if last_orig_ts > display_at:
                    display_at = last_orig_ts
                all_compactions.append((rid_int, last_orig_id, display_at))
                continue

            # Drop compaction-re-saved copies (head/tail duplicates & demoted tool result re-saves)
            disp_ord = mr["display_order"]
            if disp_ord is not None and int(disp_ord) < rid_int:
                continue
            if uid and uid in seen_msg_uids:
                continue
            tcid = mr["tool_call_id"]
            if mr["role"] == "tool" and tcid and tcid in seen_tool_call_ids:
                continue

            if uid:
                seen_msg_uids.add(uid)
            if mr["role"] == "tool" and tcid:
                seen_tool_call_ids.add(tcid)
            orig_ids.append(rid_int)
            last_orig_id = rid_int
            if ts > last_orig_ts:
                last_orig_ts = ts

        window_ids = orig_ids[-limit:] if limit > 0 else []
        oldest_window_id = window_ids[0] if window_ids else None
        pre_window_comp: Optional[tuple[int, Optional[int], float]] = None
        in_window_comps: List[tuple[int, Optional[int], float]] = []
        for comp_entry in all_compactions:
            _, c_after_id, _ = comp_entry
            if oldest_window_id is not None and (c_after_id is None or c_after_id < oldest_window_id):
                pre_window_comp = comp_entry
            else:
                in_window_comps.append(comp_entry)

        compaction_placement: Dict[int, Dict[str, Any]] = {}
        fetch_ids: List[int] = list(window_ids)
        if pre_window_comp is not None:
            sum_id, after_id, disp_at = pre_window_comp
            fetch_ids.append(sum_id)
            compaction_placement[sum_id] = {"afterId": after_id, "at": disp_at, "preWindow": True}
        for sum_id, after_id, disp_at in in_window_comps:
            fetch_ids.append(sum_id)
            compaction_placement[sum_id] = {"afterId": after_id, "at": disp_at, "preWindow": False}

        # Phase 2: Load full row bodies ONLY for the deduplicated window + included compaction rows.
        rows = (
            conn.execute(
                """
                SELECT id, role, content, tool_call_id, tool_calls, tool_name, timestamp,
                       token_count, reasoning, reasoning_content, display_kind, display_metadata,
                       _compressed_summary, compacted, message_uid
                FROM messages
                WHERE session_id = ? AND id IN (SELECT value FROM json_each(?))
                ORDER BY id ASC
                """,
                (session_id, json.dumps(fetch_ids)),
            ).fetchall()
            if fetch_ids
            else []
        )

        model_windows = _session_model_windows(conn, session_id)
        compaction_stats = _compaction_row_stats(
            conn, session_id, [int(r["id"]) for r in rows if r["_compressed_summary"]]
        )
        still_live_ids: set = {
            str(r["id"])
            for r in rows
            if not r["_compressed_summary"] and r["compacted"] and r["message_uid"] and r["message_uid"] in live_uids
        }
        conn.close()
        conn = None

        # Fold tool result rows into the preceding assistant message's toolCalls
        parsed_raw = [m for m in (_parse_message_row(r) for r in rows) if m is not None]
        deferred_compactions: List[tuple[Optional[int], bool, Dict[str, Any]]] = []
        for item in parsed_raw:
            if item["role"] == "tool":
                # Attach result to matching toolCall on last assistant message
                attached = False
                for prev in reversed(messages):
                    if prev["role"] == "assistant" and prev.get("toolCalls"):
                        for tc in prev["toolCalls"]:
                            if "output" in tc and tc["id"] != item.get("toolCallId"):
                                continue
                            if tc["id"] == item.get("toolCallId") or tc["name"] == item.get("toolName"):
                                tc["output"] = item["content"][:4000]
                                tc["status"] = "completed"
                                # Duration: result time minus the later of the call time and
                                # the previous result in this batch (tools run sequentially).
                                anchor = prev.get("_toolAnchor") or prev.get("timestamp") or 0
                                end_ts = item.get("timestamp") or 0
                                if anchor and end_ts and end_ts >= anchor:
                                    tc["durationMs"] = int(round((end_ts - anchor) * 1000))
                                    prev["_toolAnchor"] = end_ts
                                attached = True
                                break
                        if attached:
                            break
                if not attached:
                    messages.append(
                        {
                            "id": item["id"],
                            "role": "assistant",
                            "content": "",
                            "timestamp": item["timestamp"],
                            "toolCalls": [
                                {
                                    "id": item["id"],
                                    "name": item.get("toolName") or "tool",
                                    "output": item["content"][:2000],
                                    "status": "completed",
                                }
                            ],
                            "images": [],
                        }
                    )
            else:
                if "compaction" in item:
                    sum_id = int(item["id"])
                    item["compaction"] = compaction_stats.get(sum_id, {})
                    pl = compaction_placement.get(sum_id) or {}
                    if pl.get("at"):
                        item["timestamp"] = pl["at"]
                    deferred_compactions.append((pl.get("afterId"), bool(pl.get("preWindow")), item))
                    continue
                if item.get("compacted") and item["id"] in still_live_ids:
                    item.pop("compacted", None)
                messages.append(item)

        # Insert each compaction marker right after the last original message that existed when
        # compaction ran. Pre-window compactions stay pinned at index 0 (top of the slice).
        for after_id, is_pre_window, comp_item in deferred_compactions:
            if is_pre_window:
                messages.insert(0, comp_item)
                continue
            if after_id is None:
                messages.insert(0, comp_item)
                continue
            insert_idx: Optional[int] = None
            has_numeric_msg = False
            for idx, m in enumerate(messages):
                if "compaction" in m:
                    continue
                try:
                    mid = int(m["id"])
                except (TypeError, ValueError):
                    continue
                has_numeric_msg = True
                if mid <= after_id:
                    insert_idx = idx + 1
            if insert_idx is not None:
                # Preserve chronological order if multiple compactions happened back-to-back
                while insert_idx < len(messages) and "compaction" in messages[insert_idx]:
                    insert_idx += 1
                messages.insert(insert_idx, comp_item)
            elif not has_numeric_msg:
                messages.append(comp_item)
            else:
                messages.insert(0, comp_item)
        # Attribute each reply to the model that was actually active when it was written.
        if model_windows:
            for m in messages:
                if m.get("role") == "assistant" and not m.get("model"):
                    attributed = _model_at(model_windows, float(m.get("timestamp") or 0))
                    if attributed:
                        m["model"] = attributed
    except Exception as exc:
        logger.warning("Failed reading messages for %s: %s", session_id, exc)
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass

    # Only merge inline routine deliveries into bot chats that opt in (Jord by default, not regular chats)
    should_merge_routines = bool(include_routines and (
        (bot_owner is not None and bot_owner.get("includeRoutines"))
        or (bot_owner is None and is_main)
    ))
    if should_merge_routines:
        cron_msgs = _load_recent_cron_feed(limit=6)
        if cron_msgs:
            # Avoid duplicates if already inside this thread
            existing_snippets = {m["content"][:80] for m in messages if m.get("content")}
            for cm_item in cron_msgs:
                if cm_item["content"][:80] not in existing_snippets:
                    messages.append(cm_item)
            messages.sort(key=lambda x: x.get("timestamp") or 0)

    for m in messages:
        m.pop("_toolAnchor", None)
    _attach_turn_quotas_to_messages(session_id, messages)
    await run_manager.sync_gateway_run(session_id)
    active_run = run_manager.get_active_snapshot(session_id)
    session_info["isRunning"] = bool(active_run)
    return {"session": session_info, "messages": messages, "activeRun": active_run}


# ---------------------------------------------------------------------------
# File / Photo Uploads for Chat Attachments
# ---------------------------------------------------------------------------

@app.post("/api/uploads")
async def upload_attachment(file: UploadFile = File(...)) -> Dict[str, Any]:
    raw_name = Path(file.filename or "attachment").name
    safe_name = re.sub(r"[^A-Za-z0-9._-]+", "_", raw_name)
    uid = uuid.uuid4().hex[:10]
    dest = UPLOADS_DIR / f"{uid}_{safe_name}"
    data = await file.read()
    if len(data) > 25 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Attachment exceeds 25 MB limit")
    dest.write_bytes(data)
    mime = file.content_type or mimetypes.guess_type(safe_name)[0] or "application/octet-stream"
    return {
        "id": uid,
        "name": raw_name,
        "path": str(dest),
        "uri": dest.as_uri(),
        "mimeType": mime,
        "size": len(data),
        "isImage": mime.startswith("image/"),
        "previewUrl": f"/api/uploads/{dest.name}",
    }


@app.get("/api/uploads/{filename}")
async def serve_upload(filename: str):
    target = (UPLOADS_DIR / Path(filename).name).resolve()
    if not target.exists() or target.parent != UPLOADS_DIR.resolve():
        raise HTTPException(status_code=404, detail="Upload not found")
    return FileResponse(target)


@app.api_route("/api/media", methods=["GET", "HEAD"])
async def serve_media(path: str = Query(..., min_length=1)):
    raw = unquote(path).strip()
    if raw.startswith("file://"):
        raw = raw[len("file://"):]
    try:
        target = Path(raw).expanduser().resolve()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid media path")
    if not any(target == root or root in target.parents for root in ALLOWED_MEDIA_ROOTS):
        raise HTTPException(status_code=403, detail="Media path outside allowed directories")
    if not target.is_file():
        raise HTTPException(status_code=404, detail="Media file not found")
    mime = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
    return FileResponse(target, media_type=mime)


# ---------------------------------------------------------------------------
# Real-Time Chat WebSocket + Session-Scoped Run Manager (Survives Disconnects)
# ---------------------------------------------------------------------------


_gateway_active_cache: Dict[str, tuple[float, Dict[str, Dict[str, Any]]]] = {}
_GATEWAY_ACTIVE_STATUSES = {"working", "waiting", "starting"}


def _db_active_subagent_sessions(profile: str = "default") -> Dict[str, Dict[str, Any]]:
    """Detect currently running subagents (`source = 'subagent'` and `ended_at IS NULL`) from SQLite.
    Subagents execute in-process via `delegate_tool` rather than `session.active_list`, so Hermes's
    gateway active list omits them. Ignore stale orphaned rows untouched for >30 min."""
    db_path = _profile_home(profile) / "state.db"
    if not db_path.exists():
        return {}
    now = time.time()
    out: Dict[str, Dict[str, Any]] = {}
    try:
        conn = _open_state_db(profile)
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
        logger.debug("Subagent active DB probe failed for %s", profile, exc_info=True)
    return out


async def _gateway_active_sessions(profile: str = "default", *, force: bool = False) -> Dict[str, Dict[str, Any]]:
    """Return `{session_id: entry}` for all currently active (working/waiting/starting) turns on the
    profile's live Hermes gateway authority plus live in-process subagents. Cached for 1.5s."""
    now = time.time()
    cached = _gateway_active_cache.get(profile)
    if not force and cached and (now - cached[0]) < 1.5:
        return dict(cached[1])
    home = _profile_home(profile).resolve()
    active: Dict[str, Dict[str, Any]] = {}
    try:
        from hermes_cli.gateway_runtime import discover_gateway_endpoint
        from hermes_cli.gateway_client import (
            GATEWAY_WS_PROTOCOL,
            GatewayClient,
            _session_ticket,
            gateway_ws_target,
        )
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
        logger.debug("Gateway active_list probe failed for %s", profile, exc_info=True)
        if cached:
            active.update(cached[1])
    # Merge live subagents from SQLite so delegate children show live "Working for …" + auto-updates
    subagents = await asyncio.to_thread(_db_active_subagent_sessions, profile)
    for sid, entry in subagents.items():
        active.setdefault(sid, entry)
    _gateway_active_cache[profile] = (time.time(), active)
    return dict(active)


async def _gateway_interrupt_session(profile: str, session_id: str) -> bool:
    """Interrupt any live gateway-owned turn on `session_id` (e.g. Telegram, delegation wakeup, or pre-restart)."""
    home = _profile_home(profile).resolve()
    try:
        from hermes_cli.gateway_runtime import discover_gateway_endpoint
        from hermes_cli.gateway_client import (
            GATEWAY_WS_PROTOCOL,
            GatewayClient,
            _session_ticket,
            gateway_ws_target,
        )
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
                    if not resumed.get("running"):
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
        logger.debug("Gateway session.interrupt failed for %s", session_id, exc_info=True)
        return False


async def _gateway_steer_session(profile: str, session_id: str, text: str) -> Dict[str, Any]:
    """Send `session.steer` directly to the profile's live Hermes gateway authority.

    Going straight to the gateway avoids injecting ACP's `⏩ Steer queued...` confirmation
    into the streaming assistant message, works for any active turn (including background
    wakeups), and returns an exact accepted/not-running status so callers never drop input.
    """
    home = _profile_home(profile).resolve()
    try:
        from hermes_cli.gateway_runtime import discover_gateway_endpoint
        from hermes_cli.gateway_client import (
            GATEWAY_WS_PROTOCOL,
            GatewayClient,
            GatewayRPCError,
            _session_ticket,
            gateway_ws_target,
        )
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
        logger.warning("Direct gateway session.steer failed for %s (%s): %s", session_id, profile, exc)
        return {"steered": False, "reason": str(exc)}


_JORD_PROMPT_METHODS = frozenset({
    "secret",
    "sudo",
    "vault.unlock_prompt",
    "vault.save_login",
    "vault.code",
    "clarify",
    "approval",
})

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


_TURN_QUOTA_PATH = HERMES_HOME / "jord_turn_quota.json"
_turn_quota_cache: Optional[Dict[str, List[Dict[str, Any]]]] = None


def _load_turn_quota_ledger() -> Dict[str, List[Dict[str, Any]]]:
    global _turn_quota_cache
    if _turn_quota_cache is not None:
        return _turn_quota_cache
    try:
        if _TURN_QUOTA_PATH.is_file():
            raw = json.loads(_TURN_QUOTA_PATH.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                _turn_quota_cache = {
                    str(k): v for k, v in raw.items() if isinstance(v, list)
                }
                return _turn_quota_cache
    except Exception:
        logger.debug("Failed to load turn quota ledger", exc_info=True)
    _turn_quota_cache = {}
    return _turn_quota_cache


_quota_ledger_lock = threading.Lock()


def _save_turn_quota_ledger(ledger: Dict[str, List[Dict[str, Any]]]) -> None:
    with _quota_ledger_lock:
        tmp = _TURN_QUOTA_PATH.with_name(f"{_TURN_QUOTA_PATH.name}.{os.getpid()}.{threading.get_ident()}.tmp")
        try:
            tmp.write_text(json.dumps(ledger, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, _TURN_QUOTA_PATH)
        except Exception:
            logger.debug("Failed to save turn quota ledger", exc_info=True)
        finally:
            try:
                if tmp.exists():
                    tmp.unlink()
            except OSError:
                pass


def _record_turn_quota(
    session_id: str,
    *,
    start_ts: float,
    end_ts: float,
    model: Optional[str],
    quota_delta: Dict[str, Any],
) -> None:
    ledger = _load_turn_quota_ledger()
    items = ledger.setdefault(session_id, [])
    rec = {
        "startTs": round(start_ts, 3),
        "endTs": round(end_ts, 3),
        "model": model or "",
        "quotaDelta": quota_delta,
    }
    # Replace if an entry for essentially the same turn already exists
    for i, existing in enumerate(items):
        if abs(float(existing.get("startTs") or 0) - start_ts) < 3.0:
            items[i] = rec
            break
    else:
        items.append(rec)
    if len(items) > 200:
        del items[:-200]
    _save_turn_quota_ledger(ledger)


def _attach_turn_quotas_to_messages(session_id: str, messages: List[Dict[str, Any]]) -> None:
    ledger = _load_turn_quota_ledger()
    records = ledger.get(session_id)
    if not records or not messages:
        return
    asst_indices = [i for i, m in enumerate(messages) if m.get("role") == "assistant" and not m.get("compaction")]
    if not asst_indices:
        return
    for rec in records:
        qd = rec.get("quotaDelta")
        if not isinstance(qd, dict):
            continue
        start_ts = float(rec.get("startTs") or 0)
        end_ts = float(rec.get("endTs") or 0)
        if end_ts <= 0:
            continue
        best_idx: Optional[int] = None
        best_dist = 1e9
        for idx in asst_indices:
            mts = float(messages[idx].get("timestamp") or 0)
            if mts <= 0:
                continue
            if start_ts > 0 and (mts < start_ts - 5 or mts > end_ts + 30):
                continue
            dist = abs(mts - end_ts)
            if dist <= 30 and dist < best_dist:
                best_dist = dist
                best_idx = idx
        if best_idx is not None:
            messages[best_idx]["quotaDelta"] = qd


def _resolve_quota_provider_slug(model_id: Optional[str], providers: List[Dict[str, Any]]) -> Tuple[Optional[str], str]:
    raw = str(model_id or "").strip()
    low = raw.lower()
    short = raw.split(":")[-1].lower() if ":" in raw else low
    if ":" in raw:
        parts = raw.split(":")
        cand = f"{parts[0]}:{parts[1]}" if parts[0] == "custom" and len(parts) >= 2 else parts[0]
        for p in providers:
            if p.get("slug") == cand:
                return cand, short
    # Fallback heuristics for unprefixed model IDs
    if "gpt" in short or "codex" in short or "o3" in short or "o4" in short:
        for p in providers:
            if p.get("slug") == "openai-codex":
                return "openai-codex", short
    if "claude" in short:
        for p in providers:
            if p.get("slug") == "anthropic":
                return "anthropic", short
    if "gemini" in short:
        for p in providers:
            if str(p.get("slug") or "").startswith("antigravity"):
                return str(p["slug"]), short
    for p in providers:
        if p.get("isCurrent"):
            return str(p["slug"]), short
    return None, short


def _extract_quota_pair(windows: List[Dict[str, Any]], model_short: str) -> Tuple[Optional[float], Optional[float]]:
    if not windows:
        return None, None
    has_groups = any(w.get("group") for w in windows)
    filtered = windows
    if has_groups:
        want_gemini = "gemini" in model_short
        fam = [
            w for w in windows
            if (want_gemini and "gemini" in str(w.get("group") or "").lower())
            or (not want_gemini and any(k in str(w.get("group") or "").lower() for k in ("claude", "gpt", "openai")))
        ]
        if fam:
            filtered = fam

    def _rem(w: Dict[str, Any]) -> Optional[float]:
        rp = w.get("remainingPercent")
        if isinstance(rp, (int, float)):
            return max(0.0, min(100.0, float(rp)))
        up = w.get("usedPercent")
        if isinstance(up, (int, float)):
            return max(0.0, min(100.0, 100.0 - float(up)))
        return None

    rem5h: Optional[float] = None
    rem7d: Optional[float] = None
    for w in filtered:
        lbl = str(w.get("label") or "").lower()
        val = _rem(w)
        if val is None:
            continue
        if ("week" in lbl or "7d" in lbl or "7-day" in lbl) and rem7d is None:
            rem7d = val
        elif ("5-hour" in lbl or "5h" in lbl or "session" in lbl or "hour" in lbl) and rem5h is None:
            rem5h = val
    if rem5h is None and rem7d is None and filtered:
        rem5h = _rem(filtered[0])
    return rem5h, rem7d


async def _snapshot_model_quota(model_id: Optional[str], *, force_refresh: bool = False) -> Optional[Dict[str, Any]]:
    try:
        rows, _, _, cfg = await _discover_configured_providers_cached()
        slug, short = _resolve_quota_provider_slug(model_id, rows)
        if not slug:
            return None
        row = next((r for r in rows if r.get("slug") == slug), None)
        if not row:
            return None
        prov = await _get_single_provider_quota(row, cfg, force_refresh=force_refresh)
        if not prov or prov.get("quotaSource") != "live":
            return None
        rem5h, rem7d = _extract_quota_pair(prov.get("windows") or [], short)
        if rem5h is None and rem7d is None:
            return None
        return {"provider": slug, "rem5h": rem5h, "rem7d": rem7d}
    except Exception:
        logger.debug("Quota snapshot failed for %s", model_id, exc_info=True)
        return None


def _compute_quota_delta(
    start_snap: Optional[Dict[str, Any]],
    end_snap: Optional[Dict[str, Any]],
) -> Optional[Dict[str, Any]]:
    if not start_snap or not end_snap:
        return None
    if start_snap.get("provider") != end_snap.get("provider"):
        return None
    s5, e5 = start_snap.get("rem5h"), end_snap.get("rem5h")
    s7, e7 = start_snap.get("rem7d"), end_snap.get("rem7d")
    d5 = round(max(0.0, float(s5) - float(e5)), 1) if (s5 is not None and e5 is not None) else 0.0
    d7 = round(max(0.0, float(s7) - float(e7)), 1) if (s7 is not None and e7 is not None) else 0.0
    if d5 < 0.1 and d7 < 0.1:
        return None
    return {
        "provider": start_snap["provider"],
        "delta5h": d5 if d5 >= 0.1 else 0.0,
        "delta7d": d7 if d7 >= 0.1 else 0.0,
        "before5h": round(float(s5), 1) if s5 is not None else None,
        "after5h": round(float(e5), 1) if e5 is not None else None,
        "before7d": round(float(s7), 1) if s7 is not None else None,
        "after7d": round(float(e7), 1) if e7 is not None else None,
    }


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


class SessionRunManager:
    """Keeps Hermes ACP prompt runs alive independent of individual WebSockets
    so phone sleep, app reload, or Tailscale drops never kill or lose live turns."""

    def __init__(self) -> None:
        self._runs: Dict[str, SessionRun] = {}
        self._subscribers: Dict[str, set[WebSocket]] = {}
        self._passive_timers: Dict[str, asyncio.Task[None]] = {}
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
        _session_profiles[session_id] = profile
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
                size = update.get("size") or _estimate_context_window(
                    acp_pool.get(profile).get_session_meta(session_id).get("model")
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
                model=acp_pool.get(profile).get_session_meta(session_id).get("model"),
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
            await self._narrate_event(session_id, run, event="turn_start")
            self._start_quota_tracker(session_id, run)
        await self._apply_stream_update(session_id, run, update)
        self._ensure_external_watcher(session_id, run.run_id)

    def _ensure_external_watcher(self, session_id: str, run_id: str) -> None:
        """Monitor a gateway-owned turn via `session.active_list` until it genuinely finishes
        (never prematurely marking it idle during long silent tool calls like browser_exec)."""
        existing = self._passive_timers.get(session_id)
        if existing and not existing.done():
            return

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
                    profile = _profile_for_session(session_id)
                    active = await _gateway_active_sessions(profile, force=True)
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
                    self._finalize_quota_tracker(session_id, cur)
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
                if self._passive_timers.get(session_id) is asyncio.current_task():
                    self._passive_timers.pop(session_id, None)

        self._passive_timers[session_id] = asyncio.create_task(_watch(run_id))

    async def sync_gateway_run(self, session_id: str) -> Optional[SessionRun]:
        """Reconcile in-memory run tracking with the live Hermes gateway authority so turns
        started externally (Telegram, delegation wakeups, subagents, Bot Mode, or pre-restart)
        show as actively working in Jord and stream live updates."""
        cur = self._runs.get(session_id)
        if cur and cur.status == "running" and cur.task and not cur.task.done():
            return cur
        profile = _profile_for_session(session_id)
        active_map = await _gateway_active_sessions(profile, force=True)
        entry = active_map.get(session_id)
        if entry:
            is_sub = bool(entry.get("is_subagent") or entry.get("source") == "subagent")
            if not is_sub:
                # Ensure the ACP viewer is attached to this session so live updates stream in
                async def _attach() -> None:
                    try:
                        await acp_pool.get(profile).ensure_session_loaded(session_id)
                    except Exception:
                        logger.debug("Background ACP attach failed for %s", session_id, exc_info=True)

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
                        conn = _open_state_db(profile)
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
            model = entry.get("model") or acp_pool.get(profile).get_session_meta(session_id).get("model")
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
            self._start_quota_tracker(session_id, run)
            return run

        # Gateway reports idle: settle any stale external run
        if cur and cur.status == "running" and cur.task is None:
            cur.status = "done"
            cur.activity = "idle"
            cur.finished_at = time.time()
            self._finalize_quota_tracker(session_id, cur)
        return None

    def _stop_narrator(self, run: Optional[SessionRun]) -> None:
        if not run or not run.narrator:
            return
        t = run.narrator.classify_task
        if t and not t.done():
            t.cancel()
        run.narrator.classify_task = None

    def _start_quota_tracker(self, session_id: str, run: SessionRun) -> None:
        """Capture baseline provider quota and periodically broadcast live burn during long runs."""
        if run.quota_task and not run.quota_task.done():
            return

        # Grab warm cached baseline synchronously when available so short turns never lose quota_start
        cached_start = _snapshot_model_quota_cached(run.model)
        if cached_start is not None:
            run.quota_start = cached_start

        async def _track() -> None:
            try:
                if run.quota_start is None:
                    run.quota_start = await _snapshot_model_quota(run.model, force_refresh=False)
                if not run.quota_start:
                    return
                while run.status == "running":
                    await asyncio.sleep(60.0)
                    if run.status != "running":
                        return
                    cur_snap = await _snapshot_model_quota(run.model, force_refresh=True)
                    delta = _compute_quota_delta(run.quota_start, cur_snap)
                    if delta and delta != run.quota_delta:
                        run.quota_delta = delta
                        await self.broadcast(
                            session_id,
                            {
                                "type": "quota_delta",
                                "runId": run.run_id,
                                "quotaDelta": delta,
                            },
                        )
            except asyncio.CancelledError:
                pass
            except Exception:
                logger.debug("Live quota tracker error for %s", session_id, exc_info=True)

        run.quota_task = asyncio.create_task(_track())

    def _finalize_quota_tracker(self, session_id: str, run: SessionRun) -> None:
        """Compute, persist, and broadcast the exact pool burn after a turn finishes."""
        t = run.quota_task
        if t and not t.done():
            t.cancel()
        run.quota_task = None

        async def _finish() -> None:
            try:
                if not run.quota_start:
                    return
                await asyncio.sleep(0.6)
                end_snap = await _snapshot_model_quota(run.model, force_refresh=True)
                delta = _compute_quota_delta(run.quota_start, end_snap)
                if not delta:
                    return
                run.quota_delta = delta
                end_ts = float(run.finished_at or time.time())
                _record_turn_quota(
                    session_id,
                    start_ts=float(run.started_at),
                    end_ts=end_ts,
                    model=run.model,
                    quota_delta=delta,
                )
                await self.broadcast(
                    session_id,
                    {
                        "type": "quota_delta",
                        "runId": run.run_id,
                        "timestamp": end_ts,
                        "quotaDelta": delta,
                    },
                )
            except Exception:
                logger.debug("Finalize quota tracker error for %s", session_id, exc_info=True)

        asyncio.create_task(_finish())

    def _hydrate_narrator_context(self, session_id: str, state: RunNarratorState, *, refresh_subagents: bool = False) -> None:
        """Populate macro chat context (title, recent assistant progress, child subagent counts) from state.db."""
        if state.context_loaded and not refresh_subagents:
            return
        state.subagents_done = state.subagents_total = 0
        try:
            profile = _profile_for_session(session_id)
            conn = _open_state_db(profile)
            if conn is None:
                state.context_loaded = True
                return
            try:
                if not state.context_loaded:
                    meta = _load_meta()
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
                        if str(r["content"]).strip() and str(r["content"]).strip() not in ("[SILENT]", "NO_REPLY", "[NO_REPLY]")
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

    async def _narrate_event(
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
        self._hydrate_narrator_context(
            session_id,
            state,
            refresh_subagents=event in ("turn_start", "tool_start", "tool_update"),
        )
        t1 = status_narrator.apply_tier1(
            state,
            event=event,
            activity=run.activity,
            reasoning=run.reasoning,
            content=run.content,
            tool=tool,
        )
        if t1 is not None:
            new_status, new_mood, new_source = t1
            run.live_status = new_status
            run.live_mood = new_mood
            run.live_status_source = new_source
            await self.broadcast(
                session_id,
                {
                    "type": "status_update",
                    "runId": run.run_id,
                    "status": new_status,
                    "mood": new_mood,
                    "source": new_source,
                },
            )

        if status_narrator.should_classify_async(
            state,
            event=event,
            activity=run.activity,
            tool_calls=run.tool_calls,
            reasoning=run.reasoning,
            content=run.content,
        ):
            tools_copy = list(run.tool_calls)
            reasoning_copy = run.reasoning

            async def _run_classify() -> None:
                try:
                    async def _on_semantic(lbl: str, mood: str, src: str) -> None:
                        if run.status != "running":
                            return
                        run.live_status = lbl
                        run.live_mood = mood
                        run.live_status_source = src
                        await self.broadcast(
                            session_id,
                            {
                                "type": "status_update",
                                "runId": run.run_id,
                                "status": lbl,
                                "mood": mood,
                                "source": src,
                            },
                        )

                    await status_narrator.classify_and_apply(
                        state,
                        tool_calls=tools_copy,
                        reasoning=reasoning_copy,
                        is_still_running=lambda: run.status == "running",
                        on_update=_on_semantic,
                    )
                except asyncio.CancelledError:
                    pass
                except Exception:
                    logger.debug("Async status narration failed for %s", session_id, exc_info=True)

            state.classify_task = asyncio.create_task(_run_classify())

    async def _apply_stream_update(self, session_id: str, run: SessionRun, update: dict[str, Any]) -> None:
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
                    await self._narrate_event(session_id, run, event="thought")
                if vis_text:
                    if run.tool_stream is not None:
                        run.tool_stream = None
                        await self.broadcast(session_id, {"type": "tool_stream", "runId": run.run_id, "clear": True})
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
                    await self._narrate_event(session_id, run, event="delta")
        elif kind == "agent_thought_chunk":
            content = update.get("content") or {}
            chunk_text = content.get("text") if isinstance(content, dict) else str(content)
            if chunk_text:
                if run.tool_stream is not None:
                    run.tool_stream = None
                    await self.broadcast(session_id, {"type": "tool_stream", "runId": run.run_id, "clear": True})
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
                await self._narrate_event(session_id, run, event="thought")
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
                self._hydrate_narrator_context(session_id, run.narrator)
                res = status_narrator.apply_plan_update(run.narrator, entries)
                if res is not None:
                    new_status, new_mood, new_source = res
                    run.live_status = new_status
                    run.live_mood = new_mood
                    run.live_status_source = new_source
                    await self.broadcast(
                        session_id,
                        {
                            "type": "status_update",
                            "runId": run.run_id,
                            "status": new_status,
                            "mood": new_mood,
                            "source": new_source,
                        },
                    )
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
            await self._narrate_event(session_id, run, event="tool_start", tool=tc_entry)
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
                await self._narrate_event(session_id, run, event="tool_update", tool=matched_tc)
        elif kind == "usage_update":
            run.used_tokens = update.get("used", 0)
            run.context_window = update.get("size") or _estimate_context_window(run.model)
            await self.broadcast(
                session_id,
                {
                    "type": "usage",
                    "runId": run.run_id,
                    "usedTokens": run.used_tokens,
                    "contextWindow": run.context_window,
                },
            )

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
        # Also include any open Grok Bot ask_hash prompts targeting this session (or broadcast)
        try:
            core = _load_grok_core()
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
        before_sum_id = await asyncio.to_thread(_latest_compaction_summary_id, session_id)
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
            _compression_stats,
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
                meta = _load_meta()
                anchors = meta.setdefault("compactionAnchors", {})
                sess_anchors = anchors.setdefault(session_id, {})
                sess_anchors[str(stats["summaryId"])] = {
                    "at": done_at,
                    "afterId": stats.get("afterId"),
                }
                _save_meta(meta)
            except Exception:
                logger.debug("Could not persist compaction anchor for %s", session_id, exc_info=True)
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
        or settle a Grok Bot `ask_hash` interactive prompt (`gbp-*`).
        SECURITY: Never log or persist `result` (it may carry secrets, sudo passwords, or vault credentials)."""
        if not isinstance(request_id, str):
            return False
        if request_id.startswith("gbp-"):
            try:
                core = _load_grok_core()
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
                logger.debug("Failed resolving grok prompt %s", request_id, exc_info=True)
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
                logger.info("approval.respond failed for %s", session_id, exc_info=True)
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
            logger.debug("Settled gateway server request %s for session %s", request_id, session_id)
            return True
        except Exception:
            logger.debug("Failed sending server request response %s for %s", request_id, session_id, exc_info=True)
            return False

    async def _prompt_watcher_loop(self, session_id: str) -> None:
        backoff = 1.5
        try:
            from hermes_cli.gateway_runtime import discover_gateway_endpoint
            from hermes_cli.gateway_client import (
                GATEWAY_WS_PROTOCOL,
                GatewayClient,
                GatewayRPCError,
                _session_ticket,
                gateway_ws_target,
            )
            from websockets.asyncio.client import connect
        except Exception:
            return

        try:
            while self._watch_wanted(session_id):
                profile = _profile_for_session(session_id)
                home = _profile_home(profile).resolve()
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
                    logger.debug("Prompt watcher resume for %s returned %s", session_id, exc)
                    await asyncio.sleep(min(backoff, 5.0))
                    backoff = min(backoff * 1.5, 5.0)
                except Exception:
                    logger.debug("Prompt watcher loop error for %s", session_id, exc_info=True)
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
            app_events.publish("chats", session_id, {"event": ptype})
            if ptype == "done":
                app_events.publish("quota", session_id)
        elif ptype == "status":
            app_events.publish("status", session_id, {"text": payload.get("text")})
        elif ptype in ("server_request", "server_request_cancel"):
            app_events.publish("inbox", session_id)
        elif ptype == "wakeups_updated":
            app_events.publish("chats", session_id, {"event": "wakeups"})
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

    async def cancel_run(self, session_id: str) -> None:
        await _acp_for_session(session_id).cancel(session_id)
        run = self._runs.get(session_id)
        if run and run.task and not run.task.done():
            run.task.cancel()
        else:
            # Also interrupt gateway-owned / external turns directly
            profile = _profile_for_session(session_id)
            interrupted = await _gateway_interrupt_session(profile, session_id)
            if run and run.status == "running":
                run.status = "cancelled"
                run.activity = "idle"
                run.finished_at = time.time()
                self._stop_narrator(run)
                await self.broadcast(
                    session_id,
                    {"type": "cancelled", "runId": run.run_id, "timestamp": run.finished_at},
                )
            elif interrupted:
                await self.broadcast(
                    session_id,
                    {"type": "cancelled", "runId": None, "timestamp": time.time()},
                )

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
    ) -> Dict[str, Any]:
        """Inject steering guidance into a live turn via Hermes gateway `session.steer`.

        If no turn is currently running (or it finished in the meantime), seamlessly
        runs the guidance as a normal prompt instead of dropping it.
        """
        text = (raw_text or "").strip()
        if text.lower().startswith("/steer"):
            parts = text.split(None, 1)
            text = parts[1].strip() if len(parts) > 1 else ""
        if not text:
            await self.broadcast(session_id, {"type": "notice", "text": "Usage: /steer <guidance>"})
            return {"steered": False, "empty": True}

        profile = _profile_for_session(session_id)
        res = await _gateway_steer_session(profile, session_id, text)
        if res.get("steered"):
            now = time.time()
            run = self._runs.get(session_id)
            steer_entry = {
                "id": f"steer-{uuid.uuid4().hex[:10]}",
                "text": text,
                "timestamp": now,
            }
            if run and run.status == "running":
                run.steers.append(steer_entry)
            await self.broadcast(
                session_id,
                {
                    "type": "steer_ack",
                    "runId": run.run_id if run else None,
                    "steer": steer_entry,
                    "text": text,
                    "timestamp": now,
                },
            )
            logger.info("Steered active turn in %s (%s): %s", session_id, profile, text[:80])
            return {"steered": True, "steer": steer_entry}

        # Fallback if a local ACP run is active without gateway authority (standalone mode)
        if self._has_active_run(session_id) and res.get("reason") in ("authority_not_ready", "protocol_mismatch"):
            async def _side_steer() -> None:
                try:
                    await _acp_for_session(session_id).prompt(
                        session_id, [{"type": "text", "text": f"/steer {text}"}]
                    )
                except Exception as exc:
                    logger.info("fallback ACP /steer failed: %s", exc)

            asyncio.create_task(_side_steer())
            now = time.time()
            run = self._runs.get(session_id)
            steer_entry = {"id": f"steer-{uuid.uuid4().hex[:10]}", "text": text, "timestamp": now}
            if run and run.status == "running":
                run.steers.append(steer_entry)
            await self.broadcast(
                session_id,
                {"type": "steer_ack", "runId": run.run_id if run else None, "steer": steer_entry, "text": text, "timestamp": now},
            )
            return {"steered": True, "steer": steer_entry}

        # Turn was not running (or just settled): run as a normal prompt instead of losing it!
        logger.info("No active turn to steer in %s (%s); starting normal prompt", session_id, res.get("reason"))
        await self.start_prompt(session_id, text, attachments or [], model_id, allow_steer=False)
        return {"steered": False, "fallback": "prompt"}

    async def send_midrun_command(self, session_id: str, text: str) -> None:
        """/steer, /queue, /btw while a reply streams: hand them to Hermes WITHOUT cancelling the
        running turn (start_prompt would). With no turn running they're just a normal prompt."""
        text = text.strip()
        cmd = text.split(maxsplit=1)[0].lstrip("/").lower() if text.startswith("/") else ""
        if cmd == "steer":
            await self.steer_run(session_id, text)
            return
        if cmd not in MIDRUN_COMMANDS or not self._has_active_run(session_id):
            await self.start_prompt(session_id, text, [], None)
            return

        async def _side() -> None:
            try:
                await _acp_for_session(session_id).prompt(session_id, [{"type": "text", "text": text}])
            except Exception as exc:
                logger.info("mid-run /%s failed: %s", cmd, exc)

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

        client = _acp_for_session(session_id)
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
            or _read_default_model_from_config()["fullId"]
        )
        user_msg: Dict[str, Any] = {
            "id": f"user-{run_id}",
            "role": "user",
            "content": text,
            "attachments": attachments,
            "timestamp": now,
        }
        note = _classify_internal_user_message(text, None)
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
        self._start_quota_tracker(session_id, run)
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
            _commands_cache["data"] = None
            _commands_cache["at"] = 0.0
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
        profile = _profile_for_session(session_id)
        client = acp_pool.get(profile)
        try:
            if model_id:
                await client.set_model(session_id, model_id)
                run.model = model_id

            async def on_update(update: dict[str, Any]) -> None:
                await self._apply_stream_update(session_id, run, update)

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
            await self._narrate_event(session_id, run, event="turn_start")
            result = await client.prompt(session_id, blocks, on_update=on_update)
            rem_vis, rem_hid = run.think_splitter.flush()
            if rem_hid:
                run.reasoning += rem_hid
                await self.broadcast(session_id, {"type": "thought", "runId": run.run_id, "text": rem_hid})
            if rem_vis:
                run.content += rem_vis
                await self.broadcast(session_id, {"type": "delta", "runId": run.run_id, "text": rem_vis})
            meta = client.get_session_meta(session_id)
            run.status = "done"
            run.activity = "idle"
            run.finished_at = time.time()
            self._stop_narrator(run)
            self._finalize_quota_tracker(session_id, run)
            run.model = meta.get("model", run.model)
            meta_updated_at = float(meta.get("updatedAt") or 0)
            if meta.get("usageSource") == "usage_update" and meta_updated_at >= float(run.started_at or 0):
                run.used_tokens = meta.get("usedTokens", run.used_tokens)
                run.context_window = meta.get("contextWindow") or _estimate_context_window(run.model)
            else:
                db_used, db_ctx = await asyncio.to_thread(_db_session_usage, session_id, run.model, profile)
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
            _maybe_notify_run_finished(session_id, run, failed=False)
        except asyncio.CancelledError:
            run.status = "cancelled"
            run.activity = "idle"
            run.finished_at = time.time()
            self._stop_narrator(run)
            self._finalize_quota_tracker(session_id, run)
            _active_wakeup_meta.pop(session_id, None)
            await self.broadcast(
                session_id,
                {"type": "cancelled", "runId": run.run_id, "timestamp": run.finished_at},
            )
        except Exception as exc:
            logger.exception("Prompt failed for session %s", session_id)
            run.status = "error"
            run.activity = "idle"
            run.error = str(exc)
            run.finished_at = time.time()
            self._stop_narrator(run)
            if run.quota_task and not run.quota_task.done():
                run.quota_task.cancel()
            run.quota_task = None
            _active_wakeup_meta.pop(session_id, None)
            await self.broadcast(
                session_id,
                {
                    "type": "error",
                    "runId": run.run_id,
                    "message": str(exc),
                    "timestamp": run.finished_at,
                },
            )
            _maybe_notify_run_finished(session_id, run, failed=True)

    def enqueue_wake(self, session_id: str, text: str, profile: Optional[str] = None, *, attention_id: Optional[int] = None) -> int:
        """Queue an internal wake turn for `session_id` without interrupting any running turn."""
        if profile:
            _session_profiles[session_id] = profile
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
                profile = str(item.get("profile") or _profile_for_session(session_id))
                if not text:
                    q.task_done()
                    continue
                try:
                    await self._wait_session_idle(session_id, profile)
                    if item.get("attention_id") is not None:
                        if (profile != "default"
                                or session_id != await asyncio.to_thread(_native_bot_chat_tip, "default")
                                or not await asyncio.to_thread(attention_api.valid_wake, item["attention_id"])):
                            continue
                    run = await self.start_prompt(session_id, text, [], None, allow_steer=False)
                    if run and run.task is not None:
                        await run.task
                except asyncio.CancelledError:
                    raise
                except Exception:
                    logger.exception("Wake worker failed for session %s (%s)", session_id, profile)
                finally:
                    q.task_done()
        finally:
            if self._wake_workers.get(session_id) is asyncio.current_task():
                self._wake_workers.pop(session_id, None)
            if q.empty() and self._wake_queues.get(session_id) is q:
                self._wake_queues.pop(session_id, None)


run_manager = SessionRunManager()


def _resolve_session_profile_for_wake(session_id: str, preferred: Optional[str] = None) -> Optional[str]:
    candidates: List[str] = []
    if preferred and preferred.strip():
        candidates.append(preferred.strip())
    for p in _list_live_profile_names():
        if p not in candidates:
            candidates.append(p)
    for p in candidates:
        if _session_exists_in_profile(session_id, p):
            return p
    return None


push_manager = WebPushManager(
    vapid_path=HERMES_HOME / "jord_push_vapid.json",
    subs_path=HERMES_HOME / "jord_push_subs.json",
)
_active_wakeup_meta: Dict[str, Dict[str, Any]] = {}


def _chat_display_title(session_id: str) -> str:
    try:
        meta = _load_meta()
        cm = (meta.get("chatMeta") or {}).get(session_id) or {}
        if isinstance(cm, dict) and cm.get("title"):
            return str(cm["title"])
        bot_owner = _find_bot_for_session(meta, session_id)
        if bot_owner and bot_owner.get("name"):
            return str(bot_owner["name"])
    except Exception:
        pass
    try:
        prof = _profile_for_session(session_id)
        db_path = _profile_home(prof) / "state.db"
        if db_path.exists():
            conn = sqlite3.connect(str(db_path), timeout=2.0)
            try:
                row = conn.execute("SELECT title FROM sessions WHERE id = ?", (session_id,)).fetchone()
                if row and row[0]:
                    return str(row[0])
            finally:
                conn.close()
    except Exception:
        pass
    return "Jord"


def _strip_md_preview(text: str, limit: int = 160) -> str:
    cleaned = re.sub(r"```[\s\S]*?```", " ", text or "")
    cleaned = re.sub(r"[`*_#>]+", "", cleaned)
    cleaned = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", cleaned)
    cleaned = " ".join(cleaned.split()).strip()
    if len(cleaned) > limit:
        return cleaned[: limit - 1].rstrip() + "…"
    return cleaned


def _maybe_notify_run_finished(session_id: str, run: Any, *, failed: bool = False) -> None:
    wake_info = _active_wakeup_meta.pop(session_id, None)
    duration = max(0.0, float(run.finished_at or time.time()) - float(run.started_at or time.time()))
    has_live_viewer = bool(run_manager._subscribers.get(session_id))
    # Push when: (a) a scheduled wakeup finished or errored, OR (b) a long background run (>45s) finished with no live viewer
    if not wake_info and not (duration >= 45.0 and not has_live_viewer):
        return
    chat_title = _chat_display_title(session_id)
    if failed:
        title = f"{chat_title} · Wakeup error" if wake_info else f"{chat_title} · Error"
        body = _strip_md_preview(str(run.error or "Run failed"), 160)
    elif wake_info:
        title = f"{chat_title} · Woke up"
        preview = _strip_md_preview(str(run.content or ""), 160)
        body = preview or str(wake_info.get("reason") or "Scheduled wakeup completed.")
    else:
        title = f"{chat_title} · Done"
        body = _strip_md_preview(str(run.content or "Finished."), 160) or "Finished."
    try:
        asyncio.create_task(
            push_manager.send_notification(
                title=title,
                body=body,
                session_id=session_id,
                tag=f"jord-run-{session_id}",
            )
        )
    except Exception:
        pass


async def _fire_scheduled_wakeup(item: Dict[str, Any]) -> None:
    sid = str(item["sessionId"])
    resolved_profile = _resolve_session_profile_for_wake(sid, item.get("profile"))
    if resolved_profile is None:
        raise RuntimeError(f"Session not found: {sid}")
    prompt = build_wakeup_prompt(item)
    _active_wakeup_meta[sid] = {
        "id": item["id"],
        "reason": item.get("reason") or "",
        "firedAt": time.time(),
    }
    depth = run_manager.enqueue_wake(sid, prompt, profile=resolved_profile)
    logger.info(
        "Enqueued scheduled wakeup %s for session %s (profile=%s, depth=%d)",
        item["id"],
        sid,
        resolved_profile,
        depth,
    )


async def _on_wakeup_missed(item: Dict[str, Any], reason_code: str) -> None:
    sid = str(item["sessionId"])
    chat_title = _chat_display_title(sid)
    note = "server was offline past grace window" if reason_code == "missed_downtime" else reason_code
    await run_manager.broadcast(
        sid,
        {
            "type": "wakeup_missed",
            "sessionId": sid,
            "wakeup": item,
            "reason": note,
        },
    )
    await push_manager.send_notification(
        title=f"{chat_title} · Missed wakeup",
        body=f"{item.get('reason') or 'Scheduled wakeup'} ({note})",
        session_id=sid,
        tag=f"jord-missed-{item['id']}",
    )


async def _broadcast_session_wakeups(session_id: str, pending: List[Dict[str, Any]]) -> None:
    await run_manager.broadcast(
        session_id,
        {
            "type": "wakeups_updated",
            "sessionId": session_id,
            "wakeups": pending,
        },
    )


wakeup_store = WakeupStore(HERMES_HOME / "jord_wakeups.db")
wakeup_scheduler = WakeupScheduler(
    wakeup_store,
    on_fire=_fire_scheduled_wakeup,
    on_change=_broadcast_session_wakeups,
    on_missed=_on_wakeup_missed,
)


class WakeupCreateBody(BaseModel):
    session_id: str
    reason: str
    at: Optional[str] = None
    fire_at: Optional[float] = None
    delay_seconds: Optional[float] = None
    in_minutes: Optional[float] = None
    in_hours: Optional[float] = None
    cancel_on_user_reply: bool = False
    cancel_on_reply_after: Optional[str] = None
    cancel_on_reply_within_minutes: Optional[float] = None
    every_minutes: Optional[float] = None
    until: Optional[str] = None
    max_hops: int = 15
    profile: Optional[str] = None


class WakeupUpdateBody(BaseModel):
    session_id: Optional[str] = None
    reason: Optional[str] = None
    at: Optional[str] = None
    fire_at: Optional[float] = None
    delay_seconds: Optional[float] = None
    in_minutes: Optional[float] = None
    in_hours: Optional[float] = None
    cancel_on_user_reply: Optional[bool] = None
    cancel_on_reply_after: Optional[str] = None
    cancel_on_reply_within_minutes: Optional[float] = None
    every_minutes: Optional[float] = None
    until: Optional[str] = None
    max_hops: Optional[int] = None


class PushSubscribeBody(BaseModel):
    endpoint: str
    keys: Dict[str, str]
    label: Optional[str] = None


class PushUnsubscribeBody(BaseModel):
    endpoint: str


@app.get("/api/push/config")
async def get_push_config_api() -> Dict[str, Any]:
    subs = push_manager.list_subscriptions()
    return {
        "publicKey": push_manager.public_key,
        "subscriptionCount": len(subs),
        "enabled": len(subs) > 0,
    }


@app.post("/api/push/status")
async def push_status_api(body: PushUnsubscribeBody) -> Dict[str, Any]:
    subs = push_manager.list_subscriptions()
    return {
        "registered": any(s.get("endpoint") == body.endpoint for s in subs),
        "subscriptionCount": len(subs),
    }


@app.post("/api/push/subscribe")
async def subscribe_push_api(body: PushSubscribeBody) -> Dict[str, Any]:
    try:
        rec = push_manager.subscribe(
            {"endpoint": body.endpoint, "keys": body.keys},
            label=body.label or "",
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {
        "ok": True,
        "subscriptionCount": len(push_manager.list_subscriptions()),
        "endpoint": rec["endpoint"],
    }


@app.post("/api/push/unsubscribe")
async def unsubscribe_push_api(body: PushUnsubscribeBody) -> Dict[str, Any]:
    removed = push_manager.unsubscribe(body.endpoint)
    return {
        "ok": True,
        "removed": removed,
        "subscriptionCount": len(push_manager.list_subscriptions()),
    }


@app.post("/api/push/test")
async def test_push_api() -> Dict[str, Any]:
    res = await push_manager.send_notification(
        title="Jord",
        body="Lock-screen push notifications are active.",
        tag="jord-push-test",
    )
    return {"ok": res["sent"] > 0, **res}


@app.get("/api/wakeups")
async def list_wakeups_api(
    session_id: Optional[str] = Query(None),
    include_history: bool = Query(False),
) -> Dict[str, Any]:
    items = wakeup_store.list_wakeups(session_id=session_id, include_history=include_history)
    return {"wakeups": items}


@app.post("/api/wakeups")
async def create_wakeup_api(body: WakeupCreateBody) -> Dict[str, Any]:
    sid = (body.session_id or "").strip()
    if not sid:
        raise HTTPException(status_code=400, detail="session_id is required")
    resolved_profile = _resolve_session_profile_for_wake(sid, body.profile)
    if resolved_profile is None:
        raise HTTPException(status_code=404, detail=f"Session not found: {sid}")
    try:
        has_explicit_time = any(
            v is not None and (not isinstance(v, str) or bool(v.strip()))
            for v in (body.fire_at, body.at, body.delay_seconds, body.in_minutes, body.in_hours)
        )
        eff_in_minutes = body.in_minutes
        if not has_explicit_time and body.every_minutes is not None:
            eff_in_minutes = float(body.every_minutes)
        fire_ts = parse_wakeup_time(
            fire_at=body.fire_at,
            at=body.at,
            delay_seconds=body.delay_seconds,
            in_minutes=eff_in_minutes,
            in_hours=body.in_hours,
        )
        cancel_after_ts: Optional[float] = None
        if body.cancel_on_reply_within_minutes is not None:
            mins = float(body.cancel_on_reply_within_minutes)
            if mins <= 0:
                raise ValueError("cancel_on_reply_within_minutes must be positive.")
            cancel_after_ts = fire_ts - mins * 60.0
        elif body.cancel_on_reply_after is not None and body.cancel_on_reply_after.strip():
            cancel_after_ts = parse_wakeup_time(at=body.cancel_on_reply_after)
            # If user passed a clock time like "6:00 AM" for a tomorrow 8:00 AM wakeup, align to fire_ts day
            while cancel_after_ts > fire_ts and (cancel_after_ts - fire_ts) < 86400.0:
                cancel_after_ts -= 86400.0
        until_ts: Optional[float] = None
        if body.until is not None and body.until.strip():
            until_ts = parse_wakeup_time(at=body.until)
            while until_ts <= fire_ts and (fire_ts - until_ts) < 86400.0:
                until_ts += 86400.0
        item = await wakeup_scheduler.schedule(
            session_id=sid,
            fire_at=fire_ts,
            reason=body.reason,
            profile=resolved_profile,
            cancel_on_user_reply=bool(body.cancel_on_user_reply or cancel_after_ts is not None),
            cancel_on_reply_after=cancel_after_ts,
            every_minutes=body.every_minutes,
            until_at=until_ts,
            max_hops=int(body.max_hops or 15),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"ok": True, "wakeup": item}


@app.patch("/api/wakeups/{wakeup_id}")
async def update_wakeup_api(wakeup_id: str, body: WakeupUpdateBody) -> Dict[str, Any]:
    existing = wakeup_store.get(wakeup_id)
    if not existing or existing.get("status") != "pending":
        raise HTTPException(status_code=404, detail=f"Pending wakeup not found: {wakeup_id}")
    has_time_update = any(
        v is not None and (not isinstance(v, str) or bool(v.strip()))
        for v in (body.fire_at, body.at, body.delay_seconds, body.in_minutes, body.in_hours)
    )
    try:
        new_fire_ts: Optional[float] = None
        if has_time_update:
            new_fire_ts = parse_wakeup_time(
                fire_at=body.fire_at,
                at=body.at,
                delay_seconds=body.delay_seconds,
                in_minutes=body.in_minutes,
                in_hours=body.in_hours,
            )
        target_fire_ts = new_fire_ts if new_fire_ts is not None else float(existing["fireAt"])
        cancel_after_ts: Optional[float] = None
        clear_window = False
        if body.cancel_on_reply_within_minutes is not None:
            mins = float(body.cancel_on_reply_within_minutes)
            if mins <= 0:
                raise ValueError("cancel_on_reply_within_minutes must be positive.")
            cancel_after_ts = target_fire_ts - mins * 60.0
        elif body.cancel_on_reply_after is not None:
            raw_after = body.cancel_on_reply_after.strip()
            if not raw_after or raw_after.lower() in ("none", "clear", "off"):
                clear_window = True
            else:
                cancel_after_ts = parse_wakeup_time(at=raw_after)
                while cancel_after_ts > target_fire_ts and (cancel_after_ts - target_fire_ts) < 86400.0:
                    cancel_after_ts -= 86400.0
        until_ts: Optional[float] = None
        clear_until = False
        if body.until is not None:
            raw_until = body.until.strip()
            if not raw_until or raw_until.lower() in ("none", "clear", "off"):
                clear_until = True
            else:
                until_ts = parse_wakeup_time(at=raw_until)
                while until_ts <= target_fire_ts and (target_fire_ts - until_ts) < 86400.0:
                    until_ts += 86400.0
        clear_interval = body.every_minutes is not None and float(body.every_minutes) <= 0
        item = await wakeup_scheduler.update(
            wakeup_id,
            session_id=body.session_id,
            fire_at=new_fire_ts,
            reason=body.reason,
            cancel_on_user_reply=body.cancel_on_user_reply,
            cancel_on_reply_after=cancel_after_ts,
            clear_cancel_window=clear_window,
            every_minutes=None if clear_interval else body.every_minutes,
            clear_interval=clear_interval,
            until_at=until_ts,
            clear_until=clear_until,
            max_hops=body.max_hops,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not item:
        raise HTTPException(status_code=404, detail=f"Pending wakeup not found: {wakeup_id}")
    return {"ok": True, "wakeup": item}


@app.delete("/api/wakeups/{wakeup_id}")
async def cancel_wakeup_api(wakeup_id: str) -> Dict[str, Any]:
    item = await wakeup_scheduler.cancel(wakeup_id, reason="cancelled")
    if not item:
        raise HTTPException(status_code=404, detail=f"Pending wakeup not found: {wakeup_id}")
    return {"ok": True, "wakeup": item}


@app.delete("/api/chats/{session_id}/wakeups")
async def cancel_chat_wakeups_api(session_id: str) -> Dict[str, Any]:
    count = wakeup_store.cancel_all_for_session(session_id, reason="cancelled")
    if count > 0:
        wakeup_scheduler.poke()
        await _broadcast_session_wakeups(session_id, [])
    return {"ok": True, "cancelled": count}


class InternalWakeBody(BaseModel):
    session_id: str
    text: str
    profile: Optional[str] = None


def _session_exists_in_profile(session_id: str, profile: str) -> bool:
    db_path = _profile_home(profile) / "state.db"
    if not db_path.is_file():
        return False
    try:
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2.0)
        try:
            return conn.execute("SELECT 1 FROM sessions WHERE id = ?", (session_id,)).fetchone() is not None
        finally:
            conn.close()
    except Exception:
        return False


@app.post("/api/internal/wake")
async def internal_wake(body: InternalWakeBody, request: Request) -> Dict[str, Any]:
    """Loopback-only wake endpoint used by local Hermes webhooks (e.g. grok-ping) to deliver
    results back into the originating Jord/local chat session instead of Telegram."""
    client_host = (request.client.host if request.client else "") or ""
    clean_host = client_host.replace("::ffff:", "")
    if clean_host not in ("127.0.0.1", "::1", "localhost"):
        raise HTTPException(status_code=403, detail="Loopback only")
    sid = (body.session_id or "").strip()
    text = (body.text or "").strip()
    if not sid or not text:
        raise HTTPException(status_code=400, detail="session_id and text are required")

    resolved_profile: Optional[str] = None
    candidates: List[str] = []
    if body.profile and body.profile.strip():
        candidates.append(body.profile.strip())
    for p in _list_live_profile_names():
        if p not in candidates:
            candidates.append(p)
    for p in candidates:
        if _session_exists_in_profile(sid, p):
            resolved_profile = p
            break
    if resolved_profile is None:
        raise HTTPException(status_code=404, detail=f"Session not found: {sid}")

    depth = run_manager.enqueue_wake(sid, text, profile=resolved_profile)
    logger.info("Queued internal wake for session %s (profile=%s, depth=%d)", sid, resolved_profile, depth)
    return {"ok": True, "session_id": sid, "profile": resolved_profile, "queue_depth": depth}


def _load_grok_core():
    mcp_dir = str(HERMES_HOME / "mcp")
    if mcp_dir not in sys.path:
        sys.path.insert(0, mcp_dir)
    import grok_bot_core as core
    return core


class InternalGrokPromptBody(BaseModel):
    id: str
    bot_name: str
    question: str
    options: List[str] = Field(default_factory=list)
    allow_custom: bool = True
    session_id: str = ""


class GrokBotSendBody(BaseModel):
    text: str = ""
    attachments: List[str] = Field(default_factory=list)


class PatchGrokBotBody(BaseModel):
    name: Optional[str] = None
    role: Optional[str] = None
    description: Optional[str] = None
    color: Optional[str] = None
    avatar: Optional[Dict[str, Any]] = None


def _grok_bot_profile_record(meta: Dict[str, Any], bot_key: str) -> Dict[str, Any]:
    store = meta.setdefault("grokBotProfiles", {})
    if not isinstance(store, dict):
        store = {}
        meta["grokBotProfiles"] = store
    rec = store.get(bot_key)
    if not isinstance(rec, dict):
        rec = {}
        store[bot_key] = rec
    return rec


def _merge_grok_bot_meta(bot: Dict[str, Any], meta: Dict[str, Any], tasks_by_key: Dict[str, List[Dict[str, Any]]]) -> Dict[str, Any]:
    key = str(bot.get("key") or "")
    profiles = meta.get("grokBotProfiles") if isinstance(meta.get("grokBotProfiles"), dict) else {}
    saved = profiles.get(key) if isinstance(profiles.get(key), dict) else {}
    color = saved.get("color") or "#6366F1"
    out = {
        **bot,
        "displayName": saved.get("displayName") or bot.get("name"),
        "role": saved.get("role") or ("Main Grok Bot" if bot.get("isMain") else "Grok Bot"),
        "description": saved.get("description") or "",
        "color": color,
        "activeTasks": tasks_by_key.get(key, []),
    }
    if saved.get("avatar"):
        out["avatar"] = saved["avatar"]
    return out


@app.post("/api/internal/grok-prompt")
async def internal_grok_prompt(body: InternalGrokPromptBody, request: Request) -> Dict[str, Any]:
    """Loopback-only endpoint used by grok_ping_mcp's ask_hash to pop a PromptCard in Jord."""
    client_host = (request.client.host if request.client else "") or ""
    clean_host = client_host.replace("::ffff:", "")
    if clean_host not in ("127.0.0.1", "::1", "localhost"):
        raise HTTPException(status_code=403, detail="Loopback only")
    targets = await run_manager.push_grok_prompt(
        body.id,
        body.bot_name,
        body.question,
        body.options,
        body.allow_custom,
        session_id=body.session_id,
    )
    return {"ok": True, "id": body.id, "targets": targets}


@app.get("/api/grok-bots")
async def list_grok_bots() -> Dict[str, Any]:
    try:
        core = _load_grok_core()
        bots = await asyncio.to_thread(core.get_live_bots, 10.0)
        tasks = await asyncio.to_thread(core.list_active_tasks)
        by_key: Dict[str, List[Dict[str, Any]]] = {}
        now = time.time()
        for t in tasks:
            by_key.setdefault(t["bot_key"], []).append({
                "taskId": t["id"],
                "goal": t["goal"],
                "status": t["status"],
                "origin": f"jord:{t['session_id']}" if t["kind"] == "session" else f"{t['platform']}:{t['chat_id']}",
                "ttlSeconds": max(0, int(float(t["expires_at"]) - now)),
            })
        meta = _load_meta()
        enriched = [_merge_grok_bot_meta(b, meta, by_key) for b in bots]
        return {"ok": True, "bots": enriched, "updatedAt": now}
    except Exception as exc:
        logger.warning("list_grok_bots failed: %s", exc)
        return {"ok": False, "bots": [], "error": str(exc)}


@app.patch("/api/grok-bots/{bot_key}")
async def patch_grok_bot(bot_key: str, body: PatchGrokBotBody) -> Dict[str, Any]:
    core = _load_grok_core()
    clean_key = core.norm_bot(bot_key)
    if not clean_key:
        raise HTTPException(status_code=400, detail="Invalid Grok Bot key")
    meta = _load_meta()
    rec = _grok_bot_profile_record(meta, clean_key)

    if body.name is not None:
        clean_name = body.name.strip()[:40]
        if clean_name:
            rec["displayName"] = clean_name
        else:
            rec.pop("displayName", None)
    if body.role is not None:
        rec["role"] = body.role.strip()[:80]
    if body.description is not None:
        rec["description"] = body.description.strip()[:240]
    if body.color is not None and re.fullmatch(r"#[0-9a-fA-F]{6}", body.color):
        rec["color"] = body.color
    if body.avatar is not None:
        kind = str(body.avatar.get("kind") or "default")
        if kind == "emoji":
            value = str(body.avatar.get("value") or "").strip()[:8]
            if not value:
                raise HTTPException(status_code=400, detail="Pick an emoji")
            _drop_avatar_file(rec)
            rec["avatar"] = {"kind": "emoji", "value": value}
        elif kind == "mascot":
            _drop_avatar_file(rec)
            try:
                hue = int(body.avatar.get("hue") or 0) % 360
            except (TypeError, ValueError):
                hue = 0
            skin = str(body.avatar.get("skin") or "")
            rec["avatar"] = {"kind": "mascot", "hue": hue}
            if re.fullmatch(r"#[0-9a-fA-F]{6}", skin):
                rec["avatar"]["skin"] = skin.lower()
        elif kind == "initial":
            _drop_avatar_file(rec)
            rec["avatar"] = {"kind": "initial"}
        elif kind == "default":
            _drop_avatar_file(rec)
            rec.pop("avatar", None)
        else:
            raise HTTPException(status_code=400, detail="Unknown avatar kind")

    _save_meta(meta)
    bots = await asyncio.to_thread(core.get_live_bots, 15.0)
    base = next((b for b in bots if b.get("key") == clean_key), {"name": bot_key, "key": clean_key, "aria": bot_key})
    tasks = await asyncio.to_thread(core.list_active_tasks, clean_key)
    now = time.time()
    by_key = {
        clean_key: [
            {
                "taskId": t["id"],
                "goal": t["goal"],
                "status": t["status"],
                "origin": f"jord:{t['session_id']}" if t["kind"] == "session" else f"{t['platform']}:{t['chat_id']}",
                "ttlSeconds": max(0, int(float(t["expires_at"]) - now)),
            }
            for t in tasks
        ]
    }
    return _merge_grok_bot_meta(base, meta, by_key)


@app.post("/api/grok-bots/{bot_key}/avatar")
async def upload_grok_bot_avatar(bot_key: str, file: UploadFile = File(...)) -> Dict[str, Any]:
    core = _load_grok_core()
    clean_key = core.norm_bot(bot_key)
    if not clean_key:
        raise HTTPException(status_code=400, detail="Invalid Grok Bot key")
    ext = _AVATAR_TYPES.get((file.content_type or "").lower())
    if not ext:
        raise HTTPException(status_code=415, detail="Use a PNG, JPG, WebP or GIF")
    data = await file.read()
    if len(data) > 8 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Avatar must be under 8 MB")
    AVATAR_DIR.mkdir(parents=True, exist_ok=True)
    safe_id = f"gb-{re.sub(r'[^a-z0-9]', '', clean_key)[:18] or 'bot'}"
    filename = f"{safe_id}-{uuid.uuid4().hex[:10]}.{ext}"
    (AVATAR_DIR / filename).write_bytes(data)

    meta = _load_meta()
    rec = _grok_bot_profile_record(meta, clean_key)
    _drop_avatar_file(rec)
    rec["avatar"] = {"kind": "image", "file": filename}
    _save_meta(meta)

    bots = await asyncio.to_thread(core.get_live_bots, 15.0)
    base = next((b for b in bots if b.get("key") == clean_key), {"name": bot_key, "key": clean_key, "aria": bot_key})
    return _merge_grok_bot_meta(base, meta, {})


@app.get("/api/grok-bots/{bot_name}/messages")
async def get_grok_bot_messages(bot_name: str, limit: int = Query(35, ge=1, le=60)) -> Dict[str, Any]:
    try:
        core = _load_grok_core()
        data = await asyncio.to_thread(core.read_bot_chat, bot_name, limit)
        return {
            "ok": True,
            "bot": data.get("bot", bot_name),
            "working": bool(data.get("working")),
            "liveStatus": data.get("liveStatus") or "",
            "liveDetail": data.get("liveDetail") or "",
            "approvalButtons": data.get("approvalButtons") or [],
            "messages": data.get("messages") or [],
            "fetchedAt": time.time(),
        }
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Failed reading Grok Bot '{bot_name}': {exc}")


@app.post("/api/grok-bots/{bot_name}/send")
async def post_grok_bot_message(bot_name: str, body: GrokBotSendBody) -> Dict[str, Any]:
    text = (body.text or "").strip()
    valid_files: List[str] = []
    allowed_root = UPLOADS_DIR.resolve()
    for p in body.attachments or []:
        try:
            rp = Path(p).resolve()
            if rp.is_file() and (allowed_root in rp.parents or rp.parent == allowed_root):
                valid_files.append(str(rp))
        except Exception:
            continue
    if not text and not valid_files:
        raise HTTPException(status_code=400, detail="text or attachments required")
    try:
        core = _load_grok_core()
        res = await asyncio.to_thread(
            core.send_bot_message, bot_name, text, record_route=False, file_paths=valid_files or None,
        )
        return {"ok": True, "bot": res["bot"], "confirmed": bool(res.get("confirmed"))}
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Failed sending to Grok Bot '{bot_name}': {exc}")


@app.post("/api/grok-bots/{bot_name}/stop")
async def stop_grok_bot(bot_name: str) -> Dict[str, Any]:
    try:
        core = _load_grok_core()
        stopped = await asyncio.to_thread(core.stop_bot_generation, bot_name)
        return {"ok": True, "stopped": bool(stopped)}
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Failed stopping Grok Bot '{bot_name}': {exc}")


@app.delete("/api/grok-bots/{bot_key}/routes")
async def clear_grok_bot_routes(bot_key: str) -> Dict[str, Any]:
    core = _load_grok_core()
    cleared = await asyncio.to_thread(core.clear_tasks, bot_key)
    return {"ok": True, "cleared": cleared}


@app.websocket("/api/ws/chat/{session_id}")
async def chat_websocket(ws: WebSocket, session_id: str) -> None:
    client_host = ws.client.host if ws.client else None
    if not ws.state.paired:
        await ws.close(code=4403)
        return
    await ws.accept()
    run_manager.subscribe(session_id, ws)
    ws_closed = False

    async def send_json(payload: dict[str, Any]) -> bool:
        nonlocal ws_closed
        if ws_closed or ws.client_state != WebSocketState.CONNECTED:
            ws_closed = True
            return False
        try:
            await ws.send_text(json.dumps(payload, ensure_ascii=False))
            return True
        except Exception:
            ws_closed = True
            return False

    try:
        # Reconcile with Hermes gateway immediately so turns running externally / pre-restart show live
        await run_manager.sync_gateway_run(session_id)
        if not await send_json(run_manager.get_ws_connect_state(session_id)):
            return
        _cstate = run_manager.compression_state(session_id)
        if _cstate and not await send_json(_cstate):
            return
        for pending_req in run_manager.get_open_requests(session_id):
            if not await send_json({"type": "server_request", "request": pending_req}):
                return
        if not await send_json(
            {
                "type": "wakeups_updated",
                "sessionId": session_id,
                "wakeups": wakeup_store.list_wakeups(session_id=session_id),
            }
        ):
            return

        # Attach ACP viewer in the background so future external/background turns stream into this socket
        async def _warm_attach() -> None:
            try:
                await _acp_for_session(session_id).ensure_session_loaded(session_id)
            except Exception:
                logger.debug("WS background ACP attach failed for %s", session_id, exc_info=True)

        asyncio.create_task(_warm_attach())

        while not ws_closed and ws.client_state == WebSocketState.CONNECTED:
            raw = await ws.receive_text()
            msg = json.loads(raw)
            mtype = msg.get("type")
            if mtype == "prompt":
                await wakeup_scheduler.on_user_reply(session_id)
                await run_manager.start_prompt(
                    session_id,
                    str(msg.get("text") or ""),
                    list(msg.get("attachments") or []),
                    msg.get("model"),
                )
            elif mtype == "steer":
                await wakeup_scheduler.on_user_reply(session_id)
                await run_manager.steer_run(session_id, str(msg.get("text") or ""))
            elif mtype == "midrun_command":
                await run_manager.send_midrun_command(session_id, str(msg.get("text") or ""))
            elif mtype == "cancel":
                await run_manager.cancel_run(session_id)
            elif mtype == "server_request_response":
                req_id = str(msg.get("id") or "")
                req_result = msg.get("result")
                if req_id and isinstance(req_result, dict):
                    ok = await run_manager.respond_to_server_request(session_id, req_id, req_result)
                    await send_json({"type": "server_request_ack", "id": req_id, "ok": ok})
            elif mtype == "set_model" and msg.get("model"):
                new_model = str(msg["model"])
                target_acp = _acp_for_session(session_id)
                await target_acp.set_model(session_id, new_model)
                used_tok, ctx_win = await asyncio.to_thread(
                    _db_session_usage, session_id, new_model, target_acp.profile
                )
                await send_json({"type": "model_updated", "model": new_model})
                await send_json({"type": "usage", "usedTokens": used_tok or 0, "contextWindow": ctx_win})
            elif mtype == "ping":
                await send_json({"type": "pong", "ts": time.time()})
            elif mtype == "sync":
                await run_manager.sync_gateway_run(session_id)
                if not await send_json(run_manager.get_ws_connect_state(session_id)):
                    return
                _cstate = run_manager.compression_state(session_id)
                if _cstate and not await send_json(_cstate):
                    return
                for pending_req in run_manager.get_open_requests(session_id):
                    if not await send_json({"type": "server_request", "request": pending_req}):
                        return
                await send_json(
                    {
                        "type": "wakeups_updated",
                        "sessionId": session_id,
                        "wakeups": wakeup_store.list_wakeups(session_id=session_id),
                    }
                )
    except (WebSocketDisconnect, WebSocketDisconnected):
        pass
    except RuntimeError as exc:
        if "disconnect" in str(exc).lower() or "not connected" in str(exc).lower() or "accept" in str(exc).lower():
            pass
        else:
            logger.warning("WS runtime error for %s: %s", session_id, exc)
    finally:
        # Never cancel an active Hermes run when a phone sleeps or Tailscale drops!
        run_manager.unsubscribe(session_id, ws)


# ---------------------------------------------------------------------------
# Live Screen (Jord's bot-desktop Xvnc display)
# ---------------------------------------------------------------------------

@app.get("/api/screen.jpg")
async def get_live_screen(quality: int = Query(70, ge=30, le=95)) -> Response:
    try:
        from tools.bot_desktop.thumbnail import thumbnail_data_url

        data_url = await asyncio.to_thread(thumbnail_data_url, (960, 600), quality)
        if not data_url:
            raise HTTPException(status_code=503, detail="Jord's desktop screen is not running")
        b64 = data_url.split(",", 1)[1]
        jpeg_bytes = base64.b64decode(b64)
        return Response(
            content=jpeg_bytes,
            media_type="image/jpeg",
            headers={"Cache-Control": "no-store, no-cache, must-revalidate"},
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.warning("Screen grab failed: %s", exc)
        raise HTTPException(status_code=503, detail=f"Screen unavailable: {exc}")


def _compaction_row_stats(conn: sqlite3.Connection, session_id: str, ids: List[int]) -> Dict[int, Dict[str, Any]]:
    """Per summary row: which compaction it was (1st, 2nd…), messages it folded, tokens before/after."""
    if not ids:
        return {}
    all_rows = conn.execute(
        "SELECT id, length(content), token_count, message_uid FROM messages "
        "WHERE session_id = ? AND _compressed_summary = 1 ORDER BY id",
        (session_id,)).fetchall()
    out: Dict[int, Dict[str, Any]] = {}
    prev_id = 0
    seen_uids: set = set()
    n = 0
    for sid_, slen, stok, suid in all_rows:
        if suid and suid in seen_uids:
            continue
        if suid:
            seen_uids.add(suid)
        n += 1
        if sid_ in ids:
            # Folded = compacted since the previous summary and NOT carried past this one as a copy.
            folded = conn.execute(
                """
                SELECT count(*),
                       sum(coalesce(length(content), 0) + coalesce(length(tool_calls), 0) + coalesce(length(reasoning), 0)),
                       sum(CASE WHEN role IN ('user', 'assistant') AND (coalesce(content, '') <> '') THEN 1 ELSE 0 END)
                FROM messages
                WHERE session_id = ? AND compacted = 1 AND _compressed_summary = 0 AND id > ? AND id < ?
                  AND (message_uid IS NULL OR message_uid NOT IN (
                       SELECT message_uid FROM messages WHERE session_id = ? AND id > ? AND message_uid IS NOT NULL))
                """,
                (session_id, prev_id, sid_, session_id, sid_)).fetchone()
            out[sid_] = {
                "nth": n,
                "messages": int(folded[2] or 0),
                "rows": int(folded[0] or 0),
                "before": int((folded[1] or 0) / 4),
                "after": int(stok or 0) or int((slen or 0) / 4),
            }
        prev_id = sid_
    return out


@app.get("/api/chats/{session_id}/compactions/{message_id}")
async def get_compaction_summary(session_id: str, message_id: int) -> Dict[str, Any]:
    """The readable part of a compaction summary (its ## sections), without Hermes' handoff preamble."""
    def _read() -> Optional[str]:
        conn = sqlite3.connect(f"file:{STATE_DB}?mode=ro", uri=True, timeout=3)
        try:
            row = conn.execute(
                "SELECT content FROM messages WHERE id = ? AND session_id = ? AND _compressed_summary = 1",
                (message_id, session_id)).fetchone()
            return row[0] if row else None
        finally:
            conn.close()
    raw = await asyncio.to_thread(_read)
    if raw is None:
        raise HTTPException(status_code=404, detail="Summary not found")
    text = raw
    i = text.find("\n## ")
    if i >= 0:
        text = text[i + 1:]
    j = text.find("--- END OF CONTEXT SUMMARY")
    if j >= 0:
        text = text[:j]
    text = re.sub(r"\n## (Anchor Index|Pruned Skills|Skill Safety Rule)[^\n]*\n.*?(?=\n## |\Z)", "\n", text, flags=re.S)
    return {"summary": text.strip()}


def _latest_compaction_summary_id(session_id: str) -> int:
    try:
        conn = _open_state_db(_profile_for_session(session_id))
        try:
            row = conn.execute(
                "SELECT COALESCE(MAX(id), 0) FROM messages WHERE session_id = ? AND _compressed_summary = 1",
                (session_id,),
            ).fetchone()
            return int(row[0] or 0) if row else 0
        finally:
            conn.close()
    except Exception:
        return 0


def _compression_stats(
    session_id: str,
    since: float,
    before_summary_id: Optional[int] = None,
) -> Dict[str, Any]:
    """Numbers for the newest compaction of a chat: messages folded, tokens before (folded rows)
    and after (the summary). Uses summary row id (not timestamp, since Hermes stamps summary rows
    with the tail boundary timestamp, which predates `since`)."""
    out: Dict[str, Any] = {}
    try:
        conn = _open_state_db(_profile_for_session(session_id))
        try:
            rows = conn.execute(
                "SELECT id, length(content), token_count, timestamp FROM messages WHERE session_id = ? AND _compressed_summary = 1 "
                "ORDER BY id DESC LIMIT 2", (session_id,)).fetchall()
            if not rows:
                out["noop"] = True
                return out
            new_id = int(rows[0][0])
            if before_summary_id is not None:
                if new_id <= int(before_summary_id):
                    out["noop"] = True
                    return out
            elif since and float(rows[0][3] or 0) < since - 5:
                out["noop"] = True
                return out
            st = _compaction_row_stats(conn, session_id, [new_id]).get(new_id) or {}
            last_row = conn.execute(
                "SELECT MAX(id) FROM messages WHERE session_id = ? AND COALESCE(_compressed_summary, 0) = 0",
                (session_id,),
            ).fetchone()
            out["summaryId"] = new_id
            out["afterId"] = int(last_row[0]) if last_row and last_row[0] is not None else new_id
            out["after"] = st.get("after")
            out["messages"] = st.get("rows", 0)
            out["foldedTokens"] = st.get("before", 0)
            out["count"] = conn.execute(
                "SELECT count(*) FROM messages WHERE session_id = ? AND _compressed_summary = 1", (session_id,)).fetchone()[0]
        finally:
            conn.close()
    except Exception:
        logger.debug("compression stats failed for %s", session_id, exc_info=True)
    return out


# ---------------------------------------------------------------------------
# Inbox: every approval / code / question waiting on the owner, across all chats.
# ---------------------------------------------------------------------------

def _inbox_chat_info(session_ids: List[str]) -> Dict[str, Dict[str, Any]]:
    info: Dict[str, Dict[str, Any]] = {sid: {} for sid in session_ids}
    if not session_ids:
        return info
    try:
        meta = _load_meta()
        cmap = meta.get("chatMeta", {})
        conn = sqlite3.connect(f"file:{STATE_DB}?mode=ro", uri=True, timeout=2)
        try:
            q = ",".join("?" for _ in session_ids)
            for sid, title, model in conn.execute(f"SELECT id, title, model FROM sessions WHERE id IN ({q})", session_ids):
                info[sid] = {"title": title, "model": model}
        finally:
            conn.close()
        for sid in session_ids:
            cm = cmap.get(sid) or {}
            if cm.get("title"):
                info[sid]["title"] = cm["title"]
            if cm.get("botId"):
                info[sid]["botId"] = cm["botId"]
    except Exception:
        logger.debug("inbox chat lookup failed", exc_info=True)
    return info


@app.get("/api/inbox")
async def get_inbox(request: Request) -> Dict[str, Any]:
    if not request.state.paired:
        raise HTTPException(status_code=403, detail="Inbox is owner-only")
    items = run_manager.inbox_items()
    chats = await asyncio.to_thread(_inbox_chat_info, sorted({i["sessionId"] for i in items}))
    for i in items:
        c = chats.get(i["sessionId"]) or {}
        i["chatTitle"] = c.get("title") or "Chat"
        i["model"] = run_manager.get_run_model(i["sessionId"]) or c.get("model") or ""
        i["botId"] = c.get("botId")
    return {"items": items, "approvalsToInbox": acp_permission_policy["defer_approvals"], "now": time.time()}


class InboxRespondBody(BaseModel):
    sessionId: str
    id: str
    result: Dict[str, Any]


@app.post("/api/inbox/respond")
async def post_inbox_respond(request: Request, body: InboxRespondBody) -> Dict[str, Any]:
    if not request.state.paired:
        raise HTTPException(status_code=403, detail="Inbox is owner-only")
    ok = await run_manager.respond_to_server_request(body.sessionId, body.id, body.result)
    app_events.publish("inbox", body.sessionId)
    return {"ok": ok}


class InboxSettingsBody(BaseModel):
    approvalsToInbox: bool


@app.post("/api/inbox/settings")
async def post_inbox_settings(request: Request, body: InboxSettingsBody) -> Dict[str, Any]:
    if not request.state.paired:
        raise HTTPException(status_code=403, detail="Inbox is owner-only")
    acp_permission_policy["defer_approvals"] = bool(body.approvalsToInbox)
    meta = _load_meta()
    meta["approvalsToInbox"] = bool(body.approvalsToInbox)
    _save_meta(meta)
    app_events.publish("inbox")
    return {"approvalsToInbox": acp_permission_policy["defer_approvals"]}


# ---------------------------------------------------------------------------
# Browser peek: a small live frame of the page Jord's own Chromium is on, grabbed over
# DevTools so it works even when that browser isn't visible on the bot desktop.
# ---------------------------------------------------------------------------

_HERMES_DIR_MARK = str(HERMES_HOME)
_peek_lock = asyncio.Lock()
_peek_cache: Dict[str, Any] = {"at": 0.0, "key": "", "jpeg": None, "url": "", "title": ""}
_PEEK_SKIP = ("about:", "chrome:", "chrome-extension:", "devtools:", "chrome-error:", "data:")


def _hermes_cdp_ports() -> List[int]:
    """DevTools ports of the Chromium processes Hermes runs (newest first); other browsers on the box are ignored."""
    found: List[tuple] = []
    for pid in os.listdir("/proc"):
        if not pid.isdigit():
            continue
        try:
            raw = Path(f"/proc/{pid}/cmdline").read_bytes()
        except OSError:
            continue
        args = [a.decode("utf-8", "replace") for a in raw.split(b"\0") if a]
        if len(args) == 1:  # Chromium rewrites its process title into one space-joined string
            args = args[0].split(" ")
        if not args or any(a.startswith("--type=") for a in args):
            continue
        if not any(a.startswith("--remote-debugging-port") for a in args):
            continue
        udd = next((a.split("=", 1)[1] for a in args if a.startswith("--user-data-dir=")), "")
        if not udd or not (udd.startswith(_HERMES_DIR_MARK) or args[0].startswith(_HERMES_DIR_MARK)):
            continue
        try:
            port = int((Path(udd) / "DevToolsActivePort").read_text().split()[0])
            started = os.stat(f"/proc/{pid}").st_mtime
        except (OSError, ValueError, IndexError):
            continue
        found.append((started, port))
    return [port for _, port in sorted(found, reverse=True)]


async def _pick_peek_page(host_hint: str) -> Optional[Dict[str, Any]]:
    pages: List[Dict[str, Any]] = []
    async with httpx.AsyncClient(timeout=2.0) as client:
        for port in _hermes_cdp_ports():
            try:
                res = await client.get(f"http://127.0.0.1:{port}/json/list")
                for t in res.json():
                    url = t.get("url") or ""
                    if t.get("type") == "page" and t.get("webSocketDebuggerUrl") and not url.startswith(_PEEK_SKIP):
                        pages.append(t)
            except Exception:
                continue
    if not pages:
        return None
    # Chromium lists targets most-recently-active first; a host from the latest browser tool call wins.
    hint = host_hint.strip().lower()
    if hint:
        for t in pages:
            if hint in (t.get("url") or "").lower():
                return t
    return pages[0]


def _resize_jpeg(raw: bytes, width: int) -> tuple[bytes, int, int]:
    """Downscale a raw CDP JPEG in Python rather than passing ``clip.scale`` to Chromium.
    Passing ``clip`` to ``Page.captureScreenshot`` internally mutates Chromium's DeviceMetricsOverride,
    which permanently shrinks the tab's viewport whenever two CDP screenshot calls overlap."""
    from io import BytesIO
    from PIL import Image

    with Image.open(BytesIO(raw)) as im:
        vw, vh = im.size
        if width and vw > width:
            nh = max(1, round(vh * width / vw))
            im = im.resize((width, nh), Image.Resampling.BILINEAR)
            buf = BytesIO()
            im.convert("RGB").save(buf, format="JPEG", quality=68)
            return buf.getvalue(), vw, vh
        return raw, vw, vh


async def _cdp_window_shot(ws_url: str, width: int) -> tuple:
    """(jpeg, viewport width, height) of one page target, without touching Chromium's layout metrics."""
    from websockets.asyncio.client import connect

    async with connect(ws_url, max_size=16 * 1024 * 1024, open_timeout=3) as ws:
        await ws.send(json.dumps({
            "id": 1,
            "method": "Page.captureScreenshot",
            "params": {"format": "jpeg", "quality": 65, "optimizeForSpeed": True},
        }))
        while True:
            msg = json.loads(await ws.recv())
            if msg.get("id") == 1:
                if "error" in msg:
                    raise RuntimeError(msg["error"].get("message", "cdp error"))
                raw = base64.b64decode((msg.get("result") or {}).get("data") or "")
                return await asyncio.to_thread(_resize_jpeg, raw, width)


async def _cdp_screenshot(ws_url: str, width: int) -> bytes:
    jpeg, _, _ = await _cdp_window_shot(ws_url, width)
    return jpeg


@app.get("/api/browser/peek.jpg")
async def browser_peek(request: Request, host: str = Query("", max_length=200),
                       width: int = Query(640, ge=200, le=1280)) -> Response:
    if not request.state.paired:
        raise HTTPException(status_code=403, detail="Browser peek is owner-only")
    key = f"{host}|{width}"
    async with _peek_lock:
        now = time.time()
        if not (_peek_cache["jpeg"] and _peek_cache["key"] == key and now - _peek_cache["at"] < 1.0):
            page = await _pick_peek_page(host)
            if not page:
                return Response(status_code=204, headers={"Cache-Control": "no-store"})
            try:
                tlock = _rail_shot_locks.setdefault(str(page["id"]), asyncio.Lock())
                async with tlock:
                    jpeg = await asyncio.wait_for(_cdp_screenshot(page["webSocketDebuggerUrl"], width), 5.0)
            except Exception as exc:
                logger.debug("browser peek failed: %s", exc)
                if not _peek_cache["jpeg"]:
                    return Response(status_code=204, headers={"Cache-Control": "no-store"})
                jpeg = None
            if jpeg:
                _peek_cache.update(at=now, key=key, jpeg=jpeg, url=page.get("url") or "", title=page.get("title") or "")
        return Response(
            content=_peek_cache["jpeg"],
            media_type="image/jpeg",
            headers={
                "Cache-Control": "no-store",
                "X-Page-Url": quote(_peek_cache["url"][:600], safe=":/?&=#%"),
                "X-Page-Title": quote(_peek_cache["title"][:200]),
                "Access-Control-Expose-Headers": "X-Page-Url, X-Page-Title",
            },
        )


# ---------------------------------------------------------------------------
# Browser rail: every chat's own window in the shared Chromium, live. The session-overseer Hermes
# plugin (in the gateway) writes which chat drives which window and its last actions to
# cache/session-overseer/live.json; the rail's Pause writes paused.json, which that plugin obeys.
# ---------------------------------------------------------------------------

_OVERSEER_DIR = HERMES_HOME / "cache" / "session-overseer"
_RAIL_KEEP_S = 30 * 60          # an idle chat's window leaves the rail after this
_RAIL_BUSY_MAX_S = 900          # a call "in flight" longer than this was cut off (crash/restart), not running
_RAIL_WORKING_S = 90            # a running turn counts as "working" within this of its last browser action
_TARGET_ID_RE = re.compile(r"^[A-Za-z0-9]{8,64}$")
_SESSION_ID_RE = re.compile(r"^[A-Za-z0-9_.:-]{3,200}$")
_rail_shots: Dict[str, Dict[str, Any]] = {}
_rail_shot_locks: Dict[str, asyncio.Lock] = {}
_rail_pause_lock = asyncio.Lock()


def _read_json(path: Path) -> Dict[str, Any]:
    try:
        data = json.loads(path.read_text())
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _browser_slice_mem() -> Dict[str, Optional[int]]:
    uid = os.getuid()
    base = Path(f"/sys/fs/cgroup/user.slice/user-{uid}.slice/user@{uid}.service/hermes.slice/hermes-browser.slice")

    def mb(name: str) -> Optional[int]:
        try:
            raw = (base / name).read_text().strip()
        except OSError:
            return None
        return int(raw) // 1048576 if raw.isdigit() else None

    return {"usedMb": mb("memory.current"), "maxMb": mb("memory.max")}


async def _hermes_page_targets() -> Dict[str, Dict[str, Any]]:
    found: Dict[str, Dict[str, Any]] = {}
    async with httpx.AsyncClient(timeout=2.0) as client:
        for port in _hermes_cdp_ports():
            try:
                res = await client.get(f"http://127.0.0.1:{port}/json/list")
                for t in res.json():
                    if t.get("type") == "page" and t.get("id"):
                        found[str(t["id"])] = {**t, "_port": port}
            except Exception:
                continue
    return found


def _rail_session_meta(ids: List[str]) -> Dict[str, Dict[str, Any]]:
    if not ids:
        return {}
    now = time.time()
    marks = ",".join("?" * len(ids))
    conn = sqlite3.connect(f"file:{STATE_DB}?mode=ro", uri=True, timeout=2.0)
    try:
        meta = {row[0]: {"title": row[1] or "", "model": row[2] or "", "running": False}
                for row in conn.execute(f"SELECT id, title, model FROM sessions WHERE id IN ({marks})", ids)}
        for (cid,) in conn.execute(
                f"SELECT conversation_id FROM session_turn_leases WHERE expires_at > ? AND conversation_id IN ({marks})",
                (now, *ids)):
            if cid in meta:
                meta[cid]["running"] = True
        # Hosts and recent text the chat touched lately, newest first: finds its page when its code drives a tab
        # directly over CDP instead of through the harness (whose own window then sits on about:blank).
        for sid, m in meta.items():
            hosts: List[str] = []
            snippets: List[str] = []
            for idx, (content, calls) in enumerate(conn.execute(
                    "SELECT substr(content, 1, 20000), substr(tool_calls, 1, 20000) FROM messages "
                    "WHERE session_id = ? ORDER BY rowid DESC LIMIT 30", (sid,))):
                blob = f"{calls or ''} {content or ''}"
                if idx < 8:
                    snippets.append(blob[:4000].lower())
                for h in _RAIL_HOST_RE.findall(blob):
                    h = h.lower().removeprefix("www.").rstrip(".")
                    if "." in h and h not in hosts and h not in ("127.0.0.1", "localhost"):
                        hosts.append(h)
            m["hosts"] = hosts[:12]
            m["recent_text"] = "\n".join(snippets)
    finally:
        conn.close()
    return meta


_RAIL_HOST_RE = re.compile(r"https?://([A-Za-z0-9.-]{3,120})")
_RAIL_BLANK = ("about:", "chrome:", "chrome-error:", "devtools:", "data:")
_RAIL_GENERIC_STEMS = frozenset({"google", "github", "gitlab", "amazon", "cloudflare", "example", "apple", "microsoft"})


def _host_of(url: str) -> str:
    m = _RAIL_HOST_RE.match(url or "")
    return m.group(1).lower().removeprefix("www.") if m else ""


def _domain_stem(host: str) -> str:
    parts = [p for p in host.split(".") if p]
    if len(parts) < 2:
        return ""
    stem = parts[-2]
    if len(stem) <= 3 and len(parts) >= 3:
        stem = parts[-3]
    return stem if len(stem) >= 5 and stem not in _RAIL_GENERIC_STEMS else ""


def _rail_guess_page(hosts: List[str], targets: Dict[str, Dict[str, Any]], claimed: set, *,
                     title: str = "", recent_text: str = "") -> Optional[str]:
    """The unclaimed real page this chat is most likely driving (``targets`` is Chromium's
    most-recently-active-first order)."""
    free = [(tid, t, _host_of(t.get("url") or "")) for tid, t in targets.items()
            if tid not in claimed and not (t.get("url") or "").startswith(_RAIL_BLANK)]
    if not free:
        return None
    for h in hosts:
        for tid, _, th in free:
            if th and (th == h or th.endswith("." + h) or h.endswith("." + th)):
                return tid
    if recent_text:
        for tid, t, _ in free:
            path = urlsplit(t.get("url") or "").path.lower().rstrip("/")
            if len(path) >= 10 and path in recent_text:
                return tid
            segs = [s for s in path.split("/") if s]
            if len(segs) >= 2:
                prefix = "/" + "/".join(segs[:2])
                if len(prefix) >= 12 and prefix in recent_text:
                    return tid
    title_low = (title or "").lower()
    for tid, _, th in free:
        stem = _domain_stem(th)
        if stem and (stem in title_low or (len(stem) >= 6 and stem in recent_text)):
            return tid
    return None


def _rail_resolve_target(c: Dict[str, Any], m: Dict[str, Any], targets: Dict[str, Dict[str, Any]],
                         claimed: set) -> tuple[str, Optional[Dict[str, Any]]]:
    tid = str(c.get("target") or "")
    t = targets.get(tid)
    if not t or (t.get("url") or "").startswith(_RAIL_BLANK):
        action_hosts = [_host_of("https://" + str(a.get("d") or "")) for a in (c.get("actions") or [])
                        if isinstance(a, dict) and a.get("v") in ("goto", "open", "fetch")]
        guess = _rail_guess_page(
            [h for h in action_hosts if h] + m.get("hosts", []),
            targets, claimed,
            title=m.get("title", ""), recent_text=m.get("recent_text", ""),
        )
        if guess:
            tid, t = guess, targets[guess]
            claimed.add(guess)
    return tid, t


def _rail_human_holds() -> bool:
    try:
        from tools.bot_desktop import lease as _lease
        return _lease.get().holder == _lease.HUMAN
    except Exception:
        return False


@app.get("/api/browser/windows")
async def browser_windows(request: Request) -> Dict[str, Any]:
    if not request.state.paired:
        raise HTTPException(status_code=403, detail="Browser rail is owner-only")
    now = time.time()
    live = (_read_json(_OVERSEER_DIR / "live.json").get("chats") or {})
    paused = (_read_json(_OVERSEER_DIR / "paused.json").get("paused") or {})
    recent = {sid: c for sid, c in live.items()
              if isinstance(c, dict) and now - float(c.get("last_at") or 0) < _RAIL_KEEP_S}
    targets = await _hermes_page_targets() if recent else {}
    meta = await asyncio.to_thread(_rail_session_meta, list(recent)) if recent else {}
    windows: List[Dict[str, Any]] = []
    claimed = {str(c.get("target") or "") for c in recent.values()
               if not ((targets.get(str(c.get("target") or "")) or {}).get("url") or "about:").startswith(_RAIL_BLANK)}
    # Resolve active/newer chats first so an idle chat never steals a live chat's unclaimed page.
    ordered = sorted(
        recent.items(),
        key=lambda kv: (
            0 if (now - float(kv[1].get("busy_since") or 0) < _RAIL_BUSY_MAX_S or (meta.get(kv[0]) or {}).get("running")) else 1,
            -float(kv[1].get("last_at") or 0),
        ),
    )
    for sid, c in ordered:
        m = meta.get(sid)
        if not m:  # deleted / unknown chat
            continue
        tid, t = _rail_resolve_target(c, m, targets, claimed)
        # A browser call in flight (the plugin marks its start). Also covers CLI chats, which hold no turn lease.
        busy = now - float(c.get("busy_since") or 0) < _RAIL_BUSY_MAX_S
        if not t and not (m["running"] or busy):  # window closed and the chat is done
            continue
        last_at = float(c.get("last_at") or 0)
        if busy:
            status = "working"
        elif m["running"]:
            status = "working" if now - last_at < _RAIL_WORKING_S else "thinking"
        else:
            status = "idle"
        windows.append({
            "sessionId": sid, "title": m["title"] or "Untitled chat", "model": m["model"],
            "targetId": tid if t else None, "url": (t or {}).get("url") or "", "pageTitle": (t or {}).get("title") or "",
            "status": status, "lastAt": last_at, "paused": sid in paused,
            "actions": [a for a in (c.get("actions") or [])[:3] if isinstance(a, dict)],
        })
    order = {"working": 0, "thinking": 1, "idle": 2}
    windows.sort(key=lambda w: (order[w["status"]], -w["lastAt"]))
    return {"windows": windows, "memory": _browser_slice_mem(), "humanControl": await asyncio.to_thread(_rail_human_holds)}


@app.get("/api/browser/window/{target_id}.jpg")
async def browser_window_frame(target_id: str, request: Request,
                               width: int = Query(640, ge=200, le=1280)) -> Response:
    if not request.state.paired:
        raise HTTPException(status_code=403, detail="Browser rail is owner-only")
    if not _TARGET_ID_RE.match(target_id):
        raise HTTPException(status_code=400, detail="bad target id")
    lock = _rail_shot_locks.setdefault(target_id, asyncio.Lock())
    async with lock:
        now = time.time()
        cached = _rail_shots.get(target_id)
        if not (cached and cached["width"] == width and now - cached["at"] < 1.0):
            t = (await _hermes_page_targets()).get(target_id)
            if not t or not t.get("webSocketDebuggerUrl"):
                _rail_shots.pop(target_id, None)
                _rail_shot_locks.pop(target_id, None)
                return Response(status_code=204, headers={"Cache-Control": "no-store"})
            try:
                jpeg, vw, vh = await asyncio.wait_for(_cdp_window_shot(t["webSocketDebuggerUrl"], width), 5.0)
                cached = _rail_shots[target_id] = {"at": now, "width": width, "jpeg": jpeg, "vw": vw, "vh": vh}
            except Exception as exc:
                logger.debug("browser rail frame failed for %s: %s", target_id, exc)
                if not cached:
                    return Response(status_code=204, headers={"Cache-Control": "no-store"})
        for stale in [k for k, v in _rail_shots.items() if now - v["at"] > 120]:
            _rail_shots.pop(stale, None)
        return Response(content=cached["jpeg"], media_type="image/jpeg", headers={
            "Cache-Control": "no-store", "X-Viewport": f"{cached['vw']}x{cached['vh']}",
            "Access-Control-Expose-Headers": "X-Viewport"})


class RailPauseBody(BaseModel):
    paused: bool


@app.post("/api/browser/windows/{session_id}/pause")
async def browser_window_pause(session_id: str, body: RailPauseBody, request: Request) -> Dict[str, Any]:
    if not request.state.paired:
        raise HTTPException(status_code=403, detail="Browser rail is owner-only")
    if not _SESSION_ID_RE.match(session_id):
        raise HTTPException(status_code=400, detail="bad session id")
    async with _rail_pause_lock:
        path = _OVERSEER_DIR / "paused.json"
        paused = {k: v for k, v in (_read_json(path).get("paused") or {}).items()
                  if time.time() - float(v or 0) < 24 * 3600}
        if body.paused:
            paused[session_id] = time.time()
        else:
            paused.pop(session_id, None)
        _OVERSEER_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps({"paused": paused}))
        os.replace(tmp, path)
    return {"ok": True, "paused": body.paused}


@app.post("/api/browser/windows/{session_id}/focus")
async def browser_window_focus(session_id: str, request: Request,
                               target_id: str = Query("", alias="targetId", max_length=64)) -> Dict[str, Any]:
    """Bring a chat's window to the front on the Bot Desktop (before the owner takes over)."""
    if not request.state.paired:
        raise HTTPException(status_code=403, detail="Browser rail is owner-only")
    if not _SESSION_ID_RE.match(session_id):
        raise HTTPException(status_code=400, detail="bad session id")
    targets = await _hermes_page_targets()
    tid = target_id if (target_id and _TARGET_ID_RE.match(target_id) and target_id in targets) else ""
    t = targets.get(tid) if tid else None
    if not t:
        live = (_read_json(_OVERSEER_DIR / "live.json").get("chats") or {})
        c = live.get(session_id) or {}
        if isinstance(c, dict):
            claimed = {str(x.get("target") or "") for k, x in live.items()
                       if k != session_id and isinstance(x, dict)
                       and not ((targets.get(str(x.get("target") or "")) or {}).get("url") or "about:").startswith(_RAIL_BLANK)}
            m = (await asyncio.to_thread(_rail_session_meta, [session_id])).get(session_id) or {}
            tid, t = _rail_resolve_target(c, m, targets, claimed)
    if not t:
        raise HTTPException(status_code=404, detail="That chat has no open window")
    async with httpx.AsyncClient(timeout=3.0) as client:
        await client.get(f"http://127.0.0.1:{t['_port']}/json/activate/{tid}")
    return {"ok": True}


# ---------------------------------------------------------------------------
# Site link badges: cached favicon PNG + dominant logo brand color per host
# ---------------------------------------------------------------------------

_SITE_ICON_DIR = HERMES_HOME / "cache" / "site-icons"
_SITE_HOST_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$")
_SITE_IPV4_RE = re.compile(r"^\d+(?:\.\d+){3}$")
_SITE_TTL_OK_S = 7 * 24 * 3600
_SITE_TTL_MISS_S = 24 * 3600
_site_meta_mem: Dict[str, Dict[str, Any]] = {}
_site_host_locks: Dict[str, asyncio.Lock] = {}


def _clean_site_host(raw: str) -> str:
    h = (raw or "").strip().lower().removeprefix("www.").rstrip(".")
    if not h or len(h) > 120 or _SITE_IPV4_RE.match(h) or not _SITE_HOST_RE.match(h):
        return ""
    if h.endswith((".local", ".internal", ".localhost")):
        return ""
    return h


def _extract_logo_palette(raw: bytes) -> Dict[str, Any]:
    """Extract legible dark/light brand colors from a favicon image's vibrant pixels."""
    import colorsys
    from io import BytesIO
    from PIL import Image

    with Image.open(BytesIO(raw)) as src:
        im = src.convert("RGBA")
        png_buf = BytesIO()
        im.save(png_buf, format="PNG", optimize=True)
        png_bytes = png_buf.getvalue()
        im.thumbnail((32, 32), Image.Resampling.BILINEAR)
        buf = im.tobytes()
    px = [buf[i:i + 4] for i in range(0, len(buf), 4)]
    opaque = [p for p in px if p[3] >= 128]
    if not opaque:
        return {"ok": False, "png": None}
    has_trans = len(opaque) < len(px) * 0.92
    buckets = [0.0] * 36
    samples: List[List[tuple]] = [[] for _ in range(36)]
    chroma_px = 0
    lum_sum = 0.0
    for r, g, b, a in opaque:
        rf, gf, bf = r / 255.0, g / 255.0, b / 255.0
        lum_sum += 0.2126 * rf + 0.7152 * gf + 0.0722 * bf
        h, s, v = colorsys.rgb_to_hsv(rf, gf, bf)
        if s >= 0.22 and v >= 0.12:
            chroma_px += 1
            bi = int(h * 36) % 36
            w = (a / 255.0) * (0.25 + s * s) * (0.5 + 0.5 * v)
            buckets[bi] += w
            samples[bi].append((w, rf, gf, bf))
    mean_lum = lum_sum / len(opaque)
    chroma_ratio = chroma_px / len(opaque)
    dark = light = None
    if chroma_ratio >= 0.05 and max(buckets) > 0:
        best = max(range(36), key=lambda i: buckets[i])
        group = samples[(best - 1) % 36] + samples[best] + samples[(best + 1) % 36]
        tw = sum(w for w, *_ in group)
        mr = sum(w * r for w, r, _, _ in group) / tw
        mg = sum(w * g for w, _, g, _ in group) / tw
        mb = sum(w * b for w, _, _, b in group) / tw
        hh, ll, ss = colorsys.rgb_to_hls(mr, mg, mb)

        def to_hex(h: float, l: float, s: float) -> str:
            r, g, b = colorsys.hls_to_rgb(h, l, s)
            return f"#{int(round(r * 255)):02x}{int(round(g * 255)):02x}{int(round(b * 255)):02x}"

        # Blue/violet hues have lower perceived luminance on pure black, so lift them slightly more.
        dark_floor = 0.71 if 0.57 <= hh <= 0.80 else 0.65
        dark = to_hex(hh, max(dark_floor, min(0.76, ll if ll > dark_floor else dark_floor + 0.02)), max(0.58, min(0.94, ss)))
        light = to_hex(hh, max(0.32, min(0.44, ll if ll < 0.44 else 0.38)), max(0.60, min(0.92, ss)))
    invert_dark = bool(has_trans and chroma_ratio < 0.08 and mean_lum < 0.28)
    return {"ok": True, "dark": dark, "light": light, "invertDark": invert_dark, "png": png_bytes}


async def _ensure_site_badge(host: str) -> Dict[str, Any]:
    now = time.time()
    cached = _site_meta_mem.get(host)
    if cached and now - cached.get("at", 0) < (_SITE_TTL_OK_S if cached.get("ok") else _SITE_TTL_MISS_S):
        return cached
    lock = _site_host_locks.setdefault(host, asyncio.Lock())
    async with lock:
        cached = _site_meta_mem.get(host)
        if cached and now - cached.get("at", 0) < (_SITE_TTL_OK_S if cached.get("ok") else _SITE_TTL_MISS_S):
            return cached
        meta_path = _SITE_ICON_DIR / f"{host}.json"
        png_path = _SITE_ICON_DIR / f"{host}.png"
        disk = _read_json(meta_path)
        if disk and now - float(disk.get("at") or 0) < (_SITE_TTL_OK_S if disk.get("ok") else _SITE_TTL_MISS_S):
            if not disk.get("ok") or png_path.is_file():
                _site_meta_mem[host] = disk
                return disk
        entry: Dict[str, Any] = {"ok": False, "dark": None, "light": None, "invertDark": False, "at": now}
        try:
            async with httpx.AsyncClient(follow_redirects=True, timeout=4.0) as client:
                res = await client.get(f"https://www.google.com/s2/favicons?domain={quote(host)}&sz=64")
            if res.status_code == 200 and res.content and len(res.content) <= 256_000:
                parsed = await asyncio.to_thread(_extract_logo_palette, res.content)
                if parsed.get("ok") and parsed.get("png"):
                    _SITE_ICON_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
                    tmp_png = png_path.with_suffix(".png.tmp")
                    tmp_png.write_bytes(parsed["png"])
                    os.replace(tmp_png, png_path)
                    entry = {
                        "ok": True,
                        "dark": parsed["dark"],
                        "light": parsed["light"],
                        "invertDark": parsed["invertDark"],
                        "at": now,
                    }
        except Exception as exc:
            logger.debug("site icon fetch failed for %s: %s", host, exc)
        try:
            _SITE_ICON_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
            tmp_meta = meta_path.with_suffix(".json.tmp")
            tmp_meta.write_text(json.dumps(entry))
            os.replace(tmp_meta, meta_path)
        except OSError:
            pass
        if len(_site_meta_mem) > 500:
            for stale in sorted(_site_meta_mem, key=lambda k: _site_meta_mem[k].get("at", 0))[:150]:
                _site_meta_mem.pop(stale, None)
        _site_meta_mem[host] = entry
        return entry


@app.get("/api/site-meta")
async def get_site_meta(hosts: str = Query("", max_length=2000)) -> Dict[str, Any]:
    cleaned: List[str] = []
    for part in hosts.split(","):
        h = _clean_site_host(part)
        if h and h not in cleaned:
            cleaned.append(h)
        if len(cleaned) >= 24:
            break
    if not cleaned:
        return {"sites": {}}
    results = await asyncio.gather(*(_ensure_site_badge(h) for h in cleaned))
    return {
        "sites": {
            h: {"ok": bool(r.get("ok")), "dark": r.get("dark"), "light": r.get("light"), "invertDark": bool(r.get("invertDark"))}
            for h, r in zip(cleaned, results)
        }
    }


@app.get("/api/site-icon/{host}.png")
async def get_site_icon(host: str) -> Response:
    h = _clean_site_host(host)
    if not h:
        raise HTTPException(status_code=400, detail="bad host")
    info = await _ensure_site_badge(h)
    png_path = _SITE_ICON_DIR / f"{h}.png"
    if not info.get("ok") or not png_path.is_file():
        return Response(status_code=204, headers={"Cache-Control": "public, max-age=3600"})
    return Response(
        content=png_path.read_bytes(),
        media_type="image/png",
        headers={"Cache-Control": "public, max-age=604800, immutable"},
    )


# ---------------------------------------------------------------------------
# Live Screen control: raw RFB over WebSocket for the in-app noVNC viewer.
# Mirrors Hermes's own /api/display/ws: input only reaches Xvnc from the viewer
# holding the bot-desktop lease (the same lease computer_use/browser tools obey,
# so Jord stops driving the screen while you have control).
# ---------------------------------------------------------------------------

_SCREEN_SOCK = HERMES_HOME / "bot-desktop" / "rfb.sock"
_SCREEN_ACTIVITY = HERMES_HOME / "bot-desktop" / "activity"
def _clean_viewer_id(raw: Optional[str]) -> str:
    v = re.sub(r"[^A-Za-z0-9_.:-]", "", raw or "")[:80]
    if len(v) < 12:
        raise HTTPException(status_code=400, detail="viewer id required")
    return f"jord:{v}"


def _lease_payload(viewer_id: Optional[str] = None) -> Dict[str, Any]:
    from tools.bot_desktop import lease as _lease

    cur = _lease.get()
    return {
        "holder": cur.holder,
        "since": cur.since,
        "reason": cur.reason or "",
        "epoch": cur.epoch,
        "mine": bool(viewer_id and cur.holder == _lease.HUMAN and cur.viewer_id == viewer_id),
        "running": _SCREEN_SOCK.exists(),
    }


class ScreenLeaseBody(BaseModel):
    viewerId: str


@app.get("/api/screen/lease")
async def screen_lease(request: Request, viewer: str = Query("")) -> Dict[str, Any]:
    vid = _clean_viewer_id(viewer) if viewer else None
    return await asyncio.to_thread(_lease_payload, vid)


@app.post("/api/screen/lease/acquire")
async def screen_lease_acquire(body: ScreenLeaseBody, request: Request) -> Dict[str, Any]:
    if not request.state.paired:
        raise HTTPException(status_code=403, detail="Only the owner's devices can control the desktop")
    from tools.bot_desktop import lease as _lease

    vid = _clean_viewer_id(body.viewerId)
    await asyncio.to_thread(_lease.acquire, vid, reason="Jord app")
    return await asyncio.to_thread(_lease_payload, vid)


@app.post("/api/screen/lease/release")
async def screen_lease_release(body: ScreenLeaseBody) -> Dict[str, Any]:
    from tools.bot_desktop import lease as _lease

    vid = _clean_viewer_id(body.viewerId)
    await asyncio.to_thread(_lease.release, vid)
    return await asyncio.to_thread(_lease_payload, vid)


@app.websocket("/api/screen/ws")
async def screen_ws(ws: WebSocket) -> None:
    from tools.bot_desktop import lease as _lease
    from tools.bot_desktop.rfb_filter import RfbClientFilter

    client_host = ws.client.host if ws.client else None
    if not ws.state.paired:
        await ws.close(code=4403)
        return
    await ws.accept()
    try:
        viewer_id = _clean_viewer_id(ws.query_params.get("viewer"))
    except HTTPException:
        await ws.close(code=4400, reason="viewer id required")
        return
    # Non-owner tailnet users may watch but never send input.
    can_control = ws.state.paired
    try:
        reader, writer = await asyncio.open_unix_connection(str(_SCREEN_SOCK))
    except OSError:
        await ws.close(code=4001, reason="Bot desktop is not running")
        return

    loop = asyncio.get_running_loop()
    allowed = {"input": False, "at": 0.0}
    held = {"ever": False}
    evicted = asyncio.Event()
    clean_close = asyncio.Event()

    def _refresh(lease_obj: Any = None) -> None:
        if lease_obj is None:
            lease_obj = _lease.get()
        mine = lease_obj.holder == _lease.HUMAN and lease_obj.viewer_id == viewer_id
        allowed["input"] = can_control and mine
        allowed["at"] = loop.time()
        if mine:
            held["ever"] = True
        elif lease_obj.holder == _lease.HUMAN and held["ever"]:
            evicted.set()  # another human took over: drop to watch mode
        elif lease_obj.holder != _lease.HUMAN:
            held["ever"] = False

    def _may_send_input() -> bool:
        if loop.time() - allowed["at"] > 0.25:
            _refresh()
        return allowed["input"]

    def _on_lease(_key: str, lease_obj: Any) -> None:
        loop.call_soon_threadsafe(_refresh, lease_obj)

    _refresh()
    unsubscribe = _lease.on_change(_on_lease)
    rfb_filter = RfbClientFilter(_may_send_input)
    stamped = {"at": 0.0}

    async def rfb_to_ws() -> None:
        while True:
            chunk = await reader.read(64 * 1024)
            if not chunk:
                return
            if loop.time() - stamped["at"] > 60:
                stamped["at"] = loop.time()
                try:
                    _SCREEN_ACTIVITY.touch()  # a watcher keeps the idle auto-stop away
                except OSError:
                    pass
            await ws.send_bytes(chunk)

    async def ws_to_rfb() -> None:
        while True:
            msg = await ws.receive()
            if msg.get("type") == "websocket.disconnect":
                if msg.get("code") in (1000, 1001):
                    clean_close.set()
                return
            data = msg.get("bytes")
            if data is None:
                await ws.close(code=1003, reason="RFB is binary")
                return
            try:
                out = rfb_filter.feed(data)
            except ValueError as exc:
                await ws.close(code=1003, reason=str(exc)[:100])
                return
            if out:
                writer.write(out)
                await writer.drain()

    async def watch_evict() -> None:
        await evicted.wait()
        await ws.close(code=4000, reason="control-taken")

    tasks = [asyncio.create_task(rfb_to_ws()), asyncio.create_task(ws_to_rfb()), asyncio.create_task(watch_evict())]
    try:
        _done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for t in pending:
            t.cancel()
        await asyncio.gather(*pending, return_exceptions=True)
    finally:
        unsubscribe()
        writer.close()
        try:
            await writer.wait_closed()
        except OSError:
            pass
        # Closing the viewer hands control back; a dropped link keeps it (you may be mid-login).
        if clean_close.is_set() and _lease.viewer_may_send_input(viewer_id):
            await asyncio.to_thread(_lease.release, viewer_id)
        try:
            await ws.close()
        except Exception:
            pass


# ---------------------------------------------------------------------------
# Slash commands: the same set Hermes offers on Telegram (gateway-capable registry
# commands) plus skill commands. Jord's `hermes acp` runs through the gateway, so the
# text "/usage" etc. is executed there exactly as it is from Telegram.
# ---------------------------------------------------------------------------

_commands_cache: Dict[str, Any] = {"at": 0.0, "data": None}
# Commands that make sense while a reply is streaming; sent without cancelling it.
MIDRUN_COMMANDS = {"steer", "queue", "btw"}


def _build_command_list() -> Dict[str, Any]:
    from hermes_cli.commands import COMMAND_REGISTRY

    commands = []
    for c in COMMAND_REGISTRY:
        if c.cli_only and not c.gateway_config_gate:
            continue
        if c.name in ("start", "topic", "sethome", "platform"):
            continue  # messaging-platform plumbing, meaningless in Jord
        commands.append(
            {
                "name": c.name,
                "description": c.describe(),
                "args": c.args_hint or "",
                "aliases": list(c.aliases),
                "category": c.category,
                "midrun": c.name in MIDRUN_COMMANDS,
            }
        )
    skills = []
    try:
        from agent.skill_commands import get_skill_commands

        for key, info in sorted(get_skill_commands().items()):
            name = key.lstrip("/")
            desc = str((info or {}).get("description") or "").strip().split("\n")[0]
            skills.append({"name": name, "description": desc[:160], "args": "[instructions]"})
    except Exception:
        logger.debug("skill command scan failed", exc_info=True)
    return {"commands": commands, "skills": skills}


@app.get("/api/commands")
async def list_commands() -> Dict[str, Any]:
    now = time.time()
    if _commands_cache["data"] is None or now - _commands_cache["at"] > 120:
        try:
            _commands_cache["data"] = await asyncio.to_thread(_build_command_list)
            _commands_cache["at"] = now
        except Exception as exc:
            logger.warning("Command list failed: %s", exc)
            return {"commands": [], "skills": []}
    return _commands_cache["data"]


# ---------------------------------------------------------------------------
# Provider Quotas & Usage Analytics (/api/usage)
# ---------------------------------------------------------------------------

_USAGE_CACHE_TTL_S = 60.0
_usage_quota_cache: Dict[str, Any] = {"fetchedAt": 0.0, "providers": None, "defaultProvider": "", "defaultModel": ""}
_usage_quota_lock = asyncio.Lock()

_PROVIDER_ALIAS_MAP = {
    "codex": "openai-codex",
    "antigravity": "antigravity-acp",
    "antigravity-agy": "antigravity-acp",
    "antigravity-subscription-directsdk": "antigravity-acp",
    "xai": "xai-oauth",
}

_PROVIDER_DISPLAY: Dict[str, Dict[str, str]] = {
    "anthropic": {"name": "Anthropic", "logoKey": "anthropic"},
    "openai-codex": {"name": "OpenAI Codex", "logoKey": "openai"},
    "antigravity-acp": {"name": "Antigravity", "logoKey": "antigravity"},
    "xai-oauth": {"name": "xAI (Grok)", "logoKey": "xai"},
    "nanogpt": {"name": "NanoGPT", "logoKey": "nanogpt"},
    "abliteration": {"name": "Abliteration", "logoKey": "abliteration"},
    "openrouter": {"name": "OpenRouter", "logoKey": "openrouter"},
    "nous": {"name": "Nous Portal", "logoKey": "nous"},
    "openai": {"name": "OpenAI", "logoKey": "openai"},
    "google": {"name": "Google", "logoKey": "google"},
    "deepseek": {"name": "DeepSeek", "logoKey": "deepseek"},
    "groq": {"name": "Groq", "logoKey": "groq"},
    "custom": {"name": "Custom", "logoKey": "custom"},
    "other": {"name": "Other", "logoKey": "other"},
}


def _load_hermes_dotenv_once() -> None:
    try:
        from dotenv import load_dotenv

        env_path = HERMES_HOME / ".env"
        if env_path.exists():
            load_dotenv(env_path, override=False)
    except Exception:
        pass


def _canonical_provider_slug(raw: Optional[str], model: Optional[str] = None) -> str:
    slug = str(raw or "").strip().lower()
    if slug in _PROVIDER_ALIAS_MAP:
        return _PROVIDER_ALIAS_MAP[slug]
    if slug:
        return slug
    m = str(model or "").strip().lower()
    if "claude" in m:
        return "anthropic"
    if "gpt-" in m or "codex" in m:
        return "openai-codex"
    if "grok" in m:
        return "xai-oauth"
    if "gemini" in m:
        return "antigravity-acp"
    return "other"


def _provider_display_info(slug: str) -> Dict[str, str]:
    if slug in _PROVIDER_DISPLAY:
        return _PROVIDER_DISPLAY[slug]
    label = slug.replace("-", " ").replace("_", " ").title()
    return {"name": label or "Provider", "logoKey": slug}


def _fmt_tok_short(n: float) -> str:
    if n >= 1_000_000_000:
        return f"{n / 1_000_000_000:.1f}B"
    if n >= 1_000_000:
        return f"{n / 1_000_000:.1f}M"
    if n >= 1_000:
        return f"{n / 1_000:.1f}K"
    return str(int(round(n)))


def _resolve_config_secret(cfg: Dict[str, Any], slug: str, env_fallback: str) -> str:
    raw = ((cfg.get("providers") or {}).get(slug) or {}).get("api_key") or ""
    raw = str(raw).strip()
    if raw.startswith("$"):
        env_name = raw.lstrip("$").strip("{}")
        raw = os.environ.get(env_name, "").strip()
    if not raw:
        raw = os.environ.get(env_fallback, "").strip()
    return raw


def _fetch_nanogpt_quota(cfg: Dict[str, Any]) -> Dict[str, Any]:
    key = _resolve_config_secret(cfg, "nanogpt", "NANOGPT_API_KEY")
    if not key:
        return {"quotaSource": "local", "plan": "API key", "windows": [], "details": []}
    headers = {"x-api-key": key, "Authorization": f"Bearer {key}", "Accept": "application/json"}
    sub: Dict[str, Any] = {}
    bal: Dict[str, Any] = {}
    with httpx.Client(timeout=8.0) as client:
        try:
            r = client.get("https://nano-gpt.com/api/subscription/v1/usage", headers=headers)
            if r.status_code == 200:
                sub = r.json() or {}
        except Exception as exc:
            logger.debug("NanoGPT subscription usage fetch failed: %s", exc)
        try:
            r2 = client.post("https://nano-gpt.com/api/check-balance", headers=headers)
            if r2.status_code == 200:
                bal = r2.json() or {}
        except Exception as exc:
            logger.debug("NanoGPT balance fetch failed: %s", exc)

    if not sub and not bal:
        return {"quotaSource": "error", "quotaError": "Could not reach NanoGPT API", "windows": [], "details": []}

    from datetime import UTC, datetime

    def _ms_iso(ms: Any) -> Optional[str]:
        if isinstance(ms, (int, float)) and ms > 0:
            return datetime.fromtimestamp(float(ms) / 1000.0, tz=UTC).isoformat()
        return None

    windows: List[Dict[str, Any]] = []
    details: List[str] = []
    active_sub = bool(sub.get("active"))
    plan = "Subscription" if active_sub else "Pay-as-you-go"

    for key_name, label, unit, scope in (
        ("dailyInputTokens", "Daily input tokens", "tokens", "account"),
        ("weeklyInputTokens", "Weekly input tokens", "tokens", "account"),
        ("dailyImages", "Daily images", "images", "model"),
    ):
        bucket = sub.get(key_name)
        if not isinstance(bucket, dict):
            continue
        used = float(bucket.get("used") or 0)
        remaining = float(bucket.get("remaining") or 0)
        total = used + remaining
        pct = bucket.get("percentUsed")
        used_pct = round(float(pct) * 100.0, 1) if isinstance(pct, (int, float)) else (
            round(used / total * 100.0, 1) if total > 0 else 0.0
        )
        detail = (
            f"{_fmt_tok_short(used)} / {_fmt_tok_short(total)} {unit}"
            if unit == "tokens"
            else f"{int(used)} / {int(total)} {unit}"
        )
        windows.append({
            "label": label,
            "usedPercent": max(0.0, min(100.0, used_pct)),
            "remainingPercent": max(0.0, min(100.0, round(100.0 - used_pct, 1))),
            "resetsAt": _ms_iso(bucket.get("resetAt")),
            "detail": detail,
            "disabled": False,
            "scope": scope,
        })

    credits_obj: Optional[Dict[str, Any]] = None
    if "usd_balance" in bal:
        try:
            usd_bal = float(bal.get("usd_balance") or 0.0)
            credits_obj = {"balanceUsd": round(usd_bal, 2)}
            details.append(f"PAYG balance: ${usd_bal:.2f}")
        except (TypeError, ValueError):
            pass
    period_end = (sub.get("period") or {}).get("currentPeriodEnd")
    if active_sub and isinstance(period_end, str) and period_end:
        details.append(f"Renews {period_end[:10]}")

    return {
        "quotaSource": "live",
        "quotaFetchedAt": time.time(),
        "plan": plan,
        "windows": windows,
        "details": details,
        "credits": credits_obj,
    }


def _fetch_abliteration_quota(cfg: Dict[str, Any]) -> Dict[str, Any]:
    key = _resolve_config_secret(cfg, "abliteration", "ABLITERATION_API_KEY")
    if not key:
        return {"quotaSource": "local", "plan": "API key", "windows": [], "details": []}
    try:
        with httpx.Client(timeout=8.0) as client:
            r = client.get(
                "https://api.abliteration.ai/v1/credits",
                headers={"Authorization": f"Bearer {key}", "Accept": "application/json"},
            )
            r.raise_for_status()
            data = (r.json() or {}).get("data") or {}
    except Exception as exc:
        logger.debug("Abliteration credits fetch failed: %s", exc)
        return {"quotaSource": "error", "quotaError": "Could not reach Abliteration API", "windows": [], "details": []}

    total = float(data.get("total_credits") or 0.0)
    used = float(data.get("total_usage") or 0.0)
    rem = max(0.0, total - used)
    used_pct = round(min(100.0, (used / total) * 100.0), 1) if total > 0 else 0.0
    windows = [{
        "label": "Credit balance",
        "usedPercent": used_pct,
        "remainingPercent": round(max(0.0, 100.0 - used_pct), 1),
        "resetsAt": None,
        "detail": f"${rem:.2f} remaining of ${total:.2f}",
        "disabled": False,
        "scope": "account",
    }]
    return {
        "quotaSource": "live",
        "quotaFetchedAt": time.time(),
        "plan": "Credits",
        "windows": windows,
        "details": [f"Used ${used:.2f} of ${total:.2f}"],
        "credits": {"balanceUsd": round(rem, 2), "totalUsd": round(total, 2), "usedUsd": round(used, 2)},
    }


def _normalize_hermes_snapshot(slug: str, snapshot: Any) -> Dict[str, Any]:
    if snapshot is None:
        return {"quotaSource": "error", "quotaError": "Quota unavailable", "windows": [], "details": []}
    if getattr(snapshot, "unavailable_reason", None):
        return {
            "quotaSource": "error",
            "quotaError": str(snapshot.unavailable_reason),
            "plan": snapshot.plan,
            "windows": [],
            "details": list(snapshot.details or ()),
        }

    windows: List[Dict[str, Any]] = []
    details: List[str] = list(snapshot.details or ())
    plan: Optional[str] = snapshot.plan
    credits_obj: Optional[Dict[str, Any]] = None
    raw = snapshot.raw if isinstance(getattr(snapshot, "raw", None), dict) else {}

    if slug.startswith("antigravity-acp"):
        plan = plan or "Subscription"
        groups = ((raw.get("command") or {}).get("data") or {}).get("groups")
        if isinstance(groups, list) and groups:
            for g in groups:
                gname = str(g.get("name") or "").strip()
                for b in g.get("buckets") or []:
                    rem_frac = b.get("remaining_fraction")
                    if not isinstance(rem_frac, (int, float)):
                        continue
                    used_pct = round(max(0.0, min(100.0, (1.0 - float(rem_frac)) * 100.0)), 1)
                    win_kind = str(b.get("window") or "").strip().lower()
                    label = "Weekly" if win_kind == "weekly" else ("5-hour" if win_kind == "5h" else str(b.get("name") or "Limit"))
                    disabled = bool(b.get("disabled"))
                    detail = None
                    if disabled:
                        detail = "Paused while weekly limit is reached"
                    elif used_pct >= 100.0:
                        detail = "Limit reached"
                    windows.append({
                        "group": gname or None,
                        "label": label,
                        "usedPercent": used_pct,
                        "remainingPercent": round(max(0.0, 100.0 - used_pct), 1),
                        "resetsAt": b.get("reset_time") or None,
                        "detail": detail,
                        "disabled": disabled,
                        "scope": "account",
                    })
    if not windows:
        label_renames = {
            "Current session": "5-hour session",
            "Current week": "Weekly",
            "Session": "5-hour session",
        }
        for w in snapshot.windows or ():
            if w.used_percent is None:
                continue
            used_pct = round(max(0.0, min(100.0, float(w.used_percent))), 1)
            windows.append({
                "label": label_renames.get(w.label, w.label),
                "usedPercent": used_pct,
                "remainingPercent": round(max(0.0, 100.0 - used_pct), 1),
                "resetsAt": w.reset_at.isoformat() if w.reset_at else None,
                "detail": w.detail,
                "disabled": False,
                "scope": w.scope or "account",
            })

    if slug == "anthropic" and not plan:
        plan = "Claude OAuth" if snapshot.source == "oauth_usage_api" else None
    elif slug == "openai-codex":
        banked = ((raw.get("rate_limit_reset_credits") or {}).get("available_count"))
        c_raw = raw.get("credits") or {}
        if isinstance(banked, (int, float)) and int(banked) > 0:
            credits_obj = {"bankedResets": int(banked)}
            details = [f"{int(banked)} banked reset{'s' if int(banked) != 1 else ''} available"]
        if c_raw.get("has_credits"):
            credits_obj = credits_obj or {}
            if c_raw.get("unlimited"):
                credits_obj["unlimited"] = True
            else:
                try:
                    credits_obj["balanceUsd"] = round(float(c_raw.get("balance") or 0), 2)
                except (TypeError, ValueError):
                    pass

    fetched_ts = snapshot.fetched_at.timestamp() if getattr(snapshot, "fetched_at", None) else time.time()
    return {
        "quotaSource": "live",
        "quotaFetchedAt": fetched_ts,
        "plan": plan,
        "windows": windows,
        "details": details,
        "credits": credits_obj,
    }


_PROVIDER_DISCOVERY_TTL_S = 60.0
_provider_discovery_cache: Dict[str, Any] = {"fetchedAt": 0.0, "value": None}
_provider_discovery_lock = asyncio.Lock()

_provider_quota_cache: Dict[str, Dict[str, Any]] = {}
_provider_quota_locks: Dict[str, asyncio.Lock] = {}
_AGY_USAGE_SEM = asyncio.Semaphore(2)
_MIN_FORCE_REFRESH_INTERVAL_S = 8.0
_STALE_GOOD_FALLBACK_S = 1800.0


def _discover_configured_providers() -> tuple[List[Dict[str, Any]], str, str, Dict[str, Any]]:
    _load_hermes_dotenv_once()
    from hermes_cli import config as hconfig
    from hermes_cli import inventory

    cfg = hconfig.load_config()
    ctx = inventory.load_picker_context()
    payload = inventory.build_models_payload(
        ctx,
        explicit_only=True,
        non_blocking_catalogs=True,
        probe_custom_providers=False,
    )
    rows: List[Dict[str, Any]] = []
    for p in payload.get("providers") or []:
        slug = _canonical_provider_slug(p.get("slug"))
        rows.append({
            "slug": slug,
            "rawSlug": str(p.get("slug") or slug),
            "authenticated": p.get("authenticated") is not False,
            "isCurrent": bool(p.get("is_current")),
            "modelCount": int(p.get("total_models") or len(p.get("models") or [])),
        })
    return rows, _canonical_provider_slug(payload.get("provider")), str(payload.get("model") or ""), cfg


async def _discover_configured_providers_cached(force: bool = False) -> tuple[List[Dict[str, Any]], str, str, Dict[str, Any]]:
    now = time.time()
    cached = _provider_discovery_cache.get("value")
    if not force and cached is not None and (now - float(_provider_discovery_cache.get("fetchedAt") or 0)) < _PROVIDER_DISCOVERY_TTL_S:
        return cached
    async with _provider_discovery_lock:
        now = time.time()
        cached = _provider_discovery_cache.get("value")
        if not force and cached is not None and (now - float(_provider_discovery_cache.get("fetchedAt") or 0)) < _PROVIDER_DISCOVERY_TTL_S:
            return cached
        val = await asyncio.to_thread(_discover_configured_providers)
        _provider_discovery_cache["value"] = val
        _provider_discovery_cache["fetchedAt"] = time.time()
        return val


def _snapshot_model_quota_cached(model_id: Optional[str]) -> Optional[Dict[str, Any]]:
    """Fast non-blocking lookup of a provider's latest cached quota snapshot (no I/O)."""
    cached_disc = _provider_discovery_cache.get("value")
    rows = cached_disc[0] if cached_disc else (_usage_quota_cache.get("providers") or [])
    if not rows:
        return None
    slug, short = _resolve_quota_provider_slug(model_id, rows)
    if not slug:
        return None
    entry = _provider_quota_cache.get(slug)
    prov = (entry or {}).get("lastGood") or (entry or {}).get("data")
    if not prov or prov.get("quotaSource") != "live":
        return None
    rem5h, rem7d = _extract_quota_pair(prov.get("windows") or [], short)
    if rem5h is None and rem7d is None:
        return None
    return {"provider": slug, "rem5h": rem5h, "rem7d": rem7d}


def _fetch_single_provider_quota(
    row: Dict[str, Any],
    cfg: Dict[str, Any],
    *,
    force_refresh: bool = False,
) -> tuple[Dict[str, Any], Optional[str]]:
    """Fetch one provider's quota; returns (result_dict, error_kind_or_None)."""
    slug = row["slug"]
    raw_slug = row.get("rawSlug") or slug
    if not row.get("authenticated", True):
        return {**row, "quotaSource": "local", "plan": None, "windows": [], "details": [], "credits": None}, None
    if slug == "nanogpt":
        res = _fetch_nanogpt_quota(cfg)
        return {**row, **res}, ("error" if res.get("quotaSource") == "error" else None)
    if slug == "abliteration":
        res = _fetch_abliteration_quota(cfg)
        return {**row, **res}, ("error" if res.get("quotaSource") == "error" else None)
    try:
        from agent.account_usage import fetch_account_usage
        from agent.account_usage_cache import has_account_usage

        if has_account_usage(raw_slug):
            # When forcing a single-provider refresh for Antigravity ACP plugins, bypass the
            # plugin's 60s in-process cache so end-of-turn quota deltas see the real burn.
            if force_refresh and slug.startswith("antigravity-acp"):
                try:
                    from providers import get_provider_profile

                    profile = get_provider_profile(raw_slug)
                    if profile is not None and hasattr(profile, "fetch_account_usage"):
                        snap = profile.fetch_account_usage(force_refresh=True)
                        norm = _normalize_hermes_snapshot(slug, snap)
                        return {**row, **norm}, ("error" if norm.get("quotaSource") == "error" else None)
                except Exception as exc:
                    logger.debug("Direct force_refresh usage failed for %s: %s", slug, exc)

            captured_err: List[BaseException] = []
            snap = fetch_account_usage(raw_slug, on_error=captured_err.append)
            if snap is None and captured_err:
                exc = captured_err[-1]
                err_txt = str(exc)
                err_kind = "429" if ("429" in err_txt or getattr(getattr(exc, "response", None), "status_code", None) == 429) else "error"
                return {**row, "quotaSource": "error", "quotaError": f"Quota temporarily unavailable ({type(exc).__name__})", "windows": [], "details": []}, err_kind
            norm = _normalize_hermes_snapshot(slug, snap)
            return {**row, **norm}, ("error" if norm.get("quotaSource") == "error" else None)
    except Exception as exc:
        logger.debug("Hermes usage fetch failed for %s: %s", slug, exc)
        err_kind = "429" if "429" in str(exc) else "error"
        return {**row, "quotaSource": "error", "quotaError": str(exc), "windows": [], "details": []}, err_kind

    plan = "OAuth" if "oauth" in slug else None
    return {**row, "quotaSource": "local", "plan": plan, "windows": [], "details": [], "credits": None}, None


async def _get_single_provider_quota(
    row: Dict[str, Any],
    cfg: Dict[str, Any],
    *,
    force_refresh: bool = False,
) -> Dict[str, Any]:
    """Fetch or return cached quota for ONE provider with per-provider locking and 429/error backoff."""
    slug = row["slug"]
    lock = _provider_quota_locks.setdefault(slug, asyncio.Lock())

    def _cached_view(entry: Dict[str, Any]) -> Dict[str, Any]:
        # Refresh metadata fields (isCurrent, modelCount, authenticated) from current row
        base = entry.get("lastGood") if (
            entry.get("data", {}).get("quotaSource") == "error"
            and entry.get("lastGood")
            and (time.time() - float(entry.get("lastGoodAt") or 0)) < _STALE_GOOD_FALLBACK_S
        ) else entry.get("data")
        return {**base, "isCurrent": row.get("isCurrent"), "modelCount": row.get("modelCount"), "authenticated": row.get("authenticated")}

    now = time.time()
    entry = _provider_quota_cache.get(slug)
    if entry is not None:
        age = now - float(entry.get("fetchedAt") or 0)
        cooldown_until = float(entry.get("cooldownUntil") or 0)
        if now < cooldown_until:
            return _cached_view(entry)
        if not force_refresh and age < _USAGE_CACHE_TTL_S:
            return _cached_view(entry)
        if force_refresh and age < _MIN_FORCE_REFRESH_INTERVAL_S:
            return _cached_view(entry)

    async with lock:
        now = time.time()
        entry = _provider_quota_cache.get(slug)
        if entry is not None:
            age = now - float(entry.get("fetchedAt") or 0)
            cooldown_until = float(entry.get("cooldownUntil") or 0)
            if now < cooldown_until:
                return _cached_view(entry)
            if not force_refresh and age < _USAGE_CACHE_TTL_S:
                return _cached_view(entry)
            if force_refresh and age < _MIN_FORCE_REFRESH_INTERVAL_S:
                return _cached_view(entry)

        async def _invoke() -> tuple[Dict[str, Any], Optional[str]]:
            try:
                return await asyncio.wait_for(
                    asyncio.to_thread(_fetch_single_provider_quota, row, cfg, force_refresh=force_refresh),
                    timeout=14.0,
                )
            except asyncio.TimeoutError:
                return {**row, "quotaSource": "error", "quotaError": "Timed out fetching quota", "windows": [], "details": []}, "timeout"
            except Exception as exc:
                return {**row, "quotaSource": "error", "quotaError": str(exc), "windows": [], "details": []}, "error"

        if slug.startswith("antigravity-acp"):
            async with _AGY_USAGE_SEM:
                data, err_kind = await _invoke()
        else:
            data, err_kind = await _invoke()

        finished = time.time()
        prev_good = (entry or {}).get("lastGood")
        prev_good_at = float((entry or {}).get("lastGoodAt") or 0)
        if err_kind:
            fail_count = int((entry or {}).get("failCount") or 0) + 1
            base_cd = 120.0 if err_kind == "429" else 45.0
            cooldown = min(600.0, base_cd * (2 ** min(fail_count - 1, 3)))
            new_entry = {
                "data": data,
                "fetchedAt": finished,
                "failCount": fail_count,
                "cooldownUntil": finished + cooldown,
                "lastGood": prev_good,
                "lastGoodAt": prev_good_at,
            }
        else:
            is_live = data.get("quotaSource") == "live"
            new_entry = {
                "data": data,
                "fetchedAt": finished,
                "failCount": 0,
                "cooldownUntil": 0.0,
                "lastGood": data if is_live else prev_good,
                "lastGoodAt": finished if is_live else prev_good_at,
            }
        _provider_quota_cache[slug] = new_entry
        result_view = _cached_view(new_entry)

        # Keep aggregate cache entry in sync when we refresh a single provider
        if _usage_quota_cache.get("providers"):
            _usage_quota_cache["providers"] = [
                result_view if p.get("slug") == slug else p
                for p in _usage_quota_cache["providers"]
            ]
        return result_view


async def _get_live_provider_quotas(force_refresh: bool = False) -> Dict[str, Any]:
    now = time.time()
    if (
        not force_refresh
        and _usage_quota_cache["providers"] is not None
        and (now - float(_usage_quota_cache["fetchedAt"])) < _USAGE_CACHE_TTL_S
    ):
        return _usage_quota_cache

    async with _usage_quota_lock:
        now = time.time()
        if (
            not force_refresh
            and _usage_quota_cache["providers"] is not None
            and (now - float(_usage_quota_cache["fetchedAt"])) < _USAGE_CACHE_TTL_S
        ):
            return _usage_quota_cache

        rows, default_prov, default_model, cfg = await _discover_configured_providers_cached(force=force_refresh)
        fetched = await asyncio.gather(
            *(_get_single_provider_quota(r, cfg, force_refresh=force_refresh) for r in rows)
        )
        _usage_quota_cache["fetchedAt"] = time.time()
        _usage_quota_cache["providers"] = list(fetched)
        _usage_quota_cache["defaultProvider"] = default_prov
        _usage_quota_cache["defaultModel"] = default_model
        return _usage_quota_cache


def _query_hermes_usage_db(days: int) -> Dict[str, Any]:
    from datetime import datetime
    from zoneinfo import ZoneInfo

    tz = ZoneInfo(os.environ.get("TZ") or "UTC")
    now = time.time()
    since = now - days * 86400 if days > 0 else 0.0

    by_provider: Dict[str, Dict[str, Any]] = {}
    by_model: Dict[tuple[str, str], Dict[str, Any]] = {}
    daily_map: Dict[str, Dict[str, Any]] = {}
    all_sessions: set[str] = set()
    prov_sessions: Dict[str, set[str]] = {}
    model_sessions: Dict[tuple[str, str], set[str]] = {}

    if not STATE_DB.exists():
        return {"byProvider": {}, "models": [], "daily": [], "totalSessions": 0}

    conn = _open_state_db()
    try:
        rows = conn.execute(
            """
            SELECT session_id, model, billing_provider, api_call_count,
                   input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
                   reasoning_tokens, estimated_cost_usd, actual_cost_usd, first_seen, last_seen
            FROM session_model_usage
            WHERE COALESCE(last_seen, first_seen, 0) >= ?
            """,
            (since,),
        ).fetchall()
    finally:
        conn.close()

    for r in rows:
        sid = str(r["session_id"] or "")
        model = str(r["model"] or "unknown").strip()
        prov = _canonical_provider_slug(r["billing_provider"], model)
        calls = int(r["api_call_count"] or 0)
        inp = int(r["input_tokens"] or 0)
        outp = int(r["output_tokens"] or 0)
        cr = int(r["cache_read_tokens"] or 0)
        cw = int(r["cache_write_tokens"] or 0)
        rsn = int(r["reasoning_tokens"] or 0)
        tot = inp + outp + cr + cw
        cost = float(r["actual_cost_usd"] or 0) or float(r["estimated_cost_usd"] or 0)
        ts = float(r["last_seen"] or r["first_seen"] or 0)

        if sid:
            all_sessions.add(sid)
            prov_sessions.setdefault(prov, set()).add(sid)
            model_sessions.setdefault((prov, model), set()).add(sid)

        p = by_provider.setdefault(prov, {
            "sessions": 0,
            "calls": 0,
            "inputTokens": 0,
            "outputTokens": 0,
            "cacheReadTokens": 0,
            "cacheWriteTokens": 0,
            "reasoningTokens": 0,
            "totalTokens": 0,
            "estimatedCostUsd": 0.0,
            "lastSeen": 0.0,
            "_models": {},
        })
        p["calls"] += calls
        p["inputTokens"] += inp
        p["outputTokens"] += outp
        p["cacheReadTokens"] += cr
        p["cacheWriteTokens"] += cw
        p["reasoningTokens"] += rsn
        p["totalTokens"] += tot
        p["estimatedCostUsd"] += cost
        if ts > p["lastSeen"]:
            p["lastSeen"] = ts

        pm = p["_models"].setdefault(model, {"model": model, "calls": 0, "totalTokens": 0, "outputTokens": 0, "estimatedCostUsd": 0.0})
        pm["calls"] += calls
        pm["totalTokens"] += tot
        pm["outputTokens"] += outp
        pm["estimatedCostUsd"] += cost

        mk = (prov, model)
        m = by_model.setdefault(mk, {
            "model": model,
            "provider": prov,
            "providerName": _provider_display_info(prov)["name"],
            "sessions": 0,
            "calls": 0,
            "inputTokens": 0,
            "outputTokens": 0,
            "cacheReadTokens": 0,
            "cacheWriteTokens": 0,
            "reasoningTokens": 0,
            "totalTokens": 0,
            "estimatedCostUsd": 0.0,
            "lastSeen": 0.0,
        })
        m["calls"] += calls
        m["inputTokens"] += inp
        m["outputTokens"] += outp
        m["cacheReadTokens"] += cr
        m["cacheWriteTokens"] += cw
        m["reasoningTokens"] += rsn
        m["totalTokens"] += tot
        m["estimatedCostUsd"] += cost
        if ts > m["lastSeen"]:
            m["lastSeen"] = ts

        if ts > 0:
            day_key = datetime.fromtimestamp(ts, tz).strftime("%Y-%m-%d")
            drow = daily_map.setdefault(day_key, {"date": day_key, "totalTokens": 0, "calls": 0, "byProvider": {}})
            drow["totalTokens"] += tot
            drow["calls"] += calls
            drow["byProvider"][prov] = drow["byProvider"].get(prov, 0) + tot

    for prov, p in by_provider.items():
        p["sessions"] = len(prov_sessions.get(prov, set()))
        p["estimatedCostUsd"] = round(p["estimatedCostUsd"], 2)
        p["lastSeen"] = p["lastSeen"] or None
        prompt_all = p["inputTokens"] + p["cacheReadTokens"] + p["cacheWriteTokens"]
        p["cacheHitRate"] = round(100.0 * p["cacheReadTokens"] / prompt_all, 1) if prompt_all > 0 else 0.0
        top = sorted(p.pop("_models").values(), key=lambda x: (-x["totalTokens"], -x["calls"]))[:5]
        for t in top:
            t["estimatedCostUsd"] = round(t["estimatedCostUsd"], 2)
        p["topModels"] = top

    models_list: List[Dict[str, Any]] = []
    for mk, m in by_model.items():
        m["sessions"] = len(model_sessions.get(mk, set()))
        m["estimatedCostUsd"] = round(m["estimatedCostUsd"], 2)
        m["lastSeen"] = m["lastSeen"] or None
        prompt_all = m["inputTokens"] + m["cacheReadTokens"] + m["cacheWriteTokens"]
        m["cacheHitRate"] = round(100.0 * m["cacheReadTokens"] / prompt_all, 1) if prompt_all > 0 else 0.0
        models_list.append(m)
    models_list.sort(key=lambda x: (-x["totalTokens"], -x["calls"]))

    daily_list = [daily_map[k] for k in sorted(daily_map)]
    return {
        "byProvider": by_provider,
        "models": models_list,
        "daily": daily_list,
        "totalSessions": len(all_sessions),
    }


def _provider_status(p: Dict[str, Any]) -> str:
    if not p.get("authenticated", True):
        return "unavailable"
    if p.get("quotaSource") == "error":
        return "unavailable"
    windows = p.get("windows") or []
    if not windows:
        return "tracked"
    active_wins = [w for w in windows if not w.get("disabled")]
    if not active_wins:
        active_wins = windows
    account_wins = [w for w in active_wins if w.get("scope", "account") == "account"] or active_wins
    max_used = max((float(w.get("usedPercent") or 0.0) for w in account_wins), default=0.0)
    if max_used >= 100.0:
        return "limited"
    if max_used >= 80.0:
        return "warning"
    return "ready"


@app.get("/api/usage")
async def get_usage(
    days: int = Query(7, ge=0, le=3650),
    refresh: int = Query(0, ge=0, le=1),
) -> Dict[str, Any]:
    """Live provider quota limits + Hermes token/call/cost telemetry."""
    quota_data, db_data = await asyncio.gather(
        _get_live_provider_quotas(force_refresh=bool(refresh)),
        asyncio.to_thread(_query_hermes_usage_db, days),
    )

    configured_map: Dict[str, Dict[str, Any]] = {}
    for p in quota_data.get("providers") or []:
        configured_map[p["slug"]] = dict(p)

    db_by_prov: Dict[str, Dict[str, Any]] = db_data["byProvider"]
    empty_usage = {
        "sessions": 0,
        "calls": 0,
        "inputTokens": 0,
        "outputTokens": 0,
        "cacheReadTokens": 0,
        "cacheWriteTokens": 0,
        "reasoningTokens": 0,
        "totalTokens": 0,
        "cacheHitRate": 0.0,
        "estimatedCostUsd": 0.0,
        "lastSeen": None,
        "topModels": [],
    }

    providers_out: List[Dict[str, Any]] = []
    seen_slugs: set[str] = set()
    for slug, p in configured_map.items():
        seen_slugs.add(slug)
        info = _provider_display_info(slug)
        usage = db_by_prov.get(slug) or dict(empty_usage)
        status = _provider_status(p)
        providers_out.append({
            "slug": slug,
            "name": info["name"],
            "logoKey": info["logoKey"],
            "authenticated": bool(p.get("authenticated", True)),
            "configured": True,
            "isCurrent": bool(p.get("isCurrent")),
            "modelCount": int(p.get("modelCount") or 0),
            "plan": p.get("plan"),
            "status": status,
            "quotaSource": p.get("quotaSource", "local"),
            "quotaFetchedAt": p.get("quotaFetchedAt"),
            "quotaError": p.get("quotaError"),
            "windows": p.get("windows") or [],
            "details": p.get("details") or [],
            "credits": p.get("credits"),
            "usage": usage,
        })

    # Include any historical providers from state.db that have activity in the chosen window
    for slug, usage in db_by_prov.items():
        if slug in seen_slugs or slug in ("other", "custom"):
            continue
        if usage.get("totalTokens", 0) <= 0 and usage.get("calls", 0) <= 0:
            continue
        info = _provider_display_info(slug)
        providers_out.append({
            "slug": slug,
            "name": info["name"],
            "logoKey": info["logoKey"],
            "authenticated": False,
            "configured": False,
            "isCurrent": False,
            "modelCount": 0,
            "plan": None,
            "status": "tracked",
            "quotaSource": "local",
            "quotaFetchedAt": None,
            "quotaError": None,
            "windows": [],
            "details": [],
            "credits": None,
            "usage": usage,
        })

    # Order: configured with live quota first (current first), then configured tracked, then historical
    providers_out.sort(
        key=lambda x: (
            0 if x["configured"] else 1,
            0 if x["quotaSource"] == "live" else 1,
            0 if x["isCurrent"] else 1,
            -(x["usage"]["totalTokens"] or 0),
            x["name"],
        )
    )

    # Summary totals across all DB rows in the chosen window (including custom/other)
    tot_in = sum(u["inputTokens"] for u in db_by_prov.values())
    tot_out = sum(u["outputTokens"] for u in db_by_prov.values())
    tot_cr = sum(u["cacheReadTokens"] for u in db_by_prov.values())
    tot_cw = sum(u["cacheWriteTokens"] for u in db_by_prov.values())
    tot_rsn = sum(u["reasoningTokens"] for u in db_by_prov.values())
    tot_all = tot_in + tot_out + tot_cr + tot_cw
    tot_calls = sum(u["calls"] for u in db_by_prov.values())
    tot_cost = round(sum(u["estimatedCostUsd"] for u in db_by_prov.values()), 2)
    prompt_all = tot_in + tot_cr + tot_cw
    cache_hit = round(100.0 * tot_cr / prompt_all, 1) if prompt_all > 0 else 0.0

    return {
        "fetchedAt": quota_data.get("fetchedAt") or time.time(),
        "rangeDays": days,
        "defaultProvider": quota_data.get("defaultProvider") or "",
        "defaultModel": quota_data.get("defaultModel") or "",
        "summary": {
            "totalTokens": tot_all,
            "inputTokens": tot_in,
            "outputTokens": tot_out,
            "cacheReadTokens": tot_cr,
            "cacheWriteTokens": tot_cw,
            "reasoningTokens": tot_rsn,
            "cacheHitRate": cache_hit,
            "apiCalls": tot_calls,
            "sessions": db_data["totalSessions"],
            "estimatedCostUsd": tot_cost,
            "configuredProviders": sum(1 for p in providers_out if p["configured"]),
            "liveQuotaProviders": sum(1 for p in providers_out if p["quotaSource"] == "live"),
            "limitedProviders": sum(1 for p in providers_out if p["status"] == "limited"),
        },
        "providers": providers_out,
        "daily": db_data["daily"],
        "models": db_data["models"],
    }


# ---------------------------------------------------------------------------
# Routines (Hermes Cron Jobs)
# ---------------------------------------------------------------------------

@app.get("/api/routines")
async def get_routines() -> Dict[str, Any]:
    if not CRON_JOBS_PATH.exists():
        return {"routines": []}
    try:
        raw = json.loads(CRON_JOBS_PATH.read_text())
        jobs = raw.get("jobs", []) if isinstance(raw, dict) else raw
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Failed reading routines: {exc}")

    routines = []
    for j in jobs:
        if not isinstance(j, dict):
            continue
        routines.append(
            {
                "id": j.get("id"),
                "name": j.get("name") or j.get("id"),
                "prompt": j.get("prompt") or "",
                "schedule": j.get("schedule_display") or str(j.get("schedule") or ""),
                "enabled": bool(j.get("enabled")),
                "state": j.get("state") or ("scheduled" if j.get("enabled") else "paused"),
                "nextRunAt": j.get("next_run_at"),
                "lastRunAt": j.get("last_run_at"),
                "lastStatus": j.get("last_status"),
                "lastError": j.get("last_error"),
                "model": j.get("model"),
                "deliver": j.get("deliver"),
            }
        )
    # Active/scheduled first, then completed/paused
    routines.sort(key=lambda r: (0 if r["enabled"] else 1, str(r.get("nextRunAt") or "z")))
    return {"routines": routines}


async def _run_hermes_cron(*args: str) -> Dict[str, Any]:
    res = await asyncio.to_thread(
        subprocess.run,
        ["hermes", "cron", *args],
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    if res.returncode != 0:
        raise HTTPException(status_code=400, detail=(res.stderr or res.stdout or "Cron command failed").strip())
    return {"ok": True, "output": res.stdout.strip()}


@app.post("/api/routines/{job_id}/pause")
async def pause_routine(job_id: str) -> Dict[str, Any]:
    return await _run_hermes_cron("pause", job_id)


@app.post("/api/routines/{job_id}/resume")
async def resume_routine(job_id: str) -> Dict[str, Any]:
    return await _run_hermes_cron("resume", job_id)


@app.post("/api/routines/{job_id}/run")
async def run_routine_now(job_id: str) -> Dict[str, Any]:
    return await _run_hermes_cron("run", job_id)


# ---------------------------------------------------------------------------
# Memory (Hindsight API on :9177)
# ---------------------------------------------------------------------------

@app.get("/api/memories")
async def get_memories(q: str = Query(""), limit: int = Query(30, ge=1, le=100)) -> Dict[str, Any]:
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            stats_resp = await client.get(f"{HINDSIGHT_BASE}/v1/default/banks/hermes/stats")
            stats = stats_resp.json() if stats_resp.status_code == 200 else {}
            if q.strip():
                r = await client.post(
                    f"{HINDSIGHT_BASE}/v1/default/banks/hermes/memories/recall",
                    json={"query": q.strip(), "max_tokens": 2048},
                )
                data = r.json() if r.status_code == 200 else {}
                items = data.get("results") or data.get("memories") or []
            else:
                r = await client.get(
                    f"{HINDSIGHT_BASE}/v1/default/banks/hermes/memories/list",
                    params={"limit": limit},
                )
                data = r.json() if r.status_code == 200 else {}
                items = data.get("items") or data.get("memories") or data.get("results") or []
        return {"stats": stats, "memories": items[:limit]}
    except Exception as exc:
        logger.warning("Hindsight fetch failed: %s", exc)
        return {"stats": {}, "memories": [], "error": str(exc)}


# ---------------------------------------------------------------------------
# Bots Section (Real Hermes Native Bot Mode Profiles)
# ---------------------------------------------------------------------------

def _ensure_ui_bot_record(meta: Dict[str, Any], bot_id: str) -> Dict[str, Any]:
    for b in meta.get("bots", []):
        if b.get("id") == bot_id:
            return b
    rec: Dict[str, Any] = {"id": bot_id}
    meta.setdefault("bots", []).append(rec)
    return rec


def _find_native_bot(meta: Dict[str, Any], bot_id: str) -> Dict[str, Any]:
    want = (bot_id or "").strip().lower()
    for b in _discover_native_bots(meta):
        if str(b.get("id") or "").lower() == want or str(b.get("profile") or "").lower() == want:
            return b
    raise HTTPException(status_code=404, detail=f"Hermes profile bot not found: {bot_id}")


@app.get("/api/bots")
async def get_bots() -> Dict[str, Any]:
    meta = _load_meta()
    bots = _discover_native_bots(meta)
    return {"bots": bots}


class AddBotBody(BaseModel):
    name: str
    role: str = "Hermes Bot"
    color: str = "#6366f1"
    description: str = ""
    profile: Optional[str] = None
    systemPrompt: str = ""
    contextMode: str = "rolling"
    includeRoutines: bool = False


@app.post("/api/bots")
async def add_bot(body: AddBotBody) -> Dict[str, Any]:
    """Create a real Hermes Bot Mode profile (`~/.hermes/profiles/<slug>`) served by the multiplexed gateway."""
    slug = re.sub(r"[^a-z0-9_-]+", "-", (body.profile or body.name).strip().lower()).strip("-_")
    if not slug or slug in ("default", "hermes", "jord"):
        raise HTTPException(status_code=400, detail="Choose a unique alphanumeric profile name")
    prof_home = _profile_home(slug)
    desc = (body.description or body.role or "Hermes Bot").strip()
    if not prof_home.is_dir():
        hermes_bin = os.environ.get("JORD_HERMES", "hermes")
        proc = await asyncio.to_thread(
            subprocess.run,
            [hermes_bin, "profile", "create", slug, "--clone", "--no-alias", "--description", desc],
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )
        if proc.returncode != 0:
            raise HTTPException(
                status_code=500,
                detail=(proc.stderr or proc.stdout or f"hermes profile create failed ({proc.returncode})")[:400],
            )
    # Mark Bot-Mode-managed in profile.yaml (`ui_meta.hermes-bots`)
    pyaml = _read_profile_yaml(prof_home)
    pyaml["display_name"] = body.name.strip()[:40]
    pyaml["description"] = desc[:240]
    ui = pyaml.setdefault("ui_meta", {})
    if not isinstance(ui, dict):
        ui = {}
        pyaml["ui_meta"] = ui
    hb = ui.setdefault("hermes-bots", {})
    if not isinstance(hb, dict):
        hb = {}
        ui["hermes-bots"] = hb
    hb["title"] = body.name.strip()[:40]
    hb["custom"] = True
    _write_profile_yaml(prof_home, pyaml)

    if body.systemPrompt.strip():
        (prof_home / "SOUL.md").write_text(body.systemPrompt.strip() + "\n", encoding="utf-8")

    meta = _load_meta()
    rec = _ensure_ui_bot_record(meta, slug)
    rec["name"] = body.name.strip()[:40]
    rec["role"] = body.role.strip()[:80]
    rec["color"] = body.color
    rec["description"] = desc[:240]
    rec["profile"] = slug
    rec["includeRoutines"] = bool(body.includeRoutines)
    _save_meta(meta)
    return _find_native_bot(meta, slug)


@app.post("/api/bots/{bot_id}/open")
async def open_bot_session(bot_id: str) -> Dict[str, Any]:
    """Open (or mint) this Hermes profile's canonical 'Bot Chat' session and attach its ACP viewer."""
    meta = _load_meta()
    bot = _find_native_bot(meta, bot_id)
    profile = str(bot["profile"])
    sid = await _ensure_native_bot_chat(profile)
    client = acp_pool.get(profile)
    try:
        await client.ensure_session_loaded(sid)
    except Exception as exc:
        logger.warning("Could not attach ACP viewer to %s Bot Chat %s: %s", profile, sid, exc)
    if profile == "default":
        meta["mainSessionId"] = sid
        _save_meta(meta)
    return _build_bot_session_summary(bot, sid)


@app.post("/api/bots/{bot_id}/reset")
async def reset_bot_session(bot_id: str) -> Dict[str, Any]:
    """Archive this profile's current 'Bot Chat' title and mint a fresh canonical 'Bot Chat'."""
    meta = _load_meta()
    bot = _find_native_bot(meta, bot_id)
    profile = str(bot["profile"])
    home = _profile_home(profile)
    old_sid = _native_bot_chat_tip(profile)
    if old_sid:
        try:
            from hermes_state import SessionDB

            db = SessionDB(db_path=home / "state.db")
            try:
                stamp = time.strftime("%Y-%m-%d %H:%M")
                db.set_session_title(old_sid, f"Bot Chat (archived {stamp})")
            finally:
                db.close()
        except Exception as exc:
            logger.warning("Failed to archive old Bot Chat %s for %s: %s", old_sid, profile, exc)
    sid = await _ensure_native_bot_chat(profile)
    client = acp_pool.get(profile)
    try:
        await client.ensure_session_loaded(sid)
    except Exception:
        pass
    if profile == "default":
        meta["mainSessionId"] = sid
        _save_meta(meta)
    return _build_bot_session_summary(bot, sid)


@app.post("/api/bots/{bot_id}/compact")
async def compact_bot_session(bot_id: str) -> Dict[str, Any]:
    """Run native Hermes /compress on this profile's canonical 'Bot Chat'."""
    meta = _load_meta()
    bot = _find_native_bot(meta, bot_id)
    profile = str(bot["profile"])
    sid = _native_bot_chat_tip(profile)
    if not sid:
        raise HTTPException(status_code=400, detail="Bot does not have a Bot Chat yet")
    client = acp_pool.get(profile)
    await client.ensure_session_loaded(sid)
    await client.prompt(sid, [{"type": "text", "text": "/compress"}])
    # Compression may rotate the tip session ID; resolve latest tip
    new_sid = _native_bot_chat_tip(profile) or sid
    return {"ok": True, "session": _build_bot_session_summary(bot, new_sid)}


# ---------------------------------------------------------------------------
# Bot avatars: animated mascot, uploaded image (png/jpg/webp/gif) or emoji
# ---------------------------------------------------------------------------

AVATAR_DIR = HERMES_HOME / "jord-uploads" / "avatars"
_AVATAR_TYPES = {"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif"}


def _find_bot(meta: Dict[str, Any], bot_id: str) -> Dict[str, Any]:
    _find_native_bot(meta, bot_id)
    return _ensure_ui_bot_record(meta, bot_id)


def _drop_avatar_file(bot: Dict[str, Any]) -> None:
    av = bot.get("avatar") or {}
    if av.get("kind") == "image" and av.get("file"):
        try:
            (AVATAR_DIR / Path(av["file"]).name).unlink(missing_ok=True)
        except OSError:
            pass


class PatchBotBody(BaseModel):
    name: Optional[str] = None
    role: Optional[str] = None
    description: Optional[str] = None
    color: Optional[str] = None
    systemPrompt: Optional[str] = None
    contextMode: Optional[str] = None
    autoCompactPct: Optional[int] = None
    includeRoutines: Optional[bool] = None
    defaultModel: Optional[str] = None
    avatar: Optional[Dict[str, Any]] = None


@app.patch("/api/bots/{bot_id}")
async def patch_bot(bot_id: str, body: PatchBotBody) -> Dict[str, Any]:
    meta = _load_meta()
    native = _find_native_bot(meta, bot_id)
    profile = str(native["profile"])
    prof_home = _profile_home(profile)
    ui_rec = _ensure_ui_bot_record(meta, native["id"])

    pyaml_dirty = False
    pyaml = _read_profile_yaml(prof_home)
    if body.name is not None and body.name.strip():
        clean_name = body.name.strip()[:40]
        ui_rec["name"] = clean_name
        pyaml["display_name"] = clean_name
        ui_meta = pyaml.setdefault("ui_meta", {})
        if not isinstance(ui_meta, dict):
            ui_meta = {}
            pyaml["ui_meta"] = ui_meta
        hb = ui_meta.setdefault("hermes-bots", {})
        if not isinstance(hb, dict):
            hb = {}
            ui_meta["hermes-bots"] = hb
        hb["title"] = clean_name
        pyaml_dirty = True
    if body.role is not None:
        ui_rec["role"] = body.role.strip()[:80]
    if body.description is not None:
        clean_desc = body.description.strip()[:240]
        ui_rec["description"] = clean_desc
        pyaml["description"] = clean_desc
        pyaml_dirty = True
    if pyaml_dirty:
        _write_profile_yaml(prof_home, pyaml)

    if body.systemPrompt is not None:
        (prof_home / "SOUL.md").write_text(body.systemPrompt.strip() + "\n", encoding="utf-8")

    if body.color is not None and re.fullmatch(r"#[0-9a-fA-F]{6}", body.color):
        ui_rec["color"] = body.color
    if body.includeRoutines is not None:
        ui_rec["includeRoutines"] = bool(body.includeRoutines)
    if body.avatar is not None:
        kind = str(body.avatar.get("kind") or "default")
        if kind == "emoji":
            value = str(body.avatar.get("value") or "").strip()[:8]
            if not value:
                raise HTTPException(status_code=400, detail="Pick an emoji")
            _drop_avatar_file(ui_rec)
            ui_rec["avatar"] = {"kind": "emoji", "value": value}
        elif kind == "mascot":
            _drop_avatar_file(ui_rec)
            try:
                hue = int(body.avatar.get("hue") or 0) % 360
            except (TypeError, ValueError):
                hue = 0
            skin = str(body.avatar.get("skin") or "")
            ui_rec["avatar"] = {"kind": "mascot", "hue": hue}
            if re.fullmatch(r"#[0-9a-fA-F]{6}", skin):
                ui_rec["avatar"]["skin"] = skin.lower()
        elif kind == "initial":
            _drop_avatar_file(ui_rec)
            ui_rec["avatar"] = {"kind": "initial"}
        elif kind == "default":
            _drop_avatar_file(ui_rec)
            ui_rec.pop("avatar", None)
        else:
            raise HTTPException(status_code=400, detail="Unknown avatar kind")
    _save_meta(meta)
    return _find_native_bot(meta, native["id"])


@app.post("/api/bots/{bot_id}/avatar")
async def upload_bot_avatar(bot_id: str, file: UploadFile = File(...)) -> Dict[str, Any]:
    meta = _load_meta()
    bot = _find_bot(meta, bot_id)
    ext = _AVATAR_TYPES.get((file.content_type or "").lower())
    if not ext:
        raise HTTPException(status_code=415, detail="Use a PNG, JPG, WebP or GIF")
    data = await file.read()
    if len(data) > 8 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Avatar must be under 8 MB")
    AVATAR_DIR.mkdir(parents=True, exist_ok=True)
    safe_id = re.sub(r"[^a-z0-9-]", "", bot_id.lower()) or "bot"
    name = f"{safe_id}-{uuid.uuid4().hex[:10]}.{ext}"
    (AVATAR_DIR / name).write_bytes(data)
    _drop_avatar_file(bot)
    bot["avatar"] = {"kind": "image", "file": name}
    _save_meta(meta)
    return bot


@app.get("/api/avatars/{name}")
async def get_avatar(name: str) -> FileResponse:
    safe = Path(name).name
    target = AVATAR_DIR / safe
    if not re.fullmatch(r"[a-z0-9-]+-[0-9a-f]{10}\.(png|jpg|webp|gif)", safe) or not target.is_file():
        raise HTTPException(status_code=404, detail="Avatar not found")
    return FileResponse(target, headers={"Cache-Control": "public, max-age=31536000, immutable"})


# ---------------------------------------------------------------------------
# Tucked-Away Files & Terminal (inside Jord's menu)
# ---------------------------------------------------------------------------

@app.get("/api/files")
async def list_files(path: str = Query(str(WORKSPACE))) -> Dict[str, Any]:
    target = Path(path).expanduser().resolve()
    if not target.exists() or not target.is_dir():
        raise HTTPException(status_code=404, detail="Directory not found")
    entries = []
    try:
        for child in sorted(target.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower())):
            if child.name.startswith(".") and child.name not in (".hermes",):
                continue
            try:
                st = child.stat()
                entries.append(
                    {
                        "name": child.name,
                        "path": str(child),
                        "isDir": child.is_dir(),
                        "size": st.st_size if child.is_file() else 0,
                        "modifiedAt": st.st_mtime,
                    }
                )
            except OSError:
                continue
    except PermissionError:
        raise HTTPException(status_code=403, detail="Permission denied")
    return {"path": str(target), "parent": str(target.parent), "entries": entries[:200]}


@app.get("/api/files/read")
async def read_file_content(path: str = Query(...)) -> Dict[str, Any]:
    target = Path(path).expanduser().resolve()
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    if target.stat().st_size > 512 * 1024:
        raise HTTPException(status_code=413, detail="File too large to preview (>512 KB)")
    text = target.read_text(encoding="utf-8", errors="replace")
    return {"path": str(target), "name": target.name, "content": text}


class TerminalRunBody(BaseModel):
    command: str
    cwd: str = str(WORKSPACE)


@app.post("/api/terminal/run")
async def run_terminal_command(body: TerminalRunBody) -> Dict[str, Any]:
    cwd = str(Path(body.cwd).expanduser().resolve())
    try:
        proc = await asyncio.create_subprocess_shell(
            body.command,
            cwd=cwd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(), timeout=30.0)
        return {
            "ok": proc.returncode == 0,
            "exitCode": proc.returncode,
            "stdout": stdout_b.decode("utf-8", errors="replace")[:20000],
            "stderr": stderr_b.decode("utf-8", errors="replace")[:10000],
            "cwd": cwd,
        }
    except asyncio.TimeoutError:
        return {"ok": False, "exitCode": -1, "stdout": "", "stderr": "Command timed out (30s)", "cwd": cwd}


if WEB_DIST_DIR.exists():
    app.mount("/", StaticFiles(directory=str(WEB_DIST_DIR), html=True), name="web")
