/**
 * Security boundary for the bridge.
 * Store ABLY_API_KEY and SPREADSHEET_ID only in Script Properties.
 * This skeleton fails closed until pairing verification and token signing are implemented.
 */
function doPost(e) {
  try {
    const request = JSON.parse(e.postData && e.postData.contents || "{}");
    if (!request.action || typeof request.action !== "string") return json_({ ok: false, code: "invalid_request" }, 400);
    if (request.action === "health") return json_({ ok: true, service: "notification-bridge" });
    // Add each action only after validating the paired device, nonce, expiry, and rate limit.
    return json_({ ok: false, code: "not_implemented" }, 501);
  } catch (error) {
    console.error("bridge_request_error", String(error));
    return json_({ ok: false, code: "bad_request" }, 400);
  }
}

function json_(payload, status) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}
