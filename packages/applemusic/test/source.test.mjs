import assert from "node:assert/strict";
import { loadSource } from "openkara-source-kit/testing";

const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
const developer = encode({ typ: "JWT", alg: "ES256", kid: "WebPlayKid" }) + "." +
  encode({ iss: "AMPWebPlay", iat: 1, exp: 4102444800, root_https_origin: ["apple.com"] }) + "." +
  Buffer.from("signature-with-enough-bytes").toString("base64url");
const wildcard = encode({ typ: "JWT", alg: "ES256" }) + "." +
  encode({ iss: "other", iat: 1, exp: 4102444800, root_https_origin: ["apple.com"], origin: "*.apple.com" }) + ".x";

const userToken = "0.fixture+token/abc=";
const encodedUserToken = "0.fixture%2Btoken%2Fabc%3D";
const song = { id: "42", type: "songs", attributes: {
  name: "Test", artistName: "Artist", albumName: "Album", releaseDate: "2024-01-01",
  durationInMillis: 210000, isrc: "XXTEST000001", artwork: { url: "https://is1-ssl.mzstatic.com/{w}x{h}.jpg" },
} };
const local = { ...song, id: "i.abc", type: "library-songs" };
const matched = { ...local, id: "i.matched", attributes: { ...local.attributes, playParams: { id: "i.matched", isLibrary: true, catalogId: "42" } } };
const upload = { ...local, id: "i.upload", attributes: { ...local.attributes, name: "Upload", playParams: { id: "789", isLibrary: true }, artwork: { url: "https://store-012.blobstore.apple.com/art/{w}x{h}.jpg?X-Amz-Date=21000101T000000Z&X-Amz-Expires=3600&X-Amz-Signature=x" } } };
const globalMatched = { ...local, id: "i.global", attributes: { ...local.attributes, playParams: { id: "i.global", isLibrary: true, globalId: "42" } } };
const relatedMatched = { ...local, id: "i.related", attributes: { ...local.attributes, playParams: { id: "i.related", isLibrary: true } }, relationships: { catalog: { data: [{ id: "42", type: "songs" }] } } };
const list = { id: "p.1", type: "library-playlists", attributes: { name: "List" } };
const album = { id: "10", type: "albums", attributes: { name: "Album" }, relationships: { tracks: { href: "/v1/catalog/jp/albums/10/tracks" } } };
const word = '<tt><body><div><p begin="1s" end="3s"><span begin="1s" end="2s">A</span></p></div></body></tt>';
const line = '<tt><body><div><p begin="1s" end="3s">B</p></div></body></tt>';
const data = (...items) => ({ body: { data: items } });
let timing = "word", plainText = "", status = 0, socialStatus = 0, tokenRequests = 0;
const writes = [];

