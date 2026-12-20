"""Live status labels. External models require JORD_NARRATOR_ENHANCED=1.

Produces Grok-Bot-style high-level live activity phrases (and matching MascotMode)
for running Hermes turns without ever blocking the main agent stream:

  Tier 1 (0 ms, $0):
    - Active `todo` tool `in_progress` step (authoritative when present)
    - Sticky browser domain/app context + semantic tool summaries
    - Bold thought-heading extraction + calm Grok-style thinking phrases

  Tier 2 (Decision Gate — OpenRouter `liquid/d1.3-ultra` via `/api/alpha/decisions`):
    - Dedicated OpenRouter API key isolated in
      `~/.hermes/secrets/jord-narrator-openrouter.env` (never falls back to
      `~/.hermes/.env` so per-key usage tracking stays exact)
    - Single forward pass ($0 output tokens) evaluating both `activity` (choice)
      and `needs_custom` (noul predicate)

  Tier 3 (Escalation — NanoGPT `deepseek/deepseek-v4.1-flash`):
    - Async fallback fired ONLY when `d1.3-ultra` picks `needs_custom_label`,
      reports low confidence (< 0.72), flags `needs_custom >= 0.62`, or when
      OpenRouter is temporarily unavailable (e.g. out of credits / network blip).
    - Emits strict compact JSON `{"status": "<2-5 words>", "mood": "..."}`.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import re
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, List, Optional, Tuple
from urllib.parse import urlparse

import httpx

logger = logging.getLogger("jord.narrator")

HERMES_HOME = Path(os.environ.get("HERMES_HOME", str(Path.home()/".hermes")))
OPENROUTER_SECRET_FILE = HERMES_HOME / "secrets" / "jord-narrator-openrouter.env"
HERMES_ENV_FILE = HERMES_HOME / ".env"

OPENROUTER_DECISIONS_URL = "https://openrouter.ai/api/alpha/decisions"
OPENROUTER_DECISION_MODEL = os.environ.get("JORD_NARRATOR_DECISION_MODEL", "liquid/d1.3-ultra")

NANOGPT_CHAT_URL = os.environ.get(
    "JORD_NARRATOR_ESCALATION_URL",
    "https://nano-gpt.com/api/v1/chat/completions",
)
NANOGPT_ESCALATION_MODEL = os.environ.get(
    "JORD_NARRATOR_ESCALATION_MODEL",
    "deepseek/deepseek-v4.1-flash",
)

VALID_MOODS = ("thinking", "search", "execute", "edit", "browse")

# Confidence thresholds for Tier 2 -> Tier 3 escalation (25-way choice + binary noul gate)
DECISION_MIN_CONFIDENCE = 0.58
NEEDS_CUSTOM_THRESHOLD = 0.65

# Rate limiting / smoothing knobs
MIN_CLASSIFY_INTERVAL_S = 6.5
TIER1_HOLD_S = 1.6
SEMANTIC_HOLD_S = 8.0

# Curated Grok-Bot-style activity catalog: key -> (display_label, mascot_mood, criterion)
ACTIVITY_CHOICES: Dict[str, Tuple[str, str, str]] = {
    "thinking_it_through": (
        "Thinking it through",
        "thinking",
        "Reasoning, planning, comparing options, or synthesizing without a specific domain action yet.",
    ),
    "drafting_reply": (
        "Drafting response",
        "edit",
        "Composing the final reply, explanation, or summary for the user.",
    ),
    "browsing_web": (
        "Browsing the web",
        "browse",
        "Navigating websites, clicking elements, reading pages, or taking screenshots in a browser.",
    ),
    "researching_online": (
        "Researching online",
        "search",
        "Running web searches, looking up documentation, or gathering facts from online sources.",
    ),
    "checking_finances": (
        "Checking finances",
        "search",
        "Reviewing bank accounts, balances, transactions, spending, or bills.",
    ),
    "checking_email": (
        "Checking email",
        "browse",
        "Reading, searching, or composing emails (e.g. Proton Mail, Gmail).",
    ),
    "checking_schedule": (
        "Checking schedule",
        "search",
        "Looking up calendar events, reminders, alarms, or upcoming dates.",
    ),
    "messaging_bot": (
        "Messaging a bot",
        "execute",
        "Sending a message to, checking status of, or reading replies from a Grok Bot or teammate agent.",
    ),
    "delegating_task": (
        "Delegating a task",
        "execute",
        "Spawning, coordinating, or waiting on a subagent to complete a subtask.",
    ),
    "checking_memory": (
        "Checking memory",
        "search",
        "Searching past conversations, saved notes, user profile, or Hindsight memory.",
    ),
    "exploring_codebase": (
        "Exploring codebase",
        "search",
        "Reading source files, grepping symbols, or inspecting code structure.",
    ),
    "writing_code": (
        "Writing code",
        "edit",
        "Creating, editing, or refactoring code, UI components, scripts, or config files.",
    ),
    "debugging_issue": (
        "Debugging issue",
        "execute",
        "Investigating logs, errors, stack traces, or diagnosing a bug.",
    ),
    "running_checks": (
        "Running checks",
        "execute",
        "Running tests, builds, typechecks, linters, or verification commands.",
    ),
    "checking_services": (
        "Checking services",
        "execute",
        "Inspecting or restarting systemd services, ports, background processes, or server health.",
    ),
    "checking_git": (
        "Checking git status",
        "execute",
        "Running git status/diff/log, checking branches, commits, or pull requests.",
    ),
    "managing_files": (
        "Organizing files",
        "edit",
        "Listing, copying, moving, converting, or organizing local files and documents.",
    ),
    "analyzing_media": (
        "Analyzing media",
        "search",
        "Inspecting screenshots, images, PDFs, audio, or video.",
    ),
    "using_desktop": (
        "Using live desktop",
        "browse",
        "Interacting with the virtual GUI desktop screen, windows, mouse, or keyboard.",
    ),
    "updating_routines": (
        "Updating routines",
        "edit",
        "Creating, editing, or checking scheduled cron jobs, reminders, or webhooks.",
    ),
    "needs_custom_label": (
        "",
        "thinking",
        "None of the above labels accurately or specifically capture what the assistant is currently doing.",
    ),
}

THINKING_PHRASES = (
    "Mulling it over",
    "Thinking it through",
    "Piecing it together",
    "Working through it",
)

# Sticky domain/site recognition for browser tools
SITE_LABELS: Tuple[Tuple[str, str], ...] = (
    ("github.com", "Checking GitHub"),
    ("gitlab.com", "Checking GitLab"),
    ("godaddy.com", "Working in GoDaddy"),
    ("cloudflare.com", "Checking Cloudflare"),
    ("proton.me", "Checking Proton Mail"),
    ("protonmail.com", "Checking Proton Mail"),
    ("mail.google.com", "Checking Gmail"),
    ("calendar.google.com", "Checking Calendar"),
    ("docs.google.com", "Working in Google Docs"),
    ("drive.google.com", "Checking Google Drive"),
    ("openrouter.ai", "Checking OpenRouter"),
    ("nano-gpt.com", "Checking NanoGPT"),
    ("grok.com", "Checking Grok"),
    ("x.com", "Checking X"),
    ("twitter.com", "Checking X"),
    ("youtube.com", "Checking YouTube"),
    ("reddit.com", "Browsing Reddit"),
    ("amazon.com", "Checking Amazon"),
    ("wikipedia.org", "Reading Wikipedia"),
    ("npmjs.com", "Checking npm"),
    ("pypi.org", "Checking PyPI"),
    ("stackoverflow.com", "Checking Stack Overflow"),
)

_URL_RE = re.compile(r"https?://[^\s'\"<>)\]]+", re.IGNORECASE)
_BOLD_HEADING_RE = re.compile(r"\*\*([^*\n]{4,56})\*\*")
_MD_HEADING_RE = re.compile(r"^#{1,3}\s+(.{4,56})$", re.MULTILINE)


def _clean_phrase(text: str, max_len: int = 48) -> str:
    s = re.sub(r"[\r\n\t]+", " ", str(text or "")).strip()
    s = s.strip("\"'`*_•-–— ")
    s = re.sub(r"\s+", " ", s)
    s = re.sub(r"[.!?]+$", "", s).strip()
    if len(s) > max_len:
        s = s[: max_len - 1].rstrip(" ,;:-") + "…"
    return s


def _normalize_mood(mood: Optional[str], fallback: str = "thinking") -> str:
    m = str(mood or "").strip().lower()
    if m in VALID_MOODS:
        return m
    if m in ("code", "coding", "write", "writing"):
        return "edit"
    if m in ("run", "terminal", "shell", "command", "casting"):
        return "execute"
    if m in ("web", "browser", "desktop"):
        return "browse"
    if m in ("read", "lookup", "research"):
        return "search"
    return fallback if fallback in VALID_MOODS else "thinking"


def _read_env_key(path: Path, var_name: str) -> str:
    try:
        if not path.is_file():
            return ""
        for raw_line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            if k.strip() == var_name:
                return v.strip().strip('"').strip("'")
    except Exception:
        return ""
    return ""


def _parse_args_dict(raw_args: Any) -> Dict[str, Any]:
    if isinstance(raw_args, dict):
        return raw_args
    if isinstance(raw_args, str):
        s = raw_args.strip()
        if s.startswith("{"):
            try:
                parsed = json.loads(s)
                if isinstance(parsed, dict):
                    return parsed
            except Exception:
                pass
    return {}


def _extract_site_label(text: str) -> Optional[str]:
    if not text:
        return None
    for m in _URL_RE.finditer(text):
        raw_url = m.group(0)
        try:
            host = (urlparse(raw_url).hostname or "").lower()
        except Exception:
            continue
        if not host or host in ("127.0.0.1", "localhost"):
            continue
        if host.startswith("www."):
            host = host[4:]
        for pattern, label in SITE_LABELS:
            if pattern in host:
                return label
        # Clean fallback hostname
        parts = host.split(".")
        short_host = ".".join(parts[-2:]) if len(parts) >= 2 else host
        if short_host and len(short_host) <= 26:
            return f"Browsing {short_host}"
    return None


def _extract_todo_summary(todos: Any) -> Tuple[Optional[str], int, int]:
    """Return `(active_in_progress_label, completed_count, total_count)` from a todo/plan list."""
    if not isinstance(todos, list) or not todos:
        return None, 0, 0
    total = 0
    done = 0
    active_label: Optional[str] = None
    for item in todos:
        if not isinstance(item, dict):
            continue
        st = str(item.get("status") or "").strip().lower()
        if st == "cancelled":
            continue
        total += 1
        if st == "completed":
            done += 1
        elif st == "in_progress" and active_label is None:
            label = item.get("activeForm") or item.get("content") or item.get("title") or ""
            cleaned = _clean_phrase(str(label), max_len=34)
            if cleaned:
                active_label = cleaned
    return active_label, done, total


def _extract_todo_in_progress(args: Dict[str, Any]) -> Optional[str]:
    lbl, _, _ = _extract_todo_summary(args.get("todos"))
    return lbl


_PROGRESS_FRAC_RE = re.compile(
    r"(?<!\d)(\d{1,4})\s*/\s*(\d{1,4})(?:\s*(?:points?|pts?|items?|tasks?|sections?|steps?|done|complete|completed|agents?|\(\s*\d{1,3}%\s*\)))?",
    re.IGNORECASE,
)


def _extract_explicit_progress(text: str, *, allow_complete: bool = True) -> Optional[Tuple[int, int, int]]:
    """Extract the most recent real `done/total` progress fraction from assistant progress text.

    Avoids false positives on dates (e.g. `12/08`) or tiny meaningless ratios by requiring
    `0 <= done <= total`, `total >= 2`, and nearby progress cues. When `allow_complete=False`
    (scanning prior-turn history), already-finished 100% fractions like `218/218` are ignored.
    """
    if not text:
        return None
    tail = text[-1200:]
    found: Optional[Tuple[int, int, int]] = None
    for m in _PROGRESS_FRAC_RE.finditer(tail):
        num = int(m.group(1))
        den = int(m.group(2))
        if den < 2 or num > den:
            continue
        if not allow_complete and num == den:
            continue
        # Look at surrounding context (~32 chars) to distinguish real progress from dates/versions
        start = max(0, m.start() - 28)
        end = min(len(tail), m.end() + 28)
        ctx = tail[start:end].lower()
        has_cue = bool(
            re.search(
                r"\b(?:points?|pts?|done|complete|completed|finished|left|remaining|progress|score|sections?|tasks?|items?|steps?|agents?|synced|up to|at)\b|%",
                ctx,
            )
        )
        # Skip likely MM/DD calendar dates when no progress cue is nearby
        if not has_cue and 1 <= num <= 12 and 1 <= den <= 31:
            continue
        if not has_cue:
            continue
        pct = round((num / den) * 100)
        found = (num, den, pct)
    return found


def _short_chat_prefix(chat_title: str, sticky_site: Optional[str]) -> str:
    title = _clean_phrase(chat_title, max_len=20)
    if title and title.lower() not in ("new chat", "jord", "main", "chat"):
        return title
    if sticky_site:
        # Strip leading verb ("Working in GitHub" -> "GitHub")
        s = re.sub(r"^(?:Working in|Checking|Browsing|Reading|Researching on)\s+", "", sticky_site, flags=re.IGNORECASE).strip()
        if s:
            return _clean_phrase(s, max_len=20)
    return ""


def _format_macro_progress(
    chat_title: str,
    sticky_site: Optional[str],
    active_label: Optional[str],
    done: int,
    total: int,
    unit: str = "",
) -> str:
    prefix = _short_chat_prefix(chat_title, sticky_site) or (active_label or "Working")
    frac = f"{done}/{total} {unit}".strip() if unit else f"{done}/{total}"
    return _clean_phrase(f"{prefix} ({frac})", max_len=48)


def _extract_thought_heading(reasoning: str) -> Optional[str]:
    if not reasoning:
        return None
    tail = reasoning[-1400:]
    # Prefer the most recent bold markdown thought header (e.g. **Checking build logs**)
    matches = _BOLD_HEADING_RE.findall(tail)
    for raw in reversed(matches):
        cand = _clean_phrase(raw, max_len=44)
        if not cand or len(cand) < 4:
            continue
        low = cand.lower()
        # Skip single-word generic headings or labels like "Note:" / "Step 1"
        if low in ("note", "important", "warning", "summary", "plan", "result", "error", "fix"):
            continue
        if re.match(r"^(?:step|part|option|item)\s*\d+$", low):
            continue
        return cand
    md_matches = _MD_HEADING_RE.findall(tail)
    for raw in reversed(md_matches):
        cand = _clean_phrase(raw, max_len=44)
        if cand and len(cand) >= 5:
            return cand
    return None


def _summarize_terminal_command(cmd: str) -> Tuple[str, str]:
    c = cmd.strip()
    low = c.lower()
    if not c:
        return "Running command", "execute"
    if re.search(r"\bgit\s+(status|diff|log|branch|show|checkout|pull|fetch|commit)\b", low):
        return "Checking git status", "execute"
    if re.search(r"\b(pytest|vitest|jest|npm\s+run\s+(build|test|typecheck)|tsc\b|vite\s+build|cargo\s+(test|build)|py_compile)\b", low):
        return "Running checks", "execute"
    if re.search(r"\bsystemctl\b|\bjournalctl\b|\bss\s+-|\blsof\b", low):
        return "Checking services", "execute"
    if re.search(r"(^|\s|/)gb\s+(list|status|read|send|wait|routes)\b", low):
        return "Checking Grok Bots", "execute"
    if re.search(r"\b(curl|wget|http)\b", low):
        site = _extract_site_label(c)
        if site:
            return site, "search"
        return "Calling API", "execute"
    if re.search(r"\b(sqlite3|psql|mysql)\b", low):
        return "Querying database", "search"
    if re.search(r"\b(rg|grep|ag|find|fd)\b", low):
        return "Searching codebase", "search"
    if re.search(r"\b(cat|head|tail|sed\s+-n|ls)\b", low):
        return "Inspecting files", "search"
    return "Running command", "execute"


def _basename_clean(path_val: str) -> Optional[str]:
    p = str(path_val or "").strip().strip("'\"")
    if not p:
        return None
    name = Path(p).name
    if name and 2 <= len(name) <= 28:
        return name
    return None


def _tier1_tool_status(
    tool: Dict[str, Any],
    sticky_site: Optional[str],
) -> Tuple[str, str, Optional[str]]:
    """Translate a single tool call into `(label, mood, updated_sticky_site)` in 0ms."""
    raw_name = str(tool.get("name") or tool.get("title") or "").strip()
    raw_kind = str(tool.get("kind") or "").strip().lower()
    args = _parse_args_dict(tool.get("args"))
    args_str = json.dumps(args, ensure_ascii=False) if args else str(tool.get("args") or "")
    combined = f"{raw_name} {args_str}"
    low = raw_name.lower()

    new_site = _extract_site_label(combined) or sticky_site

    # Browser & web extraction tools
    if "browser" in low or raw_kind == "fetch":
        if "navigate" in low or "open" in low:
            return (new_site or "Opening web page"), "browse", new_site
        if "screenshot" in low or "snapshot" in low or "vision" in low:
            return (new_site or "Reading web page"), "browse", new_site
        return (new_site or "Browsing the web"), "browse", new_site

    if "web_search" in low or low == "search_web":
        q = _clean_phrase(str(args.get("query") or ""), max_len=28)
        if q and len(q) >= 3:
            return f"Searching {q}", "search", new_site
        return "Searching the web", "search", new_site

    if "web_extract" in low or "fetch" in low:
        return (new_site or "Reading web page"), "browse", new_site

    # Grok Bots & teammate messaging
    if "grok_bot" in low or "message_agent" in low or "bot_ask" in low:
        bot = _clean_phrase(str(args.get("bot") or args.get("name") or args.get("recipient") or ""), max_len=20)
        if "read" in low:
            return (f"Reading {bot}" if bot else "Reading Grok Bot"), "search", new_site
        if "status" in low or "list" in low or "routes" in low:
            return "Checking Grok Bots", "search", new_site
        return (f"Messaging {bot}" if bot else "Messaging a bot"), "execute", new_site

    # Subagents & delegation
    if "delegate" in low or "subagent" in low:
        return "Delegating a task", "execute", new_site

    # Desktop / Computer Use
    if any(k in low for k in ("computer_use", "desktop", "screen", "mouse", "keyboard")):
        return "Using live desktop", "browse", new_site

    # Memory / session recall
    if any(k in low for k in ("memory", "hindsight", "session_search", "recall")):
        return "Checking memory", "search", new_site

    # Cron / routines
    if any(k in low for k in ("cron", "schedule", "routine", "reminder")):
        return "Updating routines", "edit", new_site

    # Vision / media
    if any(k in low for k in ("vision", "image", "audio", "transcribe", "ocr")):
        return "Analyzing media", "search", new_site

    # Code / file editing
    if raw_kind == "edit" or any(k in low for k in ("write_file", "edit_file", "patch", "replace")):
        fn = _basename_clean(args.get("path") or args.get("file_path") or args.get("target_file") or "")
        return (f"Editing {fn}" if fn else "Writing code"), "edit", new_site

    # File reading / searching
    if any(k in low for k in ("read_file", "view_file", "skill_view")):
        fn = _basename_clean(args.get("path") or args.get("file_path") or args.get("name") or "")
        return (f"Reading {fn}" if fn else "Reading files"), "search", new_site

    if raw_kind == "search" or any(k in low for k in ("search_files", "grep", "find_by_name", "ripgrep")):
        return "Searching codebase", "search", new_site

    # Terminal / shell execution
    if any(k in low for k in ("terminal", "bash", "shell", "exec", "run_command")):
        cmd = str(args.get("command") or args.get("cmd") or args.get("command_line") or "")
        lbl, mood = _summarize_terminal_command(cmd)
        return lbl, mood, new_site

    # Clean fallback: humanize snake_case tool names instead of raw identifiers
    human = _clean_phrase(re.sub(r"[_:/]+", " ", raw_name), max_len=36)
    if human:
        human = human[0].upper() + human[1:]
    return (human or "Working on it"), "execute", new_site


@dataclass
class RunNarratorState:
    """Per-SessionRun state for calm, multi-tier live narration."""

    run_id: str
    user_prompt: str = ""
    chat_title: str = ""
    recent_progress: str = ""
    context_loaded: bool = False
    current_status: Optional[str] = None
    current_mood: str = "thinking"
    current_source: str = "init"  # todo | tier3 | tier2 | tier1 | init
    last_status_change_at: float = 0.0
    sticky_site: Optional[str] = None
    active_todo: Optional[str] = None
    todo_done: int = 0
    todo_total: int = 0
    subagents_done: int = 0
    subagents_total: int = 0
    turn_started_at: float = field(default_factory=time.time)
    last_explicit_progress: Optional[Tuple[int, int, int]] = None
    semantic_pinned_until: float = 0.0
    last_classify_at: float = 0.0
    last_classify_sig: str = ""
    tools_since_classify: int = 0
    classify_task: Optional[asyncio.Task[None]] = field(default=None, repr=False)

    def default_thinking_phrase(self) -> str:
        idx = int(hashlib.md5(self.run_id.encode("utf-8")).hexdigest()[:4], 16) % len(THINKING_PHRASES)
        return THINKING_PHRASES[idx]


class StatusNarrator:
    """Bridge-owned 3-tier status narrator shared across all active SessionRuns."""

    def __init__(self) -> None:
        self.enhanced = os.environ.get("JORD_NARRATOR_ENHANCED") == "1"
        self._or_key_cache: Tuple[float, str] = (0.0, "")
        self._nano_key_cache: Tuple[float, str] = (0.0, "")
        self._or_cooldown_until: float = 0.0
        self._or_last_error: Optional[str] = None
        self._nano_cooldown_until: float = 0.0
        self._nano_last_error: Optional[str] = None
        self._stats: Dict[str, int] = {
            "tier1_updates": 0,
            "tier2_calls": 0,
            "tier2_hits": 0,
            "tier2_escalations": 0,
            "tier2_errors": 0,
            "tier3_calls": 0,
            "tier3_hits": 0,
            "tier3_errors": 0,
        }
        self._client: Optional[httpx.AsyncClient] = None

    def _get_client(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            self._client = httpx.AsyncClient(timeout=httpx.Timeout(12.0, connect=4.0))
        return self._client

    def _openrouter_key(self) -> str:
        env_direct = os.environ.get("JORD_NARRATOR_OPENROUTER_KEY", "").strip()
        if env_direct:
            return env_direct
        try:
            mtime = OPENROUTER_SECRET_FILE.stat().st_mtime
        except OSError:
            return ""
        if mtime != self._or_key_cache[0]:
            self._or_key_cache = (mtime, _read_env_key(OPENROUTER_SECRET_FILE, "JORD_NARRATOR_OPENROUTER_KEY"))
        return self._or_key_cache[1]

    def _nanogpt_key(self) -> str:
        return os.environ.get("JORD_NARRATOR_NANOGPT_KEY", "").strip()

    def diagnostics(self) -> Dict[str, Any]:
        now = time.time()
        return {
            "enhanced": self.enhanced,
            "tier2": {
                "model": OPENROUTER_DECISION_MODEL,
                "endpoint": OPENROUTER_DECISIONS_URL,
                "keyConfigured": bool(self._openrouter_key()),
                "secretFile": str(OPENROUTER_SECRET_FILE),
                "cooldownRemainingS": max(0, round(self._or_cooldown_until - now, 1)),
                "lastError": self._or_last_error,
            },
            "tier3": {
                "model": NANOGPT_ESCALATION_MODEL,
                "endpoint": NANOGPT_CHAT_URL,
                "keyConfigured": bool(self._nanogpt_key()),
                "cooldownRemainingS": max(0, round(self._nano_cooldown_until - now, 1)),
                "lastError": self._nano_last_error,
            },
            "stats": dict(self._stats),
        }

    def apply_plan_update(
        self,
        state: RunNarratorState,
        entries: Any,
    ) -> Optional[Tuple[str, str, str]]:
        """Apply an authoritative ACP `plan` update (from Hermes `todo` tool) to the top bar."""
        active_lbl, done, total = _extract_todo_summary(entries)
        state.active_todo = active_lbl
        state.todo_done = done
        state.todo_total = total
        if total <= 0:
            return None
        lbl = _format_macro_progress(state.chat_title, state.sticky_site, active_lbl, done, total, unit="tasks")
        mood = state.current_mood or "execute"
        if lbl == state.current_status and mood == state.current_mood:
            return None
        state.current_status = lbl
        state.current_mood = mood
        state.current_source = "todo"
        state.last_status_change_at = time.time()
        self._stats["tier1_updates"] += 1
        return lbl, mood, "todo"

    def apply_tier1(
        self,
        state: RunNarratorState,
        *,
        event: str,
        activity: str,
        reasoning: str,
        content: str,
        tool: Optional[Dict[str, Any]] = None,
    ) -> Optional[Tuple[str, str, str]]:
        """Synchronously compute Tier 1 macro status. Returns `(status, mood, source)` only when changed."""
        now = time.time()
        candidate_status: Optional[str] = None
        candidate_mood: str = state.current_mood or "thinking"
        candidate_source: str = "tier1"
        force_immediate = False

        # Track explicit progress fractions (e.g. "Tests passed 31/42") from current turn or unfinished prior continuation
        explicit_prog = _extract_explicit_progress(content, allow_complete=True) or _extract_explicit_progress(
            state.recent_progress, allow_complete=False
        )
        if explicit_prog and explicit_prog != state.last_explicit_progress:
            state.last_explicit_progress = explicit_prog
            # Unpin older semantic label so the top bar reflects the new milestone immediately
            state.semantic_pinned_until = 0.0

        def _macro_progress_fallback() -> Optional[str]:
            if state.todo_total > 0:
                return _format_macro_progress(
                    state.chat_title, state.sticky_site, state.active_todo, state.todo_done, state.todo_total, unit="tasks"
                )
            if state.subagents_total > 0:
                return _format_macro_progress(
                    state.chat_title, state.sticky_site, None, state.subagents_done, state.subagents_total, unit="agents"
                )
            if state.last_explicit_progress:
                num, den, _pct = state.last_explicit_progress
                return _format_macro_progress(state.chat_title, state.sticky_site, None, num, den)
            return None

        if event == "turn_start":
            macro = _macro_progress_fallback()
            candidate_status = macro or state.default_thinking_phrase()
            candidate_mood = "thinking"
            candidate_source = "todo" if state.todo_total > 0 else "tier1"
            force_immediate = True

        elif event in ("tool_start", "tool_update") and tool is not None:
            tname = str(tool.get("name") or tool.get("title") or "").lower()
            args = _parse_args_dict(tool.get("args"))
            if "todo" in tname:
                in_prog, done, total = _extract_todo_summary(args.get("todos"))
                state.active_todo = in_prog
                if total > 0:
                    state.todo_done = done
                    state.todo_total = total
                    candidate_status = _format_macro_progress(
                        state.chat_title, state.sticky_site, in_prog, done, total, unit="tasks"
                    )
                    candidate_mood = "execute"
                    candidate_source = "todo"
                    force_immediate = True
                elif in_prog:
                    candidate_status = in_prog
                    candidate_mood = "execute"
                    candidate_source = "todo"
                    force_immediate = True
            else:
                lbl, mood, new_site = _tier1_tool_status(tool, state.sticky_site)
                state.sticky_site = new_site
                if state.todo_total > 0:
                    candidate_status = _format_macro_progress(
                        state.chat_title, state.sticky_site, state.active_todo, state.todo_done, state.todo_total, unit="tasks"
                    )
                    candidate_mood = mood
                    candidate_source = "todo"
                elif state.subagents_total > 0:
                    candidate_status = _format_macro_progress(
                        state.chat_title, state.sticky_site, None, state.subagents_done, state.subagents_total, unit="agents"
                    )
                    candidate_mood = mood
                    candidate_source = "todo"
                else:
                    # Keep a fresh Tier 2/3 semantic label pinned unless it expired
                    if state.current_source in ("tier2", "tier3") and now < state.semantic_pinned_until:
                        return None
                    macro = _macro_progress_fallback()
                    candidate_status = macro or state.sticky_site or lbl
                    candidate_mood = mood
                    if event == "tool_start":
                        state.tools_since_classify += 1

        elif event == "thought":
            # Inline chat row already shows the live micro-thought heading; keep the top bar zoomed out!
            if state.todo_total > 0 or state.subagents_total > 0:
                return None
            if state.current_source in ("tier2", "tier3") and now < state.semantic_pinned_until:
                return None
            macro = _macro_progress_fallback()
            if macro:
                candidate_status = macro
                candidate_mood = "thinking"
            elif not state.current_status:
                candidate_status = state.sticky_site or state.default_thinking_phrase()
                candidate_mood = "thinking"
                force_immediate = True

        elif event == "delta":
            if content and len(content.strip()) >= 24:
                # Keep recent progress fresh in case mid-turn updates report a new score before more tools run
                if explicit_prog:
                    macro = _macro_progress_fallback()
                    if macro:
                        candidate_status = macro
                        candidate_mood = "edit"
                        force_immediate = True
                elif len(content.strip()) >= 40 and activity == "writing":
                    macro = _macro_progress_fallback()
                    candidate_status = macro or "Drafting response"
                    candidate_mood = "edit"
                    force_immediate = state.current_status != candidate_status

        if not candidate_status:
            return None

        # Anti-flicker hold for rapid Tier 1 micro-flips
        if (
            not force_immediate
            and state.current_status is not None
            and candidate_source == "tier1"
            and (now - state.last_status_change_at) < TIER1_HOLD_S
        ):
            return None

        if candidate_status == state.current_status and candidate_mood == state.current_mood:
            return None

        state.current_status = candidate_status
        state.current_mood = candidate_mood
        state.current_source = candidate_source
        state.last_status_change_at = now
        self._stats["tier1_updates"] += 1
        return candidate_status, candidate_mood, candidate_source

    def should_classify_async(
        self,
        state: RunNarratorState,
        *,
        event: str,
        activity: str,
        tool_calls: List[Dict[str, Any]],
        reasoning: str,
        content: str,
    ) -> bool:
        """Decide whether to fire an async Tier 2 (-> Tier 3) narration pass."""
        # Don't waste calls when authoritative todo/subagent progress is pinned or final reply is already streaming
        if state.todo_total > 0 or state.subagents_total > 0 or state.active_todo:
            return False
        if activity == "writing" and len(content.strip()) >= 40:
            return False
        if state.classify_task and not state.classify_task.done():
            return False
        now = time.time()
        if (now - state.last_classify_at) < MIN_CLASSIFY_INTERVAL_S:
            return False

        # Trigger on:
        #  1) First tool call of a turn (gives an immediate smart phrase)
        #  2) Every 2+ tool calls after the previous classification
        #  3) Long thinking pause with substantial reasoning (>= 220 chars) and no classification yet
        if event == "tool_start":
            if state.last_classify_at == 0.0 or state.tools_since_classify >= 2:
                return True
        if event == "thought" and state.last_classify_at == 0.0 and len(reasoning.strip()) >= 220:
            return True
        return False

    def build_context_snapshot(
        self,
        state: RunNarratorState,
        tool_calls: List[Dict[str, Any]],
        reasoning: str,
    ) -> Dict[str, Any]:
        recent_tools: List[str] = []
        for tc in tool_calls[-6:]:
            name = str(tc.get("name") or tc.get("title") or "tool")
            st = str(tc.get("status") or "")
            raw_args = tc.get("args")
            if isinstance(raw_args, dict):
                # Keep only compact high-signal keys
                compact = {}
                for k in ("url", "query", "path", "file_path", "command", "bot", "name", "action", "goal"):
                    if k in raw_args and raw_args[k]:
                        compact[k] = str(raw_args[k])[:120]
                arg_preview = json.dumps(compact, ensure_ascii=False) if compact else ""
            else:
                arg_preview = str(raw_args or "")[:120]
            line = f"{name}({arg_preview})" if arg_preview else name
            if st:
                line += f" [{st}]"
            recent_tools.append(line)

        thought_tail = re.sub(r"\s+", " ", reasoning[-300:]).strip() if reasoning else ""
        explicit_str = ""
        if state.last_explicit_progress:
            n, d, pct = state.last_explicit_progress
            explicit_str = f"{n}/{d} ({pct}%)"
        return {
            "chat_title": state.chat_title,
            "user_request": re.sub(r"\s+", " ", state.user_prompt[:320]).strip(),
            "recent_progress": re.sub(r"\s+", " ", state.recent_progress[-450:]).strip(),
            "explicit_progress": explicit_str,
            "sticky_site": state.sticky_site or "",
            "recent_tools": recent_tools,
            "latest_thought": thought_tail,
        }

    async def call_tier2_decision(
        self,
        context: Dict[str, Any],
    ) -> Tuple[Optional[Tuple[str, str, float]], bool]:
        """Call OpenRouter `liquid/d1.3-ultra` Decisions API.

        Returns `(result, should_escalate)` where `result` is `(label, mood, confidence)` or `None`.
        """
        key = self._openrouter_key()
        now = time.time()
        if not key or now < self._or_cooldown_until:
            return None, True

        criteria = {k: v[2] for k, v in ACTIVITY_CHOICES.items()}
        payload = {
            "model": OPENROUTER_DECISION_MODEL,
            "state": context,
            "questions": {
                "activity": {
                    "type": "choice",
                    "instructions": (
                        "Pick the single best high-level live status label describing what the AI "
                        "assistant is doing right now for the user."
                    ),
                    "criteria": criteria,
                },
                "needs_custom": {
                    "type": "noul",
                    "instructions": (
                        "Should a custom 2-5 word status phrase be generated instead because the "
                        "predefined choices are too generic or miss the specific task?"
                    ),
                    "criteria": {
                        "true": "A short bespoke phrase (naming the exact app, topic, or task) would be noticeably clearer than any preset choice.",
                        "false": "One of the predefined choices already describes the current activity accurately.",
                    },
                },
            },
        }

        self._stats["tier2_calls"] += 1
        try:
            resp = await self._get_client().post(
                OPENROUTER_DECISIONS_URL,
                json=payload,
                headers={
                    "Authorization": f"Bearer {key}",
                    "Content-Type": "application/json",
                    "HTTP-Referer": "https://jord.local",
                    "X-Title": "Jord Live Status Narrator",
                },
            )
            if resp.status_code == 402:
                self._or_cooldown_until = now + 3600.0
                self._or_last_error = "HTTP 402 Insufficient credits on OpenRouter"
                self._stats["tier2_errors"] += 1
                logger.warning("Narrator Tier 2 paused 1h: OpenRouter 402 insufficient credits")
                return None, True
            if resp.status_code in (401, 403):
                self._or_cooldown_until = now + 600.0
                self._or_last_error = f"HTTP {resp.status_code} auth error on OpenRouter"
                self._stats["tier2_errors"] += 1
                logger.warning("Narrator Tier 2 paused 600s: OpenRouter HTTP %s", resp.status_code)
                return None, True
            resp.raise_for_status()
            data = resp.json()
            self._or_last_error = None
        except Exception as exc:
            self._stats["tier2_errors"] += 1
            self._or_last_error = str(exc)[:180]
            logger.debug("Narrator Tier 2 failed: %s", exc)
            return None, True

        answers = data.get("answers") if isinstance(data, dict) else None
        if not isinstance(answers, dict):
            self._stats["tier2_errors"] += 1
            return None, True

        act = answers.get("activity") or {}
        choice_key = str(act.get("choice") or "").strip()
        probs = act.get("probabilities") if isinstance(act.get("probabilities"), dict) else {}
        choice_prob = float(probs.get(choice_key, act.get("confidence", 0.0)) or 0.0)

        nc = answers.get("needs_custom") or {}
        needs_custom_prob = float(nc.get("noul", 0.0) or 0.0)

        if (
            not choice_key
            or choice_key == "needs_custom_label"
            or choice_key not in ACTIVITY_CHOICES
            or choice_prob < DECISION_MIN_CONFIDENCE
            or needs_custom_prob >= NEEDS_CUSTOM_THRESHOLD
        ):
            self._stats["tier2_escalations"] += 1
            return None, True

        label, mood, _ = ACTIVITY_CHOICES[choice_key]
        self._stats["tier2_hits"] += 1
        return (label, mood, choice_prob), False

    async def call_tier3_escalation(
        self,
        context: Dict[str, Any],
    ) -> Optional[Tuple[str, str]]:
        """Escalate to NanoGPT `deepseek/deepseek-v4.1-flash` for a crisp 2-5 word headline."""
        key = self._nanogpt_key()
        now = time.time()
        if not key or now < self._nano_cooldown_until:
            return None

        prompt_lines = []
        if context.get("chat_title"):
            prompt_lines.append(f"Chat title: {context['chat_title']}")
        if context.get("explicit_progress"):
            prompt_lines.append(f"Known progress: {context['explicit_progress']}")
        if context.get("recent_progress"):
            prompt_lines.append(f"Recent progress updates: {context['recent_progress']}")
        if context.get("user_request"):
            prompt_lines.append(f"Latest user message: {context['user_request']}")
        if context.get("sticky_site"):
            prompt_lines.append(f"Active site: {context['sticky_site']}")
        if context.get("recent_tools"):
            prompt_lines.append("Recent tools: " + "; ".join(context["recent_tools"]))

        payload = {
            "model": NANOGPT_ESCALATION_MODEL,
            "messages": [
                {
                    "role": "system",
                    "content": (
                        "Write a natural, human-sounding live status phrase (3-6 words, present participle) "
                        "for the top header showing the CURRENT high-level task. "
                        "Use normal English sentences/phrases — NEVER use middle dots (·), pipes (|), or "
                        "telegraphic shorthand. Good examples: 'Checking the build', 'Reviewing files (3/5)'. "
                        "Focus ONLY on what Latest user message and Recent tools are actively doing right now — "
                        "never reference an older finished task, never paraphrase tiny micro-steps (like "
                        "'Computing results' or 'Running Python'), never mention raw tool names, and never invent "
                        "numbers not in Known progress. "
                        "Reply ONLY with JSON: "
                        '{"status": "<natural status phrase>", "mood": "thinking|search|execute|edit|browse"}.'
                    ),
                },
                {
                    "role": "user",
                    "content": "\n".join(prompt_lines) or "Working on the user's request.",
                },
            ],
            "max_tokens": 48,
            "temperature": 0.2,
            "response_format": {"type": "json_object"},
        }

        self._stats["tier3_calls"] += 1
        try:
            resp = await self._get_client().post(
                NANOGPT_CHAT_URL,
                json=payload,
                headers={
                    "Authorization": f"Bearer {key}",
                    "Content-Type": "application/json",
                },
            )
            if resp.status_code in (401, 402, 403):
                self._nano_cooldown_until = now + (3600.0 if resp.status_code == 402 else 300.0)
                self._nano_last_error = f"HTTP {resp.status_code} on NanoGPT"
                self._stats["tier3_errors"] += 1
                return None
            resp.raise_for_status()
            data = resp.json()
            self._nano_last_error = None
        except Exception as exc:
            self._stats["tier3_errors"] += 1
            self._nano_last_error = str(exc)[:180]
            logger.debug("Narrator Tier 3 failed: %s", exc)
            return None

        try:
            msg = (data.get("choices") or [{}])[0].get("message") or {}
            raw_content = str(msg.get("content") or "").strip()
            # Strip accidental markdown code fences if present
            if raw_content.startswith("```"):
                raw_content = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_content, flags=re.S).strip()
            parsed = json.loads(raw_content)
            status = _clean_phrase(str(parsed.get("status") or ""), max_len=44)
            mood = _normalize_mood(parsed.get("mood"), fallback="thinking")
            if not status or len(status) < 3:
                return None
            self._stats["tier3_hits"] += 1
            return status, mood
        except Exception as exc:
            self._stats["tier3_errors"] += 1
            logger.debug("Narrator Tier 3 parse failed: %s", exc)
            return None

    async def classify_and_apply(
        self,
        state: RunNarratorState,
        *,
        tool_calls: List[Dict[str, Any]],
        reasoning: str,
        is_still_running: Callable[[], bool],
        on_update: Callable[[str, str, str], Awaitable[None]],
    ) -> None:
        """Run Tier 2 (`liquid/d1.3-ultra`) and optionally escalate to Tier 3 (`deepseek-v4.1-flash`)."""
        context = self.build_context_snapshot(state, tool_calls, reasoning)
        sig = hashlib.md5(json.dumps(context, sort_keys=True).encode("utf-8")).hexdigest()
        if sig == state.last_classify_sig:
            return
        state.last_classify_sig = sig
        state.last_classify_at = time.time()
        state.tools_since_classify = 0

        res_t2, should_escalate = await self.call_tier2_decision(context)
        if not is_still_running() or state.active_todo:
            return

        chosen_label: Optional[str] = None
        chosen_mood: str = state.current_mood or "thinking"
        chosen_source: str = "tier2"

        if res_t2 is not None and not should_escalate:
            chosen_label, chosen_mood, _conf = res_t2
            chosen_source = "tier2"
        elif should_escalate:
            res_t3 = await self.call_tier3_escalation(context)
            if not is_still_running() or state.active_todo:
                return
            if res_t3 is not None:
                chosen_label, chosen_mood = res_t3
                chosen_source = "tier3"

        if not chosen_label:
            return

        now = time.time()
        state.semantic_pinned_until = now + SEMANTIC_HOLD_S
        if chosen_label == state.current_status and chosen_mood == state.current_mood:
            state.current_source = chosen_source
            return

        state.current_status = chosen_label
        state.current_mood = chosen_mood
        state.current_source = chosen_source
        state.last_status_change_at = now
        await on_update(chosen_label, chosen_mood, chosen_source)


status_narrator = StatusNarrator()
