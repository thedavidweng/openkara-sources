#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Builds every source and lists its version in registry.json. The archives go
// to dist/<release tag>/. With --check, registry.json has to be up to date.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { checkRegistryChanges, RELEASES } from "./registry-changes.mjs";
import { addVersion, archiveName, bundle, pack } from "openkara-source-kit/build";
import { loadSource } from "openkara-source-kit/testing";

const { values: { check, base } } = parseArgs({ options: { check: { type: "boolean" }, base: { type: "string" } } });
if (base !== undefined && !check) throw new Error("--base requires --check");
const token = base === undefined ? undefined : process.env.REGISTRY_GITHUB_TOKEN;
// The read-only token is only needed by the metadata checker, not the source build.
delete process.env.REGISTRY_GITHUB_TOKEN;
let builds = { packages: [] };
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
  const url = `${RELEASES}/${tag}/${archiveName(manifest)}`;
  registry = addVersion(registry, manifest, archive, url);
  if (base !== undefined) builds = addVersion(builds, manifest, archive, url);
}

const text = `${JSON.stringify(registry, null, 2)}\n`;
if (check) {
  if (text !== listed) throw new Error("registry.json is out of date. Run npm run registry and commit it.");
  if (base !== undefined) {
    const count = await checkRegistryChanges(JSON.parse(readFileSync(base, "utf8")), registry, builds, { token });
    console.log(`Verified ${count} changed registry version(s).`);
  }
} else {
  writeFileSync("registry.json", text);
}
