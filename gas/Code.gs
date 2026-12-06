/** 
 * Android Notification Bridge - GAS authority.
 * Store only credential hashes and pairing metadata in Sheets.
 */
const PAIRING_TTL_MS = 10 * 60 * 1000;
const TOKEN_TTL_MS = 15 * 60 * 1000;
const MAX_BODY_BYTES = 16 * 1024;
const MAX_PAIRING_ROWS = 10000;
const PAIRING_HISTORY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

function doGet() {
  return json_({ ok: true, service: "notification-bridge", version: 2 });
}

function doPost(e) {
  try {
    const body = String((e && e.postData && e.postData.contents) || "");
    if (!body || Utilities.newBlob(body).getBytes().length > MAX_BODY_BYTES) throw new BridgeError_("invalid_request");
    const request = JSON.parse(body);
    if (!request || typeof request.action !== "string") throw new BridgeError_("invalid_request");

    // Do not hold the global spreadsheet lock during the outbound Ably HTTP request.
    const unlockedActions = ["health", "token.issue"];
    return unlockedActions.includes(request.action)
      ? dispatch_(request)
      : withLock_(() => dispatch_(request));
  } catch (error) {
    const code = error instanceof BridgeError_ ? error.code : "internal_error";
    // Never log request bodies, credentials, notification content, or tokens.
    console.error("bridge_error", code);
    return json_({ ok: false, code });
  }
}

function dispatch_(r) {
  switch (r.action) {
    case "health": return json_({ ok: true, service: "notification-bridge", version: 2 });
    case "pairing.create": return createPairing_(r);
    case "pairing.request": return requestPairing_(r);
    case "pairing.pending": return pendingPairing_(r);
    case "pairing.approve": return approvePairing_(r);
    case "pairing.status": return pairingStatus_(r);
    case "token.issue": return issueToken_(r);
    case "device.revoke": return revokeDevice_(r);
    default: throw new BridgeError_("unknown_action");
  }
}

function createPairing_(r) {
  requireStrings_(r, ["pairingId", "androidDeviceId", "codeHash", "approvalSecretHash", "androidCredentialHash"]);
  assertPairingId_(r.pairingId);
  assertId_(r.androidDeviceId);
  rateLimit_("global:paircreate", 20, 60);
  rateLimit_("paircreate:" + r.androidDeviceId, 5, 60);
  assertHash_(r.codeHash);
  assertHash_(r.approvalSecretHash);
  assertHash_(r.androidCredentialHash);

  const sheet = pairingSheet_();
  const now = Date.now();
  expirePairings_(sheet, now);
  if (sheet.getLastRow() >= MAX_PAIRING_ROWS + 1) throw new BridgeError_("pairing_storage_limit");
  if (findRow_(sheet, "pairingId", r.pairingId)) throw new BridgeError_("pairing_exists");

  // One Android identity can have only one live pairing request. Read once
  // and write one status column instead of making three sheet calls per row.
  const lastPairingRow = sheet.getLastRow();
  if (lastPairingRow >= 2) {
    const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    const statusIndex = headers.indexOf("status");
    const androidIndex = headers.indexOf("androidDeviceId");
    const expiryIndex = headers.indexOf("expiresAt");
    if ([statusIndex, androidIndex, expiryIndex].some((index) => index < 0)) {
      throw new BridgeError_("schema_error");
    }
    const rows = sheet.getRange(2, 1, lastPairingRow - 1, headers.length).getValues();
    const statuses = rows.map((values) => {
      const sameDevice = String(values[androidIndex]) === r.androidDeviceId;
      const status = String(values[statusIndex]);
      const expiresAt = Number(values[expiryIndex]);
      return [sameDevice && (status === "created" || status === "pending_approval") && expiresAt >= now
        ? "expired"
        : status];
    });
    sheet.getRange(2, statusIndex + 1, statuses.length, 1).setValues(statuses);
  }

  const pairingValues = {
    pairingId: r.pairingId,
    androidDeviceId: r.androidDeviceId,
    codeHash: r.codeHash,
    approvalSecretHash: r.approvalSecretHash,
    androidCredentialHash: r.androidCredentialHash,
    pwaDeviceId: "",
    pwaCredentialHash: "",
    namespace: "",
    status: "created",
    expiresAt: now + PAIRING_TTL_MS,
    usedAt: "",
    createdAt: now
  };
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  sheet.appendRow(headers.map((header) => pairingValues[header] ?? ""));
  return json_({ ok: true, expiresAt: now + PAIRING_TTL_MS });
}

