import { memo, useMemo, useRef, useState } from "react";
import { ChatToolCalls } from "@astryxdesign/core/Chat";
import { Blockquote } from "@astryxdesign/core/Blockquote";
import { Collapsible } from "@astryxdesign/core/Collapsible";
import { HStack } from "@astryxdesign/core/HStack";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Text } from "@astryxdesign/core/Text";
import {
  Brain,
  ChevronDown,
  ChevronRight,
  Clock,
  Code2,
  FileText,
  Globe,
  Monitor,
  SquareTerminal,
  Wrench,
} from "lucide-react";
import { BrowserPeek } from "../BrowserPeek";
import { DesktopWorkLog, type WorkEntry } from "../DesktopWorkLog";
import { AgentAtWork } from "../BotAvatar";
import { TAKEOVER_RE, requestText } from "../InboxTray";
import { PromptCard } from "../PromptCard";
import { ChatMarkdown } from "../markdown/ChatMarkdown";
import {
  MessageTicker,
  formatDuration,
  toolDurationMs,
  toolNameAndTarget,
  useElapsed,
  type TickerItem,
} from "../chatParts";
import type { GatewayServerRequest, LiveToolStream, StreamActivity, ToolCallItem } from "../../types";
import { toMs, type GroupedAssistantTurn } from "./chatGrouping";
import {
  CodeTicker,
  FileTypeLogo,
  LiveCodeTape,
  MARKDOWN_PLUGINS,
  countTurnThoughts,
  extractLiveThoughtHeading,
  extractWriteToolPreview,
  fileBasename,
  firstThoughtLine,
  formatTurnQuotaDelta,
  formatWorked,
  normalizeThoughtText,
  openWorkDrawers,
  quotaDeltaSeverity,
  quotaDeltaTooltip,
  renderInlineThought,
  toAstryxToolCalls,
  toolTickerText,
  workDrawerKey,
} from "./chatDisplay";

export const WorkedToolGroup = memo(function WorkedToolGroup({ tools }: { tools: ToolCallItem[] }) {
  const calls = useMemo(() => toAstryxToolCalls(tools), [tools]);
  return (
    <div className="jord-work-tools">
      <ChatToolCalls calls={calls} defaultIsExpanded />
    </div>
  );
});

