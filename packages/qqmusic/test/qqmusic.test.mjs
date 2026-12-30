// Offline checks of the track mapping, pagination and media resolution rules
// against canned responses shaped like the real QQ Music answers. The network
// and a real sign-in are not covered.
import assert from "node:assert/strict";
import { loadSource } from "openkara-source-kit/testing";

// QRC from QQ Music's format, encrypted with a reference implementation.
const QRC =
  "E61D5133E13F0F0BB28689112D1CBDBEF5623AC1FB75E50311BBC228B6615CEDB14CE2C999A91CF89D1D81ED4245AF87A816EC90F4F1D2AAFB8FAECE7853DC0188CA1393DEC744770C64BD9EE4051F9D6D18B49F75D8468AD473788908190841A26844094C7E3BAE7DDF3E708347C5894A60F5F2F3CAC0BD3ADBA7042182B2BCF264B12856669F037F072FA155EB0DD69635BD2EB8530C7DB065F4DC789D710807D135E1DC901F1D7DA2C2A51084A04BB03A3AA368A51B8B869F5177B41B8DE00C3ED1E13318A4B85E1A5C921E9C2ABBF0239A6C3832E43736FD5C2A3AB76D04FD42201488304A138FC711A2F22E8B288FD776785364DA214A2ECCFE3C196005925350B4B3AA6C4C05DC859F8182D7EDBD95ECC52A7E936A9A4026BFCE54CD1D79A6F3E6351673FDC109910D83267CF9";

const song = { songmid: "0039MnYb0qxYhV", songname: "晴天", albummid: "000MkMni19ClKG", albumname: "叶惠美", interval: 269, language: 0, singer: [{ name: "周杰伦" }] };
const info = { mid: song.songmid, name: "晴天", interval: 269, singer: song.singer, album: { mid: song.albummid, name: "叶惠美" }, file: { media_mid: "003Qui1q2u1Zho", size_320mp3: 10792943, size_128mp3: 4317292 } };

let vkey; // what the next vkey call answers
let totalSize; // size the CDN reports for the next ranged media GET
let lyrics; // what the next lyrics call answers
let profileCookie; // cookie header of the last sign-in check
let nick = "Listener";
let refused = false; // whether QQ Music refuses searches
let asked; // the last search request
const requested = [];
function respond({ url, body, headers }) {
  requested.push(url);
  if (url.includes("RS02003Qui1q2u1Zho")) return { status: 206, headers: { "content-range": `bytes 0-0/${totalSize}` } };
  if (url.includes("fcg_get_profile_homepage")) {
    profileCookie = headers.cookie;
    return { body: { code: 0, data: { creator: { nick } } } };
  }
  if (url.includes("smartbox_new")) return { body: { code: 0, data: { song: { itemlist: [{ mid: info.mid }] } } } };
  const req = JSON.parse(body);
  if (req.req_0?.method === "DoSearchForQQMusicDesktop") {
    asked = req;
    if (refused) return { body: { code: 0, req_0: { code: 2001, data: { body: { song: { list: [] } }, meta: { is_filter: -12 } } } } };
    const page = req.req_0.param.page_num;
    const list = [{ ...info, language: 0 }, { mid: "", name: "x", singer: [] }];
    return { body: { code: 0, req_0: { code: 0, data: { body: { song: { list } }, meta: { nextpage: page < 3 ? page + 1 : -1, is_filter: 0 } } } } };
  }
  if (req.req_0?.method === "GetPlayLyricInfo") return { body: { code: 0, req_0: { code: 0, data: lyrics } } };
  if (req.req_0) return { body: { code: 0, req_0: { data: vkey } } };
  const t0 = req.t0.param.song_mid === info.mid ? { code: 0, data: { track_info: info } } : { code: 404, data: { track_info: { mid: "" } } };
  return { body: { code: 0, t0 } };
}

const { call: run } = await loadSource(new URL("..", import.meta.url).pathname, { respond });
const denied = (method, params, code) => assert.rejects(run(method, params), { code });

const page = await run("search", { query: "晴天", cursor: null });
assert.equal(page.items.length, 1, "items without an id are dropped");
assert.equal(page.items[0].artwork.url, "https://y.gtimg.cn/music/photo_new/T002R300x300M000000MkMni19ClKG.jpg");
assert.deepEqual(page.items[0].languages, ["zh"]);
assert.equal(page.next_cursor, "30");
assert.equal((await run("search", { query: "晴天", cursor: "60" })).next_cursor, null);
assert.equal(asked.req_0.param.page_num, 3);
assert.equal(asked.comm.uin, "0");
refused = true;
const suggestions = await run("search", { query: "晴天", cursor: null });
assert.deepEqual([suggestions.items.map((track) => track.id), suggestions.next_cursor], [[info.mid], null]);
await denied("search", { query: "晴天", cursor: "30" }, "rate_limited");
refused = false;
await denied("search", { query: "晴天", cursor: "x" }, "invalid_cursor");

