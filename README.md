# openkara-sources

The official Streaming Sources for [OpenKara](https://github.com/thedavidweng/openkara), and the kit they are written with.

To write a source of your own, start from [openkara-source-template](https://github.com/thedavidweng/openkara-source-template). It lives in your repository, and listeners add it as `owner/repo`.

## Sources

| Source | Needs a sign-in for | Lyrics | OpenKara |
| --- | --- | --- | --- |
| [Apple Music](packages/applemusic) | library, favorites, similar tracks, lyrics, unencrypted uploads | word- or line-timed TTML | 0.21+ |
| [NetEase Cloud Music](packages/netease) | everything but lyrics | word-timed or LRC | 0.19+ |
| [QQ Music](packages/qqmusic) | playlists, playback | word-timed or LRC | 0.21+ |
| [KuGou Music](packages/kugou) | playback | word-timed | 0.21+ |
| [Bilibili](packages/bilibili) | favorites folders | none | 0.19+ |
| [KaraFun](packages/karafun) | everything, with a subscription | word-timed, duets | 0.29+ |

In OpenKara, open **Settings > Online Sources > Discover** to install them. OpenKara knows the registry of this repository, `https://raw.githubusercontent.com/thedavidweng/openkara-sources/main/registry.json`, from the start. An older OpenKara gets the newest version that supports it.

## Layout

- `kit/` is [openkara-source-kit](kit): the helpers a source is bundled with, a sandbox to test it in, and the command that builds and releases it.
- `packages/<source>/` has the `manifest.json`, `src/`, `test/` and notes of one source.
- `registry.json` lists every released version with its size and checksum.

## Development

Node 24 or later is required.

```sh
npm ci
npm test
cd packages/qqmusic
npx openkara-source call search '{"query": "晴天"}'   # against the real service
npx openkara-source dev                              # serves the source to OpenKara on this computer
```

## Releasing

1. Raise `version` in the package's `manifest.json`.
2. Run `npm run registry` and commit `registry.json`. If the package changes again before the merge, restore `registry.json` from `main` first.
3. Merge to `main`. CI builds the archive again, checks it against `registry.json` and creates the release.

A released version never changes. The kit is released the same way, from the `version` in `kit/package.json`.

OpenKara 0.17 and 0.18 used signed Node packages. Their last release, `netease-v1.0.1`, stays marked as the latest one, because those versions look for their index there.

## License

AGPL-3.0-only, except the kit, which is MIT. Each package names the projects it builds on in its `NOTICE`.
