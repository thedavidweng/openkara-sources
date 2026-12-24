#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { addVersion, archiveName, bundle, emptyRegistry, pack, readManifest } from "./build.mjs";
import { loadSource } from "./testing.mjs";

const USAGE = `Run it in the folder that has manifest.json and src/main.mjs.

  openkara-source build
      Checks the source and writes the archive to dist/.

  openkara-source call <method> [params as JSON] [--credentials file.json]
      Calls a method against the real service and prints the answer, such as
      openkara-source call search '{"query": "bach"}'

  openkara-source dev [--port 43110]
      Serves the source to OpenKara on this computer, built again whenever
      OpenKara refreshes.

  openkara-source release --repo owner/name --tag v1.0.0 [--registry registry.json]
      Writes the archive and registry.json for a GitHub release to dist/.
      --registry is the registry.json of the release before.`;

async function build(manifest) {
  return Buffer.from(pack(".", manifest, await bundle(".", manifest)));
}

function write(name, content) {
  mkdirSync("dist", { recursive: true });
  writeFileSync(join("dist", name), content);
  console.log(`dist/${name}  ${content.length} bytes`);
}

const commands = {
  async build() {
    const { manifest } = await loadSource(".");
    write(archiveName(manifest), await build(manifest));
  },

  async call({ credentials }, method, params = "{}") {
    if (!method) throw new Error(USAGE);
    const source = await loadSource(".");
    if (credentials) await source.call("session.restore", { credentials: JSON.parse(readFileSync(credentials, "utf8")) });
    console.log(JSON.stringify(await source.call(method, JSON.parse(params)), null, 2));
  },

  async dev({ port }) {
    const base = `http://127.0.0.1:${port}`;
    const archives = new Map();
    let last = { digest: "", registry: null };
    async function registry() {
      const { manifest } = await loadSource(".");
      const digest = createHash("sha256").update(await build(manifest)).digest("hex");
      if (digest !== last.digest) {
        // Each change is a version of its own, so OpenKara offers it as an update.
        const version = `${manifest.version}-dev.${Math.floor(Date.now() / 1000)}`;
        const changed = readManifest(".", { version });
        const archive = await build(changed);
        archives.set(`/${archiveName(changed)}`, archive);
        const empty = { ...emptyRegistry(changed, "https://github.com/thedavidweng/openkara"), registry_id: `${changed.package_id}.dev`, display_name: `${changed.name} (dev)` };
        last = { digest, registry: addVersion(empty, changed, archive, `${base}/${archiveName(changed)}`) };
        console.log(`Built ${version}`);
      }
      return JSON.stringify(last.registry);
    }
    await registry();
    const server = createServer(async (req, res) => {
      try {
        const body = req.url === "/registry.json" ? await registry() : archives.get(req.url);
        res.writeHead(body ? 200 : 404).end(body);
      } catch (error) {
        console.error(error.message);
        res.writeHead(500).end();
      }
    });
    server.listen(Number(port), "127.0.0.1", () => {
      console.log(`\nIn OpenKara, open Preferences > Online Sources > Discover > Source registries and add\n\n  ${base}/registry.json\n\nAfter a change, choose Check for updates there and update the source.`);
    });
  },

  async release({ repo, tag, registry }) {
    if (!repo || !tag) throw new Error(USAGE);
    const { manifest } = await loadSource(".");
    if (tag !== `v${manifest.version}`) throw new Error(`The tag is ${tag}, but manifest.json has version ${manifest.version}.`);
    const archive = await build(manifest);
    const name = archiveName(manifest);
    const before = registry ? JSON.parse(readFileSync(registry, "utf8")) : emptyRegistry(manifest, `https://github.com/${repo}`);
    write(name, archive);
    write("registry.json", `${JSON.stringify(addVersion(before, manifest, archive, `https://github.com/${repo}/releases/download/${tag}/${name}`), null, 2)}\n`);
  },
};

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    credentials: { type: "string" },
    port: { type: "string", default: "43110" },
    repo: { type: "string" },
    tag: { type: "string" },
    registry: { type: "string" },
  },
});
const [name, ...args] = positionals;
if (!Object.hasOwn(commands, name ?? "")) {
  console.error(USAGE);
  process.exitCode = 2;
} else {
  await commands[name](values, ...args).catch((error) => {
    console.error(error.code ? `${error.code}: ${error.message}` : error.message);
    process.exitCode = 1;
  });
}
