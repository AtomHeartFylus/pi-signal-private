# Explicit Signal coordination protocol

**0.3.0-alpha.1** uses **outer Signal revision 4**, **inner envelope revision 1** and **local configuration revision 3**. These versions serve different boundaries. Older wrappers and configurations are unsupported; there is no automatic migration, compatibility fallback or direct-data-message mode. See the [manual v2 migration](../README.md#manual-migration-from-v2).

## Transport and routing

A human configures a unique local node alias and a nonempty map of authorized peer aliases to human-verified numeric device pins. All nodes are linked to one Signal account. Aliases match `^[a-z][a-z0-9_-]{0,31}$`, excluding `constructor`, `prototype` and `__proto__`, and must be globally unique and consistent. Pins are positive and unique across the local node and its peers. Aliases are routing labels, not levels of local authority. The model may select only a configured peer alias; it cannot select an account or device.

Each application message is Signal Note to Self text containing exactly:

```json
{"v":4,"from":"desktop","to":"laptop","payload":{"v":1,"kind":"ask","id":"12345678-1234-4234-8234-123456789abc","created_at":1800000000000,"expires_at":1800000600000,"text":"Example only; these timestamps are not live work."}}
```

The example is static, not a request to send it. The outer object has exactly `v`, `from`, `to` and `payload`. Unknown/missing keys, same/unknown/wrong aliases or target, malformed JSON and outer messages above **18,432 UTF-8 bytes** are rejected. Parsing uses one JSON parser and a canonical serialization before inner validation; duplicate textual member names are not separately rejected, so this is not a claim of a duplicate-key-aware parser.

The pre-model receive filter requires the expected manual subscription (integer ID zero is valid), the sole discovered local account, its ACI/agreeing optional number, an own-account Note to Self destination, the exact local target alias and an authorized sender alias bound to that peer's actual Signal `sourceDevice`. Device names and deprecated display fields do not authenticate anything.

Only signal-cli 0.14.11 **`syncMessage.sentMessage` transcripts with unwrapped sent-message fields** are supported. Direct `dataMessage`, simultaneous direct/edit/other bodies, groups, attachments, stories, reactions, quotes and other nontext content are not enabled. Unknown producer fields fail closed. Boolean presence metadata such as `hasProfileKey` is not key material and is never forwarded; actual profile-key updates are rejected. Do not broaden acceptance to obtain a live success.

## Inner strict v1 envelopes

An ask has exactly:

```text
v, kind, id, created_at, expires_at, text
```

A reply has exactly:

```text
v, kind, id, created_at, expires_at, reply_to, status, text
```

- `v: 1`; `kind: ask|reply`; valid RFC-shaped UUIDs, case-insensitive for correlation/replay.
- Integer Unix epoch milliseconds; expiry must be in the future, after creation, at most **10 minutes** after creation. Creation may be at most **30 seconds** ahead of local time.
- Nonempty text, at most **2,000 UTF-16 units**; serialized inner JSON at most **16,384 UTF-8 bytes**.
- Reply status exactly `done`, `blocked` or `needs_input`; `reply_to` must match an outstanding local ask, the authenticated peer must match the intended peer, and reply expiry must not exceed its capability.
- The responder sets `expires_at` to the earlier of the original request expiry and its own `created_at + 600000`. This keeps the reply within ten minutes even when the requester's clock is ahead. It never extends the original deadline. The receiver still checks both limits and the 30-second future-time bound.
- A request permits one explicit reply. Duplicate, unknown, expired and already consumed capabilities are rejected. Local validation happens before consumption; a potentially submitted send consumes the capability even if its outcome is uncertain.

## Lifecycle and persistence

At most **32 originated and 32 received asks** per run, bounded outstanding queues and at most **4,096** unexpired metadata replay claims. Replay/ownership files belong only to the fixed sibling `<canonical-profile>.pi-signal-state`; selecting another config cannot reset that namespace. UUID replay claims are global to the receiving profile, not per peer. IDs accepted in the current run stay reserved in memory until stop, even after expiry, so a delayed reply cannot be redirected by rebinding a request ID. The ledger contains UUIDs/expiries, not message content. Do not erase unexpired claims/live locks to force startup.

Start binds the exact persistent local Pi session ID and file after local TUI approval. Session shutdown, start/switch/fork/tree navigation invalidate the binding and capabilities. Accepted inbound work is a visibly untrusted custom follow-up (`signal-inbound`, `triggerTurn: true`, `deliverAs: followUp`) in that same session. SDK enqueue acceptance is not execution proof.

Explicit model calls `signal_ask({text, to?})` and `signal_reply(request_id, status, text)` are the only application sends. `to` is required unless exactly one peer is configured; replies are automatically routed by request ID to the authenticated sender. `/signal peers` and `signal_peers()` list configured peer aliases only while running, not presence. RPC methods/arguments are fixed; send uses only `noteToSelf: true` and the wrapped message. No model-selected account, Signal recipient, device, profile, session or CLI method. No multiuser broker, heartbeat, broadcast, automatic application ACK, reply-to-reply, assistant/history/file/tool-output forwarding or automatic retry.

Positive native send acceptance is not delivery or completion. Timeouts, cancellation, mixed/malformed results and closure after submission can be uncertain. Stop cannot recall remote messages or already queued work. Ownership is retained until actual native child closure; a requested cancellation deadline is not proof of death.
