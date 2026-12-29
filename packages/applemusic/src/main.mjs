// SPDX-License-Identifier: AGPL-3.0-only
import { defineSource, fail, hostSupports, numberFrom, refuse, session } from "openkara-source-kit";
import manifest from "../manifest.json" with { type: "json" };
import { api, AMP, catalogPlayId, continuation, key, next, playbackMedia, playlist, reportPlaybackEvents, requireAccount, songs, track } from "./apple.mjs";

const region = () => session.credentials?.country ?? "us";
const library = { id: "library", name: "Library Songs", artwork: null, description: null, track_count: null, section: "personal" };
const genreList = item => ({
  id: "genre-songs:" + item.id,
  name: (item.attributes?.name ?? "Genre") + " Top Songs",
  description: "Apple Music genre chart",
  artwork: null,
  track_count: null,
  section: "genres",
});
const chartPage = () => ({ items: [chartList("songs"), chartList("albums")], next_cursor: "g-0" });
const chartList = kind => ({
  id: "charts:" + kind,
  name: kind === "songs" ? "Top Songs" : "Top Albums",
  description: "Apple Music chart",
  artwork: null,
  track_count: null,
  section: "charts",
});

function phaseParams(cursor, prefix) {
  if (cursor === null) return {};
  if (!cursor.startsWith(prefix)) fail("invalid_cursor");
  return continuation(cursor.slice(prefix.length));
}

