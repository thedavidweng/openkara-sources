# KaraFun QuickJS source

Protocol 2.5 source for the `openkara-js` v1 sandbox. The source uses standalone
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
details, favorites, similar songs, and Streaming Playlists. One `playlists`
call returns the user's setlists, KaraFun's charts, curated playlists, and
genres, each marked with its `section`. `tracks.like` adds a song to the KaraFun
favorites or removes it. Setlists are read-only. Song metadata is hydrated in
batches and includes artwork, original key, release year, singer count, and
whether the song is a favorite. Restricted songs carry explicit
playback refusals. Cursors expire after 30 minutes and are bound to the method,
query or playlist, and signed-in user. Sign-out clears all cursors.

`media.resolve` supports `purpose: "preview"` and `purpose: "offline"`. It refuses trial clips
(`preview="1"`, `<previewstartsec>`, or a `_pv.kit` stream) with `trial_clip`
before it reads any song bytes. For a full-length song, it reads the `.kit`
directory and the `song.xml` entry through bounded `Range` requests (64 KiB
per request, 2 MiB in total). It then returns a `kit_mux_v1` multitrack
descriptor with accompaniment, optional backing vocal, and one or more lead
vocal stems. Duet lead stems carry the singer names.

For an offline song, the request carries `offline=1`, and the result has the
playing time after which KaraFun counts a play (`notifyplay`). The session
reports the plan's `offline_limit` and `subscription_end_date`. KaraFun decides
on each request whether to give the song. `plays.report` sends offline plays to
`/session/offlinenotify` with their age in seconds.

`lyrics.get` converts the syllable timing in `song.xml` to word-timed TTML.
Duet singers become `ttm:agent` declarations. The backing vocal track becomes
`ttm:role="x-bg"` spans. Both methods share a per-user `song.xml` cache
(5 minutes, 8 songs, 4 MiB). Sign-out clears it.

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
