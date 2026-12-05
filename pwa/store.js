const NAME = "bridge";
const VERSION = 4;
const RECEIPT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const TOMBSTONE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
let databasePromise = null;

export function db() {
  if (!databasePromise) {
    databasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(NAME, VERSION);
      request.onupgradeneeded = (event) => {
        const database = request.result;
        const transaction = request.transaction;

        if (!database.objectStoreNames.contains("events")) {
          database.createObjectStore("events", { keyPath: "eventId" });
        }
        if (!database.objectStoreNames.contains("meta")) {
          database.createObjectStore("meta");
        }

        if (event.oldVersion < 3) {
          const receipts = database.objectStoreNames.contains("receipts")
            ? transaction.objectStore("receipts")
            : database.createObjectStore("receipts", { keyPath: "eventId" });
          if (!database.objectStoreNames.contains("tombstones")) {
            database.createObjectStore("tombstones", { keyPath: "tombstoneId" });
          }

          // Migrate deduplication for notifications already present in older stores.
          const cursorRequest = transaction.objectStore("events").openCursor();
          cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result;
            if (!cursor) return;
            const value = cursor.value;
            if (value?.eventId) {
              receipts.put({
                eventId: value.eventId,
                receivedAt: Number(value.at) || Date.now()
              });
            }
            cursor.continue();
          };
        }

        if (event.oldVersion < 4) {
          const receipts = transaction.objectStore("receipts");
          if (!receipts.indexNames.contains("receivedAt")) {
            receipts.createIndex("receivedAt", "receivedAt", { unique: false });
          }
          const tombstones = transaction.objectStore("tombstones");
          if (!tombstones.indexNames.contains("at")) {
            tombstones.createIndex("at", "at", { unique: false });
          }
        }
      };

      request.onsuccess = () => {
        const database = request.result;
        database.onversionchange = () => {
          database.close();
          databasePromise = null;
        };
        resolve(database);
      };
      request.onerror = () => {
        databasePromise = null;
        reject(request.error || new Error("indexeddb_open_failed"));
      };
      request.onblocked = () => {
        databasePromise = null;
        reject(new Error("indexeddb_upgrade_blocked_close_other_tabs"));
      };
    }).catch((error) => {
      databasePromise = null;
      throw error;
    });
  }
  return databasePromise;
}

export async function put(store, key, value) {
  const database = await db();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(store, "readwrite");
    const objectStore = transaction.objectStore(store);
    if (objectStore.keyPath) objectStore.put(value);
    else objectStore.put(value, key);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("indexeddb_write_failed"));
    transaction.onabort = () => reject(transaction.error || new Error("indexeddb_write_aborted"));
  });
}

export async function get(store, key) {
  const database = await db();
  return new Promise((resolve, reject) => {
    const request = database.transaction(store).objectStore(store).get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("indexeddb_read_failed"));
  });
}

export async function remove(store, key) {
  const database = await db();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(store, "readwrite");
    transaction.objectStore(store).delete(key);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("indexeddb_delete_failed"));
    transaction.onabort = () => reject(transaction.error || new Error("indexeddb_delete_aborted"));
  });
}

export async function list() {
  return listStore("events");
}

export async function listStore(store) {
  const database = await db();
  return new Promise((resolve, reject) => {
    const request = database.transaction(store).objectStore(store).getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error || new Error("indexeddb_list_failed"));
  });
}

export async function pruneEvents(maxCount = 500, maxAgeMs = 30 * 24 * 60 * 60 * 1000) {
  const database = await db();
  const entries = await listStore("events");
  const cutoff = Date.now() - maxAgeMs;
  const ordered = entries.sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0));
  const removeIds = new Set(
    ordered
      .filter((entry) => Number(entry.at) < cutoff)
      .map((entry) => entry.eventId)
  );

  let remaining = ordered.length - removeIds.size;
  for (const entry of ordered) {
    if (remaining <= maxCount) break;
    if (removeIds.has(entry.eventId)) continue;
    removeIds.add(entry.eventId);
    remaining -= 1;
  }
  if (!removeIds.size) return 0;

  return new Promise((resolve, reject) => {
    const transaction = database.transaction("events", "readwrite");
    const objectStore = transaction.objectStore("events");
    for (const eventId of removeIds) objectStore.delete(eventId);
    transaction.oncomplete = () => resolve(removeIds.size);
    transaction.onerror = () => reject(transaction.error || new Error("event_prune_failed"));
    transaction.onabort = () => reject(transaction.error || new Error("event_prune_aborted"));
  });
}

