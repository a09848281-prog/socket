export class RealtimeBridge {
  constructor({ endpoint, deviceId, credential, onEvent, onState }) {
    this.endpoint = endpoint;
    this.deviceId = deviceId;
    this.credential = credential;
    this.onEvent = onEvent;
    this.onState = onState;
  }

  async request(payload) {
    const response = await fetch(this.endpoint, {
      method: "POST",
      redirect: "follow",
      credentials: "omit",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload)
    });
    if (!response.ok) throw new Error("GAS request failed: HTTP " + response.status);
    const result = await response.json();
    if (!result.ok) throw new Error(result.code || "gas_request_failed");
    return result;
  }

  async token() {
    return this.request({
      action: "token.issue",
      deviceId: this.deviceId,
      credential: this.credential
    });
  }

  async connect(namespace) {
    if (!window.Ably?.Realtime) throw new Error("Ably SDKが読み込めません");
    this.namespace = namespace;
    this.client = new window.Ably.Realtime({
      clientId: this.deviceId,
      authCallback: async (_params, callback) => {
        try {
          const tokenDetails = await this.token();
          callback(null, {
            token: tokenDetails.token,
            expires: tokenDetails.expires,
            capability: tokenDetails.capability,
            clientId: this.deviceId
          });
        } catch (error) {
          callback(error, null);
        }
      }
    });
    this.client.connection.on((change) => this.onState?.(change.current));

    this.notifications = this.client.channels.get(namespace + ".notifications");
    this.commands = this.client.channels.get(namespace + ".commands");
    this.acks = this.client.channels.get(namespace + ".acks");

    this.notifications.subscribe((message) => {
      Promise.resolve(this.onEvent?.(message.data)).catch((error) => {
        this.onState?.("保存エラー: " + error.message);
      });
    });
  }

  async acknowledge(eventId) {
    if (!this.acks) return;
    await this.acks.publish("notification.ack", { eventId });
  }

  async reply(command) {
    if (!this.commands) throw new Error("not_connected");
    await this.commands.publish("reply.requested", command);
  }

  close() {
    this.client?.close();
    this.client = null;
    this.notifications = null;
    this.commands = null;
    this.acks = null;
  }
}
