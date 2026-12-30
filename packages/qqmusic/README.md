# QQ Music

- Search, track details and lyrics work without signing in. Playlists, preview and import need a sign-in, because signed out QQ Music serves a 60 second clip of nearly every track.
- QQ Music refuses most searches without a sign-in. The source then returns the few songs that QQ Music suggests for the text.
- Sign-in is QQ or WeChat on y.qq.com (cookies `uin` or `wxuin`, and `qm_keyst`).
- Without play rights QQ Music serves a clip under the file name of the full song. The source compares the sizes and refuses it as a `trial_clip`.
- Lyrics are word-timed (QRC converted to TTML) where QQ Music has them, and LRC otherwise. The title and credit lines at the start are dropped.
- Not covered by the tests: a real account and live audio. The QRC sample is synthetic.

Provenance and licenses: `NOTICE` and `SOURCES.md`.
