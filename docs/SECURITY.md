# Trust and privacy boundaries

This is an experimental, explicit text bridge—not an official Signal client, a sandbox, an enterprise approval, a data-loss-prevention system or a guarantee about model behavior.

## What is enforced before model delivery

The 0.3.0-alpha.1 bridge binds the sole local Signal account and human-pinned peer devices; checks the own-account Note to Self destination, exact local target alias, authorized sender alias bound to its actual source device, supported sent-sync transcript shape, strict payload schema, time/correlation/replay and capacity before model delivery. Pending replies must also match the intended peer; UUID replay claims are global to the receiving profile. Unknown/nontext/group/direct-message forms fail closed. Native account identifiers, raw SDK frames/errors and unrelated messages are not emitted to Pi. Only finite allowlisted diagnostic categories are exposed.

A linked-device label is only a human setup hint. The human must verify every device and explicitly pin real numeric IDs. The model may select a configured peer alias for an ask, but cannot select an account, Signal recipient, device, session or profile through the exposed tools. Replies route to the authenticated sender by request ID. Peer lists show configuration, not presence. Configuration paths and all authenticated stores remain outside the package.

## Limits shared across peers

- A reply is pinned to the original sender. A **new ask** is a separate action: text from one peer could influence the model to ask another configured peer. There is no automatic forwarding, but the bridge does not enforce a per-turn destination or require a second human confirmation. The original request does not authorize that disclosure. Restrict each node's peer list and apply local policy before sending.
- All peers share the limit of 32 received asks per run. One peer can exhaust it, even if all its requests have already been answered. There is no per-peer reservation.
- The first accepted use of a UUID reserves it across senders. A linked device that can see a synchronized request and is also authorized by the destination could submit a copy under its **own** alias first. The destination would see that device as the sender, route any reply to it and reject the later duplicate. A UUID is not proof of authorship. Check the displayed sender before replying.

## What remains the user's responsibility

- Linking is **whole-account access**, not access solely to the coordination chat. Other linked clients and the phone may see synchronized messages; aliases and routing do not add privacy from synchronized linked devices. Choose an appropriate account and remove devices through Signal's supported human workflow when needed; this package does not manage accounts.
- A receiving Pi retains its own tools. Incoming text is marked untrusted and cannot grant local authority, but labels are not a technical sandbox. Existing project policy, corporate/provider terms and disclosure decisions remain authoritative.
- Explicit output can still contain inappropriate data if selected by a human/model. Minimize each request/reply; never automatically export history, reasoning, files, credentials or tool output.
- Private HOME/temp/environment/ACL checks and the three-TTY helper guard are **not OS isolation**. An instrumented console or a process with equivalent OS access can observe data. Filesystem metadata preflights have check-to-use races; hostile filesystem/host compromise is not solved.
- Java, signal-cli, Pi, Node and the operating system are external trusted components. Keep the compatible runtime maintained and obtain/verify it manually; no bundled runtime or automatic updater is provided. Signal E2E does not prevent endpoint compromise.
- A stopped extension may already have queued local work or sent a remote message. Start/stop cannot undo those effects. A positive API acknowledgement/exit is not end-to-end execution proof.

## Conservative failure handling

Cold loading registers capabilities only. Explicit local start approval binds an existing persistent session, and session changes invalidate it. Stop owns the native process until confirmed close. Failed termination retains uncertainty/lock ownership and blocks unsafe restart; no detached/unreferenced client or loose-PID kill is used to fake completion.

Potentially submitted sends consume their one-use capability even if cancelled or failed. There is no automatic retry/restoration. Replay/lock metadata is bounded and content-free; never delete active locks or unexpired claims to force a successful test. A fresh-empty-profile smoke must never fall back to an authenticated profile.

## Sharing and reports

The runtime tarball allowlist excludes account data, private configuration, runtimes, logs, internal pilot/evidence and developer tests/checkers. That allowlist protects the npm artifact only: it is **not** a Git/public-repository privacy gate. Any future source publication requires a separate complete staged-file review.

Do not submit raw frames, phone numbers, account/device labels, private paths, QR/link URIs, PINs, auth stores or full native stderr in an issue/model conversation. Reproduce with synthetic data where possible; include package/host/runtime versions and finite stage/reason codes. No public security-contact URL is invented before hosting is selected.
