// Offline checks with canned responses: China Client Address, device id,
// eapi/weapi routing, song URL levels, trial detection, and web sign-in.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { loadSource } from "openkara-source-kit/testing";

// weapi hides its AES key under RSA. With zeros for random bytes it is known.
crypto.randomBytes = (length) => Buffer.alloc(length);
syncBuiltinESMExports();
const WEAPI_KEY = "a".repeat(16);

function decrypt(mode, key, data) {
  const decipher = crypto.createDecipheriv(`aes-128-${mode}`, key, mode === "cbc" ? "0102030405060708" : null);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString();
}
function opened(url, params) {
  if (url.includes("/eapi/")) return decrypt("ecb", "e82ckenh8dichen8", Buffer.from(params, "hex")).split("-36cd479b6b5-");
  const inner = decrypt("cbc", WEAPI_KEY, Buffer.from(params, "base64"));
  return [`/api/${url.split("/weapi/")[1]}`, decrypt("cbc", "0CoJUm6Qyw8W8jud", Buffer.from(inner, "base64"))];
}

const requests = [];
let responder;
const { call, manifest } = await loadSource(new URL("..", import.meta.url).pathname, {
  respond({ url, headers, body }) {
    const [uri, json] = opened(url, new URLSearchParams(body.toString()).get("params"));
    const entry = { url, headers, uri, data: JSON.parse(json) };
    requests.push(entry);
    const reply = responder(entry);
    return reply.body ? reply : { body: reply };
  },
});

assert.equal((await call("describe", { protocol_majors: [2] })).package_version, manifest.version);
const credentials = { MUSIC_U: "synthetic-token", __csrf: "synthetic-csrf" };
const account = { code: 200, account: { id: 42 }, profile: { nickname: "Tester" } };
const song = (extra = {}) => ({ id: 7, name: "Song", dt: 200000, ar: [], al: {}, fee: 0, ...extra });
const privilege = { id: 7, pl: 320000 };

responder = ({ uri }) => (uri === "/api/nuser/account/get" ? account : { code: 200 });
await call("session.restore", { credentials });

// Device id: 52 uppercase hex, the same each time, sent as header field and cookie.
const { deviceId } = requests[0].data.header;
assert.match(deviceId, /^[0-9A-F]{52}$/);
assert.match(requests[0].headers.cookie, new RegExp(`deviceId=${deviceId}`));
assert.equal(requests[0].data.e_r, false);
assert.equal(requests[0].data.header.MUSIC_U, credentials.MUSIC_U);
assert.equal(requests[0].headers["x-real-ip"].split(".").length, 4);

function mediaReply(path, data) {
  return ({ uri }) => {
    if (uri === "/api/v3/song/detail") return { code: 200, songs: [song()], privileges: [privilege] };
    if (uri === path) return { code: 200, data };
    return { code: 200 };
  };
}
const goodUrl = { id: 7, url: "https://m801.music.126.net/a.flac", type: "flac", time: 200000 };

// Preview: player v1 at exhigh, over weapi with the session cookies.
requests.length = 0;
responder = mediaReply("/api/song/enhance/player/url/v1", [goodUrl]);
let resolved = await call("media.resolve", { track_id: "7", purpose: "preview" });
assert.equal(resolved.media.file_extension, "flac");
const playerCall = requests.find((r) => r.uri === "/api/song/enhance/player/url/v1");
assert.equal(playerCall.url, "https://music.163.com/weapi/song/enhance/player/url/v1");
assert.deepEqual([playerCall.data.ids, playerCall.data.level, playerCall.data.encodeType], ["[7]", "exhigh", "flac"]);
assert.equal(playerCall.data.csrf_token, credentials.__csrf);
assert.equal(playerCall.headers.cookie, `MUSIC_U=${credentials.MUSIC_U}; __csrf=${credentials.__csrf}`);

// Import: download endpoint at lossless.
requests.length = 0;
responder = mediaReply("/api/song/enhance/download/url/v1", goodUrl);
resolved = await call("media.resolve", { track_id: "7", purpose: "import" });
assert.equal(resolved.kind, "media");
const downloadCall = requests.find((r) => r.uri === "/api/song/enhance/download/url/v1");
assert.deepEqual([downloadCall.data.id, downloadCall.data.level], ["7", "lossless"]);
assert.equal(requests.some((r) => r.uri.endsWith("/player/url/v1")), false);

