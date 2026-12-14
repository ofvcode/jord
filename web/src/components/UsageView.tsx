import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge, type BadgeVariant } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Card } from "@astryxdesign/core/Card";
import { Divider } from "@astryxdesign/core/Divider";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Grid } from "@astryxdesign/core/Grid";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { IconButton } from "@astryxdesign/core/IconButton";
import { ProgressBar, type ProgressBarVariant } from "@astryxdesign/core/ProgressBar";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
} from "@astryxdesign/core/Table";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { ArrowDown, ArrowUp, Clock, Gauge, RefreshCw, Sparkles } from "lucide-react";
import { api, formatTokens } from "../api";
import type {
  DailyUsageRow,
  ModelUsageRow,
  ProviderQuotaWindow,
  ProviderUsageCard,
  UsageResponse,
} from "../types";
import { ProviderLogo, friendlyModelName, getServerNowMs } from "./chatParts";

const RANGES = [
  { key: "1", label: "24h", days: 1 },
  { key: "7", label: "7d", days: 7 },
  { key: "30", label: "30d", days: 30 },
  { key: "0", label: "All", days: 0 },
] as const;

const PROVIDER_PALETTE = [
  "var(--usage-p0)",
  "var(--usage-p1)",
  "var(--usage-p2)",
  "var(--usage-p3)",
  "var(--usage-p4)",
  "var(--usage-p5)",
];

function useWidth<T extends HTMLElement>(): [(node: T | null) => void, number] {
  const [node, setNode] = useState<T | null>(null);
  const [w, setW] = useState(400);
  useEffect(() => {
    if (!node) return;
    const initial = Math.round(node.clientWidth);
    if (initial > 0) setW(Math.max(240, initial));
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => {
      const next = Math.max(240, Math.round(e.contentRect.width));
      setW((prev) => (prev === next ? prev : next));
    });
    ro.observe(node);
    return () => ro.disconnect();
  }, [node]);
  return [setNode, w];
}

function formatResetCountdown(iso?: string | null): { short: string; exact: string } | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const nowMs = getServerNowMs();
  const diffSec = Math.round((ms - nowMs) / 1000);
  const d = new Date(ms);
  const sameDay = d.toDateString() === new Date(nowMs).toDateString();
  const exact = d.toLocaleString(
    undefined,
    sameDay
      ? { hour: "numeric", minute: "2-digit" }
      : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" },
  );
  if (diffSec <= 0) {
    return { short: "resetting…", exact };
  }
  if (diffSec <= 60) {
    return { short: "resets soon", exact };
  }
  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  let dur = "";
  if (days > 0) dur = hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  else if (hours > 0) dur = mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  else dur = `${mins}m`;
  return { short: `resets in ${dur}`, exact };
}

function formatRelativeAge(ts?: number | null): string {
  if (!ts) return "never";
  const sec = Math.max(0, Math.round(getServerNowMs() / 1000 - ts));
  if (sec < 30) return "just now";
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  return `${Math.floor(sec / 86400)}d ago`;
}

function formatCost(usd: number): string {
  if (!usd || usd <= 0) return "$0";
  if (usd < 0.01) return "<$0.01";
  if (usd >= 100) return `$${Math.round(usd).toLocaleString()}`;
  return `$${usd.toFixed(2)}`;
}

function progressVariantFor(w: ProviderQuotaWindow): ProgressBarVariant {
  if (w.disabled) return "neutral";
  if (w.usedPercent >= 90) return "error";
  if (w.usedPercent >= 70) return "warning";
  return "success";
}

function statusBadgeFor(status: ProviderUsageCard["status"]): {
  label: string;
  variant: BadgeVariant;
} {
  switch (status) {
    case "ready":
      return { label: "Ready", variant: "success" };
    case "warning":
      return { label: "Near limit", variant: "warning" };
    case "limited":
      return { label: "At limit", variant: "error" };
    case "tracked":
      return { label: "Local tracking", variant: "neutral" };
    default:
      return { label: "Unavailable", variant: "neutral" };
  }
}

