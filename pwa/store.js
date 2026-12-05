const NAME = "bridge";
const VERSION = 2;

export function db() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains("events")) {
        database.createObjectStore("events", { keyPath: "eventId" });
      }
      if (!database.objectStoreNames.contains("meta")) {
        database.createObjectStore("meta");
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("indexeddb_open_failed"));
  });
}

export async function put(store, key, value) {
  const database = await db();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(store, "readwrite");
    const objectStore = transaction.objectStore(store);
    // "events" has keyPath=eventId. Supplying a second key causes DataError.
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
  });
}

export async function list() {
  const database = await db();
  return new Promise((resolve, reject) => {
    const request = database.transaction("events").objectStore("events").getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error || new Error("indexeddb_list_failed"));
  });
}

export async function hasEvent(id) {
  return Boolean(await get("events", id));
}

// Re-encrypt all protected records and change the protection metadata in one
// IndexedDB transaction, so a failed transaction cannot leave mixed keys.
export async function replaceProtectedData({ credential, events, mode, salt, localKey, keyCheck }) {
  const database = await db();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(["meta", "events"], "readwrite");
    const meta = transaction.objectStore("meta");
    const eventStore = transaction.objectStore("events");

    if (credential) meta.put(credential, "credential");
    else meta.delete("credential");

    meta.put(mode, "securityMode");
    if (keyCheck) meta.put(keyCheck, "keyCheck");
    if (salt) meta.put(salt, "salt");
    else meta.delete("salt");
    if (localKey) meta.put(localKey, "localKey");
    else meta.delete("localKey");

    for (const event of events) eventStore.put(event);

    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("protection_update_failed"));
    transaction.onabort = () => reject(transaction.error || new Error("protection_update_aborted"));
  });
}


// Delete all local metadata and notification history. Used only after explicit
// confirmation when the user has forgotten the password and must pair again.
export async function clearAll() {
  const database = await db();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(["meta", "events"], "readwrite");
    transaction.objectStore("meta").clear();
    transaction.objectStore("events").clear();
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("local_reset_failed"));
    transaction.onabort = () => reject(transaction.error || new Error("local_reset_aborted"));
  });
}
