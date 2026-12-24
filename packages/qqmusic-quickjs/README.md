# QQ Music QuickJS source

Protocol-2 Streaming Source for QQ Music on the embedded QuickJS (`openkara-js`) runtime. Single self-contained ES module, no Node or browser globals.

- Entry: `dist/entry.mjs`, built from `src/main.mjs` via `npm run bundle` (pinned esbuild 0.28.1). `src/` is the AGPL corresponding source.
- Search, track details and lyrics work without signing in. Playlists, preview and import need a QQ Music sign-in, because signed out QQ Music serves a 60 second clip of nearly every track. Sign-in is a web flow on y.qq.com with QQ or WeChat (cookies `uin` or `wxuin`, and `qm_keyst`). The WeChat option needs OpenKara 0.21.0 or later.
- Without play rights QQ Music serves a 60 second clip; the source reports it as a `trial_clip` refusal instead of importing it.
- Lyrics are word-timed (QRC converted to TTML) where QQ Music has them, and line-timed LRC otherwise. The title and credit lines at the start are dropped.
- Wire ported from `dddaniel1/mygo-plugin-qqmusic` (MIT), see `NOTICE` and `SOURCES.md`.

## Checks and packaging

`npm test` runs offline checks against canned responses (network and vkey are not covered; the QRC sample is synthetic). `npm run pack` builds the bundle and the release archive (see `tools/pack.py`).

## Distribution

Distributed via the OpenKara Source Registry:

```
https://raw.githubusercontent.com/thedavidweng/openkara-sources/main/registry.json
```
