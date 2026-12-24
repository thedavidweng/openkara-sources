// Offline checks of the track mapping, sign-in, media and lyrics rules against
// canned responses shaped like KuGou's. The mocked host refuses origins the
// manifest does not declare, like the real one.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
const declared = [...manifest.resource_origins, ...manifest.media_origins];

const HASH = "B3A52A7A958BF0AED0EBFBA2E9A818B7";
const ID = `${HASH}_32100650_j410q60`;
const COVER = "http://imge.kugou.com/stdmusic/{size}/20230920/1.jpg";
const found = { FileHash: HASH, MixSongID: "32100650", EMixSongID: "j410q60", SongName: "晴天", Singers: [{ name: "周杰伦" }], AlbumName: "叶惠美", Duration: 269, Image: COVER };
const rights = { hash: HASH, name: "周杰伦 - 晴天", singername: "周杰伦", albumname: "叶惠美", info: { duration: 269000, image: COVER } };

const KRC = `[ti:晴天]
[0,2250]<0,160,0>晴<160,160,0>天<320,160,0> <480,160,0>-<640,160,0> <800,160,0>周杰伦
[2250,2250]<0,450,0>词<450,450,0>：<900,450,0>周杰伦
[4500,2250]<0,450,0>合<450,450,0>声：<900,450,0>周杰伦
[29260,3530]<0,400,0>故事的<400,300,0> <700,300,0>R&B
[33000,1000]<0,500,0>男：<500,500,0>花
`;
const KEY = [64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105];
const packKrc = (text) => Buffer.concat([Buffer.from("krc1"), deflateSync(text).map((byte, i) => byte ^ KEY[i % 16])]).toString("base64");

let song; // what the player answers a signed-in listener
let candidates = [{ id: "1", accesskey: "K" }];
const requests = [];
globalThis.openkara = {
  crypto: {
    randomBytes: (n) => new Uint8Array(n).fill(7),
    digest: (algorithm, text) => createHash(algorithm).update(text).digest(),
  },
  encoding: {
    base64Encode: () => "challenge",
    base64Decode: (text) => new Uint8Array(Buffer.from(text, "base64")),
    hexEncode: (data) => Buffer.from(data).toString("hex"),
    utf8Decode: (data) => new TextDecoder().decode(data),
  },
  async request({ url }) {
    const { origin, pathname, searchParams } = new URL(url);
    assert.ok(declared.includes(origin), `undeclared origin ${origin}`);
    requests.push(searchParams);
    const answer = (body) => ({ status: 200, body });
    if (pathname === "/v2/search/song") return answer({ status: 1, data: { total: 61, lists: [found, { ...found, EMixSongID: "" }] } });
    if (pathname === "/v2/get_res_privilege/lite") return answer({ status: 1, data: [rights, { ...rights, hash: "F".repeat(32) }] });
    if (pathname === "/play/songinfo") return answer(searchParams.get("token") === "good" ? { status: 1, err_code: 0, data: song } : { status: 0, err_code: 30020 });
    if (pathname === "/search") return answer({ candidates });
    if (pathname === "/download") return answer({ content: packKrc(KRC) });
    throw new Error(`unexpected request ${url}`);
  },
};

const { default: source } = await import("../src/main.mjs");
const denied = (method, params, code) => assert.rejects(async () => source[method](params), (error) => error.code === code);

assert.deepEqual(source.describe({ protocol_majors: [2] }).capabilities, manifest.capabilities);
await denied("describe", { protocol_majors: [3] }, "incompatible_plugin");

const page = await source.search({ query: "晴天", cursor: null });
assert.equal(page.items.length, 1, "a song the player has no id for is dropped");
assert.equal(page.items[0].id, ID);
assert.equal(page.items[0].artwork.url, "https://imge.kugou.com/stdmusic/480/20230920/1.jpg");
assert.equal(page.next_cursor, "2");
assert.equal((await source.search({ query: "晴天", cursor: "3" })).next_cursor, null);
await denied("search", { query: "晴天", cursor: "x" }, "invalid_cursor");

const unknown = `${"0".repeat(32)}_1_a`;
const details = await source["tracks.get"]({ track_ids: [ID, unknown, ID] });
assert.deepEqual(details.items, page.items, "search and details describe a song alike");
assert.deepEqual(details.missing_ids, [unknown], "another song's details never stand in for an unknown id");

const resolve = () => source["media.resolve"]({ track_id: ID, purpose: "preview" });
await assert.rejects(resolve, (error) => error.code === "authentication_required");

const cookies = (token) => ({ KuGoo: `KugooID=12345&NickName=%u5468%u6770&a_id=1014&t=${token}`, kg_mid: "m", kg_dfid: "d", extra: "x" });
const { challenge } = await source["auth.start"]({});
await denied("auth.complete", { challenge, credentials: cookies("stale") }, "session_expired");
const signedIn = await source["auth.complete"]({ challenge, credentials: cookies("good") });
assert.deepEqual(signedIn.session.account, { id: "12345", display_name: "周杰" });
assert.deepEqual(Object.keys(signedIn.credentials), ["KuGoo", "kg_mid", "kg_dfid"]);

song = { play_url: "http://webfs.tx.kugou.com/a.mp3", is_free_part: 0, timelength: 269000, filesize: 4317292, bitrate: 128 };
const { media } = await resolve();
assert.deepEqual([media.url, media.duration_ms, media.bit_rate], ["https://webfs.tx.kugou.com/a.mp3", 269000, 128000]);
assert.deepEqual([requests.at(-1).get("mid"), requests.at(-1).get("dfid"), requests.at(-1).get("userid")], ["m", "d", "12345"]);
song = { ...song, play_url: "https://unlisted.kugou.com/a.mp3", play_backup_url: "https://webfs.kugou.com/a.mp3" };
assert.equal((await resolve()).media.url, "https://webfs.kugou.com/a.mp3");
for (const [change, reason] of [
  [{ is_free_part: 1 }, "trial_clip"],
  [{ play_url: "", play_backup_url: "" }, "no_play_rights"],
  [{ play_backup_url: "" }, "unavailable"],
]) {
  const before = song;
  song = { ...song, ...change };
  assert.equal((await resolve()).refusal.reason, reason);
  song = before;
}

const { lyrics } = await source["lyrics.get"]({ track_id: ID });
assert.equal(
  lyrics.text,
  '<tt xmlns="http://www.w3.org/ns/ttml"><body><div>' +
    '<p begin="29.260s" end="32.790s"><span begin="29.260s" end="29.660s">故事的</span> <span begin="29.960s" end="30.260s">R&amp;B</span></p>' +
    '<p begin="33.000s" end="34.000s"><span begin="33.000s" end="33.500s">男：</span><span begin="33.500s" end="34.000s">花</span></p>' +
    "</div></body></tt>",
  "credits go, duet names stay",
);
candidates = [];
assert.deepEqual(await source["lyrics.get"]({ track_id: ID }), { lyrics: null });

await denied("session.restore", { credentials: cookies("stale") }, "session_expired");
await assert.rejects(resolve, (error) => error.code === "session_expired");

console.log("kugou offline checks passed; the network and a real sign-in are not covered");
