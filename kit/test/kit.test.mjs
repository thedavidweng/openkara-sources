// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { addVersion, emptyRegistry } from "openkara-source-kit/build";
import { loadSource } from "openkara-source-kit/testing";

const FIXTURE = fileURLToPath(new URL("./fixture", import.meta.url));
const CLI = fileURLToPath(new URL("../cli.mjs", import.meta.url));

// A service with one account. Tests change what it answers.
async function load(answers = {}) {
  const asked = [];
  const service = { "/me": { name: "Ada" }, "/poll": "pending", "/playlists": {}, ...answers };
  const source = await loadSource(FIXTURE, {
    respond({ url, headers }) {
      const { pathname, search } = new URL(url);
      asked.push(`${pathname}${search} ${headers.cookie ?? ""}`.trim());
      const answer = service[pathname];
      return answer.status ? answer : { body: JSON.stringify(answer) };
    },
  });
  return { ...source, service, asked };
}

// A copy of the fixture inside the kit, where it still finds openkara-source-kit.
function changed(t, change) {
  const dir = mkdtempSync(join(FIXTURE, "../tmp-"));
  t.after(() => rmSync(dir, { recursive: true }));
  cpSync(FIXTURE, dir, { recursive: true });
  const path = join(dir, "manifest.json");
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), ...change }));
  return dir;
}

test("describe reports the manifest, and the session without its credentials", async () => {
  const { call } = await load();
  const described = await call("describe", { protocol_majors: [2], host_version: "0.29.0" });
  assert.deepEqual(described.protocol, { major: 2, minor: 5 });
  assert.equal(described.package_version, "1.2.0");
  assert.deepEqual(described.session, { state: "signed_out", account: null, offline: null });
  await assert.rejects(call("describe", { protocol_majors: [3] }), { code: "incompatible_plugin" });
});

test("a QR sign-in goes from pending to complete", async () => {
  const { call, service, asked } = await load();
  await assert.rejects(call("playlists"), { code: "authentication_required" });
  const { challenge, presentation, poll_after_ms } = await call("auth.start");
  assert.deepEqual([presentation.content, poll_after_ms], ["scan me", 2000]);
  assert.deepEqual(await call("auth.poll", { challenge }), { state: "pending", poll_after_ms: 2000 });
  service["/poll"] = { key: "k", junk: "x" };
  const done = await call("auth.poll", { challenge });
  assert.deepEqual([done.state, done.session.account.display_name, done.credentials], ["complete", "Ada", { key: "k" }]);
  assert.deepEqual(asked, ["/poll?ticket", "/poll?ticket", "/me key=k"]);
  assert.deepEqual(await call("auth.poll", { challenge }), { state: "complete" });
  await call("playlists");
  assert.equal((await call("auth.sign_out")).state, "signed_out");
  await assert.rejects(call("playlists"), { code: "authentication_required" });
});

test("a cancelled or unknown challenge signs nobody in", async () => {
  const { call } = await load({ "/poll": { key: "k" } });
  const { challenge } = await call("auth.start");
  assert.deepEqual(await call("auth.cancel", { challenge }), { state: "cancelled" });
  assert.deepEqual(await call("auth.poll", { challenge }), { state: "cancelled" });
  await assert.rejects(call("auth.poll", { challenge: "other" }), { code: "challenge_expired" });
  assert.equal((await call("describe")).session.state, "signed_out");
});

test("a sign-out during a sign-in wins", async () => {
  const { call } = await load();
  const restoring = call("session.restore", { credentials: { key: "k" } });
  await call("auth.sign_out");
  await assert.rejects(restoring, { code: "cancelled" });
  assert.equal((await call("describe")).session.state, "signed_out");
});

test("a session the service rejects is expired, at the start or later", async () => {
  const { call, service } = await load({ "/me": {} });
  await assert.rejects(call("session.restore", { credentials: { key: "k" } }), { code: "session_expired" });
  assert.equal((await call("describe")).session.state, "expired");
  service["/me"] = { name: "Ada" };
  await call("session.restore", { credentials: { key: "k" } });
  service["/playlists"] = { expired: true };
  await assert.rejects(call("playlists"), { code: "session_expired" });
  assert.equal((await call("describe")).session.state, "expired");
});

test("a network failure while restoring keeps the session", async () => {
  const { call } = await load({ "/me": { status: 503, body: "<html>" } });
  await assert.rejects(call("session.restore", { credentials: { key: "k" } }), { code: "network" });
  assert.equal((await call("describe")).session.state, "signed_out");
});

