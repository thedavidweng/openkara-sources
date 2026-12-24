# NetEase Cloud Music

- Everything but lyrics needs a NetEase account. Sign-in opens NetEase's own page, which offers QR code, SMS code and password.
- `src/crypto.mjs` and `src/api.mjs` hold the wire. Operations go through eapi on the interface host, except the player URL, which goes through weapi on `music.163.com`: NetEase answers its eapi form with risk-control code -460. Every request carries a persistent device id and one China Client Address per run as `X-Real-IP`.
- `lyrics.get` turns YRC into word-timed TTML. Songs without YRC return their LRC. Credit lines and "no lyrics" placeholders are dropped.
- Preview asks for the `exhigh` level. Import asks for `lossless`, first from the download endpoint, then from the player endpoint. Trial clips are refused.
- Not covered by the tests: a real account and live audio.

Provenance and licenses: `NOTICE` and `SOURCES.md`.
