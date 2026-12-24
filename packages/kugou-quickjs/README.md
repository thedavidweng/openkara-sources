# KuGou Music QuickJS source

Protocol-2 Streaming Source for KuGou Music on the embedded QuickJS (`openkara-js`) runtime. Single self-contained ES module, no Node or browser globals.

- Entry: `dist/entry.mjs`, built from `src/main.mjs` via `npm run bundle` (pinned esbuild 0.28.1). `src/` is the AGPL corresponding source.
- Search, track details and lyrics work without signing in. Playback and import need a KuGou sign-in (web flow on www.kugou.com; cookies `KuGoo`, `kg_mid` and `kg_dfid`), because KuGou's web player turns away visitors.
- Lyrics are word-timed: KuGou's KRC format is converted to TTML, without the title and credit lines.
- Audio is what the web player gives the account. A preview clip is reported as a `trial_clip` refusal.
- Provenance and licenses: see `NOTICE` and `SOURCES.md`.

## Checks and packaging

`npm test` runs offline checks against canned responses. `npm run pack` builds the bundle and the release archive (see `tools/pack.py`).

## Distribution

Distributed via the OpenKara Source Registry:

```
https://raw.githubusercontent.com/thedavidweng/openkara-sources/main/registry.json
```
