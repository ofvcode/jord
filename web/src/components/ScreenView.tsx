import { memo, useCallback, useEffect, useRef, useState } from "react";
import RFB from "@novnc/novnc/lib/rfb";
import { ClickableCard } from "@astryxdesign/core/ClickableCard";
import { Button } from "@astryxdesign/core/Button";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Banner } from "@astryxdesign/core/Banner";
import { DropdownMenu } from "@astryxdesign/core/DropdownMenu";
import { Popover } from "@astryxdesign/core/Popover";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { VStack } from "@astryxdesign/core/VStack";
import { HStack } from "@astryxdesign/core/HStack";
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { useToast } from "@astryxdesign/core/Toast";
import {
  Camera,
  Command,
  FolderOpen,
  Gauge,
  Hand,
  Keyboard,
  Maximize2,
  Minimize2,
  MousePointer2,
  Scan,
  Terminal,
  Type,
} from "lucide-react";
import { getServerUrl, getWsUrl } from "../api";
import { SCREEN_AUTOTAKEOVER_KEY } from "./BrowserRail";

type LeaseState = {
  holder: "agent" | "human";
  mine: boolean;
  reason: string;
  running: boolean;
};

type ConnState = "connecting" | "connected" | "offline";
type ViewMode = "fit" | "actual";

const VIEWER_KEY = "jord.screen.viewer";
const PREFS_KEY = "jord.screen.prefs";

// Quality presets (GhostDesk's Chill / Balanced / Crisp) mapped to noVNC tight-encoding levels.
const PRESETS = [
  { key: "chill", label: "Chill", desc: "Low bandwidth", quality: 3, compression: 9 },
  { key: "balanced", label: "Balanced", desc: "Smooth & crisp", quality: 6, compression: 2 },
  { key: "crisp", label: "Crisp", desc: "High detail", quality: 9, compression: 0 },
] as const;

// X11 keysyms
const K = {
  ctrl: 0xffe3,
  alt: 0xffe9,
  shift: 0xffe1,
  super: 0xffeb,
  tab: 0xff09,
  enter: 0xff0d,
  esc: 0xff1b,
  backspace: 0xff08,
  del: 0xffff,
  f4: 0xffc1,
  f5: 0xffc2,
  left: 0xff51,
  right: 0xff53,
};

const QUICK_COMBOS: Array<{ label: string; hint: string; keys: number[] }> = [
  { label: "Switch window", hint: "Alt+Tab", keys: [K.alt, K.tab] },
  { label: "Close window", hint: "Alt+F4", keys: [K.alt, K.f4] },
  { label: "Address bar", hint: "Ctrl+L", keys: [K.ctrl, 0x6c] },
  { label: "New tab", hint: "Ctrl+T", keys: [K.ctrl, 0x74] },
  { label: "Close tab", hint: "Ctrl+W", keys: [K.ctrl, 0x77] },
  { label: "Reload", hint: "Ctrl+R", keys: [K.ctrl, 0x72] },
  { label: "Back", hint: "Alt+←", keys: [K.alt, K.left] },
  { label: "Copy", hint: "Ctrl+C", keys: [K.ctrl, 0x63] },
  { label: "Paste", hint: "Ctrl+V", keys: [K.ctrl, 0x76] },
  { label: "Select all", hint: "Ctrl+A", keys: [K.ctrl, 0x61] },
  { label: "Escape", hint: "Esc", keys: [K.esc] },
  { label: "Enter", hint: "↵", keys: [K.enter] },
];

function charToKeysym(ch: string): number {
  const cp = ch.codePointAt(0) ?? 0;
  if (ch === "\n" || ch === "\r") return K.enter;
  if (ch === "\t") return K.tab;
  if ((cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff)) return cp;
  return 0x01000000 + cp;
}

function loadViewerId(): string {
  try {
    const existing = sessionStorage.getItem(VIEWER_KEY);
    if (existing) return existing;
  } catch {
    /* storage blocked */
  }
  const id =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
  try {
    sessionStorage.setItem(VIEWER_KEY, id);
  } catch {
    /* ignore */
  }
  return id;
}

function loadPrefs(): { view: ViewMode; preset: string } {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}");
    return {
      view: raw.view === "actual" ? "actual" : "fit",
      preset: PRESETS.some((p) => p.key === raw.preset) ? raw.preset : "balanced",
    };
  } catch {
    return { view: "fit", preset: "balanced" };
  }
}

