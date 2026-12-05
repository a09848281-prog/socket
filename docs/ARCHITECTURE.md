# Reliability architecture

## Delivery contract

The bridge provides **at-least-once transport** and **exactly-once effects**.

Every message has an immutable `eventId` (UUID), `type`, `createdAt`, `sequence`, and `payload`. The sender preserves an event until an acknowledgement for the same ID is durably recorded. A receiver writes its processed-ID record atomically with the visible state change, then acknowledges. Repeated delivery is therefore harmless.

## Channels

For every pairing, derive an opaque, random namespace:

- `bridge.<namespace>.notifications`: Android → PWA notification lifecycle events
- `bridge.<namespace>.commands`: PWA → Android reply requests
- `bridge.<namespace>.acks`: acknowledgement messages
- `bridge.<namespace>.sync`: bounded resynchronisation requests and snapshots

Tokens must be device-specific, short lived, and scoped to only the actions and channels required by that device.

## Recovery state machine

1. Persist the outgoing record before attempting transport.
2. Publish the record with its original `eventId`.
3. Retry only after acknowledgement timeout or an explicit transport failure.
4. Back off exponentially with full jitter, cap delay at 60 seconds, and keep a finite retry budget.
5. On reconnect, exchange high-water marks and replay only unacknowledged records.
6. If a replay gap cannot be repaired, issue a compact snapshot with a new `eventId`.

## Reply safety

A reply request contains `commandId`, notification key, reply text, and expiry. Android atomically marks the command as `processing` before invoking its PendingIntent. Duplicate requests return the stored terminal result; they never invoke RemoteInput twice.

## Ordering

Ordering is only guaranteed per notification key. Consumers compare `revision` (or event sequence) and ignore stale update/remove events. Global ordering must never be assumed across WebSocket reconnects.
