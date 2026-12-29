# Apple Music Catalog

Search by title or artist in the US catalog, or paste a music.apple.com song or album link to use its storefront. Search displays up to 200 results in pages of 25. The public iTunes Search API provides metadata and short clips. OpenKara requires full audio, so this source offers no streaming, audio import or online lyrics.

## Import local files from Music on macOS

The separate export script runs from this checkout with Node 24 or newer. Select local files in Music, then run the following from the repository root with a new destination folder.

```sh
node packages/applemusic/export.mjs ./music-export
```

Allow Automation access to Music if prompted. Import the copied audio files into OpenKara with their adjacent lyrics. Each selection gets a numbered folder so identical filenames stay separate. The script copies a matching TTML, LYS or LRC file first. Otherwise it writes the track’s lyrics if available, preserving existing timing. Plain text stays unsynchronized.

Subscription tracks and cloud-only selections are skipped. Protected M4P files and unsupported formats stop the export. Earlier copies remain on disk. The script never overwrites a destination folder.
