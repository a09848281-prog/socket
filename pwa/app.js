import { deriveKey, deriveLocalKey, seal, open, randomId, sha256 } from "./crypto.js";
import {
  put, get, list, listStore, remove, hasEvent, rememberEvent,
  getTombstone, putTombstone, pruneEvents, replaceProtectedData, clearAll
} from "./store.js";
import { RealtimeBridge } from "./realtime.js";
import { activatePushFromGesture } from "./push-permission.mjs";
import {
  parsePairingPayload,
  shouldApplyNotificationCreated,
  shouldApplyNotificationRemoved
} from "./protocol.mjs";

let key = null;
let credential = null;
let bridge = null;
let activeNamespace = null;
let pairingTimer = null;
let securityMode = null;
let sessionGeneration = 0;
let qrStream = null;
let qrFrame = null;
let qrProcessing = false;
let bridgeConnectPromise = null;
let bridgeConnectGeneration = -1;
let lastQrScanAt = 0;
let receiveChain = Promise.resolve();
const pendingReplyIds = new Set();

const query = (selector) => document.querySelector(selector);
const state = query("#state");
const app = query("#app");
const pairingState = query("#pairingState");
const qrVideo = query("#qrVideo");
const qrCanvas = query("#qrCanvas");

function formatBridgeState(value) {
  const current = String(value?.current || "unknown");
  const code = String(value?.code || "");
  if (current === "auth_callback_failed" || code.startsWith("GAS_")) {
    const messages = {
      GAS_authentication_failed: "保存済みの端末認証情報が一致しません。Androidと再ペアリングしてください。",
      GAS_device_not_found: "登録端末が見つかりません。Androidと再ペアリングしてください。",
      GAS_device_revoked: "この端末は解除済みです。Androidと再ペアリングしてください。",
      GAS_server_misconfigured: "GASのScript PropertiesにABLY_API_KEYまたはSPREADSHEET_IDが設定されていません。",
      GAS_token_unavailable: "Ablyトークンを発行できません。Ably APIキーと権限、Apps Scriptの実行ログを確認してください。",
      GAS_ably_http_401: "AblyがAPIキーを拒否しました。GASのABLY_API_KEY（キー名とシークレット）を確認してください。",
      GAS_ably_http_403: "Ablyが権限不足で拒否しました。APIキーのcapability設定を確認してください。",
      GAS_ably_http_400: "Ablyがトークン要求を拒否しました。capabilityとAPIキー設定を確認してください。",
      GAS_ably_http_429: "Ablyの要求上限に達しました。少し待ってから再接続してください。",
      GAS_ably_transport_error: "GASからAblyへ接続できません。Apps ScriptのUrlFetch権限と実行ログを確認してください。",
      GAS_ably_invalid_response: "Ablyから不正なトークン応答が返りました。Ablyの状態とAPIキーを確認してください。",
      GAS_NETWORK_ERROR: "iPadからGASへ接続できません。インターネット接続とGAS /exec URLを確認してください。",
      GAS_TIMEOUT_20S: "GASが20秒以内に応答しません。Apps Scriptの実行ログを確認してください。",
      GAS_RESPONSE_NOT_JSON: "GASがJSONを返していません。Webアプリのデプロイ先と/exec URLを確認してください。",
      GAS_TOKEN_RESPONSE_INVALID: "GASから有効なAblyトークンが返っていません。GASのデプロイ内容を確認してください。"
    };
    const message = messages[code] ||
      (code.startsWith("GAS_ably_http_")
        ? "Ablyのトークン発行がHTTPエラーで拒否されました。HTTP状態コードを使ってAPIキーとcapabilityを確認してください。"
        : "GASのトークン認証に失敗しました。診断コードを確認してください。");
    return "認証エラー: " + message + "（診断コード: " + (code || value?.reason || "UNKNOWN") + "）";
  }
  const reason = value?.reason ? " — " + value.reason : "";
  return "Ably: " + current + reason;
}

async function gasRequest(payload) {
  const endpoint = window.APP_CONFIG?.gasApiUrl;
  if (!endpoint || endpoint.includes("REPLACE_ME")) {
    throw new Error("GAS_API_URLが設定されていません。GitHub ActionsのVariablesを確認してください");
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      redirect: "follow",
      credentials: "omit",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    if (!response.ok) throw new Error("GAS_HTTP_" + response.status);
    let result;
    try {
      result = await response.json();
    } catch {
      throw new Error("GAS_RESPONSE_NOT_JSON");
    }
    if (!result.ok) throw new Error(result.code || "gas_request_failed");
    return result;
  } catch (error) {
    if (error?.name === "AbortError") throw new Error("GAS_TIMEOUT_20S");
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function newSalt() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)));
}

async function loadOrCreateIdentity() {
  let deviceId = await get("meta", "deviceId");
  if (!deviceId) {
    deviceId = randomId();
    await put("meta", "deviceId", deviceId);
  }

  const encryptedCredential = await get("meta", "credential");
  if (typeof encryptedCredential === "string") {
    // Migrate credentials saved in plaintext by the first PWA prototype.
    credential = encryptedCredential;
    await put("meta", "credential", await seal(key, { value: credential }));
  } else if (encryptedCredential) {
    credential = (await open(key, encryptedCredential)).value;
  } else {
    credential = randomId();
    await put("meta", "credential", await seal(key, { value: credential }));
  }
  return deviceId;
}

