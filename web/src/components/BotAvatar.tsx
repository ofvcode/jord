import { memo } from "react";
import { avatarUrl } from "../api";
import type { BotProfile } from "../types";
import { JordMascot, type MascotMode } from "./JordMascot";
import { friendlyModelName, providerFor } from "./chatParts";

export function isJordBot(bot?: BotProfile | null): boolean {
  return !bot || bot.id === "jord" || bot.name.toLowerCase() === "jord";
}

/** The look a bot uses when it hasn't picked one: Jord is the mascot, others their initial. */
export function effectiveAvatar(bot?: BotProfile | null): NonNullable<BotProfile["avatar"]> {
  if (bot?.avatar) return bot.avatar;
  return isJordBot(bot) ? { kind: "mascot", hue: 0 } : { kind: "initial" };
}

/** Bot avatar everywhere in the app: top bar, sidebar, Hub, controls. */
export const BotAvatar = memo(function BotAvatar({
  bot,
  size = 36,
  mode = "idle",
  still = false,
}: {
  bot?: BotProfile | null;
  size?: number;
  mode?: MascotMode;
  still?: boolean;
}) {
  const av = effectiveAvatar(bot);
  const color = bot?.color || "#3B82F6";

  if (av.kind === "mascot") {
    return <JordMascot mode={mode} size={size} capHue={av.hue ?? 0} skin={av.skin} still={still} />;
  }
  if (av.kind === "image") {
    return (
      <img
        src={avatarUrl(av.file)}
        alt=""
        className="jord-bot-avatar"
        style={{ width: size, height: size }}
        draggable={false}
      />
    );
  }
  if (av.kind === "emoji") {
    return (
      <span
        className="jord-bot-avatar is-emoji"
        style={{
          width: size,
          height: size,
          fontSize: Math.round(size * 0.58),
          backgroundColor: `color-mix(in srgb, ${color} 26%, transparent)`,
        }}
        aria-hidden="true"
      >
        {av.value}
      </span>
    );
  }
  return (
    <span
      className="jord-bot-avatar is-initial"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.46), backgroundColor: color }}
      aria-hidden="true"
    >
      {(bot?.name || "?").trim().charAt(0).toUpperCase()}
    </span>
  );
});

/**
 * The agent "at work": the bot's own face peeking over a laptop whose lid shows the
 * model's logo — the model is the tool, the bot stays the personality.
 */
const LAPTOP_FOR_PROVIDER: Record<string, string> = {
  antigravity: "antigravity",
  anthropic: "claude",
  google: "gemini",
  openai: "openai",
  xai: "grok",
  deepseek: "deepseek",
};

// Gloved fingers hooked over the lid edge, facing the viewer (Higgsfield GPT Image 2.6 art).
// The image is split into its four fingers with clip-paths so each one taps on its own beat.
const FINGER_CLIPS = [
  "inset(0 72.7% 0 0)",
  "inset(0 48.5% 0 27.3%)",
  "inset(0 24.9% 0 51.5%)",
  "inset(0 0 0 75.1%)",
];

function GlovedFingers({ className }: { className: string }) {
  return (
    <span className={className} aria-hidden="true">
      {FINGER_CLIPS.map((clip, i) => (
        <img
          key={i}
          className={`jord-finger f${i}`}
          src="/mascot/hands/fingers.png"
          alt=""
          draggable={false}
          style={{ clipPath: clip, WebkitClipPath: clip }}
        />
      ))}
    </span>
  );
}

export const AgentAtWork = memo(function AgentAtWork({
  bot,
  model,
  size = 34,
  working = false,
}: {
  bot?: BotProfile | null;
  model?: string | null;
  size?: number;
  /** Heads-down behind the lid while replying; pops up from the right side when done. */
  working?: boolean;
}) {
  const face = Math.round(size * 0.8);
  const laptop = LAPTOP_FOR_PROVIDER[providerFor(model)?.key ?? ""] ?? "generic";
  return (
    <span
      className={`jord-agent-at-work${working ? " is-working" : ""}`}
      style={{ width: size, height: size, ["--s" as string]: `${size}px` }}
      title={`${bot?.name || "Jord"} · ${friendlyModelName(model)}`}
      aria-hidden="true"
    >
      <span className="jord-agent-face" style={{ width: face, height: face }}>
        <BotAvatar bot={bot} size={face} still={!working} />
      </span>
      {/* Both hands on the keyboard behind the lid, just peeking past its edges */}
      <span className="jord-agent-hands">
        <GlovedFingers className="jord-agent-hand is-left" />
        <GlovedFingers className="jord-agent-hand is-right" />
      </span>
      <img
        className="jord-agent-laptop"
        src={`/mascot/laptops/${laptop}.png`}
        alt=""
        draggable={false}
        style={{ width: Math.round(size * 0.96) }}
      />

    </span>
  );
});
