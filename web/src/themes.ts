import { defineTheme, type DefinedTheme, type ThemeMode } from "@astryxdesign/core/theme";
import {
  catppuccinMocha,
  githubDark,
  nord,
  oneDarkPro,
  tokyoNight,
  type SyntaxThemeDefinition,
} from "@astryxdesign/core/theme/syntax";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";

export const githubMidnightTheme = defineTheme({
  name: "github-midnight",
  extends: neutralTheme,
  syntax: githubDark,
  tokens: {
    "--color-background-body": "#010409",
    "--color-background-surface": "#0d1117",
    "--color-background-card": "#0d1117",
    "--color-background-popover": "#161b22",
    "--color-background-muted": "#161b22",
    "--color-background-inverted": "#ffffff",
    "--color-text-primary": "#ffffff",
    "--color-text-secondary": "#8b949e",
    "--color-text-disabled": "#484f58",
    "--color-text-accent": "#ffffff",
    "--color-icon-primary": "#ffffff",
    "--color-icon-secondary": "#8b949e",
    "--color-icon-accent": "#ffffff",
    "--color-accent": "#ffffff",
    "--color-accent-muted": "rgba(255, 255, 255, 0.14)",
    "--color-on-accent": "#010409",
    "--color-neutral": "rgba(255, 255, 255, 0.10)",
    "--color-border": "#21262d",
    "--color-border-emphasized": "#30363d",
    "--color-track": "#21262d",
    "--color-skeleton": "#161b22",
    "--color-overlay": "rgba(1, 4, 9, 0.8)",
    "--color-overlay-hover": "rgba(255, 255, 255, 0.06)",
    "--color-overlay-pressed": "rgba(255, 255, 255, 0.12)",
    "--color-info": "#58a6ff",
    "--color-info-muted": "rgba(56, 139, 253, 0.16)",
    "--color-success": "#3fb950",
    "--color-success-muted": "rgba(63, 185, 80, 0.16)",
    "--color-warning": "#d29922",
    "--color-warning-muted": "rgba(210, 153, 34, 0.16)",
    "--color-error": "#f85149",
    "--color-error-muted": "rgba(248, 81, 73, 0.16)",
    "--color-shadow": "rgba(0, 0, 0, 0.65)",
  },
});

/** True OLED black: #000 page, neutral (untinted) grays, crisp white. */
export const midnightBlackTheme = defineTheme({
  name: "midnight-black",
  extends: neutralTheme,
  syntax: githubDark,
  tokens: {
    "--color-background-body": "#000000",
    "--color-background-surface": "#0a0a0a",
    "--color-background-card": "#0a0a0a",
    "--color-background-popover": "#141414",
    "--color-background-muted": "#141414",
    "--color-background-inverted": "#ffffff",
    "--color-text-primary": "#ffffff",
    "--color-text-secondary": "#8c8c8c",
    "--color-text-disabled": "#4a4a4a",
    "--color-text-accent": "#ffffff",
    "--color-icon-primary": "#ffffff",
    "--color-icon-secondary": "#8c8c8c",
    "--color-icon-accent": "#ffffff",
    "--color-accent": "#ffffff",
    "--color-accent-muted": "rgba(255, 255, 255, 0.14)",
    "--color-on-accent": "#000000",
    "--color-neutral": "rgba(255, 255, 255, 0.09)",
    "--color-border": "#1c1c1c",
    "--color-border-emphasized": "#2b2b2b",
    "--color-track": "#1c1c1c",
    "--color-skeleton": "#141414",
    "--color-overlay": "rgba(0, 0, 0, 0.82)",
    "--color-overlay-hover": "rgba(255, 255, 255, 0.06)",
    "--color-overlay-pressed": "rgba(255, 255, 255, 0.12)",
    "--color-info": "#58a6ff",
    "--color-info-muted": "rgba(56, 139, 253, 0.16)",
    "--color-success": "#3fb950",
    "--color-success-muted": "rgba(63, 185, 80, 0.16)",
    "--color-warning": "#d29922",
    "--color-warning-muted": "rgba(210, 153, 34, 0.16)",
    "--color-error": "#f85149",
    "--color-error-muted": "rgba(248, 81, 73, 0.16)",
    "--color-shadow": "rgba(0, 0, 0, 0.8)",
  },
});

export type AstryxThemeId = "midnight" | "github" | "neutral" | "stone" | "gothic" | "chocolate" | "matcha";

export interface AstryxThemeEntry {
  id: AstryxThemeId;
  name: string;
  description: string;
  /** Synchronous theme for built-in defaults; optional themes lazy-load via loadThemeDefinition(). */
  theme?: DefinedTheme;
  syntaxTheme: SyntaxThemeDefinition;
  darkOnly?: boolean;
  swatch: [string, string];
  themeColor: string;
}