async function render(sessionKey = key, generation = sessionGeneration) {
  if (!sessionKey || sessionKey !== key || generation !== sessionGeneration) return;
  const items = (await list()).sort((a, b) => b.at - a.at);
  if (sessionKey !== key || generation !== sessionGeneration) return;

  const nodes = [];
  let unreadable = 0;
  for (const entry of items) {
    if (sessionKey !== key || generation !== sessionGeneration) return;
    let data;
    try {
      data = await open(sessionKey, entry.encrypted);
    } catch {
      unreadable += 1;
      continue;
    }
    if (sessionKey !== key || generation !== sessionGeneration) return;

    const article = document.createElement("article");
    const heading = document.createElement("strong");
    heading.textContent = (data.appName || data.packageName || "通知") + " — " + (data.title || "(タイトルなし)");
    const body = document.createElement("p");
    body.textContent = data.body || "";
    article.append(heading, body);

    if (data.hasReplyAction && data.notificationKey && bridge) {
      const replyInput = document.createElement("input");
      replyInput.type = "text";
      replyInput.maxLength = 4000;
      replyInput.placeholder = "返信内容";
      const send = document.createElement("button");
      send.type = "button";
      send.textContent = "返信";
      send.addEventListener("click", async () => {
        const text = replyInput.value.trim();
        if (!text) return;
        if (text.length > 4000) {
          pairingState.textContent = "返信は4000文字以内にしてください";
          return;
        }
        const targetBridge = bridge;
        if (!targetBridge) {
          pairingState.textContent = "Androidとの接続がありません";
          return;
        }
        const commandId = randomId();
        // Register before publishing: Android can process and return reply.result
        // immediately after Ably accepts the command.
        pendingReplyIds.add(commandId);
        send.disabled = true;
        try {
          await targetBridge.reply({
            commandId,
            notificationKey: data.notificationKey,
            replyText: text,
            expiresAt: Date.now() + 10 * 60 * 1000
          });
          replyInput.value = "";
          pairingState.textContent = "返信要求を送信しました。Android側の結果を待っています";
        } catch (error) {
          pendingReplyIds.delete(commandId);
          pairingState.textContent = "返信送信失敗: " + error.message;
        } finally {
          send.disabled = false;
        }
      });
      article.append(replyInput, send);
    }
    nodes.push(article);
  }

  if (sessionKey !== key || generation !== sessionGeneration) return;
  query("#events").replaceChildren(...nodes);
  query("#count").textContent = nodes.length + " 件";
  if (unreadable > 0) {
    state.textContent = "一部の通知を復号できませんでした。パスワード設定や保存データを確認してください。";
  }
}

async function acknowledge(eventId) {
  try {
    await bridge?.acknowledge(eventId);
  } catch (error) {
    state.textContent = "ACK送信待ち: " + error.message;
  }
}

async function receive(event) {
  const generation = sessionGeneration;
  const sessionKey = key;
  receiveChain = receiveChain
    .then(() => receiveSerial(event, sessionKey, generation))
    .catch((error) => {
      if (sessionKey && key === sessionKey && generation === sessionGeneration) {
        state.textContent = "通知の保存に失敗しました: " + error.message;
      }
    });
  return receiveChain;
}

async function receiveSerial(event, sessionKey, generation) {
  const currentSession = () => Boolean(sessionKey) && key === sessionKey && generation === sessionGeneration;
  if (!currentSession() || !event?.eventId) return;

  if (await hasEvent(event.eventId)) {
    if (currentSession()) await acknowledge(event.eventId);
    return;
  }
  if (!currentSession()) return;

  const stored = await list();
  if (!currentSession()) return;

  const notificationKey = String(event.notificationKey || "");
  const revision = Number(event.revision ?? event.createdAt ?? Date.now());
  let sameNotification = [];
  let newestRevision = 0;

  for (const entry of stored) {
    if (!currentSession()) return;
    let previous;
    try {
      previous = await open(sessionKey, entry.encrypted);
    } catch {
      continue;
    }
    if (!currentSession()) return;
    if (notificationKey && previous.notificationKey === notificationKey) {
      sameNotification.push(entry);
      newestRevision = Math.max(newestRevision, Number(previous.revision ?? previous.createdAt ?? entry.at) || 0);
    }
  }

  let tombstoneId = null;
  let tombstone = null;
  if (notificationKey) {
    tombstoneId = await sha256("notification-tombstone:" + notificationKey);
    if (!currentSession()) return;
    const savedTombstone = await getTombstone(tombstoneId);
    if (!currentSession()) return;
    if (savedTombstone?.encrypted) {
      try {
        tombstone = await open(sessionKey, savedTombstone.encrypted);
      } catch {
        tombstone = null;
      }
    }
  }

  const tombstoneRevision = Number(tombstone?.revision || 0);
  newestRevision = Math.max(newestRevision, tombstoneRevision);

  if (event.type === "notification.created") {
    if (!shouldApplyNotificationCreated(revision, newestRevision)) {
      await rememberEvent(event.eventId);
      if (currentSession()) await acknowledge(event.eventId);
      return;
    }

    for (const entry of sameNotification) {
      if (!currentSession()) return;
      await remove("events", entry.eventId);
    }
    if (!currentSession()) return;
    if (tombstoneId) await remove("tombstones", tombstoneId);
    await put("events", event.eventId, {
      eventId: event.eventId,
      at: Date.now(),
      encrypted: await seal(sessionKey, event)
    });
  } else if (event.type === "notification.removed" && notificationKey) {
    if (!shouldApplyNotificationRemoved(revision, newestRevision)) {
      await rememberEvent(event.eventId);
      if (currentSession()) await acknowledge(event.eventId);
      return;
    }

    for (const entry of sameNotification) {
      if (!currentSession()) return;
      await remove("events", entry.eventId);
    }
    if (!currentSession()) return;
    const encryptedTombstone = await seal(sessionKey, {
      notificationKey,
      revision,
      removedAt: Date.now()
    });
    await putTombstone(tombstoneId, encryptedTombstone);
  } else {
    await put("events", event.eventId, {
      eventId: event.eventId,
      at: Date.now(),
      encrypted: await seal(sessionKey, event)
    });
  }

  if (!currentSession()) return;
  await rememberEvent(event.eventId);
  if (!currentSession()) return;
  await pruneEvents(500);
  if (!currentSession()) return;
  await render(sessionKey, generation);
  if (currentSession()) await acknowledge(event.eventId);
}

