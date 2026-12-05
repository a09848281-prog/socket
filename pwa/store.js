const NAME="bridge",VERSION=2;
export function db(){return new Promise((ok,no)=>{const r=indexedDB.open(NAME,VERSION);r.onupgradeneeded=()=>{const d=r.result;if(!d.objectStoreNames.contains("events"))d.createObjectStore("events",{keyPath:"eventId"});if(!d.objectStoreNames.contains("meta"))d.createObjectStore("meta");};r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});}
export async function put(store,key,value){const d=await db();return new Promise((ok,no)=>{const t=d.transaction(store,"readwrite");t.objectStore(store).put(value,key);t.oncomplete=ok;t.onerror=()=>no(t.error);});}
export async function get(store,key){const d=await db();return new Promise((ok,no)=>{const r=d.transaction(store).objectStore(store).get(key);r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});}
export async function list(){const d=await db();return new Promise((ok,no)=>{const r=d.transaction("events").objectStore("events").getAll();r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});}
export async function hasEvent(id){return Boolean(await get("events",id));}
