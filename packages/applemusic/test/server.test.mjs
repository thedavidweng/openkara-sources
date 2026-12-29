import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { once } from "node:events";
import { server } from "../musickit/server.mjs";

const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const origin = "https://music.example.org";
const host = await server(origin, "ABCDEFGHIJ", "0123456789", privateKey);
host.listen(0, "localhost");
await once(host, "listening");
try {
  const url = "http://localhost:" + host.address().port;
  assert.match(await (await fetch(url)).text(), /MusicKit\.configure/);
  const registry = await (await fetch(url + "/registry.json")).json();
  const version = registry.packages[0].versions[0];
  const archive = await (await fetch(url + new URL(version.urls[0]).pathname)).arrayBuffer();
  assert.equal(archive.byteLength, version.size);
  assert.equal("sha512-" + createHash("sha512").update(new Uint8Array(archive)).digest("base64"), version.integrity);
  const token = await (await fetch(url + "/developer-token")).text();
  const [header, payload, signature] = token.split(".");
  const claims = JSON.parse(Buffer.from(payload, "base64url"));
  assert.deepEqual(claims.origin, [origin]);
  assert.equal(claims.exp - claims.iat, 3600);
  assert.ok(verify("sha256", Buffer.from(header + "." + payload), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url")));
  assert.equal((await fetch(url + "/private-key")).status, 404);
} finally {
  host.close();
}
