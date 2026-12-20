import { Component, memo, useEffect, useState, type ErrorInfo, type ReactNode } from "react";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { HStack } from "@astryxdesign/core/HStack";
import { VStack } from "@astryxdesign/core/VStack";
import { Clock, RefreshCw, Settings, WifiOff } from "lucide-react";
import { getServerNowMs } from "../chatParts";
import { extensions } from "../../extensions";
import type { SessionWakeup } from "../../types";
import { formatCompactCountdown } from "./appHelpers";

export class ViewErrorBoundary extends Component<
  { resetKey: string; children: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[Jord] View render error:", error, info.componentStack);
  }

  componentDidUpdate(prevProps: { resetKey: string }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  render() {
    if (this.state.error) {
      return (
        <VStack
          gap={3}
          align="stretch"
          justify="center"
          style={{ flex: 1, height: "100%", paddingInline: "20px", maxWidth: 520, marginInline: "auto" }}
        >
          <Banner
            status="error"
            title="Something went wrong rendering this view"
            description={this.state.error.message || "Unexpected render error"}
          />
          <HStack gap={2}>
            <Button label="Try again" variant="primary" onClick={() => this.setState({ error: null })} />
            <Button label="Reload app" variant="secondary" onClick={() => window.location.reload()} />
          </HStack>
        </VStack>
      );
    }
    return this.props.children;
  }
}

export const MobileTopbarTelemetry = memo(function MobileTopbarTelemetry({
  usedTokens,
  contextWindow,
}: {
  usedTokens?: number;
  contextWindow?: number;
}) {
  const Telemetry = extensions.Telemetry;
  const usedTok = Math.max(0, usedTokens || 0);
  const maxTok = Math.max(1, contextWindow || 200_000);
  const ctxPct = usedTok > 0 ? Math.min(100, Math.round((Math.min(usedTok, maxTok) / maxTok) * 100)) : 0;
  if (!Telemetry && ctxPct <= 0) return null;
  const ctxLevel = ctxPct > 70 ? "danger" : ctxPct >= 30 ? "warn" : "ok";
  return (
    <span className="jord-topbar-telemetry">
      {Telemetry && <Telemetry hasContext={ctxPct > 0} />}
      {ctxPct > 0 ? (
        <span className="jord-topbar-ctx" data-level={ctxLevel}>
          {ctxPct}%
        </span>
      ) : null}
    </span>
  );
});

export function SidebarWakeupCountdown({ wakeup, count }: { wakeup: SessionWakeup; count: number }) {
  const [nowMs, setNowMs] = useState(() => getServerNowMs());
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!document.hidden) setNowMs(getServerNowMs());
    }, 30_000);
    return () => window.clearInterval(id);
  }, []);
  const rel = formatCompactCountdown(wakeup.fireAt, nowMs);
  const title =
    count > 1
      ? `${wakeup.fireAtLocal} · ${wakeup.reason} (+${count - 1} more)`
      : `${wakeup.fireAtLocal} · ${wakeup.reason}`;
  return (
    <span className="jord-drawer-wakeup" title={title} aria-label={`Wakeup in ${rel}`}>
      <Clock size={10.5} aria-hidden="true" />
      <span>{rel}</span>
    </span>
  );
}

export const DesktopConnectionBanner = memo(function DesktopConnectionBanner({
  connectionError,
  wsState,
  serverUrl,
  onRetry,
  onOpenServerSettings,
}: {
  connectionError: string | null;
  wsState: "connected" | "reconnecting";
  serverUrl: string;
  onRetry: () => void;
  onOpenServerSettings: () => void;
}) {
  if (!connectionError && wsState !== "reconnecting") return null;
  const offline = Boolean(connectionError);
  return (
    <div className={`jord-conn-banner${offline ? " is-offline" : " is-reconnecting"}`} role="status">
      <span className="jord-conn-banner-msg">
        <WifiOff size={13} aria-hidden="true" />
        <span>
          {offline
            ? `Cannot reach ${serverUrl} — ${connectionError}`
            : `Reconnecting to ${serverUrl}…`}
        </span>
      </span>
      <span className="jord-conn-banner-actions">
        <button type="button" className="jord-conn-banner-btn" onClick={onRetry}>
          <RefreshCw size={12} aria-hidden="true" />
          <span>Retry</span>
        </button>
        <button type="button" className="jord-conn-banner-btn" onClick={onOpenServerSettings}>
          <Settings size={12} aria-hidden="true" />
          <span>Server</span>
        </button>
      </span>
    </div>
  );
});
