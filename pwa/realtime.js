export class RealtimeBridge {
  constructor({ endpoint, deviceId, credential, onEvent, onReplyResult, onState }) {
    this.endpoint = endpoint;
    this.deviceId = deviceId;
    this.credential = credential;
    this.onEvent = onEvent;
    this.onReplyResult = onReplyResult;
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
    this.client = new window.Ably.Realtime({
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
    });
    const connection = this.client.connection;
    connection.on((change) => this.onState?.(change.current));

    this.notifications = this.client.channels.get(namespace + ".notifications");
    this.commands = this.client.channels.get(namespace + ".commands");
    this.acks = this.client.channels.get(namespace + ".acks");

    this.notifications.subscribe((message) => {
      Promise.resolve(this.onEvent?.(message.data)).catch((error) => {
        this.onState?.("保存エラー: " + error.message);
      });
    });
    this.acks.subscribe((message) => {
      if (message.name === "reply.result") {
        this.onReplyResult?.(message.data);
      }
    });

    if (connection.state !== "connected") {
      await new Promise((resolve, reject) => {
        let settled = false;
        const finish = (error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          connection.off(onConnectionChange);
          if (error) reject(error);
          else resolve();
        };
        const onConnectionChange = (change) => {
          if (change.current === "connected") finish(null);
          else if (change.current === "failed") {
            finish(new Error(change.reason?.message || "Ably接続に失敗しました"));
          } else if (change.current === "closed") {
            finish(new Error("Ably接続が閉じられました"));
          }
        };
        const timeout = setTimeout(() => {
          finish(new Error("Ably接続が20秒以内に完了しませんでした。ネットワークとGAS設定を確認してください"));
        }, 20000);
        connection.on(onConnectionChange);
        if (connection.state === "connected") finish(null);
        else if (connection.state === "failed") {
          finish(new Error(connection.errorReason?.message || "Ably接続に失敗しました"));
        } else if (connection.state === "closed") {
          finish(new Error("Ably接続が閉じられました"));
        }
      });
    }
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