export async function hasEvent(id) {
  const entry = await get("receipts", id);
  if (!entry) return false;
  if (Date.now() - Number(entry.receivedAt || 0) > RECEIPT_RETENTION_MS) {
    await remove("receipts", id);
    return false;
  }
  return true;
}

export async function rememberEvent(id) {
  const database = await db();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction("receipts", "readwrite");
    const store = transaction.objectStore("receipts");
    const cutoff = Date.now() - RECEIPT_RETENTION_MS;
    const cursorRequest = store.index("receivedAt").openCursor(IDBKeyRange.upperBound(cutoff));
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
        return;
      }
      store.put({ eventId: id, receivedAt: Date.now() });
    };
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("receipt_write_failed"));
    transaction.onabort = () => reject(transaction.error || new Error("receipt_write_aborted"));
  });
}

export async function getTombstone(tombstoneId) {
  const database = await db();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction("tombstones", "readwrite");
    const store = transaction.objectStore("tombstones");
    const request = store.get(tombstoneId);
    let value;
    request.onsuccess = () => {
      value = request.result;
      if (value && Date.now() - Number(value.at || 0) > TOMBSTONE_RETENTION_MS) {
        store.delete(tombstoneId);
        value = undefined;
      }
    };
    transaction.oncomplete = () => resolve(value);
    transaction.onerror = () => reject(transaction.error || new Error("tombstone_read_failed"));
    transaction.onabort = () => reject(transaction.error || new Error("tombstone_read_aborted"));
  });
}

export async function putTombstone(tombstoneId, encrypted) {
  const database = await db();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction("tombstones", "readwrite");
    const store = transaction.objectStore("tombstones");
    const cutoff = Date.now() - TOMBSTONE_RETENTION_MS;
    const cursorRequest = store.index("at").openCursor(IDBKeyRange.upperBound(cutoff));
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
        return;
      }
      store.put({ tombstoneId, encrypted, at: Date.now() });
    };
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("tombstone_write_failed"));
    transaction.onabort = () => reject(transaction.error || new Error("tombstone_write_aborted"));
  });
}

// Re-encrypt protected records and protection metadata in one IndexedDB transaction.
export async function replaceProtectedData({
  credential, events, tombstones = [], mode, salt, localKey, keyCheck
}) {
  const database = await db();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(["meta", "events", "tombstones"], "readwrite");
    const meta = transaction.objectStore("meta");
    const eventStore = transaction.objectStore("events");
    const tombstoneStore = transaction.objectStore("tombstones");

    if (credential) meta.put(credential, "credential");
    else meta.delete("credential");

    meta.put(mode, "securityMode");
    if (keyCheck) meta.put(keyCheck, "keyCheck");
    if (salt) meta.put(salt, "salt");
    else meta.delete("salt");
    if (localKey) meta.put(localKey, "localKey");
    else meta.delete("localKey");

    eventStore.clear();
    for (const event of events) eventStore.put(event);
    tombstoneStore.clear();
    for (const tombstone of tombstones) tombstoneStore.put(tombstone);

    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("protection_update_failed"));
    transaction.onabort = () => reject(transaction.error || new Error("protection_update_aborted"));
  });
}

export async function clearAll() {
  const database = await db();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(["meta", "events", "receipts", "tombstones"], "readwrite");
    transaction.objectStore("meta").clear();
    transaction.objectStore("events").clear();
    transaction.objectStore("receipts").clear();
    transaction.objectStore("tombstones").clear();
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("local_reset_failed"));
    transaction.onabort = () => reject(transaction.error || new Error("local_reset_aborted"));
  });
}
