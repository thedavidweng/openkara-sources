// Protocol 2.5: native media refs, track identities, lyrics preferences and playback events.
import assert from "node:assert/strict";
import { loadSource } from "openkara-source-kit/testing";

const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
const developer = encode({ typ: "JWT", alg: "ES256", kid: "WebPlayKid" }) + "." +
  encode({ iss: "AMPWebPlay", iat: 1, exp: 4102444800, root_https_origin: ["apple.com"] }) + "." +
  Buffer.from("signature-with-enough-bytes").toString("base64url");
const userToken = "fixture-token-abcdef";
const song = { id: "42", type: "songs", attributes: {
  name: "Test", artistName: "Artist", albumName: "Album", releaseDate: "2024-01-01",
  durationInMillis: 210000, isrc: "XXTEST000001", artwork: { url: "https://is1-ssl.mzstatic.com/{w}x{h}.jpg" },
} };
const matched = { ...song, id: "i.matched", type: "library-songs", attributes: { ...song.attributes, playParams: { id: "i.matched", isLibrary: true, catalogId: "42" } } };
const upload = { ...song, id: "i.upload", type: "library-songs", attributes: { ...song.attributes, name: "Upload", playParams: { id: "789", isLibrary: true } } };
const activityPosts = [];
const data = (...items) => ({ body: { data: items } });

function respond({ url, headers, method, body }) {
  const { origin, pathname, searchParams: params } = new URL(url);
  if (origin === "https://music.apple.com") {
    if (pathname === "/") return { body: '<script src="/assets/index~fixture.js"></script>' };
    return { body: `window.tokens=["${developer}"]` };
  }
  if (origin === "https://universal-activity-service.itunes.apple.com") {
    assert.equal(pathname, "/play");
    assert.equal(method, "POST");
    assert.equal(headers["media-user-token"], userToken);
    assert.equal(headers.authorization, "Bearer " + developer);
    const payload = JSON.parse(body);
    assert.equal(payload.client_id, "JSCLIENT");
    assert.equal(payload.event_type, "JSPLAY");
    activityPosts.push(...payload.data);
    return { status: 200, body: {} };
  }
  if (origin === "https://play.music.apple.com") {
    const request = JSON.parse(body);
    if (request.universalLibraryId === "i.upload") {
      return { body: { failureType: 0, songList: [{ assets: [{ flavor: "", URL: "https://store-012.blobstore.apple.com/upload.mp3?X-Amz-Date=21000101T000000Z&X-Amz-Expires=3600&X-Amz-Signature=x", metadata: { fileExtension: "mp3", bitRate: 320, duration: 211000 } }] }] } };
    }
    return { body: { songList: [{ assets: [{ flavor: "28:ctrp256", URL: "https://aod-ssl.itunes.apple.com/encrypted.m3u8" }] }] } };
  }
  assert.equal(headers.authorization, "Bearer " + developer);
  assert.equal(origin, "https://api.music.apple.com");
  if (pathname.startsWith("/v1/me/library/songs/")) {
    const id = decodeURIComponent(pathname.slice("/v1/me/library/songs/".length));
    return data(id === "i.upload" ? upload : matched);
  }
  switch (pathname) {
    case "/v1/me/storefront": return data({ id: "jp", attributes: { defaultLanguageTag: "ja" } });
    case "/v1/me/social-profile": return data({ id: "social-1", type: "social-profiles", attributes: { name: "Example Listener" } });
    case "/v1/me/library/songs":
      if (params.has("ids")) {
        const ids = params.get("ids").split(",");
        return data(...ids.map(id => id === "i.upload" ? upload : { ...matched, id }));
      }
      return data(matched);
    case "/v1/catalog/jp/songs": return data(song);
    case "/v1/catalog/us/search":
      return { body: { results: { songs: { data: [song] } } } };
    default: assert.fail(pathname);
  }
}

const native = await loadSource(new URL("..", import.meta.url).pathname, { respond, hostCapabilities: ["native_media:apple"] });

// Before any sign-in, catalog playback resolves through the native backend.
const anonymous = await native.call("media.resolve", { track_id: "jp-42", purpose: "preview" });
assert.equal(anonymous.kind, "media");
assert.equal(anonymous.media.backend, "apple");
assert.equal(anonymous.media.ref, "v1:catalog:42");
assert.equal(anonymous.media.url, undefined);
assert.equal(anonymous.media.container, "mp4");
assert.equal(anonymous.media.content_type, "audio/mp4");
assert.equal(anonymous.media.file_extension, "m4a");

const quality = await native.call("media.resolve", { track_id: "jp-42", purpose: "import", quality: "lossless" });
assert.equal(quality.media.quality, "lossless");
const noQuality = await native.call("media.resolve", { track_id: "jp-42", purpose: "import", quality: "bogus" });
assert.equal(noQuality.media.quality, undefined);

// Tracks carry catalog/library identities and ISRC.
const found = await native.call("search", { query: "test" });
assert.deepEqual(found.items[0].identities, [
  { kind: "catalog", value: "42", storefront: "us" },
  { kind: "isrc", value: "XXTEST000001" },
]);
assert.equal(found.items[0].account_id, undefined);

