import {
  memo,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import {
  AlertCircle,
  ArrowDown,
  Brain,
  ChevronRight,
  FilePenLine,
  FileText,
  FolderOpen,
  Globe,
  Hand,
  ListChecks,
  Network,
  PencilLine,
  Search,
  SquareTerminal,
  Wrench,
} from "lucide-react";
import { CodeBlock } from "@astryxdesign/core/CodeBlock";
import type { LiveToolStream, ToolCallItem } from "../types";
import { formatDuration, toolDurationMs, toolNameAndTarget } from "./chatParts";
import "./DesktopWorkLog.css";

export type WorkEntry =
  { kind: "thought"; id: string; text: string } | { kind: "tools"; id: string; tools: ToolCallItem[] };

type Props = {
  entries: WorkEntry[];
  live: boolean;
  waiting: boolean;
  expanded: boolean;
  onToggle: () => void;
  elapsed: string;
  headline: string;
  current: ToolCallItem | null;
  stream: LiveToolStream | null;
  quota?: ReactNode;
  fileIcon: ComponentType<{ path?: string | null }>;
  thoughtTitle: (text: string, live: boolean) => ReactNode;
  thoughtBody: (text: string, live: boolean) => ReactNode;
};

const operations = [
  [/web_search|search_web/, Globe, "Searching the web", "Searched the web"],
  [/browser|navigate|web_extract|fetch_url/, Globe, "Browsing", "Browsed"],
  [/search|glob|grep|find_files/, Search, "Searching", "Searched"],
  [/list_dir|list_files/, FolderOpen, "Listing", "Listed"],
  [/read|view_file|open_file/, FileText, "Reading", "Read"],
  [/patch|write|edit|create_file/, FilePenLine, "Editing", "Edited"],
  [/terminal|shell|exec|bash|command|python/, SquareTerminal, "Running", "Ran"],
  [/delegate|subagent/, Network, "Delegating", "Delegated"],
  [/todo|plan/, ListChecks, "Updating plan", "Updated plan"],
] as const;

function failed(tool: ToolCallItem) {
  return tool.status === "failed" || tool.status === "error";
}

function describe(tool: ToolCallItem, active: boolean) {
  const { name, target } = toolNameAndTarget(tool);
  const operation = operations.find(([pattern]) => pattern.test(name.toLowerCase()));
  const verb = !operation || failed(tool) ? name.replaceAll("_", " ") : operation[active ? 2 : 3];
  const detail = target?.replace(/\s+/g, " ").trim() || "";
  return {
    Icon: operation?.[1] ?? Wrench,
    verb,
    detail: detail.toLowerCase().startsWith(verb.toLowerCase() + " ") ? detail.slice(verb.length + 1) : detail,
  };
}

function Line({ icon, children, end }: { icon: ReactNode; children: ReactNode; end?: ReactNode }) {
  return (
    <span className="jw-line">
      <span className="jw-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="jw-text">{children}</span>
      {end}
    </span>
  );
}

function Step({ label, children }: { label: ReactNode; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!children) return <div className="jw-step">{label}</div>;
  return (
    <div className="jw-step">
      <button
        type="button"
        className="jw-trigger"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
      >
        {label}
        <ChevronRight className="jw-chevron" size={13} aria-hidden />
      </button>
      {open && (
        <div id={id} className="jw-detail">
          {children}
        </div>
      )}
    </div>
  );
}

const ToolStep = memo(function ToolStep({ tool, live }: { tool: ToolCallItem; live: boolean }) {
  const active = live && ["pending", "in_progress"].includes(tool.status);
  const { Icon, verb, detail } = describe(tool, active);
  const duration = formatDuration(toolDurationMs(tool));
  const label = (
    <Line icon={<Icon />} end={duration ? <span className="jw-time">{duration}</span> : null}>
      <span className={active ? "jw-shine" : ""}>{verb}</span>
      {detail && (
        <span className="jw-target" title={detail}>
          {detail}
        </span>
      )}
      {failed(tool) && (
        <span className="jw-error">
          <AlertCircle size={13} />
          Failed
        </span>
      )}
    </Line>
  );
  return <Step label={label}>{tool.args || tool.output ? <ToolDetails tool={tool} /> : null}</Step>;
});

function ToolDetails({ tool }: { tool: ToolCallItem }) {
  const input = typeof tool.args === "string" ? tool.args : tool.args ? JSON.stringify(tool.args, null, 2) : "";
  return (
    <>
      {input && <CodeBlock code={input} language="json" width="100%" size="sm" maxHeight={210} hasCopyButton />}
      {tool.output && (
        <CodeBlock
          code={tool.output}
          language="plaintext"
          width="100%"
          size="sm"
          maxHeight={240}
          hasCopyButton
        />
      )}
    </>
  );
}

// Like T3's work log, follow appended rows until the reader scrolls back or opens a step.
function Steps({
  entries,
  live,
  thoughtTitle,
  thoughtBody,
}: Pick<Props, "entries" | "live" | "thoughtTitle" | "thoughtBody">) {
  const scroller = useRef<HTMLDivElement>(null);
  const follow = useRef(live);
  const [behind, setBehind] = useState(false);
  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node || !live) return;
    if (follow.current) node.scrollTop = node.scrollHeight;
    else setBehind(node.scrollHeight - node.scrollTop - node.clientHeight > 4);
  }, [entries, live]);

  return (
    <div className="jw-history">
      <div
        className="jw-scroll"
        ref={scroller}
        role="region"
        aria-label="Work history"
        tabIndex={0}
        onClickCapture={(event) => {
          if ((event.target as Element).closest(".jw-step button")) follow.current = false;
        }}
        onScroll={({ currentTarget: node }) => {
          follow.current = node.scrollHeight - node.scrollTop - node.clientHeight <= 4;
          setBehind(!follow.current);
        }}
      >
        {entries.map((entry, index) => {
          if (entry.kind === "tools") {
            return entry.tools.map((tool) => (
              <ToolStep key={entry.id + ":" + tool.id} tool={tool} live={live} />
            ));
          }
          const active = live && index === entries.length - 1;
          return (
            <Step
              key={entry.id}
              label={
                <Line icon={<Brain />}>
                  <span className="jw-thought">{thoughtTitle(entry.text, active)}</span>
                </Line>
              }
            >
              <div className="jord-thought-md">{thoughtBody(entry.text, active)}</div>
            </Step>
          );
        })}
      </div>
      {live && behind && (
        <button
          type="button"
          className="jw-jump"
          onClick={() => {
            follow.current = true;
            if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
            setBehind(false);
          }}
        >
          <ArrowDown size={12} />
          Latest activity
        </button>
      )}
    </div>
  );
}

