import test from "node:test";
import assert from "node:assert/strict";
import { RealtimeBridge } from "../pwa/realtime.js";

class FakeConnection {
  constructor(state = "connecting") {
    this.state = state;
    this.listeners = new Set();
  }

  on(listener) {
    this.listeners.add(listener);
  }

  off(listener) {
    this.listeners.delete(listener);
  }

  emit(current) {
    this.state = current;
    for (const listener of [...this.listeners]) listener({ current, reason: null });
  }
}

class FakeRealtime {
  static lastInstance = null;
  static subscribeBehavior = async () => {};

  constructor() {
    this.connection = new FakeConnection("connecting");
    this.closed = false;
    this.push = {
      activate: async () => {},
      deactivate: async () => {}
    };
    this.channels = {
      get: () => ({
        on: () => {},
        subscribe: async (...args) => FakeRealtime.subscribeBehavior(...args),
        publish: async () => {},
        push: {
          subscribeDevice: async () => {},
          unsubscribeDevice: async () => {}
        }
      })
    };
    FakeRealtime.lastInstance = this;
  }

  close() {
    this.closed = true;
  }
}

function setupWindow() {
  globalThis.window = { Ably: { Realtime: FakeRealtime } };
}

test("Ably connect resolves immediately when already connected", async () => {
  setupWindow();
  FakeRealtime.prototype.__unused = undefined;
  const bridge = new RealtimeBridge({
    endpoint: "https://example.invalid/exec",
    deviceId: "test-device",
    credential: "test-credential"
  });
  const original = FakeRealtime;
  class ConnectedRealtime extends original {
    constructor() {
      super();
      this.connection.state = "connected";
    }
  }
  window.Ably.Realtime = ConnectedRealtime;
  assert.equal(await bridge.connect("bridge.test", 10), true);
  assert.equal(ConnectedRealtime.lastInstance.closed, false);
  bridge.close();
});

test("local connect wait timeout does not close the Ably client", async () => {
  setupWindow();
  const bridge = new RealtimeBridge({
    endpoint: "https://example.invalid/exec",
    deviceId: "test-device",
    credential: "test-credential"
  });
  const states = [];
  bridge.onState = (state) => states.push(state);

  const connected = await bridge.connect("bridge.test", 10);

  assert.equal(connected, false);
  const client = FakeRealtime.lastInstance;
  assert.equal(client.closed, false);
  assert.ok(states.some((state) => state.current === "connecting_timeout"));

  // The listener must remain active so SDK recovery can report success later.
  client.connection.emit("connected");
  assert.equal(client.closed, false);
  assert.ok(states.some((state) => state.current === "connected"));
  bridge.close();
});

test("Ably automatic reconnect can complete after an initially disconnected state", async () => {
  setupWindow();
  const bridge = new RealtimeBridge({
    endpoint: "https://example.invalid/exec",
    deviceId: "test-device",
    credential: "test-credential"
  });
  const attempt = bridge.connect("bridge.test", 100);
  setTimeout(() => FakeRealtime.lastInstance.connection.emit("connected"), 5);

  assert.equal(await attempt, true);
  assert.equal(FakeRealtime.lastInstance.closed, false);
  bridge.close();
});


test("channel attach errors are reported and do not close the Realtime client", async () => {
  setupWindow();
  FakeRealtime.subscribeBehavior = async () => {
    throw new Error("capability_denied");
  };
  const bridge = new RealtimeBridge({
    endpoint: "https://example.invalid/exec",
    deviceId: "test-device",
    credential: "test-credential"
  });
  const states = [];
  bridge.onState = (state) => states.push(state);

  const attempt = bridge.connect("bridge.test", 100);
  setTimeout(() => FakeRealtime.lastInstance.connection.emit("connected"), 5);
  assert.equal(await attempt, true);

  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(states.some((state) =>
    state.current === "notifications_attach_failed" &&
    state.reason.includes("capability_denied")
  ));
  assert.equal(FakeRealtime.lastInstance.closed, false);
  bridge.close();
  FakeRealtime.subscribeBehavior = async () => {};
});