test("params are checked and evened out before a method sees them", async () => {
  const { call } = await load();
  assert.deepEqual((await call("search", { query: "a" })).items, [{ query: "a", page: 1 }]);
  await assert.rejects(call("search", { query: " " }), { code: "invalid_request" });
  await assert.rejects(call("search", { query: "a", cursor: "x" }), { code: "invalid_cursor" });
  await assert.rejects(call("media.resolve", { track_id: "1", purpose: "import" }), { code: "unsupported_operation" });
  assert.deepEqual((await call("tracks.get", { track_ids: ["1", "1"] })).missing_ids, ["1"]);
});

test("only URLs on declared origins are handed out", async () => {
  const { call } = await load();
  assert.deepEqual((await call("tracks.get", { track_ids: ["1"] })).items, [{ url: "https://img.example.org/a.jpg", headers: {}, expires_at: null }, null, null]);
  assert.equal((await call("media.resolve", { track_id: "1", purpose: "preview" })).refusal.message, "https://media.example.org/a");
});

test("word-timed lyrics become TTML", async () => {
  const { call } = await load();
  assert.deepEqual((await call("lyrics.get", { track_id: "1" })).lyrics, {
    format: "ttml",
    text: '<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="1.000s" end="3.000s"><span begin="1.000s" end="1.500s">A&amp;B</span> <span begin="1.600s" end="3.000s">c</span></p></div></body></tt>',
  });
});

test("the sandbox has only the language and openkara", async (t) => {
  const dir = changed(t, { capabilities: ["search"], authentication: { flow: "none" }, requires_authentication: [] });
  const names = ["fetch", "URL", "Buffer", "process", "console", "TextDecoder", "WebAssembly", "setInterval"];
  writeFileSync(
    join(dir, "src/main.mjs"),
    `const C = openkara.crypto, E = openkara.encoding, hex = (b) => E.hexEncode(b);
     const key = E.hexDecode("000102030405060708090a0b0c0d0e0f"), iv = new Uint8Array(12);
     export default {
       search: async ({ rsa }) => ({
         present: [${names.map((name) => `typeof ${name}`)}],
         own: C.digest("md5", "") instanceof Uint8Array,
         md5: hex(C.digest("md5", "abc")),
         hmac: hex(C.hmac("sha256", "key", "abc")),
         ecb: E.utf8Decode(C.aesDecrypt({ mode: "ecb", key }, C.aesEncrypt({ mode: "ecb", key }, "héllo"))),
         gcm: E.utf8Decode(C.aesDecrypt({ mode: "gcm", key, iv, aad: "a" }, C.aesEncrypt({ mode: "gcm", key, iv, aad: "a" }, "héllo"))),
         rsa: hex(C.rsaPublic({ pem: rsa }, "abc")),
         base64: [E.base64Encode("a>?"), E.base64Encode("a?>~", { urlSafe: true }), E.base64Encode("a", { padding: false }), E.utf8Decode(E.base64Decode("YT8-"))],
         undeclared: await openkara.request({ url: "https://other.example.org/" }).catch((e) => e.code),
         eval: (() => { try { return (0, eval)("1") } catch (e) { return e.name } })(),
       }),
     };`,
  );
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const { call } = await loadSource(dir);
  const result = await call("search", { rsa: publicKey.export({ type: "spki", format: "pem" }) });
  assert.deepEqual(new Set(result.present), new Set(["undefined"]));
  const opened = crypto.privateDecrypt({ key: privateKey, padding: crypto.constants.RSA_NO_PADDING }, Buffer.from(result.rsa, "hex"));
  assert.equal(opened.toString("latin1").replace(/^\0+/, ""), "abc");
  assert.deepEqual({ ...result, present: 0, rsa: 0 }, {
    present: 0,
    rsa: 0,
    own: true,
    md5: "900150983cd24fb0d6963f7d28e17f72",
    hmac: crypto.createHmac("sha256", "key").update("abc").digest("hex"),
    ecb: "héllo",
    gcm: "héllo",
    base64: ["YT4/", "YT8-fg==", "YQ", "a?>"],
    undeclared: "invalid_resource",
    eval: "EvalError",
  });
});