async function leaseCall(path: string, viewerId: string, method: "GET" | "POST" = "POST"): Promise<LeaseState> {
  const base = getServerUrl();
  const resp =
    method === "GET"
      ? await fetch(`${base}${path}?viewer=${encodeURIComponent(viewerId)}`, { cache: "no-store" })
      : await fetch(`${base}${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ viewerId }),
        });
  if (!resp.ok) {
    let detail = `Request failed (${resp.status})`;
    try {
      detail = (await resp.json()).detail || detail;
    } catch {
      /* not json */
    }
    throw new Error(detail);
  }
  return resp.json();
}

export const ScreenView = memo(function ScreenView({
  active,
  onOpenFiles,
  onOpenTerminal,
}: {
  active: boolean;
  onOpenFiles: () => void;
  onOpenTerminal: () => void;
}) {
  const showToast = useToast();
  const viewerId = useRef(loadViewerId()).current;
  const stageRef = useRef<HTMLDivElement | null>(null);
  const screenRef = useRef<HTMLDivElement | null>(null);
  const kbInputRef = useRef<HTMLTextAreaElement | null>(null);
  const rfbRef = useRef<RFB | null>(null);
  const retryTimer = useRef<number | null>(null);

  const initialPrefs = useRef(loadPrefs()).current;
  const [conn, setConn] = useState<ConnState>("connecting");
  const [lease, setLease] = useState<LeaseState | null>(null);
  const [busy, setBusy] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>(initialPrefs.view);
  const [presetKey, setPresetKey] = useState<string>(initialPrefs.preset);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [typeText, setTypeText] = useState("");
  const [connectNonce, setConnectNonce] = useState(0);

  const mine = Boolean(lease?.mine);
  const preset = PRESETS.find((p) => p.key === presetKey) ?? PRESETS[1];

  useEffect(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ view: viewMode, preset: presetKey }));
    } catch {
      /* ignore */
    }
  }, [viewMode, presetKey]);

  const leaseSeqRef = useRef(0);
  const leaseRef = useRef<LeaseState | null>(null);
  leaseRef.current = lease;
  const mineRef = useRef(false);
  mineRef.current = mine;
  const retryAttemptRef = useRef(0);

  // ---- lease polling
  const refreshLease = useCallback(async () => {
    const seq = ++leaseSeqRef.current;
    try {
      const next = await leaseCall("/api/screen/lease", viewerId, "GET");
      if (seq === leaseSeqRef.current) setLease(next);
    } catch {
      /* transient */
    }
  }, [viewerId]);

  useEffect(() => {
    if (!active) return;
    void refreshLease();
    const id = window.setInterval(() => {
      if (!document.hidden) void refreshLease();
    }, 2500);
    return () => window.clearInterval(id);
  }, [active, refreshLease]);

  // ---- RFB connection
  useEffect(() => {
    if (!active || !screenRef.current) return;
    const target = screenRef.current;
    let alive = true;
    setConn("connecting");
    let rfb: RFB;
    try {
      rfb = new RFB(target, getWsUrl(`/api/screen/ws?viewer=${encodeURIComponent(viewerId)}`), {
        shared: true,
      });
    } catch {
      setConn("offline");
      return;
    }
    rfb.viewOnly = !mineRef.current;
    rfb.scaleViewport = viewMode === "fit";
    rfb.clipViewport = false;
    rfb.qualityLevel = preset.quality;
    rfb.compressionLevel = preset.compression;
    rfb.focusOnClick = true;
    rfb.resizeSession = false; // never resize the bot's screen under the agent
    rfb.background = "#07090c";
    rfbRef.current = rfb;

    const scheduleRetry = (clean: boolean) => {
      if (!alive) return;
      if (retryTimer.current) window.clearTimeout(retryTimer.current);
      if (document.hidden) return;
      const attempt = retryAttemptRef.current++;
      const base = leaseRef.current?.running === false ? 8000 : clean ? 1500 : 3000;
      const delay = Math.min(20_000, base * Math.pow(1.6, Math.min(attempt, 5)));
      retryTimer.current = window.setTimeout(() => {
        if (alive && !document.hidden) setConnectNonce((n) => n + 1);
      }, delay);
    };

    const onConnect = () => {
      retryAttemptRef.current = 0;
      setConn("connected");
    };
    const onDisconnect = (e: Event) => {
      const clean = Boolean((e as CustomEvent<{ clean: boolean }>).detail?.clean);
      if (rfbRef.current === rfb) rfbRef.current = null;
      setConn("offline");
      scheduleRetry(clean);
    };
    const onVis = () => {
      if (!document.hidden && !rfbRef.current) {
        retryAttemptRef.current = 0;
        setConnectNonce((n) => n + 1);
      }
    };
    rfb.addEventListener("connect", onConnect);
    rfb.addEventListener("disconnect", onDisconnect);
    document.addEventListener("visibilitychange", onVis);

    return () => {
      alive = false;
      rfb.removeEventListener("connect", onConnect);
      rfb.removeEventListener("disconnect", onDisconnect);
      document.removeEventListener("visibilitychange", onVis);
      if (retryTimer.current) window.clearTimeout(retryTimer.current);
      try {
        rfb.disconnect(); // clean close: the bridge hands control back
      } catch {
        /* already closed */
      }
      if (rfbRef.current === rfb) rfbRef.current = null;
    };
    // viewMode/preset applied dynamically in the effect below without recreating RFB
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, viewerId, connectNonce]);

  // ---- apply settings to the live connection (without stealing focus on quality/fit change)
  useEffect(() => {
    const rfb = rfbRef.current;
    if (!rfb) return;
    rfb.viewOnly = !mine;
    rfb.scaleViewport = viewMode === "fit";
    rfb.clipViewport = false;
    rfb.qualityLevel = preset.quality;
    rfb.compressionLevel = preset.compression;
  }, [mine, viewMode, preset, conn]);

  useEffect(() => {
    if (mine && conn === "connected") {
      rfbRef.current?.focus({ preventScroll: true });
    }
  }, [mine, conn]);

  // ---- fullscreen tracking
  useEffect(() => {
    const onFs = () => setIsFullscreen(document.fullscreenElement === stageRef.current);
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  const toggleFullscreen = useCallback(() => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void el.requestFullscreen?.().catch(() => {});
  }, []);

  // ---- control handoff
  const takeControl = useCallback(async () => {
    const seq = ++leaseSeqRef.current;
    setBusy(true);
    try {
      const next = await leaseCall("/api/screen/lease/acquire", viewerId);
      if (seq === leaseSeqRef.current) setLease(next);
      if (next.mine) showToast({ body: "You're in control. Jord pauses until you hand back.", type: "info" });
    } catch (err) {
      showToast({ body: err instanceof Error ? err.message : "Couldn't take control", type: "error" });
    } finally {
      setBusy(false);
    }
  }, [viewerId, showToast]);

  const handBack = useCallback(async () => {
    const seq = ++leaseSeqRef.current;
    setBusy(true);
    try {
      const next = await leaseCall("/api/screen/lease/release", viewerId);
      if (seq === leaseSeqRef.current) setLease(next);
      showToast({ body: "Handed control back to Jord", type: "info" });
    } catch (err) {
      showToast({ body: err instanceof Error ? err.message : "Couldn't hand back", type: "error" });
    } finally {
      setBusy(false);
    }
  }, [viewerId, showToast]);

  // "Take over" from the browser rail: grab control once, as soon as this view opens.
  useEffect(() => {
    if (!active || sessionStorage.getItem(SCREEN_AUTOTAKEOVER_KEY) !== "1") return;
    sessionStorage.removeItem(SCREEN_AUTOTAKEOVER_KEY);
    void takeControl();
  }, [active, takeControl]);

  // GhostDesk's Ctrl+Alt+V: toggle control from anywhere on the page.
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.altKey && (e.key === "v" || e.key === "V")) {
        e.preventDefault();
        e.stopPropagation();
        if (busy) return;
        void (mine ? handBack() : takeControl());
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active, mine, busy, handBack, takeControl]);

  // ---- input helpers (only work while in control; the bridge drops them otherwise)
  const requireControl = useCallback((): RFB | null => {
    const rfb = rfbRef.current;
    if (!rfb || conn !== "connected") return null;
    if (!mine) {
      showToast({ body: "Take control first", type: "info" });
      return null;
    }
    return rfb;
  }, [conn, mine, showToast]);

  const sendCombo = useCallback(
    (keys: number[]) => {
      const rfb = requireControl();
      if (!rfb) return;
      for (const k of keys) rfb.sendKey(k, null, true);
      for (const k of [...keys].reverse()) rfb.sendKey(k, null, false);
      rfb.focus({ preventScroll: true });
    },
    [requireControl],
  );

  const typeIntoRemote = useCallback(
    async (text: string): Promise<boolean> => {
      const rfb = requireControl();
      if (!rfb || !text) return false;
      let i = 0;
      for (const ch of text) {
        if (rfbRef.current !== rfb || !mineRef.current) return false;
        rfb.sendKey(charToKeysym(ch), null);
        if (++i % 24 === 0) await new Promise((r) => setTimeout(r, 12));
      }
      if (rfbRef.current === rfb && mineRef.current) {
        rfb.focus({ preventScroll: true });
      }
      return true;
    },
    [requireControl],
  );

  const snapshot = useCallback(() => {
    const canvas = screenRef.current?.querySelector("canvas");
    if (!canvas) return;
    canvas.toBlob((blob) => {
      if (!blob) return;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `jord-desktop-${new Date().toISOString().replace(/[:.]/g, "-")}.png`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    }, "image/png");
  }, []);

  // Touch devices: a hidden textarea brings up the soft keyboard and forwards keystrokes.
  const openSoftKeyboard = useCallback(() => {
    if (!requireControl()) return;
    kbInputRef.current?.focus();
  }, [requireControl]);

  const onSoftInput = useCallback(
    (e: React.FormEvent<HTMLTextAreaElement>) => {
      const ev = e.nativeEvent as InputEvent;
      if (ev.isComposing || ev.inputType === "insertCompositionText") return;
      const rfb = rfbRef.current;
      if (rfb && mine) {
        if (ev.inputType === "deleteContentBackward") rfb.sendKey(K.backspace, "Backspace");
        else if (ev.inputType === "insertLineBreak") rfb.sendKey(K.enter, "Enter");
        else if (ev.data) for (const ch of ev.data) rfb.sendKey(charToKeysym(ch), null);
      }
      e.currentTarget.value = "";
    },
    [mine],
  );

  const status = (() => {
    if (conn === "offline") return { dot: "warning" as const, label: lease?.running === false ? "Desktop offline" : "Reconnecting…" };
    if (conn === "connecting") return { dot: "neutral" as const, label: "Connecting…" };
    if (mine) return { dot: "success" as const, label: "You're in control" };
    if (lease?.holder === "human") return { dot: "warning" as const, label: "Someone else has control" };
    return { dot: "accent" as const, label: "Watching · Jord drives" };
  })();

  const isTouch = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;

  return (
    <div className="jord-scroll-page jord-screen-page">
      <VStack gap={4}>
        <HStack justify="between" align="center" gap={2}>
          <VStack gap={0.5}>
            <Heading level={2}>Live Screen</Heading>
            <HStack gap={1.5} align="center">
              <StatusDot
                variant={status.dot}
                isPulsing={conn === "connected" && !mine}
                label={status.label}
              />
              <Text type="supporting" color="secondary">
                {status.label}
              </Text>
            </HStack>
          </VStack>
          {conn === "connected" ? (
            mine ? (
              <Button
                label="Hand back"
                variant="secondary"
                size="md"
                icon={<Hand size={15} />}
                isLoading={busy}
                onClick={() => void handBack()}
              />
            ) : (
              <Button
                label="Take control"
                variant="primary"
                size="md"
                icon={<MousePointer2 size={15} />}
                isLoading={busy}
                onClick={() => void takeControl()}
              />
            )
          ) : null}
        </HStack>

        {lease?.reason && lease.reason !== "Jord app" ? (
          <Banner status="info" title="Jord asked for help" description={lease.reason} />
        ) : null}
        {conn === "offline" && lease?.running === false ? (
          <Banner
            status="warning"
            title="Bot desktop isn't running"
            description="Jord starts it when it needs the screen. This view reconnects on its own."
          />
        ) : null}

        <div
          ref={stageRef}
          className={`jord-vnc-stage${mine ? " is-control" : ""}${viewMode === "actual" ? " is-actual" : ""}`}
        >
          <div ref={screenRef} className="jord-vnc-screen" />

          {conn !== "connected" ? (
            <div className="jord-vnc-placeholder">
              <Text type="supporting" color="secondary">
                {status.label}
              </Text>
            </div>
          ) : null}

          {conn === "connected" && !mine ? (
            <button type="button" className="jord-vnc-takeover" onClick={() => void takeControl()}>
              <MousePointer2 size={15} />
              <span>
                {isTouch ? "Tap to take control" : "Click or press Ctrl+Alt+V to take control"}
              </span>
            </button>
          ) : null}

          {/* GhostDesk-style floating HUD */}
          <div className="jord-vnc-hud" role="toolbar" aria-label="Screen controls">
            <span className={`jord-vnc-hud-state${mine ? " is-mine" : ""}`}>
              <span className="jord-vnc-hud-dot" />
              {mine ? "Control" : "View"}
            </span>
            <span className="jord-vnc-hud-sep" />
            <IconButton
              label={viewMode === "fit" ? "View: fit to window (switch to 1:1)" : "View: 1:1 pixels (switch to fit)"}
              variant="ghost"
              size="sm"
              icon={<Scan size={15} />}
              onClick={() => setViewMode((v) => (v === "fit" ? "actual" : "fit"))}
            />
            <DropdownMenu
              button={{
                label: `Quality: ${preset.label}`,
                variant: "ghost",
                size: "sm",
                icon: <Gauge size={15} />,
                isIconOnly: true,
              }}
              hasChevron={false}
              menuWidth={210}
              items={PRESETS.map((p) => ({
                label: `${p.key === presetKey ? "✓ " : ""}${p.label}`,
                description: p.desc,
                onClick: () => setPresetKey(p.key),
              }))}
            />
            <DropdownMenu
              button={{
                label: "Shortcuts",
                variant: "ghost",
                size: "sm",
                icon: <Command size={15} />,
                isIconOnly: true,
              }}
              hasChevron={false}
              menuWidth={230}
              items={[
                { label: "Ctrl+Alt+Del", onClick: () => requireControl()?.sendCtrlAltDel() },
                ...QUICK_COMBOS.map((c) => ({
                  label: c.label,
                  description: c.hint,
                  onClick: () => sendCombo(c.keys),
                })),
              ]}
            />
            <Popover
              placement="below"
              alignment="end"
              label="Type on the desktop"
              content={
                <div className="jord-vnc-type">
                  <Text type="label">Type on the desktop</Text>
                  <textarea
                    value={typeText}
                    onChange={(e) => setTypeText(e.target.value)}
                    placeholder="Text is typed key by key (works in password fields)"
                    rows={3}
                  />
                  <HStack justify="end" gap={2}>
                    <Button
                      label="Type it"
                      variant="primary"
                      size="sm"
                      isDisabled={!typeText}
                      onClick={() => {
                        const txt = typeText;
                        void typeIntoRemote(txt).then((ok) => {
                          if (ok) setTypeText("");
                        });
                      }}
                    />
                  </HStack>
                </div>
              }
            >
              <IconButton label="Type text" variant="ghost" size="sm" icon={<Type size={15} />} />
            </Popover>
            {isTouch ? (
              <IconButton
                label="Keyboard"
                variant="ghost"
                size="sm"
                icon={<Keyboard size={15} />}
                onClick={openSoftKeyboard}
              />
            ) : null}
            <IconButton label="Save screenshot" variant="ghost" size="sm" icon={<Camera size={15} />} onClick={snapshot} />
            <IconButton
              label={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
              variant="ghost"
              size="sm"
              icon={isFullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
              onClick={toggleFullscreen}
            />
            {mine ? (
              <>
                <span className="jord-vnc-hud-sep" />
                <button type="button" className="jord-vnc-hud-handback" onClick={() => void handBack()}>
                  Hand back
                </button>
              </>
            ) : null}
          </div>

          <textarea
            ref={kbInputRef}
            className="jord-vnc-kb"
            aria-label="Remote keyboard"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            onInput={onSoftInput}
          />
        </div>

        <VStack gap={2}>
          <Text type="label" color="secondary">
            Remote workstation
          </Text>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--spacing-3)" }}>
            <ClickableCard label="Browse files" onClick={onOpenFiles} padding={3}>
              <VStack gap={1.5}>
                <FolderOpen size={20} />
                <Text weight="semibold">Files</Text>
                <Text type="supporting" color="secondary">
                  Read ~
                </Text>
              </VStack>
            </ClickableCard>

            <ClickableCard label="Open terminal" onClick={onOpenTerminal} padding={3}>
              <VStack gap={1.5}>
                <Terminal size={20} />
                <Text weight="semibold">Terminal</Text>
                <Text type="supporting" color="secondary">
                  Run shell commands
                </Text>
              </VStack>
            </ClickableCard>
          </div>
        </VStack>
      </VStack>
    </div>
  );
});
