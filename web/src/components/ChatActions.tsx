import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Archive, Pencil, Pin, PinOff, Trash2 } from "lucide-react";

export type ChatAction = "rename" | "pin" | "archive" | "delete";

const SKIP_CONFIRM_KEY = "jord_skip_delete_confirm_v1";

export function readSkipDeleteConfirm(): boolean {
  try {
    return localStorage.getItem(SKIP_CONFIRM_KEY) === "1";
  } catch {
    return false;
  }
}

function writeSkipDeleteConfirm(v: boolean) {
  try {
    if (v) localStorage.setItem(SKIP_CONFIRM_KEY, "1");
    else localStorage.removeItem(SKIP_CONFIRM_KEY);
  } catch {
    // per-viewer convenience only
  }
}

/** Rename / Pin / Archive / Delete, opened from a row's ⋯ button or a right-click at the cursor. */
export function ChatRowMenu({
  x,
  y,
  pinned,
  running,
  onPick,
  onClose,
}: {
  x: number;
  y: number;
  pinned: boolean;
  running: boolean;
  onPick: (action: ChatAction) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  // Keep the menu inside the window (flip up/left near the edges).
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const pad = 8;
    let left = x;
    let top = y;
    if (left + r.width > window.innerWidth - pad) left = Math.max(pad, window.innerWidth - pad - r.width);
    if (top + r.height > window.innerHeight - pad) top = Math.max(pad, y - r.height);
    setPos({ left, top });
  }, [x, y]);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onCloseRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const btns = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
        if (!btns.length) return;
        e.preventDefault();
        const cur = btns.indexOf(document.activeElement as HTMLButtonElement);
        const next = e.key === "ArrowDown" ? (cur + 1) % btns.length : (cur - 1 + btns.length) % btns.length;
        btns[next]?.focus();
      }
    };
    const onResize = () => onCloseRef.current();
    const onScroll = (e: Event) => {
      // Only close when scrolling the sidebar/window itself, not background chat streaming auto-scroll.
      const target = e.target as HTMLElement | Document | null;
      if (target instanceof HTMLElement && !target.closest(".jord-drawer-scroll, .astryx-mobile-nav-drawer")) {
        return;
      }
      onCloseRef.current();
    };
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("touchstart", onDown, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    document.addEventListener("scroll", onScroll, true);
    ref.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("touchstart", onDown, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("scroll", onScroll, true);
      if (prevFocus && prevFocus.isConnected) prevFocus.focus();
    };
  }, []);

  const item = (action: ChatAction, icon: React.ReactNode, label: string, opts?: { danger?: boolean; hint?: string; disabled?: boolean; title?: string }) => (
    <button
      type="button"
      role="menuitem"
      className={`jord-chatmenu-item${opts?.danger ? " is-danger" : ""}`}
      disabled={opts?.disabled}
      title={opts?.title}
      onClick={() => {
        onClose();
        onPick(action);
      }}
    >
      {icon}
      <span>{label}</span>
      {opts?.hint ? <span className="jord-chatmenu-hint">{opts.hint}</span> : null}
    </button>
  );

  return createPortal(
    <div ref={ref} className="jord-chatmenu" role="menu" style={{ left: pos.left, top: pos.top }} onContextMenu={(e) => e.preventDefault()}>
      {item("rename", <Pencil size={14} />, "Rename")}
      {item("pin", pinned ? <PinOff size={14} /> : <Pin size={14} />, pinned ? "Unpin" : "Pin to top")}
      {item("archive", <Archive size={14} />, "Archive", { disabled: running, title: running ? "Stop the run first" : undefined })}
      <div className="jord-chatmenu-sep" />
      {item("delete", <Trash2 size={14} />, "Delete", {
        danger: true,
        hint: "Del",
        disabled: running,
        title: running ? "Stop the run first" : undefined,
      })}
    </div>,
    document.body,
  );
}

/** "Delete chat?" confirm. Names the chat; deleting still leaves a few seconds to undo. */
export function DeleteChatDialog({
  title,
  undoSeconds,
  onCancel,
  onConfirm,
}: {
  title: string;
  undoSeconds: number;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const [skip, setSkip] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  useEffect(() => {
    const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Focus Cancel on mount (safer than focusing destructive Delete) and never re-steal focus on re-renders.
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancelRef.current();
        return;
      }
      if (e.key === "Tab" && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (!focusables.length) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (prevFocus && prevFocus.isConnected) prevFocus.focus();
    };
  }, []);
  return createPortal(
    <div className="jord-confirm-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div ref={dialogRef} className="jord-confirm" role="alertdialog" aria-modal="true" aria-labelledby="jord-del-title">
        <h4 id="jord-del-title">Delete chat?</h4>
        <p>
          <b>{title}</b> and its messages will be removed from Hermes. You&rsquo;ll have {undoSeconds} seconds to undo.
        </p>
        <p className="jord-confirm-muted">Want to keep it? Use Archive to hide it instead.</p>
        <label className="jord-confirm-skip">
          <input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} />
          Don&rsquo;t ask again (Undo still works)
        </label>
        <div className="jord-confirm-actions">
          <button ref={cancelRef} type="button" className="jord-confirm-btn" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="jord-confirm-btn is-danger"
            onClick={() => {
              if (skip) writeSkipDeleteConfirm(true);
              onConfirm();
            }}
          >
            Delete
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Bottom toast with Undo and a draining line; `durationMs` must match the caller's timer. */
export function UndoToast({
  label,
  durationMs,
  onUndo,
  icon,
}: {
  label: string;
  durationMs: number;
  onUndo: () => void;
  icon: "delete" | "archive";
}) {
  return createPortal(
    <div className="jord-undo-toast" role="status">
      {icon === "delete" ? <Trash2 size={14} /> : <Archive size={14} />}
      <span className="jord-undo-label">{label}</span>
      <button type="button" className="jord-undo-btn" onClick={onUndo}>
        Undo
      </button>
      <span className="jord-undo-bar" style={{ animationDuration: `${durationMs}ms` }} aria-hidden="true" />
    </div>,
    document.body,
  );
}

/** Inline title editor that replaces a sidebar row while renaming. */
export function RenameRow({ initial, onSave, onCancel }: { initial: string; onSave: (title: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const commit = () => {
    if (done.current) return;
    done.current = true;
    const t = value.trim();
    if (t && t !== initial) onSave(t);
    else onCancel();
  };
  return (
    <div className="jord-drawer-row is-renaming">
      <input
        ref={ref}
        className="jord-rename-input"
        value={value}
        maxLength={120}
        aria-label="Chat name"
        onChange={(e) => setValue(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter") commit();
          if (e.key === "Escape") {
            done.current = true;
            onCancel();
          }
        }}
      />
    </div>
  );
}
