// SPDX-License-Identifier: MIT
// From a source folder to what OpenKara installs: the complete manifest, the
// bundled entry module, the archive and the registry entry.
import { createHash } from "node:crypto";
import { existsSync, globSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import * as esbuild from "esbuild";
import { gzipSync } from "fflate";
import { writeTar } from "./tar.mjs";

const ENTRY = "dist/entry.mjs";
const PROTOCOL_MINOR = 5;
const MAX_ARCHIVE_BYTES = 32 * 1024 * 1024;
const PACKED = ["src/**/*", "LICENSE", "LICENSES/*", "NOTICE", "README.md", "SOURCES.md"];
// Each capability and the method that carries it out.
export const CAPABILITIES = {
  search: "search",
  liked_tracks: "liked_tracks",
  playlists: "playlists",
  playlist_tracks: "playlist.tracks",
  track_details: "tracks.get",
  preview: "media.resolve",
  import: "media.resolve",
  offline: "media.resolve",
  lyrics: "lyrics.get",
  similar_tracks: "similar_tracks",
  like_tracks: "tracks.like",
  playback_events: "playback.events",
};

const NATIVE_MEDIA_CAPABILITY = /^native_media:[a-z][a-z0-9_-]{0,31}$/;
const validCapability = (capability) => Boolean(CAPABILITIES[capability] || NATIVE_MEDIA_CAPABILITY.test(capability));

const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-(0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(\.(0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?$/;
const ID = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const isUrl = (value) => URL.canParse(value) && new URL(value).protocol === "https:" && !new URL(value).username;
const isOrigin = (value) => isUrl(value) && new URL(value).origin === value;
const isText = (value) => typeof value === "string" && value.trim() !== "";

function manifestProblems(m) {
  const problems = [];
  const expect = (holds, problem) => holds || problems.push(problem);
  expect(ID.test(m.package_id), "package_id: lowercase letters, digits, dots, dashes and underscores");
  expect(/^[a-z][a-z0-9_-]{0,63}$/.test(m.source_id), "source_id: lowercase letters, digits, dashes and underscores, starting with a letter");
  for (const field of ["version", "minimum_host_version"]) expect(SEMVER.test(m[field]), `${field}: a version such as 1.0.0`);
  for (const field of ["name", "description", "license"]) expect(isText(m[field]), `${field}: missing`);
  expect(Array.isArray(m.capabilities) && m.capabilities.length > 0, "capabilities: name at least one");
  for (const capability of m.capabilities ?? []) expect(validCapability(capability), `capabilities: there is no "${capability}"`);
  if (m.optional_capabilities !== undefined) {
    expect(Array.isArray(m.optional_capabilities), "optional_capabilities: must be a list");
    for (const capability of m.optional_capabilities ?? []) expect(validCapability(capability), `optional_capabilities: there is no "${capability}"`);
    expect(new Set(m.optional_capabilities).size === m.optional_capabilities?.length, "optional_capabilities: an entry is there twice");
  }
  for (const field of ["resource_origins", "media_origins"]) {
    expect(Array.isArray(m[field]), `${field}: a list, empty if there are none`);
    for (const origin of m[field] ?? []) expect(isOrigin(origin), `${field}: "${origin}" is not an origin such as https://api.example.com`);
  }
  for (const field of ["capabilities", "resource_origins", "media_origins"])
    expect(new Set(m[field]).size === m[field]?.length, `${field}: an entry is there twice`);

  const auth = m.authentication;
  expect(["none", "web", "plugin"].includes(auth?.flow), 'authentication: "flow" is "none", "web" or "plugin"');
  if (auth?.flow === "plugin")
    expect(auth.presentations?.length && auth.presentations.every((kind) => kind === "qr" || kind === "text"), 'authentication: "presentations" lists "qr", "text" or both');
  if (auth?.flow === "web") {
    expect(auth.cookie_names?.length, 'authentication: "cookie_names" lists the cookies to keep');
    for (const origin of auth.navigation_origins ?? []) expect(isOrigin(origin), `authentication: "${origin}" is not an origin such as https://example.com`);
    expect(isUrl(auth.sign_in_url) && auth.navigation_origins?.includes(new URL(auth.sign_in_url).origin), 'authentication: "sign_in_url" has to be on one of "navigation_origins"');
  }
  return problems;
}

function check(problems, what) {
  if (problems.length) throw new Error(`${what}\n${problems.map((problem) => `  - ${problem}`).join("\n")}`);
}

/** The author's manifest.json with the fields that are the same for every source filled in. */
export function readManifest(dir, overrides) {
  const authored = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  const manifest = {
    manifest_version: 1,
    publisher: String(authored.package_id).split(".").slice(0, -1).join(".") || authored.package_id,
    protocol: { majors: [2], minor: PROTOCOL_MINOR },
    runtime: { kind: "openkara-js", major: 1 },
    entry: ENTRY,
    requires_authentication: [],
    ...authored,
    ...overrides,
  };
  check(manifestProblems(manifest), `${join(dir, "manifest.json")} needs a change:`);
  return manifest;
}

/** One self-contained module. An import of the manifest gets the complete one. */
export async function bundle(dir, manifest, options) {
  const result = await esbuild.build({
    absWorkingDir: resolve(dir),
    entryPoints: ["src/main.mjs"],
    bundle: true,
    format: "esm",
    platform: "neutral",
    mainFields: ["module", "main"],
    target: "es2022",
    write: false,
    logLevel: "silent",
    plugins: [
      {
        name: "manifest",
        setup(build) {
          build.onLoad({ filter: /[\\/]manifest\.json$/ }, () => ({ contents: JSON.stringify(manifest), loader: "json" }));
        },
      },
    ],
    ...options,
  });
  return result.outputFiles[0].text;
}

/** Whether the module has the methods that the manifest promises. */
export function checkMethods(manifest, source) {
  const has = (method) => typeof source[method] === "function";
  const problems = manifest.capabilities
    .filter((capability) => CAPABILITIES[capability] && !has(CAPABILITIES[capability]))
    .map((capability) => `capability "${capability}" needs the method "${CAPABILITIES[capability]}"`);
  for (const method of manifest.requires_authentication) if (!has(method)) problems.push(`requires_authentication: there is no method "${method}"`);
  const signIn = { none: [], web: ["session.restore", "auth.start", "auth.complete"], plugin: ["session.restore", "auth.start", "auth.poll"] };
  for (const method of signIn[manifest.authentication.flow]) if (!has(method)) problems.push(`"flow": "${manifest.authentication.flow}" needs signIn (no "${method}")`);
  check(problems, "src/main.mjs does not match manifest.json:");
}

/** The same files give the same bytes on every machine, so a release can be checked by building it again. */
export function pack(dir, manifest, entry) {
  const text = (path, content) => ({ path: `package/${path}`, data: Buffer.from(content) });
  const files = globSync(PACKED, { cwd: dir, withFileTypes: true })
    .filter((file) => file.isFile())
    .map((file) => join(file.parentPath, file.name));
  const root = resolve(dir);
  const archive = gzipSync(
    writeTar([
      text("manifest.json", `${JSON.stringify(manifest, null, 2)}\n`),
      text(ENTRY, entry),
      ...files.map((file) => ({ path: `package/${resolve(file).slice(root.length + 1).replaceAll("\\", "/")}`, data: readFileSync(file) })),
    ]),
    { level: 9, mtime: 0 },
  );
  if (archive.length > MAX_ARCHIVE_BYTES) throw new Error(`The archive has ${archive.length} bytes. OpenKara takes at most ${MAX_ARCHIVE_BYTES}.`);
  if (!existsSync(join(dir, "LICENSE"))) throw new Error(`${dir} has no LICENSE file.`);
  return archive;
}

export const archiveName = ({ source_id, version }) => `openkara-source-${source_id}-${version}.tar.gz`;

/** Adds a version to a registry, newest first. A version that is there already has to have the same bytes. */
export function addVersion(registry, manifest, archive, url) {
  const { package_id, source_id, name, description, license, version } = manifest;
  const integrity = `sha512-${createHash("sha512").update(archive).digest("base64")}`;
  const listed = registry.packages.find((entry) => entry.package_id === package_id);
  const present = listed?.versions.find((entry) => entry.version === version);
  if (present) {
    if (present.integrity !== integrity) throw new Error(`${package_id} ${version} is released already with other contents. Raise "version" in manifest.json.`);
    return registry;
  }
  const added = {
    version,
    protocol_majors: manifest.protocol.majors,
    ...(manifest.protocol.minimum_minor ? { protocol_minimum_minor: manifest.protocol.minimum_minor } : {}),
    minimum_host_version: manifest.minimum_host_version,
    size: archive.length,
    integrity,
    urls: [url],
    resource_origins: manifest.resource_origins,
    media_origins: manifest.media_origins,
    capabilities: manifest.capabilities,
    ...(manifest.optional_capabilities?.length ? { optional_capabilities: manifest.optional_capabilities } : {}),
  };
  const entry = { package_id, source_id, name, description, license, versions: [added, ...(listed?.versions ?? [])] };
  const packages = listed ? registry.packages.map((other) => (other === listed ? entry : other)) : [...registry.packages, entry];
  return { ...registry, packages };
}

export const emptyRegistry = (manifest, homepage) => ({
  format_version: 1,
  registry_id: manifest.package_id,
  display_name: manifest.name,
  homepage,
  packages: [],
});
