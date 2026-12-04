import test from "node:test";
import assert from "node:assert/strict";
import { createSource } from "../src/main.mjs";
import { createState } from "../src/state.mjs";
import { readKit } from "../src/kit.mjs";
import { lyricsFrom } from "../src/lyrics.mjs";
import { parseXml, descendants, textOf } from "../src/xml.mjs";
import { host, start, signIn, approved, session, response, apiError } from "./support.mjs";
import { kitBytes, rangeReply, stream, songXml, syllable } from "./media-fixtures.mjs";

test("stale challenge polling and cancellation preserve a newer challenge and signed-in session", async () => {
  const h = host(), state = createState(), source = createSource(h, state);
  const a = await start(source, h), b = await start(source, h);
  const epoch = state.epoch, challenge = state.challenge;
  for (const id of [a.challenge, "unknown", undefined])
    for (const method of ["auth.poll", "auth.cancel"]) {
      await assert.rejects(source[method]({ challenge: id }), { code: "challenge_expired" });
      assert.equal(state.challenge, challenge);
      assert.equal(state.epoch, epoch);
    }
  h.queue.push(approved, session());
  await source["auth.poll"]({ challenge: b.challenge });
  const credentials = state.credentials, signedEpoch = state.epoch, calls = h.calls.length;
  for (const id of [a.challenge, b.challenge])
    for (const method of ["auth.poll", "auth.cancel"]) {
      await assert.rejects(source[method]({ challenge: id }), { code: "challenge_expired" });
      assert.equal(state.credentials, credentials);
      assert.equal(state.epoch, signedEpoch);
      assert.equal(state.session.state, "signed_in");
    }
  assert.equal(h.calls.length, calls);
});

test("every non-cancelled restore verification or refresh failure expires the session", async () => {
  for (const refresh of [false, true])
    for (const bad of [response("<unexpected/>"), { status: 200, body: "<broken" },
      response("<session><user_id>0</user_id></session>"), apiError("UNEXPECTED")]) {
      const h = host(), state = createState(), source = createSource(h, state);
      const { credentials } = await signIn(source, h);
      if (refresh) h.queue.push(apiError("INVALID_SESSION"));
      h.queue.push(bad);
      await assert.rejects(source["session.restore"]({ credentials }), { code: "session_expired" });
      assert.equal(state.session.state, "expired");
      assert.equal(state.credentials, null);
    }
});

test("a transport failure while restoring keeps the saved session", async () => {
  for (const refresh of [false, true])
    for (const bad of [{ status: 503, body: "" }, () => { throw new Error("fixture transport"); }]) {
      const h = host(), state = createState(), source = createSource(h, state);
      const { credentials } = await signIn(source, h);
      if (refresh) h.queue.push(apiError("INVALID_SESSION"));
      h.queue.push(bad);
      await assert.rejects(source["session.restore"]({ credentials }), { code: "network" });
      assert.equal(state.session.state, "signed_in");
      assert.equal(state.credentials, credentials);
    }
});

test("cancelled restore failures never expire a newer state", async () => {
  for (const refresh of [false, true]) {
    const h = host(), state = createState(), source = createSource(h, state);
    const { credentials } = await signIn(source, h);
    if (refresh) h.queue.push(apiError("INVALID_SESSION"));
    h.queue.push(async () => {
      await source["auth.sign_out"]({});
      return { status: 200, body: "<broken" };
    });
    await assert.rejects(source["session.restore"]({ credentials }), { code: "cancelled" });
    assert.equal(state.session.state, "signed_out");
  }
});

for (const cold of [false, true])
  test(`curated summaries survive first and repeated continuation pages (${cold ? "cold" : "listed"})`, async () => {
    const h = host(), state = createState(), source = createSource(h, state);
    await signIn(source, h);
    const summary = { id: "pl:9", name: "Fixture curated", description: "Fixture description",
      artwork: { url: "https://cdnaws.recis.io/i/api/cover-9/sq250.jpg", headers: {}, expires_at: null },
      track_count: 2 };
    let lookups = 0;
    h.request = async wire => {
      h.calls.push(wire);
      const url = new URL(wire.url);
      if (url.pathname === "/setlist/list") return response("<list/>");
      if (url.pathname === "/playlist/list") {
        lookups++;
        const cat = url.searchParams.get("cat"), offset = Number(url.searchParams.get("offset"));
        if (cat === "popularity") return response('<playlists total="0"/>');
        if (cat === "theme" && offset === 0)
          return response('<playlists total="2"><playlist id="8" title="Other"/></playlists>');
        if (cat === "theme") return response('<playlists total="2"><playlist id="9" title="Fixture curated" image_id="cover-9" nb_items="2"><description>Fixture description</description></playlist></playlists>');
        return response('<playlists total="0"/>');
      }
      if (url.pathname === "/song/list") {
        const id = Number(url.searchParams.get("offset")) + 1;
        return response(`<list total="2"><song id="${id}"/></list>`);
      }
      assert.equal(url.pathname, "/song/info");
      return response('<song id="1"><title>One</title></song><song id="2"><title>Two</title></song>');
    };
    if (!cold) assert.deepEqual((await source.playlists({})).items.find(p => p.id === "pl:9"), summary);
    const first = await source["playlist.tracks"]({ playlist_id: "pl:9" });
    assert.deepEqual(first.playlist, summary);
    assert.deepEqual(state.curated.get("pl:9"), summary);
    const before = lookups;
    state.curated.clear(); // Continuations must use their own saved summary.
    for (let n = 0; n < 2; n++) {
      const next = await source["playlist.tracks"]({ playlist_id: "pl:9", cursor: first.next_cursor });
      assert.deepEqual(next.playlist, summary);
      assert.deepEqual(next.items.map(t => t.id), ["2"]);
    }
    assert.equal(lookups, before);
    state.curated.set("pl:9", summary);
    await source["auth.sign_out"]({});
    assert.equal(state.curated.size, 0);
  });