async function searchCatalog({ query: term, cursor }) {
  const link = /^https:\/\/music\.apple\.com\/([a-z]{2})\/(album|song|playlist|artist)\/(?:[^/?#]+\/)?([\w.-]+)(?:[?#]|$)/.exec(term);
  if (link) {
    const [, country, kind, value] = link;
    if (!/^[a-zA-Z0-9][\w.-]*$/.test(value) || /^\.{1,2}$/.test(value)) fail("invalid_request");
    const song = /[?&]i=(\d+)(?:&|#|$)/.exec(term)?.[1];
    if (kind === "song" || song) {
      const { items } = await details({ track_ids: [country + "-" + (song ?? value)] });
      return { items, next_cursor: null };
    }
    const path = kind === "artist"
      ? `catalog/${country}/artists/${value}/view/top-songs`
      : `catalog/${country}/${kind}s/${value}/tracks`;
    return songs(await api(path, { ...continuation(cursor), limit: 100 }), country);
  }
  const page = await api("catalog/" + region() + "/search", {
    term, types: "songs", limit: 25, ...continuation(cursor),
  });
  return songs(page.results?.songs ?? { data: [] }, region());
}

async function details({ track_ids: ids }) {
  const groups = new Map();
  for (const id of ids) {
    const [country, value] = key(id);
    const libraryItem = value.startsWith("i.");
    if (libraryItem) requireAccount();
    const path = libraryItem ? "me/library/songs" : "catalog/" + country + "/songs";
    const group = country + "|" + path;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(value);
  }
  const found = new Map();
  for (const [group, values] of groups) {
    const [country, path] = group.split("|");
    for (let i = 0; i < values.length; i += 25) {
      const page = await api(path, { ids: values.slice(i, i + 25).join(","), ...(path.startsWith("me/library/") ? { include: "catalog" } : {}) });
      for (const item of page.data ?? []) {
        for (const requested of values.slice(i, i + 25).filter(value => value === item.id)) {
          const id = country + "-" + requested;
          found.set(id, { ...track(item, country), id });
        }
      }
    }
  }
  return { items: ids.map(id => found.get(id)).filter(Boolean), missing_ids: ids.filter(id => !found.has(id)) };
}

function stationFrom(cursor) {
  if (!cursor?.startsWith("s:")) fail("invalid_cursor");
  const id = cursor.slice(2);
  if (!/^[A-Za-z0-9][\w.-]{0,127}$/.test(id) || /^\.{1,2}$/.test(id)) fail("invalid_cursor");
  return id;
}

async function similarTracks({ track_id, cursor }) {
  if (cursor) {
    const station = stationFrom(cursor);
    const page = await api("me/stations/next-tracks/" + station, {
      limit: 25, "include[songs]": "artists,albums",
    }, { method: "POST", host: AMP });
    const result = songs(page, region());
    return { ...result, next_cursor: result.items.length ? cursor : null };
  }
  const [country, original] = key(track_id);
  let id = original;
  let type = "songs";
  if (id.startsWith("i.")) {
    const page = await api("me/library/songs/" + encodeURIComponent(id), { include: "catalog" });
    const catalog = catalogPlayId(page.data?.[0]?.attributes?.playParams, page.data?.[0]);
    if (catalog) id = catalog;
    else type = "library-songs";
  }
  const page = await api("me/stations/continuous", {
    with: "tracks", "limit[results:tracks]": 25,
  }, { method: "POST", host: AMP, body: { data: [{ id, type }] } });
  const station = page.results?.station?.id;
  return {
    ...songs({ data: page.results?.tracks ?? [] }, country),
    next_cursor: typeof station === "string" && station ? "s:" + station : null,
  };
}

async function chartTracks(kind, country, cursor) {
  if (kind === "songs") {
    const page = await api(`catalog/${country}/charts`, { types: "songs", limit: 25, ...continuation(cursor) });
    const chart = page.results?.songs?.[0] ?? { data: [] };
    return { playlist: chartList("songs"), ...songs(chart, country) };
  }
  const index = numberFrom(cursor, 0);
  const page = await api(`catalog/${country}/charts`, { types: "albums", limit: 100 });
  const albums = (page.results?.albums?.[0]?.data ?? []).filter(item => item.type === "albums" && /^\d+$/.test(item.id));
  if (index >= albums.length) {
    if (index === 0) return { playlist: chartList("albums"), items: [], next_cursor: null };
    fail("invalid_cursor");
  }
  const album = albums[index];
  const tracks = await api(`catalog/${country}/albums/${album.id}/tracks`, { limit: 100 });
  return {
    playlist: { ...chartList("albums"), name: album.attributes?.name ?? chartList("albums").name, artwork: playlist(album).artwork },
    ...songs(tracks, country),
    next_cursor: index + 1 < albums.length ? String(index + 1) : null,
  };
}

export default defineSource(manifest, {
  search: searchCatalog,
  "tracks.get": details,
  similar_tracks: similarTracks,

  signIn: {
    async verify(credentials) {
      let token = credentials["media-user-token"] ?? credentials["music-user-token"];
      if (typeof token !== "string") fail("session_expired");
      token = token.trim().replace(/^"(.*)"$/, "$1");
      try {
        token = decodeURIComponent(token);
      } catch {
        fail("session_expired");
      }
      if (!/^[A-Za-z0-9+/=._-]{16,4096}$/.test(token)) fail("session_expired");
      const accountCredentials = { "media-user-token": token };
      const storefront = (await api("me/storefront", {}, { credentials: accountCredentials })).data?.[0];
      const country = storefront?.id;
      if (!/^[a-z]{2}$/.test(country)) fail("source_unavailable");
      const language = storefront?.attributes?.defaultLanguageTag;
      let social = null;
      try {
        social = (await api("me/social-profile", {}, { credentials: accountCredentials })).data?.[0];
      } catch (error) {
        if (error?.code === "cancelled") throw error;
      }
      const socialId = typeof social?.id === "string" && /^[\w.-]{3,128}$/.test(social.id) ? social.id : null;
      const display = typeof social?.attributes?.name === "string" && social.attributes.name.trim().length > 0 && social.attributes.name.trim().length <= 80
        ? social.attributes.name.trim()
        : "Apple Music · " + country.toUpperCase();
      const id = socialId ?? openkara.encoding.hexEncode(openkara.crypto.digest("sha256", token));
      return {
        account: { id, display_name: display },
        credentials: {
          ...accountCredentials,
          country,
          ...(typeof language === "string" && /^[a-zA-Z0-9-]{2,35}$/.test(language) ? { language } : {}),
        },
        offline: null,
      };
    },
  },

  async liked_tracks({ cursor }) {
    const page = await api("me/library/songs", { "filter[inFavorites]": true, limit: 25, ...continuation(cursor), include: "catalog" });
    const result = songs(page, region());
    for (const item of result.items) item.liked = true;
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
    if (cursor === null || cursor.startsWith("p-")) {
      if (session.state !== "signed_in") return chartPage();
      const params = phaseParams(cursor, "p-");
      const page = await api("me/library/playlists", { limit: 25, ...params });
      const items = (page.data ?? []).filter(item => item.attributes?.name).map(playlist);
      if (cursor === null) items.unshift(library);
      return { items, next_cursor: next(page) ? "p-" + next(page) : "r-0" };
    }
    if (cursor.startsWith("r-")) {
      const page = await api("me/recommendations", { limit: 10, ...phaseParams(cursor, "r-"), include: "contents" });
      const items = new Map();
      for (const group of page.data ?? []) {
        for (const item of group.relationships?.contents?.data ?? []) {
          if (["albums", "playlists", "library-playlists"].includes(item.type) && item.attributes?.name) {
            const value = playlist(item);
            items.set(value.id, value);
          }
        }
      }
      return { items: [...items.values()], next_cursor: page.next ? "r-" + next(page) : "c" };
    }
    if (cursor === "c") return chartPage();
    if (cursor.startsWith("g-")) {
      const page = await api("catalog/" + region() + "/genres", { limit: 25, ...phaseParams(cursor, "g-") });
      const items = (page.data ?? []).filter(item => item.type === "genres" && item.id !== "34" && item.attributes?.name).map(genreList);
      return { items, next_cursor: next(page) ? "g-" + next(page) : null };
    }
    fail("invalid_cursor");
  },

  async "playlist.tracks"({ playlist_id, cursor }) {
    const first = cursor === null;
    if (playlist_id === library.id) {
      requireAccount();
      return { playlist: library, ...songs(await api("me/library/songs", { limit: 25, ...continuation(cursor), include: "catalog" }), region()) };
    }
    if (playlist_id === "charts:songs" || playlist_id === "charts:albums") {
      return chartTracks(playlist_id.slice(7), region(), cursor);
    }
    if (playlist_id.startsWith("genre-songs:")) {
      const genre = playlist_id.slice(12);
      if (!/^\d+$/.test(genre)) fail("invalid_request");
      const page = await api(`catalog/${region()}/charts`, { types: "songs", genre, limit: 25, ...continuation(cursor) });
      const chart = page.results?.songs?.[0] ?? { data: [] };
      const item = (await api(`catalog/${region()}/genres/${genre}`)).data?.[0] ?? { id: genre, type: "genres", attributes: { name: "Genre" } };
      return { playlist: genreList(item), ...songs(chart, region()) };
    }
    const match = /^(library-playlists|albums|playlists):([\w.-]+)$/.exec(playlist_id);
    if (!match || /^\.{1,2}$/.test(match[2])) fail("invalid_request");
    const [, type, id] = match;
    if (type === "library-playlists") requireAccount();
    const path = type === "library-playlists" ? "me/library/playlists/" + id : "catalog/" + region() + "/" + type + "/" + id;
    const libraryIncludes = type === "library-playlists" ? { "include[library-songs]": "catalog", "include[library-music-videos]": "catalog" } : {};
    const item = (await api(path, type === "library-playlists" && first ? { include: "tracks", "limit[tracks]": 100, ...libraryIncludes } : {})).data?.[0];
    if (!item) fail("not_found");
    const embedded = item.relationships?.tracks;
    const page = first && Array.isArray(embedded?.data) ? embedded : await api(path + "/tracks", { limit: 100, ...continuation(cursor), ...libraryIncludes });
    return { playlist: playlist(item), ...songs(page, region()) };
  },

  async "lyrics.get"({ track_id, language, script }) {
    const [country, original] = key(track_id);
    let id = original;
    if (id.startsWith("i.")) {
      const page = await api("me/library/songs/" + encodeURIComponent(id), { include: "catalog" });
      id = catalogPlayId(page.data?.[0]?.attributes?.playParams, page.data?.[0]);
      if (!id) return { lyrics: null };
    }
    let preferred = typeof language === "string" && /^[a-zA-Z]{2,8}$/.test(language) ? language : session.credentials?.language ?? "en";
    if (typeof script === "string" && /^[a-zA-Z]{4}$/.test(script) && !preferred.toLowerCase().includes("-" + script.toLowerCase())) {
      preferred += "-" + script;
    }
    let plain = null;
    for (const kind of ["syllable-lyrics", "lyrics"]) {
      const page = await api(`catalog/${country}/songs/${id}/${kind}`, {
        extend: "ttmlLocalizations", "l[lyrics]": preferred,
      }, { host: AMP, lyrics: true });
      const attributes = page.data?.[0]?.attributes;
      for (const text of [attributes?.ttmlLocalizations, attributes?.ttml]) {
        if (typeof text === "string" && /<tt[\s>]/.test(text) && /<p\s[^>]*\bbegin=/.test(text)) {
          return { lyrics: { format: "ttml", text } };
        }
      }
      if (!plain && typeof attributes?.text === "string" && attributes.text.trim()) plain = attributes.text;
    }
    return { lyrics: plain ? { format: "lrc", text: plain } : null };
  },

  async "media.resolve"({ track_id, purpose, quality }) {
    if (purpose !== "preview" && purpose !== "import" && purpose !== "offline") fail("unsupported_operation");
    const [, id] = key(track_id);
    const native = hostSupports("native_media:apple");
    if (!id.startsWith("i.")) {
      // Catalog audio is member-encrypted HLS the web flow cannot decode. When
      // the host has the native Apple backend the resolution happens there,
      // which also means no web sign-in is needed for playback at all.
      if (native) return { kind: "media", media: nativeMedia("catalog", id, null, quality) };
      return resolveCatalog(id, null);
    }
    const page = await api("me/library/songs/" + encodeURIComponent(id), { include: "catalog" });
    const play = page.data?.[0]?.attributes?.playParams;
    const catalog = catalogPlayId(play, page.data?.[0]);
    const duration = page.data?.[0]?.attributes?.durationInMillis ?? null;
    return resolveLibrary(id, catalog, duration, native, quality);
  },

  async "playback.events"({ events }) {
    if (!Array.isArray(events)) fail("invalid_request");
    return reportPlaybackEvents(events);
  },
});

const NATIVE_QUALITIES = new Set(["efficient", "high", "lossless", "hires"]);

function nativeMedia(kind, id, duration_ms, quality) {
  return {
    backend: "apple",
    ref: "v1:" + kind + ":" + id,
    container: "mp4",
    content_type: "audio/mp4",
    file_extension: "m4a",
    ...(duration_ms ? { duration_ms } : {}),
    ...(NATIVE_QUALITIES.has(quality) ? { quality } : {}),
  };
}

async function resolveLibrary(id, catalog, duration_ms, native, quality) {
  let playback = null;
  if (session.state === "signed_in") {
    playback = await playbackMedia(id, duration_ms, { library: true });
    // Unencrypted uploads keep their direct blobstore URL: it plays without
    // any native account, in the browser too.
    if (playback.url) return { kind: "media", media: playback };
  }
  if (native) {
    // The native backend owns the full equivalence problem: catalog pairing,
    // upload fallback and FairPlay, without a web sign-in.
    return { kind: "media", media: nativeMedia("library", id, duration_ms, quality) };
  }
  if (catalog && session.state === "signed_in") return resolveCatalog(catalog, duration_ms);
  if (!session.state || session.state !== "signed_in") {
    return refuse("sign_in_required", "Sign in to Apple Music to play this library song.");
  }
  if (playback?.encrypted) {
    return refuse("unavailable", "Apple Music provides this library stream only as encrypted audio, which this version of OpenKara cannot decode.");
  }
  return refuse("unavailable", playback?.message ?? "Apple Music did not offer a directly playable stream for this library song.");
}

async function resolveCatalog(id, duration_ms) {
  if (session.state !== "signed_in") {
    return refuse("sign_in_required", "Sign in to Apple Music to play this track.");
  }
  const playback = await playbackMedia(id, duration_ms);
  if (playback.url) return { kind: "media", media: playback };
  if (playback.encrypted) {
    return refuse("unavailable", "Apple Music provides this subscriber stream only as encrypted audio, which this version of OpenKara cannot decode.");
  }
  return refuse("unavailable", playback.message ?? "Apple Music did not offer a directly playable stream for this track.");
}
