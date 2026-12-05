export function parsePairingPayload(rawValue) {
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

  return {
    type: payload.type,
    version: payload.version,
    pairingId: payload.pairingId,
    code: payload.code
  };
}

// A creation/update may replace the latest visible notification only when its
// revision is strictly newer than both the visible item and its removal marker.
export function shouldApplyNotificationCreated(incomingRevision, latestRevision) {
  const incoming = Number(incomingRevision);
  const latest = Number(latestRevision) || 0;
  return Number.isFinite(incoming) && incoming > latest;
}

// A removal at the same revision is accepted for compatibility with legacy
// millisecond timestamps; newer clients emit strictly increasing revisions.
export function shouldApplyNotificationRemoved(incomingRevision, latestRevision) {
  const incoming = Number(incomingRevision);
  const latest = Number(latestRevision) || 0;
  return Number.isFinite(incoming) && incoming >= latest;
}