function QuotaWindowRow({ w }: { w: ProviderQuotaWindow }) {
  const reset = formatResetCountdown(w.resetsAt);
  const pctLabel = w.usedPercent > 0 && w.usedPercent < 1 ? "<1%" : `${Math.round(w.usedPercent)}%`;
  return (
    <div className={`jord-usage-win${w.disabled ? " is-disabled" : ""}`}>
      <div className="jord-usage-win-head">
        <span className="jord-usage-win-label">{w.label}</span>
        <span className="jord-usage-win-right">
          <strong className="jord-usage-win-pct">{pctLabel}</strong>
          <span className="jord-usage-win-sub">
            {w.disabled ? "paused" : "used"}
          </span>
        </span>
      </div>
      <ProgressBar
        label={`${w.label}: ${pctLabel} used`}
        isLabelHidden
        value={Math.max(0, Math.min(100, w.usedPercent))}
        max={100}
        variant={progressVariantFor(w)}
        isDisabled={Boolean(w.disabled)}
      />
      {w.detail || reset ? (
        <div className="jord-usage-win-meta">
          <span>{w.detail || `${Math.round(w.remainingPercent)}% remaining`}</span>
          {reset ? (
            <span className="jord-usage-win-reset" title={reset.exact}>
              <Clock size={11} />
              {reset.short}
              <span className="jord-usage-win-exact"> ({reset.exact})</span>
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ProviderCard({ provider }: { provider: ProviderUsageCard }) {
  const badge = statusBadgeFor(provider.status);
  const hasGroups = provider.windows.some((w) => Boolean(w.group));

  const groupedWindows = useMemo(() => {
    if (!hasGroups) return [{ group: null as string | null, items: provider.windows }];
    const map = new Map<string, ProviderQuotaWindow[]>();
    for (const w of provider.windows) {
      const k = w.group || "Limits";
      const list = map.get(k);
      if (list) list.push(w);
      else map.set(k, [w]);
    }
    return [...map.entries()].map(([group, items]) => ({ group, items }));
  }, [hasGroups, provider.windows]);

  const u = provider.usage;
  const subtitleParts = [
    provider.plan,
    provider.modelCount > 0 ? `${provider.modelCount} models` : null,
  ].filter(Boolean);

  return (
    <Card>
      <VStack gap={3} style={{ height: "100%" }}>
        {/* Header */}
        <HStack justify="between" align="start" gap={2}>
          <HStack gap={3} align="center" style={{ minWidth: 0 }}>
            <ProviderLogo
              model={provider.logoKey}
              size={30}
              fallback={
                <span className="jord-usage-monogram">
                  {provider.name.slice(0, 1).toUpperCase()}
                </span>
              }
            />
            <VStack gap={0} style={{ minWidth: 0 }}>
              <HStack gap={1.5} align="center" wrap="wrap">
                <Heading level={4}>{provider.name}</Heading>
                {provider.isCurrent ? <Badge label="Default" variant="info" /> : null}
              </HStack>
              <Text type="supporting" color="secondary">
                {subtitleParts.length > 0 ? subtitleParts.join(" · ") : provider.slug}
              </Text>
            </VStack>
          </HStack>
          <Badge label={badge.label} variant={badge.variant} />
        </HStack>

        {/* Live quota bars */}
        {provider.windows.length > 0 ? (
          <VStack gap={3}>
            {groupedWindows.map((grp, gi) => (
              <VStack key={grp.group ?? gi} gap={2}>
                {grp.group ? <span className="jord-usage-group-title">{grp.group}</span> : null}
                {grp.items.map((w, wi) => (
                  <QuotaWindowRow key={`${w.group ?? ""}:${w.label}:${wi}`} w={w} />
                ))}
              </VStack>
            ))}
          </VStack>
        ) : provider.quotaSource === "error" ? (
          <div className="jord-usage-note">
            {provider.quotaError || "Could not load live quota."}
          </div>
        ) : (
          <div className="jord-usage-note">
            No live quota API exposed by this provider — showing Hermes usage below.
          </div>
        )}

        {/* Extra callouts (banked resets, PAYG balance, renewal date) */}
        {provider.details.length > 0 ? (
          <HStack gap={1.5} wrap="wrap">
            {provider.details.map((d, idx) => (
              <span key={idx} className="jord-usage-pill">
                <Sparkles size={11} />
                {d}
              </span>
            ))}
          </HStack>
        ) : null}

        <div style={{ flex: 1 }} />

        <Divider />

        {/* Local Hermes telemetry for selected time window */}
        <div className="jord-usage-card-stats">
          <div className="jord-usage-stat-cell">
            <span className="jord-usage-stat-label">Tokens</span>
            <span className="jord-usage-stat-num">{formatTokens(u.totalTokens)}</span>
          </div>
          <div className="jord-usage-stat-cell">
            <span className="jord-usage-stat-label">Calls</span>
            <span className="jord-usage-stat-num">{u.calls.toLocaleString()}</span>
          </div>
          <div className="jord-usage-stat-cell">
            <span className="jord-usage-stat-label">Sessions</span>
            <span className="jord-usage-stat-num">{u.sessions.toLocaleString()}</span>
          </div>
          <div className="jord-usage-stat-cell">
            <span className="jord-usage-stat-label">
              {u.estimatedCostUsd > 0 ? "Est. value" : "Cache hit"}
            </span>
            <span className="jord-usage-stat-num">
              {u.estimatedCostUsd > 0
                ? formatCost(u.estimatedCostUsd)
                : u.totalTokens > 0
                  ? `${Math.round(u.cacheHitRate)}%`
                  : "–"}
            </span>
          </div>
        </div>

        {u.topModels.length > 0 ? (
          <div className="jord-usage-model-chips">
            {u.topModels.slice(0, 3).map((m) => (
              <span
                key={m.model}
                className="jord-usage-model-chip"
                title={`${m.model}: ${formatTokens(m.totalTokens)} tokens (${m.calls} calls)`}
              >
                <span>{friendlyModelName(m.model)}</span>
                <b>{formatTokens(m.totalTokens)}</b>
              </span>
            ))}
          </div>
        ) : null}
      </VStack>
    </Card>
  );
}

function roundedTopRect(x: number, y: number, w: number, h: number, r: number): string {
  if (h <= 0) return "";
  const rr = Math.min(r, h);
  return `M${x} ${y + h}V${y + rr}Q${x} ${y} ${x + rr} ${y}H${x + w - rr}Q${x + w} ${y} ${x + w} ${y + rr}V${y + h}Z`;
}

function DailyUsageChart({
  days,
  providerNames,
}: {
  days: DailyUsageRow[];
  providerNames: Record<string, string>;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);

  const { series, topSlugs } = useMemo(() => {
    const totals = new Map<string, number>();
    for (const d of days) {
      for (const [slug, tok] of Object.entries(d.byProvider)) {
        totals.set(slug, (totals.get(slug) || 0) + tok);
      }
    }
    const sorted = [...totals.entries()].sort((a, b) => b[1] - a[1]);
    const hasOther = sorted.length > PROVIDER_PALETTE.length;
    const keepCount = hasOther ? PROVIDER_PALETTE.length - 1 : PROVIDER_PALETTE.length;
    const kept = sorted.slice(0, keepCount);
    const items = kept.map(([slug], i) => ({
      slug,
      label: providerNames[slug] || slug,
      color: PROVIDER_PALETTE[i % PROVIDER_PALETTE.length],
    }));
    const slugs = new Set(kept.map(([slug]) => slug));
    if (hasOther) {
      items.push({
        slug: "__other__",
        label: "Other",
        color: PROVIDER_PALETTE[PROVIDER_PALETTE.length - 1],
      });
    }
    return { series: items, topSlugs: slugs };
  }, [days, providerNames]);

  if (!days.length) {
    return (
      <Text type="supporting" color="secondary">
        No Hermes model activity recorded in this range.
      </Text>
    );
  }

  const h = 210;
  const pad = { l: 44, r: 10, t: 10, b: 24 };
  const maxTok = Math.max(1000, ...days.map((d) => d.totalTokens));
  const y = (v: number) => pad.t + (1 - v / maxTok) * (h - pad.t - pad.b);
  const slot = (width - pad.l - pad.r) / Math.max(1, days.length);
  const barW = Math.min(28, Math.max(4, slot * 0.62));
  const ticks = [0, maxTok / 2, maxTok];
  const labelEvery = Math.max(1, Math.ceil(days.length / Math.max(2, Math.floor((width - 64) / 68))));
  const hr = hover !== null ? days[hover] : null;

  return (
    <div ref={ref} className="jord-viz">
      <svg width={width} height={h} role="img" aria-label="Daily token usage by provider">
        {ticks.map((v, idx) => (
          <g key={idx}>
            <line
              x1={pad.l}
              x2={width - pad.r}
              y1={y(v)}
              y2={y(v)}
              className={v === 0 ? "jord-viz-axis" : "jord-viz-grid"}
            />
            <text x={pad.l - 6} y={y(v) + 4} className="jord-viz-tick" textAnchor="end">
              {v === 0 ? "0" : formatTokens(Math.round(v))}
            </text>
          </g>
        ))}

        {days.map((d, i) => {
          const cx = pad.l + slot * i + slot / 2;
          let acc = 0;
          const segs = series.map((s) => {
            const v =
              s.slug === "__other__"
                ? Object.entries(d.byProvider).reduce(
                    (sum, [slug, tok]) => (topSlugs.has(slug) ? sum : sum + tok),
                    0,
                  )
                : d.byProvider[s.slug] || 0;
            const top = y(acc + v);
            const bottom = y(acc);
            acc += v;
            return { s, top, height: Math.max(0, bottom - top - (acc > v ? 1.5 : 0)), v };
          });
          const lastIdx = segs.map((sg) => sg.v > 0).lastIndexOf(true);
          return (
            <g
              key={d.date}
              className={`jord-viz-col${hover === i ? " is-hover" : ""}`}
              onPointerEnter={() => setHover(i)}
              onPointerLeave={() => setHover(null)}
            >
              <rect
                x={pad.l + slot * i}
                y={pad.t}
                width={slot}
                height={h - pad.t - pad.b}
                fill="transparent"
              />
              {segs.map((sg, j) =>
                sg.v > 0 ? (
                  <path
                    key={sg.s.slug}
                    className="jord-viz-fill"
                    style={{ fill: sg.s.color }}
                    d={roundedTopRect(
                      cx - barW / 2,
                      sg.top,
                      barW,
                      sg.height,
                      j === lastIdx ? Math.min(4, barW / 2) : 0,
                    )}
                  />
                ) : null,
              )}
              {i % labelEvery === 0 ? (
                <text x={cx} y={h - 6} className="jord-viz-tick" textAnchor="middle">
                  {new Date(`${d.date}T12:00:00`).toLocaleDateString(undefined, {
                    month: "numeric",
                    day: "numeric",
                  })}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>

      {hr ? (
        <div
          className="jord-viz-tip"
          style={{
            left: Math.min(width - 185, Math.max(0, pad.l + slot * (hover ?? 0) + slot)),
            top: 8,
          }}
        >
          <strong>{formatTokens(hr.totalTokens)} tokens</strong>
          <span>
            {new Date(`${hr.date}T12:00:00`).toLocaleDateString(undefined, {
              weekday: "short",
              month: "short",
              day: "numeric",
            })}{" "}
            · {hr.calls.toLocaleString()} calls
          </span>
          {series
            .filter((s) => (hr.byProvider[s.slug] || 0) > 0)
            .map((s) => (
              <span key={s.slug} className="jord-viz-tip-row">
                <i className="key-box" style={{ background: s.color }} />
                <b>{formatTokens(hr.byProvider[s.slug])}</b> {s.label}
              </span>
            ))}
        </div>
      ) : null}

      <div className="jord-viz-legend">
        {series.map((s) => (
          <span key={s.slug}>
            <i className="key-box" style={{ background: s.color }} />
            {s.label}
          </span>
        ))}
      </div>
    </div>
  );
}

type ModelSortKey = "totalTokens" | "calls" | "inputTokens" | "cacheReadTokens" | "outputTokens" | "estimatedCostUsd" | "lastSeen";

function ModelsTable({ models }: { models: ModelUsageRow[] }) {
  const [sort, setSort] = useState<{ key: ModelSortKey; dir: 1 | -1 }>({
    key: "totalTokens",
    dir: -1,
  });

  const rows = useMemo(() => {
    return [...models].sort((a, b) => {
      const av = Number(a[sort.key] ?? 0);
      const bv = Number(b[sort.key] ?? 0);
      return (av > bv ? 1 : av < bv ? -1 : 0) * sort.dir;
    });
  }, [models, sort]);

  const head = (key: ModelSortKey, label: string) => (
    <TableHeaderCell>
      <button
        type="button"
        className="jord-sort-btn"
        onClick={() =>
          setSort((s) => ({ key, dir: s.key === key ? ((-s.dir) as 1 | -1) : -1 }))
        }
      >
        {label}
        {sort.key === key ? (
          sort.dir === 1 ? (
            <ArrowUp size={12} />
          ) : (
            <ArrowDown size={12} />
          )
        ) : null}
      </button>
    </TableHeaderCell>
  );

  if (!models.length) {
    return (
      <Text type="supporting" color="secondary" style={{ padding: "8px 4px" }}>
        No model usage recorded in this range.
      </Text>
    );
  }

  return (
    <div className="jord-daily-table">
      <Table density="compact" dividers="rows" hasHover>
        <TableHeader>
          <TableRow>
            <TableHeaderCell>Model</TableHeaderCell>
            <TableHeaderCell>Provider</TableHeaderCell>
            {head("calls", "Calls")}
            {head("inputTokens", "Input")}
            {head("cacheReadTokens", "Cached")}
            {head("outputTokens", "Output")}
            {head("totalTokens", "Total")}
            {head("estimatedCostUsd", "Est.")}
            {head("lastSeen", "Active")}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((m) => (
            <TableRow key={`${m.provider}:${m.model}`}>
              <TableCell>
                <HStack gap={2} align="center">
                  <ProviderLogo model={`${m.provider}:${m.model}`} size={16} />
                  <span title={m.model} style={{ fontWeight: 500 }}>
                    {friendlyModelName(m.model)}
                  </span>
                </HStack>
              </TableCell>
              <TableCell>
                <Text type="supporting" color="secondary">
                  {m.providerName}
                </Text>
              </TableCell>
              <TableCell>{m.calls.toLocaleString()}</TableCell>
              <TableCell>{formatTokens(m.inputTokens)}</TableCell>
              <TableCell>{m.cacheReadTokens > 0 ? formatTokens(m.cacheReadTokens) : "–"}</TableCell>
              <TableCell>{formatTokens(m.outputTokens)}</TableCell>
              <TableCell>
                <strong>{formatTokens(m.totalTokens)}</strong>
              </TableCell>
              <TableCell>{m.estimatedCostUsd > 0 ? formatCost(m.estimatedCostUsd) : "–"}</TableCell>
              <TableCell>
                <Text type="supporting" color="secondary">
                  {formatRelativeAge(m.lastSeen)}
                </Text>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export const UsageView = memo(function UsageView({ active }: { active: boolean }) {
  const [range, setRange] = useState<string>(() => {
    try {
      return localStorage.getItem("jord.usage.range") || "7";
    } catch {
      return "7";
    }
  });
  const [data, setData] = useState<UsageResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadCtrlRef = useRef<AbortController | null>(null);
  const [, setClockTick] = useState(0);

  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => {
      if (!document.hidden) setClockTick((n) => n + 1);
    }, 30_000);
    return () => window.clearInterval(id);
  }, [active]);

  const load = useCallback(
    async (forceRefresh = false) => {
      loadCtrlRef.current?.abort();
      const ctrl = new AbortController();
      loadCtrlRef.current = ctrl;
      setLoading(true);
      try {
        const days = RANGES.find((r) => r.key === range)?.days ?? 7;
        const res = await api.getUsage(days, forceRefresh, ctrl.signal);
        if (ctrl.signal.aborted) return;
        setData(res);
        setError(null);
      } catch (err) {
        if ((err as Error)?.name === "AbortError") return;
        setError(err instanceof Error ? err.message : "Couldn't load provider usage");
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    },
    [range],
  );

  useEffect(() => () => loadCtrlRef.current?.abort(), []);

  useEffect(() => {
    try {
      localStorage.setItem("jord.usage.range", range);
    } catch {
      /* ignore */
    }
    if (active) void load(false);
  }, [active, load, range]);

  const providerNames = useMemo(() => {
    const map: Record<string, string> = {};
    for (const p of data?.providers || []) map[p.slug] = p.name;
    for (const m of data?.models || []) map[m.provider] = m.providerName;
    return map;
  }, [data]);

  const s = data?.summary;
  const rangeLabel = RANGES.find((r) => r.key === range)?.label ?? "7d";

  return (
    <div className="jord-scroll-page jord-usage-page">
      <VStack gap={4}>
        <HStack justify="between" align="center" gap={2}>
          <VStack gap={0.5}>
            <Heading level={2}>Usage</Heading>
            <Text type="supporting" color="secondary">
              {s
                ? `${s.configuredProviders} providers · ${s.liveQuotaProviders} live quotas · synced ${formatRelativeAge(data?.fetchedAt)}`
                : "Provider quotas and Hermes usage"}
            </Text>
          </VStack>
          <IconButton
            label="Refresh live provider quotas"
            variant="secondary"
            size="md"
            icon={<RefreshCw size={15} />}
            isLoading={loading}
            onClick={() => void load(true)}
          />
        </HStack>

        <SegmentedControl label="Usage range" value={range} onChange={(v) => setRange(v)} size="sm">
          {RANGES.map((r) => (
            <SegmentedControlItem key={r.key} value={r.key} label={r.label} />
          ))}
        </SegmentedControl>

        {error ? <Banner status="error" title="Usage unavailable" description={error} /> : null}

        {!data && !error ? (
          <VStack gap={3}>
            <Grid columns={{ minWidth: 300, max: 2, repeat: "fit" }} gap={4}>
              {[0, 1, 2, 3].map((i) => (
                <Card key={i}>
                  <VStack gap={3}>
                    <Skeleton width="55%" height={18} index={i * 3} />
                    <Skeleton width="100%" height={12} index={i * 3 + 1} />
                    <Skeleton width="82%" height={12} index={i * 3 + 2} />
                  </VStack>
                </Card>
              ))}
            </Grid>
          </VStack>
        ) : null}

        {data && s ? (
          <div className={`jord-usage-body${loading ? " is-refetching" : ""}`}>
            <HStack justify="between" align="center" wrap="wrap" gap={2}>
              <Heading level={3}>Providers</Heading>
              {s.limitedProviders > 0 ? (
                <Badge
                  label={`${s.limitedProviders} at limit`}
                  variant="error"
                />
              ) : null}
            </HStack>

            {data.providers.length === 0 ? (
              <EmptyState
                title="No providers found"
                description="Configure a model provider in Hermes to see quotas and usage here."
                icon={<Gauge size={26} />}
              />
            ) : (
              <Grid columns={{ minWidth: 300, max: 2, repeat: "fit" }} gap={4}>
                {data.providers.map((p) => (
                  <ProviderCard key={p.slug} provider={p} />
                ))}
              </Grid>
            )}

            <Divider />

            <Heading level={3}>
              Hermes overview ({rangeLabel === "All" ? "all time" : `last ${rangeLabel}`})
            </Heading>
            <Grid columns={{ minWidth: 200, max: 4, repeat: "fit" }} gap={4}>
              <Card>
                <VStack gap={1.5}>
                  <Heading level={4}>Total tokens</Heading>
                  <span className="jord-metric-value">{formatTokens(s.totalTokens)}</span>
                  <Text type="supporting" color="secondary">
                    {formatTokens(s.inputTokens)} in · {formatTokens(s.outputTokens)} out
                  </Text>
                </VStack>
              </Card>
              <Card>
                <VStack gap={1.5}>
                  <Heading level={4}>API calls</Heading>
                  <span className="jord-metric-value">{s.apiCalls.toLocaleString()}</span>
                  <Text type="supporting" color="secondary">
                    across {s.sessions.toLocaleString()} {s.sessions === 1 ? "session" : "sessions"}
                  </Text>
                </VStack>
              </Card>
              <Card>
                <VStack gap={1.5}>
                  <Heading level={4}>Cache hit rate</Heading>
                  <span className="jord-metric-value">
                    {Math.round(s.cacheHitRate)}
                    <span className="jord-metric-unit">%</span>
                  </span>
                  <Text type="supporting" color="secondary">
                    {formatTokens(s.cacheReadTokens)} cached reads
                  </Text>
                </VStack>
              </Card>
              <Card>
                <VStack gap={1.5}>
                  <Heading level={4}>Est. API value</Heading>
                  <span className="jord-metric-value">{formatCost(s.estimatedCostUsd)}</span>
                  <Text type="supporting" color="secondary">
                    list-price estimate (excl. subscriptions)
                  </Text>
                </VStack>
              </Card>
            </Grid>

            <Divider />

            <Heading level={3}>Activity</Heading>
            <Card>
              <VStack gap={2}>
                <VStack gap={0.5}>
                  <Heading level={4}>Daily token usage by provider</Heading>
                  <Text type="supporting" color="secondary">
                    {rangeLabel === "All" ? "All recorded days" : `Last ${rangeLabel}`} · includes prompt cache tokens
                  </Text>
                </VStack>
                <DailyUsageChart days={data.daily} providerNames={providerNames} />
              </VStack>
            </Card>

            <Divider />

            <Heading level={3}>Models</Heading>
            <Card>
              <ModelsTable models={data.models} />
            </Card>
          </div>
        ) : null}
      </VStack>
    </div>
  );
});