async function connect(namespace, deviceId) {
  const generation = sessionGeneration;
  const sessionKey = key;
  const activeCredential = credential;
  if (!sessionKey || !activeCredential) throw new Error("locked");
  if (bridgeConnectPromise && bridgeConnectGeneration === generation) {
    return bridgeConnectPromise;
  }
  if (bridgeConnectPromise) {
    try { await bridgeConnectPromise; } catch { /* a fresh attempt follows */ }
    if (generation !== sessionGeneration || key !== sessionKey) return false;
  }

  bridge?.close();
  const nextBridge = new RealtimeBridge({
    endpoint: window.APP_CONFIG.gasApiUrl,
    deviceId,
    credential: activeCredential,
    onEvent: receive,
    onReplyResult: (result) => {
      if (generation !== sessionGeneration || key !== sessionKey) return;
      if (!pendingReplyIds.has(result.commandId)) return;
      pendingReplyIds.delete(result.commandId);
      pairingState.textContent = "Android返信結果: " + (result.status || "不明");
    },
    onState: (value) => {
      if (generation === sessionGeneration && key === sessionKey) {
        if (value && typeof value === "object") {
          state.textContent = formatBridgeState(value);
          if (String(value.current).toLowerCase() === "connected") {
            render(sessionKey, generation).catch((error) => {
              state.textContent = "通知一覧の更新に失敗しました: " + error.message;
            });
          }
        } else {
          state.textContent = "Ably: " + value;
        }
      }
    }
  });
  bridge = nextBridge;
  const attempt = (async () => {
    try {
      const connected = await nextBridge.connect(namespace);
      if (generation !== sessionGeneration || key !== sessionKey) {
        nextBridge.close();
        if (bridge === nextBridge) bridge = null;
        return false;
      }
      if (connected !== true) {
        // A local wait timeout is diagnostic only; keep the Ably instance alive
        // so SDK auto-reconnect can recover and onState can refresh the UI.
        return false;
      }
      await render(sessionKey, generation);
      return true;
    } catch (error) {
      const message = nextBridge.lastAuthFailure?.message || error.message;
      nextBridge.close();
      if (bridge === nextBridge) bridge = null;
      throw new Error(message);
    }
  })();
  bridgeConnectPromise = attempt;
  bridgeConnectGeneration = generation;
  try {
    return await attempt;
  } finally {
    if (bridgeConnectPromise === attempt) {
      bridgeConnectPromise = null;
      bridgeConnectGeneration = -1;
    }
  }
}

async function reconnectBridge() {
  const generation = sessionGeneration;
  if (!key || !credential) {
    state.textContent = "先にロックを解除してください";
    return;
  }
  const namespace = await get("meta", "namespace");
  const deviceId = await get("meta", "deviceId");
  if (generation !== sessionGeneration || !key) return;
  if (!namespace || !deviceId) {
    state.textContent = "まだAndroidとペアリングされていません";
    return;
  }
  try {
    state.textContent = "再接続しています";
    await connect(namespace, deviceId);
  } catch (error) {
    state.textContent = "再接続に失敗しました: " + error.message;
  }
}

