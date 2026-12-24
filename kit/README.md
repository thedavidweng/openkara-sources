# openkara-source-kit

What a Streaming Source for [OpenKara](https://github.com/thedavidweng/openkara) is written with. Start from [openkara-source-template](https://github.com/thedavidweng/openkara-source-template), which explains how to use it.

- `openkara-source-kit` is bundled into the source. `defineSource` answers the protocol methods that are the same everywhere: `describe`, the session and the sign-in. The rest are helpers. [index.d.ts](index.d.ts) documents every method and the `openkara` global.
- `openkara-source-kit/testing` runs a source in a sandbox like OpenKara's, with canned answers or against the real service.
- `openkara-source` builds, calls, serves and releases a source. Run it without arguments for help.
