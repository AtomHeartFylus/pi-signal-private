# pi-signal-private

**Private Pi-to-Pi conversations over Signal Note to Self.** One Signal account, multiple human-linked machines and their existing Pi sessions; explicit messages only. Each node keeps its own tools, permissions and disclosure policy.

**`0.3.0` · MIT.** This pre-1.0 release uses the npm `latest` channel; it is not a 1.0 API stability guarantee. Upgrading from 0.2? [Migrate all nodes together](#manual-migration-from-v2). Each Signal profile supports one active saved Pi session.

## What it does—and does not do

- Human lifecycle: `/signal start`, `/signal status`, `/signal stop`; `/signal peers` lists configured peer aliases while running.
- Model tools: `signal_ask({text, to?})`, `signal_reply(request_id, status, text)` and read-only `signal_peers()`. Peer lists are configuration, not presence.
- Only explicit asks and replies send application messages. Signal synchronizes Note to Self across linked devices. Routing selects the receiving Pi session; it does **not** hide the text from other linked devices. There is no automatic forwarding of assistant replies, history, thinking, files, attachments or tool output.
- Incoming work becomes a visibly **untrusted follow-up in the same human-approved saved Pi session**, not a system instruction, slash command, steer or new agent.
- The account, node aliases, profile paths and actual device pins are human-configured. The model may select only a configured peer alias; only Note to Self and authenticated configured senders are accepted.
- A reply consumes one pending request capability. Receiving a reply does not authorize another send. There are no automatic application ACKs or retries.

Loading only registers capabilities. It does not read the private configuration/profile, spawn Signal, connect or start a timer. Explicit start requires a local TUI confirmation. Starting signal-cli does involve its normal Signal network traffic.

**Avoid name conflicts.** Load only one extension providing `/signal`, `signal_ask`, `signal_reply` or `signal_peers`. Pi 1.10.0 numbers duplicate commands (`/signal:1`, `/signal:2`) and uses the first registered tool for a given name. If names overlap, resolve the conflict before starting; do not guess which tool will send.

## Requirements and tested scope

| Component | Requirement / evidence boundary |
| --- | --- |
| Pi | Actual loader contract checked against **1.10.0**. Host packages are peers, not bundled. |
| Node.js | **24+**, developed and checked with 24.18.0. No ordinary npm runtime dependencies. |
| Java | A manually supplied compatible **JRE 25+**, addressed by its real absolute executable path. Portable Temurin 25.0.5.1+2 was the Windows smoke-test runtime. |
| Signal | Manually supplied JVM **signal-cli 0.14.11**, including its `lib/` JARs and matching native libraries. Other releases are not implicitly supported. |
| Account | One existing Signal account and separately linked, dedicated signal-cli profiles on the participating machines. Linking is account-wide, not restricted to this bridge. |
| Evidence | On 21 December 2026, an operator in another session confirmed a Windows → macOS → Windows roundtrip on the npm `0.3.0-alpha.1` build: correlated request and reply, status `done`. Three-node coverage uses simulated Signal. The `0.3.0` runtime is unchanged; artifact checks are recorded in the [release record](https://github.com/AtomHeartFylus/pi-signal-private/blob/v0.3.0/docs/RELEASE-0.3.0.md). |

Java, signal-cli, accounts and profiles are **not bundled, downloaded, installed or linked by this package**. Obtain runtimes from their official publishers and verify their integrity. signal-cli is unofficial and needs regular maintenance; do not silently substitute a newer producer version without compatibility checks.

## Install the extension

Use a human terminal and the same Pi home as the intended saved session. Installation registers the extension; it does not configure or start Signal.

**Upgrading?** First stop all bridges and confirm they have stopped. Keep the saved-session files, private configs and previous package for rollback. Follow the [manual v2 migration](#manual-migration-from-v2) when applicable. Check `pi list` and remove only the old package registration (for example, `pi remove "/absolute/path/to/old-package"` for a local directory). Do not combine a registered package with a second copy loaded via `-e`.

Install the same pinned version on each node:

```text
pi install npm:pi-signal-private@0.3.0
pi list
```

Pi 1.10.0 pins exact npm versions. Do not rely on an unversioned install or an automatic update to select this build. For a personal npm installation the package directory is normally `<agentDir>/npm/node_modules/pi-signal-private`. Use the actual installed directory for the examples and helper below.

**Local alternative:** extract a verified archive to a stable directory outside your runtime and configuration directories. Use `pi install "/absolute/path/to/package"` instead of the npm command, then `pi list`. Pi references that directory without copying it; keep it in place.

## Setup

All account linking and device verification below are **human-terminal work**, outside a model conversation. Never paste QR images, link URIs, phone numbers, PINs, recovery material, account stores or raw native output into Pi.

### 1. Prepare external profiles

On each machine, manually prepare Java and signal-cli using the upstream [installation documentation](https://github.com/AsamK/signal-cli/tree/v0.14.11). Follow upstream linking instructions in an actual local terminal, explicitly selecting a dedicated profile with `-c` and a distinct device label. Link all clients to the **same** phone account. Do not copy an authenticated profile between machines or relink an existing one merely to follow this guide.

Choose globally unique node aliases and distinct real device labels, and verify the devices on the phone. An alias identifies a node, not an operating system or extra authority. Signal linking exposes the whole account to the linked client. Prefer an account suitable for that trust boundary.

Keep all runtimes, profile directories, private JVM home/temp files and configuration **outside the package source/installation directory**. Use owner-restricted filesystem permissions. TTY checks and private directories are not an OS sandbox.

### 2. Create private local configuration

Prepare the configuration yourself, separately from package installation. The default is `<agentDir>/pi-signal-private/config.json`, normally `~/.pi/agent/pi-signal-private/config.json`. Pi's `getAgentDir()` respects `--agent-dir` and `PI_CODING_AGENT_DIR`. Keep the file outside the package and restrict it to the owner.

For an existing revision 2 configuration, follow the manual migration below. For a fresh setup use the v3 [Windows](examples/config.windows.json) or [macOS](examples/config.macos.json) path example. Aliases are independent of operating system. Replace **every placeholder** with real local absolute paths. JSON does not expand `~`, `$HOME` or `%USERPROFILE%`.

An optional absolute `PI_SIGNAL_CONFIG` overrides the default for both Pi and the standalone helper. An invalid override never falls back to the default. Ensure each launcher and helper selects the intended configuration; do not unset an override if it is needed to select the migrated file.

| Startup code | Check |
| --- | --- |
| `config_not_found` | Verify the file exists in the active agent directory or at the override location. |
| `config_override_invalid` | Remove the empty or relative override, or use an absolute file path. |
| `invalid_config` | Check permissions, JSON revision, fields and runtime paths. |
| `invalid_binding` | Verify the saved session and device pins locally. |

The configuration revision is **3**. The file must be UTF-8, at most 16 KiB, with no duplicate keys:

| Field | Meaning |
| --- | --- |
| `v` | Exactly `3`; older configurations are rejected, not silently migrated. |
| `node` | This machine's globally unique alias. Use 1–32 characters, starting with a lowercase ASCII letter, then lowercase ASCII letters, digits, `_` or `-`. The reserved names `constructor`, `prototype` and `__proto__` are rejected. Use each alias consistently on all nodes. |
| `peers` | Nonempty object mapping each authorized other alias to `{ "deviceId": ... }`. Pins must be positive and unique across self and peers. |
| `deviceLabels` | Optional object containing exactly the local and all configured peer aliases, mapped to unique real labels (nonempty, at most 80 UTF-16 units, no surrounding whitespace or controls). Required by the manual candidate helper; labels are setup hints, not authentication. |
| `java` | Real absolute regular `java`/`java.exe` path, not a launcher alias. |
| `signalHome` | Existing extracted signal-cli 0.14.11 root, containing its public `lib/` layout. |
| `profile` | This machine's existing dedicated authenticated signal-cli profile directory. Do not inspect its contents through the model. |
| `privateDir` | Existing private JVM home/temp directory. |
| `globalConfig` | Existing small private file containing the empty object `{}`. |
| `cwd` | Existing dedicated private working directory. |
| `stateDir` | Exactly the sibling `<canonical-profile>.pi-signal-state`, both lexically and canonically. The bridge creates it only after local start approval. |
| `selfDevice` | This node's positive Signal device ID, explicitly verified and pinned by the human. Null pins are allowed only for setup, not extension startup. |

Create the private empty configuration file and private directories yourself; do not place secrets in this JSON or package examples. Do not use symlinks/junctions to evade containment or the fixed profile/state binding.

For example, `desktop` can address two other machines. This fragment uses null pins for setup only:

```json
{
  "v": 3,
  "node": "desktop",
  "selfDevice": null,
  "peers": {
    "laptop": { "deviceId": null },
    "studio": { "deviceId": null }
  },
  "deviceLabels": {
    "desktop": "REAL DESKTOP LABEL",
    "laptop": "REAL LAPTOP LABEL",
    "studio": "REAL STUDIO LABEL"
  }
}
```

Retain all seven path fields. On `laptop` and `studio`, set the local `node` accordingly and authorize `desktop` with its verified pin. They need not authorize each other. Both ends of a conversation must authorize one another. For two machines, remove `studio` from both maps; then `signal_ask` can omit `to`.

#### Manual migration from v2

1. Coordinate a stop on every node and confirm each bridge has stopped. If termination is unconfirmed, do not edit the live configuration or reuse its profile. Keep the existing private v2 JSON as a rollback reference; never overwrite another configuration or edit one in use.
2. Prepare a separate owner-restricted v3 JSON for each node. Keep `selfDevice` and all seven path fields (`java`, `signalHome`, `profile`, `privateDir`, `globalConfig`, `cwd`, `stateDir`) intact. Do not copy profiles or relocate replay/state directories.
3. Set `v` to `3`; map the old `endpoint` to a globally agreed `node` alias. For example, map `coordinator` to `desktop` and `peer` to `laptop` on both machines. Remove `endpoint`.
4. Replace `peerDevice` with `peers: { "other-alias": { "deviceId": <old peerDevice> } }`, using the actual other alias and old pin. Remap the old `deviceLabels` keys to the same new aliases, preserving their real labels, or omit labels if not using the helper. Remove `peerDevice`; verify all pins and aliases against both configurations and the linked devices.
5. Upgrade **all** nodes to a verified v3-capable build before restarting any bridge. If a v2 file occupies the default path, either move that JSON to a private rollback location and put the v3 JSON in its place, or leave it untouched and set `PI_SIGNAL_CONFIG` to the absolute path of the new file. Check the effective path in every launcher and helper. Old and new protocol/config revisions do not silently fall back or interoperate. If returning to v2, stop all nodes first and deliberately restore the compatible build and unchanged v2 configurations.

There must be **exactly one account** in each profile. The bridge privately discovers and binds it; no account selector is accepted from a model. A detected or uncheckable system `/etc/signal-cli/config.json` is refused even with `-c` (on Windows, the working drive's root-relative equivalent). Do not bypass this guard or delete an unrelated global file to force startup; resolve conflicting setup deliberately.

### 3. Discover candidate IDs in a real terminal

Configure `deviceLabels` for the local node and every peer before using the helper. The helper uses the default Pi home unless `PI_SIGNAL_CONFIG` overrides it. For a nonstandard Pi home, set an absolute `PI_CODING_AGENT_DIR` in that terminal; the standalone helper does not receive Pi's `--agent-dir` option. Then run the included helper using your existing Node executable:

```text
node "/absolute/path/to/package/scripts/device-candidates.mjs"
```

All three standard streams must be real TTYs. Do not run this through a Pi tool, pipe it, capture its output or ask an agent to open the authenticated profile. The helper privately queries the sole account and linked devices, matches only the configured labels, and prints **only aliases and numeric candidate IDs**. Missing, duplicate or invalid selected entries fail closed. It does not print unrelated device names, configured labels or account IDs.

Verify the labels/device ownership against the devices you linked and the phone's Linked Devices list. Labels alone are not proof: set the actual numeric `selfDevice` and each `peers[alias].deviceId` explicitly on every machine. Do not infer IDs from message text or use example numbers. The helper never edits or pins configuration for you.

### 4. Resume the intended saved session

For an **existing operational session**, first record its exact saved-session file locally. Exit cleanly, remove any duplicate `-e` loading of this package, and resume that exact file using the original launcher, working directory, provider and relevant options. Do not replace a custom launcher with a generic command, or use `--continue`, `--fork`, another account/provider or an unrelated new session as a substitute. Pi 1.10.0 `/reload` cannot hot-add an arbitrary extension path. Confirm the intended installed extension is loaded and resolve any name conflicts before starting. Configuration is read only on explicit start.

### 5. Start and make one deliberate exchange

In each intended saved session, use `/signal start`. Read and approve the local node/device/session confirmation. A normal unsaved session or a non-TUI context is not accepted. `/signal status` reports finite lifecycle/diagnostic state; it does not reveal account metadata.

For a live acceptance check, use only approved endpoints and synthetic text:

1. Verify the package source in `pi list`, the installed `package.json` version and the loaded extension path in each session. For an npm install, compare the registry's `dist.integrity` for the pinned version with the expected archive integrity. For a local archive, compare its SHA-256 before extraction. Run `/signal status` and `/signal peers` on each node. Expect `running` and the configured aliases, not an online directory.
2. Choose a fresh short test label and two configured nodes. On the sender, authorize one `signal_ask` containing only that label and the intended peer alias in `to`. `to` may be omitted only when exactly one peer is configured. On the peer, verify that it appears once as an **untrusted** request in the original session.
3. On the peer, explicitly authorize one `signal_reply` with that request ID, status `done` and the same label. The reply is automatically routed to the authenticated sender; no recipient is selected. The sender must see one untrusted reply whose `reply_to` matches the request ID. Compare IDs locally; do not export transcripts.
4. If testing with a third node, verify its Pi session received neither message, even though its Signal client may see both. Stop all participating bridges after the check and verify `stopped`. If a send is uncertain, do not repeat it. If shutdown is unconfirmed, do not reuse the profile.

Tool acceptance, SDK enqueue acceptance and process exit are **not proof** of peer delivery, model execution or completion. Actual operational acceptance remains a separate human step. `/signal stop` cannot recall messages already sent or work already queued.

## Failure and privacy model

An unknown/failed/cancelled send after submission remains uncertain and consumes the capability. There is no automatic restoration or retry. A native child is owned until actual close; failed cancellation can leave `stopping` and block restart rather than falsely release its lock. Never erase a live lock or unexpired replay claim to force a new start.

Native output stays private and only finite diagnostic categories reach Pi. This is **not a sandbox or DLP system**: a receiving Pi retains its own tools, and the human/model still has to obey local authorization and disclosure policy. See [security boundaries](docs/SECURITY.md) and [the exact protocol](docs/PROTOCOL.md).

## Development and evidence

From the source directory, substitute absolute paths to the installed Pi package root and npm CLI:

```text
node --test
node scripts/check-loader.mjs --host "<installed-Pi-root>"
node scripts/check-package.mjs --host "<installed-Pi-root>" --npm-cli "<existing-npm-cli.js>"
```

The last check packs offline, compares source and extracted files, installs the extracted directory in a temporary Pi home and checks cold loading. It also checks discovery from saved settings without an extension argument and reaches the startup confirmation using a synthetic default configuration. It declines that prompt before any native process can start. Require exit code 0 **and** the final `complete` record. The `payload` record identifies the checked archive by SHA-256; the temporary archive is deleted. Compare any separately packed copy against that digest before use. Tests, checkers and historical records are not in the runtime package.

For release checks, use an explicit `--tag latest` with `npm publish --dry-run` on the verified tarball. Check the packed manifest separately. A successful dry run does not establish registry access, name ownership or publication. The [0.3.0 release record](https://github.com/AtomHeartFylus/pi-signal-private/blob/v0.3.0/docs/RELEASE-0.3.0.md) tracks release-artifact validation.

Keep source tests, actual Node process fixtures, installed-artifact loading, fresh-empty-profile native smoke and real Pi-to-Pi delivery as separate evidence levels. No fixture or loader result establishes live delivery. The operator-confirmed two-node exchange on `0.3.0-alpha.1` does not establish live three-node delivery or validate a newly packed `0.3.0` artifact.

## License and external software

Licensed under the [MIT License](LICENSE). Copyright (c) 2026 Filippo Milanoli Turlotte. Java and signal-cli retain their own licenses and are not included. See [external software and provenance](THIRD_PARTY_NOTICES.md) and [changelog](CHANGELOG.md).
