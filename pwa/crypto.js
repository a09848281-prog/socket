const enc = new TextEncoder(), dec = new TextDecoder();
export const b64 = bytes => btoa(String.fromCharCode(...bytes));
export const unb64 = value => Uint8Array.from(atob(value), c => c.charCodeAt(0));
export async function deriveKey(password, salt) {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({name:"PBKDF2",salt,iterations:600000,hash:"SHA-256"},base,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
}
export async function seal(key, value) {
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const data=await crypto.subtle.encrypt({name:"AES-GCM",iv},key,enc.encode(JSON.stringify(value)));
  return {iv:b64(iv),data:b64(new Uint8Array(data))};
}
export async function open(key, value) {
  const data=await crypto.subtle.decrypt({name:"AES-GCM",iv:unb64(value.iv)},key,unb64(value.data));
  return JSON.parse(dec.decode(data));
}
export const randomId = () => b64(crypto.getRandomValues(new Uint8Array(24))).replace(/[+/=]/g,"").slice(0,32);
export const sha256 = async value => b64(new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(value))));
