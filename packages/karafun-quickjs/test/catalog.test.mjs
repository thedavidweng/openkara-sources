import test from "node:test";
import assert from "node:assert/strict";
import { createSource } from "../src/main.mjs";
import { createState } from "../src/state.mjs";
import { host, response, apiError, signIn } from "./support.mjs";

const ids = (n, start = 1) => Array.from({ length: n }, (_, i) => String(start + i));
const song = (id, extra = "", attrs = "") =>
  `<song id="${id}" len="181.25" free="0" ${attrs}><title>Fixture ${id} &amp; song</title><artist id="9">Fixture artist</artist><year>2001</year><keys>Eb</keys><image id="cover-${id}"/>${extra}</song>`;
const refs = (values) => values.map((id) => `<song id="${id}"/>`).join("");
function fixture() {
  const h = host(),
    state = createState(),
    source = createSource(h, state);
  return { h, state, source };
}
function router(h, handle) {
  h.request = async (wire) => {
    h.calls.push(wire);
    const url = new URL(wire.url);
    if (url.pathname === "/song/info") {
      assert.equal(wire.method, "POST");
      const requested = new URLSearchParams(wire.body).get("song").split(",");
      assert.ok(requested.length <= 1000);
      return response(
        `<list>${requested
          .reverse()
          .map((id) => song(id))
          .join("")}</list>`,
      );
    }
    assert.equal(wire.method, "GET");
    return handle(url);
  };
}
async function pages(source, method, params = {}) {
  const items = [];
  let cursor = null;
  for (let calls = 0; calls < 40; calls++) {
    const page = await source[method]({ ...params, cursor });
    items.push(...page.items);
    if (!page.next_cursor) return items;
    assert.notEqual(page.next_cursor, cursor, "pagination cursor did not advance");
    cursor = page.next_cursor;
  }
  assert.fail("pagination exceeded the page-call limit");
}

test("search pages IDs in listing order with batched hydration and exact metadata", async () => {
  const { source, h } = fixture();
  await signIn(source, h);
  h.queue.push(
    response('<list total_found="2"><song id="2"/><song id="1" restricted="1"/></list>'),
    response(
      `<list>${song("1")}${song("2", '<version>Live</version><tracks><track type="ld" caption="A"/><track type="ld" caption="B"/></tracks>')}</list>`,
    ),
  );
  const page = await source.search({ query: "!'()* 中文" });
  assert.deepEqual(
    page.items.map((t) => t.id),
    ["2", "1"],
  );
  assert.equal(page.next_cursor, null);
  assert.equal(page.items[0].title, "Fixture 2 & song");
  assert.deepEqual(page.items[0].artists, ["Fixture artist"]);
  assert.equal(page.items[0].album, "Live · Duet · Key Eb · 2001");
  assert.equal(page.items[0].duration_ms, 181250);
  assert.deepEqual(page.items[0].artwork, {
    url: "https://cdnaws.recis.io/i/api/cover-2/sq250.jpg",
    headers: {},
    expires_at: null,
  });
  assert.equal(page.items[0].refusal, null);
  assert.equal(page.items[1].refusal.reason, "no_play_rights");
  assert.match(h.calls.at(-2).url, /query=%21%27%28%29%2A%20%E4%B8%AD%E6%96%87/);
  assert.equal(h.calls.at(-1).body, "song=2%2C1");
});

for (const method of ["search", "liked_tracks"]) {
  test(`${method} traverses 137 tracks, stops at total, and only uses read endpoints`, async () => {
    const { source, h } = fixture();
    await signIn(source, h);
    const values = ids(137),
      offsets = [];
    h.calls.length = 0;
    router(h, (url) => {
      assert.equal(url.pathname, method === "search" ? "/search/song" : "/song/list");
      if (method === "liked_tracks") {
        assert.equal(url.searchParams.get("filters"), "favorites");
        assert.equal(url.searchParams.get("show_restricted"), "0");
        assert.equal(url.searchParams.get("show_explicit"), "1");
      }
      const offset = Number(url.searchParams.get("offset"));
      assert.equal(url.searchParams.get("limit"), "50");
      offsets.push(offset);
      return response(
        `<list ${method === "search" ? "total_found" : "total"}="137" count="${Math.min(50, 137 - offset)}">${refs(values.slice(offset, offset + 50))}</list>`,
      );
    });
    const items = await pages(source, method, method === "search" ? { query: "fixture" } : {});
    assert.deepEqual(
      items.map((t) => t.id),
      values,
    );
    assert.deepEqual(offsets, [0, 50, 100]);
    assert.equal(h.calls.filter((c) => c.method === "POST").length, 3);
    assert.deepEqual(h.writes, []);
  });
}

