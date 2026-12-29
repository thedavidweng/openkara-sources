// SPDX-License-Identifier: AGPL-3.0-only
import { artwork, fail, mediaUrls, request, session } from "openkara-source-kit";

export const API = "https://api.music.apple.com";
export const AMP = "https://amp-api.music.apple.com";
export const WEB = "https://music.apple.com";
const PLAYBACK = "https://play.music.apple.com/WebObjects/MZPlay.woa/wa/webPlayback";
const USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const TOKEN_KEY = "apple-developer-token";
const TOKEN_CANDIDATE = /eyJ[A-Za-z0-9_-]{10,300}\.eyJ[A-Za-z0-9_-]{20,2000}\.[A-Za-z0-9_-]{20,500}/g;

let memoryToken = null;

function decodePart(text) {
  return JSON.parse(openkara.encoding.utf8Decode(openkara.encoding.base64Decode(text)));
}

function validDeveloperToken(candidate, now) {
  const parts = candidate.split(".");
  if (parts.length !== 3) return null;
  try {
    const header = decodePart(parts[0]);
    const payload = decodePart(parts[1]);
    const origins = Array.isArray(payload.root_https_origin) ? payload.root_https_origin : [];
    if (header.alg !== "ES256" || !payload.iss || payload.iat <= 0 || payload.exp <= now) return null;
    if (typeof payload.origin === "string" && payload.origin.includes("*")) return null;
    if (!origins.some(origin => String(origin).trim().toLowerCase() === "apple.com")) return null;
    return { token: candidate, exp: payload.exp };
  } catch {
    return null;
  }
}

function scriptsFrom(page) {
  const scripts = [];
  const tags = page.match(/<script\b[^>]*>/gi) ?? [];
  for (const tag of tags) {
    const raw = /\ssrc\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.replaceAll("&amp;", "&");
    if (!raw || raw.length > 2048 || raw.includes("?") || raw.includes("#")) continue;
    let path = null;
    if (raw.startsWith("/")) path = raw;
    else if (raw.startsWith(WEB + "/")) path = raw.slice(WEB.length);
    if (!/^\/assets\/index(?:-legacy)?[~-][A-Za-z0-9_-]+\.js$/.test(path ?? "")) continue;
    const url = WEB + path;
    if (!scripts.includes(url)) scripts.push(url);
    if (scripts.length === 4) break;
  }
  return scripts;
}

/** Apple's own public web-player developer token. It is not a user credential. */
export async function developerToken() {
  const now = Math.floor(Date.now() / 1000);
  if (memoryToken?.exp > now + 300) return memoryToken.token;
  try {
    const stored = JSON.parse(openkara.storage.get(TOKEN_KEY) ?? "null");
    if (stored?.exp > now + 300 && typeof stored.token === "string") {
      memoryToken = stored;
      return stored.token;
    }
  } catch {
    openkara.storage.remove(TOKEN_KEY);
  }
  const page = await request(WEB + "/", { responseType: "text" });
  const scripts = scriptsFrom(page);
  if (!scripts.length) fail("source_unavailable", "Apple Music did not publish its web player.");
  let fallback = null;
  for (const script of scripts) {
    const bundle = await request(script, { responseType: "text" });
    for (const candidate of bundle.match(TOKEN_CANDIDATE) ?? []) {
      const found = validDeveloperToken(candidate, now);
      if (!found) continue;
      if (!fallback) fallback = found;
      const issuer = decodePart(candidate.split(".")[1]).iss;
      if (issuer === "AMPWebPlay") {
        memoryToken = found;
        openkara.storage.set(TOKEN_KEY, JSON.stringify(found));
        return found.token;
      }
    }
  }
  if (fallback) {
    memoryToken = fallback;
    openkara.storage.set(TOKEN_KEY, JSON.stringify(fallback));
    return fallback.token;
  }
  fail("source_unavailable", "Apple Music did not publish a usable web token.");
}

export function requireAccount() {
  if (session.state === "signed_in") return session.credentials;
  fail(session.state === "expired" ? "session_expired" : "authentication_required");
}

