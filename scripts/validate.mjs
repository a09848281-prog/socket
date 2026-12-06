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
const bridgeRuntime = read("android/app/src/main/java/com/example/notificationbridge/BridgeRuntime.kt");
const gradle = read("android/app/build.gradle.kts");
const pagesWorkflow = read(".github/workflows/pages.yml");
const androidWorkflow = read(".github/workflows/android.yml");
const releaseNotes = read("docs/RELEASE_NOTES_v1.7.3.md");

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
assert.ok(pagesWorkflow.includes("name: github-pages-${{ github.run_id }}-${{ github.run_attempt }}"),
  "Pages artifact name must be unique per workflow attempt");
assert.ok(pagesWorkflow.includes("artifact_name: github-pages-${{ github.run_id }}-${{ github.run_attempt }}"),
  "Pages deploy must select the artifact for the current workflow attempt");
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
assert.ok(gas.includes("global:paircreate") && gas.includes("global:token"), "GAS global rate limits are missing");
assert.ok(gas.includes("MAX_PAIRING_ROWS") && gas.includes("PAIRING_HISTORY_RETENTION_MS"), "GAS pairing storage bounds are missing");
assert.ok(gas.includes("const rows = sheet.getRange(2, 1, lastRow - 1"), "GAS pending polling must use a batched sheet read");
assert.ok(store.includes("const VERSION = 4"), "IndexedDB schema version was not advanced");
assert.ok(store.includes("function pruneEvents") || store.includes("export async function pruneEvents"),
  "Notification history pruning is missing");
assert.ok(protocol.includes("shouldApplyNotificationCreated"), "Creation revision rule is missing");
assert.ok(protocol.includes("shouldApplyNotificationRemoved"), "Removal revision rule is missing");

const versionName = gradle.match(/versionName = "([^"]+)"/)?.[1];
const appVersion = pagesWorkflow.match(/appVersion: "([^"]+)"/)?.[1];
assert.equal(versionName, appVersion, "Android and PWA runtime versions must match");
assert.equal(versionName, "1.7.3", "This branch must be the v1.7.3 release");
assert.ok(gradle.includes("versionCode = 10"), "Android versionCode must be 10");
assert.ok(sw.includes("notification-bridge-shell-v12"), "Service Worker shell cache must be invalidated for v1.7.3");

assert.ok(exists("tests/protocol.test.mjs"), "Protocol unit tests are missing");
assert.ok(exists("tests/realtime.test.mjs"), "Ably realtime regression tests are missing");
assert.ok(exists("tests/sw.test.mjs"), "Service Worker notification regression tests are missing");
assert.ok(exists("tests/push-permission.test.mjs"), "Web Push permission gesture regression tests are missing");
assert.ok(releaseNotes.includes("Notification Bridge v1.7.3"), "v1.7.3 release notes are missing");
assert.ok(androidWorkflow.includes("gh release create v1.7.3"), "main push must publish the v1.7.3 GitHub Release");
assert.ok(androidWorkflow.includes('--target "$GITHUB_SHA"'), "GitHub Release tag must point at the exact main commit");
assert.ok(androidWorkflow.includes("contents: write"), "Android release workflow requires contents write permission");
assert.ok(app.includes("connected !== true"), "PWA must not report a local connection-wait timeout as connected");
assert.ok(app.includes("render(sessionKey, generation).catch"), "PWA must refresh notification UI after an Ably reconnect");

// v1.7.1: Web Push path and communication reliability invariants.
assert.ok(html.includes("push.umd.min-2.js"), "Ably Push v2 plugin is not loaded");
assert.ok(html.includes('id="enablePushButton"') && html.includes('id="disablePushButton"'),
  "PWA Web Push enable/disable controls are missing");
assert.ok(app.includes("Notification.permission"), "PWA notification permission state is not inspected");
assert.ok(app.includes("activatePushFromGesture({"), "PWA must request notification permission directly from the click handler");
assert.ok(!app.includes("async function enableWebPush()"), "Web Push click path must not start with an asynchronous function");
assert.ok(app.includes("if (failureMessage) query(\"#pushStatus\").textContent = failureMessage;"), "Push registration errors must survive status refresh");
assert.ok(exists("pwa/push-permission.mjs"), "Synchronous Web Push permission helper is missing");
assert.ok(app.includes("activeNamespace"), "Push activation must use an in-memory namespace");
assert.ok(realtime.includes("auth_callback_failed"), "PWA must preserve the originating auth callback failure");
assert.ok(realtime.includes("GAS_NETWORK_ERROR"), "PWA must classify browser-to-GAS network failures");
assert.ok(realtime.includes("GAS_TOKEN_RESPONSE_INVALID"), "PWA must validate token response shape before passing it to Ably");
assert.ok(realtime.includes("realtimeRequestTimeout: 25_000"), "Ably auth callback timeout must exceed the 20-second GAS request timeout");
assert.ok(bridgeRuntime.includes("realtimeRequestTimeout = 45_000L"), "Android Ably connection budget must exceed the GAS connect/read timeout budget");
assert.ok(gas.includes('throw new BridgeError_("ably_http_" + status)'), "GAS must preserve safe Ably token HTTP diagnostics");
assert.ok(gas.includes('throw new BridgeError_("ably_transport_error")'), "GAS must classify Ably token transport failures");
assert.ok(realtime.includes("options.plugins = { Push: window.AblyPushPlugin }"),
  "Ably Push plugin is not installed on the Realtime client");