test("search ends where KaraFun stops serving pages before total_found", async () => {
  const { source, h } = fixture();
  await signIn(source, h);
  const offsets = [];
  router(h, (url) => {
    const offset = Number(url.searchParams.get("offset"));
    offsets.push(offset);
    return offset === 0
      ? response(`<list total_found="6003">${refs(ids(49))}</list>`)
      : response('<list total_found="0"/>');
  });
  const page = await source.search({ query: "fixture" });
  assert.equal(page.items.length, 49);
  assert.equal(page.next_cursor, null);
  assert.deepEqual(offsets, [0, 49]);
});

test("tracks.get batches unique IDs, reports missing IDs and maps Free/trial/unavailable refusals", async () => {
  const { source, h } = fixture();
  await signIn(source, h, "F");
  h.queue.push(
    response(
      `<list>${song("3", "", 'preview="1"')}${song("2", "", 'restricted="1"')}${song("1")}${song("4", "", 'unavailable="1"')}<song id="5" free="1"><title>Free fixture</title></song></list>`,
    ),
  );
  const result = await source["tracks.get"]({ track_ids: ["1", "2", "3", "4", "5", "6", "1"] });
  assert.deepEqual(
    result.items.map((t) => t.id),
    ["1", "2", "3", "4", "5"],
  );
  assert.deepEqual(result.missing_ids, ["6"]);
  assert.deepEqual(
    result.items.map((t) => t.refusal?.reason ?? null),
    ["no_play_rights", "no_play_rights", "trial_clip", "unavailable", null],
  );
  assert.equal(h.calls.at(-1).body, "song=1%2C2%2C3%2C4%2C5%2C6");
  assert.equal(result.items[4].album, null);
  assert.equal(result.items[4].artwork, null);
  for (const track_ids of [[], ids(101), ["../1"], [1]]) {
    await assert.rejects(source["tracks.get"]({ track_ids }), { code: "invalid_request" });
  }
});

test("playlists page setlists before all curated categories, deduplicating category overlap", async () => {
  const { source, h } = fixture();
  await signIn(source, h);
  h.calls.length = 0;
  const setlists = ids(53),
    curated = { popularity: ids(57, 100), theme: ids(5, 155), news: ids(2, 200) };
  router(h, (url) => {
    if (url.pathname === "/setlist/list")
      return response(
        `<list count="53">${setlists.map((id) => `<setlist id="${id}" checksum="x"/>`).join("")}</list>`,
      );
    if (url.pathname === "/setlist/get")
      return response(
        `<list>${url.searchParams
          .get("ids")
          .split(",")
          .map(
            (id) =>
              `<setlist id="${id}"><caption>Fixture setlist ${id}</caption><items><song><id>1</id></song></items></setlist>`,
          )
          .join("")}</list>`,
      );
    assert.equal(url.pathname, "/playlist/list");
    const list = curated[url.searchParams.get("cat")],
      offset = Number(url.searchParams.get("offset"));
    return response(
      `<playlists total="${list.length}">${list
        .slice(offset, offset + 50)
        .map((id) => `<playlist id="${id}" title="Fixture curated ${id}" image_id="cover-${id}"/>`)
        .join("")}</playlists>`,
    );
  });
  const items = await pages(source, "playlists");
  const expected = [
    ...setlists.map((id) => `setlist:${id}`),
    ...[...new Set(Object.values(curated).flat())].map((id) => `pl:${id}`),
  ];
  assert.deepEqual(
    items.map((p) => p.id),
    expected,
  );
  assert.equal(items[0].name, "Fixture setlist 1");
  assert.equal(items[0].track_count, 1);
  assert.equal(items[53].artwork.url, "https://cdnaws.recis.io/i/api/cover-100/sq250.jpg");
  assert.ok(h.calls.every((c) => c.method === "GET"));
  assert.deepEqual(h.writes, []);
});