function respond({ url, headers, method, body }) {
  const { origin, pathname, searchParams: params } = new URL(url);
  if (origin === "https://music.apple.com") {
    assert.equal(headers.authorization, undefined);
    if (pathname === "/") {
      tokenRequests++;
      return { body: '<script src="/assets/index~fixture.js"></script>' };
    }
    assert.equal(pathname, "/assets/index~fixture.js");
    return { body: `window.tokens=["${wildcard}","${developer}"]` };
  }
  if (origin === "https://aod-ssl.itunes.apple.com") {
    if (pathname === "/media/plain.m3u8") {
      return { body: '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXT-X-MAP:URI="song.m4a"\n#EXTINF:10\nsong.m4a\n#EXT-X-ENDLIST' };
    }
    assert.equal(pathname, "/media/split.m3u8");
    return { body: '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXT-X-MAP:URI="init.m4a"\n#EXTINF:10\nsong.m4a\n#EXT-X-ENDLIST' };
  }
  if (origin === "https://play.music.apple.com") {
    assert.equal(pathname, "/WebObjects/MZPlay.woa/wa/webPlayback");
    assert.equal(method, "POST");
    assert.equal(headers["x-apple-music-user-token"], userToken);
    const request = JSON.parse(body);
    if (request.universalLibraryId === "i.upload") {
      assert.equal(request.isLibrary, true);
      return { body: { failureType: 0, songList: [{ assets: [{ flavor: "", URL: "https://store-012.blobstore.apple.com/upload.mp3?X-Amz-Date=21000101T000000Z&X-Amz-Expires=3600&X-Amz-Signature=x", metadata: { fileExtension: "mp3", bitRate: 320, duration: 211000 } }] }] } };
    }
    if (request.salableAdamId === "43") {
      return { body: { songList: [{ assets: [{ flavor: "0:plain", URL: "https://aod-ssl.itunes.apple.com/media/plain.m3u8" }] }] } };
    }
    if (request.salableAdamId === "44") {
      return { body: { songList: [{ assets: [{ flavor: "0:plain", URL: "https://aod-ssl.itunes.apple.com/media/split.m3u8" }] }] } };
    }
    if (request.salableAdamId === "45") {
      return { body: { failureType: "3076", customerMessage: "Not available in your region." } };
    }
    return { body: { songList: [{ assets: [
      { flavor: "28:ctrp256", URL: "https://aod-ssl.itunes.apple.com/encrypted.m3u8" },
      { flavor: "30:cbcp256", URL: "https://aod-ssl.itunes.apple.com/fairplay.m3u8" },
    ] }] } };
  }
  assert.equal(headers.authorization, "Bearer " + developer);
  if (origin === "https://amp-api.music.apple.com") {
    if (pathname === "/v1/me/stations/continuous") {
      assert.equal(method, "POST");
      assert.equal(headers["media-user-token"], userToken);
      const seed = JSON.parse(body).data[0];
      if (seed.type === "songs") assert.equal(seed.id, "42");
      else assert.deepEqual(seed, { id: "i.abc", type: "library-songs" });
      return { body: { results: { station: { id: seed.type === "songs" ? "ra.1" : "ra.lib", type: "stations" }, tracks: [song] } } };
    }
    if (pathname === "/v1/me/stations/next-tracks/ra.1") {
      assert.equal(method, "POST");
      assert.equal(headers["media-user-token"], userToken);
      return data(song);
    }
    if (pathname.endsWith("/syllable-lyrics") || pathname.endsWith("/lyrics")) {
      assert.equal(headers.cookie, "media-user-token=" + userToken);
      assert.match(url, /l%5Blyrics%5D=ja/);
      assert.equal(params.get("l[lyrics]"), "ja");
      if (pathname === "/v1/catalog/jp/songs/42/syllable-lyrics") {
        return timing === "word" ? data({ attributes: { ttml: word } }) : { status: 404 };
      }
      assert.equal(pathname, "/v1/catalog/jp/songs/42/lyrics");
      return timing === "line" ? data({ attributes: { ttml: "<tt/>", ttmlLocalizations: line } }) : data({ attributes: { text: plainText } });
    }
  }
  assert.equal(origin, "https://api.music.apple.com");
  if (pathname.startsWith("/v1/me/")) assert.equal(headers["media-user-token"], userToken);
  else assert.equal(headers["media-user-token"], undefined);
  if (status) return { status };
  if (pathname.startsWith("/v1/me/library/songs/")) {
    const id = decodeURIComponent(pathname.slice("/v1/me/library/songs/".length));
    return data(id === "i.upload" ? upload : id === "i.matched" ? matched : id === "i.global" ? globalMatched : id === "i.related" ? relatedMatched : local);
  }
  switch (pathname) {
    case "/v1/me/storefront": return data({ id: "jp", attributes: { defaultLanguageTag: "ja" } });
    case "/v1/me/social-profile": return socialStatus ? { status: socialStatus } : data({ id: "social-1", type: "social-profiles", attributes: { name: "Example Listener" } });
    case "/v1/catalog/us/search":
      assert.equal(params.get("term"), "a & b");
      return { body: { results: { songs: { data: [song], next: "/v1/catalog/us/search?offset=25" } } } };
    case "/v1/catalog/jp/search":
      return { body: { results: { songs: { data: [song], next: "/v1/catalog/jp/search?offset=25" } } } };
    case "/v1/catalog/jp/songs": return data(song);
    case "/v1/catalog/us/charts":
    case "/v1/catalog/jp/charts":
      if (params.get("types") === "songs") return { body: { results: { songs: [{ name: "Top Songs", data: [song], next: "/v1/catalog/us/charts?offset=25" }] } } };
      return { body: { results: { albums: [{ name: "Top Albums", data: [album] }] } } };
    case "/v1/catalog/jp/genres":
      return data({ id: "20", type: "genres", attributes: { name: "Alternative" } });
    case "/v1/catalog/jp/genres/20":
      return data({ id: "20", type: "genres", attributes: { name: "Alternative" } });
    case "/v1/catalog/jp/albums/10/tracks": return data(song);
    case "/v1/catalog/us/artists/99/view/top-songs": return data(song);
    case "/v1/me/library/songs":
      assert.equal(params.get("l"), "ja");
      if (params.has("ids")) return data(params.get("ids") === "i.upload" ? upload : params.get("ids") === "i.matched" ? matched : local);
      if (params.get("filter[inFavorites]") === "true") return data(song);
      return data(local, matched, upload);
    case "/v1/me/library/playlists": return data(list);
    case "/v1/me/library/playlists/p.1": return data(list);
    case "/v1/me/library/playlists/p.1/tracks":
      assert.equal(params.get("include[library-songs]"), "catalog");
      if (!params.has("page")) return { body: { data: [local], next: "/v1/me/library/playlists/p.1/tracks?page=2" } };
      assert.equal(params.get("page"), "2");
      return data(matched);
    case "/v1/me/recommendations": return data({ relationships: { contents: { data: [album, album] } } });
    case "/v1/catalog/jp/albums/10": return data(album);
    case "/v1/me/favorites":
      if (params.has("ids[songs]")) assert.equal(params.get("ids[songs]"), "42");
      else assert.equal(params.get("ids[library-songs]"), "i.matched");
      writes.push(method + ":" + [...params.keys()].filter(name => name.startsWith("ids[")).join(","));
      return { status: 202 };
    default: assert.fail(pathname);
  }
}

