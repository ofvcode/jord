import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Popover } from "@astryxdesign/core/Popover";
import { useToast } from "@astryxdesign/core/Toast";
import { Check, ChevronDown, ChevronRight, RefreshCw, Search, X } from "lucide-react";
import { api, onServerUrlChange, shortModelName } from "../api";
import type { ModelOption, ProviderQuotaWindow, ProviderUsageCard } from "../types";
import { ProviderLogo, friendlyModelName } from "./chatParts";
import { groupModelsByProvider, isModelMatch, parseModel } from "./modelGrouping";

const INITIAL_GROUP_LIMIT = 18;
const GROUP_STEP = 30;
const QUOTA_STALE_MS = 45_000;

let cachedUsageProviders: ProviderUsageCard[] | null = null;
let cachedUsageAt = 0;
let inFlightUsage: Promise<ProviderUsageCard[]> | null = null;

onServerUrlChange(() => {
  cachedUsageProviders = null;
  cachedUsageAt = 0;
  inFlightUsage = null;
});

export async function fetchUsageProviders(force = false): Promise<ProviderUsageCard[]> {
  const now = Date.now();
  if (!force && cachedUsageProviders && now - cachedUsageAt < QUOTA_STALE_MS) {
    return cachedUsageProviders;
  }
  if (!force && inFlightUsage) return inFlightUsage;
  const req = api
    .getUsage(7, force)
    .then((res) => {
      const list = Array.isArray(res?.providers) ? res.providers : [];
      cachedUsageProviders = list;
      cachedUsageAt = Date.now();
      return list;
    })
    .finally(() => {
      if (inFlightUsage === req) inFlightUsage = null;
    });
  inFlightUsage = req;
  return req;
}

export interface QuotaSummary {
  /** Tightest remaining % across active windows (drives ring fill & severity color). */
  tightestRem: number;
  /** 5-hour / session remaining %, if the provider reports one. */
  shortRem: number | null;
  /** Weekly remaining %, if the provider reports one. */
  weeklyRem: number | null;
  /** Single-window fallback remaining % (e.g. credit balance). */
  singleRem: number | null;
  /** Short bucket label when provider splits quotas by model family (e.g. "Gemini", "Claude/GPT"). */
  bucketLabel: string | null;
  /** Formatted weekly (or primary bucket) reset in plain English, e.g. "almost 3 days", "8h 28m". */
  weeklyReset: string | null;
  /** Ultra-short reset for compact per-model rows, e.g. "~3d", "8h". */
  weeklyResetCompact: string | null;
  /** Formatted 5-hour / session reset in plain English, e.g. "4h 26m", "almost 5 hrs". */
  shortReset: string | null;
  /** Human-readable tooltip with exact window breakdowns & reset times. */
  tooltip: string;
  /** Whether this provider has separate per-model-family quota groups (e.g. Antigravity). */
  hasModelGroups: boolean;
}

function clampRem(w: ProviderQuotaWindow): number {
  if (typeof w.remainingPercent === "number" && !Number.isNaN(w.remainingPercent)) {
    return Math.max(0, Math.min(100, Math.round(w.remainingPercent)));
  }
  if (typeof w.usedPercent === "number" && !Number.isNaN(w.usedPercent)) {
    return Math.max(0, Math.min(100, Math.round(100 - w.usedPercent)));
  }
  return 100;
}

function formatResetShort(iso?: string | null): string | null {
  if (!iso || iso.startsWith("1970-")) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const diffSec = Math.round((ms - Date.now()) / 1000);
  if (diffSec <= 60) return "soon";
  const d = Math.floor(diffSec / 86400);
  const h = Math.floor((diffSec % 86400) / 3600);
  const m = Math.floor((diffSec % 3600) / 60);
  if (d > 0) return h > 0 ? `${d}d ${h}h` : `${d}d`;
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  return `${m}m`;
}

