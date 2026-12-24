# Input provenance (locked)

## Upstream reference (read-only, not vendored)

- Repository: `bitbyte404/mygo-music-kugou-lite`
- Commit: `37b57081636e45f497f48e095801fbaa97310339`
- File used: `index.js` (the KRC key and word layout, the `get_res_privilege` request)
- License: MIT; included as `LICENSES/mygo-music-kugou-lite-MIT.txt`.

The search, player and signing requests follow the public scripts of www.kugou.com. Unlike the upstream plugin, this source does not register a made-up phone with KuGou: the device id comes from KuGou's own page when the user signs in.

## Shipped dependency

- `fflate@0.8.4` (MIT, `LICENSES/fflate-MIT.txt`), bundled into `dist/entry.mjs` to unpack KRC lyrics.

## Contracts

- Streaming Source protocol 2.2, Streaming Source host API and Source host contracts (`docs/references/contracts/` in the OpenKara app repository).

## Build tooling

- `esbuild@0.28.1` (devDependency, pinned with integrity in `package-lock.json`).
- Rebuild: `npm ci` (dev deps) then `npm run bundle`; output `dist/entry.mjs`.