const { call } = await loadSource(new URL("..", import.meta.url).pathname, { respond });

const first = await call("search", { query: "a & b" });
assert.equal(first.items[0].artwork.url, "https://is1-ssl.mzstatic.com/600x600.jpg");
assert.equal(first.items[0].refusal, null);
assert.equal(first.next_cursor, "25");
assert.equal((await call("playlists")).items.map(item => item.id).join(","), "charts:songs,charts:albums");
const chart = await call("playlist.tracks", { playlist_id: "charts:songs" });
assert.equal(chart.items[0].id, "us-42");
assert.equal(chart.next_cursor, "25");
const artist = await call("search", { query: "https://music.apple.com/us/artist/example/99" });
assert.equal(artist.items[0].id, "us-42");
await assert.rejects(call("lyrics.get", { track_id: "jp-42" }), { code: "authentication_required" });
await assert.rejects(call("similar_tracks", { track_id: "jp-42" }), { code: "authentication_required" });

const { challenge } = await call("auth.start");
const { credentials, session } = await call("auth.complete", { challenge, credentials: { "media-user-token": encodedUserToken } });
assert.equal(session.account.id, "social-1");
assert.equal(session.account.display_name, "Example Listener");
assert.equal(credentials.country, "jp");
assert.equal(credentials.language, "ja");
assert.equal(tokenRequests, 1);

const page = await call("search", { query: "a & b" });
assert.equal(page.next_cursor, "25");
const personal = await call("playlists");
assert.deepEqual(personal.items.map(i => i.id), ["library", "library-playlists:p.1"]);
const recommended = await call("playlists", { cursor: personal.next_cursor });
assert.deepEqual(recommended.items.map(i => i.id), ["albums:10"]);
const charts = await call("playlists", { cursor: recommended.next_cursor });
assert.deepEqual(charts.items.map(i => i.id), ["charts:songs", "charts:albums"]);
const genres = await call("playlists", { cursor: charts.next_cursor });
assert.deepEqual(genres.items.map(i => i.id), ["genre-songs:20"]);
const genreTracks = await call("playlist.tracks", { playlist_id: "genre-songs:20" });
assert.equal(genreTracks.playlist.name, "Alternative Top Songs");
assert.equal(genreTracks.items[0].id, "jp-42");
const tracks = async playlist_id => (await call("playlist.tracks", { playlist_id })).items.map(i => i.id);
assert.deepEqual(await tracks("library"), ["jp-i.abc", "jp-i.matched", "jp-i.upload"]);
const libraryPlaylist = await call("playlist.tracks", { playlist_id: "library-playlists:p.1" });
assert.deepEqual(libraryPlaylist.items.map(i => i.id), ["jp-i.abc"]);
assert.equal(libraryPlaylist.next_cursor, "page:2");
const libraryPlaylistPage = await call("playlist.tracks", { playlist_id: "library-playlists:p.1", cursor: libraryPlaylist.next_cursor });
assert.deepEqual(libraryPlaylistPage.items.map(i => i.id), ["jp-i.matched"]);
await assert.rejects(call("playlist.tracks", { playlist_id: "library-playlists:p.1", cursor: "page:x" }), { code: "invalid_cursor" });
assert.deepEqual(await tracks("albums:10"), ["jp-42"]);
await assert.rejects(tracks("albums:.."), { code: "invalid_request" });
const details = await call("tracks.get", { track_ids: ["jp-42", "jp-i.abc", "jp-99"] });
assert.deepEqual(details.items.map(s => s.id), ["jp-42", "jp-i.abc"]);
assert.deepEqual(details.missing_ids, ["jp-99"]);
const uploadDetails = await call("tracks.get", { track_ids: ["jp-i.upload"] });
assert.equal(uploadDetails.items[0].artwork.url, "https://store-012.blobstore.apple.com/art/600x600.jpg?X-Amz-Date=21000101T000000Z&X-Amz-Expires=3600&X-Amz-Signature=x");
assert.equal(uploadDetails.items[0].artwork.expires_at, "2100-01-01T01:00:00.000Z");
assert.equal((await call("liked_tracks")).items[0].liked, true);
for (const liked of [true, false]) await call("tracks.like", { track_id: "jp-42", liked });
await call("tracks.like", { track_id: "jp-i.matched", liked: true });
assert.deepEqual(writes, ["POST:ids[songs]", "DELETE:ids[songs]", "POST:ids[library-songs]"]);
const similar = await call("similar_tracks", { track_id: "jp-42" });
assert.equal(similar.items[0].id, "jp-42");
assert.equal(similar.next_cursor, "s:ra.1");
const moreSimilar = await call("similar_tracks", { track_id: "jp-42", cursor: similar.next_cursor });
assert.equal(moreSimilar.items[0].id, "jp-42");
assert.equal(moreSimilar.next_cursor, "s:ra.1");
assert.equal((await call("similar_tracks", { track_id: "jp-i.abc" })).next_cursor, "s:ra.lib");

