import { memo, useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  getBrowserWindowFrameUrl,
  getBrowserWindows,
  type RailAction,
  type RailState,
  type RailWindow,
} from "../api";
import { ProviderLogo, friendlyModelName, getServerNowMs } from "./chatParts";

/** sessionStorage flag ScreenView reads once to take control as soon as it opens. */
export const SCREEN_AUTOTAKEOVER_KEY = "jord_screen_autotakeover";
const COLLAPSE_KEY = "jord_rail_collapsed";

function readCollapsed(): boolean {
  try {
    const saved = localStorage.getItem(COLLAPSE_KEY);
    if (saved != null) return saved === "1";
  } catch {
    // ignore storage errors
  }
  return typeof window !== "undefined" ? window.innerWidth < 1200 : false;
}

function writeCollapsed(v: boolean) {
  try {
    localStorage.setItem(COLLAPSE_KEY, v ? "1" : "0");
  } catch {
    // ignore storage errors
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function clock(t: number): string {
  const d = new Date(t * 1000);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

function ago(t: number, nowS: number): string {
  const s = Math.max(0, Math.round(nowS - t));
  if (s < 60) return `${s}s`;
  if (s < 3570) return `${Math.round(s / 60)}m`;
  return `${Math.round(s / 3600)}h`;
}

type Shot = { src: string; vw: number; vh: number };

/** One window's live frame: only polls while visible and active (never fetches for idle cards). */
function useWindowFrame(targetId: string | null, enabled: boolean): Shot | null {
  const [shot, setShot] = useState<Shot | null>(null);
  useEffect(() => {
    if (!targetId || !enabled) {
      if (!targetId) setShot(null);
      return;
    }
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ctrl: AbortController | null = null;
    const schedule = (ms: number) => {
      if (!alive || document.hidden) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void tick(), ms);
    };
    const tick = async () => {
      if (!alive || document.hidden) return;
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      ctrl?.abort();
      ctrl = new AbortController();
      let next = 1800;
      try {
        const res = await fetch(getBrowserWindowFrameUrl(targetId, Date.now(), 640), {
          cache: "no-store",
          signal: ctrl.signal,
        });
        if (res.status === 200) {
          const src = URL.createObjectURL(await res.blob());
          const img = new Image();
          img.src = src;
          await img.decode().catch(() => undefined);
          if (!alive) {
            URL.revokeObjectURL(src);
            return;
          }
          const [vw, vh] = (res.headers.get("X-Viewport") || "").split("x").map(Number);
          setShot({ src, vw: vw || 0, vh: vh || 0 });
        } else if (res.status === 403) {
          return;
        } else {
          next = 4500;
        }
      } catch (err) {
        if ((err as Error)?.name === "AbortError") return;
        next = 4500;
      }
      schedule(next);
    };
    const onVis = () => {
      if (document.hidden) {
        if (timer) clearTimeout(timer);
        timer = undefined;
      } else {
        void tick();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    if (!document.hidden) void tick();
    return () => {
      alive = false;
      ctrl?.abort();
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [targetId, enabled]);

  useEffect(() => {
    const src = shot?.src;
    return () => {
      if (src) URL.revokeObjectURL(src);
    };
  }, [shot?.src]);
  return shot;
}

function ActionLog({ actions }: { actions: RailAction[] }) {
  if (!actions.length) return <div className="jord-rail-log is-empty">No browser actions yet</div>;
  return (
    <ol className="jord-rail-log">
      {actions.slice(0, 3).map((a, i) => (
        <li key={`${a.t}-${i}`} className={a.err ? "is-err" : a.p ? "is-pending" : undefined}>
          <span className="jord-rail-log-t">{clock(a.t)}</span>
          <span className="jord-rail-log-v">{a.v}</span>
          <span className="jord-rail-log-d">{a.d}</span>
        </li>
      ))}
    </ol>
  );
}

const RailCard = memo(function RailCard({
  w,
  nowS,
  onOpen,
  onTakeOver,
  onPause,
}: {
  w: RailWindow;
  nowS: number;
  onOpen: (id: string) => void;
  onTakeOver: (w: RailWindow) => void;
  onPause: (w: RailWindow) => void;
}) {
  const active = w.status !== "idle";
  const shot = useWindowFrame(w.targetId, active && !w.paused);
  const host = hostOf(w.url);
  const click = w.actions.find((a) => a.xy);
  const showRing = !!(click?.xy && shot?.vw && shot.vh && nowS - click.t < 4 && click === w.actions[0]);

  if (!active) {
    return (
      <div className="jord-rail-idle">
        <ProviderLogo model={w.model} size={15} />
        <button type="button" className="jord-rail-idle-title" onClick={() => onOpen(w.sessionId)} title="Open chat">
          {w.title || "Untitled chat"}
        </button>
        <span className="jord-rail-idle-meta">
          {host ? `${host} · ` : ""}idle {ago(w.lastAt, nowS)}
        </span>
      </div>
    );
  }

  return (
    <article className={`jord-rail-card${w.paused ? " is-paused" : ""}`}>
      <div className="jord-rail-frame">
        {shot ? (
          <img src={shot.src} alt={w.pageTitle || host || "Browser window"} draggable={false} />
        ) : (
          <div className="jord-rail-frame-empty">{w.targetId ? "Loading…" : "Window closed"}</div>
        )}
        {showRing && click?.xy && shot ? (
          <span
            key={click.t}
            className="jord-rail-ring"
            style={{ left: `${(click.xy[0] / shot.vw) * 100}%`, top: `${(click.xy[1] / shot.vh) * 100}%` }}
            aria-hidden="true"
          />
        ) : null}
        <span className="jord-rail-chip is-host">
          <span className={`jord-rail-live-dot${w.paused ? " is-paused" : w.status === "thinking" ? " is-thinking" : ""}`} />
          <span className="jord-rail-chip-text">{host || "about:blank"}</span>
        </span>
        {w.paused ? <span className="jord-rail-chip is-state">Paused</span> : w.status === "thinking" ? (
          <span className="jord-rail-chip is-state">Thinking</span>
        ) : null}
      </div>
      <div className="jord-rail-body">
        <div className="jord-rail-title">
          <ProviderLogo model={w.model} size={15} />
          <button type="button" onClick={() => onOpen(w.sessionId)} title="Open chat">
            {w.title || "Untitled chat"}
          </button>
          <span className="jord-rail-model">{friendlyModelName(w.model)}</span>
        </div>
        <ActionLog actions={w.actions} />
        <div className="jord-rail-actions">
          <button type="button" onClick={() => onPause(w)}>
            {w.paused ? "▶ Resume" : "⏸ Pause"}
          </button>
          <button type="button" onClick={() => onTakeOver(w)} disabled={!w.targetId}>
            ✋ Take over
          </button>
          <button type="button" className="is-link" onClick={() => onOpen(w.sessionId)}>
            Open →
          </button>
        </div>
      </div>
    </article>
  );
});

/**
 * The desktop browser rail: every chat's window in Jord's shared browser, live, with the
 * last few things the agent did there. Owner-only (hidden for good on 403), and gone when
 * no chat has a window.
 */
export const BrowserRail = memo(function BrowserRail({
  onOpenChat,
  onTakeOver,
}: {
  onOpenChat: (sessionId: string) => void;
  onTakeOver: () => void;
}) {
  const [state, setState] = useState<RailState | null>(null);
  const [nowS, setNowS] = useState(() => getServerNowMs() / 1000);
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const collapsedRef = useRef(collapsed);
  collapsedRef.current = collapsed;
  const pollRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;
    let rerunQueued = false;
    let lastSig = "";
    let ctrl: AbortController | null = null;

    const schedule = (ms: number) => {
      if (!alive || document.hidden) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void tick(), ms);
    };

    const tick = async () => {
      if (!alive || document.hidden) return;
      if (inFlight) {
        rerunQueued = true;
        return;
      }
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      inFlight = true;
      ctrl = new AbortController();
      let next = collapsedRef.current ? 6000 : 2500;
      try {
        const s = await getBrowserWindows(ctrl.signal);
        if (!alive) return;
        if (s === null) {
          setState(null);
          return; // not the owner's device: stop for good
        }
        const sig = JSON.stringify(s);
        if (sig !== lastSig) {
          lastSig = sig;
          setState(s);
        }
        const hasLive = s.windows.some((w) => w.status !== "idle");
        if (hasLive || !collapsedRef.current) {
          setNowS(getServerNowMs() / 1000);
        }
        if (!s.windows.length) next = 6000;
        else if (!hasLive) next = 5000;
      } catch (err) {
        if ((err as Error)?.name === "AbortError") return;
        next = 6000;
      } finally {
        inFlight = false;
        ctrl = null;
      }
      if (!alive) return;
      if (rerunQueued) {
        rerunQueued = false;
        schedule(150);
      } else {
        schedule(next);
      }
    };

    pollRef.current = () => void tick();
    const onVis = () => {
      if (document.hidden) {
        if (timer) clearTimeout(timer);
        timer = undefined;
      } else {
        void tick();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    if (!document.hidden) void tick();
    return () => {
      alive = false;
      ctrl?.abort();
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  const toggle = useCallback(() => {
    setCollapsed((c) => {
      const next = !c;
      writeCollapsed(next);
      if (!next) pollRef.current();
      return next;
    });
  }, []);

  const pause = useCallback(async (w: RailWindow) => {
    setState((s) =>
      s ? { ...s, windows: s.windows.map((x) => (x.sessionId === w.sessionId ? { ...x, paused: !w.paused } : x)) } : s,
    );
    try {
      await api.setBrowserWindowPaused(w.sessionId, !w.paused);
    } finally {
      pollRef.current();
    }
  }, []);

  const takeOver = useCallback(
    async (w: RailWindow) => {
      try {
        await api.focusBrowserWindow(w.sessionId, w.targetId ?? undefined);
      } catch {
        /* the window may have just closed; the screen still opens */
      }
      try {
        sessionStorage.setItem(SCREEN_AUTOTAKEOVER_KEY, "1");
      } catch {
        /* ignore */
      }
      onTakeOver();
    },
    [onTakeOver],
  );

  const windows = state?.windows ?? [];
  if (!windows.length) return null;
  const live = windows.filter((w) => w.status !== "idle");
  const idle = windows.length - live.length;
  const { usedMb, maxMb } = state?.memory ?? { usedMb: null, maxMb: null };
  const memPct = usedMb != null && maxMb ? Math.min(100, (usedMb / maxMb) * 100) : null;

  if (collapsed) {
    return (
      <aside className="jord-rail is-collapsed">
        <button type="button" className="jord-rail-expand" onClick={toggle} title="Show browser rail">
          <span className={`jord-rail-live-dot${live.length ? "" : " is-idle"}`} />
          <span className="jord-rail-expand-n">{live.length || windows.length}</span>
          <span className="jord-rail-expand-label">Browser</span>
        </button>
      </aside>
    );
  }

  return (
    <aside className="jord-rail" aria-label="Browser windows">
      <header className="jord-rail-head">
        <div>
          <div className="jord-rail-heading">Browser</div>
          <div className="jord-rail-sub">
            {live.length} live{idle ? ` · ${idle} idle` : ""}
            {state?.humanControl ? " · you're driving" : ""}
          </div>
        </div>
        <button type="button" className="jord-rail-collapse" onClick={toggle} title="Hide browser rail" aria-label="Hide browser rail">
          »
        </button>
      </header>
      {memPct != null ? (
        <div className="jord-rail-mem" title={`Browser memory ${usedMb} of ${maxMb} MB`}>
          <div className="jord-rail-mem-bar">
            <span
              className={memPct >= 92 ? "is-crit" : memPct >= 80 ? "is-warn" : undefined}
              style={{ width: `${memPct}%` }}
            />
          </div>
          <span className="jord-rail-mem-label">
            {usedMb} / {maxMb} MB
          </span>
        </div>
      ) : null}
      <div className="jord-rail-list">
        {windows.map((w) => (
          <RailCard key={w.sessionId} w={w} nowS={nowS} onOpen={onOpenChat} onTakeOver={takeOver} onPause={pause} />
        ))}
      </div>
    </aside>
  );
});
