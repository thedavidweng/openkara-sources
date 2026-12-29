import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { loadSource } from "openkara-source-kit/testing";
import { prepare } from "../musickit/build.mjs";

const origin = "https://music.example.org";
const song = { id: "42", type: "songs", attributes: {
  name: "Test", artistName: "Artist", albumName: "Album", releaseDate: "2024-01-01",
  durationInMillis: 210000, isrc: "XXTEST", artwork: { url: "https://is1-ssl.mzstatic.com/{w}x{h}.jpg" },
} };
const local = { ...song, id: "i.abc", type: "library-songs" };
const list = { id: "p.1", type: "library-playlists", attributes: { name: "List" } };
const album = { id: "10", type: "albums", attributes: { name: "Album" } };
const data = (...items) => ({ body: { data: items } });
const word = '<tt><body><div><p begin="1s" end="3s"><span begin="1s" end="2s">A</span></p></div></body></tt>';
const line = '<tt><body><div><p begin="1s" end="3s">B</p></div></body></tt>';
let status, timing = "word";
const writes = [];
function respond({ url, headers, method }) {
  const { origin: host, pathname, searchParams: params } = new URL(url);
  if (host === origin) {
    assert.equal(pathname, "/developer-token");
    assert.equal(headers["music-user-token"], undefined);
    assert.equal(headers.cookie, undefined);
    return { body: "test.developer.token" };
  }
  assert.equal(headers.authorization, "Bearer test.developer.token");
  if (host === "https://amp-api.music.apple.com") {
    assert.equal(headers.cookie, "media-user-token=fixture");
    if (pathname === "/v1/catalog/jp/songs/42/syllable-lyrics") {
      return timing === "word" ? data({ attributes: { ttml: word } }) : { status: 404 };
    }
    assert.equal(pathname, "/v1/catalog/jp/songs/42/lyrics");
    return timing === "line" ? data({ attributes: { ttml: "<tt/>", ttmlLocalizations: line } }) : data();
  }
  assert.equal(headers["music-user-token"], "fixture");
  if (status) return { status };
  switch (pathname) {
    case "/v1/me/storefront": return data({ id: "jp" });
    case "/v1/catalog/jp/search":
      assert.equal(params.get("term"), "a & b");
      return { body: { results: { songs: { data: [song], next: "/v1/catalog/jp/search?offset=25" } } } };
    case "/v1/catalog/jp/songs": return data(song);
    case "/v1/me/library/songs":
      if (params.has("ids")) return data(local);
      if (params.get("filter[inFavorites]") === "true") return data(song);
      return data(local, { ...local, attributes: { ...local.attributes, playParams: { catalogId: "42" } } });
    case "/v1/me/library/playlists": return data(list);
    case "/v1/me/library/playlists/p.1": return data(list);
    case "/v1/me/library/playlists/p.1/tracks": return data(local);
    case "/v1/me/recommendations": return data({ relationships: { contents: { data: [album, album] } } });
    case "/v1/catalog/jp/albums/10": return data(album);
    case "/v1/catalog/jp/albums/10/tracks": return data(song);
    case "/v1/me/favorites":
      assert.equal(params.get("ids[songs]"), "42");
      writes.push(method);
      return { status: 202 };
    default: assert.fail(pathname);
  }
}

const dir = prepare(origin);
try {
  const { call } = await loadSource(dir, { respond });
  await assert.rejects(call("playlists"), { code: "authentication_required" });
  const { challenge } = await call("auth.start");
  const { credentials, session } = await call("auth.complete", { challenge, credentials: { "music-user-token": "fixture" } });
  assert.equal(session.account.display_name, "Apple Music · JP");
  assert.equal(credentials.country, "jp");
  const page = await call("search", { query: "a & b" });
  assert.equal(page.next_cursor, "25");
  assert.equal(page.items[0].artwork.url, "https://is1-ssl.mzstatic.com/600x600.jpg");
  assert.equal(page.items[0].release_year, 2024);
  assert.equal(page.items[0].isrc, "XXTEST");
  const personal = await call("playlists");
  assert.deepEqual(personal.items.map(i => i.id), ["library", "library-playlists:p.1"]);
  const recommended = await call("playlists", { cursor: personal.next_cursor });
  assert.deepEqual(recommended.items.map(i => i.id), ["albums:10"]);
  const tracks = async playlist_id => (await call("playlist.tracks", { playlist_id })).items.map(i => i.id);
  assert.deepEqual(await tracks("library"), ["jp-i.abc", "jp-42"]);
  assert.deepEqual(await tracks("library-playlists:p.1"), ["jp-i.abc"]);
  assert.deepEqual(await tracks("albums:10"), ["jp-42"]);
  await assert.rejects(tracks("albums:.."), { code: "invalid_request" });
  const details = await call("tracks.get", { track_ids: ["jp-42", "us-i.abc", "jp-99"] });
  assert.deepEqual(details.items.map(s => s.id), ["jp-42", "us-i.abc"]);
  assert.deepEqual(details.missing_ids, ["jp-99"]);
  assert.equal((await call("liked_tracks")).items[0].liked, true);
  for (const liked of [true, false]) await call("tracks.like", { track_id: "jp-42", liked });
  assert.deepEqual(writes, ["POST", "DELETE"]);
  const get = () => call("lyrics.get", { track_id: "jp-42" });
  assert.deepEqual((await get()).lyrics, { format: "ttml", text: word });
  timing = "line";
  assert.equal((await get()).lyrics.text, line);
  timing = "none";
  assert.equal((await get()).lyrics, null);
  await call("auth.sign_out");
  await assert.rejects(get(), { code: "authentication_required" });
  await call("session.restore", { credentials });
  status = 429;
  await assert.rejects(call("playlists"), { code: "rate_limited" });
  status = 403;
  await assert.rejects(call("playlists"), { code: "session_expired" });
  assert.equal((await call("describe")).session.state, "expired");
} finally {
  rmSync(dir, { recursive: true });
}
