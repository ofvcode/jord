import {
  Component, createContext, lazy, memo, Suspense, useContext, useMemo, useState,
  type ComponentProps, type ReactNode,
} from "react";
import { Markdown as AstryxMarkdown } from "@astryxdesign/core/Markdown";

const DesktopMarkdown = lazy(() => import("./DesktopMarkdown"));
const mathKey = "jord.markdown.math";
const Settings = createContext({ desktop: false, math: false, changeMath: (_on: boolean) => {} });
export const useMarkdownSettings = () => useContext(Settings);

export function MarkdownProvider({ desktop, children }: { desktop: boolean; children: ReactNode }) {
  const [math, setMath] = useState(() => {
    try { return localStorage.getItem(mathKey) === "true"; } catch { return false; }
  });
  const value = useMemo(() => ({
    desktop: desktop || "__TAURI_INTERNALS__" in window,
    math,
    changeMath(on: boolean) {
      setMath(on);
      try { localStorage.setItem(mathKey, String(on)); } catch { /* Session only. */ }
    },
  }), [desktop, math]);
  return <Settings.Provider value={value}>{children}</Settings.Provider>;
}

// A failed optional chunk or malformed message must not take down the conversation.
class MarkdownBoundary extends Component<{ children: ReactNode; fallback: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

export type MessageKind = "assistant" | "user" | "thought";
type Props = ComponentProps<typeof AstryxMarkdown> & { kind?: MessageKind };

export const ChatMarkdown = memo(function ChatMarkdown({ kind = "assistant", ...props }: Props) {
  const { desktop, math } = useMarkdownSettings();
  if (!desktop) return <AstryxMarkdown {...props} />;
  const fallback = <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{props.children}</div>;
  return (
    <MarkdownBoundary fallback={fallback}>
      <Suspense fallback={fallback}>
        <DesktopMarkdown kind={kind} math={math} components={props.components} streaming={props.isStreaming}>
          {props.children}
        </DesktopMarkdown>
      </Suspense>
    </MarkdownBoundary>
  );
});
