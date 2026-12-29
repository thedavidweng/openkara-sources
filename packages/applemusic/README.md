# Apple Music

Search the public Apple Music catalog by title or artist, or paste a music.apple.com song, album, playlist or artist link to use its storefront. Without a sign-in, OpenKara can browse global and genre song charts and album charts.

Sign in on Apple's own music.apple.com page to use the account storefront, Library Songs, personal playlists, favorites, recommendations, similar-track radio and word- or line-timed TTML lyrics. The source reuses the public developer token already published by Apple's web player; no Apple Developer account, MusicKit key or self-hosted token service is needed. OpenKara captures only the `media-user-token` cookie and stores it in its keychain. These web-player endpoints are undocumented, intended for Apple's own player, and can change or enforce Apple's terms without notice.

## Audio

The source asks Apple's WebPlayback endpoint for full account audio. Library uploads that Apple returns as one unencrypted file can be previewed and imported. Apple serves those files from numbered blobstore hosts and edge variants; the manifest declares the hosts Apple currently exposes because OpenKara media origins are exact. Apple Music subscription catalog streams are encrypted HLS (Widevine CTR or FairPlay CBCS). OpenKara's source protocol currently carries only a direct media file or a multitrack container, with no DRM license or HLS decoding channel, so those subscriber streams are refused rather than saved as unusable encrypted bytes. Enabling them requires host/protocol support for decryption or a licensed playback path, not merely another source-side API call.

The public catalog previews exposed by Apple are short clips. OpenKara treats trial clips as refusals for preview and import, so the source does not pass them off as full audio.

## Import local files from Music on macOS

The separate export script runs from this checkout with Node 24 or newer. Select local files in Music, then run the following from the repository root with a new destination folder.

```sh
node packages/applemusic/export.mjs ./music-export
```

Allow Automation access to Music if prompted. Import the copied audio files into OpenKara with their adjacent lyrics. Each selection gets a numbered folder so identical filenames stay separate. The script copies a matching TTML, LYS or LRC file first. Otherwise it writes the track’s lyrics if available, preserving existing timing. Plain text stays unsynchronized.

Subscription tracks and cloud-only selections are skipped. Protected M4P files and unsupported formats stop the export. Earlier copies remain on disk. The script never overwrites a destination folder.
