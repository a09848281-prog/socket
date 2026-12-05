# Reliability gate

Do not call a release stable until all scenarios below pass on physical Android hardware and the intended PWA browser.

| Scenario | Expected result |
|---|---|
| Network loss during notification publish | One visible notification after reconnection; no duplicate |
| App process kill with pending outbox | Pending records are replayed after service restart |
| Receiver restart before ACK | Sender retries; receiver deduplicates |
| 100 notifications in a burst | No main-thread blocking; ordering per notification is preserved |
| Token expiry while connected | Token refresh completes before expiry or reconnects safely |
| Reconnect loop | Full-jitter backoff; no tight retry loop |
| Duplicate reply command | Only one native reply PendingIntent invocation |
| Notification removed before reply | Terminal `notification_missing` result, no crash |
| IndexedDB quota failure | UI stays usable; surface a non-sensitive error |
| PWA locked | No notification body rendered or copied |

## Required telemetry

Record only operational, non-content metadata: connection state, event type, attempt count, byte estimate, outcome, and elapsed time. Never log notification text, sender names, reply text, tokens, pairing codes, or API keys.

## Defaults

- ACK timeout: 15 seconds
- retry schedule: full jitter from 1 second, capped at 60 seconds
- delivery retry budget: 10 attempts, then explicit failed state
- processed-ID retention: 7 days or until a compacted snapshot supersedes it
- reply TTL: 10 minutes
