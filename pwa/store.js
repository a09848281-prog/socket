const NAME = "bridge";
const VERSION = 3;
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

          // Preserve deduplication for notifications already present in older stores.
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

export async function hasEvent(id) {
  return Boolean(await get("receipts", id));
}

export async function rememberEvent(id) {
  return put("receipts", id, { eventId: id, receivedAt: Date.now() });
}

export async function getTombstone(tombstoneId) {
  return get("tombstones", tombstoneId);
}

export async function putTombstone(tombstoneId, encrypted) {
  return put("tombstones", tombstoneId, { tombstoneId, encrypted, at: Date.now() });
}

// Re-encrypt all protected records and change protection metadata in one
// IndexedDB transaction, so a failed transaction cannot leave mixed keys.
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

// Delete all local metadata, receipts, tombstones, and notification history.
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
