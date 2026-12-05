import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import assert from "node:assert/strict";

const read = (path) => readFileSync(resolve(process.cwd(), path), "utf8");
const exists = (path) => existsSync(resolve(process.cwd(), path));

const html = read("pwa/index.html");
const app = read("pwa/app.js");
const realtime = read("pwa/realtime.js");
const store = read("pwa/store.js");
const protocol = read("pwa/protocol.mjs");
const sw = read("pwa/sw.js");
const gas = read("gas/Code.gs");
const gradle = read("android/app/build.gradle.kts");
const pagesWorkflow = read(".github/workflows/pages.yml");

const htmlIds = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
assert.equal(new Set(htmlIds).size, htmlIds.length, "HTML contains duplicate IDs");

const htmlIdSet = new Set(htmlIds);
const usedIds = new Set([...app.matchAll(/query\(["']#([A-Za-z0-9_-]+)["']\)/g)].map((match) => match[1]));
const missingIds = [...usedIds].filter((id) => !htmlIdSet.has(id));
assert.deepEqual(missingIds, [], "app.js refers to HTML IDs that do not exist");

for (const source of [app, realtime]) {
  for (const match of source.matchAll(/from\s+["'](\.\/[^"']+)["']/g)) {
    const relativePath = match[1].slice(2);
    assert.ok(exists(resolve("pwa", relativePath)), `Missing PWA module: ${relativePath}`);
  }
}

const shellMatch = sw.match(/const SHELL = \[([\s\S]*?)\];/);
assert.ok(shellMatch, "Service worker shell list was not found");
for (const match of shellMatch[1].matchAll(/["']\.\/([^"']+)["']/g)) {
  const relativePath = match[1];
  if (relativePath === "config.js") continue; // generated during Pages deployment
  assert.ok(exists(resolve("pwa", relativePath)), `Missing service worker asset: ${relativePath}`);
}
assert.ok(sw.includes('key.startsWith("notification-bridge-shell-")'),
  "Service worker cleanup must be limited to this application's cache namespace");
assert.ok(sw.includes('fetch(event.request, { cache: "no-store" })'),
  "Runtime GAS configuration must bypass stale HTTP cache");
assert.ok(shellMatch[1].includes("./protocol.mjs"),
  "Notification protocol helpers must be included in the offline shell");

const actions = {
  health: "doGet",
  "pairing.create": "createPairing_",
  "pairing.request": "requestPairing_",
  "pairing.pending": "pendingPairing_",
  "pairing.approve": "approvePairing_",
  "pairing.status": "pairingStatus_",
  "token.issue": "issueToken_",
  "device.revoke": "revokeDevice_"
};
for (const [action, handler] of Object.entries(actions)) {
  if (action === "health") continue;
  assert.ok(gas.includes(`case "${action}"`), `GAS action missing: ${action}`);
  assert.ok(gas.includes(`function ${handler}(`), `GAS handler missing: ${handler}`);
}

assert.ok(gas.includes("{8,128}"), "GAS pairing ID validator does not accept short and legacy IDs");
assert.ok(gas.includes("retry: true"), "GAS pairing request retry is not idempotent");
assert.ok(gas.includes("p.status === \"approved\""), "GAS approval retry path is missing");
assert.ok(store.includes("const VERSION = 4"), "IndexedDB schema version was not advanced");
assert.ok(store.includes("function pruneEvents") || store.includes("export async function pruneEvents"),
  "Notification history pruning is missing");
assert.ok(protocol.includes("shouldApplyNotificationCreated"), "Creation revision rule is missing");
assert.ok(protocol.includes("shouldApplyNotificationRemoved"), "Removal revision rule is missing");

const versionName = gradle.match(/versionName = "([^"]+)"/)?.[1];
const appVersion = pagesWorkflow.match(/appVersion: "([^"]+)"/)?.[1];
assert.equal(versionName, appVersion, "Android and PWA runtime versions must match");

assert.ok(exists("tests/protocol.test.mjs"), "Protocol unit tests are missing");
console.log(`Static release checks passed for version ${versionName}.`);
