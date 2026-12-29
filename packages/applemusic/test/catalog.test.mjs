import assert from "node:assert/strict";
import { loadSource } from "openkara-source-kit/testing";

const song = { kind: "song", trackName: "Test", artistName: "Singer", previewUrl: "https://example.org/clip" };
const { call } = await loadSource(new URL("..", import.meta.url).pathname, {
  respond({ url }) {
    const { pathname, searchParams } = new URL(url);
    if (pathname === "/search") {
      assert.equal(searchParams.get("term"), "a & b");
      return { body: { results: Array.from({ length: 26 }, (_, i) => ({ ...song, trackId: i + 1 })) } };
    }
    assert.equal(searchParams.get("country"), "jp");
    const ids = searchParams.get("id");
    assert.ok(["10", "42", "42,99"].includes(ids));
    if (ids === "10") assert.equal(searchParams.get("entity"), "song");
    return { body: { results: [{ wrapperType: "collection" }, { ...song, trackId: 42 }] } };
  },
});
const search = (query, cursor = null) => call("search", { query, cursor });
const first = await search("a & b");
assert.equal(first.items.length, 25);
assert.equal(first.items[0].refusal.reason, "no_media");
assert.ok(!JSON.stringify(first).includes("clip"));
const last = await search("a & b", first.next_cursor);
assert.deepEqual(last.items.map(s => s.id), ["us-26"]);
assert.equal(last.next_cursor, null);
await assert.rejects(search("a", "-1"), { code: "invalid_cursor" });
for (const path of ["album/example/10", "album/example/10?i=42", "song/42"]) {
  const page = await search("https://music.apple.com/jp/" + path);
  assert.deepEqual(page.items.map(s => s.id), ["jp-42"]);
}
const detail = await call("tracks.get", { track_ids: ["jp-42", "jp-99"] });
assert.deepEqual(detail.missing_ids, ["jp-99"]);
assert.equal(detail.items[0].title, "Test");
