// SPDX-License-Identifier: AGPL-3.0-only
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bundle, pack, addVersion, emptyRegistry, archiveName } from "openkara-source-kit/build";
import { loadSource } from "openkara-source-kit/testing";
import base from "../manifest.json" with { type: "json" };

export function prepare(origin) {
  const url = new URL(origin);
  if (url.protocol !== "https:" || url.origin !== origin) throw new Error("Provide an HTTPS origin without a path.");
  const manifest = {
    ...base,
    package_id: "org.openkara.applemusic-account",
    source_id: "applemusic-account",
    name: "Apple Music",
    description: "Browse your library, favorites and recommendations and look up synced lyrics. No audio streaming.",
    minimum_host_version: "0.29.0",
    protocol: { majors: [2], minor: 5 },
    capabilities: ["search", "track_details", "playlists", "playlist_tracks", "liked_tracks", "like_tracks", "lyrics"],
    requires_authentication: ["search", "tracks.get", "playlists", "playlist.tracks", "liked_tracks", "tracks.like", "lyrics.get"],
    authentication: {
      flow: "web", sign_in_url: origin + "/",
      navigation_origins: [origin, "https://authorize.music.apple.com", "https://appleid.apple.com", "https://account.apple.com"],
      cookie_names: ["music-user-token"],
    },
    resource_origins: [origin, "https://api.music.apple.com", "https://amp-api.music.apple.com", ...base.resource_origins.filter(s => s.endsWith(".mzstatic.com"))],
  };
  const scratch = new URL("../../../.scratch/", import.meta.url);
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(new URL("music-", scratch));
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  copyFileSync(new URL("account.mjs", import.meta.url), join(dir, "src/main.mjs"));
  copyFileSync(new URL("../LICENSE", import.meta.url), join(dir, "LICENSE"));
  return dir;
}

export async function release(origin) {
  const dir = prepare(origin);
  try {
    const { manifest } = await loadSource(dir);
    const archive = pack(dir, manifest, await bundle(dir, manifest));
    const path = "/" + archiveName(manifest);
    const registry = addVersion(emptyRegistry(manifest, origin), manifest, archive, origin + path);
    return { archive, path, registry: JSON.stringify(registry) };
  } finally {
    rmSync(dir, { recursive: true });
  }
}
