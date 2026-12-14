import { useElapsed } from "./chatParts";

export interface CompressionState {
  state: "running" | "done";
  startedAt?: number;
  doneAt?: number;
  before?: number | null;
  after?: number | null;
  messages?: number;
  count?: number;
  noop?: boolean;
}

function fmtElapsed(ms: number): string {
  const s = Math.floor(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

/** Top-bar status while Hermes compresses the chat's context, then a short green confirmation. */
export function CompressionStatus({ state }: { state: CompressionState }) {
  const running = state.state === "running";
  const ms = useElapsed(state.startedAt ? state.startedAt * 1000 : undefined, running);
  if (running) {
    return (
      <span className="jord-compress-status is-running" title="Hermes is summarizing older messages to free up context">
        Compressing memory… {fmtElapsed(ms)}
      </span>
    );
  }
  if (state.noop) {
    return <span className="jord-compress-status is-noop">Nothing to compress yet</span>;
  }
  const detail = state.messages ? ` · ${state.messages.toLocaleString()} msgs folded` : "";
  const nth = state.count && state.count > 1 ? ` (${state.count}×)` : "";
  return (
    <span
      className="jord-compress-status is-done"
      title={state.messages ? `${state.messages.toLocaleString()} messages folded into a summary${nth}` : undefined}
    >
      ✓ Memory compressed{detail}
    </span>
  );
}