const { challenge } = await native.call("auth.start");
await native.call("auth.complete", { challenge, credentials: { "media-user-token": userToken } });

const libraryPage = await native.call("playlist.tracks", { playlist_id: "library" });
const libraryTrack = libraryPage.items[0];
assert.deepEqual(libraryTrack.identities, [
  { kind: "library", value: "i.matched", storefront: "jp", account_id: "social-1" },
  { kind: "catalog", value: "42", storefront: "jp" },
  { kind: "isrc", value: "XXTEST000001" },
]);
assert.equal(libraryTrack.account_id, "social-1");

// Encrypted library songs resolve through the native backend; uploads keep direct URLs.
const encryptedLibrary = await native.call("media.resolve", { track_id: "jp-i.matched", purpose: "preview" });
assert.equal(encryptedLibrary.kind, "media");
assert.equal(encryptedLibrary.media.backend, "apple");
assert.equal(encryptedLibrary.media.ref, "v1:library:i.matched");
assert.equal(encryptedLibrary.media.duration_ms, 210000);
const directUpload = await native.call("media.resolve", { track_id: "jp-i.upload", purpose: "import" });
assert.equal(directUpload.media.url, "https://store-012.blobstore.apple.com/upload.mp3?X-Amz-Date=21000101T000000Z&X-Amz-Expires=3600&X-Amz-Signature=x");
assert.equal(directUpload.media.backend, undefined);

// Playback events post to the activity service in MusicKit's shape.
activityPosts.length = 0;
const occurred = new Date(Date.now() - 5000).toISOString();
const result = await native.call("playback.events", { events: [
  { track_id: "jp-42", event: "start", occurred_at: occurred, start_position_ms: 0, duration_ms: 210000, playback_mode: { shuffle: true, repeat: "all" } },
  { track_id: "jp-42", event: "seek", occurred_at: occurred, start_position_ms: 30000, end_position_ms: 60000, duration_ms: 210000 },
  { track_id: "jp-i.matched", event: "end", occurred_at: occurred, start_position_ms: 0, end_position_ms: 210000, duration_ms: 210000, end_reason: "natural_end", container: { type: "album", id: "10" } },
  { track_id: "garbage", event: "start", occurred_at: occurred },
  { track_id: "jp-i.upload", event: "start", occurred_at: occurred, start_position_ms: 0 },
] });
assert.equal(activityPosts.length, 4); // start + seek pair + end; garbage and unpaired uploads skipped
const [start, scrubBegin, scrubEnd, end] = activityPosts;
assert.equal(start["event-type"], 1);
assert.deepEqual(start.ids, { "subscription-adam-id": "42" });
assert.equal(start["media-duration-in-milliseconds"], 210000);
assert.equal(start["store-front"], "jp");
assert.equal(start["play-mode"]["shuffle-play-mode"], 2);
assert.equal(start["play-mode"]["repeat-play-mode"], 3);
assert.equal(start["start-position-in-milliseconds"], 0);
assert.ok(start["milliseconds-since-play"] >= 5000);
assert.equal(scrubBegin["end-reason-type"], 12);
assert.equal(scrubBegin["end-position-in-milliseconds"], 30000);
assert.equal(scrubEnd["end-reason-type"], 13);
assert.equal(scrubEnd["start-position-in-milliseconds"], 30000);
assert.equal(scrubEnd["end-position-in-milliseconds"], 60000);
assert.equal(end["end-reason-type"], 7);
assert.equal(end["container-type"], 3);
assert.equal(end.ids["subscription-adam-id"], "42"); // the library song reports as its catalog pairing
assert.equal(result.reported, 4);

// Lyrics language preference overrides the account language.
let lyricUrls = [];
const lyricsRespond = args => {
  const { origin, pathname, searchParams: params } = new URL(args.url);
  if (origin === "https://amp-api.music.apple.com" && pathname.endsWith("/syllable-lyrics")) {
    lyricUrls.push(params.get("l[lyrics]"));
    return { status: 404 };
  }
  if (origin === "https://amp-api.music.apple.com" && pathname.endsWith("/lyrics")) {
    lyricUrls.push(params.get("l[lyrics]"));
    return data({ attributes: { text: "words" } });
  }
  return respond(args);
};
const lyricsSource = await loadSource(new URL("..", import.meta.url).pathname, { respond: lyricsRespond });
const lyricsSignIn = await lyricsSource.call("auth.start");
await lyricsSource.call("auth.complete", { challenge: lyricsSignIn.challenge, credentials: { "media-user-token": userToken } });
await lyricsSource.call("lyrics.get", { track_id: "jp-42" });
assert.deepEqual(lyricUrls, ["ja", "ja"]); // the account language applies by default
lyricUrls = [];
await lyricsSource.call("lyrics.get", { track_id: "jp-42", language: "zh", script: "Hant" });
assert.deepEqual(lyricUrls, ["zh-Hant", "zh-Hant"]);

// A host without the backend falls back to typed sign-in refusals when signed out.
const legacy = await loadSource(new URL("..", import.meta.url).pathname, { respond });
const signedOut = await legacy.call("media.resolve", { track_id: "jp-42", purpose: "preview" });
assert.equal(signedOut.kind, "refusal");
assert.equal(signedOut.refusal.reason, "sign_in_required");