export function DesktopWorkLog(props: Props) {
  const { entries, live, waiting, expanded, onToggle, elapsed, headline, current, stream, quota } = props;
  const id = useId();
  const tools = useMemo(
    () => entries.flatMap((entry) => (entry.kind === "tools" ? entry.tools : [])),
    [entries],
  );
  const errors = tools.filter(failed).length;
  const active = live && !waiting;
  const operation = active && current ? describe(current, true) : null;
  const writing = stream?.mode === "write";
  const Icon = waiting
    ? Hand
    : !live
      ? tools.length
        ? Wrench
        : Brain
      : stream
        ? writing
          ? FilePenLine
          : SquareTerminal
        : (operation?.Icon ?? (headline === "Drafting response" ? PencilLine : Brain));
  const caption = waiting
    ? "Waiting on you"
    : !live
      ? elapsed
      : stream
        ? writing
          ? "Editing"
          : "Running"
        : operation?.verb || headline || "Thinking";
  const target = stream ? stream.path?.split(/[\\/]/).pop() || stream.tool : operation?.detail;
  const FileIcon = props.fileIcon;
  const timed = live && elapsed && elapsed !== caption;
  const preview = active && headline && headline !== caption && headline !== "Drafting response";
  const line = (
    <>
      {preview && !expanded && (
        <Line icon={<Brain />}>
          <span className="jw-thought">{headline}</span>
        </Line>
      )}
      <Line icon={writing && stream.path ? <FileIcon path={stream.path} /> : <Icon />} end={quota}>
        <span className={active ? "jw-caption jw-shine" : "jw-caption"}>{caption}</span>
        {target && (
          <span className="jw-target" title={target}>
            {target}
          </span>
        )}
        {timed && <span className="jw-time">{elapsed}</span>}
        {!live && tools.length > 0 && (
          <span className="jw-time">
            {tools.length} {tools.length === 1 ? "tool call" : "tool calls"}
          </span>
        )}
        {errors > 0 && (
          <span className="jw-error">
            <AlertCircle size={13} />
            {errors} failed
          </span>
        )}
        {entries.length > 0 && <ChevronRight size={14} className="jw-chevron" aria-hidden />}
      </Line>
      {stream?.text && (
        <span className="jw-stream" dir="ltr">
          {stream.text.slice(-300).replace(/\s*\n\s*/g, " ↵ ")}
        </span>
      )}
    </>
  );
  return (
    <div className="jord-work-log" data-waiting={waiting || undefined}>
      {entries.length ? (
        <button
          type="button"
          className="jw-trigger jw-main"
          aria-expanded={expanded}
          aria-controls={expanded ? id : undefined}
          onClick={onToggle}
        >
          {line}
        </button>
      ) : (
        <div className="jw-main" role="status">
          {line}
        </div>
      )}
      {expanded && entries.length > 0 && (
        <div id={id}>
          <Steps {...props} live={active} />
        </div>
      )}
    </div>
  );
}
