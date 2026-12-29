// SPDX-License-Identifier: AGPL-3.0-only
import { createPrivateKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { release } from "./build.mjs";
import { createServer } from "node:http";

const page = readFileSync(new URL("index.html", import.meta.url));
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");

export async function server(origin, team, kid, key) {
  if (new URL(origin).origin !== origin || !origin.startsWith("https://")) throw new Error("Invalid HTTPS origin");
  if (![team, kid].every(id => /^[A-Z0-9]{10}$/.test(id))) throw new Error("Invalid MusicKit team or key ID");
  if (key.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw new Error("Expected a MusicKit P-256 key");
  const { archive, path, registry } = await release(origin);
  let token, expires = 0;
  return createServer((req, res) => {
    if (req.method !== "GET") return res.writeHead(405).end();
    if (req.url === "/") {
      return res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "X-Frame-Options": "DENY" }).end(page);
    }
    if (req.url === "/registry.json") return res.writeHead(200, { "Content-Type": "application/json" }).end(registry);
    if (req.url === path) return res.writeHead(200, { "Content-Type": "application/gzip" }).end(archive);
    if (req.url !== "/developer-token") return res.writeHead(404).end();
    const now = Math.floor(Date.now() / 1000);
    if (now + 300 >= expires) {
      expires = now + 3600;
      const input = encode({ alg: "ES256", kid }) + "." + encode({ iss: team, iat: now, exp: expires, origin: [origin] });
      token = input + "." + sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" }).toString("base64url");
    }
    res.writeHead(200, { "Content-Type": "text/plain", "Cache-Control": "no-store" }).end(token);
  });
}

if (import.meta.main) {
  const { MUSICKIT_ORIGIN, MUSICKIT_TEAM_ID, MUSICKIT_KEY_ID, MUSICKIT_PRIVATE_KEY } = process.env;
  const app = await server(MUSICKIT_ORIGIN, MUSICKIT_TEAM_ID, MUSICKIT_KEY_ID, createPrivateKey(MUSICKIT_PRIVATE_KEY));
  app.listen(8787, "localhost");
}
