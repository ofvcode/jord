import { memo, useEffect, useState } from "react";
import { Clock } from "lucide-react";
import { friendlyModelName } from "../chatParts";
import type { ModelOption, SessionWakeup } from "../../types";

export const REASONING_SHORT: Record<string, string> = {
  default: "Auto",
  none: "Off",
  minimal: "Min",
  low: "Low",
  medium: "Med",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
  ultra: "Ultra",
};

export const REASONING_FULL: Record<string, string> = {
  default: "Default",
  none: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
  ultra: "Ultra",
};

export function formatWakeupCountdown(fireAtSec: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.round(fireAtSec - nowMs / 1000));
  if (diffSec < 60) return `in ${diffSec}s`;
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return `in ${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remM = mins % 60;
  if (hrs < 24) return remM > 0 ? `in ${hrs}h ${remM}m` : `in ${hrs}h`;
  const days = Math.floor(hrs / 24);
  return `in ${days}d`;
}

export function formatWakeupMeta(w: SessionWakeup): string {
  const parts: string[] = [];
  if (w.everyMinutes && w.everyMinutes > 0) {
    const em = w.everyMinutes;
    const lbl = em >= 60 && em % 60 === 0 ? `${Math.round(em / 60)}h` : `${Math.round(em)}m`;
    const until = w.untilAtLocal ? ` until ${w.untilAtLocal.replace(/\s+[A-Z]{2,5}$/, "")}` : "";
    parts.push(`Every ${lbl}${until}`);
  }
  if (w.cancelOnReplyAfterLocal) {
    parts.push(`Cancels if reply ≥ ${w.cancelOnReplyAfterLocal.replace(/\s+[A-Z]{2,5}$/, "")}`);
  } else if (w.cancelOnUserReply) {
    parts.push("Cancels on reply");
  }
  if ((w.retryCount ?? 0) > 0) {
    parts.push(`Retry ${w.retryCount}/${w.maxRetries ?? 2}`);
  }
  if (w.everyMinutes || w.hopCount > 1) {
    parts.push(`hop ${w.hopCount}/${w.maxHops}`);
  }
  return parts.length > 0 ? parts.join(" · ") : `One-shot · hop ${w.hopCount}/${w.maxHops}`;
}

export interface WakeupUpdatePayload {
  at?: string;
  fire_at?: number;
  reason?: string;
  every_minutes?: number;
  until?: string;
  cancel_on_reply_after?: string;
}

export interface WakeupCreatePayload {
  at?: string;
  reason: string;
  every_minutes?: number;
}

export const WakeupStrip = memo(function WakeupStrip({
  wakeups,
  onCreate,
  onUpdate,
  onCancel,
}: {
  wakeups: SessionWakeup[];
  onCreate?: (body: WakeupCreatePayload) => Promise<void> | void;
  onUpdate?: (id: string, body: WakeupUpdatePayload) => Promise<void> | void;
  onCancel?: (id: string) => void;
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [addingNew, setAddingNew] = useState(false);
  const [editTime, setEditTime] = useState("");
  const [editReason, setEditReason] = useState("");
  const [newTime, setNewTime] = useState("30m");
  const [newReason, setNewReason] = useState("");
  const [newEvery, setNewEvery] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (wakeups.length === 0) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, [wakeups.length]);

  useEffect(() => {
    if (expandedId && !wakeups.some((w) => w.id === expandedId)) {
      setExpandedId(null);
      setEditingId(null);
    }
  }, [wakeups, expandedId]);

  if (wakeups.length === 0) return null;

  const visible = showAll ? wakeups : wakeups.slice(0, 1);
  const extraCount = wakeups.length - visible.length;

  const startEdit = (w: SessionWakeup) => {
    setExpandedId(w.id);
    setEditingId(w.id);
    setEditTime(w.fireAtLocal.replace(/\s+[A-Z]{2,5}$/, ""));
    setEditReason(w.reason);
  };

  const commitEdit = async (w: SessionWakeup) => {
    if (!onUpdate || busy) return;
    const nextReason = editReason.trim();
    const nextTime = editTime.trim();
    const origTime = w.fireAtLocal.replace(/\s+[A-Z]{2,5}$/, "");
    const payload: WakeupUpdatePayload = {};
    if (nextReason && nextReason !== w.reason) payload.reason = nextReason;
    if (nextTime && nextTime !== origTime) payload.at = nextTime;
    if (!payload.reason && !payload.at) {
      setEditingId(null);
      return;
    }
    setBusy(true);
    try {
      await onUpdate(w.id, payload);
      setEditingId(null);
    } finally {
      setBusy(false);
    }
  };

  const commitSnooze = async (w: SessionWakeup, mins: number) => {
    if (!onUpdate || busy) return;
    setBusy(true);
    try {
      const baseSec = Math.max(Date.now() / 1000 + 15, w.fireAt);
      await onUpdate(w.id, { fire_at: baseSec + mins * 60 });
    } finally {
      setBusy(false);
    }
  };

  const commitNew = async () => {
    if (!onCreate || busy) return;
    const r = newReason.trim();
    const t = newTime.trim();
    if (!r || !t) return;
    const payload: WakeupCreatePayload = { at: t, reason: r };
    const everyTrim = newEvery.trim().toLowerCase();
    if (everyTrim) {
      const hm = everyTrim.match(/^(\d+(?:\.\d+)?)\s*h$/);
      const mm = everyTrim.match(/^(\d+(?:\.\d+)?)\s*m?$/);
      if (hm) payload.every_minutes = parseFloat(hm[1]) * 60;
      else if (mm) payload.every_minutes = parseFloat(mm[1]);
    }
    setBusy(true);
    try {
      await onCreate(payload);
      setNewReason("");
      setNewEvery("");
      setAddingNew(false);
      setShowAll(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="jord-wakeup-strip" role="status" aria-live="polite">
      {visible.map((w, idx) => {
        const rel = formatWakeupCountdown(w.fireAt, nowMs);
        const isOpen = expandedId === w.id;
        const isEdit = editingId === w.id;
        return (
          <div key={w.id} className="jord-wakeup-item">
            <div
              className="jord-wakeup-row"
              onClick={() => {
                setEditingId(null);
                setExpandedId((prev) => (prev === w.id ? null : w.id));
              }}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setEditingId(null);
                  setExpandedId((prev) => (prev === w.id ? null : w.id));
                }
              }}
              aria-expanded={isOpen}
            >
              <Clock size={12.5} className="jord-wakeup-icon" aria-hidden="true" />
              <span className="jord-wakeup-time">{w.fireAtLocal.replace(/\s+[A-Z]{2,5}$/, "")}</span>
              <span className="jord-wakeup-rel">{rel}</span>
              <span className="jord-wakeup-sep" aria-hidden="true">·</span>
              <span className="jord-wakeup-reason" title={w.reason}>
                {w.reason}
              </span>
              {idx === 0 && extraCount > 0 ? (
                <button
                  type="button"
                  className="jord-wakeup-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowAll(true);
                  }}
                >
                  +{extraCount} ▾
                </button>
              ) : null}
              {idx === 0 && showAll && wakeups.length > 1 ? (
                <button
                  type="button"
                  className="jord-wakeup-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowAll(false);
                  }}
                >
                  less ▴
                </button>
              ) : null}
              {idx === 0 && onCreate ? (
                <button
                  type="button"
                  className="jord-wakeup-btn jord-wakeup-btn--sky"
                  onClick={(e) => {
                    e.stopPropagation();
                    setAddingNew((prev) => !prev);
                  }}
                  title="Arm a wakeup timer in this chat"
                  aria-label="Arm a new wakeup timer"
                >
                  +
                </button>
              ) : null}
              {!isOpen && !onCreate && onCancel ? (
                <button
                  type="button"
                  className="jord-wakeup-cancel"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCancel(w.id);
                  }}
                  aria-label={`Cancel wakeup: ${w.reason}`}
                >
                  Cancel
                </button>
              ) : null}
            </div>

            {isOpen ? (
              <div className="jord-wakeup-drawer">
                {isEdit ? (
                  <form
                    className="jord-wakeup-edit-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void commitEdit(w);
                    }}
                  >
                    <input
                      type="text"
                      className="jord-wakeup-input jord-wakeup-input--time"
                      value={editTime}
                      onChange={(e) => setEditTime(e.target.value)}
                      placeholder="8:15 AM / 30m"
                      aria-label="Wakeup time"
                    />
                    <input
                      type="text"
                      className="jord-wakeup-input jord-wakeup-input--reason"
                      value={editReason}
                      onChange={(e) => setEditReason(e.target.value)}
                      placeholder="Reason"
                      aria-label="Wakeup reason"
                    />
                    <button type="submit" className="jord-wakeup-btn jord-wakeup-btn--sky" disabled={busy}>
                      Save
                    </button>
                    <button
                      type="button"
                      className="jord-wakeup-btn"
                      onClick={() => setEditingId(null)}
                    >
                      Done
                    </button>
                  </form>
                ) : (
                  <>
                    <span className="jord-wakeup-meta">{formatWakeupMeta(w)}</span>
                    <span className="jord-wakeup-actions">
                      {onUpdate ? (
                        <>
                          <button
                            type="button"
                            className="jord-wakeup-btn"
                            disabled={busy}
                            onClick={() => void commitSnooze(w, 15)}
                          >
                            +15m
                          </button>
                          <button
                            type="button"
                            className="jord-wakeup-btn"
                            disabled={busy}
                            onClick={() => void commitSnooze(w, 60)}
                          >
                            +1h
                          </button>
                          <button
                            type="button"
                            className="jord-wakeup-btn"
                            disabled={busy}
                            onClick={() => startEdit(w)}
                          >
                            Edit
                          </button>
                        </>
                      ) : null}
                      {onCancel ? (
                        <button
                          type="button"
                          className="jord-wakeup-cancel"
                          disabled={busy}
                          onClick={() => onCancel(w.id)}
                        >
                          Cancel
                        </button>
                      ) : null}
                    </span>
                  </>
                )}
              </div>
            ) : null}
          </div>
        );
      })}

      {addingNew && onCreate ? (
        <div className="jord-wakeup-drawer">
          <form
            className="jord-wakeup-edit-form"
            onSubmit={(e) => {
              e.preventDefault();
              void commitNew();
            }}
          >
            <input
              type="text"
              className="jord-wakeup-input jord-wakeup-input--time"
              value={newTime}
              onChange={(e) => setNewTime(e.target.value)}
              placeholder="30m / 8:15a"
              aria-label="When to wake up"
            />
            <input
              type="text"
              className="jord-wakeup-input jord-wakeup-input--reason"
              value={newReason}
              onChange={(e) => setNewReason(e.target.value)}
              placeholder="What should Jord do?"
              aria-label="Wakeup reason"
              autoFocus
            />
            <input
              type="text"
              className="jord-wakeup-input jord-wakeup-input--every"
              value={newEvery}
              onChange={(e) => setNewEvery(e.target.value)}
              placeholder="every 1h"
              title="Optional repeat interval (e.g. 60m or 1h)"
              aria-label="Repeat interval"
            />
            <button
              type="submit"
              className="jord-wakeup-btn jord-wakeup-btn--sky"
              disabled={busy || !newReason.trim() || !newTime.trim()}
            >
              Arm
            </button>
            <button
              type="button"
              className="jord-wakeup-btn"
              onClick={() => setAddingNew(false)}
            >
              Cancel
            </button>
          </form>
        </div>
      ) : null}
    </div>
  );
});
