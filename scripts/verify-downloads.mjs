#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Downloads every archive listed in registry.json and checks its size and integrity.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const registry = JSON.parse(readFileSync(new URL("../registry.json", import.meta.url), "utf8"));
let failed = false;
for (const { source_id, versions } of registry.packages) {
  for (const { version, size, integrity, urls } of versions) {
    for (const url of urls) {
      const response = await fetch(url);
      const body = Buffer.from(await response.arrayBuffer());
      const actual = "sha512-" + createHash("sha512").update(body).digest("base64");
      const problem = !response.ok ? `HTTP ${response.status}` : body.length !== size || actual !== integrity ? "size or integrity mismatch" : "";
      console.log(`${problem || "ok"}: ${source_id} ${version} ${url}`);
      failed ||= problem !== "";
    }
  }
}
process.exitCode = failed ? 1 : 0;
