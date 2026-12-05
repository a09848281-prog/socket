const DB_NAME = "notification-bridge";
const DB_VERSION = 1;
const PROCESSED_STORE = "processed";
const EVENT_STORE = "events";

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore(PROCESSED_STORE, { keyPath: "eventId" });
      db.createObjectStore(EVENT_STORE, { keyPath: "eventId" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function applyEventExactlyOnce(event) {
  if (!event?.eventId || !event?.type || !event?.createdAt) throw new Error("Invalid bridge event");
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([PROCESSED_STORE, EVENT_STORE], "readwrite");
    const processed = tx.objectStore(PROCESSED_STORE);
    const events = tx.objectStore(EVENT_STORE);
    const prior = processed.get(event.eventId);
    prior.onsuccess = () => {
      if (prior.result) return resolve({ applied: false });
      // Persist payload encrypted by the lock-key module before production use.
      events.put(event);
      processed.put({ eventId: event.eventId, processedAt: Date.now() });
      resolve({ applied: true });
    };
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });
}

const state = document.querySelector("#connection-state");
const count = document.querySelector("#event-count");
let applied = 0;

// Integration boundary: use an Ably client initialized with a short-lived GAS-issued token.
export async function receiveBridgeEvent(event) {
  const result = await applyEventExactlyOnce(event);
  if (result.applied) {
    applied += 1;
    count.textContent = applied + " 件";
  }
  return { eventId: event.eventId, accepted: true, duplicate: !result.applied };
}

state.textContent = window.APP_CONFIG?.gasApiUrl ? "認証サーバー設定済み" : "config.js を設定してください";
if ("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js").catch(() => {});
