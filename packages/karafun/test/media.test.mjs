import test from "node:test";
import assert from "node:assert/strict";
import { createSource } from "../src/main.mjs";
import { createState } from "../src/state.mjs";
import { parseXml, descendants, textOf } from "../src/xml.mjs";
import { host, response, signIn, apiError, session } from "./support.mjs";
import { kitBytes, songXml, stream, rangeReply, syllable } from "./media-fixtures.mjs";
import { stemsFrom } from "../src/kit.mjs";

async function setup(kind = "duet", xml = songXml(kind)) {
  const h = host(), state = createState(), source = createSource(h, state);
  h.encoding.utf8Decode = (b) => new TextDecoder("utf-8", { fatal: true }).decode(b);
  await signIn(source, h);
  const bytes = kitBytes(h.encoding.utf8Encode, xml);
  const request = (extra = "", url = stream) => response(`<song free="0" ${extra}><stream>${url}</stream><tracks><track type="ld" index="4" caption="Alice &amp; Co"/><track type="ld" index="5" caption="Bob"/></tracks></song>`);
  function enqueue(id = "1") {
    h.queue.push(request());
    // The Range handler consumes only actual network requests, not unused queue entries.
    h.queue.push(wire => rangeReply(bytes, wire), wire => rangeReply(bytes, wire));
  }
  return { h, state, source, bytes, request, enqueue };
}
const resolve = (source, id = "1") => source["media.resolve"]({ track_id: id, purpose: "preview" });
const lyrics = (source, id = "1") => source["lyrics.get"]({ track_id: id });

