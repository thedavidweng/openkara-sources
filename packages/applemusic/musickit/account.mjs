// SPDX-License-Identifier: AGPL-3.0-only
import { defineSource, artwork, fail, numberFrom, query, request, session } from "openkara-source-kit";
import manifest from "../manifest.json" with { type: "json" };

const origin = manifest.authentication.sign_in_url?.split("/").slice(0, 3).join("/");
const region = () => session.credentials.country;

async function api(path, params = {}, { method = "GET", credentials = session.credentials, lyrics = false } = {}) {
  const developer = (await request(origin + "/developer-token", { responseType: "text" })).trim();
  if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(developer)) fail("source_unavailable");
  const headers = {
    Authorization: "Bearer " + developer,
    "Music-User-Token": credentials["music-user-token"],
    Origin: origin,
  };
  if (lyrics) {
    delete headers["Music-User-Token"];
    headers.Cookie = "media-user-token=" + credentials["music-user-token"];
  }
  const host = lyrics ? "https://amp-api.music.apple.com" : "https://api.music.apple.com";
  const res = await openkara.request({
    url: host + "/v1/" + path + "?" + query(params),
    method, headers, responseType: "text",
  });
  if (res.status === 401) fail("source_unavailable", "Check the MusicKit developer token.");
  if (res.status === 403) fail(lyrics ? "source_unavailable" : "session_expired");
  if (res.status === 429) fail("rate_limited");
  if (res.status === 404 && lyrics) return { data: [] };
  if (res.status === 404) fail("not_found");
  if (res.status < 200 || res.status >= 300) fail("network", "HTTP " + res.status);
  if (method !== "GET") return;
  return JSON.parse(res.body);
}

function key(id) {
  const parts = /^([a-z]{2})-(\d+|i\.[\w-]+)$/.exec(id);
  if (!parts) fail("invalid_request");
  return parts.slice(1);
}

const cover = a => artwork(a.artwork?.url?.replace("{w}", "600").replace("{h}", "600"));
function track(item, country) {
  const a = item.attributes;
  const id = item.type === "library-songs" ? a.playParams?.catalogId ?? item.id : item.id;
  return {
    id: country + "-" + id, title: a.name, artists: [a.artistName], album: a.albumName ?? null,
    duration_ms: a.durationInMillis ?? null, artwork: cover(a), isrc: a.isrc ?? null,
    ...(a.releaseDate && { release_year: Number(a.releaseDate.slice(0, 4)) }),
    ...(typeof a.inFavorites === "boolean" && { liked: a.inFavorites }),
    refusal: { reason: "no_media", message: "Import your own audio file to sing this song." },
  };
}

function next(page) {
  if (!page.next) return null;
  const offset = /[?&]offset=(\d+)/.exec(page.next)?.[1];
  if (!offset) fail("source_unavailable");
  return offset;
}
function songs(page, country) {
  return {
    items: page.data.filter(s => ["songs", "library-songs"].includes(s.type) && s.attributes?.name).map(s => track(s, country)),
    next_cursor: next(page),
  };
}

