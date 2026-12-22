// This suite runs inside the host's real rquickjs sandbox, not Node.
import source, { createSource } from "../dist/entry.mjs";
import { parseXml, textOf } from "../src/xml.mjs";
import { kitContainer, songXml, stream, rangeReply, syllable } from "./media-fixtures.mjs";
import { lyricsFrom } from "../src/lyrics.mjs";

let active;
const mediaRequest = () => ok(`<song><stream>${stream}</stream><tracks><track type="ld" index="4" caption="Alice &amp; Co"/><track type="ld" index="5" caption="Bob"/></tracks></song>`);

function check(condition) {
  if (!condition) throw new Error("External source runtime contract failed.");
}
const ok = (body) => ({
  status: 200,
  body: `<response status="OK">${body}</response>`,
});
const session = (id = "42", sk = "fixture-sk") =>
  ok(
    `<session><key>${sk}</key><user_id>${id}</user_id><plan>S</plan><use_full_catalog>0</use_full_catalog></session>`,
  );
const song = (id) =>
  `<song id="${id}" len="120"><title>Fixture song</title><artist>Fixture artist</artist><keys>G</keys><image id="fixture"/></song>`;
const DUET_LINES = [
  { time_ms: 1000, text: "Hello & <world>", words: [
    { time_ms: 1000, end_ms: 1500, text: "Hel", roman: null },
    { time_ms: 1500, end_ms: 2000, text: "lo", roman: null },
    { time_ms: 2000, end_ms: 3000, text: "& <world>", roman: null },
  ], bg_words: [{ time_ms: 1000, end_ms: 1500, text: "Oh", roman: null }],
    section: null, roman: null, agent: { id: "v1", label: "Alice & Co", slot: "Singer1" } },
  { time_ms: 4000, text: "Second", words: [
    { time_ms: 4000, end_ms: 5000, text: "Second", roman: null },
  ], bg_words: null, section: null, roman: null,
    agent: { id: "v2", label: "Bob", slot: "Singer2" } },
];
const LEAD_STEMS = [
  { entry_id: 4, role: "lead_vocal", label: "Alice & Co" },
  { entry_id: 5, role: "lead_vocal", label: "Bob" },
];
const backingLine = (text, start, end) =>
  `<line><word>${syllable(text, start, end)}</word></line>`;

// Both cases go through OpenKara's real `ttml_parser` in the host test.
function lyricCases() {
  const reversed = songXml().replace(
    '<kfntrack id="1" caption="Alice &amp; Co" file_index="4"/><kfntrack id="2" caption="Bob"/>',
    '<kfntrack id="2" caption="Bob"/><kfntrack id="1" caption="Alice &amp; Co" file_index="4"/>',
  );
  const backing = `<karaoke><kfntracks><kfntrack id="10"/></kfntracks><page kfntrackid="10">${backingLine("First", "00:00:01,000", "00:00:03,000")}${backingLine("Second", "00:00:02,000", "00:00:04,000")}</page></karaoke>`;
  return [
    {
      name: "unindexed duet track keeps the explicit lead reservation",
      text: lyricsFrom(parseXml(reversed), [
        { entry_id: 3, role: "backing_vocal", label: null },
        ...LEAD_STEMS,
      ]).text,
      expected: DUET_LINES,
    },
    {
      name: "overlapping dedicated backing lines keep every word",
      text: lyricsFrom(parseXml(backing), []).text,
      expected: [
        { time_ms: 1000, text: "First", words: null,
          bg_words: [{ time_ms: 1000, end_ms: 3000, text: "First", roman: null }],
          section: null, roman: null },
        { time_ms: 2000, text: "Second", words: null,
          bg_words: [{ time_ms: 2000, end_ms: 4000, text: "Second", roman: null }],
          section: null, roman: null },
      ],
    },
  ];
}

