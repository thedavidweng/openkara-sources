#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Builds every source and lists its version in registry.json. The archives go
// to dist/<release tag>/. With --check, registry.json has to be up to date.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addVersion, archiveName, bundle, pack } from "openkara-source-kit/build";
import { loadSource } from "openkara-source-kit/testing";

const RELEASES = "https://github.com/thedavidweng/openkara-sources/releases/download";
const listed = readFileSync("registry.json", "utf8");

rmSync("dist", { recursive: true, force: true });
let registry = JSON.parse(listed);
for (const name of readdirSync("packages")) {
  const dir = join("packages", name);
  const { manifest } = await loadSource(dir);
  const archive = pack(dir, manifest, await bundle(dir, manifest));
  const tag = `${manifest.source_id}-v${manifest.version}`;
  mkdirSync(join("dist", tag), { recursive: true });
  writeFileSync(join("dist", tag, archiveName(manifest)), archive);
  registry = addVersion(registry, manifest, archive, `${RELEASES}/${tag}/${archiveName(manifest)}`);
}

const text = `${JSON.stringify(registry, null, 2)}\n`;
if (process.argv.includes("--check")) {
  if (text !== listed) throw new Error("registry.json is out of date. Run npm run registry and commit it.");
} else {
  writeFileSync("registry.json", text);
}