assert.ok(realtime.includes("pushServiceWorkerUrl"), "Ably service worker URL is missing");
assert.ok(realtime.includes("await this.client.push.activate()"), "Ably browser push activation is missing");
assert.ok(realtime.includes("assertPushReady()"), "Push activation must verify readiness before opening the permission prompt");
assert.ok(realtime.includes("wiredNamespace"), "Reconnect must not duplicate Ably channel wiring");
assert.ok(realtime.includes("channel.subscribe(listener)"),
  "PWA must observe the Promise returned by Ably channel.subscribe");
assert.ok(realtime.includes('label + "_attach_failed"'),
  "PWA must surface channel attach failures separately from connection failures");
assert.ok(realtime.includes("this.notifications.push.subscribeDevice()"),
  "Ably channel push subscription is missing");
assert.ok(realtime.includes("this.notifications.push.unsubscribeDevice()"),
  "Ably channel push unsubscription is missing");
assert.ok(realtime.includes("45秒経過") && realtime.includes("finish(false)"),
  "A connection-wait timeout must not throw and close the auto-reconnecting client");
assert.ok(!realtime.includes("Ably接続が20秒以内に完了しませんでした"), "Old 20-second Ably connection-abort timeout remains");
assert.ok(gas.includes('[notifications]: ["subscribe", "push-subscribe"]'),
  "PWA token must receive push-subscribe only on its paired notification channel");
assert.ok(!gas.includes('"*": ["push-subscribe"]'),
  "PWA token must not receive app-wide push-subscribe access");
assert.ok(sw.includes('addEventListener("push"'), "Service Worker push handler is missing");
assert.ok(sw.includes('showNotification('), "Service Worker does not display pushed notifications");
assert.ok(sw.includes('addEventListener("notificationclick"'), "Push click handler is missing");
assert.ok(sw.includes('data.notificationKey'), "Stable notification key is missing from Push display");
assert.ok(sw.includes('data.action === "dismiss"'), "Notification dismissal push handling is missing");
assert.ok(sw.includes('body: "Android側で通知が削除されました"'),
  "Removed notification Push must replace sensitive content with a visible generic notice for Safari");
assert.ok(sw.includes('clientUrl.pathname.startsWith(scope.pathname)'), "Notification click must stay inside app scope");
assert.ok(app.includes('navigator.serviceWorker.getRegistration()'), "PWA must verify local Push registration");
assert.ok(app.includes("GAS_TIMEOUT_20S"), "GAS requests must have a bounded timeout");
assert.ok(app.indexOf("pendingReplyIds.add(commandId)") < app.indexOf("await targetBridge.reply({"),
  "PWA must register a pending reply before publishing the command");
assert.ok(app.includes("await navigator.serviceWorker.register(\"./sw.js\")"),
  "Service Worker registration must finish before Push status is checked");
assert.ok(app.indexOf("oldPushEnabled") < app.indexOf('action: "pairing.request"'), "Old Push subscription must be removed before requesting re-pairing");

// Android foreground relay and observable transport test.
const manifest = read("android/app/src/main/AndroidManifest.xml");
const mainActivity = read("android/app/src/main/java/com/example/notificationbridge/MainActivity.kt");
const relayService = read("android/app/src/main/java/com/example/notificationbridge/RelayForegroundService.kt");
const notificationService = read("android/app/src/main/java/com/example/notificationbridge/NotificationRelayService.kt");
assert.ok(manifest.includes('android:foregroundServiceType="specialUse"'),
  "Android foreground service type is not declared");
assert.ok(manifest.includes("FOREGROUND_SERVICE_SPECIAL_USE"),
  "Android special-use foreground permission is missing");
assert.ok(manifest.includes("PROPERTY_SPECIAL_USE_FGS_SUBTYPE"),
  "Android special-use foreground subtype is missing");
assert.ok(mainActivity.includes("常駐接続を開始") && mainActivity.includes("常駐接続を停止"),
  "Android foreground relay start/stop controls are missing");