for (const [kind, count] of [["two", 2], ["solo", 3], ["duet", 4]]) {
  test(`bounded sequential XML chunk reassembly maps ${kind} stems`, async () => {
    const { source, h, enqueue, bytes } = await setup(kind);
    enqueue();
    const result = await resolve(source);
    assert.equal(result.kind, "multitrack");
    assert.equal(result.stems.length, count);
    assert.equal(result.container.format, "kit_mux_v1");
    assert.equal(result.container.size_bytes, bytes.length);
    assert.equal(result.container.duration_ms, 180500);
    assert.equal(result.stems[0].role, "accompaniment");
    if (kind === "duet") assert.deepEqual(result.stems.slice(2).map(s => [s.id, s.label]), [["lead_vocal_0", "Alice & Co"], ["lead_vocal_1", "Bob"]]);
    const ranges = h.calls.filter(c => c.responseType === "bytes");
    assert.ok(ranges.length >= 2);
    assert.ok(ranges.every(c => Number(c.headers.Range.split("-")[1]) - Number(c.headers.Range.split("=")[1].split("-")[0]) < 65536));
    assert.ok(ranges.reduce((n, c) => n + rangeReply(bytes, c).body.length, 0) < 8 * 1024 * 1024);
  });
}
test("duplicate lead captions keep the first caption for an entry", () => {
  const xml = parseXml('<karaoke><files><file index="2" label="ins.ogg"/><file index="4" label="ld.ogg"/></files></karaoke>');
  const request = parseXml('<song><tracks><track type="ld" index="4" caption="First"/><track type="ld" index="4" caption="Second"/></tracks></song>');
  const stems = stemsFrom(xml, request, [[1, 1], [2, 10], [4, 20]]);
  assert.equal(stems.find(s => s.role === "lead_vocal").label, "First");
});
test("live song.xml layout reads duration from nested karaoke, then from the request length", async () => {
  const nested = songXml().replace('<karaoke duration="180.5">', '<root><karaoke version="1" duration="301.5">').replace(/<\/karaoke>$/, "</karaoke></root>");
  const live = await setup("duet", nested);
  live.enqueue();
  const result = await resolve(live.source);
  assert.equal(result.container.duration_ms, 301500);
  assert.equal(result.stems.length, 4);
  assert.equal((await lyrics(live.source)).lyrics.format, "ttml");
  const bare = await setup("duet", nested.replace(' duration="301.5"', ""));
  bare.h.queue.push(response(`<song len="299" free="0"><stream>${stream}</stream></song>`));
  bare.h.queue.push(wire => rangeReply(bare.bytes, wire), wire => rangeReply(bare.bytes, wire));
  assert.equal((await resolve(bare.source)).container.duration_ms, 299000);
});
test("duet variants in <mods> do not repeat the lyrics", async () => {
  const main = songXml();
  const plain = await setup("duet", main);
  plain.enqueue();
  const expected = (await lyrics(plain.source)).lyrics.text;
  const variant = `<mod>${main.replace(/<files>.*<\/files>/, "")}</mod>`;
  const live = await setup("duet", `<root>${main}<mods>${variant}${variant}</mods></root>`);
  live.enqueue();
  assert.equal((await lyrics(live.source)).lyrics.text, expected);
});
test("the fourth kit byte is the directory entry count", async () => {
  for (const [count, valid] of [[5, true], [0, false], [6, false]]) {
    const { source, h, request, bytes } = await setup();
    const variant = bytes.slice();
    variant[3] = count;
    h.queue.push(request(), wire => rangeReply(variant, wire), wire => rangeReply(variant, wire));
    if (valid) assert.equal((await resolve(source)).kind, "multitrack");
    else await assert.rejects(resolve(source), { code: "invalid_response" });
  }
});
test("all trial indicators refuse without a Range call, including zero previewstartsec", async () => {
  const { h, source, request } = await setup();
  for (const wire of [request('preview="1"'), response('<song><previewstartsec>0</previewstartsec><stream>ignored</stream></song>'), request("", stream.replace(".kit", "_pv.kit") + "?token=fixture")]) {
    h.queue.push(wire);
    assert.equal((await resolve(source)).refusal.reason, "trial_clip");
  }
  assert.equal(h.calls.filter(c => c.responseType === "bytes").length, 0);
  await assert.rejects(source["media.resolve"]({ track_id: "1", purpose: "import" }), { code: "unsupported_operation" });
});
test("rights, unavailable, concurrent sessions and session refresh have distinct results", async () => {
  const { h, source, request } = await setup();
  for (const [code, reason] of [["NO_PLAY_RIGHTS", "no_play_rights"], ["SONG_NOT_FOUND", "unavailable"]]) {
    h.queue.push(apiError(code));
    assert.equal((await resolve(source)).refusal.reason, reason);
  }
  for (const code of ["TOO_MANY_CONNECTIONS", "CONCURRENT_SESSION"]) {
    h.queue.push(apiError(code));
    await assert.rejects(resolve(source), { code: "busy" });
  }
  h.queue.push(apiError("INVALID_SESSION"), session("42", "S", "refreshed"), request('preview="1"'));
  assert.equal((await resolve(source)).refusal.reason, "trial_clip");
  h.queue.push(apiError("INVALID_SESSION"), apiError("INVALID_PASSWORD"));
  await assert.rejects(resolve(source), { code: "session_expired" });
  const free = await setup();
  free.state.credentials.plan = "F";
  free.h.queue.push(free.request());
  assert.equal((await resolve(free.source)).refusal.reason, "no_play_rights");
});
test("TTML preserves syllable timing, natural word spacing, duet agents and backing vocals", async () => {
  const { source, h, enqueue } = await setup();
  enqueue();
  await resolve(source);
  const calls = h.calls.length;
  const result = await lyrics(source);
  assert.equal(h.calls.length, calls);
  assert.equal(result.lyrics.format, "ttml");
  const xml = parseXml(result.lyrics.text);
  const agents = descendants(xml, "ttm:agent");
  assert.deepEqual(agents.map(n => [n.attributes["xml:id"], textOf(n)]), [["v1", "Alice & Co"], ["v2", "Bob"]]);
  const lines = descendants(xml, "p");
  assert.equal(lines[0].attributes["ttm:agent"], "v1");
  assert.equal(lines[1].attributes["ttm:agent"], "v2");
  const spans = descendants(lines[0], "span");
  assert.deepEqual(spans.slice(0, 3).map(textOf), ["Hel", "lo ", "& <world>"]);
  assert.equal(spans[1].attributes.begin, "00:00:01.500");
  assert.equal(lines[0].attributes.end, "00:00:03.000");
  assert.ok(descendants(xml, "span").some(n => n.attributes["ttm:role"] === "x-bg"));
});
test("empty lyrics return null and invalid timing fails cleanly", async () => {
  const empty = await setup("solo", '<karaoke><files><file index="2" label="ins.ogg"/></files></karaoke>');
  empty.enqueue();
  assert.equal((await lyrics(empty.source)).lyrics, null);
  const untimed = await setup("solo", '<karaoke><files><file index="2" label="ins.ogg"/></files><page><line><word><syllabe><text>Untimed</text></syllabe></word></line></page></karaoke>');
  untimed.enqueue();
  assert.deepEqual(await lyrics(untimed.source), { lyrics: null });
  const invalid = await setup("solo", `<karaoke><files><file index="2" label="ins.ogg"/></files><page><line><word>${syllable("bad", "00:00:03,000", "00:00:01,000")}</word></line></page></karaoke>`);
  invalid.enqueue();
  await assert.rejects(lyrics(invalid.source), { code: "invalid_response" });
});
test("cache is TTL, byte/count bounded, user-scoped and cleared on sign-out", async () => {
  const { source, h, state, enqueue, request } = await setup();
  enqueue(); await lyrics(source);
  const cached = h.calls.length;
  h.queue.push(request());
  await resolve(source); assert.equal(h.calls.length, cached + 1);
  const originalNow = Date.now;
  try {
    const now = originalNow();
    Date.now = () => now + 6 * 60 * 1000;
    enqueue(); await resolve(source);
  } finally { Date.now = originalNow; }
  state.credentials.user_id = "43";
  enqueue(); await resolve(source);
  for (let i = 2; i <= 10; i++) { enqueue(); await resolve(source, String(i)); }
  assert.ok(state.xmlCache.size <= 8);
  await source["auth.sign_out"]({});
  assert.equal(state.xmlCache.size, 0);
  await assert.rejects(lyrics(source), { code: "authentication_required" });
});
test("sign-out during Range cannot repopulate cache or return playable media", async () => {
  const { source, h, state, bytes, request } = await setup();
  h.queue.push(request(), async wire => {
    await source["auth.sign_out"]({});
    return rangeReply(bytes, wire);
  });
  await assert.rejects(resolve(source), { code: "cancelled" });
  assert.equal(state.xmlCache.size, 0);
});
test("malformed mux, hostile origin, ignored/mismatched Range and transport errors are sanitized", async () => {
  for (const variant of ["magic", "size", "offset", "overlap", "truncated", "range", "ignored", "network", "origin"]) {
    const f = await setup();
    if (variant === "magic") f.bytes[0] = 0;
    if (variant === "size") f.bytes.set([0x7f, 0xff, 0xff, 0xff], 5);
    if (variant === "offset") f.bytes.set([0xff, 0xff, 0xff, 0xff], 34);
    if (variant === "overlap") {
      const view = new DataView(f.bytes.buffer);
      const audioAt = 29 + 9 + view.getUint32(30);
      const secondXmlAt = audioAt + 9 + view.getUint32(audioAt + 1);
      view.setUint32(secondXmlAt + 5, 0);
    }
    f.h.queue.push(f.request("", variant === "origin" ? "https://untrusted.invalid/fixture.kit" : stream));
    const bytes = variant === "truncated" ? f.bytes.slice(0, -100) : f.bytes;
    f.h.queue.push(...Array.from({ length: 5 }, () => wire => {
      if (variant === "network") throw new Error("secret fixture token");
      const r = rangeReply(bytes, wire);
      if (variant === "range") r.headers["content-range"] = "bytes 1-2/3";
      if (variant === "ignored") r.status = 200;
      return r;
    }));
    await assert.rejects(resolve(f.source), error => {
      assert.ok(["invalid_response", "network"].includes(error.code), variant);
      assert.ok(!error.message.includes("secret"));
      return true;
    }, variant);
  }
});