export const ASTRYX_THEMES: Record<AstryxThemeId, AstryxThemeEntry> = {
  midnight: {
    id: "midnight",
    name: "Midnight Black",
    description: "True black (great on OLED), neutral grays",
    theme: midnightBlackTheme,
    syntaxTheme: githubDark,
    darkOnly: true,
    swatch: ["#000000", "#ffffff"],
    themeColor: "#000000",
  },
  github: {
    id: "github",
    name: "GitHub Midnight",
    description: "Pure midnight black & crisp white",
    theme: githubMidnightTheme,
    syntaxTheme: githubDark,
    darkOnly: true,
    swatch: ["#010409", "#ffffff"],
    themeColor: "#010409",
  },
  neutral: {
    id: "neutral",
    name: "Neutral",
    description: "Minimal Figtree surface",
    theme: neutralTheme,
    syntaxTheme: oneDarkPro,
    swatch: ["#18181b", "#6366f1"],
    themeColor: "#1d1d1d",
  },
  stone: {
    id: "stone",
    name: "Stone",
    description: "Warm stone and slate",
    syntaxTheme: nord,
    swatch: ["#1c1917", "#a8a29e"],
    themeColor: "#1c1917",
  },
  gothic: {
    id: "gothic",
    name: "Gothic",
    description: "Dark-only atmospheric blue-gray",
    syntaxTheme: tokyoNight,
    darkOnly: true,
    swatch: ["#111827", "#c4b5fd"],
    themeColor: "#111827",
  },
  chocolate: {
    id: "chocolate",
    name: "Chocolate",
    description: "Warm cocoa and Fraunces serif",
    syntaxTheme: catppuccinMocha,
    swatch: ["#271c19", "#d97706"],
    themeColor: "#271c19",
  },
  matcha: {
    id: "matcha",
    name: "Matcha",
    description: "Earthy green and DM Sans",
    syntaxTheme: nord,
    swatch: ["#1a241c", "#65a30d"],
    themeColor: "#1a241c",
  },
};

const loadedOptionalThemes = new Map<AstryxThemeId, DefinedTheme>();

export function getLoadedThemeDefinition(id: AstryxThemeId): DefinedTheme {
  const entry = ASTRYX_THEMES[id];
  if (entry.theme) return entry.theme;
  return loadedOptionalThemes.get(id) ?? neutralTheme;
}

export async function loadThemeDefinition(id: AstryxThemeId): Promise<DefinedTheme> {
  const entry = ASTRYX_THEMES[id];
  if (entry.theme) return entry.theme;
  const cached = loadedOptionalThemes.get(id);
  if (cached) return cached;
  let resolved: DefinedTheme = neutralTheme;
  if (id === "stone") {
    const [, , mod] = await Promise.all([
      import("@astryxdesign/theme-stone/fonts.css"),
      import("@astryxdesign/theme-stone/theme.css"),
      import("@astryxdesign/theme-stone/built"),
    ]);
    resolved = mod.stoneTheme;
  } else if (id === "gothic") {
    const [, , mod] = await Promise.all([
      import("@astryxdesign/theme-gothic/fonts.css"),
      import("@astryxdesign/theme-gothic/theme.css"),
      import("@astryxdesign/theme-gothic/built"),
    ]);
    resolved = mod.gothicTheme;
  } else if (id === "chocolate") {
    const [, , mod] = await Promise.all([
      import("@astryxdesign/theme-chocolate/fonts.css"),
      import("@astryxdesign/theme-chocolate/theme.css"),
      import("@astryxdesign/theme-chocolate/built"),
    ]);
    resolved = mod.chocolateTheme;
  } else if (id === "matcha") {
    const [, , mod] = await Promise.all([
      import("@astryxdesign/theme-matcha/fonts.css"),
      import("@astryxdesign/theme-matcha/theme.css"),
      import("@astryxdesign/theme-matcha/built"),
    ]);
    resolved = mod.matchaTheme;
  }
  loadedOptionalThemes.set(id, resolved);
  return resolved;
}

export const ASTRYX_THEME_LIST = Object.values(ASTRYX_THEMES);

const KEY_THEME = "jord_astryx_theme_v1";
const KEY_MODE = "jord_astryx_mode_v1";

export function loadSavedTheme(): AstryxThemeId {
  try {
    const raw = window.localStorage.getItem(KEY_THEME);
    if (raw && raw in ASTRYX_THEMES) return raw as AstryxThemeId;
  } catch {
    // ignore
  }
  return "midnight";
}

export function saveTheme(id: AstryxThemeId) {
  try {
    window.localStorage.setItem(KEY_THEME, id);
  } catch {
    // ignore
  }
}

export function loadSavedMode(): ThemeMode {
  try {
    const raw = window.localStorage.getItem(KEY_MODE);
    if (raw === "dark" || raw === "light" || raw === "system") return raw;
  } catch {
    // ignore
  }
  return "dark";
}

export function saveMode(mode: ThemeMode) {
  try {
    window.localStorage.setItem(KEY_MODE, mode);
  } catch {
    // ignore
  }
}
