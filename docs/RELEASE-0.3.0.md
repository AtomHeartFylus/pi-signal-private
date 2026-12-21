# Release record: 0.3.0

## Scope and evidence

`0.3.0` is a non-prerelease intended for npm `latest`, not a 1.0 API stability guarantee. Runtime, configuration and protocol are unchanged from `0.3.0-alpha.1`. Publication is not established by this record.

On 21 December 2026, an operator in another session confirmed a Windows → macOS → Windows roundtrip on the npm `0.3.0-alpha.1` build: request and reply were correlated and the reply had status `done`. This is attributed operator evidence, not a direct observation by the release-documentation author. It does not validate the new `0.3.0` artifact. Three-node coverage was simulated, not a live three-node exchange.

Separately, the release team directly checked Windows installation, the Pi 1.10.0 loader, registry integrity and the 20-file payload, and v3 configuration offline for the alpha build. Those checks do not transfer artifact identity or validation to a new tarball.

## Boundaries

Only explicit asks and replies send application messages. Signal synchronizes Note to Self to linked devices; routing does not conceal text from them. Incoming requests and replies are untrusted; no automatic forwarding, acknowledgement or retry is authorized. A receiving Pi retains its own tools and disclosure policy. This is not a sandbox or security audit. Never publish transcripts, identifiers, actual aliases, device pins, private configuration, personal paths or organizational content as release evidence.

## Release validation

Local validation completed on 21 December 2026 using Node 24.18.0 and Pi 1.10.0. No authenticated Signal profile was opened and no live Signal message was sent by these checks.

| Check | Command / action | Observed result |
| --- | --- | --- |
| Source tests | `node --test` | 125 passed, 0 failed/cancelled/skipped/todo; exit 0. |
| Pi loader | `node scripts/check-loader.mjs --host "<installed-Pi-root>"` | Exit 0; one extension, three stopped tools; no configuration created, model calls or transport starts. |
| Offline package and installed loader | `node scripts/check-package.mjs --host "<installed-Pi-root>" --npm-cli "<existing-npm-cli.js>"` | Exit 0 and final `complete` record. All 20 source/extracted payload files matched; isolated install/list, settings discovery and startup confirmation declined before native launch. |
| Release tarball | `npm pack --offline --ignore-scripts --pack-destination "<release-directory>"` | Exit 0; exact 20-file allowlist, version `0.3.0`, tag configuration `latest`; SHA-256 matched the package checker's separately packed artifact. |
| Publication dry run | `npm publish "<verified-tarball>" --tag latest --dry-run --ignore-scripts` | Exit 0 in an isolated offline environment. This is not publication or authentication proof. |
| Runtime comparison | Compare the 11 runtime files with the integrity-verified registry alpha | Identical after CRLF/LF normalization. Checkout line endings differ in all 11 files, so byte identity with the alpha is not claimed. |

Verified artifact: `pi-signal-private-0.3.0.tgz`

- SHA-256: `67075e0e8d8fba670b686ab7ccc666fa51acac54ddefd5d7d131dc31581ee2b2`
- SHA-512 integrity: `sha512-NAM1FSThV0mt2XzvLhb12cq1UnGhN+VM7BtEhd6Z9ZReoLQ72XIQg1OASdWNil4m7LhCqo+VRX8xyLynmB72lg==`

This source-time record establishes local artifact checks, not later remote publication. After authorized publication, verify the registry version, `latest` tag and downloaded artifact integrity, and the GitHub tag/release assets against these digests.

A live acceptance check on the new artifact, if undertaken, remains a separate human-authorized step using synthetic text and approved endpoints. The recorded live roundtrip concerns the alpha runtime; it is not expanded into a security audit or live three-node claim.
