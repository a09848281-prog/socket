/**
 * Android Notification Bridge - GAS authority.
 *
 * Required Script Properties:
 *   ABLY_API_KEY       appId.keyId:keySecret (never put in GitHub, APK, or PWA)
 *   SPREADSHEET_ID     Sheet containing Devices and Pairing tabs
 *
 * The Android and PWA each generate their own 256-bit credential locally and send
 * only SHA-256 hashes during pairing. Plain credentials are never stored in Sheets.
 */
const PAIRING_TTL_MS = 10 * 60 * 1000;
const TOKEN_TTL_MS = 15 * 60 * 1000;
const MAX_BODY_BYTES = 16 * 1024;

function doGet() {
  return json_({ ok: true, service: "notification-bridge", version: 1 });
}

function doPost(e) {
  try {
    const text = String((e.postData && e.postData.contents) || "");
    if (!text || text.length > MAX_BODY_BYTES) throw new BridgeError_("invalid_request");
    const request = JSON.parse(text);
    if (!request || typeof request.action !== "string") throw new BridgeError_("invalid_request");
    return withLock_(() => dispatch_(request));
  } catch (error) {
    const code = error instanceof BridgeError_ ? error.code : "internal_error";
    console.error("bridge_error", code, String(error));
    return json_({ ok: false, code: code });
  }
}

function dispatch_(r) {
  switch (r.action) {
    case "health": return json_({ ok: true, service: "notification-bridge" });
    case "pairing.create": return createPairing_(r);
    case "pairing.request": return requestPairing_(r);
    case "pairing.approve": return approvePairing_(r);
    case "pairing.status": return pairingStatus_(r);
    case "token.issue": return issueToken_(r);
    case "device.revoke": return revokeDevice_(r);
    default: throw new BridgeError_("unknown_action");
  }
}

function createPairing_(r) {
  requireStrings_(r, ["pairingId", "androidDeviceId", "codeHash", "approvalSecretHash", "androidCredentialHash"]);
  assertId_(r.pairingId); assertId_(r.androidDeviceId);
  const pairing = pairingSheet_();
  const now = Date.now();
  expirePairings_(pairing, now);
  if (findRow_(pairing, "pairingId", r.pairingId)) throw new BridgeError_("pairing_exists");
  pairing.appendRow([
    r.pairingId, r.androidDeviceId, r.codeHash, r.approvalSecretHash,
    r.androidCredentialHash, "", "", "", "created", now + PAIRING_TTL_MS, "", now
  ]);
  return json_({ ok: true, expiresAt: now + PAIRING_TTL_MS });
}

function requestPairing_(r) {
  requireStrings_(r, ["pairingId", "code", "pwaDeviceId", "pwaCredentialHash"]);
  assertId_(r.pairingId); assertId_(r.pwaDeviceId);
  const sheet = pairingSheet_();
  const row = findRow_(sheet, "pairingId", r.pairingId);
  if (!row) throw new BridgeError_("pairing_not_found");
  const p = rowToObject_(sheet, row);
  if (p.status !== "created") throw new BridgeError_("pairing_unavailable");
  if (Number(p.expiresAt) < Date.now()) throw new BridgeError_("pairing_expired");
  if (!constantTimeEqual_(sha256_(r.code), p.codeHash)) throw new BridgeError_("pairing_invalid");
  sheet.getRange(row, headerIndex_(sheet, "pwaDeviceId")).setValue(r.pwaDeviceId);
  sheet.getRange(row, headerIndex_(sheet, "pwaCredentialHash")).setValue(r.pwaCredentialHash);
  sheet.getRange(row, headerIndex_(sheet, "status")).setValue("pending_approval");
  return json_({ ok: true, status: "pending_approval" });
}

