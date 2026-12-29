# Apple Music account source

This separate source needs a MusicKit Media ID and a dedicated HTTPS origin. The public catalog package works independently. The account source has no audio capability.

## Run the service

Use Node 24 or newer with the repository dependencies installed. Supply these variables through the service's secret manager.

- `MUSICKIT_ORIGIN` is the exact HTTPS origin registered for MusicKit, without a trailing slash.
- `MUSICKIT_TEAM_ID` and `MUSICKIT_KEY_ID` identify the Apple developer team and MusicKit key.
- `MUSICKIT_PRIVATE_KEY` contains the multiline PEM from Apple. Keep it on the server.

Run `node packages/applemusic/musickit/server.mjs` from the repository root. The server binds to localhost on port 8787. Serve it behind HTTPS at the registered origin. Disable request header logging and keep other apps off that origin. The server builds the source at startup and publishes its archive and registry. Developer tokens last one hour and are restricted to that origin.

In OpenKara, add the service's `/registry.json` URL, install **Apple Music**, then sign in. Use a host build that strips Music-User-Token on redirects. The sign-in page passes the MusicKit authorization result to the host through a short-lived secure cookie. OpenKara stores the session in its keychain and checks the account storefront on restore.

## Scope and verification

Search uses the account storefront. Song, album and playlist links keep the linked storefront. Library Songs and personal playlists appear first, followed by recommended playlists and albums. Favorites can be listed, added and removed.

The lyrics requests follow the [reference client's endpoint layout](https://github.com/Andrew05213/applemusic-downloader-native/blob/main/apple-music-downloader/utils/lyrics/client.go). These web endpoints are undocumented. A MusicKit grant may not include access. Word-timed and line-timed TTML pass unchanged to the host parser. Library-only songs without a catalog ID have no online lyrics.

The automated checks use synthetic Apple responses and an ephemeral signing key. Before deploying, verify sign-in and restore, favorite changes, recommendation paging and both lyric types with a real subscription.
