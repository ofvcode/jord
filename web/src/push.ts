/** Native iOS 16.4+ PWA & desktop Web Push helpers for Jord */

import { api } from "./api";

export type PushSupportState =
  | "supported"
  | "needs_ios_home_screen"
  | "needs_https"
  | "unsupported";

export function isIosDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

export function isStandalonePwa(): boolean {
  if (typeof window === "undefined") return false;
  return (
    (window.navigator as { standalone?: boolean }).standalone === true ||
    window.matchMedia?.("(display-mode: standalone)").matches === true
  );
}

export function getPushSupportState(): PushSupportState {
  if (typeof window === "undefined") return "unsupported";
  if (!window.isSecureContext) return "needs_https";
  if (isIosDevice() && !isStandalonePwa()) return "needs_ios_home_screen";
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    return "unsupported";
  }
  return "supported";
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function ensureServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (import.meta.env.MODE === "demo") return null;
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator) || !window.isSecureContext) {
    return null;
  }
  try {
    const existing = await navigator.serviceWorker.getRegistration("/");
    if (existing) return existing;
    return await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  } catch {
    return null;
  }
}

export async function getCurrentPushSubscription(): Promise<PushSubscription | null> {
  const reg = await ensureServiceWorker();
  if (!reg?.pushManager) return null;
  try {
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export async function pushDeviceStatus() {
  const sub = await getCurrentPushSubscription();
  if (sub && "Notification" in window && Notification.permission === "granted") {
    return api.getPushStatus(sub.endpoint);
  }
  const cfg = await api.getPushConfig();
  return { registered: false, subscriptionCount: cfg.subscriptionCount };
}

export async function enableWebPush(): Promise<{ endpoint: string; subscriptionCount: number }> {
  const support = getPushSupportState();
  if (support === "needs_https") {
    throw new Error("Open Jord over HTTPS to enable lock-screen push.");
  }
  if (support === "needs_ios_home_screen") {
    throw new Error("On iOS, tap Share → Add to Home Screen first, then open Jord from the Home Screen icon.");
  }
  if (support !== "supported") {
    throw new Error("This browser does not support Web Push notifications.");
  }

  const perm = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
  if (perm !== "granted") {
    throw new Error("Allow notifications for Jord in this device’s browser or system settings, then try again.");
  }

  const reg = await ensureServiceWorker();
  if (!reg) throw new Error("Could not register Jord Service Worker.");
  await navigator.serviceWorker.ready;

  const cfg = await api.getPushConfig();
  if (!cfg.publicKey) throw new Error("Bridge did not return a VAPID public key.");

  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(cfg.publicKey),
    });
  }
  const json = sub.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
    throw new Error("Browser returned an incomplete push subscription.");
  }

  const label = isIosDevice() ? "iPhone PWA" : navigator.platform || "Browser";
  const res = await api.subscribePush({
    endpoint: json.endpoint,
    keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
    label,
  });
  return { endpoint: res.endpoint, subscriptionCount: res.subscriptionCount };
}

export async function disableWebPush(): Promise<void> {
  const sub = await getCurrentPushSubscription();
  if (!sub) return;
  const ep = sub.endpoint;
  try {
    await sub.unsubscribe();
  } catch {
    // ignore browser-side unsubscribe failure
  }
  await api.unsubscribePush(ep);
}
