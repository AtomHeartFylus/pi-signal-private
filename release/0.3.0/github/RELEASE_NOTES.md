# pi-signal-private 0.3.0

`0.3.0` is a non-prerelease on npm `latest`. It remains pre-1.0, without a 1.0 API stability guarantee. Runtime, configuration and protocol are unchanged from `0.3.0-alpha.1`.

Install the same pinned version on each node:

```text
pi install npm:pi-signal-private@0.3.0
```

On 21 December 2026, an operator in another session confirmed a Windows → macOS → Windows roundtrip on the npm `0.3.0-alpha.1` build, with correlated request and reply and status `done`. Three-node coverage was simulated. The `0.3.0` source passed 125 offline tests. Separately, the packaged artifact passed the actual Pi 1.10.0 loader and isolated package/install checks. No new live Signal exchange is claimed.

The attached tarball matches the independently packed/checker-verified artifact. SHA-256: `67075e0e8d8fba670b686ab7ccc666fa51acac54ddefd5d7d131dc31581ee2b2`. See [the release record](https://github.com/AtomHeartFylus/pi-signal-private/blob/v0.3.0/docs/RELEASE-0.3.0.md) for commands, integrity and evidence limits.

Only explicit asks and replies send application messages; there is no automatic forwarding, acknowledgement or retry. Signal synchronizes Note to Self to linked devices, so routing does not hide text from them. Incoming work is untrusted; each receiving Pi retains its own tools and disclosure policy. This is not a sandbox or security audit. For setup, migration and acceptance checks, see the [README](https://github.com/AtomHeartFylus/pi-signal-private/blob/v0.3.0/README.md).
