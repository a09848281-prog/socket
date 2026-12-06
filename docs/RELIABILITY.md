# Reliability gate

Do not call a release stable until all scenarios below pass on physical Android hardware and the intended PWA browser.

| Scenario | Expected result |
|---|---|
| Network loss during notification publish | Sender retains the encrypted outbox record and retries; receiver deduplicates |
| App process kill with pending outbox | Pending records are replayed after service restart |
| Receiver restart before ACK | Sender retries; receiver deduplicates using independent receipts |
| 100 notifications in a burst | No main-thread blocking; revision checks prevent stale lifecycle events replacing newer state |
| Token expiry while connected | Token refresh completes or connection failure is surfaced for retry |
| Reconnect loop | Full-jitter backoff; scheduled outbox worker remains active after transient errors |
| Duplicate reply command | Only one native reply PendingIntent invocation |
| Notification removed before reply | Terminal notification_missing result, no crash |
| IndexedDB quota failure | UI remains usable and surfaces a non-sensitive error |
| PWA locked | Notification body is removed from the DOM and Ably connection stops |
| Duplicate pairing request after timeout | Same PWA identity receives idempotent pending_approval result |
| Duplicate Android approval after timeout | Same approved namespace is returned |
| Expired pairing | PWA removes pending ID and Android can create a new QR |
| QR scan failure | Camera closes and manual pairing remains available |
| GAS config updated | PWA fetches config.js with no-store and does not keep stale URL after a successful network fetch |

## Required telemetry

Record only operational, non-content metadata: connection state, event type, attempt count, byte estimate, outcome, and elapsed time. Never log notification text, sender names, reply text, tokens, pairing codes, or API keys.

## Defaults

- ACK timeout: 15 seconds
- retry schedule: full jitter from 1 second, capped at 60 seconds
- Android outbox maximum age: 7 days; beyond that record is retained as a failed outcome
- PWA visible notification history: newest 500 items and maximum 30 days
- PWA event receipt/tombstone deduplication retention: 30 days
- processed Android command ID retention: 7 days
- failed Android outbox record retention: 30 days
- reply TTL: 10 minutes

Passing static tests does not prove physical-device behavior, GAS deployment configuration, CORS operation, or third-party notification RemoteInput compatibility. Those checks remain required for a stable release.


## v1.6.0 release gate additions

- Android 13: start foreground service with notification permission granted and denied; stop from Activity; kill/restart process; verify START_STICKY and notification listener rebind.
- Android: validate Ably connected, disconnected, suspended, failed and closed reasons and token renewal; publish synthetic notification only while connected.
- PWA: open tab realtime delivery without notification permission; activate Web Push from a user gesture on iPad Home Screen app; confirm permission state, Ably device registration and channel subscription.
- PWA: close/force-quit web app and verify Web Push delivery; turn notifications off in iPad Settings and ensure the UI reports permission denied.
- Push: verify Ably dashboard Push rule matches bridge.<UUID>.notifications; current naming requires a * match expression, not bridge:*.
- Privacy: verify OS notification preview visibility when PWA is password-locked; Web Push must be disabled to avoid title/body in OS notifications.
- Verify notification payload schema in Ably push delivery logs. A push registration alone is not proof of channel subscription or push delivery.

 
## v1.7.0 communication regressions

- Ably Android publish success callback: only success marks initial Push publish attempted and schedules ACK timeout.
- Ably Android publish error callback: event is returned to the durable retry queue.
- Android notifications / ACK / commands channel state and error reason are visible independently.
- PWA repeated reconnect does not attach duplicate channel listeners.
- PWA namespace replacement closes old scoped realtime client.
- Web Push update uses a stable notificationKey tag; dismissal replaces sensitive content with a generic visible removal notice. Safari does not support silent Push.
- notificationclick focuses only a same-origin window inside the PWA service-worker scope.
- GAS pairing endpoints have global and per-identity rate limits; old pairing history is batched and pruned.
- PWA GAS requests terminate after 20 seconds with an explicit timeout error.

The tests for PWA connection wiring and Service Worker behavior run in CI. Android callback delivery, GAS concurrency, Ably push registration and physical iPad/Android notifications remain real-environment checks.