const got = await run("tracks.get", { track_ids: [info.mid, info.mid] });
assert.deepEqual(got.items.map((track) => track.id), [info.mid]);
assert.ok(!("languages" in got.items[0]), "a song without a known language says nothing");
assert.deepEqual((await run("tracks.get", { track_ids: ["missing"] })).missing_ids, ["missing"]);
await denied("playlists", { cursor: null }, "authentication_required");

const lyricsOf = async (data) => {
  lyrics = data;
  return (await run("lyrics.get", { track_id: info.mid })).lyrics;
};
const ttml = await lyricsOf({ qrc: 1, lyric: QRC });
assert.equal(ttml.format, "ttml");
assert.equal(
  ttml.text,
  '<tt xmlns="http://www.w3.org/ns/ttml"><body><div>' +
    '<p begin="29.260s" end="32.790s"><span begin="29.260s" end="29.660s">故事的</span> <span begin="29.660s" end="30.000s">R&amp;B</span></p>' +
    '<p begin="33.000s" end="34.000s"><span begin="33.000s" end="33.500s">男：</span><span begin="33.500s" end="34.000s">花(Live)</span></p>' +
    "</div></body></tt>",
  "credits are dropped, also after a quote that QQ Music leaves unescaped",
);
const base64 = (text) => Buffer.from(text).toString("base64");
assert.deepEqual(await lyricsOf({ qrc: 0, lyric: base64("[ti:晴天]\n[00:00.00]晴天 - 周杰伦\n[00:02.25]词：周杰伦\n[00:29.26]故事的小黄花\n[00:32.71]\n") }), {
  format: "lrc",
  text: "[00:29.26]故事的小黄花\n",
});
// A singer's name and a first line with a dash are sung; only credits are not.
assert.equal((await lyricsOf({ qrc: 0, lyric: base64("[00:01.00]制作人 Produced by：甲\n[00:02.00]周杰伦：故事的小黄花\n") })).text, "[00:02.00]周杰伦：故事的小黄花\n");
assert.equal((await lyricsOf({ qrc: 0, lyric: base64("[00:10.00]Hello - goodbye\n[00:12.00]Stay\n") })).text, "[00:10.00]Hello - goodbye\n[00:12.00]Stay\n");
assert.equal(await lyricsOf({ qrc: 0, lyric: base64("[00:00:00]此歌曲为没有填词的纯音乐，请您欣赏") }), null);
assert.equal(await lyricsOf({ qrc: 0, lyric: "" }), null);
await denied("lyrics.get", { track_id: "../x" }, "invalid_request");

await denied("media.resolve", { track_id: info.mid, purpose: "preview" }, "authentication_required");
await run("session.restore", { credentials: { uin: "o0123456", qm_keyst: "Q_H_L_key" } });
await run("search", { query: "晴天", cursor: null });
assert.deepEqual([asked.comm.uin, asked.comm.authst, asked.comm.tmeLoginType], ["123456", "Q_H_L_key", 2]);
const resolve = (purpose = "import") => run("media.resolve", { track_id: info.mid, purpose });
const granted = { sip: ["http://aqqmusic.tc.qq.com/"], expiration: 80400, midurlinfo: [{ purl: "" }, { purl: "RS02003Qui1q2u1Zho.mp3?vkey=1" }] };

vkey = { sip: [], midurlinfo: [{ purl: "" }, { purl: "" }] };
assert.equal((await resolve()).refusal.reason, "no_play_rights");

vkey = { ...granted, sip: ["http://unlisted.stream.qqmusic.qq.com/"] };
assert.equal((await resolve()).refusal.reason, "unavailable");

vkey = granted;
totalSize = 960887;
assert.equal((await resolve("preview")).refusal.reason, "trial_clip");

totalSize = info.file.size_128mp3;
const media = (await resolve()).media;
assert.equal(media.url, "https://aqqmusic.tc.qq.com/RS02003Qui1q2u1Zho.mp3?vkey=1");
assert.deepEqual([media.file_extension, media.bit_rate, media.size_bytes], ["mp3", 128000, info.file.size_128mp3]);
const challenge = (await run("auth.start", {})).challenge;
const wechat = await run("auth.complete", {
  challenge,
  credentials: { wxuin: "1152921504000000001", qm_keyst: "W_X_key" },
});
assert.deepEqual(wechat.credentials, { uin: "1152921504000000001", qm_keyst: "W_X_key" }, "a WeChat account is stored as uin");
assert.equal(wechat.session.account.id, "1152921504000000001");
nick = "\u200b\u3000";
const blank = await run("session.restore", { credentials: { uin: "1152921504000000001", qm_keyst: "W_X_key" } });
assert.equal(blank.account.display_name, "QQ 1152921504000000001", "an invisible nickname falls back to the id");
nick = "Listener";
assert.match(profileCookie, /^uin=1152921504000000001; .*tmeLoginType=1$/);
await run("session.restore", { credentials: { uin: "o0123456", qm_keyst: "Q_H_L_key" } });
assert.match(profileCookie, /^uin=o0123456; .*tmeLoginType=2$/);