function requestPairing_(r) {
  requireStrings_(r, ["pairingId", "code", "pwaDeviceId", "pwaCredentialHash"]);
  assertPairingId_(r.pairingId);
  assertId_(r.pwaDeviceId);
  rateLimit_("global:pairrequest", 60, 60);
  rateLimit_("pairrequest:" + r.pairingId, 8, 60);
  assertHash_(r.pwaCredentialHash);

  const sheet = pairingSheet_();
  const row = findRow_(sheet, "pairingId", r.pairingId);
  if (!row) throw new BridgeError_("pairing_not_found");
  const pairing = rowToObject_(sheet, row);
  if (Number(pairing.expiresAt) < Date.now()) throw new BridgeError_("pairing_expired");
  if (!constantTimeEqual_(sha256_(r.code), String(pairing.codeHash))) {
    throw new BridgeError_("pairing_invalid");
  }

  // Idempotent retry: after a timeout, the PWA may repeat the same request.
  // Accept it only when both the PWA device ID and its credential hash match.
  if (pairing.status === "pending_approval" || pairing.status === "approved") {
    const samePwa = String(pairing.pwaDeviceId) === r.pwaDeviceId &&
      constantTimeEqual_(String(pairing.pwaCredentialHash), r.pwaCredentialHash);
    if (!samePwa) throw new BridgeError_("pairing_unavailable");
    // The original response may have been lost after Android approved the pairing.
    // Preserve the original pending response shape; pairing.status will return approved.
    return json_({ ok: true, status: "pending_approval", retry: true });
  }
  if (pairing.status !== "created") throw new BridgeError_("pairing_unavailable");

  sheet.getRange(row, headerIndex_(sheet, "pwaDeviceId")).setValue(r.pwaDeviceId);
  sheet.getRange(row, headerIndex_(sheet, "pwaCredentialHash")).setValue(r.pwaCredentialHash);
  sheet.getRange(row, headerIndex_(sheet, "status")).setValue("pending_approval");
  return json_({ ok: true, status: "pending_approval" });
}

function pendingPairing_(r) {
  requireStrings_(r, ["androidDeviceId", "androidCredential"]);
  rateLimit_("global:pairpending", 180, 60);
  assertId_(r.androidDeviceId);
  const sheet = pairingSheet_();
  const expectedHash = sha256_(r.androidCredential);
  let approvedFallback = null;
  let foundExpired = false;
  const lastRow = sheet.getLastRow();
  if (lastRow >= 2) {
    const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    const rows = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
    const index = Object.fromEntries(headers.map((header, position) => [header, position]));

    // Scan one in-memory snapshot from newest to oldest; do not read each row
    // separately from Sheets for every three-second polling request.
    for (let cursor = rows.length - 1; cursor >= 0; cursor--) {
      const values = rows[cursor];
      if (String(values[index.androidDeviceId]) !== r.androidDeviceId) continue;
      if (!constantTimeEqual_(expectedHash, String(values[index.androidCredentialHash]))) continue;

      const p = Object.fromEntries(headers.map((header, position) => [header, values[position]]));
      if (p.status === "approved") {
        if (!approvedFallback) approvedFallback = p;
        continue;
      }
      if (p.status === "expired" || Number(p.expiresAt) < Date.now()) {
        foundExpired = true;
        continue;
      }
      if (p.status === "created" || p.status === "pending_approval") {
        return json_({
          ok: true,
          status: p.status,
          pairingId: p.pairingId,
          pwaDeviceId: p.pwaDeviceId || ""
        });
      }
    }
  }

  // The Devices sheet is authoritative for an already-approved Android pairing.
  // This also keeps recovery working after old pairing-history rows are pruned.
  try {
    const device = device_(r.androidDeviceId);
    if (device.role === "android" && device.status === "active" &&
        constantTimeEqual_(expectedHash, String(device.credentialHash))) {
      return json_({ ok: true, status: "approved", namespace: device.namespace });
    }
  } catch (_ignored) {
    // No registered device; continue with expired/not-found response.
  }
  if (approvedFallback) {
    const device = device_(approvedFallback.androidDeviceId);
    if (device.status === "active") {
      return json_({ ok: true, status: "approved", namespace: device.namespace });
    }
  }
  if (foundExpired) return json_({ ok: true, status: "expired" });
  throw new BridgeError_("pairing_not_found");
}

