export class RealtimeBridge {
  constructor({ endpoint, deviceId, credential, onEvent, onReplyResult, onState }) {
    this.endpoint = endpoint;
    this.deviceId = deviceId;
    this.credential = credential;
    this.onEvent = onEvent;
    this.onReplyResult = onReplyResult;
    this.onState = onState;
    this.client = null;
    this.notifications = null;
    this.commands = null;
    this.acks = null;
    this.wiredNamespace = null;
  }

  async request(payload) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch(this.endpoint, {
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
      if (!result.ok) throw new Error("GAS_" + (result.code || "REQUEST_FAILED"));
      return result;
    } catch (error) {
      if (error?.name === "AbortError") throw new Error("GAS_TIMEOUT_20S");
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  async token() {
    return this.request({
      action: "token.issue",
      deviceId: this.deviceId,
      credential: this.credential
    });
  }

  async connect(namespace, timeoutMs = 45000) {
    if (!window.Ably?.Realtime) throw new Error("ABLY_SDK_NOT_LOADED");
    if (this.client && this.wiredNamespace && this.wiredNamespace !== namespace) this.close();
    if (!this.client) {
      const options = {
        authCallback: async (_params, callback) => {
          try {
            const details = await this.token();
            callback(null, {
              token: details.token,
              expires: details.expires,
              capability: details.capability,
              clientId: this.deviceId
            });
          } catch (error) {
            callback(error, null);
          }
        }
      };
      if (window.AblyPushPlugin) {
        options.plugins = { Push: window.AblyPushPlugin };
        options.pushServiceWorkerUrl = new URL("./sw.js", window.location.href).pathname;
      }
      this.client = new window.Ably.Realtime(options);
    }

    if (this.wiredNamespace !== namespace) {
      const connection = this.client.connection;
      connection.on((change) => {
        const reason = change.reason?.message || change.reason?.code || "";
        this.onState?.({
          current: String(change.current),
          reason: reason ? String(reason) : ""
        });
      });
  
      this.notifications = this.client.channels.get(namespace + ".notifications");
      this.commands = this.client.channels.get(namespace + ".commands");
      this.acks = this.client.channels.get(namespace + ".acks");
  
      const watchChannel = (label, channel) => {
        channel.on((change) => {
          const reason = change.reason?.message || change.reason?.code || "";
          this.onState?.({
            current: label + "_" + String(change.current),
            reason: reason ? String(reason) : ""
          });
        });
      };
      watchChannel("notifications", this.notifications);
      watchChannel("acks", this.acks);
  
      // In Ably JS SDK v2, subscribe() returns a Promise for the channel attach.
      // Observe every promise: an attach/capability failure must never become an
      // unhandled rejection or be confused with the Realtime connection state.
      const observeSubscription = (label, channel, listener) => {
        try {
          Promise.resolve(channel.subscribe(listener)).then(() => {
            this.onState?.({ current: label + "_attached", reason: "" });
          }).catch((error) => {
            this.onState?.({
              current: label + "_attach_failed",
              reason: error?.message || String(error)
            });
          });
        } catch (error) {
          this.onState?.({
            current: label + "_attach_failed",
            reason: error?.message || String(error)
          });
        }
      };
  
      observeSubscription("notifications", this.notifications, (message) => {
        Promise.resolve(this.onEvent?.(message.data)).catch((error) => {
          this.onState?.({ current: "event_save_error", reason: error.message });
        });
      });
      observeSubscription("acks", this.acks, (message) => {
        if (message.name === "reply.result") this.onReplyResult?.(message.data);
      });
  
        this.wiredNamespace = namespace;
    }

    // Ably reconnects automatically from disconnected/suspended states.
    // A local timeout must not close the client and destroy that recovery path.
    return this.waitUntilConnected(timeoutMs);
  }

  async waitUntilConnected(timeoutMs = 45000) {
    const connection = this.client?.connection;
    if (!connection) throw new Error("ABLY_CLIENT_NOT_INITIALIZED");
    if (String(connection.state) === "connected") return true;

    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (result, error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        connection.off(onConnectionChange);
        if (error) reject(error);
        else resolve(result);
      };
      const onConnectionChange = (change) => {
        const state = String(change.current);
        if (state === "connected") finish(true);
        else if (state === "failed" || state === "closed") {
          const reason = change.reason?.message || change.reason?.code || state;
          finish(false, new Error("ABLY_" + state.toUpperCase() + ": " + reason));
        }
      };
      const timeout = setTimeout(() => {
        this.onState?.({
          current: "connecting_timeout",
          reason: "45秒経過。Ablyクライアントを閉じず、自動再接続を継続します"
        });
        finish(false);
      }, timeoutMs);
      connection.on(onConnectionChange);
      if (String(connection.state) === "connected") finish(true);
      else if (String(connection.state) === "failed" || String(connection.state) === "closed") {
        finish(false, new Error("ABLY_" + String(connection.state).toUpperCase()));
      }
    });
  }

  assertPushReady() {
    if (!this.client?.push || !this.notifications) {
      throw new Error("ABLY_PUSH_PLUGIN_NOT_READY");
    }
    if (!window.AblyPushPlugin) throw new Error("ABLY_PUSH_PLUGIN_NOT_LOADED");
    if (String(this.client.connection.state).toLowerCase() !== "connected") {
      throw new Error("ABLY_NOT_CONNECTED: 先にPWAの再接続を完了してください");
    }
  }

  async activatePush() {
    this.assertPushReady();
    // app.js requests Notification permission directly from the user's tap.
    // Permission is already granted before Ably performs async device hydration.
    await this.client.push.activate();
    await this.notifications.push.subscribeDevice();
  }

  async deactivatePush() {
    if (!this.client?.push || !this.notifications) {
      throw new Error("ABLY_PUSH_PLUGIN_NOT_READY");
    }
    await this.notifications.push.unsubscribeDevice();
    await this.client.push.deactivate();
  }

  async acknowledge(eventId) {
    if (!this.acks) return;
    await this.acks.publish("notification.ack", { eventId });
  }

  async reply(command) {
    if (!this.commands) throw new Error("ABLY_CHANNEL_NOT_READY");
    await this.commands.publish("reply.requested", command);
  }

  close() {
    this.client?.close();
    this.client = null;
    this.notifications = null;
    this.commands = null;
    this.acks = null;
    this.wiredNamespace = null;
  }
}
