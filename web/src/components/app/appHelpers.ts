import type { PanelId } from "../../extensions";
import { useEffect, useState } from "react";
import type { MascotMode } from "../JordMascot";
import type { ActiveRunState, ChatMessageItem, ToolCallItem } from "../../types";

export type MobileTab = "chat" | "screen" | "routines" | PanelId | "usage" | "hub";


export function parseMascotMode(mood?: string | null): MascotMode | null {
  switch (mood) {
    case "thinking":
    case "search":
    case "execute":
    case "edit":
    case "browse":
    case "idle":
      return mood;
    default:
      return null;
  }
}

export function mascotModeForTool(tool: ToolCallItem): MascotMode {
  const kind = (tool.kind || "").toLowerCase();
  const name = `${tool.name} ${tool.title || ""}`.toLowerCase();
  if (
    name.includes("browser") ||
    name.includes("computer_use") ||
    kind === "fetch" ||
    name.includes("web_extract")
  ) {
    return "browse";
  }
  if (
    kind === "edit" ||
    name.includes("write_file") ||
    name.includes("patch") ||
    name.includes("edit")
  ) {
    return "edit";
  }
  if (
    kind === "search" ||
    kind === "read" ||
    name.includes("search") ||
    name.includes("read") ||
    name.includes("skill_view") ||
    name.includes("vision")
  ) {
    return "search";
  }
  return "execute";
}

export function overlayActiveRun(
  baseMessages: ChatMessageItem[],
  run: ActiveRunState,
  fallbackModel: string,
): ChatMessageItem[] {
  const startedAt = run.startedAt || Date.now() / 1000;
  // Subagents persist each intermediate thought & tool step directly to SQLite while running,
  // so keep their persisted assistant rows and attach a live streaming tail marker instead of dropping them.
  if (run.isSubagent) {
    const kept = baseMessages.filter((m) => !m.streaming && m.id !== run.runId);
    kept.push({
      id: run.runId,
      role: "assistant",
      content: run.content || "",
      reasoning: run.reasoning || "",
      toolCalls: run.toolCalls || [],
      timestamp: startedAt,
      model: run.model || fallbackModel,
      streaming: true,
    });
    return kept;
  }

  // Only drop stale streaming placeholders or intermediate SQLite assistant rows from THIS
  // active turn (strictly AFTER the latest user message), never earlier completed/interrupted turns.
  let lastUserIdx = -1;
  let lastUserTs = 0;
  for (let i = baseMessages.length - 1; i >= 0; i -= 1) {
    if (baseMessages[i].role === "user") {
      lastUserIdx = i;
      lastUserTs = baseMessages[i].timestamp || 0;
      break;
    }
  }
  const effectiveStartedAt = lastUserTs > 0 ? Math.max(startedAt, lastUserTs) : startedAt;
  const cleaned = baseMessages.filter((m, idx) => {
    if (m.streaming || m.id === run.runId) return false;
    if (idx > lastUserIdx && !m.interrupted && !m.turnStatus && m.role === "assistant" && (m.timestamp || 0) >= effectiveStartedAt - 2) {
      return false;
    }
    return true;
  });

  // Ensure the active run's user message is visible even if SQLite hasn't flushed it yet
  if (run.userMessage) {
    const uText = (run.userMessage.content || "").trim();
    const hasAttachments = Boolean(run.userMessage.attachments && run.userMessage.attachments.length > 0);
    if (uText || hasAttachments) {
      const tail = cleaned.slice(-4);
      const alreadyPresent = tail.some(
        (m) =>
          m.role === "user" &&
          (uText
            ? (m.content || "").trim() === uText
            : Boolean(m.attachments && m.attachments.length > 0) &&
              m.id === run.userMessage?.id) &&
          Math.abs((m.timestamp || 0) - startedAt) < 120,
      );
      if (!alreadyPresent) {
        cleaned.push({
          id: run.userMessage.id || `user-${run.runId}`,
          role: "user",
          content: run.userMessage.content || "",
          attachments: run.userMessage.attachments,
          timestamp: run.userMessage.timestamp || startedAt,
        });
      }
    }
  }

  // Preserve any steers sent during this active run if SQLite hasn't persisted them yet
  if (run.steers && run.steers.length > 0) {
    for (const s of run.steers) {
      const sText = (s.text || "").trim();
      if (!sText) continue;
      const already = cleaned.some(
        (m) =>
          m.role === "user" &&
          (m.content || "").trim() === sText &&
          Math.abs((m.timestamp || 0) - (s.timestamp || startedAt)) < 120,
      );
      if (!already) {
        cleaned.push({
          id: s.id || `steer-${s.timestamp}`,
          role: "user",
          content: sText,
          timestamp: s.timestamp || startedAt,
          steered: true,
          displayKind: "steer_queued",
        });
      }
    }
  }

  cleaned.push({
    id: run.runId,
    role: "assistant",
    content: run.content || "",
    reasoning: run.reasoning || "",
    toolCalls: run.toolCalls || [],
    timestamp: effectiveStartedAt,
    model: run.model || fallbackModel,
    quotaDelta: run.quotaDelta ?? undefined,
    streaming: true,
  });

  return cleaned;
}

export function useIsDesktop(): boolean {
  const query = "(min-width: 980px)";
  const [match, setMatch] = useState(
    () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(query);
    const onChange = () => setMatch(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return match;
}

export function formatCompactCountdown(fireAtSec: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.round(fireAtSec - nowMs / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.round(hrs / 24)}d`;
}