test("cookies are kept, and a redirect cannot leave the declared origins", async (t) => {
  const dir = changed(t, { capabilities: ["search"], authentication: { flow: "none" }, requires_authentication: [] });
  writeFileSync(join(dir, "src/main.mjs"), `export default { search: ({ query }) => openkara.request({ url: query, headers: { Cookie: "own=1", "Music-User-Token": "fixture" } }) };`);
  const seen = [];
  const { call } = await loadSource(dir, {
    respond({ url, headers }) {
      assert.equal(headers["music-user-token"], url.startsWith("https://img.") ? undefined : "fixture");
      seen.push(`${new URL(url).host} ${headers.cookie ?? "-"}`);
      if (url.endsWith("/in")) return { status: 302, headers: { location: "https://img.example.org/a" }, setCookies: ["s=1; Domain=.example.org; Path=/"] };
      if (url.endsWith("/out")) return { status: 302, headers: { location: "https://other.example.org/a" } };
      return { body: "ok" };
    },
  });
  assert.equal((await call("search", { query: "https://api.example.org/in" })).url, "https://img.example.org/a");
  await assert.rejects(call("search", { query: "https://api.example.org/out" }), { code: "invalid_resource" });
  assert.deepEqual(seen, ["api.example.org own=1", "img.example.org s=1", "api.example.org own=1; s=1"]);
});

test("a wrong manifest is explained in full", async (t) => {
  const dir = changed(t, { source_id: "Bad Id", version: "1", media_origins: ["https://media.example.org/"], capabilities: ["search", "sing"] });
  await assert.rejects(loadSource(dir), ({ message }) => ["source_id", "version", "media_origins", 'no "sing"'].every((part) => message.includes(part)));
  const promises = changed(t, { capabilities: ["search", "liked_tracks"] });
  await assert.rejects(loadSource(promises), /"liked_tracks" needs the method "liked_tracks"/);
});

test("a release has an archive OpenKara can check and keeps earlier versions listed", (t) => {
  const dir = changed(t, {});
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8" });
  assert.equal(run("release", "--repo", "ada/fixture", "--tag", "v1.2.0").status, 0);
  const first = readFileSync(join(dir, "dist/registry.json"), "utf8");
  const [entry] = JSON.parse(first).packages;
  const archive = readFileSync(join(dir, "dist/openkara-source-fixture-1.2.0.tar.gz"));
  assert.deepEqual(
    [entry.versions[0].size, entry.versions[0].integrity, entry.versions[0].urls],
    [
      archive.length,
      `sha512-${crypto.createHash("sha512").update(archive).digest("base64")}`,
      ["https://github.com/ada/fixture/releases/download/v1.2.0/openkara-source-fixture-1.2.0.tar.gz"],
    ],
  );
  const listed = spawnSync("tar", ["tzf", join(dir, "dist/openkara-source-fixture-1.2.0.tar.gz")], { encoding: "utf8" });
  assert.deepEqual(listed.stdout.trim().split("\n"), ["package/LICENSE", "package/dist/entry.mjs", "package/manifest.json", "package/src/main.mjs"]);

  assert.match(run("release", "--repo", "ada/fixture", "--tag", "v2.0.0").stderr, /manifest\.json has version 1\.2\.0/);
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ ...manifest, version: "1.3.0" }));
  writeFileSync(join(dir, "previous.json"), first);
  assert.equal(run("release", "--repo", "ada/fixture", "--tag", "v1.3.0", "--registry", "previous.json").status, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "dist/registry.json"), "utf8")).packages[0].versions.map((v) => v.version), ["1.3.0", "1.2.0"]);
});

test("a released version cannot change", async () => {
  const { manifest } = await load();
  const listed = addVersion(emptyRegistry(manifest, "https://example.org"), manifest, Buffer.from("a"), "https://example.org/a");
  assert.equal(addVersion(listed, manifest, Buffer.from("a"), "https://example.org/a"), listed);
  assert.throws(() => addVersion(listed, manifest, Buffer.from("b"), "https://example.org/a"), /Raise "version"/);
});

test("protocol 2.5 native_media capabilities, optional_capabilities, and minimum_minor are emitted", async (t) => {
  const dir = changed(t, {
    protocol: { majors: [2], minor: 5, minimum_minor: 5 },
    capabilities: ["search", "native_media:itunes"],
    optional_capabilities: ["playback_events"],
  });
  const { manifest } = await loadSource(dir);
  const reg = addVersion(emptyRegistry(manifest, "https://example.org"), manifest, Buffer.from("archive"), "https://example.org/a.tgz");
  const ver = reg.packages[0].versions[0];
  assert.equal(ver.protocol_minimum_minor, 5);
  assert.deepEqual(ver.capabilities, ["search", "native_media:itunes"]);
  assert.deepEqual(ver.optional_capabilities, ["playback_events"]);
});
