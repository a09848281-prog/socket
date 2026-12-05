import test from "node:test";
import assert from "node:assert/strict";
import {
  parsePairingPayload,
  shouldApplyNotificationCreated,
  shouldApplyNotificationRemoved
} from "../pwa/protocol.mjs";

test("accepts an Android QR payload with the short 11-character ID", () => {
  const payload = parsePairingPayload(JSON.stringify({
    type: "notification-bridge-pairing",
    version: 1,
    pairingId: "Abc_123-xYz",
    code: "00004217"
  }));
  assert.equal(payload.pairingId, "Abc_123-xYz");
  assert.equal(payload.code, "00004217");
});

test("rejects malformed or foreign QR payloads", () => {
  const invalid = [
    "{",
    JSON.stringify({ type: "other", version: 1, pairingId: "Abc_123-xYz", code: "00004217" }),
    JSON.stringify({ type: "notification-bridge-pairing", version: 2, pairingId: "Abc_123-xYz", code: "00004217" }),
    JSON.stringify({ type: "notification-bridge-pairing", version: 1, pairingId: "short", code: "00004217" }),
    JSON.stringify({ type: "notification-bridge-pairing", version: 1, pairingId: "Abc_123-xYz", code: "4217" }),
    JSON.stringify({ type: "notification-bridge-pairing", version: 1, pairingId: "Abc_123-xYz", code: "00004A17" })
  ];
  for (const candidate of invalid) {
    assert.throws(() => parsePairingPayload(candidate));
  }
});

test("old notification updates cannot replace a newer visible revision", () => {
  assert.equal(shouldApplyNotificationCreated(101, 100), true);
  assert.equal(shouldApplyNotificationCreated(100, 100), false);
  assert.equal(shouldApplyNotificationCreated(99, 100), false);
});

test("a removal creates a tombstone that rejects stale creates", () => {
  const removalRevision = 200;
  assert.equal(shouldApplyNotificationCreated(199, removalRevision), false);
  assert.equal(shouldApplyNotificationCreated(201, removalRevision), true);
  assert.equal(shouldApplyNotificationRemoved(199, 200), false);
  assert.equal(shouldApplyNotificationRemoved(200, 200), true);
});

test("large or invalid revision values are ignored", () => {
  assert.equal(shouldApplyNotificationCreated(Number.NaN, 100), false);
  assert.equal(shouldApplyNotificationRemoved(Number.POSITIVE_INFINITY, 100), false);
});
