import { memo, useEffect, useMemo, useRef } from "react";
import { getServerUrl, onServerUrlChange } from "../api";

export interface SlashCommand {
  name: string;
  description: string;
  args: string;
  aliases?: string[];
  category?: string;
  midrun?: boolean;
  kind: "command" | "skill";
}

let cache: SlashCommand[] | null = null;
let inflight: Promise<SlashCommand[]> | null = null;

onServerUrlChange(() => {
  cache = null;
  inflight = null;
});

/** Hermes's Telegram command set + skill commands, fetched once per app load. */
export function loadSlashCommands(): Promise<SlashCommand[]> {
  if (cache) return Promise.resolve(cache);
  if (inflight) return inflight;
  inflight = fetch(`${getServerUrl()}/api/commands`, { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : { commands: [], skills: [] }))
    .then((d) => {
      const list: SlashCommand[] = [
        ...(d.commands || []).map((c: Omit<SlashCommand, "kind">) => ({ ...c, kind: "command" as const })),
        ...(d.skills || []).map((c: Omit<SlashCommand, "kind">) => ({ ...c, kind: "skill" as const })),
      ];
      if (list.length) cache = list;
      return list;
    })
    .catch(() => [] as SlashCommand[])
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** Ranks matches: name prefix > alias prefix > name contains > description contains. */
export function filterSlashCommands(all: SlashCommand[], query: string): SlashCommand[] {
  const q = query.toLowerCase();
  if (!q) return all;
  const scored: Array<[number, SlashCommand]> = [];
  for (const c of all) {
    const n = c.name.toLowerCase();
    let score = -1;
    if (n === q) score = 0;
    else if (n.startsWith(q)) score = 1;
    else if (c.aliases?.some((a) => a.toLowerCase().startsWith(q))) score = 2;
    else if (n.includes(q)) score = 3;
    else if (c.description.toLowerCase().includes(q)) score = 4;
    if (score >= 0) scored.push([score, c]);
  }
  // Commands first, then skills; each ranked by match quality.
  scored.sort(
    (a, b) =>
      Number(a[1].kind === "skill") - Number(b[1].kind === "skill") ||
      a[0] - b[0] ||
      a[1].name.localeCompare(b[1].name),
  );
  return scored.map((s) => s[1]);
}

export const SlashMenu = memo(function SlashMenu({
  items,
  activeIndex,
  streaming,
  onHover,
  onPick,
}: {
  items: SlashCommand[];
  activeIndex: number;
  streaming: boolean;
  onHover: (index: number) => void;
  onPick: (item: SlashCommand) => void;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const lastPointerRef = useRef<{ x: number; y: number }>({ x: -1, y: -1 });

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const el = list.querySelector<HTMLElement>(`[data-idx="${activeIndex}"]`);
    if (!el) return;
    const top = el.offsetTop;
    const bottom = top + el.offsetHeight;
    if (top < list.scrollTop) {
      list.scrollTop = top;
    } else if (bottom > list.scrollTop + list.clientHeight) {
      list.scrollTop = bottom - list.clientHeight;
    }
  }, [activeIndex]);

  const firstSkill = useMemo(() => items.findIndex((i) => i.kind === "skill"), [items]);

  if (items.length === 0) {
    return (
      <div className="jord-slash-menu" role="listbox" aria-label="Commands">
        <div className="jord-slash-empty">No matching commands. Sent as a normal message.</div>
      </div>
    );
  }

  return (
    <div className="jord-slash-menu" role="listbox" aria-label="Commands" ref={listRef}>
      {items.map((item, idx) => {
        const disabled = streaming && item.kind === "command" && !item.midrun;
        return (
          <div key={`${item.kind}:${item.name}`}>
            {idx === 0 && item.kind === "command" ? <div className="jord-slash-sec">Commands</div> : null}
            {idx === firstSkill ? <div className="jord-slash-sec">Skills</div> : null}
            <button
              type="button"
              role="option"
              aria-selected={idx === activeIndex}
              aria-disabled={disabled || undefined}
              disabled={disabled}
              data-idx={idx}
              className={`jord-slash-item${idx === activeIndex ? " is-active" : ""}${disabled ? " is-dim" : ""}`}
              onMouseMove={(e) => {
                if (disabled) return;
                if (e.clientX === lastPointerRef.current.x && e.clientY === lastPointerRef.current.y) return;
                lastPointerRef.current = { x: e.clientX, y: e.clientY };
                onHover(idx);
              }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                if (!disabled) onPick(item);
              }}
            >
              <span className="jord-slash-name">
                /{item.name}
                {item.args ? <span className="jord-slash-args"> {item.args}</span> : null}
              </span>
              <span className="jord-slash-desc">{item.description}</span>
            </button>
          </div>
        );
      })}
    </div>
  );
});