async function run() {
  const queue = [],
    calls = [];
  const fixture = createSource({
    crypto: openkara.crypto,
    encoding: openkara.encoding,
    request: async (wire) => {
      calls.push(wire);
      if (!queue.length) throw new Error("Unexpected fixture request.");
      const next = queue.shift();
      return typeof next === "function" ? next(wire) : next;
    },
  });
  check(source.describe({ protocol_majors: [2] }).protocol.minor === 4);
  check(textOf(parseXml('<a x="&quot;"><b/>A&amp;B<![CDATA[<c>]]></a>')) === "A&B<c>");
  queue.push(
    session("0"),
    ok('<remote_login code="0000" url="https://www.karafun.com/connect?code=0000"/>'),
  );
  const qr = await fixture["auth.start"]({});
  check(qr.presentation.content === qr.presentation.qr_text);
  queue.push(ok('<remote_login status="waiting"/>'));
  check((await fixture["auth.poll"]({ challenge: qr.challenge })).state === "pending");
  queue.push(
    ok(
      '<remote_login status="done"><user id="42" login="fixture" pwd="fixture-hash"/></remote_login>',
    ),
    session(),
  );
  const done = await fixture["auth.poll"]({ challenge: qr.challenge });
  check(done.state === "complete" && done.session.state === "signed_in");
  check(fixture.entitlement({ free: "0" }) === null);
  const fresh = createSource({
    crypto: openkara.crypto,
    encoding: openkara.encoding,
    request: async () => queue.shift(),
  });
  queue.push(
    {
      status: 200,
      body: '<response status="Error"><error action="restart">INVALID_SESSION</error></response>',
    },
    session("42", "fresh-key"),
  );
  check((await fresh["session.restore"]({ credentials: done.credentials })).state === "signed_in");
  queue.push(ok("<list/>"));
  await fixture.api(
    "/song/info",
    { query: "!'()* 中文" },
    { form: { song: "1,2" }, now: 1700000000000 },
  );
  const wire = calls[calls.length - 1];
  check(wire.url.includes("query=%21%27%28%29%2A%20%E4%B8%AD%E6%96%87&sk="));
  check(/^[a-f0-9]{64}$/.test(wire.headers["X-Request-Signature"]));
  check(wire.body === "song=1%2C2");
  queue.push(ok('<list total_found="2"><song id="1"/></list>'), ok('<list total="1"><song id="1"/></list>'), ok(song("1")), ok('<list total_found="2"><song id="2"/></list>'));
  const page = await fixture.search({ query: "fixture" });
  check(page.items[0].key === "G" && page.items[0].liked && page.next_cursor);
  check(page.items[0].artwork.url.endsWith("/fixture/sq250.jpg"));
  const beforeInvalid = calls.length;
  try {
    await fixture.search({ query: "other", cursor: page.next_cursor });
    check(false);
  } catch (error) {
    check(error.code === "invalid_cursor");
  }
  check(calls.length === beforeInvalid);
  queue.push(ok('<list total="1"><song id="1"/></list>'), ok(song("1")));
  check((await fixture.liked_tracks({})).items.length === 1);
  queue.push(ok(song("2") + song("1")));
  check((await fixture["tracks.get"]({ track_ids: ["1", "2", "3"] })).missing_ids[0] === "3");
  queue.push(
    ok('<list><setlist id="9"/></list>'),
    ok(
      '<list><setlist id="9"><caption>Fixture setlist</caption><items><song><id>1</id></song></items></setlist></list>',
    ),
    ok('<list total="385"><song id="1"/></list>'),
    ok('<playlists total="0"/>'),
    ok('<playlists total="1"><playlist id="8" title="Fixture curated" image_id="cover-8" nb_items="2"><description>Fixture description</description></playlist></playlists>'),
    ok('<playlists total="1"><playlist id="8"/></playlists>'),
    ok('<styles><style filter="st_38" count="9" image_id="genre">Rock</style></styles>'),
    ok(song("1")),
  );
  const playlists = await fixture.playlists({});
  check(playlists.items[0].id === "setlist:9" && playlists.items[2].id === "pl:8" && playlists.items[3].section === "genres");
  queue.push(
    ok(
      '<list><setlist id="9"><caption>Fixture setlist</caption><items><song><id>1</id></song></items></setlist></list>',
    ),
    ok(song("1")),
  );
  check(
    (await fixture["playlist.tracks"]({ playlist_id: "setlist:9" })).playlist.name ===
      "Fixture setlist",
  );
  const curated = playlists.items[2];
  check(curated.name === "Fixture curated" && curated.description === "Fixture description");
  check(curated.artwork.url.endsWith("/cover-8/sq500.jpg") && curated.track_count === 2);
  queue.push(ok('<list total="2"><song id="2"/></list>'), ok(song("2")));
  const curatedFirst = await fixture["playlist.tracks"]({ playlist_id: "pl:8" });
  check(curatedFirst.items[0].id === "2" && curatedFirst.next_cursor);
  check(JSON.stringify(curatedFirst.playlist) === JSON.stringify(curated));
  queue.push(ok('<list total="2"><song id="3"/></list>'), ok(song("3")));
  const curatedNext = await fixture["playlist.tracks"]({
    playlist_id: "pl:8", cursor: curatedFirst.next_cursor,
  });
  check(curatedNext.items[0].id === "3" && curatedNext.next_cursor === null);
  check(JSON.stringify(curatedNext.playlist) === JSON.stringify(curated));
  let container;
  for (const [kind, count] of [["two", 2], ["solo", 3], ["duet", 4]]) {
    const built = kitContainer(openkara.encoding.utf8Encode, songXml(kind));
    const bytes = built.bytes;
    queue.push(mediaRequest(), rangeReply(bytes, {headers: {Range: "bytes=0-65535"}, responseType: "bytes"}));
    // Keep this fixture independent of the reader's second Range start.
    queue.push(wire => rangeReply(bytes, wire));
    const media = await fixture["media.resolve"]({ track_id: String(count), purpose: "preview" });
    check(media.kind === "multitrack" && media.stems.length === count);
    const before = calls.length;
    const lyric = await fixture["lyrics.get"]({ track_id: String(count) });
    check(lyric.lyrics.format === "ttml" && calls.length === before);
    check(lyric.lyrics.text.includes("00:00:01.500"));
    if (kind === "duet") {
      check(lyric.lyrics.text.includes('ttm:agent="v2"') && lyric.lyrics.text.includes('ttm:role="x-bg"'));
      container = built;
      active = { source: fixture, queue, container: built };
    }
  }
  check((await fixture["auth.sign_out"]({})).state === "signed_out");
  try {
    await fixture.liked_tracks({});
    check(false);
  } catch (error) {
    check(error.code === "authentication_required");
  }
  check(queue.length === 0);
  const hex = (bytes) => openkara.encoding.hexEncode(bytes);
  return {
    ...source.describe({}), contract_passed: true,
    contract_mux: {
      bytes_hex: hex(container.bytes),
      stems: [2, 3, 4, 5].map((entry_id) => ({
        entry_id, bytes_hex: hex(container.payloads.get(entry_id)),
      })),
    },
    contract_lyrics_cases: lyricCases(),
    contract_expected_lyrics: DUET_LINES,
  };
}
let contract;
export default {
  // The host adapter calls describe before every authenticated method.
  describe: async () => {
    contract ??= await run();
    return { ...contract, session: active.source.describe({}).session };
  },
  "auth.sign_out": (params) => active.source["auth.sign_out"](params),
  "media.resolve": async (params) => {
    // describe's contract signs the fixture out; reopen only its synthetic session.
    active.queue.push(session());
    await active.source["session.restore"]({ credentials: { login: "fixture", pwd: "fixture", sk: "fixture" } });
    const bytes = active.container.bytes;
    active.queue.push(mediaRequest(), wire => rangeReply(bytes, wire), wire => rangeReply(bytes, wire));
    return active.source["media.resolve"](params);
  },
  "lyrics.get": (params) => active.source["lyrics.get"](params),
};