test("cold curated lookup terminates on unbounded upstream pagination", async () => {
  const h = host(), source = createSource(h);
  await signIn(source, h);
  let calls = 0;
  h.request = async () => {
    calls++;
    assert.ok(calls <= 60, "curated lookup must be bounded");
    return response('<playlists total="999999"><playlist id="8" title="Other"/></playlists>');
  };
  await assert.rejects(source["playlist.tracks"]({ playlist_id: "pl:9" }), { code: "not_found" });
});

test("mux rejects impossible payload sums and non-sequential offsets for every entry", async () => {
  for (const variant of ["sum", "xml-gap", "xml-repeat", "stem-gap", "stem-repeat"]) {
    const h = host();
    h.encoding.utf8Decode = b => new TextDecoder().decode(b);
    const bytes = kitBytes(h.encoding.utf8Encode);
    const view = new DataView(bytes.buffer);
    const directoryEnd = 29;
    const firstSize = view.getUint32(directoryEnd + 1);
    const audioAt = directoryEnd + 9 + firstSize;
    if (variant === "sum") view.setUint32(10, bytes.length);
    if (variant === "xml-gap") view.setUint32(directoryEnd + 5, 1);
    if (variant === "xml-repeat") {
      const audioSize = view.getUint32(audioAt + 1);
      view.setUint32(audioAt + 9 + audioSize + 5, 0);
    }
    if (variant === "stem-gap") view.setUint32(audioAt + 5, 1);
    if (variant === "stem-repeat") {
      // Split the first audio chunk into two, repeating its file offset.
      const n = view.getUint32(audioAt + 1);
      view.setUint32(audioAt + 1, n - 9);
      bytes.set([2, 0, 0, 0, 1, 0, 0, 0, 0], audioAt + n);
    }
    h.request = async wire => rangeReply(bytes, wire);
    await assert.rejects(readKit(h, stream, () => {}), { code: "invalid_response" }, variant);
  }
});

test("untimed syllables return null; half-present, empty and malformed timestamps fail", () => {
  const wrap = s => parseXml(`<karaoke><page><line><word>${s}</word></line></page></karaoke>`);
  assert.equal(lyricsFrom(wrap("<syllabe><text>Untimed</text></syllabe>"), []), null);
  for (const s of [
    "<syllabe><start>00:00:01,000</start><text>Half</text></syllabe>",
    "<syllabe><end>00:00:02,000</end><text>Half</text></syllabe>",
    "<syllabe><start/><end/><text>Empty</text></syllabe>",
    syllable("Malformed", "bad"),
  ]) assert.throws(() => lyricsFrom(wrap(s), []), { code: "invalid_response" });
  const mixed = lyricsFrom(wrap(`<syllabe><text>Untimed</text></syllabe>${syllable("Timed")}`), []);
  assert.equal(textOf(descendants(parseXml(mixed.text), "p")[0]), "Timed");
});

test("unindexed duet tracks cannot consume a later explicit lead reservation", () => {
  const xml = parseXml(songXml().replace(
    '<kfntrack id="1" caption="Alice &amp; Co" file_index="4"/><kfntrack id="2" caption="Bob"/>',
    '<kfntrack id="2" caption="Bob"/><kfntrack id="1" caption="Alice &amp; Co" file_index="4"/>'));
  const stems = [{ entry_id: 4, role: "lead_vocal" }, { entry_id: 5, role: "lead_vocal" }];
  const out = parseXml(lyricsFrom(xml, stems).text);
  assert.deepEqual(descendants(out, "ttm:agent").map(a => [a.attributes["xml:id"], textOf(a)]),
    [["v1", "Alice & Co"], ["v2", "Bob"]]);
  assert.deepEqual(descendants(out, "p").slice(0, 2).map(p => p.attributes["ttm:agent"]), ["v1", "v2"]);
});

test("overlapping dedicated backing lines remain independent paragraphs", () => {
  const xml = parseXml(`<karaoke><kfntracks><kfntrack id="10"/></kfntracks><page kfntrackid="10">
    <line><word>${syllable("First", "00:00:01,000", "00:00:03,000")}</word></line>
    <line><word>${syllable("Second", "00:00:02,000", "00:00:04,000")}</word></line>
    </page></karaoke>`);
  const out = parseXml(lyricsFrom(xml, []).text), lines = descendants(out, "p");
  assert.equal(lines.length, 2);
  assert.deepEqual(lines.map(p => descendants(p, "span").filter(s => s.attributes["ttm:role"] === "x-bg").map(textOf)),
    [["First"], ["Second"]]);
});