function approvePairing_(r) {
  requireStrings_(r, ["pairingId", "approvalSecret"]);
  rateLimit_("global:pairapprove", 30, 60);
  assertPairingId_(r.pairingId);
  const sheet = pairingSheet_();
  const row = findRow_(sheet, "pairingId", r.pairingId);
  if (!row) throw new BridgeError_("pairing_not_found");
  const p = rowToObject_(sheet, row);
  const suppliedSecretHash = sha256_(r.approvalSecret);
  if (!constantTimeEqual_(suppliedSecretHash, String(p.approvalSecretHash))) {
    throw new BridgeError_("approval_denied");
  }

  // If Android timed out after a successful approval, the retry returns the
  // same namespace instead of turning a completed pairing into a visible error.
  if (p.status === "approved") {
    const approvedDevice = device_(p.androidDeviceId);
    if (approvedDevice.status !== "active" ||
        String(approvedDevice.namespace) !== String(p.namespace)) {
      throw new BridgeError_("device_revoked");
    }
    return json_({ ok: true, namespace: p.namespace, retry: true });
  }

  if (p.status !== "pending_approval" || Number(p.expiresAt) < Date.now()) {
    throw new BridgeError_("pairing_unavailable");
  }

  const namespace = "bridge." + Utilities.getUuid().replace(/-/g, "");
  upsertDevice_(p.androidDeviceId, "android", p.androidCredentialHash, namespace);
  upsertDevice_(p.pwaDeviceId, "pwa", p.pwaCredentialHash, namespace);
  sheet.getRange(row, headerIndex_(sheet, "status")).setValue("approved");
  sheet.getRange(row, headerIndex_(sheet, "namespace")).setValue(namespace);
  sheet.getRange(row, headerIndex_(sheet, "usedAt")).setValue(Date.now());
  return json_({ ok: true, namespace });
}

function pairingStatus_(r) {
  requireStrings_(r, ["pairingId", "pwaCredential"]);
  rateLimit_("global:pairstatus", 180, 60);
  assertPairingId_(r.pairingId);
  const sheet = pairingSheet_();
  const row = findRow_(sheet, "pairingId", r.pairingId);
  if (!row) throw new BridgeError_("pairing_not_found");
  const p = rowToObject_(sheet, row);
  if (!constantTimeEqual_(sha256_(r.pwaCredential), String(p.pwaCredentialHash))) {
    throw new BridgeError_("pairing_invalid");
  }
  if (p.status === "expired" || (Number(p.expiresAt) < Date.now() && p.status !== "approved")) {
    return json_({ ok: true, status: "expired" });
  }
  if (p.status === "approved") {
    const pwaDevice = device_(p.pwaDeviceId);
    const androidDevice = device_(p.androidDeviceId);
    if (pwaDevice.status !== "active" || androidDevice.status !== "active" ||
        String(pwaDevice.namespace) !== String(p.namespace) ||
        String(androidDevice.namespace) !== String(p.namespace)) {
      throw new BridgeError_("device_revoked");
    }
    return json_({ ok: true, status: "approved", namespace: p.namespace });
  }
  return json_({ ok: true, status: p.status });
}