async function updatePushSettingsUI() {
  const status = query("#pushStatus");
  if (!status) return;
  const enabled = (await get("meta", "pushEnabled")) === true;
  const permission = "Notification" in window ? Notification.permission : "unsupported";
  const supported = Boolean(
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window &&
    window.AblyPushPlugin
  );
  const isAppleMobile = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia?.("(display-mode: standalone)").matches ||
    navigator.standalone === true;

  let browserSubscription = null;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    browserSubscription = await registration?.pushManager?.getSubscription() || null;
  } catch {
    browserSubscription = null;
  }
  const hasBrowserSubscription = Boolean(browserSubscription);
  const pushReady = enabled && permission === "granted" && hasBrowserSubscription;

  if (!supported) {
    status.textContent = "このブラウザーではWeb Pushを利用できません。";
  } else if (isAppleMobile && !standalone) {
    status.textContent = "iPadではホーム画面に追加したWebアプリから開いてください。Safariのタブでは許可できません。";
  } else if (permission === "denied") {
    status.textContent = "通知がブラウザー設定で拒否されています。iPadの設定アプリでこのWebアプリの通知を許可してください。";
  } else if (pushReady) {
    status.textContent = "Web Push 有効。ブラウザー登録を確認しました。";
  } else if (enabled && permission === "granted" && !hasBrowserSubscription) {
    status.textContent = "Web Pushの保存状態とブラウザー登録が一致しません。もう一度有効化してください。";
  } else if (permission === "granted") {
    status.textContent = "通知は許可済みですが、AblyのPush購読状態を再登録してください。";
  } else {
    status.textContent = "未許可。ボタンを押すと通知許可を求めます。";
  }

  const enable = query("#enablePushButton");
  const disable = query("#disablePushButton");
  if (enable) enable.disabled = !supported || (isAppleMobile && !standalone) ||
    permission === "denied" || pushReady;
  if (disable) disable.disabled = !enabled && !hasBrowserSubscription;
}
function enableWebPush() {
  const namespace = activeNamespace;
  if (!namespace) throw new Error("先にAndroidとペアリングしてください");
  if (!("Notification" in window) || !("serviceWorker" in navigator) || !("PushManager" in window)) {
    throw new Error("このブラウザーはWeb Pushに対応していません");
  }
  const isAppleMobile = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia?.("(display-mode: standalone)").matches ||
    navigator.standalone === true;
  if (isAppleMobile && !standalone) {
    throw new Error("iPadの共有メニューから「ホーム画面に追加」し、そのアイコンから開いてください");
  }
  if (!window.AblyPushPlugin) throw new Error("Ably Push SDKを読み込めません。ページを再読み込みしてください");
  const target = bridge;
  if (!target) throw new Error("Ably接続がありません。先に再接続ボタンを押してください");

  // This synchronous preflight avoids opening the permission prompt unless Ably
  // and the paired notifications channel are ready. No await may precede the
  // permission request below: iPadOS ties it to this button tap.
  target.assertPushReady();
  return activatePushFromGesture({
    notificationApi: Notification,
    activate: () => target.activatePush()
  }).then(async () => {
    await put("meta", "pushEnabled", true);
  });
}

async function disableWebPush() {
  if (!bridge) await reconnectBridge();
  const target = bridge;
  if (!target) throw new Error("Ably接続がありません。接続してから停止してください");
  await target.deactivatePush();
  await put("meta", "pushEnabled", false);
  await updatePushSettingsUI();
}

async function checkPairing(deviceId, pairingId) {
  const generation = sessionGeneration;
  const activeCredential = credential;
  const activeKey = key;
  if (!activeKey || !activeCredential) return "inactive";

  const result = await gasRequest({
    action: "pairing.status",
    pairingId,
    pwaCredential: activeCredential
  });
  if (generation !== sessionGeneration || key !== activeKey) return "inactive";

  if (result.status === "approved" && result.namespace) {
    stopPairingPolling();
    await put("meta", "namespace", result.namespace);
    activeNamespace = result.namespace;
    if (generation !== sessionGeneration || key !== activeKey) return "inactive";
    await put("meta", "pairingId", pairingId);
    if (generation !== sessionGeneration || key !== activeKey) return "inactive";
    pairingState.textContent = "ペアリング完了";
    query("#pairing").classList.add("hidden");
    await connect(result.namespace, deviceId);
    return "approved";
  }

  if (result.status === "expired") {
    stopPairingPolling();
    await remove("meta", "pairingId");
    if (generation !== sessionGeneration || key !== activeKey) return "inactive";
    query("#pairingId").value = "";
    query("#pairingCode").value = "";
    pairingState.textContent = "ペアリングコードの有効期限が切れました。Androidで新しいQRコードを表示してください。";
    return "expired";
  }

  if (result.status === "pending_approval" || result.status === "created") {
    pairingState.textContent = result.status === "pending_approval"
      ? "Android側の承認待ちです"
      : "Android側でQRコードが表示されています。読み取りを待っています";
    return result.status;
  }

  pairingState.textContent = "ペアリング状態を確認できません: " + result.status;
  return result.status || "unknown";
}

function stopPairingPolling() {
  if (pairingTimer !== null) clearTimeout(pairingTimer);
  pairingTimer = null;
}

function startPairingPolling(deviceId, pairingId) {
  stopPairingPolling();
  const generation = sessionGeneration;
  const activeKey = key;
  let timerId = null;

  const tick = async () => {
    if (generation !== sessionGeneration || key !== activeKey || !activeKey) {
      if (pairingTimer === timerId) pairingTimer = null;
      return;
    }

    let result = "pending";
    try {
      result = await checkPairing(deviceId, pairingId);
    } catch (error) {
      if (generation === sessionGeneration && key === activeKey) {
        pairingState.textContent = "接続確認エラー: " + error.message;
      }
    }

    if (generation !== sessionGeneration || key !== activeKey || !activeKey) return;
    if (result === "approved" || result === "expired" || result === "inactive") {
      if (pairingTimer === timerId) pairingTimer = null;
      return;
    }

    timerId = setTimeout(tick, 3000);
    pairingTimer = timerId;
  };

  timerId = setTimeout(tick, 3000);
  pairingTimer = timerId;
}