for (const title of ["title", "caption"]) {
  for (const richFirst of [true, false]) {
    test(`curated duplicates merge summaries (${title}, rich first: ${richFirst})`, async () => {
      const { source, h, state } = fixture();
      await signIn(source, h);
      const rich = `<playlist id="9" nb_items="51" image_id="cover-9" ${title === "title" ? 'title="Fixture curated"' : ""}>${title === "caption" ? "<caption>Fixture curated</caption>" : ""}<description>Fixture description</description></playlist>`;
      const sparse = '<playlist id="9"/>';
      h.calls.length = 0;
      h.queue.push(
        response("<setlists/>"),
        response(`<playlists total="1">${richFirst ? rich : sparse}</playlists>`),
        response(`<playlists total="1">${richFirst ? sparse : rich}</playlists>`),
        response('<playlists total="1"><playlist id="9"/></playlists>'),
      );
      const listed = await source.playlists({});
      const summary = {
        id: "pl:9",
        name: "Fixture curated",
        description: "Fixture description",
        artwork: {
          url: "https://cdnaws.recis.io/i/api/cover-9/sq250.jpg",
          headers: {},
          expires_at: null,
        },
        track_count: 51,
      };
      assert.deepEqual(
        h.calls.slice(1).map((wire) => new URL(wire.url).searchParams.get("cat")),
        ["popularity", "theme", "news"],
      );
      assert.deepEqual(listed, { items: [summary], next_cursor: null });
      assert.deepEqual(state.curated.get("pl:9"), summary);
      h.queue.push(
        response(`<list>${refs(ids(50))}</list>`),
        response(ids(50).map((id) => song(id)).join("")),
      );
      const first = await source["playlist.tracks"]({ playlist_id: "pl:9" });
      assert.deepEqual(first.playlist, summary);
      assert.ok(first.next_cursor);
      h.queue.push(response('<list><song id="51"/></list>'), response(song("51")));
      const second = await source["playlist.tracks"]({
        playlist_id: "pl:9",
        cursor: first.next_cursor,
      });
      assert.deepEqual(second.playlist, summary);
      assert.deepEqual(second.items.map((track) => track.id), ["51"]);
      assert.equal(second.next_cursor, null);
    });
  }
}

for (const playlist_id of ["setlist:9", "pl:9"]) {
  test(`${playlist_id} tracks traverse multiple pages with summary and no writes`, async () => {
    const { source, h } = fixture();
    await signIn(source, h);
    const values = ids(123);
    h.calls.length = 0;
    router(h, (url) => {
      if (playlist_id.startsWith("setlist:")) {
        assert.equal(url.pathname, "/setlist/get");
        assert.equal(url.searchParams.get("ids"), "9");
        return response(
          `<list><setlist id="9"><caption>Fixture setlist</caption><items>${values.map((id) => `<song rank="${id}"><id>${id}</id></song>`).join("")}<quiz><id>999</id></quiz></items></setlist></list>`,
        );
      }
      if (url.pathname === "/playlist/list")
        return response('<playlists total="1"><playlist id="9" title="Fixture curated"/></playlists>');
      assert.equal(url.pathname, "/song/list");
      assert.equal(url.searchParams.get("filters"), "pl_9");
      const offset = Number(url.searchParams.get("offset"));
      return response(`<list total="123">${refs(values.slice(offset, offset + 50))}</list>`);
    });
    const items = await pages(source, "playlist.tracks", { playlist_id });
    assert.deepEqual(
      items.map((t) => t.id),
      values,
    );
    assert.equal(
      h.calls.filter((c) => new URL(c.url).pathname === "/setlist/get").length,
      playlist_id.startsWith("setlist:") ? 1 : 0,
    );
    assert.deepEqual(h.writes, []);
  });
}

