const enc = new TextEncoder();
const dec = new TextDecoder();

export const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
export const unb64 = (value) => Uint8Array.from(atob(value), (character) => character.charCodeAt(0));

export async function deriveKey(password, salt) {
  if (!password || password.length < 8) {
    throw new Error("パスワードは8文字以上にしてください");
  }
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 600000, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

// Passwordless mode keeps the database format encrypted, but its random key is
// stored in this browser's IndexedDB. It is convenience protection, not a
// defense against someone who can access the browser profile or this origin.
export async function deriveLocalKey(secret) {
  if (!secret || typeof secret !== "string") throw new Error("local_key_missing");
  const material = await crypto.subtle.digest("SHA-256", enc.encode(secret));
  return crypto.subtle.importKey("raw", material, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function seal(key, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(JSON.stringify(value)));
  return { iv: b64(iv), data: b64(new Uint8Array(data)) };
}

export async function open(key, value) {
  const data = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: unb64(value.iv) },
    key,
    unb64(value.data)
  );
  return JSON.parse(dec.decode(data));
}

// 32 random bytes = 256 bits.
export const randomId = () =>
  b64(crypto.getRandomValues(new Uint8Array(32)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

export const sha256 = async (value) =>
  b64(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(value))));
