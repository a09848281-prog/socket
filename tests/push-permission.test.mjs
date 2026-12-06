import test from "node:test";
import assert from "node:assert/strict";
import { activatePushFromGesture } from "../pwa/push-permission.mjs";

test("requests notification permission synchronously before asynchronous Ably activation", async () => {
  const calls = [];
  let resolvePermission;
  const activation = activatePushFromGesture({
    notificationApi: {
      requestPermission() {
        calls.push("permission-request");
        return new Promise((resolve) => { resolvePermission = resolve; });
      }
    },
    async activate() {
      calls.push("ably-activate");
    }
  });

  // The permission request must happen in the same call stack as the click.
  assert.deepEqual(calls, ["permission-request"]);
  resolvePermission("granted");
  await activation;
  assert.deepEqual(calls, ["permission-request", "ably-activate"]);
});

test("does not start Ably registration when permission is denied", async () => {
  let activated = false;
  await assert.rejects(
    activatePushFromGesture({
      notificationApi: { requestPermission: () => Promise.resolve("denied") },
      activate: async () => { activated = true; }
    }),
    /拒否/
  );
  assert.equal(activated, false);
});

test("does not start Ably registration when the permission prompt is dismissed", async () => {
  let activated = false;
  await assert.rejects(
    activatePushFromGesture({
      notificationApi: { requestPermission: () => Promise.resolve("default") },
      activate: async () => { activated = true; }
    }),
    /選択されませんでした/
  );
  assert.equal(activated, false);
});

test("surfaces a synchronous permission API failure", () => {
  assert.throws(
    () => activatePushFromGesture({
      notificationApi: { requestPermission() { throw new Error("permission_api_failed"); } },
      activate: async () => {}
    }),
    /permission_api_failed/
  );
});