export async function api(path, params = {}, { method = "GET", credentials = session.credentials, host = API, lyrics = false, body } = {}) {
  const developer = await developerToken();
  const headers = {
    Authorization: "Bearer " + developer,
    Origin: WEB,
    Referer: WEB + "/",
    "User-Agent": USER_AGENT,
  };
  const userToken = credentials?.["media-user-token"];
  const personal = lyrics || path.startsWith("me/");
  if (userToken && personal) headers["Media-User-Token"] = userToken;
  if (lyrics) {
    delete headers["Media-User-Token"];
    headers.Cookie = "media-user-token=" + userToken;
  }
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (!lyrics && credentials?.language && params.l === undefined) params = { ...params, l: credentials.language };
  const suffix = Object.keys(params).length
    ? "?" + Object.entries(params).map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`).join("&")
    : "";
  const res = await openkara.request({
    url: host + "/v1/" + path + suffix,
    method, headers, responseType: "text",
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const accountRequest = Boolean(userToken && personal);
  if (res.status === 401) fail(accountRequest ? "session_expired" : "source_unavailable", "Apple Music rejected the web token.");
  if (res.status === 403) fail(accountRequest ? "session_expired" : "source_unavailable", "Apple Music rejected the account token.");
  if (res.status === 429) fail("rate_limited");
  if (res.status === 404 && lyrics) return { data: [] };
  if (res.status === 404) fail("not_found");
  if (res.status < 200 || res.status >= 300) fail("network", "HTTP " + res.status);
  if (!res.body.trim()) return {};
  try {
    return JSON.parse(res.body);
  } catch {
    fail("invalid_response", "Apple Music returned invalid JSON.");
  }
}

export function key(id) {
  const parts = /^([a-z]{2})-(\d+|i\.[A-Za-z0-9_-]+)$/.exec(id);
  if (!parts) fail("invalid_request");
  return parts.slice(1);
}

function signedUrlExpiry(url) {
  const date = /[?&]X-Amz-Date=(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z(?:&|$)/.exec(url);
  const lifetime = /[?&]X-Amz-Expires=(\d{1,7})(?:&|$)/.exec(url);
  if (!date || !lifetime) return null;
  const [year, month, day, hour, minute, second] = date.slice(1).map(Number);
  return new Date(Date.UTC(year, month - 1, day, hour, minute, second) + Number(lifetime[1]) * 1000).toISOString();
}

function imageResource(url) {
  const resource = artwork(url);
  if (resource) return resource;
  const [media] = mediaUrls([url]);
  return media ? { url: media, headers: {}, expires_at: signedUrlExpiry(media) } : null;
}

export const cover = attributes => imageResource(
  attributes?.artwork?.url
    ?.replace("{w}", "600")
    .replace("{h}", "600")
    .replace("{c}", "bb")
    .replace("{f}", "jpg"),
);

const numericId = value => /^[1-9]\d{0,19}$/.test(String(value ?? "")) ? String(value) : null;

export function catalogPlayId(playParams, item = null) {
  if (playParams?.kind && playParams.kind !== "song") return null;
  for (const value of [playParams?.catalogId, playParams?.globalId]) {
    const id = numericId(value);
    if (id) return id;
  }
  for (const related of item?.relationships?.catalog?.data ?? []) {
    if (related.type === "songs") {
      const id = numericId(related.id);
      if (id) return id;
    }
  }
  return !playParams?.isLibrary ? numericId(playParams?.id) : null;
}

export function track(item, country) {
  const a = item.attributes ?? {};
  const id = item.id;
  const related = item.relationships?.artists?.data?.map(artist => artist.attributes?.name).filter(Boolean) ?? [];
  return {
    id: country + "-" + id,
    title: a.name,
    artists: [...new Set(related.length ? related : [a.artistName].filter(Boolean))],
    album: a.albumName ?? null,
    duration_ms: a.durationInMillis ?? null,
    artwork: cover(a),
    isrc: a.isrc ?? null,
    refusal: null,
    ...(a.releaseDate && { release_year: Number(a.releaseDate.slice(0, 4)) }),
    ...(typeof a.inFavorites === "boolean" && { liked: a.inFavorites }),
  };
}

export function next(page) {
  if (!page?.next) return null;
  const offset = /[?&]offset=(\d+)/.exec(page.next)?.[1];
  if (offset) return offset;
  const numbered = /[?&]page=(\d+)/.exec(page.next)?.[1];
  if (numbered) return "page:" + numbered;
  fail("source_unavailable");
}

export function continuation(cursor) {
  if (cursor?.startsWith("page:")) {
    const page = cursor.slice(5);
    if (!/^\d{1,9}$/.test(page)) fail("invalid_cursor");
    return { page: Number(page) };
  }
  if (cursor === null) return {};
  if (!/^\d{1,9}$/.test(cursor)) fail("invalid_cursor");
  return { offset: Number(cursor) };
}

export function songs(page, country) {
  return {
    items: (page?.data ?? []).filter(s => ["songs", "library-songs"].includes(s.type) && s.attributes?.name).map(s => track(s, country)),
    next_cursor: next(page),
  };
}

export function playlist(item) {
  const a = item.attributes ?? {};
  return {
    id: item.type + ":" + item.id,
    name: a.name,
    description: a.description?.standard ?? a.description?.short ?? null,
    artwork: cover(a),
    track_count: a.trackCount ?? null,
    section: item.type === "library-playlists" ? "personal" : "featured",
  };
}

export function resolveUrl(base, reference) {
  if (/^https:\/\//.test(reference)) return reference;
  const origin = /^https:\/\/[^/?#]+/.exec(base)?.[0];
  if (!origin) return null;
  let path;
  if (reference.startsWith("/")) path = reference;
  else {
    const clean = base.split(/[?#]/, 1)[0].slice(origin.length);
    path = clean.slice(0, clean.lastIndexOf("/") + 1) + reference;
  }
  const [rawPath, ...rest] = path.split(/([?#].*)/).filter(part => part !== "");
  const suffix = rest.join("");
  const parts = [];
  for (const part of rawPath.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== "." && part !== "") parts.push(part);
  }
  return origin + "/" + parts.join("/") + suffix;
}

function playlistUri(lines, start) {
  for (let i = start; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    return line.startsWith("#") ? null : line;
  }
  return null;
}

function hlsFile(text, base) {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith("#EXT-X-STREAM-INF")) {
      const variant = playlistUri(lines, i + 1);
      return variant ? { nested: resolveUrl(base, variant) } : { missing: true };
    }
  }
  const encrypted = lines.some(line => line.startsWith("#EXT-X-KEY") && !/METHOD=NONE(?:\s*,|\s*$)/i.test(line));
  if (encrypted) return { encrypted: true };
  const mapLine = lines.find(line => line.startsWith("#EXT-X-MAP"));
  const map = /(?:^|[,:])URI="([^"]+)"/.exec(mapLine ?? "")?.[1];
  const mapUrl = map ? resolveUrl(base, map) : null;
  const segments = lines.map(line => line.trim()).filter(line => line && !line.startsWith("#"));
  const distinct = [...new Set(segments)];
  if (distinct.length !== 1) return { missing: true };
  const media = resolveUrl(base, distinct[0]);
  return !mapUrl || mapUrl === media ? { url: media } : { missing: true };
}

async function inspectHls(url, depth = 0) {
  if (depth > 2 || !mediaUrls([url]).length) return { missing: true };
  const res = await openkara.request({ url, responseType: "text" });
  if (res.status === 429) fail("rate_limited");
  if (res.status < 200 || res.status >= 300) return { missing: true };
  const found = hlsFile(res.body, url);
  if (found.nested) return inspectHls(found.nested, depth + 1);
  return found;
}

function playbackBitrate(flavor) {
  const value = Number(/p(\d+)$/i.exec(flavor ?? "")?.[1]);
  return Number.isFinite(value) && value > 0 ? value * 1000 : null;
}

const MEDIA_TYPES = {
  aac: "audio/aac", aif: "audio/aiff", aiff: "audio/aiff", flac: "audio/flac", m4a: "audio/mp4", mp3: "audio/mpeg",
  ogg: "audio/ogg", opus: "audio/ogg", wav: "audio/wav",
};

function assetFormat(asset, url) {
  const metadata = asset.metadata ?? {};
  const declared = typeof metadata.fileExtension === "string" ? metadata.fileExtension.toLowerCase() : null;
  const extension = declared ?? /\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(url)?.[1]?.toLowerCase();
  const contentType = MEDIA_TYPES[extension];
  if (!contentType) return null;
  const rawBitrate = Number(metadata.bitRate);
  const bitRate = Number.isFinite(rawBitrate) && rawBitrate > 0
    ? (rawBitrate < 10000 ? rawBitrate * 1000 : rawBitrate)
    : playbackBitrate(asset.flavor);
  const duration = Number(metadata.duration);
  return { extension, contentType, bitRate, duration: Number.isFinite(duration) && duration > 0 ? duration : null };
}

export async function playbackMedia(adamId, duration_ms, { library = false } = {}) {
  const credentials = requireAccount();
  const developer = await developerToken();
  const res = await openkara.request({
    url: PLAYBACK,
    method: "POST",
    headers: {
      Authorization: "Bearer " + developer,
      "X-Apple-Music-User-Token": credentials["media-user-token"],
      Origin: WEB,
      Referer: WEB + "/",
      "User-Agent": USER_AGENT,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      ...(library ? { universalLibraryId: adamId, isLibrary: true } : { salableAdamId: adamId }),
      ...(credentials.language ? { language: credentials.language } : {}),
    }),
    responseType: "text",
  });
  if (res.status === 401 || res.status === 403) fail("session_expired");
  if (res.status === 429) fail("rate_limited");
  if (res.status < 200 || res.status >= 300) fail("network", "HTTP " + res.status);
  let body;
  try {
    body = JSON.parse(res.body);
  } catch {
    fail("invalid_response", "Apple Music returned invalid playback metadata.");
  }
  let failureType = String(body.failureType ?? "").trim().replaceAll('"', "");
  if (["", "0", "null", "<nil>"].includes(failureType)) failureType = "";
  if (failureType === "2002") fail("session_expired");
  if (failureType) {
    return {
      failureType,
      message: typeof body.customerMessage === "string" && body.customerMessage.trim()
        ? body.customerMessage.trim()
        : "Apple Music refused playback for this track.",
    };
  }
  const song = body.songList?.[0];
  const assets = [...(song?.assets ?? [])].sort((a, b) => (playbackBitrate(b.flavor) ?? 0) - (playbackBitrate(a.flavor) ?? 0));
  let sawEncrypted = false;
  for (const asset of assets) {
    if (typeof asset.URL !== "string") continue;
    const declared = typeof asset.metadata?.fileExtension === "string" ? asset.metadata.fileExtension.toLowerCase() : "";
    if (/cbc|ctr/i.test(asset.flavor ?? "") || /\.m4[vp](?:[?#]|$)/i.test(asset.URL) || declared === "m4p" || declared === "m4v") {
      sawEncrypted = true;
      continue;
    }
    const found = !/\.m3u8?(?:[?#]|$)/i.test(asset.URL) && mediaUrls([asset.URL]).length
      ? { url: asset.URL }
      : await inspectHls(asset.URL);
    if (found.encrypted) sawEncrypted = true;
    if (!found.url || !mediaUrls([found.url]).length) continue;
    const format = assetFormat(asset, found.url);
    if (!format) continue;
    return {
      url: found.url,
      headers: {},
      expires_at: signedUrlExpiry(found.url) ?? new Date(Date.now() + 3600_000).toISOString(),
      content_type: format.contentType,
      file_extension: format.extension,
      size_bytes: null,
      duration_ms: duration_ms ?? format.duration,
      bit_rate: format.bitRate,
    };
  }
  if (song?.["hls-playlist-url"]) sawEncrypted = true;
  return { encrypted: sawEncrypted };
}
