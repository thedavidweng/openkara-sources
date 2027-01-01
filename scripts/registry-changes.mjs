// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

const REPO = "thedavidweng/openkara-sources";
const API = `https://api.github.com/repos/${REPO}`;
export const RELEASES = `https://github.com/${REPO}/releases/download`;
const MAX_ARCHIVE_BYTES = 32 * 1024 * 1024; // OpenKara's package limit.

function* versions(registry) {
  for (const { package_id, source_id, versions } of registry.packages) {
    for (const entry of versions) {
      yield { key: JSON.stringify([package_id, source_id, entry.version]), source_id, entry };
    }
  }
}

async function checkArchive(source, entry, built, request, token) {
  const { version, urls, size, integrity } = entry;
  if (!/^[a-z][a-z0-9_-]{0,63}$/.test(source) || !/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(version)) {
    throw new Error("invalid source ID or version");
  }
  const tag = `${source}-v${version}`;
  const name = `openkara-source-${source}-${version}.tar.gz`;
  const tags = [tag, `${source}-quickjs-v${version}`]; // Older published releases use the latter.
  if (!Number.isSafeInteger(size) || size < 1 || size > MAX_ARCHIVE_BYTES) throw new Error("invalid archive size");
  if (!Array.isArray(urls) || !urls.length) throw new Error("missing download URL");
  for (const url of urls) {
    const releaseTag = tags.find((candidate) => url === `${RELEASES}/${candidate}/${name}`);
    if (!releaseTag) throw new Error("expected this repository's canonical release asset URL");
    const get = (path) => request(`${API}/${path}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    const response = await get(`releases/tags/${releaseTag}`);
    if (response.status === 404 && releaseTag === tag && isDeepStrictEqual(entry, built)) {
      // Only the freshly generated (not the PR-supplied) entry can be published after merge.
      // A successful ref lookup distinguishes a new tag from an unavailable repository.
      const refs = await get(`git/matching-refs/tags/${tag}`);
      if (!refs.ok) throw new Error(`tag lookup: HTTP ${refs.status}`);
      const matches = await refs.json();
      if (!Array.isArray(matches)) throw new Error("invalid tag lookup response");
      if (matches.some((r) => r.ref === `refs/tags/${tag}`)) {
        throw new Error("the tag exists but its public release is missing");
      }
      continue;
    }
    if (!response.ok) throw new Error(`release lookup: HTTP ${response.status}`);
    const release = await response.json();
    const asset = release.assets.find((a) => a.name === name && a.browser_download_url === url);
    if (release.tag_name !== releaseTag || release.draft || asset?.size !== size || !/^sha256:[a-f0-9]{64}$/.test(asset?.digest)) {
      throw new Error("published asset, size or SHA-256 digest does not match the expected release");
    }
    // Asset redirects are public; never send the metadata token to the download.
    const download = await request(url, { signal: AbortSignal.timeout(120_000) });
    if (!download.ok || !download.body) throw new Error(`download: HTTP ${download.status}`);
    const sha256 = createHash("sha256"), sha512 = createHash("sha512");
    let length = 0;
    for await (const chunk of download.body) {
      length += chunk.length;
      if (length > size) throw new Error("download exceeds declared size");
      sha256.update(chunk);
      sha512.update(chunk);
    }
    if (length !== size || `sha256:${sha256.digest("hex")}` !== asset.digest || `sha512-${sha512.digest("base64")}` !== integrity) {
      throw new Error("downloaded bytes do not match release SHA-256, registry integrity or size");
    }
  }
}

/** Only newly listed or changed versions need the PR-time network check; daily still checks all. */
export async function checkRegistryChanges(base, head, builds, { request = fetch, token } = {}) {
  const previous = new Map(Array.from(versions(base), ({ key, entry }) => [key, entry]));
  const fresh = new Map(Array.from(versions(builds), ({ key, entry }) => [key, entry]));
  const seen = new Set();
  let checked = 0;
  for (const { key, source_id, entry } of versions(head)) {
    if (seen.has(key)) throw new Error(`duplicate registry version: ${key}`);
    seen.add(key);
    if (isDeepStrictEqual(previous.get(key), entry)) continue;
    try {
      await checkArchive(source_id, entry, previous.has(key) ? undefined : fresh.get(key), request, token);
    } catch (error) {
      throw new Error(`${source_id}@${entry.version}: ${error.message}`, { cause: error });
    }
    checked++;
  }
  return checked;
}
