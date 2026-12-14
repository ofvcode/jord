/* Jord PWA Service Worker — native iOS 16.4+ & desktop Web Push notifications */

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let data = { title: "Jord", body: "Update ready" };
  try {
    if (event.data) {
      data = Object.assign(data, event.data.json());
    }
  } catch {
    try {
      data.body = event.data ? event.data.text() : data.body;
    } catch {
      // ignore
    }
  }

  const title = data.title || "Jord";
  const options = {
    body: data.body || "",
    icon: "/apple-touch-icon.png?v=2",
    badge: "/apple-touch-icon.png?v=2",
    tag: data.tag || (data.sessionId ? `jord-${data.sessionId}` : "jord"),
    renotify: true,
    data: {
      attentionId: data.attentionId || null,
      sessionId: data.sessionId || null,
      url: data.url || (data.sessionId ? `/?chat=${encodeURIComponent(data.sessionId)}` : "/"),
    },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const payload = (event.notification && event.notification.data) || {};
  const sessionId = payload.sessionId || null;
  const targetUrl = payload.url || (sessionId ? `/?chat=${encodeURIComponent(sessionId)}` : "/");

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ("focus" in client) {
          client.focus();
          if (payload.attentionId) {
            client.postMessage({ type: "jord_attention", id: payload.attentionId });
          } else if (sessionId) {
            client.postMessage({ type: "jord_open_chat", sessionId });
          }
          return;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    }),
  );
});