function formatResetEnglish(iso?: string | null, compact = false): string | null {
  if (!iso || iso.startsWith("1970-")) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const diffSec = Math.round((ms - Date.now()) / 1000);
  if (diffSec <= 60) return "any minute";
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return `${mins} min`;
  const hours = diffSec / 3600;
  if (hours < 20) {
    const wholeH = Math.floor(hours);
    const remM = Math.round((hours - wholeH) * 60);
    if (remM >= 50) {
      const nextH = wholeH + 1;
      if (compact) return `~${nextH}h`;
      return `almost ${nextH} ${nextH === 1 ? "hr" : "hrs"}`;
    }
    if (remM >= 20 && wholeH < 10) {
      return `${wholeH}h ${remM}m`;
    }
    if (compact) return `${wholeH}h`;
    return `${wholeH} ${wholeH === 1 ? "hr" : "hrs"}`;
  }
  const days = hours / 24;
  if (days < 0.96) return compact ? "~1d" : "almost a day";
  if (days < 1.18) return compact ? "1d" : "1 day";
  const floorD = Math.floor(days);
  const frac = days - floorD;
  if (frac >= 0.78) return compact ? `~${floorD + 1}d` : `almost ${floorD + 1} days`;
  if (frac <= 0.22) return compact ? `${floorD}d` : `${floorD} ${floorD === 1 ? "day" : "days"}`;
  const half = Math.round(days * 2) / 2;
  return compact ? `${half}d` : `${half} days`;
}

function modelGroupForId(modelId: string): "gemini" | "claude_gpt" {
  const short = shortModelName(modelId).toLowerCase();
  if (short.includes("gemini")) return "gemini";
  return "claude_gpt";
}

function windowMatchesFamily(w: ProviderQuotaWindow, family: "gemini" | "claude_gpt"): boolean {
  const g = (w.group || "").toLowerCase();
  if (!g) return false;
  if (family === "gemini") return g.includes("gemini");
  return g.includes("claude") || g.includes("gpt") || g.includes("openai");
}

function shortBucketLabel(groupName?: string | null): string | null {
  const g = (groupName || "").trim();
  if (!g) return null;
  const low = g.toLowerCase();
  if (low.includes("gemini")) return "Gemini";
  if (low.includes("claude") || low.includes("gpt") || low.includes("openai")) return "Claude/GPT";
  return g;
}

function summarizeWindows(windows: ProviderQuotaWindow[], hasModelGroups: boolean): QuotaSummary | null {
  if (!windows.length) return null;
  let shortWin: ProviderQuotaWindow | undefined;
  let weeklyWin: ProviderQuotaWindow | undefined;
  let fallbackWin: ProviderQuotaWindow | undefined;

  for (const w of windows) {
    const lbl = (w.label || "").toLowerCase();
    if (!shortWin && (lbl.includes("5-hour") || lbl.includes("5 hour") || lbl.includes("session"))) {
      shortWin = w;
    } else if (!weeklyWin && lbl.includes("week")) {
      weeklyWin = w;
    } else if (!fallbackWin && !w.disabled) {
      fallbackWin = w;
    }
  }
  if (!shortWin && !weeklyWin && !fallbackWin) {
    fallbackWin = windows[0];
  }

  const shortRem = shortWin ? clampRem(shortWin) : null;
  const weeklyRem = weeklyWin ? clampRem(weeklyWin) : null;
  const singleRem = !shortWin && !weeklyWin && fallbackWin ? clampRem(fallbackWin) : null;

  const candidates = [shortRem, weeklyRem, singleRem].filter((v): v is number => v !== null);
  if (!candidates.length) return null;
  const tightestRem = Math.min(...candidates);

  const shortReset = shortWin ? formatResetEnglish(shortWin.resetsAt) : null;
  const primaryResetIso = weeklyWin
    ? weeklyWin.resetsAt
    : singleRem !== null && fallbackWin
      ? fallbackWin.resetsAt
      : null;
  const weeklyReset = primaryResetIso ? formatResetEnglish(primaryResetIso) : null;
  const weeklyResetCompact = primaryResetIso ? formatResetEnglish(primaryResetIso, true) : null;
  const shortExact = shortWin ? formatResetShort(shortWin.resetsAt) : null;
  const weeklyExact = primaryResetIso ? formatResetShort(primaryResetIso) : null;
  const bucketLabel = hasModelGroups
    ? shortBucketLabel(weeklyWin?.group || shortWin?.group || fallbackWin?.group)
    : null;

  const tipParts: string[] = [];
  if (shortWin && shortRem !== null) {
    tipParts.push(`5h: ${shortRem}% left${shortExact ? ` (resets ${shortExact === "soon" ? "soon" : `in ${shortExact}`})` : ""}`);
  }
  if (weeklyWin && weeklyRem !== null) {
    tipParts.push(`Weekly: ${weeklyRem}% left${weeklyExact ? ` (resets ${weeklyExact === "soon" ? "soon" : `in ${weeklyExact}`})` : ""}`);
  }
  if (singleRem !== null && fallbackWin) {
    tipParts.push(`${fallbackWin.label || "Quota"}: ${singleRem}% left${weeklyExact ? ` (resets ${weeklyExact === "soon" ? "soon" : `in ${weeklyExact}`})` : ""}`);
  }

  return {
    tightestRem,
    shortRem,
    weeklyRem,
    singleRem,
    bucketLabel,
    weeklyReset,
    weeklyResetCompact,
    shortReset,
    tooltip: tipParts.join(" · "),
    hasModelGroups,
  };
}

