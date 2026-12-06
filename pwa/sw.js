const CACHE = "notification-bridge-shell-v10";
const SHELL = [
  "./",
  "./index.html",
  "./app.js",
  "./push-permission.mjs",
  "./crypto.js",
  "./store.js",
  "./realtime.js",
  "./protocol.mjs",
  "./style.css",
  "./config.js",
  "./manifest.webmanifest"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key.startsWith("notification-bridge-shell-") && key !== CACHE)
        .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith("/config.js")) {
    event.respondWith(
      fetch(event.request, { cache: "no-store" }).then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(event.request, copy));
        }
        return response;
      }).catch(async () => {
        const cached = await caches.match(event.request);
        if (cached) return cached;
        throw new Error("runtime_config_unavailable");
      })
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request))
  );
});


self.addEventListener("push", (event) => {
  if (!event.data) return;
  let payload;
  try {
    payload = event.data.json();
  } catch {
    payload = { notification: { title: "Notification Bridge", body: event.data.text() } };
  }

  const data = payload?.data && typeof payload.data === "object" ? payload.data : {};
  const notificationKey = typeof data.notificationKey === "string" ? data.notificationKey.slice(0, 128) : "";
  const tag = notificationKey || (data.eventId ? String(data.eventId) : "");

  // Safari requires every Web Push event to produce a user-visible
  // notification; silent push is unsupported. Replace the sensitive old
  // message with a generic status notification using the same stable tag.
  if (data.action === "dismiss") {
    event.waitUntil(self.registration.showNotification("Notification Bridge", {
      body: "Android側で通知が削除されました",
      tag: tag || "notification-bridge-dismiss",
      renotify: false,
      data
    }));
    return;
  }

  const source = payload?.notification || {};
  const title = typeof source.title === "string" && source.title
    ? source.title
    : "Notification Bridge";
  const options = {
    body: typeof source.body === "string" ? source.body : "",
    icon: typeof source.icon === "string" ? source.icon : undefined,
    badge: typeof source.badge === "string" ? source.badge : undefined,
    // Use the Android notification's stable key so updates replace the prior
    // OS notification; eventId remains available for delivery deduplication.
    tag: tag || (typeof source.tag === "string" ? source.tag : undefined),
    renotify: false,
    data
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const scope = new URL(self.registration.scope);
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      try {
        const clientUrl = new URL(client.url);
        const inScope = clientUrl.origin === scope.origin &&
          clientUrl.pathname.startsWith(scope.pathname);
        if (inScope && "focus" in client) return client.focus();
      } catch {
        // Ignore malformed or unrelated client URLs.
      }
    }
    return self.clients.openWindow(scope.href);
  })());
});