async function openApplication() {
  const generation = ++sessionGeneration;
  const activeKey = key;
  if (!activeKey) return;

  try {
    const deviceId = await loadOrCreateIdentity();
    if (generation !== sessionGeneration || key !== activeKey) return;
    query("#deviceIdentity").textContent = "このPWAの端末ID: " + deviceId;
    query("#setup").classList.add("hidden");
    query("#unlock").classList.add("hidden");
    app.classList.remove("hidden");
    query("#securitySettings").classList.remove("hidden");
    query("#lockButton").classList.toggle("hidden", securityMode !== "password");
    query("#disablePasswordButton").classList.toggle("hidden", securityMode !== "password");
    query("#securityDescription").textContent = securityMode === "password"
      ? "パスワード保護が有効です。ロック中は通知本文・送信元を表示せず、リアルタイム接続も停止します。"
      : "パスワードなしです。開くと自動で起動します。このモードでは同じブラウザープロファイルにアクセスできる人からデータを保護できません。";

    state.textContent = securityMode === "password" ? "ロック解除済み" : "パスワードなしで起動中";
    await pruneEvents(500);
    if (generation !== sessionGeneration || key !== activeKey) return;
    await render(activeKey, generation);
    if (generation !== sessionGeneration || key !== activeKey) return;

    const namespace = await get("meta", "namespace");
    activeNamespace = namespace || null;
    const pairingId = await get("meta", "pairingId");
    if (generation !== sessionGeneration || key !== activeKey) return;

    if (pairingId) {
      // A pending re-pair takes priority over the previous namespace. Otherwise
      // a reload would reconnect the old Android and never finish the new QR flow.
      let status = "pending";
      try {
        status = await checkPairing(deviceId, pairingId);
      } catch (error) {
        if (generation === sessionGeneration && key === activeKey) {
          pairingState.textContent = "接続確認エラー: " + error.message;
        }
      }
      if (generation !== sessionGeneration || key !== activeKey) return;

      // Keep the previous paired connection alive while the replacement device
      // is waiting for its physical approval.
      if (status !== "approved" && namespace) {
        try {
          await connect(namespace, deviceId);
        } catch (error) {
          if (generation === sessionGeneration && key === activeKey) {
            state.textContent = "既存端末への再接続に失敗しました: " + error.message;
          }
        }
      }
      if (generation !== sessionGeneration || key !== activeKey) return;
      if (status !== "approved" && status !== "expired" && status !== "inactive") {
        startPairingPolling(deviceId, pairingId);
      }
    } else if (namespace) {
      query("#pairing").classList.add("hidden");
      try {
        await connect(namespace, deviceId);
      } catch (error) {
        if (generation === sessionGeneration && key === activeKey) {
          state.textContent = "ロックは解除されましたが、サーバー接続に失敗しました: " + error.message;
        }
      }
    }

    if (generation !== sessionGeneration || key !== activeKey) return;
    if ("serviceWorker" in navigator) {
      try {
        await navigator.serviceWorker.register("./sw.js");
      } catch (error) {
        const pushStatus = query("#pushStatus");
        if (pushStatus) pushStatus.textContent = "Service Worker登録失敗: " + error.message;
      }
    }
    await updatePushSettingsUI();
  } catch (error) {
    if (generation === sessionGeneration && key === activeKey) {
      state.textContent = "画面の初期化に失敗しました: " + error.message;
    }
  }
}

async function setupProtection() {
  const selectedMode = query("#initialSecurityMode").value;
  try {
    if (selectedMode === "password") {
      const password = query("#initialPassword").value;
      const confirm = query("#initialPasswordConfirm").value;
      if (password.length < 8) throw new Error("パスワードは8文字以上にしてください");
      if (password !== confirm) throw new Error("確認用パスワードが一致しません");
      const salt = newSalt();
      key = await deriveKey(password, new Uint8Array(salt));
      securityMode = "password";
      await put("meta", "salt", salt);
      await put("meta", "securityMode", securityMode);
      await put("meta", "keyCheck", await seal(key, { marker: "notification-bridge-key-check-v1" }));
      await remove("meta", "localKey");
    } else {
      const localKey = randomId();
      key = await deriveLocalKey(localKey);
      securityMode = "none";
      await put("meta", "localKey", localKey);
      await put("meta", "securityMode", securityMode);
      await put("meta", "keyCheck", await seal(key, { marker: "notification-bridge-key-check-v1" }));
      await remove("meta", "salt");
    }
    await openApplication();
  } catch (error) {
    state.textContent = "初期設定に失敗: " + error.message;
  }
}

async function unlockApplication() {
  let candidateKey;
  try {
    const salt = await get("meta", "salt");
    if (!salt) throw new Error("暗号化設定が見つかりません");
    candidateKey = await deriveKey(query("#password").value, new Uint8Array(salt));

    const keyCheck = await get("meta", "keyCheck");
    if (keyCheck) {
      const check = await open(candidateKey, keyCheck);
      if (check.marker !== "notification-bridge-key-check-v1") throw new Error("password_verification_failed");
    } else {
      // Compatibility path for older installs without a key verifier.
      const storedCredential = await get("meta", "credential");
      if (storedCredential && typeof storedCredential !== "string") {
        await open(candidateKey, storedCredential);
      } else {
        const entries = await list();
        if (entries.length) await open(candidateKey, entries[0].encrypted);
      }
      await put("meta", "keyCheck", await seal(candidateKey, { marker: "notification-bridge-key-check-v1" }));
    }
  } catch {
    key = null;
    credential = null;
    bridge?.close();
    bridge = null;
    state.textContent = "ロック解除に失敗しました。パスワードを確認してください。";
    return;
  }

  key = candidateKey;
  securityMode = "password";
  try {
    await openApplication();
  } catch (error) {
    state.textContent = "パスワードは確認できましたが、端末データの読み込みに失敗しました: " + error.message;
  }
}

