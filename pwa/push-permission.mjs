/**
 * Start the browser permission request synchronously from the user's click handler.
 * Ably's Push.activate() performs asynchronous device hydration before it asks for
 * permission, which can lose iPadOS' transient user activation. Request permission
 * first here, then let Ably complete its normal device/channel registration.
 */
export function activatePushFromGesture({ notificationApi, activate }) {
  if (!notificationApi || typeof notificationApi.requestPermission !== "function") {
    throw new Error("このブラウザーでは通知許可を要求できません");
  }
  if (typeof activate !== "function") {
    throw new TypeError("Push activation callback is required");
  }

  // This call must remain before Promise chaining / any await.
  const permissionRequest = notificationApi.requestPermission();
  return Promise.resolve(permissionRequest).then(async (permission) => {
    if (permission === "denied") {
      throw new Error("通知の許可が拒否されています。iPadの設定でこのWebアプリの通知を許可してから再試行してください");
    }
    if (permission !== "granted") {
      throw new Error("通知許可が選択されませんでした。もう一度ボタンを押して「許可」を選んでください");
    }
    await activate();
  });
}
