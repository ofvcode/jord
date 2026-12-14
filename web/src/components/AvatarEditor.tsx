import { useRef, useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { VStack } from "@astryxdesign/core/VStack";
import { HStack } from "@astryxdesign/core/HStack";
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { useToast } from "@astryxdesign/core/Toast";
import { ImageUp, RotateCcw } from "lucide-react";
import { api } from "../api";
import type { BotProfile } from "../types";
import { BotAvatar, effectiveAvatar, isJordBot } from "./BotAvatar";

type Kind = "mascot" | "image" | "emoji" | "initial";

// Cap hue offsets from Jord's blue: blue, purple, pink, red, orange, yellow, green, teal
const CAP_HUES = [0, 50, 95, 140, 175, 205, 255, 310];
// Fur colors ("" = classic white)
const SKINS = ["", "#ff8fc8", "#ff6b6b", "#ffa94d", "#ffe066", "#8ce99a", "#63e6be", "#74c0fc", "#9775fa", "#c08457", "#868e96", "#495057"];
const EMOJIS = ["🤖", "🛡️", "🔍", "🧠", "🦉", "🐧", "🦊", "🐙", "👾", "⚡", "📊", "🧾", "💼", "🎯", "🔥", "🌙"];
const COLORS = ["#3B82F6", "#6366F1", "#A855F7", "#EC4899", "#EF4444", "#F97316", "#EAB308", "#22C55E", "#14B8A6", "#64748B"];

/** Per-bot look: animated mascot (any cap color), uploaded image/GIF, emoji, or initial. */
export function AvatarEditor({
  bot,
  onUpdated,
  onPatch,
  onUploadAvatar,
}: {
  bot: BotProfile;
  onUpdated: (bot: BotProfile) => void;
  onPatch?: (body: Parameters<typeof api.patchBot>[1]) => Promise<BotProfile>;
  onUploadAvatar?: (file: File) => Promise<BotProfile>;
}) {
  const showToast = useToast();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const current = effectiveAvatar(bot);
  const [tab, setTab] = useState<Kind>(current.kind);

  const save = async (body: Parameters<typeof api.patchBot>[1]) => {
    setBusy(true);
    try {
      const updated = onPatch ? await onPatch(body) : await api.patchBot(bot.id, body);
      onUpdated(updated);
    } catch (err) {
      showToast({ body: err instanceof Error ? err.message : "Couldn't save", type: "error" });
    } finally {
      setBusy(false);
    }
  };

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    try {
      const updated = onUploadAvatar ? await onUploadAvatar(file) : await api.uploadBotAvatar(bot.id, file);
      onUpdated(updated);
      showToast({ body: `New look for ${bot.name}`, type: "info" });
    } catch (err) {
      showToast({ body: err instanceof Error ? err.message : "Upload failed", type: "error" });
    } finally {
      setBusy(false);
    }
  };

  const emojiValue = current.kind === "emoji" ? current.value : null;
  const hueValue = current.kind === "mascot" ? current.hue ?? 0 : null;
  const skinValue = current.kind === "mascot" ? current.skin ?? "" : null;
  const saveMascot = (patch: { hue?: number; skin?: string }) =>
    save({
      avatar: {
        kind: "mascot",
        hue: patch.hue ?? hueValue ?? 0,
        skin: patch.skin ?? skinValue ?? "",
      },
    });

  return (
    <VStack gap={3}>
      <HStack justify="between" align="center" gap={2}>
        <Heading level={3}>{bot.name}'s look</Heading>
        {bot.avatar ? (
          <Button
            label="Reset"
            variant="ghost"
            size="sm"
            icon={<RotateCcw size={13} />}
            isDisabled={busy}
            onClick={() => {
              setTab(isJordBot(bot) ? "mascot" : "initial");
              void save({ avatar: { kind: "default" } });
            }}
          />
        ) : null}
      </HStack>

      <HStack gap={3} align="center">
        <div className="jord-avatar-preview">
          <BotAvatar bot={bot} size={56} />
        </div>
        <SegmentedControl label="Avatar style" value={tab} onChange={(v) => setTab(v as Kind)} size="sm">
          <SegmentedControlItem value="mascot" label="Mascot" />
          <SegmentedControlItem value="image" label="Image" />
          <SegmentedControlItem value="emoji" label="Emoji" />
          <SegmentedControlItem value="initial" label="Letter" />
        </SegmentedControl>
      </HStack>

      {tab === "mascot" ? (
        <VStack gap={1.5}>
          <Text type="supporting" color="secondary">
            Cap color
          </Text>
          <div className="jord-avatar-grid">
            {CAP_HUES.map((h) => (
              <button
                key={h}
                type="button"
                className={`jord-avatar-swatch${hueValue === h ? " is-selected" : ""}`}
                aria-label={`Cap color ${h}`}
                disabled={busy}
                onClick={() => void saveMascot({ hue: h })}
              >
                <img src="/mascot/parts/cap.png" alt="" style={{ filter: h ? `hue-rotate(${h}deg)` : undefined }} />
              </button>
            ))}
          </div>
          <Text type="supporting" color="secondary">
            Fur color
          </Text>
          <div className="jord-avatar-grid">
            {SKINS.map((c) => (
              <button
                key={c || "white"}
                type="button"
                className={`jord-avatar-color${skinValue === c ? " is-selected" : ""}${c ? "" : " is-white"}`}
                style={{ backgroundColor: c || "#f8f9fa" }}
                aria-label={c ? `Fur ${c}` : "Classic white fur"}
                disabled={busy}
                onClick={() => void saveMascot({ skin: c })}
              />
            ))}
          </div>
        </VStack>
      ) : null}

      {tab === "image" ? (
        <VStack gap={1.5}>
          <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={onFile} />
          <HStack gap={2} align="center">
            <Button
              label={current.kind === "image" ? "Replace image" : "Upload image"}
              variant="secondary"
              size="sm"
              icon={<ImageUp size={14} />}
              isLoading={busy}
              onClick={() => fileRef.current?.click()}
            />
            <Text type="supporting" color="secondary">
              PNG, JPG, WebP or an animated GIF
            </Text>
          </HStack>
        </VStack>
      ) : null}

      {tab === "emoji" ? (
        <VStack gap={1.5}>
          <div className="jord-avatar-grid">
            {EMOJIS.map((e) => (
              <button
                key={e}
                type="button"
                className={`jord-avatar-swatch is-emoji${emojiValue === e ? " is-selected" : ""}`}
                disabled={busy}
                onClick={() => void save({ avatar: { kind: "emoji", value: e } })}
              >
                {e}
              </button>
            ))}
          </div>
        </VStack>
      ) : null}

      {tab === "emoji" || tab === "initial" ? (
        <VStack gap={1.5}>
          <Text type="supporting" color="secondary">
            Background
          </Text>
          <div className="jord-avatar-grid">
            {COLORS.map((c) => (
              <button
                key={c}
                type="button"
                className={`jord-avatar-color${bot.color?.toLowerCase() === c.toLowerCase() ? " is-selected" : ""}`}
                style={{ backgroundColor: c }}
                aria-label={`Color ${c}`}
                disabled={busy}
                onClick={() =>
                  void save(tab === "initial" ? { color: c, avatar: { kind: "initial" } } : { color: c })
                }
              />
            ))}
          </div>
          {tab === "initial" && current.kind !== "initial" ? (
            <Button label="Use letter" variant="secondary" size="sm" onClick={() => void save({ avatar: { kind: "initial" } })} />
          ) : null}
        </VStack>
      ) : null}
    </VStack>
  );
}