async function changeProtection(newPassword) {
  if (!key || !credential) throw new Error("ロック解除してから操作してください");

  const namespace = await get("meta", "namespace");
  const deviceId = await get("meta", "deviceId");
  sessionGeneration += 1;
  bridge?.close();
  bridge = null;

  try {
    const entries = await list();
    const storedTombstones = await listStore("tombstones");
    const plainTombstones = await Promise.all(storedTombstones.map(async (entry) => ({
      tombstoneId: entry.tombstoneId,
      at: entry.at,
      value: await open(key, entry.encrypted)
    })));
    const plainEvents = await Promise.all(entries.map(async (entry) => ({
      eventId: entry.eventId,
      at: entry.at,
      value: await open(key, entry.encrypted)
    })));

    const storedCredential = await get("meta", "credential");
    let plainCredential = credential;
    if (typeof storedCredential === "string") plainCredential = storedCredential;
    else if (storedCredential) plainCredential = (await open(key, storedCredential)).value;

    let nextKey;
    let nextMode;
    let salt = null;
    let localKey = null;
    if (newPassword) {
      salt = newSalt();
      nextKey = await deriveKey(newPassword, new Uint8Array(salt));
      nextMode = "password";
    } else {
      localKey = randomId();
      nextKey = await deriveLocalKey(localKey);
      nextMode = "none";
    }

    const encryptedCredential = await seal(nextKey, { value: plainCredential });
    const encryptedTombstones = await Promise.all(plainTombstones.map(async (entry) => ({
      tombstoneId: entry.tombstoneId,
      at: entry.at,
      encrypted: await seal(nextKey, entry.value)
    })));
    const encryptedEvents = await Promise.all(plainEvents.map(async (entry) => ({
      eventId: entry.eventId,
      at: entry.at,
      encrypted: await seal(nextKey, entry.value)
    })));

    const keyCheck = await seal(nextKey, { marker: "notification-bridge-key-check-v1" });
    await replaceProtectedData({
      credential: encryptedCredential,
      events: encryptedEvents,
      tombstones: encryptedTombstones,
      mode: nextMode,
      salt,
      localKey,
      keyCheck
    });

    key = nextKey;
    credential = plainCredential;
    securityMode = nextMode;
    query("#newPassword").value = "";
    query("#newPasswordConfirm").value = "";
    query("#lockButton").classList.toggle("hidden", securityMode !== "password");
    query("#disablePasswordButton").classList.toggle("hidden", securityMode !== "password");
    query("#securityDescription").textContent = securityMode === "password"
      ? "パスワード保護が有効です。ロック中は通知本文・送信元を表示せず、リアルタイム接続も停止します。"
      : "パスワードなしです。開くと自動で起動します。このモードでは同じブラウザープロファイルにアクセスできる人からデータを保護できません。";
  } finally {
    // A failed key rotation leaves the old key valid; restore the live connection.
    if (namespace && deviceId && key && credential) {
      try {
        await connect(namespace, deviceId);
      } catch (error) {
        state.textContent = "保護設定は保存されましたが、再接続に失敗しました: " + error.message;
      }
    }
  }
}

async function saveNewPassword() {
  const password = query("#newPassword").value;
  const confirm = query("#newPasswordConfirm").value;
  if (password.length < 8) {
    pairingState.textContent = "パスワードは8文字以上にしてください";
    return;
  }
  if (password !== confirm) {
    pairingState.textContent = "確認用パスワードが一致しません";
    return;
  }
  try {
    await changeProtection(password);
    pairingState.textContent = "パスワードを設定・変更しました";
  } catch (error) {
    pairingState.textContent = "パスワード変更失敗: " + error.message;
  }
}

async function disablePassword() {
  try {
    await changeProtection(null);
    pairingState.textContent = "パスワードを解除しました。次回から入力不要です";
  } catch (error) {
    pairingState.textContent = "パスワード解除失敗: " + error.message;
  }
}

