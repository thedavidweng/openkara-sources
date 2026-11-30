# Protocol reference

The request signing and XML field names follow the public KaraFun web player:

- https://cdnaws.recis.io/i/kf/kfweb/9b1ff592/assets/index-CIi_HqWY.js
- Client version: `3.14.2.160`, `WEB_PREMIUM` client `7`.
- Signature: SHA-256 of nonempty version (`kfun-v1.5`), exact wire URL, exact
  form body, Unix timestamp, and session key, joined with `|`.

This package implements the protocol independently. It does not include the
web player code or any account credentials. The public client key identifies
the web client; it is not a user secret.
