import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

async function loadWorker(overrides = {}) {
  const source = await readFile(new URL("../pwa/sw.js", import.meta.url), "utf8");
  const listeners = new Map();
  const shown = [];
  const existing = [];
  const self = {
    location: { origin: "https://example.github.io" },
    registration: {
      scope: "https://example.github.io/socket/",
      async showNotification(title, options) { shown.push({ title, options }); },
      async getNotifications({ tag }) { return existing.filter((item) => item.tag === tag); }
    },
    clients: {
      async matchAll() { return overrides.clients || []; },
      async openWindow(url) { return { opened: url }; }
    },
    addEventListener(type, listener) { listeners.set(type, listener); },
    skipWaiting: async () => {},
  };
  Object.assign(self, overrides.self || {});
  vm.runInNewContext(source, {
    self,
    URL,
    caches: {},
    fetch: async () => { throw new Error("not used in this test"); }
  });
  return { listeners, shown, existing, self };
}

function dispatchPush(listener, payload) {
  let pending = Promise.resolve();
  listener({
    data: { json: () => payload, text: () => JSON.stringify(payload) },
    waitUntil(promise) { pending = Promise.resolve(promise); }
  });
  return pending;
}

test("Web Push groups updated notifications by stable Android notification key", async () => {
  const worker = await loadWorker();
  await dispatchPush(worker.listeners.get("push"), {
    notification: { title: "Chat: Alice", body: "new message" },
    data: { eventId: "event-2", notificationKey: "android-key-1", action: "show" }
  });

  assert.equal(worker.shown.length, 1);
  assert.equal(worker.shown[0].title, "Chat: Alice");
  assert.equal(worker.shown[0].options.tag, "android-key-1");
  assert.equal(worker.shown[0].options.renotify, false);
  assert.equal(worker.shown[0].options.data.eventId, "event-2");
});

test("dismiss control push replaces sensitive content with a visible generic notice", async () => {
  const worker = await loadWorker();

  await dispatchPush(worker.listeners.get("push"), {
    notification: { title: "Notification Bridge", body: "" },
    data: { eventId: "remove-1", notificationKey: "android-key-1", action: "dismiss" }
  });

  assert.equal(worker.shown.length, 1);
  assert.equal(worker.shown[0].title, "Notification Bridge");
  assert.equal(worker.shown[0].options.body, "Android側で通知が削除されました");
  assert.equal(worker.shown[0].options.tag, "android-key-1");
  assert.equal(worker.shown[0].options.renotify, false);
});

test("notification click focuses only a window inside the PWA service-worker scope", async () => {
  const focused = [];
  const worker = await loadWorker({
    clients: [
      { url: "https://example.github.io/other-app/", focus: async () => focused.push("other") },
      { url: "https://example.github.io/socket/index.html", focus: async () => focused.push("pwa") }
    ]
  });
  let pending = Promise.resolve();
  worker.listeners.get("notificationclick")({
    notification: { close() {} },
    waitUntil(promise) { pending = Promise.resolve(promise); }
  });
  await pending;
  assert.deepEqual(focused, ["pwa"]);
});
