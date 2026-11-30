# KaraFun QuickJS source

Protocol 2.3 source for the `openkara-js` v1 sandbox. The source uses standalone
QR remote login. It does not use the KaraFun desktop application or its data.

```sh
npm ci
npm test
npm run bundle
npm run pack
```

The host stores credentials only after a verified `auth.poll` completion.
The package never writes credentials or challenges to its key-value store.
Paid consumer plans use `plan != "F"`, not the B2B `use_full_catalog` flag.
Only an unambiguous single-device conflict is retried automatically.

The source implements authentication, the signed XML client, search, track
details, favorites, and read-only Streaming Playlists. User setlists appear
before curated playlists. Song metadata is hydrated in batches and includes
artwork, key, year, and duet/version details. Restricted songs carry explicit
playback refusals. Cursors expire after 30 minutes and are bound to the method,
query or playlist, and signed-in user. Sign-out clears all cursors.

Media, lyrics, and registry distribution are separate implementation steps.

Tests use synthetic offline XML fixtures. They do not verify live account access.
See `SOURCES.md` for the public protocol reference.

For the real host sandbox test, run `npm run test:runtime:build`, then:

```sh
OPENKARA_TEST_SOURCE_MANIFEST="$PWD/manifest.json" \
OPENKARA_TEST_SOURCE_ENTRY="$PWD/dist/runtime-test.mjs" \
cargo test --manifest-path /path/to/OpenKara/src-tauri/Cargo.toml \
  external_source_bundle_contract_runs_in_sandbox -- --ignored --test-threads=2
```

The host test accepts external fixture paths. Its code contains no provider
endpoints or protocol rules. The fixture uses the built source bundle and the
host's real cryptographic primitives with synthetic network responses.