// An APE download is not decodable, so import falls back to the player API.
requests.length = 0;
responder = ({ uri }) =>
  uri === "/api/v3/song/detail"
    ? { code: 200, songs: [song()], privileges: [privilege] }
    : uri === "/api/song/enhance/download/url/v1"
      ? { code: 200, data: { ...goodUrl, url: "https://m801.music.126.net/a.ape", type: "APE", encodeType: "mp3" } }
      : uri === "/api/song/enhance/player/url/v1"
        ? { code: 200, data: [goodUrl] }
        : { code: 200 };
resolved = await call("media.resolve", { track_id: "7", purpose: "import" });
assert.equal(resolved.kind, "media");
assert.equal(resolved.media.file_extension, "flac");
assert.equal(requests.find((r) => r.uri === "/api/song/enhance/player/url/v1").data.level, "lossless");

// Import falls back to player v1 at lossless without a download URL.
requests.length = 0;
responder = ({ uri }) =>
  uri === "/api/v3/song/detail"
    ? { code: 200, songs: [song()], privileges: [privilege] }
    : uri === "/api/song/enhance/player/url/v1"
      ? { code: 200, data: [goodUrl] }
      : { code: 200, data: { id: 7, url: null } };
resolved = await call("media.resolve", { track_id: "7", purpose: "import" });
assert.equal(resolved.kind, "media");
assert.equal(requests.find((r) => r.uri === "/api/song/enhance/player/url/v1").data.level, "lossless");

// An undecodable format (e.g. a cloud-uploaded APE) refuses as unavailable.
responder = mediaReply("/api/song/enhance/player/url/v1", [{ ...goodUrl, url: "https://m801.music.126.net/a.ape", type: "ape" }]);
resolved = await call("media.resolve", { track_id: "7", purpose: "preview" });
assert.equal(resolved.refusal.reason, "unavailable");
assert.match(resolved.refusal.message, /APE/);

// Undeclared media host keeps the unavailable refusal.
responder = mediaReply("/api/song/enhance/player/url/v1", [{ ...goodUrl, url: "https://m9.music.126.net/a.flac" }]);
resolved = await call("media.resolve", { track_id: "7", purpose: "preview" });
assert.equal(resolved.refusal.reason, "unavailable");

// Trial: duration mismatch beyond max(2 s, 3%) refuses; within tolerance plays.
responder = mediaReply("/api/song/enhance/player/url/v1", [{ ...goodUrl, time: 30000 }]);
resolved = await call("media.resolve", { track_id: "7", purpose: "preview" });
assert.equal(resolved.refusal.reason, "trial_clip");
responder = mediaReply("/api/song/enhance/player/url/v1", [{ ...goodUrl, time: 205000 }]);
resolved = await call("media.resolve", { track_id: "7", purpose: "preview" });
assert.equal(resolved.kind, "media");

// Risk control (-460) is a retryable limit, not an internal failure.
responder = ({ uri }) =>
  uri === "/api/song/enhance/player/url/v1"
    ? { code: -460, message: "检测到您的网络环境存在风险，请稍后再试" }
    : mediaReply("/api/song/enhance/player/url/v1", [goodUrl])({ uri });
await assert.rejects(call("media.resolve", { track_id: "7", purpose: "preview" }), { code: "rate_limited" });

// One China Client Address; the player URL on weapi, everything else on eapi.
const addresses = new Set(requests.map((r) => r.headers["x-real-ip"]));
assert.equal(addresses.size, 1);
assert.ok(
  requests.every((r) =>
    r.url.startsWith(
      r.uri === "/api/song/enhance/player/url/v1"
        ? "https://music.163.com/weapi/"
        : "https://interfacepc.music.163.com/eapi/",
    ),
  ),
);

// Web sign-in: the official page supplies the cookies, NetEase confirms them.
await call("auth.sign_out");
requests.length = 0;
const start = await call("auth.start");
assert.deepEqual(start.presentation, { kind: "web" });
assert.equal(requests.length, 0);
await assert.rejects(call("auth.poll", { challenge: start.challenge }), { code: "unsupported_operation" });
await assert.rejects(call("auth.complete", { challenge: start.challenge, credentials: { MUSIC_U: "x" } }), {
  code: "session_expired",
});
await assert.rejects(call("auth.complete", { challenge: "unknown", credentials }), { code: "challenge_expired" });
responder = ({ uri }) =>
  uri === "/api/nuser/account/get" ? { setCookies: ["NMTID=nm; Path=/"], body: account } : { code: 200 };
