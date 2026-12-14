import { shortModelName } from "../api";
import type { ModelOption } from "../types";

export interface ParsedModel {
  model: ModelOption;
  providerKey: string;
  providerLabel: string;
  displayName: string;
}

export interface ProviderGroup {
  key: string;
  label: string;
  items: ParsedModel[];
  hasActive: boolean;
}

export const PROVIDER_ORDER: Record<string, number> = {
  "antigravity-acp": 0,
  anthropic: 3,
  "openai-codex": 4,
  "xai-oauth": 5,
  "custom:nanogpt": 6,
  "custom:abliteration": 7,
};

export const PROVIDER_LABELS: Record<string, string> = {
  "antigravity-acp": "Antigravity",
  anthropic: "Anthropic",
  "openai-codex": "OpenAI / Codex",
  "xai-oauth": "xAI Grok",
  "custom:nanogpt": "NanoGPT",
  "custom:abliteration": "Abliteration",
};

export const FLAGSHIP_LAB_ORDER: Record<string, number> = {
  openai: 0,
  anthropic: 1,
  google: 2,
  "x-ai": 3,
  deepseek: 4,
  qwen: 5,
  meta: 6,
  "meta-llama": 6,
  mistralai: 7,
  moonshotai: 8,
  "z-ai": 9,
};

export function isModelMatch(
  candidateId: string,
  activeModel: string,
  activeShort: string,
): boolean {
  if (!activeModel) return false;
  if (candidateId === activeModel) return true;
  return !activeModel.includes(":") && shortModelName(candidateId) === activeShort;
}

export function formatModelWithProvider(modelId: string): string {
  if (!modelId) return "default";
  const parts = modelId.split(":");
  if (parts.length < 2) return modelId;
  const provKey = parts[0] === "custom" && parts.length >= 2 ? `${parts[0]}:${parts[1]}` : parts[0];
  const label = PROVIDER_LABELS[provKey];
  const short = shortModelName(modelId);
  return label ? `${label} · ${short}` : short;
}

export function parseModel(m: ModelOption): ParsedModel {
  const parts = m.id.split(":");
  const providerKey =
    parts[0] === "custom" && parts.length >= 2 ? `${parts[0]}:${parts[1]}` : parts[0] || "other";

  let providerLabel = PROVIDER_LABELS[providerKey];
  if (!providerLabel) {
    const raw = parts[0] === "custom" && parts[1] ? parts[1] : providerKey;
    providerLabel = raw.charAt(0).toUpperCase() + raw.slice(1);
  }

  let displayName = m.name;
  const dotIdx = displayName.indexOf(" · ");
  if (dotIdx !== -1) {
    displayName = displayName.slice(dotIdx + 3).trim();
  } else if (parts[0] === "custom" && parts.length >= 3) {
    displayName = parts.slice(2).join(":");
  } else if (parts.length >= 2) {
    displayName = parts.slice(1).join(":");
  }

  return { model: m, providerKey, providerLabel, displayName };
}

export function groupModelsByProvider(
  models: ModelOption[],
  searchQuery: string,
  activeModel: string,
): {
  providerGroups: ProviderGroup[];
  totalMatched: number;
  activeProviderKey: string;
} {
  const q = searchQuery.trim().toLowerCase();
  const activeShort = shortModelName(activeModel);
  const map = new Map<string, ProviderGroup>();
  let matchedCount = 0;
  let detectedActiveProvider = "";

  for (const m of models) {
    const parsed = parseModel(m);
    const isSelected = isModelMatch(m.id, activeModel, activeShort);
    if (isSelected && !detectedActiveProvider) {
      detectedActiveProvider = parsed.providerKey;
    }
    if (
      q &&
      !parsed.displayName.toLowerCase().includes(q) &&
      !parsed.providerLabel.toLowerCase().includes(q) &&
      !m.id.toLowerCase().includes(q)
    ) {
      continue;
    }
    matchedCount += 1;
    let group = map.get(parsed.providerKey);
    if (!group) {
      group = {
        key: parsed.providerKey,
        label: parsed.providerLabel,
        items: [],
        hasActive: false,
      };
      map.set(parsed.providerKey, group);
    }
    if (isSelected) group.hasActive = true;
    group.items.push(parsed);
  }

  const groups = Array.from(map.values()).sort((a, b) => {
    const oa = PROVIDER_ORDER[a.key] ?? 99;
    const ob = PROVIDER_ORDER[b.key] ?? 99;
    if (oa !== ob) return oa - ob;
    return a.label.localeCompare(b.label);
  });

  for (const g of groups) {
    if (g.key === "custom:nanogpt") {
      g.items.sort((a, b) => {
        const labA = a.displayName.includes("/") ? a.displayName.split("/")[0].toLowerCase() : "";
        const labB = b.displayName.includes("/") ? b.displayName.split("/")[0].toLowerCase() : "";
        const rankA = FLAGSHIP_LAB_ORDER[labA] ?? 99;
        const rankB = FLAGSHIP_LAB_ORDER[labB] ?? 99;
        if (rankA !== rankB) return rankA - rankB;
        return a.displayName.localeCompare(b.displayName);
      });
    }
    const activeIdx = g.items.findIndex((p) =>
      isModelMatch(p.model.id, activeModel, activeShort),
    );
    if (activeIdx > 0) {
      const [activeItem] = g.items.splice(activeIdx, 1);
      g.items.unshift(activeItem);
    }
  }

  return {
    providerGroups: groups,
    totalMatched: matchedCount,
    activeProviderKey: detectedActiveProvider || groups[0]?.key || "",
  };
}