export const WorkedFor = memo(function WorkedFor({
  turn,
  desktop,
  liveActivity,
  liveToolStream,
  prompt,
  onRespondPrompt,
}: {
  turn: GroupedAssistantTurn;
  desktop: boolean;
  liveActivity?: StreamActivity;
  liveToolStream?: LiveToolStream | null;
  prompt?: GatewayServerRequest | null;
  onRespondPrompt?: (requestId: string, result: Record<string, unknown>) => void;
}) {
  const waiting = Boolean(turn.streaming && prompt && onRespondPrompt);
  const waitSince = prompt?.createdAt ? toMs(prompt.createdAt) : undefined;
  const waitedMs = useElapsed(waitSince, waiting);
  const drawerKey = workDrawerKey(turn);
  const [isOpen, setIsOpenState] = useState(() => openWorkDrawers.has(drawerKey) || openWorkDrawers.has(turn.id));
  const setIsOpen = (next: boolean) => {
    if (next) {
      if (openWorkDrawers.size > 60) {
        const first = openWorkDrawers.values().next().value;
        if (first !== undefined) openWorkDrawers.delete(first);
      }
      openWorkDrawers.add(drawerKey);
      openWorkDrawers.add(turn.id);
    } else {
      openWorkDrawers.delete(drawerKey);
      openWorkDrawers.delete(turn.id);
    }
    setIsOpenState(next);
  };
  const startMs = turn.startTs ? toMs(turn.startTs) : turn.timestamp ? toMs(turn.timestamp) : undefined;
  const elapsed = useElapsed(startMs, turn.streaming);

  const activeTool = useMemo(() => {
    for (let i = turn.workEntries.length - 1; i >= 0; i--) {
      const e = turn.workEntries[i];
      if (e.kind === "tools" && e.tools.length) {
        const running = [...e.tools].reverse().find((t) => t.status === "in_progress" || t.status === "pending");
        if (running) return running;
      }
    }
    return null as ToolCallItem | null;
  }, [turn.workEntries]);

  const thoughtHeading = useMemo(
    () => (turn.streaming ? extractLiveThoughtHeading(turn.workEntries) : ""),
    [turn.streaming, turn.workEntries],
  );
  const toolCount = turn.totalTools;
  const thoughtCount = useMemo(() => countTurnThoughts(turn), [turn]);

  const activeStream = turn.streaming && !waiting ? liveToolStream ?? null : null;
  const tickerTool = turn.streaming && !waiting && !activeStream ? activeTool : null;
  const writePreview = tickerTool ? extractWriteToolPreview(tickerTool) : null;
  const tickerText = tickerTool && !writePreview ? toolTickerText(tickerTool) : "";
  const hasTape = Boolean(activeStream || writePreview || (tickerText && tickerTool));
  const liveHeadline = waiting
    ? ""
    : turn.streaming
      ? liveActivity === "writing" && !hasTape
        ? "Drafting response"
        : thoughtHeading
      : "";

  let label: string;
  if (waiting) {
    label = waitSince ? `Waiting on you · ${formatWorked(waitedMs)}` : "Waiting on you";
  } else if (turn.streaming) {
    if (liveHeadline || hasTape) {
      label = startMs ? formatWorked(elapsed) : "Working";
    } else {
      label = startMs ? `Working for ${formatWorked(elapsed)}` : "Working";
    }
  } else {
    const doneMs = startMs ? toMs(turn.timestamp) - startMs : 0;
    label = doneMs > 0 ? `Worked for ${formatWorked(doneMs)}` : "Worked";
  }
  const waitingTag = waiting
    ? prompt?.method === "approval"
      ? "needs your ok"
      : prompt?.method === "clarify"
        ? "has a question"
        : "needs your input"
    : "";
  // Browsing this turn? Peek at the page, preferring the site the latest browser call touched.
  const browserHint = useMemo(() => {
    if (!turn.streaming) return null;
    let used = false;
    for (let i = turn.workEntries.length - 1; i >= 0; i--) {
      const e = turn.workEntries[i];
      if (e.kind !== "tools") continue;
      for (let j = e.tools.length - 1; j >= 0; j--) {
        const t = e.tools[j];
        if (!/browser|navigate/i.test(t.name || "")) continue;
        used = true;
        const m = JSON.stringify(t.args ?? "").match(/https?:\/\/(?:www\.)?([a-z0-9.-]+\.[a-z]{2,})/i);
        if (m) return m[1];
      }
    }
    return used ? "" : null;
  }, [turn.streaming, turn.workEntries]);

  return (
    <div className={`jord-worked${isOpen ? " is-open" : ""}${turn.streaming ? " is-live" : ""}${waiting ? " is-waiting" : ""}`}>
      {desktop ? (
        <DesktopWorkLog
          entries={turn.workEntries}
          live={turn.streaming}
          waiting={waiting}
          expanded={isOpen}
          onToggle={() => setIsOpen(!isOpen)}
          elapsed={waiting ? (waitSince ? formatWorked(waitedMs) : "") : turn.streaming ? (startMs ? formatWorked(elapsed) : "") : label}
          headline={liveHeadline}
          fileIcon={FileTypeLogo}
          current={activeTool}
          stream={activeStream ?? (writePreview && tickerTool ? { ...writePreview, tool: tickerTool.name, mode: "write" } : null)}
          quota={turn.streaming && formatTurnQuotaDelta(turn.quotaDelta) ? (
            <span className={`jord-worked-quota is-${quotaDeltaSeverity(turn.quotaDelta)}`} title={quotaDeltaTooltip(turn.quotaDelta)}>
              {formatTurnQuotaDelta(turn.quotaDelta)}
            </span>
          ) : null}
          thoughtTitle={(text, live) => renderInlineThought(firstThoughtLine(text, live))}
          thoughtBody={(text, live) => (
            <ChatMarkdown kind="thought" isStreaming={live} density="compact" headingLevelStart={4} contentWidth="100%" plugins={MARKDOWN_PLUGINS}>
              {normalizeThoughtText(text).replace(/^\*\*[^*\n]+\*\*\s*\n+(?=\S)/, "")}
            </ChatMarkdown>
          )}
        />
      ) : (
        <button
          type="button"
          className="jord-worked-trigger"
          aria-expanded={isOpen}
          onClick={() => setIsOpen(!isOpen)}
        >
          {waiting ? <span className="jord-waiting-dot" aria-hidden="true" /> : turn.streaming ? <Spinner size="sm" /> : null}
          <span className={waiting ? "jord-worked-label is-waiting" : turn.streaming ? "jord-status-shimmer jord-worked-label" : "jord-worked-label"}>
            {label}
          </span>
          {liveHeadline ? (
            <span
              className={`jord-worked-thought${hasTape ? " is-with-ticker" : ""}`}
              title={liveHeadline}
            >
              {liveHeadline}
            </span>
          ) : null}
          {activeStream ? (
            <LiveCodeTape
              path={activeStream.path}
              text={activeStream.text}
              isWrite={activeStream.mode === "write"}
              streaming
            />
          ) : writePreview ? (
            <LiveCodeTape
              path={writePreview.path}
              text={writePreview.text}
              isWrite
              streaming
            />
          ) : tickerText && tickerTool ? (
            <span className="jord-ticker-wrap">
              {(() => {
                const n = (tickerTool.name || "").toLowerCase();
                const Icon = /browser|web|navigate|vision/.test(n)
                  ? Globe
                  : /code|exec|python|patch|write|edit/.test(n)
                    ? Code2
                    : /read|file|search/.test(n)
                      ? FileText
                      : SquareTerminal;
                return <Icon size={12} className="jord-ticker-icon" />;
              })()}
              <CodeTicker text={tickerText} />
            </span>
          ) : !liveHeadline ? (
            <span className="jord-ticker-spacer" />
          ) : null}
          {waitingTag ? (
            <span className="jord-live-comment is-waiting" title={waitingTag}>
              # {waitingTag}
            </span>
          ) : (
            <>
              {turn.streaming && formatTurnQuotaDelta(turn.quotaDelta) ? (
                <span
                  className={`jord-worked-quota is-${quotaDeltaSeverity(turn.quotaDelta)}`}
                  title={quotaDeltaTooltip(turn.quotaDelta)}
                >
                  {formatTurnQuotaDelta(turn.quotaDelta)}
                </span>
              ) : null}
              {toolCount > 0 || thoughtCount > 0 ? (
                <span className="jord-worked-count">
                  {toolCount > 0 ? (
                    <span className="jord-worked-stat">
                      <Wrench size={11} className="jord-worked-stat-ico" aria-hidden="true" />
                      <span>{toolCount}</span>
                      <span className="jord-worked-stat-unit">{toolCount === 1 ? "tool" : "tools"}</span>
                    </span>
                  ) : null}
                  {toolCount > 0 && thoughtCount > 0 ? (
                    <span className="jord-worked-stat-sep" aria-hidden="true">·</span>
                  ) : null}
                  {thoughtCount > 0 ? (
                    <span className="jord-worked-stat">
                      <Brain size={11.5} className="jord-worked-stat-ico" aria-hidden="true" />
                      <span>{thoughtCount}</span>
                      <span className="jord-worked-stat-unit">{thoughtCount === 1 ? "thought" : "thoughts"}</span>
                    </span>
                  ) : null}
                </span>
              ) : null}
            </>
          )}
          <ChevronRight size={14} className="jord-worked-chevron" />
        </button>
      )}
      {waiting && prompt && onRespondPrompt ? (
        <div className="jord-turn-prompt">
          {TAKEOVER_RE.test(requestText(prompt)) ? (
            <button
              type="button"
              className="jord-takeover-btn"
              onClick={() => window.dispatchEvent(new CustomEvent("jord:open-screen"))}
            >
              <Monitor size={13} /> Take over in Live Screen
            </button>
          ) : null}
          <PromptCard request={prompt} onRespond={onRespondPrompt} />
        </div>
      ) : null}
      {browserHint !== null ? <BrowserPeek hint={browserHint} /> : null}
      {!desktop && isOpen ? (
        <div className="jord-work-rail">
          {turn.workEntries.map((entry, entryIdx) =>
            entry.kind === "thought" ? (
              <div key={entry.id} className="jord-work-thought">
                <Collapsible
                  defaultIsOpen={false}
                  trigger={
                    <HStack
                      gap={1.5}
                      align="center"
                      style={{ minWidth: 0, flex: 1, maxWidth: "100%", overflow: "hidden" }}
                    >
                      <Brain
                        size={13}
                        style={{ flexShrink: 0, color: "var(--color-text-secondary)", opacity: 0.75 }}
                      />
                      <Text
                        type="supporting"
                        color="secondary"
                        style={{
                          fontSize: "12px",
                          lineHeight: 1.35,
                          minWidth: 0,
                          flex: 1,
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {renderInlineThought(firstThoughtLine(entry.text, turn.streaming && entryIdx === turn.workEntries.length - 1))}
                      </Text>
                    </HStack>
                  }
                >
                  <Blockquote>
                    <div className="jord-thought-md">
                      <ChatMarkdown
                        kind="thought"
                        isStreaming={turn.streaming && entryIdx === turn.workEntries.length - 1}
                        density="compact"
                        headingLevelStart={4}
                        contentWidth="100%"
                        plugins={MARKDOWN_PLUGINS}
                      >
                        {normalizeThoughtText(entry.text)}
                      </ChatMarkdown>
                    </div>
                  </Blockquote>
                </Collapsible>
              </div>
            ) : (
              <WorkedToolGroup key={entry.id} tools={entry.tools} />
            ),
          )}
        </div>
      ) : null}
    </div>
  );
});

export function workEntriesSig(entries: WorkEntry[]): string {
  if (!entries.length) return "";
  const last = entries[entries.length - 1];
  if (last.kind === "thought") return `t:${entries.length}:${last.text.length}`;
  const lastTool = last.tools[last.tools.length - 1];
  return `c:${entries.length}:${last.tools.length}:${lastTool?.id || ""}:${lastTool?.status || ""}:${lastTool?.output?.length || 0}`;
}