async function searchCatalog({ query: term, cursor }) {
  const link = /^https:\/\/music\.apple\.com\/([a-z]{2})\/(album|song|playlist)\/(?:[^/?#]+\/)?([\w.-]+)(?:[?#]|$)/.exec(term);
  if (link) {
    const [, country, kind, value] = link;
    const song = /[?&]i=(\d+)(?:&|#|$)/.exec(term)?.[1];
    if (kind === "song" || song) {
      const { items } = await details({ track_ids: [country + "-" + (song ?? value)] });
      return { items, next_cursor: null };
    }
    if (!/^[a-zA-Z0-9][\w.-]*$/.test(value)) fail("invalid_request");
    return songs(await api("catalog/" + country + "/" + kind + "s/" + value + "/tracks", {
      offset: numberFrom(cursor, 0),
    }), country);
  }
  const page = await api("catalog/" + region() + "/search", {
    term, types: "songs", limit: 25, offset: numberFrom(cursor, 0),
  });
  return songs(page.results.songs ?? { data: [] }, region());
}

async function details({ track_ids: ids }) {
  const groups = new Map();
  for (const id of ids) {
    const [country, value] = key(id);
    const path = value.startsWith("i.") ? "me/library/songs" : "catalog/" + country + "/songs";
    const group = country + "/" + path;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(value);
  }
  const found = new Map();
  for (const [group, values] of groups) {
    const country = group.slice(0, 2);
    const path = group.slice(3);
    for (let i = 0; i < values.length; i += 25) {
      const page = await api(path, { ids: values.slice(i, i + 25).join(",") });
      for (const s of page.data) {
        const id = country + "-" + s.id;
        found.set(id, { ...track(s, country), id });
      }
    }
  }
  return { items: ids.map(id => found.get(id)).filter(Boolean), missing_ids: ids.filter(id => !found.has(id)) };
}

const library = { id: "library", name: "Library Songs", artwork: null, description: null, track_count: null, section: "personal" };
function playlist(item) {
  const a = item.attributes;
  return {
    id: item.type + ":" + item.id, name: a.name, description: a.description?.standard ?? null,
    artwork: cover(a), track_count: a.trackCount ?? null,
    section: item.type === "library-playlists" ? "personal" : "featured",
  };
}

export default defineSource(manifest, {
  search: searchCatalog,
  "tracks.get": details,
  signIn: {
    async verify(credentials) {
      const token = credentials["music-user-token"];
      if (typeof token !== "string" || !token || /[;\s]/.test(token)) fail("session_expired");
      const country = (await api("me/storefront", {}, { credentials })).data[0]?.id;
      if (!/^[a-z]{2}$/.test(country)) fail("source_unavailable");
      const id = openkara.encoding.hexEncode(openkara.crypto.digest("sha256", token));
      return { account: { id, display_name: "Apple Music · " + country.toUpperCase() }, credentials: { "music-user-token": token, country } };
    },
  },

  async liked_tracks({ cursor }) {
    const page = await api("me/library/songs", { "filter[inFavorites]": true, offset: numberFrom(cursor, 0) });
    const result = songs(page, region());
    for (const s of result.items) s.liked = true;
    return result;
  },

  async "tracks.like"({ track_id, liked }) {
    const [, id] = key(track_id);
    if (typeof liked !== "boolean") fail("invalid_request");
    const type = id.startsWith("i.") ? "library-songs" : "songs";
    await api("me/favorites", { ["ids[" + type + "]"]: id }, { method: liked ? "POST" : "DELETE" });
    return { liked };
  },

  async playlists({ cursor }) {
    const featured = cursor?.startsWith("r-");
    const offset = numberFrom(featured ? cursor.slice(2) : cursor, 0);
    if (!featured) {
      const page = await api("me/library/playlists", { offset });
      const items = page.data.map(playlist);
      if (!offset) items.unshift(library);
      return { items, next_cursor: next(page) ?? "r-0" };
    }
    const page = await api("me/recommendations", { offset, include: "contents" });
    const items = new Map();
    for (const group of page.data) {
      for (const item of group.relationships?.contents?.data ?? []) {
        if (["albums", "playlists"].includes(item.type) && item.attributes?.name) {
          const p = playlist(item);
          items.set(p.id, p);
        }
      }
    }
    return { items: [...items.values()], next_cursor: page.next ? "r-" + next(page) : null };
  },

  async "playlist.tracks"({ playlist_id, cursor }) {
    const offset = numberFrom(cursor, 0);
    if (playlist_id === library.id) {
      return { playlist: library, ...songs(await api("me/library/songs", { offset }), region()) };
    }
    const match = /^(library-playlists|albums|playlists):([\w.-]+)$/.exec(playlist_id);
    if (!match || /^\.{1,2}$/.test(match[2])) fail("invalid_request");
    const [, type, id] = match;
    const path = type === "library-playlists" ? "me/library/playlists/" + id : "catalog/" + region() + "/" + type + "/" + id;
    const item = (await api(path)).data[0];
    if (!item) fail("not_found");
    const page = !offset && item.relationships?.tracks || await api(path + "/tracks", { offset });
    return { playlist: playlist(item), ...songs(page, region()) };
  },

  async "lyrics.get"({ track_id }) {
    const [country, id] = key(track_id);
    if (id.startsWith("i.")) return { lyrics: null };
    for (const kind of ["syllable-lyrics", "lyrics"]) {
      const page = await api("catalog/" + country + "/songs/" + id + "/" + kind, { extend: "ttmlLocalizations" }, { lyrics: true });
      const a = page.data[0]?.attributes;
      for (const text of [a?.ttml, a?.ttmlLocalizations]) {
        if (typeof text === "string" && /<tt[\s>]/.test(text) && /<p\s[^>]*\bbegin=/.test(text)) {
          return { lyrics: { format: "ttml", text } };
        }
      }
    }
    return { lyrics: null };
  },
});
