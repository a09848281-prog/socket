const CACHE = "notification-bridge-shell-v8";
const SHELL = [
  "./",
  "./index.html",
  "./app.js",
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
  const source = payload?.notification || {};
  const title = typeof source.title === "string" && source.title
    ? source.title
    : "Notification Bridge";
  const options = {
    body: typeof source.body === "string" ? source.body : "",
    icon: typeof source.icon === "string" ? source.icon : undefined,
    badge: typeof source.badge === "string" ? source.badge : undefined,
    tag: typeof source.tag === "string"
      ? source.tag
      : (payload?.data?.eventId ? String(payload.data.eventId) : undefined),
    data: payload?.data && typeof payload.data === "object" ? payload.data : {}
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if ("focus" in client) return client.focus();
    }
    return self.clients.openWindow(self.registration.scope);
  })());
});
