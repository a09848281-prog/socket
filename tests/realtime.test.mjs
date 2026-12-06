import test from "node:test";
import assert from "node:assert/strict";
import { RealtimeBridge } from "../pwa/realtime.js";

class FakeConnection {
  constructor(state = "connecting") {
    this.state = state;
    this.listeners = new Set();
  }
  on(listener) { this.listeners.add(listener); }
  off(listener) { this.listeners.delete(listener); }
  emit(current, reason = null) {
    this.state = current;
    for (const listener of [...this.listeners]) listener({ current, reason });
  }
}

class FakeChannel {
  constructor(name) { this.name = name; }
  on() {}
  async subscribe(listener) {
    FakeRealtime.subscribeCalls += 1;
    return FakeRealtime.subscribeBehavior(this.name, listener);
  }
  async publish() {}
  push = {
    subscribeDevice: async () => {},
    unsubscribeDevice: async () => {}
  };
}

class FakeRealtime {
  static instances = [];
  static subscribeCalls = 0;
  static subscribeBehavior = async () => {};
  static latestOptions = null;

  constructor(options) {
    FakeRealtime.latestOptions = options;
    this.connection = new FakeConnection("connecting");
    this.closed = false;
    this.push = { activate: async () => {}, deactivate: async () => {} };
    const channels = new Map();
    this.channels = {
      get: (name) => {
        if (!channels.has(name)) channels.set(name, new FakeChannel(name));
        return channels.get(name);
      }
    };
    FakeRealtime.instances.push(this);
  }

  close() { this.closed = true; }
}

function setupWindow() {
  FakeRealtime.instances = [];
  FakeRealtime.subscribeCalls = 0;
  FakeRealtime.subscribeBehavior = async () => {};
  FakeRealtime.latestOptions = null;
  globalThis.window = {
    Ably: { Realtime: FakeRealtime },
    location: { href: "https://example.test/socket/" }
  };
}

function makeBridge(onState = () => {}) {
  return new RealtimeBridge({
    endpoint: "https://example.invalid/exec",
    deviceId: "test-device",
    credential: "test-credential",
    onState
  });
}

test("connect resolves immediately when already connected", async () => {
  setupWindow();
  class ConnectedRealtime extends FakeRealtime {
    constructor(options) {
      super(options);
      this.connection.state = "connected";
    }
  }
  window.Ably.Realtime = ConnectedRealtime;
  const bridge = makeBridge();

  assert.equal(await bridge.connect("bridge.test", 10), true);
  assert.equal(ConnectedRealtime.instances[0].closed, false);
  assert.equal(FakeRealtime.subscribeCalls, 2);
  bridge.close();
});

test("local wait timeout keeps the Ably client alive for SDK reconnection", async () => {
  setupWindow();
  const states = [];
  const bridge = makeBridge((state) => states.push(state));

  assert.equal(await bridge.connect("bridge.test", 10), false);
  const client = FakeRealtime.instances[0];
  assert.equal(client.closed, false);
  assert.ok(states.some((state) => state.current === "connecting_timeout"));

  client.connection.emit("connected");
  assert.equal(client.closed, false);
  assert.ok(states.some((state) => state.current === "connected"));
  bridge.close();
});

test("retrying connect after timeout does not add duplicate listeners or subscriptions", async () => {
  setupWindow();
  const bridge = makeBridge();

  assert.equal(await bridge.connect("bridge.test", 5), false);
  const client = FakeRealtime.instances[0];
  assert.equal(FakeRealtime.subscribeCalls, 2);
  assert.equal(client.connection.listeners.size, 1);

  assert.equal(await bridge.connect("bridge.test", 5), false);
  assert.equal(FakeRealtime.instances.length, 1);
  assert.equal(FakeRealtime.subscribeCalls, 2);
  assert.equal(client.connection.listeners.size, 1);

  client.connection.emit("connected");
  assert.equal(client.closed, false);
  bridge.close();
});