function approvePairing_(r) {
  requireStrings_(r, ["pairingId", "approvalSecret"]);
  const sheet = pairingSheet_();
  const row = findRow_(sheet, "pairingId", r.pairingId);
  if (!row) throw new BridgeError_("pairing_not_found");
  const p = rowToObject_(sheet, row);
  if (p.status !== "pending_approval" || Number(p.expiresAt) < Date.now()) throw new BridgeError_("pairing_unavailable");
  if (!constantTimeEqual_(sha256_(r.approvalSecret), p.approvalSecretHash)) throw new BridgeError_("approval_denied");

  const namespace = "bridge." + Utilities.getUuid().replace(/-/g, "");
  upsertDevice_(p.androidDeviceId, "android", p.androidCredentialHash, namespace);
  upsertDevice_(p.pwaDeviceId, "pwa", p.pwaCredentialHash, namespace);
  sheet.getRange(row, headerIndex_(sheet, "status")).setValue("approved");
  sheet.getRange(row, headerIndex_(sheet, "usedAt")).setValue(Date.now());
  return json_({ ok: true, namespace: namespace });
}

function pairingStatus_(r) {
  requireStrings_(r, ["pairingId", "pwaCredential"]);
  const sheet = pairingSheet_();
  const row = findRow_(sheet, "pairingId", r.pairingId);
  if (!row) throw new BridgeError_("pairing_not_found");
  const p = rowToObject_(sheet, row);
  if (!constantTimeEqual_(sha256_(r.pwaCredential), p.pwaCredentialHash)) throw new BridgeError_("pairing_invalid");
  if (p.status === "approved") return json_({ ok: true, status: "approved", namespace: device_(p.pwaDeviceId).namespace });
  return json_({ ok: true, status: p.status });
}

function issueToken_(r) {
  requireStrings_(r, ["deviceId", "credential"]);
  const d = device_(r.deviceId);
  if (d.status !== "active") throw new BridgeError_("device_revoked");
  if (!constantTimeEqual_(sha256_(r.credential), d.credentialHash)) throw new BridgeError_("authentication_failed");
  rateLimit_("token:" + r.deviceId, 20, 60);
  const capability = capabilityFor_(d.role, d.namespace);
  const token = requestAblyToken_(d.deviceId, capability);
  return json_({ ok: true, token: token.token, expires: token.expires, capability: token.capability });
}

function revokeDevice_(r) {
  requireStrings_(r, ["deviceId", "credential"]);
  const d = device_(r.deviceId);
  if (!constantTimeEqual_(sha256_(r.credential), d.credentialHash)) throw new BridgeError_("authentication_failed");
  const sheet = devicesSheet_();
  sheet.getRange(d.row, headerIndex_(sheet, "status")).setValue("revoked");
  return json_({ ok: true });
}

function capabilityFor_(role, ns) {
  const notifications = ns + ".notifications";
  const commands = ns + ".commands";
  const acks = ns + ".acks";
  const sync = ns + ".sync";
  if (role === "android") return JSON.stringify({
    [notifications]: ["publish", "subscribe"],
    [commands]: ["subscribe"],
    [acks]: ["publish", "subscribe"],
    [sync]: ["publish", "subscribe"]
  });
  if (role === "pwa") return JSON.stringify({
    [notifications]: ["subscribe"],
    [commands]: ["publish"],
    [acks]: ["publish", "subscribe"],
    [sync]: ["publish", "subscribe"]
  });
  throw new BridgeError_("invalid_role");
}

function requestAblyToken_(clientId, capability) {
  const apiKey = requiredProperty_("ABLY_API_KEY");
  const split = apiKey.split(":");
  if (split.length !== 2) throw new BridgeError_("server_misconfigured");
  const keyName = split[0], keySecret = split[1];
  const response = UrlFetchApp.fetch(
    "https://rest.ably.io/keys/" + encodeURIComponent(keyName) + "/requestToken",
    {
      method: "post",
      contentType: "application/json",
      headers: { Authorization: "Basic " + Utilities.base64Encode(keyName + ":" + keySecret) },
      payload: JSON.stringify({ keyName: keyName, clientId: clientId, ttl: TOKEN_TTL_MS, capability: capability }),
      muteHttpExceptions: true
    }
  );
  if (response.getResponseCode() !== 201 && response.getResponseCode() !== 200) {
    console.error("ably_token_error", response.getResponseCode());
    throw new BridgeError_("token_unavailable");
  }
  const body = JSON.parse(response.getContentText());
  if (!body.token || !body.expires) throw new BridgeError_("token_unavailable");
  return body;
}

