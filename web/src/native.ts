/**
 * Typed React <-> Swift native bridge for the Jord iOS app (WKWebView shell).
 *
 * Completely safe no-op in regular web browsers and desktop Tauri.
 */

export type HapticStyle =
  | "light"
  | "medium"
  | "heavy"
  | "soft"
  | "rigid"
  | "selection"
  | "success"
  | "warning"
  | "error";

export interface JordNativeEventDetail {
  type: "foreground" | "openNewChat" | "openTab" | "openControls" | "reload" | "focusComposer";
  tab?: "chat" | "screen" | "routines" | "usage" | "hub";
}

interface WebKitMessageHandler {
  postMessage: (message: unknown) => void;
}

interface JordNativeWindow extends Window {
  __JORD_IOS_NATIVE__?: {
    platform: "ios";
    version: string;
  };
  webkit?: {
    messageHandlers?: {
      jord?: WebKitMessageHandler;
    };
  };
}

function getHandler(): WebKitMessageHandler | null {
  if (typeof window === "undefined") return null;
  const w = window as JordNativeWindow;
  return w.webkit?.messageHandlers?.jord ?? null;
}

export function isNativeIOS(): boolean {
  if (typeof window === "undefined") return false;
  const w = window as JordNativeWindow;
  return Boolean(w.__JORD_IOS_NATIVE__?.platform === "ios" || w.webkit?.messageHandlers?.jord);
}

function postNative(action: string, payload?: Record<string, unknown>): boolean {
  const handler = getHandler();
  if (!handler) return false;
  try {
    handler.postMessage({ action, ...(payload || {}) });
    return true;
  } catch {
    return false;
  }
}

export const nativeBridge = {
  isIOS: isNativeIOS,

  ready(): void {
    postNative("ready");
  },

  haptic(style: HapticStyle = "light"): void {
    postNative("haptic", { style });
  },

  setTheme(mode: "dark" | "light", bgColor: string): void {
    postNative("setTheme", { mode, bgColor });
  },

  copy(text: string): boolean {
    if (postNative("copy", { text })) return true;
    return false;
  },

  share(payload: { text?: string; url?: string; title?: string }): boolean {
    return postNative("share", payload);
  },

  openExternal(url: string): boolean {
    return postNative("openExternal", { url });
  },

  openServerSettings(): boolean {
    return postNative("openServerSettings");
  },

  subscribe(listener: (event: JordNativeEventDetail) => void): () => void {
    if (typeof window === "undefined") return () => {};
    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent<JordNativeEventDetail>).detail;
      if (detail && typeof detail.type === "string") {
        listener(detail);
      }
    };
    window.addEventListener("jord:native", handler);
    return () => window.removeEventListener("jord:native", handler);
  },
};