test("automatic reconnect can complete after an initially disconnected state", async () => {
  setupWindow();
  const bridge = makeBridge();
  const attempt = bridge.connect("bridge.test", 100);
  setTimeout(() => FakeRealtime.instances[0].connection.emit("connected"), 5);

  assert.equal(await attempt, true);
  assert.equal(FakeRealtime.instances[0].closed, false);
  bridge.close();
});

test("channel attach errors are surfaced without closing Realtime", async () => {
  setupWindow();
  FakeRealtime.subscribeBehavior = async (name) => {
    if (name.endsWith(".notifications")) throw new Error("capability_denied");
  };
  const states = [];
  const bridge = makeBridge((state) => states.push(state));

  const attempt = bridge.connect("bridge.test", 100);
  setTimeout(() => FakeRealtime.instances[0].connection.emit("connected"), 5);
  assert.equal(await attempt, true);
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.ok(states.some((state) =>
    state.current === "notifications_attach_failed" &&
    state.reason.includes("capability_denied")
  ));
  assert.equal(FakeRealtime.instances[0].closed, false);
  bridge.close();
});

test("changing namespace closes the old scoped client and wires only the new channels", async () => {
  setupWindow();
  const bridge = makeBridge();

  assert.equal(await bridge.connect("bridge.old", 5), false);
  const oldClient = FakeRealtime.instances[0];
  assert.equal(FakeRealtime.subscribeCalls, 2);

  assert.equal(await bridge.connect("bridge.new", 5), false);
  assert.equal(oldClient.closed, true);
  assert.equal(FakeRealtime.instances.length, 2);
  assert.equal(FakeRealtime.subscribeCalls, 4);
  bridge.close();
});


function invokeAuthCallback() {
  return new Promise((resolve) => {
    const returned = FakeRealtime.latestOptions.authCallback({}, (error, details) => {
      resolve({ error, details, returned });
    });
  });
}

test("auth callback returns validated token details and identifies the paired client", async () => {
  setupWindow();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      ok: true,
      token: "short-lived-test-token",
      expires: Date.now() + 60_000,
      capability: "{\"bridge.test.notifications\":[\"subscribe\"]}"
    })
  });

  try {
    const bridge = makeBridge();
    await bridge.connect("bridge.test", 1);
    const result = await invokeAuthCallback();
    assert.equal(result.error, null);
    assert.equal(result.details.token, "short-lived-test-token");
    assert.equal(result.details.clientId, "test-device");
    assert.equal(result.returned, undefined);
    bridge.close();
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("auth callback reports the original GAS credential error instead of only Ably 40170", async () => {
  setupWindow();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ ok: false, code: "authentication_failed" })
  });
  const states = [];

  try {
    const bridge = makeBridge((state) => states.push(state));
    await bridge.connect("bridge.test", 1);
    const result = await invokeAuthCallback();
    assert.equal(result.error.message, "GAS_authentication_failed");
    assert.ok(states.some((state) =>
      state.current === "auth_callback_failed" &&
      state.code === "GAS_authentication_failed"
    ));
    bridge.close();
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("auth callback classifies browser network failures", async () => {
  setupWindow();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new TypeError("Failed to fetch"); };
  const states = [];

  try {
    const bridge = makeBridge((state) => states.push(state));
    await bridge.connect("bridge.test", 1);
    const result = await invokeAuthCallback();
    assert.equal(result.error.message, "GAS_NETWORK_ERROR");
    assert.ok(states.some((state) => state.code === "GAS_NETWORK_ERROR"));
    bridge.close();
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Ably auth callback timeout allows the full GAS request budget plus margin", async () => {
  setupWindow();
  const bridge = makeBridge();
  assert.equal(await bridge.connect("bridge.test", 1), false);
  assert.equal(FakeRealtime.latestOptions.realtimeRequestTimeout, 25_000);
  bridge.close();
});