assert.ok(mainActivity.includes("接続テスト通知を送信"), "Android transport test control is missing");
assert.ok(relayService.includes('put("foregroundEnabled", "false")'), "FGS startup failure must roll back foregroundEnabled");
assert.ok(relayService.includes("START_STICKY"), "Foreground relay restart policy is missing");
assert.ok(relayService.includes("stopForeground(STOP_FOREGROUND_REMOVE)"),
  "Foreground relay stop path is missing");
assert.ok(notificationService.includes("if (instance === this) instance = null"),
  "Disconnected NotificationListener instance must not be reused");
assert.ok(notificationService.includes("requestRebind("),
  "Notification listener rebind request is missing");
assert.ok(bridgeRuntime.includes("MessageExtras(JsonObject().apply"), "Ably push payload extras are not attached");
assert.ok(bridgeRuntime.includes("Callback<PublishResult>"), "Android Ably Publish completion callback is missing");
assert.ok(bridgeRuntime.includes("onSuccess(result: PublishResult?)"), "Android publish success callback is missing");
assert.ok(bridgeRuntime.includes("onError(reason: ErrorInfo?)"), "Android publish failure callback is missing");
assert.ok(bridgeRuntime.includes("inFlightPublishes"), "Duplicate in-flight Android publishes are not suppressed");
assert.ok(bridgeRuntime.includes("observeChannel(\"ACK\""), "Android ACK channel state monitoring is missing");
assert.ok(bridgeRuntime.includes("scheduleClientRestart(it)"), "Terminal Ably channel failure must restart the client");
assert.ok(bridgeRuntime.includes("store.markPushAttempted(record.eventId)") &&
  bridgeRuntime.indexOf("onSuccess(result: PublishResult?)") < bridgeRuntime.indexOf("store.markPushAttempted(record.eventId)"),
  "Push success state must be persisted only after Ably publish success");
assert.ok(bridgeRuntime.includes('record.type == "notification.removed"'), "Android notification removal Push is missing");
assert.ok(bridgeRuntime.includes('addProperty("action", if (isDismiss) "dismiss" else "show")'), "Push dismissal action is missing");
assert.ok(bridgeRuntime.includes("!record.pushAttempted"),
  "Web Push must be retried until the first publish succeeds");
assert.ok(bridgeRuntime.includes("store.markPushAttempted(record.eventId)"),
  "Successful Push publish state must be persisted before ACK retries");
const outboxDatabase = read("android/app/src/main/java/com/example/notificationbridge/OutboxDatabase.kt");
assert.ok(outboxDatabase.includes('null, 3), OutboxStore'),
  "Outbox database schema version must be 3 for pushAttempted migration");
assert.ok(outboxDatabase.includes("pushAttempted INTEGER NOT NULL DEFAULT 0"),
  "Outbox schema must persist first successful Push publish state");
assert.ok(bridgeRuntime.includes("enqueueTestNotification("), "Android end-to-end test event is missing");
assert.ok(bridgeRuntime.includes("lastConnectionError"), "Android Ably failure reason is not exposed");
assert.ok(bridgeRuntime.includes("scheduleClientRestart"), "Terminal Ably failures lack bounded client restart");
assert.ok(bridgeRuntime.includes("reconnectAttempts"), "Ably retry backoff counter is missing");
assert.ok(mainActivity.includes("diagnosticTask?.let(handler::removeCallbacks)"), "Diagnostic handler must be cleaned up on Activity destroy");
assert.ok(mainActivity.includes("handler.postDelayed(this, 2000)"),
  "Android Ably diagnostic status is not refreshed while visible");
assert.ok(bridgeRuntime.includes("lastAuthCallbackError"), "Android token callback error must be retained for diagnostics");
assert.ok(bridgeRuntime.includes("認証トークン取得失敗"), "Android token callback errors must be visible in diagnostics");
assert.ok(bridgeRuntime.includes('connectionState = "認証エラー"'), "Android auth callback failures must be distinguishable from a transport disconnect");
assert.ok(bridgeRuntime.includes("connectionState"), "Android Ably state is not exposed");
assert.ok(bridgeRuntime.includes('channelDiagnostics[label] = channel.state.toString()') &&
  bridgeRuntime.includes('observeChannel("通知"') &&
  bridgeRuntime.includes('observeChannel("ACK"') &&
  bridgeRuntime.includes('observeChannel("返信"'),
  "Android diagnostics must monitor all three channel states");
assert.ok(bridgeRuntime.includes("catch (error: Exception) {"),
  "Android outbox publish errors must be captured for diagnostics");
assert.ok(bridgeRuntime.includes('equals("connected"'),
  "Outbox must wait for Ably connected before publishing");
assert.ok(html.includes('<details id="settingsPanel"') && html.includes('<details id="pairingPanel"'),
  "PWA settings and pairing panels must be collapsible");

console.log(`Static release checks passed for version ${versionName}.`);