const done = await call("auth.complete", { challenge: start.challenge, credentials });
assert.deepEqual(done.credentials, credentials);
assert.equal(done.session.account.id, "42");
assert.equal(requests.at(-1).data.header.MUSIC_U, credentials.MUSIC_U);
await call("search", { query: "a", cursor: null }).catch(() => {});
assert.match(requests.at(-1).headers.cookie, /NMTID=nm/);

// Lyrics: YRC becomes word-timed TTML, otherwise LRC without the JSON credit
// lines, otherwise null. Signed-out sources can answer.
await call("auth.sign_out");
const credit = '{"t":0,"c":[{"tx":"作词: "},{"tx":"A & B"}]}';
const lyricReply = (body) => ({ uri }) => (uri === "/api/song/lyric/v1" ? { code: 200, ...body } : { code: 200 });
responder = lyricReply({
  yrc: { lyric: `${credit}\n[1000,900](1000,400,0)Hi (1400,500,0)<there>\n[3000,500](3000,500,0) ` },
  lrc: { lyric: "[00:01.00]Hi there" },
});
let lyrics = await call("lyrics.get", { track_id: "7" });
assert.equal(requests.at(-1).data.id, "7");
assert.equal(lyrics.lyrics.format, "ttml");
assert.equal(
  lyrics.lyrics.text,
  '<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="1.000s" end="1.900s">' +
    '<span begin="1.000s" end="1.400s">Hi</span> <span begin="1.400s" end="1.900s">&lt;there&gt;</span>' +
    "</p></div></body></tt>",
);
responder = lyricReply({ lrc: { lyric: `${credit}\n[00:01.00]Hi there` }, yrc: { lyric: "" } });
lyrics = await call("lyrics.get", { track_id: "7" });
assert.deepEqual(lyrics.lyrics, { format: "lrc", text: "[00:01.00]Hi there\n" });
for (const flag of ["nolyric", "uncollected", "pureMusic"]) {
  responder = lyricReply({ [flag]: true, lrc: { lyric: "[00:00.00]暂无歌词" } });
  assert.deepEqual(await call("lyrics.get", { track_id: "7" }), { lyrics: null });
}
await assert.rejects(call("lyrics.get", { track_id: "x" }), { code: "invalid_request" });
// Credits that NetEase times like lyrics are dropped as well.
responder = lyricReply({ lrc: { lyric: "[00:00.000] 作词 : 甲\n[00:01.00]Hi: there\n[00:02.00]" } });
assert.equal((await call("lyrics.get", { track_id: "7" })).lyrics.text, "[00:01.00]Hi: there\n");

// Liked songs and playlists are read once and then paged by position; songs
// NetEase no longer knows are left out.
const ids = Array.from({ length: 150 }, (_, n) => n + 1);
const library = {
  "/api/nuser/account/get": () => account,
  "/api/song/like/get": () => ({ code: 200, ids }),
  "/api/v6/playlist/detail": () => ({ code: 200, playlist: { id: 9, name: "Mix", trackIds: ids.map((id) => ({ id })), tracks: [song({ id: 1 })], trackCount: 150 }, privileges: [] }),
  "/api/v3/song/detail": ({ data }) => ({ code: 200, songs: JSON.parse(data.c).filter(({ id }) => id !== 2).map(({ id }) => song({ id, fee: id === 3 ? 1 : 0 })), privileges: [] }),
};
responder = (entry) => library[entry.uri](entry);
await call("session.restore", { credentials });
requests.length = 0;
const first = await call("liked_tracks", {});
assert.deepEqual([first.items.length, first.next_cursor, first.items[1].refusal.reason], [99, "100", "trial_clip"]);
const second = await call("liked_tracks", { cursor: first.next_cursor });
assert.deepEqual([second.items.length, second.items[0].id, second.next_cursor], [50, "101", null]);
const mix = await call("playlist.tracks", { playlist_id: "9", cursor: "100" });
assert.deepEqual([mix.playlist.name, mix.items.length, mix.next_cursor], ["Mix", 50, null]);
assert.equal(requests.length, 4, "known songs are not asked for again");
assert.deepEqual((await call("tracks.get", { track_ids: ["2", "1"] })).missing_ids, ["2"]);
