import type { ComponentType } from "react";
import type { LucideIcon } from "lucide-react";
import { profile } from "./profile";

export type PanelId = `extension:${string}`;

export interface Extensions {
  panels: ReadonlyArray<{
    id: PanelId;
    title: string;
    subtitle?: string;
    Icon: LucideIcon;
    View: ComponentType<{ active: boolean }>;
  }>;
  ComposerBadge?: ComponentType;
  Telemetry?: ComponentType<{ hasContext: boolean }>;
  botColors?: Readonly<Record<string, string>>;
  enableGrokBots?: boolean;
  desktop?: {
    isDesktop(): boolean;
    setUnreadBadge(count: number): void;
    notify(options: { title: string; body: string; urgent: boolean }): void;
    openExternal(url: string): void;
  };
}

export const extensions: Extensions = profile;
export const GROK_BOTS_ENABLED = extensions.enableGrokBots ?? true;