test("all cursor methods reject tampering, cross-method/query/playlist/user, expiry and post-sign-out without network", async () => {
  const { source, state, h } = fixture();
  await signIn(source, h);
  const seed = async (method, params) => {
    if (method === "playlist.tracks")
      h.queue.push(response('<playlists total="1"><playlist id="9" title="Fixture curated"/></playlists>'));
    h.queue.push(
      response(`<list total="51" total_found="51">${refs(ids(50))}</list>`),
      response(
        `<list>${ids(50)
          .map((id) => song(id))
          .join("")}</list>`,
      ),
    );
    if (method === "search") h.queue.push(response('<list total_found="51"><song id="51"/></list>'));
    return (await source[method](params)).next_cursor;
  };
  const search = await seed("search", { query: "a" });
  const liked = await seed("liked_tracks", {});
  const pl = await seed("playlist.tracks", { playlist_id: "pl:9" });
  h.queue.push(
    response('<list><setlist id="9" title="Fixture" nb_items="1"/></list>'),
    response(
      `<playlists total="51">${ids(50)
        .map((id) => `<playlist id="${id}" title="Fixture"/>`)
        .join("")}</playlists>`,
    ),
  );
  const playlists = (await source.playlists({})).next_cursor;
  const before = h.calls.length;
  const reject = (method, params) =>
    assert.rejects(source[method](params), { code: "invalid_cursor" });
  await reject("search", { query: "a", cursor: search + "x" });
  await reject("search", { query: "b", cursor: search });
  await reject("liked_tracks", { cursor: search });
  await reject("playlist.tracks", { playlist_id: "pl:8", cursor: pl });
  await reject("playlists", { cursor: liked });
  for (const token of [search, liked, pl, playlists])
    assert.ok(state.cursors.has(token), "a mismatched cursor stays usable");
  state.credentials.user_id = "99";
  for (const [method, params, cursor] of [
    ["search", { query: "a" }, search],
    ["liked_tracks", {}, liked],
    ["playlists", {}, playlists],
    ["playlist.tracks", { playlist_id: "pl:9" }, pl],
  ]) {
    await reject(method, { ...params, cursor });
    assert.ok(state.cursors.has(cursor), "a user mismatch keeps the cursor");
  }
  state.credentials.user_id = "42";
  const expiring = await seed("search", { query: "expiry" });
  state.cursors.get(expiring).expires = Date.now();
  const afterSeed = h.calls.length;
  await reject("search", { query: "expiry", cursor: expiring });
  await source["auth.sign_out"]({});
  await reject("search", { query: "a", cursor: search });
  await reject("liked_tracks", { cursor: liked });
  await reject("playlists", { cursor: playlists });
  await reject("playlist.tracks", { playlist_id: "pl:9", cursor: pl });
  assert.equal(h.calls.length, afterSeed);
  // Search seeding reads the page, hydrates it, and reads the next page ahead.
  assert.equal(afterSeed - before, 3);
});

test("signed-out, rejected sessions and network failures never return empty collections", async () => {
  for (const [method, params] of [
    ["search", { query: "fixture" }],
    ["liked_tracks", {}],
    ["playlists", {}],
    ["playlist.tracks", { playlist_id: "pl:9" }],
    ["tracks.get", { track_ids: ["1"] }],
  ]) {
    const { source, h } = fixture();
    await assert.rejects(source[method](params), { code: "authentication_required" });
    assert.equal(h.calls.length, 0);
    await signIn(source, h);
    h.queue.push(() => {
      throw new Error("sensitive upstream text");
    });
    await assert.rejects(source[method](params), { code: "network" });
    h.queue.push(apiError("INVALID_SESSION"), apiError("INVALID_PASSWORD"));
    await assert.rejects(source[method](params), { code: "session_expired" });
    const before = h.calls.length;
    await assert.rejects(source[method](params), { code: "session_expired" });
    assert.equal(h.calls.length, before);
  }
});

test("empty, missing hydration, documented setlist item shape and invalid response boundaries", async () => {
  const { source, h } = fixture();
  await signIn(source, h);
  h.queue.push(response('<list total="0"/>'));
  assert.deepEqual(await source.liked_tracks({}), { items: [], next_cursor: null });
  h.queue.push(response('<list total="1"><song id="1"/></list>'), response("<list/>"));
  const missing = await source.liked_tracks({});
  assert.equal(missing.items[0].id, "1");
  assert.equal(missing.items[0].refusal.reason, "unavailable");
  h.queue.push(
    response(
      '<setlist id="9" title="Fixture"><item id="77" song="2"/><item id="78" song="3"/></setlist>',
    ),
    response(`<list>${song("2")}${song("3")}</list>`),
  );
  const page = await source["playlist.tracks"]({ playlist_id: "setlist:9" });
  assert.equal(page.playlist.id, "setlist:9");
  assert.deepEqual(
    page.items.map((t) => t.id),
    ["2", "3"],
  );
  h.queue.push(response("<unexpected/>"));
  await assert.rejects(source.liked_tracks({}), { code: "invalid_response" });
  for (const params of [{ query: "" }, { query: 7 }, { query: "\ud800" }])
    await assert.rejects(source.search(params), { code: "invalid_request" });
  await assert.rejects(source["playlist.tracks"]({ playlist_id: "pl:../9" }), {
    code: "invalid_request",
  });
});

