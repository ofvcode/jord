import { memo, useEffect, useRef, useState } from "react";
import type { InboxItem } from "../api";
import { getServerNowMs } from "./chatParts";

/** Requests that mean "a human has to do this on screen" get a Take over button (Live Screen). */
export const TAKEOVER_RE = /captcha|recaptcha|hcaptcha|are you (a )?(human|robot)|not a robot|verify (you|that you)|take over|solve (it|the)/i;

export function requestText(item: { method: string; params: Record<string, unknown> }): string {
  const p = item.params || {};
  switch (item.method) {
    case "approval":
      return String(p.command || p.description || p.edit_path || "Run a command");
    case "clarify":
      return String(p.question || "Has a question");
    case "vault.code":
      return String(p.prompt || p.site || "Needs a sign-in code");
    case "sudo":
      return `sudo password · ${String(p.command || "")}`.trim();
    case "secret":
      return `Needs ${String(p.env_var || "a secret")}`;
    case "vault.unlock_prompt":
      return "Unlock the password vault";
    case "vault.save_login":
      return "Save a login to the vault?";
    default:
      return String(p.question || p.prompt || item.method);
  }
}

export function formatAgo(sinceSec: number, nowSec: number): string {
  const s = Math.max(0, Math.round(nowSec - sinceSec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h`;
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => getServerNowMs() / 1000);
  useEffect(() => {
    if (!active) return;
    setNow(getServerNowMs() / 1000);
    const t = window.setInterval(() => {
      if (!document.hidden) setNow(getServerNowMs() / 1000);
    }, 1000);
    return () => window.clearInterval(t);
  }, [active]);
  return now;
}

function TrayRow({
  item,
  now,
  onRespond,
  onOpen,
  onTakeOver,
}: {
  item: InboxItem;
  now: number;
  onRespond: (item: InboxItem, result: Record<string, unknown>) => void;
  onOpen: (item: InboxItem) => void;
  onTakeOver: (item: InboxItem) => void;
}) {
  const { request } = item;
  const p = request.params || {};
  const [code, setCode] = useState("");
  const text = requestText(request);
  const takeover = TAKEOVER_RE.test(text);

  let body: React.ReactNode;
  if (request.method === "approval") {
    const choices = Array.isArray(p.choices) ? (p.choices as string[]) : ["once", "deny"];
    body = (
      <div className="jord-tray-line">
        <span className="jord-tray-cmd" title={text}>
          {p.command ? "$ " : ""}
          {text}
        </span>
        {choices.includes("deny") ? (
          <button type="button" className="jord-tray-btn is-deny" onClick={() => onRespond(item, { choice: "deny" })}>
            Deny
          </button>
        ) : null}
        {choices.includes("session") ? (
          <button type="button" className="jord-tray-btn" title="Allow for the rest of this chat" onClick={() => onRespond(item, { choice: "session" })}>
            This chat
          </button>
        ) : null}
        {choices.includes("always") ? (
          <button type="button" className="jord-tray-btn" title="Always allow" onClick={() => onRespond(item, { choice: "always" })}>
            Always
          </button>
        ) : null}
        <button type="button" className="jord-tray-btn is-primary" onClick={() => onRespond(item, { choice: "once" })}>
          Allow
        </button>
      </div>
    );
  } else if (request.method === "vault.code") {
    body = (
      <form
        className="jord-tray-line"
        onSubmit={(e) => {
          e.preventDefault();
          if (code.trim()) onRespond(item, { value: code.trim() });
        }}
      >
        <span className="jord-tray-text" title={text}>
          {text}
        </span>
        <input
          className="jord-tray-code"
          autoComplete="one-time-code"
          placeholder="code"
          value={code}
          maxLength={24}
          onChange={(e) => setCode(e.target.value)}
        />
        <button type="submit" className="jord-tray-btn is-primary" disabled={!code.trim()}>
          Send
        </button>
      </form>
    );
  } else if (request.method === "clarify" && Array.isArray(p.choices) && (p.choices as unknown[]).length > 0 && (p.choices as unknown[]).length <= 3 && !Array.isArray(p.questions)) {
    const choices = p.choices as string[];
    body = (
      <>
        <div className="jord-tray-text is-wrap">{text}</div>
        <div className="jord-tray-line is-chips">
          {choices.map((c) => (
            <button key={c} type="button" className="jord-tray-btn" onClick={() => onRespond(item, { answer: c })}>
              {c}
            </button>
          ))}
          <span className="jord-tray-sp" />
          {takeover ? (
            <button type="button" className="jord-tray-btn is-primary" onClick={() => onTakeOver(item)}>
              Take over
            </button>
          ) : (
            <button type="button" className="jord-tray-link" onClick={() => onOpen(item)}>
              Open →
            </button>
          )}
        </div>
      </>
    );
  } else {
    // Passwords, secrets and multi-part questions are answered in their own chat.
    body = (
      <div className="jord-tray-line">
        <span className="jord-tray-text" title={text}>
          {text}
        </span>
        {takeover ? (
          <button type="button" className="jord-tray-btn is-primary" onClick={() => onTakeOver(item)}>
            Take over
          </button>
        ) : null}
        <button type="button" className="jord-tray-link" onClick={() => onOpen(item)}>
          Open →
        </button>
      </div>
    );
  }

  return (
    <div className="jord-tray-row">
      <div className="jord-tray-head">
        <span className="jord-tray-dot" aria-hidden="true" />
        <button type="button" className="jord-tray-title" onClick={() => onOpen(item)} title="Open chat">
          {item.chatTitle}
        </button>
        <span className="jord-tray-ago">{formatAgo(item.createdAt, now)}</span>
      </div>
      {body}
    </div>
  );
}

/** Top-bar "N need you" label + popover for requests from chats you're not looking at. */
export const InboxTray = memo(function InboxTray({
  items,
  approvalsToInbox,
  onRespond,
  onOpen,
  onTakeOver,
  onToggleApprovals,
}: {
  items: InboxItem[];
  approvalsToInbox: boolean;
  onRespond: (item: InboxItem, result: Record<string, unknown>) => void;
  onOpen: (item: InboxItem) => void;
  onTakeOver: (item: InboxItem) => void;
  onToggleApprovals: (next: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  const now = useNow(open);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => {
    if (items.length === 0) setOpen(false);
  }, [items.length]);

  if (items.length === 0) return null;
  return (
    <div className="jord-tray" ref={ref}>
      <button
        type="button"
        className={`jord-tray-trigger${open ? " is-open" : ""}`}
        aria-expanded={open}
        aria-label={`${items.length} request${items.length === 1 ? "" : "s"} waiting on you`}
        onClick={() => setOpen((o) => !o)}
      >
        {items.length} need{items.length === 1 ? "s" : ""} you
      </button>
      {open ? (
        <div className="jord-tray-pop" role="dialog" aria-label="Waiting on you">
          {items.map((it) => (
            <TrayRow
              key={`${it.sessionId}:${it.request.id}`}
              item={it}
              now={now}
              onRespond={onRespond}
              onOpen={(i) => {
                setOpen(false);
                onOpen(i);
              }}
              onTakeOver={(i) => {
                setOpen(false);
                onTakeOver(i);
              }}
            />
          ))}
          <div className="jord-tray-foot">
            <label className="jord-tray-toggle">
              <input
                type="checkbox"
                checked={approvalsToInbox}
                onChange={(e) => onToggleApprovals(e.target.checked)}
              />
              <span>Ask me before risky commands</span>
            </label>
          </div>
        </div>
      ) : null}
    </div>
  );
});
