import { deriveKey, seal, open, randomId, sha256 } from "./crypto.js";
import { put, get, list, remove, hasEvent } from "./store.js";
import { RealtimeBridge } from "./realtime.js";

let key = null;
let credential = null;
let bridge = null;
let pairingTimer = null;

const query = (selector) => document.querySelector(selector);
const state = query("#state");
const app = query("#app");
const pairingState = query("#pairingState");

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

async function ensureSalt() {
  let salt = await get("meta", "salt");
  if (!salt) {
    salt = Array.from(crypto.getRandomValues(new Uint8Array(16)));
    await put("meta", "salt", salt);
  }
  return new Uint8Array(salt);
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

async function render() {
  const items = (await list()).sort((a, b) => b.at - a.at);
  query("#count").textContent = items.length + " 件";
  const nodes = await Promise.all(items.map(async (entry) => {
    const data = await open(key, entry.encrypted);
    const article = document.createElement("article");
    const heading = document.createElement("strong");
    heading.textContent = (data.appName || data.packageName || "通知") + " — " + (data.title || "(タイトルなし)");
    const body = document.createElement("p");
    body.textContent = data.body || "";
    article.append(heading, body);

    if (data.hasReplyAction && data.notificationKey && bridge) {
      const replyInput = document.createElement("input");
      replyInput.type = "text";
      replyInput.placeholder = "返信内容";
      const send = document.createElement("button");
      send.type = "button";
      send.textContent = "返信";
      send.addEventListener("click", async () => {
        const text = replyInput.value.trim();
        if (!text) return;
        send.disabled = true;
        try {
          await bridge.reply({
            commandId: randomId(),
            notificationKey: data.notificationKey,
            replyText: text,
            expiresAt: Date.now() + 10 * 60 * 1000
          });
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
    return article;
  }));
  query("#events").replaceChildren(...nodes);
}

async function acknowledge(eventId) {
  try {
    await bridge?.acknowledge(eventId);
  } catch (error) {
    state.textContent = "ACK送信待ち: " + error.message;
  }
}

async function receive(event) {
  if (!event?.eventId) return;
  if (await hasEvent(event.eventId)) {
    await acknowledge(event.eventId);
    return;
  }

  const stored = await list();
  if (event.type === "notification.removed") {
    for (const entry of stored) {
      const oldEvent = await open(key, entry.encrypted);
      if (oldEvent.notificationKey === event.notificationKey) {
        await remove("events", entry.eventId);
      }
    }
  } else if (event.type === "notification.created") {
    // A repeated Android notification update replaces the previous visible version.
    for (const entry of stored) {
      const oldEvent = await open(key, entry.encrypted);
      if (oldEvent.notificationKey === event.notificationKey) {
        await remove("events", entry.eventId);
      }
    }
    await put("events", event.eventId, {
      eventId: event.eventId,
      at: Date.now(),
      encrypted: await seal(key, event)
    });
  } else {
    await put("events", event.eventId, {
      eventId: event.eventId,
      at: Date.now(),
      encrypted: await seal(key, event)
    });
  }

  await render();
  await acknowledge(event.eventId);
}

async function connect(namespace, deviceId) {
  bridge?.close();
  bridge = new RealtimeBridge({
    endpoint: window.APP_CONFIG.gasApiUrl,
    deviceId,
    credential,
    onEvent: receive,
    onReplyResult: (result) => {
      pairingState.textContent = "Android返信結果: " + (result.status || "不明");
    },
    onState: (value) => { state.textContent = "接続: " + value; }
  });
  await bridge.connect(namespace);
  await render();
}

async function checkPairing(deviceId, pairingId) {
  const result = await gasRequest({ action: "pairing.status", pairingId, pwaCredential: credential });
  if (result.status === "approved" && result.namespace) {
    if (pairingTimer) clearInterval(pairingTimer);
    pairingTimer = null;
    await put("meta", "namespace", result.namespace);
    await put("meta", "pairingId", pairingId);
    pairingState.textContent = "ペアリング完了";
    query("#pairing").classList.add("hidden");
    await connect(result.namespace, deviceId);
  } else {
    pairingState.textContent = "Android側の承認待ちです";
  }
}

query("#unlockButton").addEventListener("click", async () => {
  try {
    const salt = await ensureSalt();
    key = await deriveKey(query("#password").value, salt);
    const deviceId = await loadOrCreateIdentity();
    query("#deviceIdentity").textContent = "このPWAの端末ID: " + deviceId;
    app.classList.remove("hidden");
    query("#unlock").classList.add("hidden");
    state.textContent = "ロック解除済み";
    await render();

    const namespace = await get("meta", "namespace");
    const pairingId = await get("meta", "pairingId");
    if (namespace) {
      query("#pairing").classList.add("hidden");
      await connect(namespace, deviceId);
    } else if (pairingId) {
      await checkPairing(deviceId, pairingId);
      if (!pairingTimer) {
        pairingTimer = setInterval(() => {
          checkPairing(deviceId, pairingId).catch((error) => {
            pairingState.textContent = "接続確認エラー: " + error.message;
          });
        }, 3000);
      }
    }

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }
  } catch (error) {
    state.textContent = "解除に失敗: " + error.message;
  }
});

query("#pairButton").addEventListener("click", async () => {
  try {
    const deviceId = await get("meta", "deviceId");
    const pairingId = query("#pairingId").value.trim();
    const code = query("#pairingCode").value.trim();
    if (!pairingId || !/^\d{8}$/.test(code)) {
      throw new Error("ペアリングIDと8桁コードを入力してください");
    }
    await gasRequest({
      action: "pairing.request",
      pairingId,
      code,
      pwaDeviceId: deviceId,
      pwaCredentialHash: await sha256(credential)
    });
    await put("meta", "pairingId", pairingId);
    pairingState.textContent = "Android側の承認を待っています";
    if (pairingTimer) clearInterval(pairingTimer);
    pairingTimer = setInterval(() => {
      checkPairing(deviceId, pairingId).catch((error) => {
        pairingState.textContent = "接続確認エラー: " + error.message;
      });
    }, 3000);
  } catch (error) {
    pairingState.textContent = "ペアリング失敗: " + error.message;
  }
});

query("#lockButton").addEventListener("click", () => {
  if (pairingTimer) clearInterval(pairingTimer);
  pairingTimer = null;
  bridge?.close();
  bridge = null;
  key = null;
  credential = null;
  query("#password").value = "";
  app.classList.add("hidden");
  query("#unlock").classList.remove("hidden");
  state.textContent = "ロック中";
});