test("every cursor expires at exactly 30 minutes and accepts the previous millisecond", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1700000000000 });
  const { source, h, state } = fixture();
  await signIn(source, h);
  const cases = [
    ["search", { query: "fixture" }],
    ["liked_tracks", {}],
    ["playlist.tracks", { playlist_id: "pl:9" }],
  ];
  const tokens = [];
  for (const [method, params] of cases) {
    if (method === "playlist.tracks")
      h.queue.push(response('<playlists total="1"><playlist id="9" title="Fixture curated"/></playlists>'));
    h.queue.push(
      response('<list total="2" total_found="2"><song id="1"/></list>'),
      response(song("1")),
    );
    if (method === "search") h.queue.push(response('<list total_found="2"><song id="2"/></list>'));
    tokens.push((await source[method](params)).next_cursor);
  }
  h.queue.push(
    response("<list/>"),
    response(
      `<playlists total="51">${ids(50)
        .map((id) => `<playlist id="${id}" title="Fixture"/>`)
        .join("")}</playlists>`,
    ),
    response('<playlists total="51"><playlist id="51" title="Fixture"/></playlists>'),
  );
  cases.push(["playlists", {}]);
  tokens.push((await source.playlists({})).next_cursor);
  assert.ok(tokens.every((token) => state.cursors.get(token).expires === Date.now() + 1800000));
  t.mock.timers.tick(1799999);
  h.queue.push(response(song("2")));
  const page = await source.search({ query: "fixture", cursor: tokens[0] });
  assert.equal(page.items[0].id, "2");
  assert.equal(page.items[0].title, "Fixture 2 & song");
  t.mock.timers.tick(1);
  const before = h.calls.length;
  for (let i = 0; i < cases.length; i++) {
    const [method, params] = cases[i];
    await assert.rejects(source[method]({ ...params, cursor: tokens[i] }), {
      code: "invalid_cursor",
    });
  }
  assert.equal(h.calls.length, before);
});

test("search skips duplicate lookahead pages until a new track", async () => {
  const { source, h } = fixture();
  await signIn(source, h);
  const repeat = response('<list total_found="100"><song id="1"/></list>');
  h.queue.push(
    response('<list total_found="100"><song id="1"/></list>'),
    response(`<list>${song("1")}</list>`),
    repeat,
    repeat,
    response('<list total_found="4"><song id="2"/></list>'),
  );
  const first = await source.search({ query: "fixture" });
  assert.deepEqual(
    first.items.map((track) => track.id),
    ["1"],
  );
  assert.ok(first.next_cursor);
  h.queue.push(response(`<list>${song("2")}</list>`));
  const second = await source.search({ query: "fixture", cursor: first.next_cursor });
  assert.deepEqual(
    second.items.map((track) => track.id),
    ["2"],
  );
});

test("an empty search page ends the cursor while other lists reject it", async () => {
  const { source, h } = fixture();
  await signIn(source, h);
  const duplicate = response('<list total_found="100"><song id="1"/></list>');
  h.queue.push(
    duplicate,
    response(`<list>${song("1")}</list>`),
    duplicate,
    duplicate,
    duplicate,
    duplicate,
    duplicate,
  );
  const first = await source.search({ query: "fixture" });
  assert.deepEqual(first.items.map((track) => track.id), ["1"]);
  assert.ok(first.next_cursor);
  h.queue.push(response('<list total_found="100"></list>'));
  const second = await source.search({ query: "fixture", cursor: first.next_cursor });
  assert.deepEqual(second.items, []);
  assert.equal(second.next_cursor, null);
  h.queue.push(response('<list total_found="100"></list>'));
  await assert.rejects(source.liked_tracks({}), { code: "invalid_response" });
});

