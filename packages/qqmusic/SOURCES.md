# Input provenance (locked)

## Upstream reference (read-only, not vendored)

- Repository: `dddaniel1/mygo-plugin-qqmusic`
- Commit: `4bb04cc4d5f8ff2ea528a237c4fe9737b79eda87`
- File used: `index.js`
- License: MIT, `Copyright (c) 2026 dddaniel1`; included as `LICENSES/mygo-plugin-qqmusic-MIT.txt`. The wire adapter in `src/main.mjs` derives from this implementation.

- Repository: `Lorpaves/mygo-music-qqmusic`
- Commit: `478c5c0949b13d7aa0a0ef441fd40a1390886603`
- File used: `index.js`, for the lyrics request, the QRC layout, and the QRC decryption tables and keys
- License: AGPL-3.0. `src/qrc.mjs` is a separate implementation on 32-bit integers that uses its tables.

- Repository: `LittlePandaVVV/mygo-music-qqmusic-plugin`
- Commit: `0574ae0c4f70f8bd3698c68778cc5b88a1bda56f`
- File used: `index.js`, for the search request, its sign-in fields and the suggestion request
- License: AGPL-3.0

## Shipped dependency

- `fflate@0.8.4` (MIT, `LICENSES/fflate-MIT.txt`), bundled into `dist/entry.mjs` to unpack QRC lyrics.

## Contracts

- Streaming Source protocol 2.0, Streaming Source host API and Source host contracts (`docs/references/contracts/` in the OpenKara app repository).