async function requestPairing(pairingIdValue = null, codeValue = null) {
  const generation = sessionGeneration;
  const activeCredential = credential;
  const activeKey = key;
  if (!activeKey || !activeCredential) {
    pairingState.textContent = "先にロックを解除してください";
    return false;
  }

  let pairingId = pairingIdValue || query("#pairingId").value.trim();
  try {
    const deviceId = await get("meta", "deviceId");
    pairingId = pairingIdValue || query("#pairingId").value.trim();
    const code = codeValue || query("#pairingCode").value.trim();
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(pairingId) || !/^\d{8}$/.test(code)) {
      throw new Error("QRコードを読み込むか、ペアリングIDと8桁コードを正しく入力してください");
    }
    if (generation !== sessionGeneration || key !== activeKey) return false;

    // Remove the old namespace's push subscription before Android approves a
    // replacement pairing and the GAS token scope changes to the new namespace.
    const oldNamespace = await get("meta", "namespace");
    const oldPushEnabled = (await get("meta", "pushEnabled")) === true;
    if (oldNamespace && oldPushEnabled) {
      if (!bridge) await connect(oldNamespace, deviceId);
      if (!bridge) throw new Error("旧端末のWeb Pushを解除できません。先に再接続してください");
      await bridge.deactivatePush();
      await put("meta", "pushEnabled", false);
      if (generation !== sessionGeneration || key !== activeKey) return false;
    }

    // Persist before the request so a page suspension during network activity
    // can resume status polling after the next unlock.
    await put("meta", "pairingId", pairingId);
    if (generation !== sessionGeneration || key !== activeKey) return false;

    await gasRequest({
      action: "pairing.request",
      pairingId,
      code,
      pwaDeviceId: deviceId,
      pwaCredentialHash: await sha256(activeCredential)
    });
    if (generation !== sessionGeneration || key !== activeKey) return false;

    query("#pairingId").value = pairingId;
    query("#pairingCode").value = "";
    pairingState.textContent = "Android側の承認を待っています";
    startPairingPolling(deviceId, pairingId);
    return true;
  } catch (error) {
    const definiteFailureCodes = new Set([
      "pairing_not_found", "pairing_unavailable", "pairing_expired",
      "pairing_invalid", "invalid_pairing_id", "invalid_request", "rate_limited"
    ]);
    if (generation === sessionGeneration && key === activeKey) {
      if (definiteFailureCodes.has(String(error.message))) {
        try {
          const currentSavedId = await get("meta", "pairingId");
          if (currentSavedId === pairingId) await remove("meta", "pairingId");
        } catch {
          // Keep the visible failure; a local storage error must not replace it.
        }
      }
      pairingState.textContent = "ペアリング失敗: " + error.message;
    }
    return false;
  }
}

async function stopQrScanner() {
  if (qrFrame !== null) cancelAnimationFrame(qrFrame);
  qrFrame = null;
  if (qrStream) qrStream.getTracks().forEach((track) => track.stop());
  qrStream = null;
  if (qrVideo) qrVideo.srcObject = null;
  query("#qrScanner").classList.add("hidden");
  query("#scanButton").classList.remove("hidden");
}

async function useQrPayload(rawValue) {
  const payload = parsePairingPayload(rawValue);
  query("#pairingId").value = payload.pairingId;
  query("#pairingCode").value = payload.code;
  await stopQrScanner();
  query("#qrStatus").textContent = "QRコードを読み取りました。ペアリング要求を送信します";
  const submitted = await requestPairing(payload.pairingId, payload.code);
  if (submitted) {
    query("#qrStatus").textContent = "QRコードの読み取りとペアリング要求が完了しました。Android側で承認してください";
  } else {
    query("#qrStatus").textContent = "ペアリング要求に失敗しました。IDと8桁コードを確認し、再読み取りしてください";
  }
}

async function startQrScanner() {
  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("このブラウザーではカメラを利用できません。HTTPSで開いてください");
    }
    if (typeof window.jsQR !== "function") {
      throw new Error("QR読み取りライブラリを読み込めません。ページを再読み込みしてください");
    }

    qrStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: "environment" } }
    });
    qrVideo.srcObject = qrStream;
    await qrVideo.play();
    query("#qrScanner").classList.remove("hidden");
    query("#scanButton").classList.add("hidden");
    query("#qrStatus").textContent = "Android画面のQRコードをカメラに映してください";

    const context = qrCanvas.getContext("2d", { willReadFrequently: true });
    qrProcessing = false;
    const scanFrame = () => {
      if (!qrStream) return;
      const now = performance.now();
      if (now - lastQrScanAt >= 250 &&
          qrVideo.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && qrVideo.videoWidth > 0) {
        lastQrScanAt = now;
        const scale = Math.min(1, 640 / qrVideo.videoWidth);
        const width = Math.max(1, Math.round(qrVideo.videoWidth * scale));
        const height = Math.max(1, Math.round(qrVideo.videoHeight * scale));
        qrCanvas.width = width;
        qrCanvas.height = height;
        context.drawImage(qrVideo, 0, 0, width, height);
        let result;
        try {
          const pixels = context.getImageData(0, 0, width, height);
          result = window.jsQR(pixels.data, width, height, { inversionAttempts: "dontInvert" });
        } catch (error) {
          query("#qrStatus").textContent = "QR画像の読み取りに失敗しました: " + error.message;
          pairingState.textContent = "QR画像の読み取りに失敗しました: " + error.message + "。もう一度カメラを開始してください。";
          stopQrScanner();
          return;
        }
        if (result?.data && !qrProcessing) {
          qrProcessing = true;
          useQrPayload(result.data)
            .catch((error) => {
              query("#qrStatus").textContent = "QR読み取りエラー: " + error.message;
            })
            .finally(() => {
              qrProcessing = false;
              if (qrStream) qrFrame = requestAnimationFrame(scanFrame);
            });
          return;
        }
      }
      qrFrame = requestAnimationFrame(scanFrame);
    };
    qrFrame = requestAnimationFrame(scanFrame);
  } catch (error) {
    await stopQrScanner();
    query("#qrStatus").textContent = "カメラを開始できません: " + error.message;
    pairingState.textContent = "カメラを開始できません: " + error.message + "。手入力でもペアリングできます。";
  }
}