function upsertDevice_(deviceId, role, credentialHash, namespace) {
  const sheet = devicesSheet_();
  const row = findRow_(sheet, "deviceId", deviceId);
  const values = [deviceId, role, credentialHash, namespace, "active", Date.now(), ""];
  if (row) sheet.getRange(row, 1, 1, values.length).setValues([values]);
  else sheet.appendRow(values);
}

function device_(deviceId) {
  const sheet = devicesSheet_(), row = findRow_(sheet, "deviceId", deviceId);
  if (!row) throw new BridgeError_("device_not_found");
  const result = rowToObject_(sheet, row); result.row = row; return result;
}

function pairingSheet_() { return sheet_("Pairing", ["pairingId","androidDeviceId","codeHash","approvalSecretHash","androidCredentialHash","pwaDeviceId","pwaCredentialHash","namespace","status","expiresAt","usedAt","createdAt"]); }
function devicesSheet_() { return sheet_("Devices", ["deviceId","role","credentialHash","namespace","status","pairedAt","revokedAt"]); }
function sheet_(name, headers) {
  const ss = SpreadsheetApp.openById(requiredProperty_("SPREADSHEET_ID"));
  let sheet = ss.getSheetByName(name);
  if (!sheet) { sheet = ss.insertSheet(name); sheet.appendRow(headers); }
  return sheet;
}
function findRow_(sheet, header, value) {
  const col = headerIndex_(sheet, header);
  if (sheet.getLastRow() < 2) return 0;
  const values = sheet.getRange(2, col, sheet.getLastRow() - 1, 1).getValues();
  const i = values.findIndex(row => String(row[0]) === String(value));
  return i < 0 ? 0 : i + 2;
}
function rowToObject_(sheet, row) {
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const values = sheet.getRange(row, 1, 1, headers.length).getValues()[0];
  return Object.fromEntries(headers.map((h, i) => [h, values[i]]));
}
function headerIndex_(sheet, header) {
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const i = headers.indexOf(header); if (i < 0) throw new BridgeError_("schema_error"); return i + 1;
}
function expirePairings_(sheet, now) {
  const statusCol = headerIndex_(sheet, "status"), expiryCol = headerIndex_(sheet, "expiresAt");
  for (let row = 2; row <= sheet.getLastRow(); row++) {
    if (sheet.getRange(row, statusCol).getValue() === "created" && Number(sheet.getRange(row, expiryCol).getValue()) < now) sheet.getRange(row, statusCol).setValue("expired");
  }
}
function rateLimit_(key, limit, seconds) {
  const cache = CacheService.getScriptCache(), count = Number(cache.get(key) || "0") + 1;
  if (count > limit) throw new BridgeError_("rate_limited");
  cache.put(key, String(count), seconds);
}
function withLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) throw new BridgeError_("busy");
  try { return fn(); } finally { lock.releaseLock(); }
}
function sha256_(value) { return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value, Utilities.Charset.UTF_8)); }
function constantTimeEqual_(a, b) { if (a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; }
function requireStrings_(object, names) { names.forEach(name => { if (typeof object[name] !== "string" || !object[name]) throw new BridgeError_("invalid_request"); }); }
function assertId_(value) { if (!/^[A-Za-z0-9_-]{16,128}$/.test(value)) throw new BridgeError_("invalid_identifier"); }
function requiredProperty_(name) { const value = PropertiesService.getScriptProperties().getProperty(name); if (!value) throw new BridgeError_("server_misconfigured"); return value; }
function json_(payload) { return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(ContentService.MimeType.JSON); }
function BridgeError_(code) { this.code = code; this.name = "BridgeError"; }
BridgeError_.prototype = Object.create(Error.prototype);