function issueToken_(r) {
  requireStrings_(r, ["deviceId", "credential"]);
  assertId_(r.deviceId);
  const device = device_(r.deviceId);
  if (device.status !== "active") throw new BridgeError_("device_revoked");
  if (!constantTimeEqual_(sha256_(r.credential), String(device.credentialHash))) {
    throw new BridgeError_("authentication_failed");
  }
  // CacheService has no atomic increment; use the script lock only for the
  // counter update, then release it before the outbound Ably HTTP request.
  withLock_(() => {
    rateLimit_("global:token", 100, 60);
    rateLimit_("token:" + r.deviceId, 20, 60);
  });
  const capability = capabilityFor_(device.role, device.namespace);
  const token = requestAblyToken_(device.deviceId, capability);

  // Do not return a token if this device was revoked or re-paired while Ably
  // was minting it. (Already-issued tokens expire within 15 minutes.)
  const current = device_(r.deviceId);
  if (current.status !== "active" ||
      !constantTimeEqual_(String(current.credentialHash), String(device.credentialHash)) ||
      String(current.namespace) !== String(device.namespace)) {
    throw new BridgeError_("device_revoked");
  }
  return json_({ ok: true, token: token.token, expires: token.expires, capability: token.capability });
}

function revokeDevice_(r) {
  requireStrings_(r, ["deviceId", "credential"]);
  rateLimit_("global:revoke", 20, 60);
  assertId_(r.deviceId);
  const device = device_(r.deviceId);
  if (!constantTimeEqual_(sha256_(r.credential), String(device.credentialHash))) {
    throw new BridgeError_("authentication_failed");
  }
  const sheet = devicesSheet_();
  sheet.getRange(device.row, headerIndex_(sheet, "status")).setValue("revoked");
  sheet.getRange(device.row, headerIndex_(sheet, "revokedAt")).setValue(Date.now());
  return json_({ ok: true });
}

function capabilityFor_(role, namespace) {
  const notifications = namespace + ".notifications";
  const commands = namespace + ".commands";
  const acks = namespace + ".acks";
  if (role === "android") return JSON.stringify({
    [notifications]: ["publish"],
    [commands]: ["subscribe"],
    [acks]: ["publish", "subscribe"]
  });
  if (role === "pwa") return JSON.stringify({
    // Limit this browser to push subscribe on its own notification channel.
    // The server API key must have push-subscribe in its maximum capabilities.
    [notifications]: ["subscribe", "push-subscribe"],
    [commands]: ["publish"],
    [acks]: ["publish", "subscribe"]
  });
  throw new BridgeError_("invalid_role");
}

function requestAblyToken_(clientId, capability) {
  const apiKey = requiredProperty_("ABLY_API_KEY");
  const split = apiKey.split(":");
  if (split.length !== 2 || !split[0] || !split[1]) throw new BridgeError_("server_misconfigured");
  const keyName = split[0];
  const keySecret = split[1];
  let response;
  try {
    response = UrlFetchApp.fetch(
      "https://rest.ably.io/keys/" + encodeURIComponent(keyName) + "/requestToken",
      {
        method: "post",
        contentType: "application/json",
        headers: { Authorization: "Basic " + Utilities.base64Encode(keyName + ":" + keySecret) },
        payload: JSON.stringify({
          keyName,
          clientId,
          ttl: TOKEN_TTL_MS,
          capability
        }),
        muteHttpExceptions: true
      }
    );
  } catch (error) {
    // Do not log provider URLs, credentials, response bodies, or tokens.
    console.error("ably_token_transport_error", String(error && error.name || "Error"));
    throw new BridgeError_("ably_transport_error");
  }

  const status = response.getResponseCode();
  if (status !== 201 && status !== 200) {
    console.error("ably_token_error", status);
    // Preserve the upstream HTTP status without returning its raw body.
    throw new BridgeError_("ably_http_" + status);
  }

  let body;
  try {
    body = JSON.parse(response.getContentText());
  } catch (_error) {
    console.error("ably_token_invalid_response");
    throw new BridgeError_("ably_invalid_response");
  }
  if (!body || typeof body.token !== "string" || !body.token ||
      !Number.isFinite(Number(body.expires)) || Number(body.expires) <= Date.now()) {
    console.error("ably_token_invalid_response");
    throw new BridgeError_("ably_invalid_response");
  }
  return body;
}

