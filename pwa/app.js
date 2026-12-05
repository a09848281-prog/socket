import { deriveKey, deriveLocalKey, seal, open, randomId, sha256 } from "./crypto.js";
import {
  put, get, list, listStore, remove, hasEvent, rememberEvent,
  getTombstone, putTombstone, replaceProtectedData, clearAll
} from "./store.js";
import { RealtimeBridge } from "./realtime.js";

let key = null;
let credential = null;
let bridge = null;
let pairingTimer = null;
let pairingCheckBusy = false;
let securityMode = null;
let sessionGeneration = 0;
let qrStream = null;
let qrFrame = null;
let qrProcessing = false;
let lastQrScanAt = 0;
let receiveChain = Promise.resolve();
const pendingReplyIds = new Set();

const query = (selector) => document.querySelector(selector);
const state = query("#state");
const app = query("#app");
const pairingState = query("#pairingState");
const qrVideo = query("#qrVideo");
const qrCanvas = query("#qrCanvas");

async function gasRequest(payload) {
  const endpoint = window.APP_CONFIG?.gasApiUrl;
  if (!endpoint || endpoint.includes("REPLACE_ME")) {
    throw new Error("GAS_API_URLが設定されていません。GitHub ActionsのVariablesを確認してください");
  }
  const response = await fetch(endpoint, {
    method: "POST",
    redirect: "follow",
    credentials: "omit",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify(payload)
  });
  if (!response.ok) throw new Error("GAS HTTP " + response.status);
  const result = await response.json();
  if (!result.ok) throw new Error(result.code || "gas_request_failed");
  return result;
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
        send.disabled = true;
        try {
          await targetBridge.reply({
            commandId,
            notificationKey: data.notificationKey,
            replyText: text,
            expiresAt: Date.now() + 10 * 60 * 1000
          });
          pendingReplyIds.add(commandId);
          replyInput.value = "";
          pairingState.textContent = "返信要求を送信しました。Android側の結果を待っています";
        } catch (error) {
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
    if (revision <= newestRevision) {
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
    if (revision < newestRevision) {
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
  await render(sessionKey, generation);
  if (currentSession()) await acknowledge(event.eventId);
}

async function connect(namespace, deviceId) {
  bridge?.close();
  const nextBridge = new RealtimeBridge({
    endpoint: window.APP_CONFIG.gasApiUrl,
    deviceId,
    credential,
    onEvent: receive,
    onReplyResult: (result) => {
      if (!pendingReplyIds.has(result.commandId)) return;
      pendingReplyIds.delete(result.commandId);
      pairingState.textContent = "Android返信結果: " + (result.status || "不明");
    },
    onState: (value) => { state.textContent = "接続: " + value; }
  });
  bridge = nextBridge;
  try {
    await nextBridge.connect(namespace);
    await render();
  } catch (error) {
    nextBridge.close();
    if (bridge === nextBridge) bridge = null;
    throw error;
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

async function checkPairing(deviceId, pairingId) {
  const generation = sessionGeneration;
  const activeCredential = credential;
  const result = await gasRequest({
    action: "pairing.status",
    pairingId,
    pwaCredential: activeCredential
  });
  // A late response must not reconnect the PWA after the user has locked it.
  if (generation !== sessionGeneration || !key) return;
  if (result.status === "approved" && result.namespace) {
    if (pairingTimer) clearInterval(pairingTimer);
    pairingTimer = null;
    await put("meta", "namespace", result.namespace);
    await put("meta", "pairingId", pairingId);
    pairingState.textContent = "ペアリング完了";
    query("#pairing").classList.add("hidden");
    await connect(result.namespace, deviceId);
  } else if (result.status === "expired") {
    if (pairingTimer) clearInterval(pairingTimer);
    pairingTimer = null;
    await remove("meta", "pairingId");
    query("#pairingId").value = "";
    query("#pairingCode").value = "";
    pairingState.textContent = "ペアリングコードの有効期限が切れました。Androidで新しいQRコードを表示してください。";
  } else if (result.status === "pending_approval" || result.status === "created") {
    pairingState.textContent = result.status === "pending_approval"
      ? "Android側の承認待ちです"
      : "Android側でQRコードが表示されています。読み取りを待っています";
  } else {
    pairingState.textContent = "ペアリング状態を確認できません: " + result.status;
  }
}

function startPairingPolling(deviceId, pairingId) {
  if (pairingTimer) clearInterval(pairingTimer);
  pairingTimer = setInterval(async () => {
    if (pairingCheckBusy) return;
    pairingCheckBusy = true;
    try {
      await checkPairing(deviceId, pairingId);
    } catch (error) {
      pairingState.textContent = "接続確認エラー: " + error.message;
    } finally {
      pairingCheckBusy = false;
    }
  }, 3000);
}

async function openApplication() {
  sessionGeneration += 1;
  const deviceId = await loadOrCreateIdentity();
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
  await render();

  const namespace = await get("meta", "namespace");
  const pairingId = await get("meta", "pairingId");
  if (namespace) {
    query("#pairing").classList.add("hidden");
    try {
      await connect(namespace, deviceId);
    } catch (error) {
      state.textContent = "ロックは解除されましたが、サーバー接続に失敗しました: " + error.message;
    }
  } else if (pairingId) {
    try {
      await checkPairing(deviceId, pairingId);
    } catch (error) {
      pairingState.textContent = "接続確認エラー: " + error.message;
    }
    if (!pairingTimer) startPairingPolling(deviceId, pairingId);
  }

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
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
  try {
    const deviceId = await get("meta", "deviceId");
    const pairingId = pairingIdValue || query("#pairingId").value.trim();
    const code = codeValue || query("#pairingCode").value.trim();
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(pairingId) || !/^\d{8}$/.test(code)) {
      throw new Error("QRコードを読み込むか、ペアリングIDと8桁コードを正しく入力してください");
    }

    // Save the ID before the network request. If the page is locked while GAS
    // processes the request, the next unlock can still poll this pairing.
    await put("meta", "pairingId", pairingId);
    if (generation !== sessionGeneration || !key) return false;

    await gasRequest({
      action: "pairing.request",
      pairingId,
      code,
      pwaDeviceId: deviceId,
      pwaCredentialHash: await sha256(activeCredential)
    });
    if (generation !== sessionGeneration || !key) return false;

    query("#pairingId").value = pairingId;
    query("#pairingCode").value = "";
    pairingState.textContent = "Android側の承認を待っています";
    startPairingPolling(deviceId, pairingId);
    return true;
  } catch (error) {
    if (generation === sessionGeneration && key) {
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
  let payload;
  try {
    payload = JSON.parse(rawValue);
  } catch {
    throw new Error("対応していないQRコードです");
  }
  if (
    payload?.type !== "notification-bridge-pairing" ||
    payload?.version !== 1 ||
    typeof payload.pairingId !== "string" ||
    typeof payload.code !== "string" ||
    !/^[A-Za-z0-9_-]{8,128}$/.test(payload.pairingId) ||
    !/^\d{8}$/.test(payload.code)
  ) {
    throw new Error("Notification BridgeのペアリングQRコードではありません");
  }

  query("#pairingId").value = payload.pairingId;
  query("#pairingCode").value = payload.code;
  query("#qrStatus").textContent = "QRコードを読み取りました。ペアリング要求を送信します";
  const submitted = await requestPairing(payload.pairingId, payload.code);
  if (submitted) {
    await stopQrScanner();
    query("#qrStatus").textContent = "QRコードの読み取りとペアリング要求が完了しました。Android側で承認してください";
  } else {
    query("#qrStatus").textContent = "ペアリング要求に失敗しました。QRコードを確認して再試行してください";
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
        const pixels = context.getImageData(0, 0, width, height);
        const result = window.jsQR(pixels.data, width, height, { inversionAttempts: "dontInvert" });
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
  }
}

async function resetLocalData() {
  const confirmed = window.confirm(
    "通知履歴・このiPadのペアリング情報・保存済み認証情報をすべて削除します。削除後はAndroidから新しくペアリングし直す必要があります。続行しますか？"
  );
  if (!confirmed) return;
  sessionGeneration += 1;
  pairingCheckBusy = false;
  pendingReplyIds.clear();
  if (pairingTimer) clearInterval(pairingTimer);
  pairingTimer = null;
  try {
    await stopQrScanner();
    bridge?.close();
    bridge = null;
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
  sessionGeneration += 1;
  pairingCheckBusy = false;
  pendingReplyIds.clear();
  await stopQrScanner();
  if (pairingTimer) clearInterval(pairingTimer);
  pairingTimer = null;
  bridge?.close();
  bridge = null;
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
}

query("#initialSecurityMode").addEventListener("change", () => {
  const passwordSelected = query("#initialSecurityMode").value === "password";
  query("#initialPasswordFields").classList.toggle("hidden", !passwordSelected);
});
query("#setupButton").addEventListener("click", setupProtection);
query("#unlockButton").addEventListener("click", unlockApplication);
query("#resetButton").addEventListener("click", resetLocalData);
query("#lockButton").addEventListener("click", lockApplication);
query("#reconnectButton").addEventListener("click", reconnectBridge);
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
  }
});

window.addEventListener("pagehide", () => {
  stopQrScanner();
});

initialize();
