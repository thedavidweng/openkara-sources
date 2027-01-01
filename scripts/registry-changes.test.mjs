// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { checkRegistryChanges, RELEASES } from "./registry-changes.mjs";

const empty = { packages: [] };
const bytes = Buffer.from("fixture archive");
const hash = (algorithm, format) => createHash(algorithm).update(bytes).digest(format);
function fixture(source, version, legacy = false) {
  const tag = `${source}${legacy ? "-quickjs" : ""}-v${version}`;
  const name = `openkara-source-${source}-${version}.tar.gz`;
  const url = `${RELEASES}/${tag}/${name}`;
  const entry = { version, size: bytes.length, integrity: `sha512-${hash("sha512", "base64")}`, urls: [url] };
  const registry = { packages: [{ package_id: `org.openkara.${source}-quickjs`, source_id: source, versions: [entry] }] };
  const asset = { name, size: bytes.length, digest: `sha256:${hash("sha256", "hex")}`, browser_download_url: url };
  return { tag, url, entry, registry, release: { tag_name: tag, assets: [asset] } };
}
const check = (f, built, request) => checkRegistryChanges(empty, f.registry, built, { request });
function published(f, body = bytes) {
  return async (url) => {
    if (url.endsWith(`/releases/tags/${f.tag}`)) return Response.json(f.release);
    assert.equal(url, f.url);
    return new Response(body);
  };
}
function absent(f, refs = [], status = 200) {
  return async (url) => {
    if (url.endsWith(`/releases/tags/${f.tag}`)) return new Response(null, { status: 404 });
    assert.ok(url.endsWith(`/git/matching-refs/tags/${f.tag}`));
    return Response.json(refs, { status });
  };
}
test("only added and modified versions download; deletions do not recheck the old archive", async () => {
  const f = fixture("qqmusic", "1.2.0");
  const never = () => assert.fail("unexpected request");
  assert.equal(await checkRegistryChanges(f.registry, structuredClone(f.registry), empty, { request: never }), 0);
  assert.equal(await checkRegistryChanges(f.registry, empty, empty, { request: never }), 0);
  const base = structuredClone(f.registry);
  base.packages[0].versions[0].size++;
  assert.equal(await checkRegistryChanges(base, f.registry, empty, { request: published(f) }), 1);
});
// #63 replaced published historical QQ/KuGou entries and added unpublished
// Apple Music history, alongside a legitimate new current version for each source.
for (const [source, version, current, previous] of [
  ["qqmusic", "1.1.2", "1.2.1", "1.2.0"],
  ["kugou", "1.0.2", "1.1.1", "1.1.0"],
  ["applemusic", "0.3.0", "0.4.0", null],
  ["applemusic", "0.1.0", "0.4.0", null],
]) {
  test(`rejects newly listed, missing historical archive ${source} ${version}`, async () => {
    const f = fixture(source, version);
    const build = fixture(source, current);
    const base = previous ? fixture(source, previous).registry : fixture("qqmusic", "1.2.0").registry;
    const head = structuredClone(build.registry);
    head.packages[0].versions.push(f.entry);
    if (!previous) head.packages.push(...base.packages);
    const request = (url) => url.endsWith(`/${build.tag}`) ? absent(build)(url) : absent(f)(url);
    await assert.rejects(checkRegistryChanges(base, head, build.registry, { request }), new RegExp(`${source}@${version}: release lookup: HTTP 404`));
  });
}
for (const [source, version, legacy] of [["qqmusic", "1.2.0"], ["kugou", "1.1.0"], ["netease", "2.2.3", true]]) {
  test(`accepts verified published archive ${source} ${version}`, async () => {
    const f = fixture(source, version, legacy);
    assert.equal(await check(f, empty, published(f)), 1);
  });
}
test("new release can match only a freshly built entry and a verifiably absent tag", async () => {
  const f = fixture("qqmusic", "1.9.0");
  const built = structuredClone(f.registry);
  assert.equal(await check(f, built, absent(f)), 1);
  await assert.rejects(check(f, built, absent(f, [{ ref: `refs/tags/${f.tag}` }])), /tag exists/);
  await assert.rejects(check(f, built, absent(f, [], 403)), /tag lookup: HTTP 403/);
  for (const status of [403, 429, 503]) {
    await assert.rejects(check(f, built, async () => new Response(null, { status })), new RegExp(`HTTP ${status}`));
  }
  f.entry.capabilities = ["offline"];
  await assert.rejects(check(f, built, absent(f)), /release lookup: HTTP 404/);
});
test("a changed previously-listed version must be published even when the current build matches", async () => {
  const f = fixture("qqmusic", "1.9.0");
  const base = structuredClone(f.registry);
  base.packages[0].versions[0].size++;
  await assert.rejects(checkRegistryChanges(base, f.registry, f.registry, { request: absent(f) }), /release lookup: HTTP 404/);
});
test("read-only token goes to GitHub metadata only, never to the public archive", async () => {
  const f = fixture("kugou", "1.1.0");
  const token = "test-only-token";
  const assertMetadata = (url, options) => {
    assert.equal(new URL(url).origin, "https://api.github.com");
    assert.equal(options.headers.Authorization, `Bearer ${token}`);
    assert.equal(options.redirect, "error");
  };
  const request = (url, options) => {
    if (url === f.url) assert.equal(options.headers, undefined);
    else assertMetadata(url, options);
    return published(f)(url);
  };
  assert.equal(await checkRegistryChanges(empty, f.registry, empty, { request, token }), 1);
  const newRequest = (url, options) => {
    assertMetadata(url, options);
    return absent(f)(url);
  };
  assert.equal(await checkRegistryChanges(empty, f.registry, f.registry, { request: newRequest, token }), 1);
});
test("current build cannot override a missing or mismatched published asset", async () => {
  const f = fixture("applemusic", "0.4.0");
  const built = structuredClone(f.registry);
  const asset = f.release.assets[0];
  f.release.assets = [];
  await assert.rejects(check(f, built, published(f)), /published asset/);
  f.release.assets = [{ ...asset, digest: `sha256:${"0".repeat(64)}` }];
  await assert.rejects(check(f, built, published(f)), /downloaded bytes/);
  f.release.assets = [asset];
  await assert.rejects(check(f, built, published(f, Buffer.concat([bytes, bytes]))), /exceeds declared size/);
  f.entry.integrity = "sha512-different";
  await assert.rejects(check(f, built, published(f)), /downloaded bytes/);
});
test("only canonical owner release URLs are fetched", async () => {
  const f = fixture("kugou", "1.1.0");
  const never = () => assert.fail("unexpected request");
  f.entry.urls = [];
  await assert.rejects(check(f, empty, { request: never }), /missing download URL/);
  f.entry.urls = ["https://example.org/archive"];
  await assert.rejects(check(f, empty, { request: never }), /canonical release asset URL/);
});
