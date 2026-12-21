# pi-signal-private changelog

## [0.3.0] — 2026-12-21

Non-prerelease version for npm `latest`; pre-1.0, not a 1.0 API stability guarantee. Runtime, configuration and protocol are unchanged from `0.3.0-alpha.1`. Release-artifact validation and publication are tracked separately and are not implied by this entry.

On 21 December 2026, an operator in another session confirmed a Windows → macOS → Windows roundtrip on the npm `0.3.0-alpha.1` build, with correlated request and reply and status `done`. Three-node coverage remains simulated; this observation does not validate a new `0.3.0` artifact or establish live three-node delivery.

## [0.3.0-alpha.1] — npm alpha candidate

At the time of the candidate, the target channel was `alpha`, not `latest`, and live exchange on this build had not yet been verified. The later operator-confirmed roundtrip is recorded above. The three-node test uses a simulated Signal transport.

### Fixed

- A fast reply could fail validation if the requester's clock was ahead, including in the two-node 0.2.0-alpha.1 build. The responder now caps expiry at ten minutes from local creation without extending the request deadline. The wire format, receive limits and one-use send policy are unchanged.
- The bridge now rejects invalid peer aliases even when called independently of the configuration loader.

### Changed

- Removed the npm publication block and documented installation of the exact alpha with Pi. Installing the extension does not start Signal or migrate profiles.
- Renamed the path examples to `config.windows.json` and `config.macos.json` to avoid implying fixed roles. Clarified v2 migration and the limits shared across peers.

## [0.3.0-alpha.0] — Unreleased

Private MIT alpha; not published or installed. A previous two-node file-loaded exchange and stop were user-confirmed on Windows and macOS, with exact versions unknown. No new multinode live test is claimed.

### Changed

- **Breaking:** configuration v3 replaces endpoint roles with a local `node` alias and nonempty `peers` device-pin map; optional `deviceLabels` cover the local node and all peers and are required for candidate discovery. See the [manual v2 migration](README.md#manual-migration-from-v2). No automatic migration or fallback.
- **Breaking:** Signal wrapper v4 routes exact `from` and `to` aliases; inner envelope v1 remains unchanged. The receiver checks the local target and sender alias against the pinned source device before model delivery. Replay remains global per receiving profile; pending replies also match the intended peer.
- `signal_ask({text, to?})` selects a configured peer, with `to` optional only for one peer. Replies remain one-use and automatically routed to the authenticated sender. `/signal peers` and `signal_peers()` list configured peer aliases only while running, not presence.
- The receive filter rejects unexpected fields in the JSON-RPC notification, its `params` and its `result`. A change in the producer's output can prevent delivery. At that alpha.0 stage, live notification compatibility with signal-cli 0.14.11 remained to be confirmed.
- No multiuser broker, heartbeat, broadcast or automatic forwarding. Signal synchronization still exposes messages to linked devices.

## [0.2.0-alpha.1] — Unreleased

Private, unpublished MIT alpha. A later two-node file-loaded exchange and stop were user-confirmed, but the exact versions used are unknown.

### Changed

- Use persistent installation from a stable extracted local directory with `pi install`, rather than temporary `-e` loading as the primary workflow. Installation does not start the bridge.
- Default configuration to `<agentDir>/pi-signal-private/config.json`; an optional absolute `PI_SIGNAL_CONFIG` overrides it without fallback on error. The standalone helper uses absolute `PI_CODING_AGENT_DIR` for a nonstandard Pi home.
- Configuration preparation and any one-time copy of existing revision 2 JSON remain human tasks. No automatic migration, profile copying or runtime/state relocation.

## [0.2.0-alpha.0] — Unreleased

Experimental local build. The npm tag is configured as `alpha`, not `latest`. Publication remains disabled pending operational acceptance.

### Changed

- Licensed the package under the [MIT License](LICENSE) and included the license text in the archive.
- Retained `/signal`, `signal_ask` and `signal_reply` for this alpha. Do not load other extensions with these names in the same session.
- Fixed a silent no-op when the package checker was launched through a directory alias. Its payload report now includes the SHA-256 of the entire archive for comparisons between endpoints.
- Adopted `pi-signal-private` as the package and project-directory identity, emphasizing private conversations between Pi sessions rather than a chatbot interface. Existing command/tool/config/replay identifiers remain unchanged.
- Generic human-configured `coordinator`/`peer` endpoints and device label pair, without model-selectable recipients or automatic response export.
- **Breaking:** exact configuration revision **2** and Signal wrapper revision **3**. Legacy configuration v1, wrapper v2 and the `company` role are rejected; there is no silent migration or fallback. Strict inner v1 is unchanged.
- Human-only candidate discovery accepts the configured pair, rejects ambiguous/invalid matches and displays only fixed roles plus candidate IDs. Labels still do not authenticate a peer.
- Explicit runtime package file allowlist, generic external configuration examples, protocol/security/setup documentation and external software notices. Historical pilot/evidence/test files are not runtime payload.
- Offline packed-artifact/isolated-install/cold-loader verification is a distinct check, not a live two-session claim.

### Preserved

Explicit local start, same saved session, untrusted follow-ups, sole own account, pinned actual peer device, Note to Self only, strict filtering, consume-before-send uncertainty, bounded replay/capacity and confirmed-child-close ownership. No runtime installer, account operation or global settings/provider change.

## [0.1.0] — Private development pilot

Implemented the bridge and locally checked its source, composed fake-native Node process path, actual Pi 1.10.0 loader and fresh-empty-profile Java/Signal initialization. Those checks did not establish operational Pi-to-Pi execution. Historical private records are preserved separately and do not verify the changed alpha artifact.