const getLyrics = () => call("lyrics.get", { track_id: "jp-42" });
assert.deepEqual((await getLyrics()).lyrics, { format: "ttml", text: word });
assert.equal((await call("lyrics.get", { track_id: "jp-i.matched" })).lyrics.text, word);
assert.equal((await call("lyrics.get", { track_id: "jp-i.global" })).lyrics.text, word);
assert.equal((await call("lyrics.get", { track_id: "jp-i.related" })).lyrics.text, word);
timing = "line";
assert.equal((await getLyrics()).lyrics.text, line);
timing = "none";
plainText = "plain words";
assert.deepEqual((await getLyrics()).lyrics, { format: "lrc", text: plainText });
plainText = "";
assert.equal((await getLyrics()).lyrics, null);

const encrypted = await call("media.resolve", { track_id: "jp-42", purpose: "preview" });
assert.equal(encrypted.kind, "refusal");
assert.equal(encrypted.refusal.reason, "unavailable");
assert.match(encrypted.refusal.message, /encrypted audio/);
const direct = await call("media.resolve", { track_id: "jp-i.upload", purpose: "import" });
assert.equal(direct.kind, "media");
assert.equal(direct.media.url, "https://store-012.blobstore.apple.com/upload.mp3?X-Amz-Date=21000101T000000Z&X-Amz-Expires=3600&X-Amz-Signature=x");
assert.equal(direct.media.file_extension, "mp3");
assert.equal(direct.media.content_type, "audio/mpeg");
assert.equal(direct.media.bit_rate, 320000);
const plain = await call("media.resolve", { track_id: "jp-43", purpose: "preview" });
assert.equal(plain.kind, "media");
assert.equal(plain.media.url, "https://aod-ssl.itunes.apple.com/media/song.m4a");
const split = await call("media.resolve", { track_id: "jp-44", purpose: "preview" });
assert.equal(split.kind, "refusal");
const regional = await call("media.resolve", { track_id: "jp-45", purpose: "preview" });
assert.equal(regional.refusal.message, "Not available in your region.");

await call("auth.sign_out");
await assert.rejects(getLyrics(), { code: "authentication_required" });
socialStatus = 404;
const fallbackSignIn = await call("auth.start");
const fallback = await call("auth.complete", { challenge: fallbackSignIn.challenge, credentials: { "media-user-token": encodedUserToken } });
assert.equal(fallback.session.account.display_name, "Apple Music · JP");
assert.match(fallback.session.account.id, /^[0-9a-f]{64}$/);
await call("auth.sign_out");
socialStatus = 0;
await call("session.restore", { credentials });
status = 429;
await assert.rejects(call("playlists"), { code: "rate_limited" });
status = 403;
await assert.rejects(call("playlists"), { code: "session_expired" });
assert.equal((await call("describe")).session.state, "expired");