function upsertDevice_(deviceId, role, credentialHash, namespace) {
  const sheet = devicesSheet_();
  const row = findRow_(sheet, "deviceId", deviceId);
  const valuesByHeader = {
    deviceId,
    role,
    credentialHash,
    namespace,
    status: "active",
    pairedAt: Date.now(),
    revokedAt: ""
  };

  if (!row) {
    const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    if (!Object.keys(valuesByHeader).every((header) => headers.includes(header))) {
      throw new BridgeError_("schema_error");
    }
    sheet.appendRow(headers.map((header) =>
      Object.prototype.hasOwnProperty.call(valuesByHeader, header) ? valuesByHeader[header] : ""
    ));
    return;
  }

  Object.keys(valuesByHeader).forEach((header) => {
    sheet.getRange(row, headerIndex_(sheet, header)).setValue(valuesByHeader[header]);
  });
}

function device_(deviceId) {
  const sheet = devicesSheet_();
  const row = findRow_(sheet, "deviceId", deviceId);
  if (!row) throw new BridgeError_("device_not_found");
  const result = rowToObject_(sheet, row);
  result.row = row;
  return result;
}

function pairingSheet_() {
  return sheet_("Pairing", [
    "pairingId", "androidDeviceId", "codeHash", "approvalSecretHash",
    "androidCredentialHash", "pwaDeviceId", "pwaCredentialHash", "namespace",
    "status", "expiresAt", "usedAt", "createdAt"
  ]);
}

function devicesSheet_() {
  return sheet_("Devices", [
    "deviceId", "role", "credentialHash", "namespace", "status", "pairedAt", "revokedAt"
  ]);
}

function sheet_(name, headers) {
  const ss = SpreadsheetApp.openById(requiredProperty_("SPREADSHEET_ID"));
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }

  // Repair a newly-created but still empty sheet, and reject a damaged schema
  // with a clear error rather than failing later on a zero-width range.
  if (sheet.getLastRow() === 0 || sheet.getLastColumn() === 0) {
    sheet.clear();
    sheet.appendRow(headers);
    return sheet;
  }

  const existingHeaders = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  if (new Set(existingHeaders).size !== existingHeaders.length ||
      !headers.every((header) => existingHeaders.includes(header))) {
    throw new BridgeError_("schema_error");
  }
  return sheet;
}

function findRow_(sheet, header, value) {
  const col = headerIndex_(sheet, header);
  if (sheet.getLastRow() < 2) return 0;
  const values = sheet.getRange(2, col, sheet.getLastRow() - 1, 1).getValues();
  const index = values.findIndex((row) => String(row[0]) === String(value));
  return index < 0 ? 0 : index + 2;
}

function rowToObject_(sheet, row) {
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const values = sheet.getRange(row, 1, 1, headers.length).getValues()[0];
  return Object.fromEntries(headers.map((header, index) => [header, values[index]]));
}

function headerIndex_(sheet, header) {
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const index = headers.indexOf(header);
  if (index < 0) throw new BridgeError_("schema_error");
  return index + 1;
}

