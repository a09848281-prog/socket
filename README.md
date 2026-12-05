# Android Notification Bridge

Android notifications can be delivered to one paired PWA and replied to through the notification's native reply action.

## Reliability-first baseline

This repository is intentionally structured around durable delivery:

- stable event IDs and receiver-side idempotency
- a durable Android outbox with ordered retries
- exponential backoff with jitter and retry limits
- acknowledgement-driven delivery and reconnect resynchronisation
- command/reply idempotency keys to prevent duplicate replies
- least-privilege, short-lived Ably tokens issued by GAS
- no secrets committed to the repository

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/RELIABILITY.md](docs/RELIABILITY.md), and [the GAS/Ably setup runbook](docs/SETUP_GAS_ABLY.md).

## Layout

- `android/` — Android notification listener and durable outbox foundation
- `pwa/` — encrypted local notification store and idempotent event consumer
- `gas/` — pairing and token-issuer design
- `docs/` — protocol, rollout, and test guidance

## Before running

1. Put the Ably API key and Spreadsheet ID only in GAS Script Properties.
2. Configure the deployed GAS URL in the Android build configuration and PWA runtime configuration.
3. Generate a different opaque device ID and channel namespace for every pairing.
4. Test the recovery cases in `docs/RELIABILITY.md` on real devices.

> This first commit is a secure, reliability-oriented foundation. Pairing approval, production Ably integration, and device-specific testing must be completed before release.