function findUsageCard(
  providerKey: string,
  cards: ProviderUsageCard[],
): ProviderUsageCard | undefined {
  const bare = providerKey.startsWith("custom:") ? providerKey.slice(7) : providerKey;
  return cards.find((p) => p.slug === providerKey || p.slug === bare);
}

export function getQuotaForModel(
  modelId: string,
  cards: ProviderUsageCard[],
): QuotaSummary | null {
  if (!modelId || !cards.length) return null;
  const parsed = parseModel({ id: modelId, name: modelId });
  return getQuotaForProvider(parsed.providerKey, cards, modelId, modelId);
}

/** Extract family + short account badge for multi-account providers like `Antigravity (Account 3)`. */
export function parseAccountFamily(label: string): { family: string; badge: string } | null {
  const m = label.match(/^(.+?)\s*\((?:Account\s*|#)(\d+)\)$/i);
  if (!m) return null;
  return { family: m[1].trim(), badge: m[2] };
}

export interface SiblingAccountSuggestion {
  currentLabel: string;
  currentRem: number;
  targetModelId: string;
  targetLabel: string;
  targetBadge: string;
  targetRem: number;
}

/** When the active model is low on quota (<= 5%), find the highest-headroom sibling account offering it. */
export function findBetterSiblingAccount(
  activeModelId: string,
  models: ModelOption[],
  cards: ProviderUsageCard[],
  lowThreshold = 5,
): SiblingAccountSuggestion | null {
  if (!activeModelId || !models.length || !cards.length) return null;
  const curParsed = parseModel({ id: activeModelId, name: activeModelId });
  const curFam = parseAccountFamily(curParsed.providerLabel);
  if (!curFam) return null;
  const curQuota = getQuotaForProvider(curParsed.providerKey, cards, activeModelId, activeModelId);
  if (!curQuota || curQuota.tightestRem > lowThreshold) return null;

  const curShort = shortModelName(activeModelId).toLowerCase();
  const { providerGroups: groups } = groupModelsByProvider(models, "", activeModelId);
  let best: SiblingAccountSuggestion | null = null;
  for (const g of groups) {
    if (g.key === curParsed.providerKey) continue;
    const fam = parseAccountFamily(g.label);
    if (!fam || fam.family.toLowerCase() !== curFam.family.toLowerCase()) continue;
    // Prefer exact same model slug on the sibling account, else first model in same family (Gemini vs Claude/GPT)
    const curModelFamily = modelGroupForId(activeModelId);
    const matched =
      g.items.find((it) => shortModelName(it.model.id).toLowerCase() === curShort) ??
      g.items.find((it) => modelGroupForId(it.model.id) === curModelFamily) ??
      g.items[0];
    if (!matched) continue;
    const q = getQuotaForProvider(g.key, cards, matched.model.id, matched.model.id);
    if (!q || q.tightestRem <= curQuota.tightestRem + 5) continue;
    if (!best || q.tightestRem > best.targetRem) {
      best = {
        currentLabel: curParsed.providerLabel,
        currentRem: curQuota.tightestRem,
        targetModelId: matched.model.id,
        targetLabel: g.label,
        targetBadge: fam.badge,
        targetRem: q.tightestRem,
      };
    }
  }
  return best;
}

function getQuotaForProvider(
  providerKey: string,
  cards: ProviderUsageCard[],
  modelId?: string,
  activeModelId?: string,
): QuotaSummary | null {
  const card = findUsageCard(providerKey, cards);
  if (!card || !card.windows || card.windows.length === 0) return null;

  const groupNames = Array.from(
    new Set(card.windows.map((w) => (w.group || "").trim()).filter(Boolean)),
  );
  const hasModelGroups = groupNames.length > 1;

  if (!hasModelGroups) {
    return summarizeWindows(card.windows, false);
  }

  // Specific model requested: filter to its exact quota bucket (Gemini vs Claude/GPT)
  if (modelId) {
    const fam = modelGroupForId(modelId);
    const matched = card.windows.filter((w) => windowMatchesFamily(w, fam));
    if (matched.length) return summarizeWindows(matched, true);
  }

  // Provider header: if this provider owns the active model, show that bucket;
  // otherwise show whichever bucket has the tightest remaining % (most informative).
  if (activeModelId) {
    const activeProv = parseModel({ id: activeModelId, name: activeModelId }).providerKey;
    if (activeProv === providerKey) {
      const fam = modelGroupForId(activeModelId);
      const matched = card.windows.filter((w) => windowMatchesFamily(w, fam));
      if (matched.length) return summarizeWindows(matched, true);
    }
  }

  let best: QuotaSummary | null = null;
  for (const gName of groupNames) {
    const gWins = card.windows.filter((w) => (w.group || "").trim() === gName);
    const s = summarizeWindows(gWins, true);
    if (s && (!best || s.tightestRem < best.tightestRem)) {
      best = s;
    }
  }
  return best || summarizeWindows(card.windows, true);
}

function remSeverity(rem: number): "ok" | "warn" | "err" {
  if (rem <= 10) return "err";
  if (rem <= 40) return "warn";
  return "ok";
}

function QuotaRing({ rem, size = 14 }: { rem: number; size?: number }) {
  const r = 5.5;
  const circ = 2 * Math.PI * r;
  const filled = (Math.max(0, Math.min(100, rem)) / 100) * circ;
  const sev = remSeverity(rem);
  return (
    <svg
      className={`jord-q-ring is-${sev}`}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden="true"
    >
      <circle className="jord-q-ring-bg" cx="8" cy="8" r={r} />
      {filled > 0 ? (
        <circle
          className="jord-q-ring-fg"
          cx="8"
          cy="8"
          r={r}
          strokeDasharray={`${filled.toFixed(2)} ${circ.toFixed(2)}`}
          transform="rotate(-90 8 8)"
        />
      ) : null}
    </svg>
  );
}

function formatResetPhrase(reset: string): string {
  return reset === "any minute" ? "resets any minute" : `resets in ${reset}`;
}

function formatBucketResetLine(quota: QuotaSummary): string | null {
  const parts: string[] = [];
  if (quota.weeklyReset) {
    const prefix = quota.bucketLabel ? `${quota.bucketLabel} ` : "";
    parts.push(`${prefix}${formatResetPhrase(quota.weeklyReset)}`);
  }
  if (quota.shortReset) {
    if (parts.length > 0) {
      parts.push(quota.shortReset === "any minute" ? "5h any minute" : `5h in ${quota.shortReset}`);
    } else {
      const prefix = quota.bucketLabel ? `${quota.bucketLabel} 5h ` : "5h ";
      parts.push(`${prefix}${formatResetPhrase(quota.shortReset)}`);
    }
  }
  if (!parts.length) return null;
  const text = parts.join(" · ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function QuotaNumbers({
  quota,
  compact = false,
  showReset = false,
}: {
  quota: QuotaSummary;
  compact?: boolean;
  showReset?: boolean;
}) {
  const resetSuffix =
    showReset && quota.weeklyResetCompact && (quota.weeklyRem === null || quota.weeklyRem < 100) ? (
      <>
        <span className="jord-q-sep">·</span>
        <span className="jord-q-reset">{quota.weeklyResetCompact}</span>
      </>
    ) : null;

  if (quota.shortRem !== null && quota.weeklyRem !== null) {
    // When both 5h and weekly are 100% on a compact model row, keep it ultra-clean
    if (compact && quota.shortRem === 100 && quota.weeklyRem === 100) {
      return <span className="jord-q-num is-ok">100%</span>;
    }
    return (
      <span className="jord-q-pair">
        <span className={`jord-q-num is-${remSeverity(quota.shortRem)}`}>{quota.shortRem}%</span>
        <span className="jord-q-sep">·</span>
        <span className={`jord-q-wk is-${remSeverity(quota.weeklyRem)}`}>{quota.weeklyRem}%w</span>
        {resetSuffix}
      </span>
    );
  }
  if (quota.weeklyRem !== null) {
    return (
      <span className="jord-q-pair">
        <span className={`jord-q-num is-${remSeverity(quota.weeklyRem)}`}>{quota.weeklyRem}%w</span>
        {resetSuffix}
      </span>
    );
  }
  if (quota.shortRem !== null) {
    return <span className={`jord-q-num is-${remSeverity(quota.shortRem)}`}>{quota.shortRem}%</span>;
  }
  if (quota.singleRem !== null) {
    return (
      <span className="jord-q-pair">
        <span className={`jord-q-num is-${remSeverity(quota.singleRem)}`}>{quota.singleRem}%</span>
        {resetSuffix}
      </span>
    );
  }
  return null;
}

export const ModelPickerPopover = memo(function ModelPickerPopover({
  activeModel,
  models,
  isDesktop,
  onSelectModel,
  onFallbackOpenControls,
}: {
  activeModel: string;
  models: ModelOption[];
  isDesktop: boolean;
  onSelectModel?: (modelId: string, setAsDefault: boolean) => Promise<void>;
  onFallbackOpenControls: () => void;
}) {
  const showToast = useToast();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [expandedProviders, setExpandedProviders] = useState<string[] | null>(null);
  const [groupLimits, setGroupLimits] = useState<Record<string, number>>({});
  const [saving, setSaving] = useState(false);
  const [usageProviders, setUsageProviders] = useState<ProviderUsageCard[]>(
    () => cachedUsageProviders || [],
  );
  const [refreshingQuota, setRefreshingQuota] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const loadQuota = useCallback((force = false) => {
    if (force) setRefreshingQuota(true);
    void fetchUsageProviders(force)
      .then((list) => setUsageProviders(list))
      .catch(() => {})
      .finally(() => {
        if (force) setRefreshingQuota(false);
      });
  }, []);

  // Load cached/live quotas quietly on mount and refresh whenever a turn finishes / quota_delta arrives
  useEffect(() => {
    loadQuota(false);
    const onQuotaUpdated = () => {
      cachedUsageAt = 0;
      loadQuota(false);
    };
    window.addEventListener("jord:quota-updated", onQuotaUpdated);
    return () => window.removeEventListener("jord:quota-updated", onQuotaUpdated);
  }, [loadQuota]);

  const [collapsedInSearch, setCollapsedInSearch] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    setCollapsedInSearch(new Set());
  }, [deferredSearch]);

  useEffect(() => {
    if (!open) {
      setSearch("");
      setExpandedProviders(null);
      setGroupLimits({});
      setCollapsedInSearch(new Set());
      return;
    }
    loadQuota(false);
    if (isDesktop) {
      const t = window.setTimeout(() => searchInputRef.current?.focus(), 30);
      return () => window.clearTimeout(t);
    }
  }, [open, isDesktop, loadQuota]);

  // Intercept Escape at native capture level when search has text so Popover's document listener doesn't dismiss it
  useEffect(() => {
    if (!open) return;
    const onKeyCapture = (e: KeyboardEvent) => {
      if (e.key === "Escape" && searchInputRef.current && document.activeElement === searchInputRef.current && searchInputRef.current.value) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setSearch("");
      }
    };
    document.addEventListener("keydown", onKeyCapture, true);
    return () => document.removeEventListener("keydown", onKeyCapture, true);
  }, [open]);

  const activeShort = useMemo(() => shortModelName(activeModel), [activeModel]);
  const isSearching = deferredSearch.trim().length > 0;

  const activeModelQuota = useMemo(() => {
    if (!activeModel || usageProviders.length === 0) return null;
    const provKey = parseModel({ id: activeModel, name: activeModel }).providerKey;
    return getQuotaForProvider(provKey, usageProviders, activeModel, activeModel);
  }, [activeModel, usageProviders]);

  const { providerGroups, activeProviderKey } = useMemo(() => {
    if (!open) {
      return { providerGroups: [], activeProviderKey: "" };
    }
    return groupModelsByProvider(models, deferredSearch, activeModel);
  }, [open, models, deferredSearch, activeModel]);

  const provQuotaMap = useMemo(() => {
    const map = new Map<string, QuotaSummary | null>();
    if (!open || usageProviders.length === 0) return map;
    for (const g of providerGroups) {
      map.set(g.key, getQuotaForProvider(g.key, usageProviders, undefined, activeModel));
    }
    return map;
  }, [open, providerGroups, usageProviders, activeModel]);

  // Group multi-account providers (e.g., Antigravity Account 1/2/3) into a 1-click quick-switch bar
  const multiAccountFamilies = useMemo(() => {
    if (!open || isSearching) return [];
    const byFam = new Map<
      string,
      Array<{
        groupKey: string;
        label: string;
        badge: string;
        hasActive: boolean;
        quota: QuotaSummary | null;
        bestModelId: string;
      }>
    >();
    const curShort = shortModelName(activeModel).toLowerCase();
    for (const g of providerGroups) {
      const fam = parseAccountFamily(g.label);
      if (!fam) continue;
      const matched =
        g.items.find((it) => shortModelName(it.model.id).toLowerCase() === curShort) ?? g.items[0];
      if (!matched) continue;
      const list = byFam.get(fam.family) || [];
      list.push({
        groupKey: g.key,
        label: g.label,
        badge: fam.badge,
        hasActive: g.hasActive,
        quota: provQuotaMap.get(g.key) ?? null,
        bestModelId: matched.model.id,
      });
      byFam.set(fam.family, list);
    }
    return [...byFam.entries()]
      .filter(([, accs]) => accs.length >= 2)
      .map(([family, accounts]) => ({ family, accounts }));
  }, [activeModel, isSearching, open, provQuotaMap, providerGroups]);

  const openSet = useMemo(() => {
    if (isSearching) {
      const s = new Set<string>();
      for (const g of providerGroups) {
        if (!collapsedInSearch.has(g.key)) s.add(g.key);
      }
      return s;
    }
    if (expandedProviders !== null) return new Set(expandedProviders);
    return new Set(activeProviderKey ? [activeProviderKey] : []);
  }, [isSearching, collapsedInSearch, expandedProviders, providerGroups, activeProviderKey]);

  const toggleProvider = (key: string) => {
    if (isSearching) {
      setCollapsedInSearch((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
      return;
    }
    setExpandedProviders((prev) => {
      const cur = new Set(prev ?? (activeProviderKey ? [activeProviderKey] : []));
      if (cur.has(key)) cur.delete(key);
      else cur.add(key);
      return Array.from(cur);
    });
  };

  const pickModel = async (modelId: string) => {
    if (!onSelectModel) return;
    setSaving(true);
    try {
      await onSelectModel(modelId, true);
      setOpen(false);
      showToast({
        body: `Switched to ${friendlyModelName(modelId)}`,
        type: "info",
      });
    } catch {
      showToast({ body: "Failed to switch model", type: "error" });
    } finally {
      setSaving(false);
    }
  };

  if (!onSelectModel || models.length === 0) {
    return (
      <button
        type="button"
        className="jord-model-pill"
        onClick={onFallbackOpenControls}
        aria-label="Model and settings"
      >
        <ProviderLogo model={activeModel} size={15} />
        <span className="jord-model-pill-name">{friendlyModelName(activeModel)}</span>
      </button>
    );
  }

  return (
    <Popover
      placement="above"
      alignment="start"
      padding={1.5}
      label="Switch model"
      isOpen={open}
      onOpenChange={setOpen}
      content={
        <div className="jord-model-menu">
          <div className="jord-model-search-wrap">
            <Search size={13} className="jord-model-search-ic" aria-hidden="true" />
            <input
              ref={searchInputRef}
              type="text"
              className="jord-model-search-input"
              placeholder={`Search ${models.length} models…`}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search ? (
              <button
                type="button"
                className="jord-model-search-clear"
                aria-label="Clear search"
                onClick={() => {
                  setSearch("");
                  searchInputRef.current?.focus();
                }}
              >
                <X size={12} />
              </button>
            ) : null}
          </div>

          {multiAccountFamilies.length > 0 ? (
            <div className="jord-acct-strip" role="group" aria-label="Quick account switch">
              {multiAccountFamilies.map(({ family, accounts }) => (
                <div key={family} className="jord-acct-strip-row">
                  <span className="jord-acct-strip-fam">{family}</span>
                  <div className="jord-acct-pills">
                    {accounts.map((acc) => {
                      const rem = acc.quota ? acc.quota.tightestRem : null;
                      const sev = rem === null ? "" : rem <= 15 ? " is-lo" : rem <= 45 ? " is-mid" : " is-hi";
                      return (
                        <button
                          key={acc.groupKey}
                          type="button"
                          disabled={saving}
                          title={acc.quota ? `${acc.label} — ${acc.quota.tooltip}` : acc.label}
                          className={`jord-acct-pill${acc.hasActive ? " is-active" : ""}${sev}`}
                          onClick={() => void pickModel(acc.bestModelId)}
                        >
                          <span className="jord-acct-pill-num">#{acc.badge}</span>
                          {rem !== null ? <span className="jord-acct-pill-pct">{rem}%</span> : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          <div className="jord-model-list" role="listbox" aria-label="Models">
            {providerGroups.length === 0 ? (
              <div className="jord-model-empty">No models matching “{search}”</div>
            ) : (
              providerGroups.map((group) => {
                const isExpanded = openSet.has(group.key);
                const limit = groupLimits[group.key] ?? INITIAL_GROUP_LIMIT;
                const shown = isExpanded ? group.items.slice(0, limit) : [];
                const remaining = group.items.length - shown.length;
                const provQuota = provQuotaMap.get(group.key) ?? null;
                const resetLine = provQuota ? formatBucketResetLine(provQuota) : null;
                return (
                  <div key={group.key} className="jord-model-group">
                    <button
                      type="button"
                      className={`jord-model-group-hdr${group.hasActive ? " has-active" : ""}${resetLine ? " has-reset" : ""}`}
                      aria-expanded={isExpanded}
                      title={provQuota?.tooltip || undefined}
                      onClick={() => toggleProvider(group.key)}
                    >
                      <span className="jord-model-group-main">
                        {isExpanded ? (
                          <ChevronDown size={12} className="jord-model-group-chev" />
                        ) : (
                          <ChevronRight size={12} className="jord-model-group-chev" />
                        )}
                        <span className="jord-model-group-label">{group.label}</span>
                        {group.hasActive ? (
                          <span className="jord-model-group-dot" aria-hidden="true" />
                        ) : null}
                        {provQuota ? (
                          <span className="jord-model-group-quota">
                            <QuotaRing rem={provQuota.tightestRem} size={13} />
                            <QuotaNumbers quota={provQuota} />
                          </span>
                        ) : (
                          <span className="jord-model-group-count">{group.items.length}</span>
                        )}
                      </span>
                      {resetLine ? (
                        <span className="jord-model-group-reset">{resetLine}</span>
                      ) : null}
                    </button>

                    {isExpanded ? (
                      <div className="jord-model-group-items">
                        {shown.map(({ model: m, displayName }) => {
                          const selected = isModelMatch(m.id, activeModel, activeShort);
                          const rowQuota = provQuota?.hasModelGroups
                            ? getQuotaForProvider(group.key, usageProviders, m.id, activeModel)
                            : null;
                          return (
                            <button
                              key={m.id}
                              type="button"
                              role="option"
                              aria-selected={selected}
                              disabled={saving}
                              title={rowQuota?.tooltip || provQuota?.tooltip || displayName}
                              className={`jord-model-option${selected ? " is-selected" : ""}`}
                              onClick={async () => {
                                if (selected) {
                                  setOpen(false);
                                  return;
                                }
                                setSaving(true);
                                try {
                                  await onSelectModel(m.id, true);
                                  setOpen(false);
                                  showToast({
                                    body: `Switched to ${friendlyModelName(m.id)}`,
                                    type: "info",
                                  });
                                } catch {
                                  showToast({ body: "Failed to switch model", type: "error" });
                                } finally {
                                  setSaving(false);
                                }
                              }}
                            >
                              <ProviderLogo model={m.id} size={13.5} />
                              <span className="jord-model-option-name">{displayName}</span>
                              {rowQuota ? (
                                <span className="jord-model-option-quota">
                                  <QuotaNumbers quota={rowQuota} compact showReset />
                                </span>
                              ) : null}
                              {selected ? (
                                <Check size={13} className="jord-model-option-chk" />
                              ) : null}
                            </button>
                          );
                        })}
                        {remaining > 0 ? (
                          <button
                            type="button"
                            className="jord-model-more"
                            onClick={() =>
                              setGroupLimits((prev) => ({
                                ...prev,
                                [group.key]: limit + GROUP_STEP,
                              }))
                            }
                          >
                            Show {Math.min(remaining, GROUP_STEP)} more ({remaining} left)
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })
            )}
          </div>

          <div className="jord-model-footer">
            <span className="jord-model-footer-hint">Quota left · 5h · weekly (w)</span>
            <button
              type="button"
              className={`jord-model-refresh${refreshingQuota ? " is-spinning" : ""}`}
              aria-label="Refresh usage quotas"
              title="Refresh live quotas"
              disabled={refreshingQuota}
              onClick={() => loadQuota(true)}
            >
              <RefreshCw size={11.5} />
            </button>
          </div>
        </div>
      }
    >
      <button
        type="button"
        className="jord-model-pill"
        aria-label="Switch model"
        aria-expanded={open}
        title={
          activeModelQuota
            ? `${friendlyModelName(activeModel)} — ${activeModelQuota.tooltip}`
            : friendlyModelName(activeModel)
        }
      >
        <ProviderLogo model={activeModel} size={15} />
        <span className="jord-model-pill-name">{friendlyModelName(activeModel)}</span>
        {activeModelQuota ? (
          <span
            className={`jord-model-pill-quota is-${remSeverity(activeModelQuota.tightestRem)}`}
          >
            {activeModelQuota.shortRem !== null && activeModelQuota.weeklyRem !== null
              ? `${activeModelQuota.shortRem}%·${activeModelQuota.weeklyRem}%w`
              : activeModelQuota.weeklyRem !== null
                ? `${activeModelQuota.weeklyRem}%w`
                : `${activeModelQuota.tightestRem}%`}
          </span>
        ) : null}
        <ChevronDown size={12} className="jord-effort-chev" />
      </button>
    </Popover>
  );
});