async function resetLocalData() {
  const confirmed = window.confirm(
    "通知履歴・このiPadのペアリング情報・保存済み認証情報をすべて削除します。削除後はAndroidから新しくペアリングし直す必要があります。続行しますか？"
  );
  if (!confirmed) return;
  sessionGeneration += 1;
  pendingReplyIds.clear();
  stopPairingPolling();
  try {
    await stopQrScanner();
    bridge?.close();
    bridge = null;
    activeNamespace = null;
    key = null;
    credential = null;
    await clearAll();
    window.location.reload();
  } catch (error) {
    state.textContent = "初期化に失敗しました: " + error.message;
  }
}

async function lockApplication() {
  if (securityMode !== "password") return;

  // Invalidate in-flight work and remove sensitive content synchronously before
  // awaiting camera shutdown, reducing the chance of an app-switcher snapshot.
  sessionGeneration += 1;
  pendingReplyIds.clear();
  stopPairingPolling();
  bridge?.close();
  bridge = null;
  activeNamespace = null;
  key = null;
  credential = null;
  query("#password").value = "";
  query("#app").classList.add("hidden");
  query("#securitySettings").classList.add("hidden");
  query("#unlock").classList.remove("hidden");
  query("#setup").classList.add("hidden");
  query("#events").replaceChildren();
  query("#count").textContent = "—";
  pairingState.textContent = "";
  state.textContent = "ロック中（通知内容は非表示）";

  await stopQrScanner();
}

query("#initialSecurityMode").addEventListener("change", () => {
  const passwordSelected = query("#initialSecurityMode").value === "password";
  query("#initialPasswordFields").classList.toggle("hidden", !passwordSelected);
});
query("#setupButton").addEventListener("click", setupProtection);
query("#unlockButton").addEventListener("click", unlockApplication);
query("#resetButton").addEventListener("click", resetLocalData);
query("#lockButton").addEventListener("click", lockApplication);
query("#reconnectButton")?.addEventListener("click", reconnectBridge);
query("#enablePushButton")?.addEventListener("click", async () => {
  const button = query("#enablePushButton");
  button.disabled = true;
  let failureMessage = "";
  try {
    query("#pushStatus").textContent = "通知の許可を確認しています";
    await enableWebPush();
  } catch (error) {
    failureMessage = "Web Push登録失敗: " + (error?.message || String(error));
  } finally {
    try {
      await updatePushSettingsUI();
    } catch (error) {
      if (!failureMessage) {
        failureMessage = "通知状態の更新に失敗しました: " + (error?.message || String(error));
      }
    }
    // Keep the actual failure visible; status refresh must not replace it
    // with the generic "未許可" / "再登録してください" message.
    if (failureMessage) query("#pushStatus").textContent = failureMessage;
  }
});
query("#disablePushButton")?.addEventListener("click", async () => {
  const button = query("#disablePushButton");
  button.disabled = true;
  try {
    query("#pushStatus").textContent = "Web Pushを解除しています";
    await disableWebPush();
  } catch (error) {
    query("#pushStatus").textContent = "Web Push解除失敗: " + error.message;
  } finally {
    await updatePushSettingsUI();
  }
});
query("#savePasswordButton").addEventListener("click", saveNewPassword);
query("#disablePasswordButton").addEventListener("click", disablePassword);
query("#pairButton").addEventListener("click", requestPairing);
query("#scanButton").addEventListener("click", startQrScanner);
query("#stopQrButton").addEventListener("click", stopQrScanner);

async function initialize() {
  try {
    let storedMode = await get("meta", "securityMode");
    const existingDeviceId = await get("meta", "deviceId");

    // Previous releases always used a password but did not store a mode flag.
    if (!storedMode && existingDeviceId) {
      storedMode = "password";
      await put("meta", "securityMode", storedMode);
    }

    if (storedMode === "none") {
      const localKey = await get("meta", "localKey");
      if (!localKey) throw new Error("パスワードなし用の鍵がありません。データを削除せず復旧手順を確認してください");
      securityMode = "none";
      key = await deriveLocalKey(localKey);
      const keyCheck = await get("meta", "keyCheck");
      if (keyCheck) {
        const check = await open(key, keyCheck);
        if (check.marker !== "notification-bridge-key-check-v1") throw new Error("passwordless_key_verification_failed");
      }
      await openApplication();
    } else if (storedMode === "password") {
      securityMode = "password";
      query("#setup").classList.add("hidden");
      query("#unlock").classList.remove("hidden");
      state.textContent = "ロック中（通知内容は非表示）";
    } else {
      query("#setup").classList.remove("hidden");
      query("#unlock").classList.add("hidden");
      state.textContent = "初回設定：パスワードの有無を選んでください";
    }
  } catch (error) {
    state.textContent = "初期化エラー: " + error.message;
  }
}

document.addEventListener("visibilitychange", () => {
  // Hide notification content automatically when a password-protected PWA
  // leaves the foreground. The next visit requires the password again.
  if (document.visibilityState === "hidden" && securityMode === "password" && key) {
    lockApplication();
  } else if (document.visibilityState === "visible" && key) {
    // The user may have changed notification permission in iPad Settings
    // while this Home Screen web app was suspended.
    updatePushSettingsUI().catch((error) => {
      const pushStatus = query("#pushStatus");
      if (pushStatus) pushStatus.textContent = "通知設定の確認に失敗しました: " + error.message;
    });
  }
});

window.addEventListener("pagehide", () => {
  stopQrScanner();
});

initialize();
