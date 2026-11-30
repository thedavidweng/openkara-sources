// This suite runs inside the host's real rquickjs sandbox, not Node.
import source, { createSource } from "../dist/entry.mjs";
import { parseXml, textOf } from "../src/xml.mjs";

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

async function run() {
  const queue = [],
    calls = [];
  const fixture = createSource({
    crypto: openkara.crypto,
    encoding: openkara.encoding,
    request: async (wire) => {
      calls.push(wire);
      if (!queue.length) throw new Error("Unexpected fixture request.");
      return queue.shift();
    },
  });
  check(source.describe({ protocol_majors: [2] }).protocol.minor === 3);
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
  queue.push(ok('<list total_found="2"><song id="1"/></list>'), ok(song("1")));
  const page = await fixture.search({ query: "fixture" });
  check(page.items[0].album === "Key G" && page.next_cursor);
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
    ok('<playlists total="1"><playlist id="8" title="Fixture curated"/></playlists>'),
    ok('<playlists total="0"/>'),
    ok('<playlists total="0"/>'),
  );
  const playlists = await fixture.playlists({});
  check(playlists.items[0].id === "setlist:9" && playlists.items[1].id === "pl:8");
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
  queue.push(ok('<list total="1"><song id="2"/></list>'), ok(song("2")));
  check((await fixture["playlist.tracks"]({ playlist_id: "pl:8" })).items[0].id === "2");
  check((await fixture["auth.sign_out"]({})).state === "signed_out");
  try {
    await fixture.liked_tracks({});
    check(false);
  } catch (error) {
    check(error.code === "authentication_required");
  }
  check(queue.length === 0);
  return { ...source.describe({}), contract_passed: true };
}
export default { describe: run, "auth.sign_out": source["auth.sign_out"] };