test("a blank playlist title uses the caption", async () => {
  const { source, h } = fixture();
  await signIn(source, h);
  h.queue.push(
    response(
      '<setlists><setlist id="3" title=""><caption>Friday songs</caption><items><song id="1"/></items></setlist></setlists>',
    ),
    response('<playlists total="0"/>'),
    response('<playlists total="0"/>'),
    response('<playlists total="0"/>'),
  );
  const page = await source.playlists({});
  assert.equal(page.items[0].name, "Friday songs");
  assert.equal(page.items[0].id, "setlist:3");
});

test("playlist listing stops scanning a repeated curated page and can resume", async () => {
  const { source, h } = fixture();
  await signIn(source, h);
  let playlistCalls = 0;
  h.request = async (wire) => {
    h.calls.push(wire);
    const url = new URL(wire.url);
    if (url.pathname === "/setlist/list") return response("<list/>");
    if (url.pathname === "/playlist/list") {
      playlistCalls++;
      return response('<playlists total="999999"><playlist id="9" title="Same"/></playlists>');
    }
    assert.fail(url.pathname);
  };
  const page = await source.playlists({});
  assert.equal(playlistCalls, 20);
  assert.deepEqual(
    page.items.map((playlist) => playlist.id),
    ["pl:9"],
  );
  assert.ok(page.next_cursor);
  const again = await source.playlists({ cursor: page.next_cursor });
  assert.equal(playlistCalls, 40);
  assert.deepEqual(again.items, []);
  assert.ok(again.next_cursor);
});

test("overlapping song pages deduplicate and replaying a cursor does not skip tracks", async () => {
  const { source, h } = fixture();
  await signIn(source, h);
  h.queue.push(
    response(`<list total="52">${refs(ids(50))}</list>`),
    response(
      ids(50)
        .map((id) => song(id))
        .join(""),
    ),
  );
  const first = await source.liked_tracks({});
  for (let i = 0; i < 2; i++) {
    h.queue.push(
      response('<list total="52"><song id="50"/><song id="51"/></list>'),
      response(song("51")),
    );
    const next = await source.liked_tracks({ cursor: first.next_cursor });
    assert.deepEqual(
      next.items.map((track) => track.id),
      ["51"],
    );
    assert.equal(next.next_cursor, null);
  }
});

test("100 track details use one POST; empty playlists have no next page", async () => {
  const { source, h } = fixture();
  await signIn(source, h);
  h.queue.push(
    response(
      ids(100)
        .map((id) => song(id))
        .join(""),
    ),
  );
  assert.equal((await source["tracks.get"]({ track_ids: ids(100) })).items.length, 100);
  assert.equal(new URLSearchParams(h.calls.at(-1).body).get("song").split(",").length, 100);
  h.queue.push(
    response("<setlists/>"),
    ...Array.from({ length: 3 }, () => response('<playlists total="0"/>')),
  );
  assert.deepEqual(await source.playlists({}), { items: [], next_cursor: null });
});

test("hydration errors and sign-out during hydration never publish partial pages or cursors", async () => {
  const { source, h, state } = fixture();
  await signIn(source, h);
  h.queue.push(response('<list total_found="2"><song id="1"/></list>'), () => {
    throw new Error("fixture network failure");
  });
  await assert.rejects(source.search({ query: "fixture" }), { code: "network" });
  assert.equal(state.cursors.size, 0);
  let release;
  let markStarted;
  const started = new Promise((resolve) => {
    markStarted = resolve;
  });
  const deadline = setTimeout(() => markStarted("timeout"), 1000);
  h.queue.push(
    response('<list total_found="2"><song id="1"/></list>'),
    () => {
      markStarted("started");
      return new Promise((resolve) => {
        release = resolve;
      });
    },
  );
  const pending = source.search({ query: "fixture" });
  const winner = await Promise.race([
    started,
    pending.then(
      () => "settled",
      () => "settled",
    ),
  ]);
  clearTimeout(deadline);
  assert.equal(winner, "started");
  await source["auth.sign_out"]({});
  release(response(song("1")));
  await assert.rejects(pending, { code: "cancelled" });
  assert.equal(state.cursors.size, 0);
  assert.equal(source.describe({}).session.state, "signed_out");
});