function expirePairings_(sheet, now) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return;

  const lastColumn = sheet.getLastColumn();
  const headers = sheet.getRange(1, 1, 1, lastColumn).getValues()[0];
  const statusIndex = headers.indexOf("status");
  const expiresIndex = headers.indexOf("expiresAt");
  const createdIndex = headers.indexOf("createdAt");
  const usedIndex = headers.indexOf("usedAt");
  if ([statusIndex, expiresIndex, createdIndex, usedIndex].some((index) => index < 0)) {
    throw new BridgeError_("schema_error");
  }

  // Read the sheet once instead of issuing two getRange calls per row.
  const rows = sheet.getRange(2, 1, lastRow - 1, lastColumn).getValues();
  const statusValues = [];
  const staleRows = [];
  const cutoff = now - PAIRING_HISTORY_RETENTION_MS;

  rows.forEach((values, index) => {
    let status = String(values[statusIndex] || "");
    const expiresAt = Number(values[expiresIndex]) || 0;
    if (status !== "approved" && status !== "expired" && expiresAt < now) {
      status = "expired";
    }
    statusValues.push([status]);

    const referenceTime = status === "approved"
      ? (Number(values[usedIndex]) || Number(values[createdIndex]) || 0)
      : (Number(values[createdIndex]) || 0);
    if ((status === "expired" || status === "approved") && referenceTime < cutoff) {
      staleRows.push(index + 2);
    }
  });

  sheet.getRange(2, statusIndex + 1, statusValues.length, 1).setValues(statusValues);

  // Delete old history in contiguous blocks, starting from the bottom so row
  // offsets remain valid. The Devices sheet preserves active pairing records.
  const groups = [];
  staleRows.sort((a, b) => b - a).forEach((row) => {
    const last = groups[groups.length - 1];
    if (last && row === last.start - 1) {
      last.start = row;
      last.count += 1;
    } else {
      groups.push({ start: row, count: 1 });
    }
  });
  groups.forEach((group) => sheet.deleteRows(group.start, group.count));
}

function rateLimit_(key, limit, seconds) {
  // Pairing create/request run inside doPost's script lock.
  // Token issuance uses a cache-based best-effort limit without blocking the Ably request.
  const cache = CacheService.getScriptCache();
  const count = Number(cache.get(key) || "0") + 1;
  if (count > limit) throw new BridgeError_("rate_limited");
  cache.put(key, String(count), seconds);
}

function withLock_(callback) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) throw new BridgeError_("busy");
  try {
    return callback();
  } finally {
    lock.releaseLock();
  }
}

function sha256_(value) {
  return Utilities.base64Encode(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value, Utilities.Charset.UTF_8)
  );
}

function assertHash_(value) {
  // SHA-256 in standard Base64 has exactly 44 characters and one trailing '='.
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]{43}=$/.test(value)) {
    throw new BridgeError_("invalid_hash");
  }
}

function constantTimeEqual_(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index++) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

function requireStrings_(object, names) {
  names.forEach((name) => {
    if (typeof object[name] !== "string" || !object[name]) throw new BridgeError_("invalid_request");
  });
}

function assertPairingId_(value) {
  // New IDs are 11 URL-safe characters (8 random bytes). Accept legacy longer IDs
  // already issued by older app versions so an in-flight 10-minute pairing can finish.
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{8,128}$/.test(value)) {
    throw new BridgeError_("invalid_pairing_id");
  }
}

function assertId_(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(value)) {
    throw new BridgeError_("invalid_identifier");
  }
}

function requiredProperty_(name) {
  const value = PropertiesService.getScriptProperties().getProperty(name);
  if (!value) throw new BridgeError_("server_misconfigured");
  return value;
}

function json_(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(ContentService.MimeType.JSON);
}

function BridgeError_(code) {
  this.code = code;
  this.name = "BridgeError";
}
BridgeError_.prototype = Object.create(Error.prototype);
