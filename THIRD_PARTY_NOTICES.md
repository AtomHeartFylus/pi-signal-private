# pi-signal-private — external software and provenance

## This package

Copyright (c) 2026 **Filippo Milanoli Turlotte**. This package is licensed under the [MIT License](LICENSE). The license covers this package, not the external software listed below.

The Signal adapter is implemented against documented/public signal-cli interfaces. Its portable coordination core was reused from the author's separate local Pi-to-Pi prototype. No substantial implementation from a third-party Pi Signal/Telegram extension or signal-cli was incorporated. This provenance statement is scoped to the reviewed local sources, not a comprehensive legal or supply-chain audit.

## External requirements—not bundled

- **Pi** — [earendil-works/pi](https://github.com/earendil-works/pi), host peer API. The installed 1.10.0 host manifest declares MIT. Host modules are supplied by the user's existing Pi installation, not copied into this payload.
- **signal-cli 0.14.11** — [AsamK/signal-cli](https://github.com/AsamK/signal-cli/tree/v0.14.11). GitHub's pinned-release license metadata identifies `GPL-3.0`; see the actual [upstream LICENSE](https://github.com/AsamK/signal-cli/blob/v0.14.11/LICENSE) and release notices for authoritative terms. This package launches an independently supplied executable/JVM distribution over its documented process interface. It does not distribute its code, JARs, native libraries or authenticated data.
- **Java runtime** — manually supplied by the user. For example, [Eclipse Temurin](https://adoptium.net/) has its own distribution/component licenses and notices. No JRE is included, and this document does not assert one license for every compatible Java distribution.
- **Node.js** — supplied by the user under its own project/distribution licenses. No Node runtime is included.

External requirements retain their respective licenses and trademarks. Signal's service/client and signal-cli are distinct projects. This package is not an official Signal product, is not endorsed by those projects, and provides no additional Signal security guarantee. Obtain upstream code, binaries, integrity metadata and notices directly from their publishers.

Before a release, verify the actual distribution contents. Bundling third-party runtimes or copying upstream implementation would require a new provenance/license review; this notice does not authorize it.
