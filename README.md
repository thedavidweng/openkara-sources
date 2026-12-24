# openkara-sources

Signed Streaming Source plugin packages for [OpenKara](https://github.com/thedavidweng/OpenKara),
plus the release pipeline that publishes them.

## Layout

- `packages/netease/` - the NetEase Cloud Music source (manifest, worker, LICENSE, NOTICE) for Node runtime hosts (OpenKara 0.17/0.18).
- `packages/netease-quickjs/` - protocol-2 port for the embedded QuickJS (`openkara-js`) engine in OpenKara 0.19+.
- `packages/qqmusic-quickjs/` - QQ Music source for the embedded QuickJS (`openkara-js`) engine in OpenKara 0.19+.
- `packages/bilibili-quickjs/` - Bilibili source for the embedded QuickJS (`openkara-js`) engine in OpenKara 0.19+.
- `packages/kugou-quickjs/` - KuGou Music source with word-timed lyrics for the embedded QuickJS (`openkara-js`) engine in OpenKara 0.21+.
- `packages/karafun-quickjs/` - KaraFun subscription source (protocol 2.5) with separate vocal stems, duet lyrics and offline songs for OpenKara 0.29+. OpenKara 0.21 to 0.28 gets version 1.1.0.
- `registry.json` - the Source Registry (format_version 1) document for OpenKara 0.19+.
- `scripts/verify-registry.mjs` - validates `registry.json` format and release archives.
- `scripts/verify-downloads.mjs` - downloads every archive in `registry.json` and checks its size and integrity. A daily workflow runs it.
- `scripts/build-package.mjs` - stages a package, runs `npm ci --omit=dev --ignore-scripts`, writes a
  reproducible `.tar.gz` plus a `.meta.json` (size, sha256) and a third-party license inventory.
- `scripts/build-index.mjs` - merges the new release into the previously published index and signs it.
- `scripts/verify-index.mjs` - verifies a signed index (file or URL) against the embedded public keys.
- `scripts/lib/` - tar writer/reader, a re-implementation of the host's structural rules, signing.
- `data/source-runtime.json` - the pinned Node runtime per platform (copied from OpenKara's
  `packaging/source-runtime.json`; update both together).
- `data/revocations.json` - versions to list as revoked in the next index, per source id.
- `test/` - `node --test` suites (worker over real stdio with the upstream API mocked, archive, index).

## Source Registry (OpenKara 0.19+)

OpenKara 0.19+ hosts install protocol-2 packages from a Source Registry JSON document (format_version 1).
OpenKara includes the official registry by default. Its URL is:

```
https://raw.githubusercontent.com/thedavidweng/openkara-sources/main/registry.json
```

In **Preferences → Online Sources → Streaming Sources**, open **Discover** to review and install packages such as `org.openkara.netease-quickjs`. If a source is off after installation, turn it on in **Installed**.

## KaraFun (`packages/karafun-quickjs`)

`org.openkara.karafun-quickjs` is a protocol-2.5 source for OpenKara 0.29 and later. OpenKara 0.21 to 0.28 keeps version 1.1.0, which has no offline songs. It runs in the embedded `openkara-js` sandbox and connects directly to KaraFun. It does not use or require the KaraFun desktop app.

Install and enable **KaraFun** from the official registry, open it in the OpenKara catalog, and choose **Sign in**. Scan the QR code and approve the connection in a browser signed in to the KaraFun account. The source restores the verified session after an OpenKara restart.

An active KaraFun subscription is required for full-length playback. The source refuses restricted tracks and trial clips instead of presenting them as full songs. Signed-in users can search the catalog and browse KaraFun favorites, their own setlists, charts, curated playlists, genres, and songs similar to a given one. They can add or remove KaraFun favorites; setlists are read-only.

KaraFun songs play through **Online Preview**, not Streaming Import. The source declares no `import` capability, so playback does not create library songs or playlists. Subscribers can keep songs offline: OpenKara stores them encrypted, for the signed-in account only, within the number of songs and the period of the KaraFun plan, and reports offline plays to KaraFun. It supplies word-timed TTML lyrics, duet singer metadata, backing-vocal markup, and the accompaniment, lead-vocal, and backing-vocal channels available on each track.

OpenKara shows level and mute controls only for the channels present. Its **Sound controls** also provide pitch adjustment from -6 to +6 semitones and tempo adjustment from 0.50x to 1.50x. Lyrics and transport use the same song clock during pitch, tempo, and seek changes.

## Trust model (OpenKara 0.17/0.18)

OpenKara downloads `source-index.json` from
`https://github.com/thedavidweng/openkara-sources/releases/latest/download/source-index.json`.
The file is an envelope `{key_id, payload, signature}`: `payload` is the base64 index JSON and
`signature` an Ed25519 signature over its decoded bytes. The host trusts only the public keys compiled
into it (current `0374d430d3cf1aa6`, next `71a135edb0fedcf0`; `key_id` is the first 8 bytes of the
SHA-256 of the raw public key), so GitHub, the CDN and this repository are not trusted: a package or
runtime is only installed if its size and sha256 match a signed index entry.

- The private keys exist only as the repository secrets
  `OPENKARA_SOURCE_SIGNING_CURRENT_PRIVATE_KEY` and `OPENKARA_SOURCE_SIGNING_NEXT_PRIVATE_KEY`
  (PKCS8, PEM or base64 DER). Scripts never print them.
- Every release carries the complete index (all releases of all sources, the revocation list and the
  Node runtime pin) and the newest release is marked "latest", so the stable URL always serves the
  newest index. The host refuses an index whose generation is older than one it has seen.
- Published versions are immutable: republishing a version with different bytes fails.
- Key rotation: sign with `--key-slot next` once a host release trusting it is out.

## Releasing

QuickJS packages (`packages/*-quickjs`):

1. Bump the version in `manifest.json`, `package.json` and `package-lock.json`. Any change to the packed files needs a new version.
2. Run `npm run pack` in the package and add the printed size and integrity to `registry.json`. CI rebuilds the archive and compares it.
3. Merge to `main`, then immediately run `git tag <source>-quickjs-v<version> && git push origin <source>-quickjs-v<version>`. OpenKara cannot install the version until this release exists.

NetEase package for OpenKara 0.17/0.18 (`packages/netease`):

1. Bump the version in `packages/netease/manifest.json` and `package.json`.
2. Merge to `main` with CI green.
3. `git tag netease-v<version> && git push origin netease-v<version>`.

The release workflow runs the tests, builds the archive, builds and signs the index, creates the
GitHub Release with `openkara-source-netease-<version>.tar.gz` and `source-index.json`, and verifies
the published index.

## Development

The NetEase dependency lock overrides `basic-ftp` to 6.2.6 for its directory parser
security fixes and `node-forge` to 1.4.4, which rejects extra nested DigestAlgorithm
elements (CVE-2026-85393) and rejects multi-prime RSA private keys instead of
reading them as two-prime keys (CVE-2026-140099). The real archive test checks a
valid signature and the malformed nested structure in the installed package. Drop
each override once the upstream dependency resolves to a fixed version on its own.

Node 24 is required (`node --test` suites run offline except the real-archive test, which runs
`npm ci`; set `OPENKARA_SKIP_NETWORK_TESTS=1` to skip it).

```
npm test
node scripts/build-package.mjs
```

## License

AGPL-3.0-only; see `LICENSE` and `packages/netease/NOTICE`.
