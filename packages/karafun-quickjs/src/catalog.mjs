// SPDX-License-Identifier: AGPL-3.0-only
import { child, children, descendants, textOf, valueOf } from "./xml.mjs";
import { issueCursor, redeemCursor } from "./cursor.mjs";
import { fail } from "./errors.mjs";

const PAGE = 50;
const SEARCH_LOOKAHEAD_PAGES = 5;
const CURATED_SCAN_PAGES = 20;
const CATEGORIES = ["popularity", "theme", "news"];
const numericId = (id) => typeof id === "string" && /^[1-9][0-9]{0,19}$/.test(id);
const count = (value) =>
  /^(?:0|[1-9][0-9]*)$/.test(value ?? "") && Number.isSafeInteger(Number(value))
    ? Number(value)
    : null;
const clean = (value) => value.trim().replace(/\s+/g, " ");
const unique = (values) => [...new Set(values)];
const unavailable = () => ({
  reason: "unavailable",
  message: "This song is unavailable on KaraFun.",
});
const missingTrack = (id) => ({
  id,
  title: "Unavailable song",
  artists: [],
  album: null,
  duration_ms: null,
  artwork: null,
  refusal: unavailable(),
});
function idOf(node) {
  const id = node?.attributes.id;
  if (!numericId(id)) fail("invalid_response");
  return id;
}
function artwork(id) {
  if (!id) return null;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) fail("invalid_response");
  return {
    url: `https://cdnaws.recis.io/i/api/${id}/sq250.jpg`,
    headers: {},
    expires_at: null,
  };
}
function toTrack(node, listing, entitlement) {
  const a = { ...node.attributes, ...listing?.attributes };
  const tracks = children(child(node, "tracks"), "track");
  const version = clean(valueOf(node, "version"));
  const mods = children(child(node, "mods"), "mod")
    .filter((mod) => mod.attributes.default === "1")
    .map((mod) => clean(mod.attributes.caption ?? ""));
  const summary = unique(
    [
      version,
      ...mods,
      a.duet === "1" || tracks.filter((t) => t.attributes.type === "ld").length > 1 ? "Duet" : "",
      valueOf(node, "keys") ? `Key ${clean(valueOf(node, "keys"))}` : "",
      valueOf(node, "year"),
    ].filter(Boolean),
  );
  const duration = /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(a.len ?? "")
    ? Math.round(Number(a.len) * 1000)
    : null;
  return {
    id: idOf(node),
    title: clean(valueOf(node, "title")) || "Unavailable song",
    artists: children(node, "artist")
      .map((artist) => clean(textOf(artist)))
      .filter(Boolean),
    album: summary.join(" · ") || null,
    duration_ms: Number.isSafeInteger(duration) ? duration : null,
    artwork: artwork((child(node, "image") ?? child(node, "img"))?.attributes.id),
    refusal:
      a.unavailable === "1"
        ? unavailable()
        : a.preview === "1"
          ? {
              reason: "trial_clip",
              message: "KaraFun only offers a short trial clip for this song.",
            }
          : a.restricted === "1"
            ? { reason: "no_play_rights", message: "KaraFun restricts playback of this song." }
            : entitlement(a),
  };
}
function songList(xml) {
  const list = child(xml, "list");
  if (!list) fail("invalid_response");
  return list;
}
function nextOffset(totalValue, offset, length) {
  const total = count(totalValue);
  if (total !== null && length === 0 && offset < total) fail("invalid_response");
  const next = offset + length;
  return length > 0 && (total === null ? length === PAGE : next < total) ? next : null;
}
function setlistSongs(node) {
  const values = child(node, "items");
  const ids = values
    ? children(values, "song").map((song) => song.attributes.id ?? valueOf(song, "id"))
    : descendants(node, "item").map((item) => item.attributes.song);
  if (!ids.every(numericId)) fail("invalid_response");
  return unique(ids);
}
function toPlaylist(node, prefix) {
  const a = node.attributes;
  return {
    id: `${prefix}:${idOf(node)}`,
    name: clean(a.title ?? "") || clean(valueOf(node, "caption")) || "KaraFun playlist",
    description: valueOf(node, "description") || null,
    artwork: artwork(a.image_id ?? child(node, "image")?.attributes.id),
    track_count: count(a.nb_items) ?? (child(node, "items") ? setlistSongs(node).length : null),
  };
}

export function createCatalog(getHost, state, auth) {
  function position(params, method, key) {
    // Redeem before auth so even post-sign-out cursors fail without a request.
    const saved = params?.cursor == null ? null : redeemCursor(state, params.cursor, method, key);
    auth.requireSession();
    return saved;
  }
  const cursor = (method, key, next) =>
    next === null ? null : issueCursor(getHost(), state, method, key, next);

  async function hydrate(ids, listings = []) {
    const found = new Map(),
      byId = new Map(listings.map((node) => [idOf(node), node]));
    const requested = unique(ids);
    for (let offset = 0; offset < requested.length; offset += 1000) {
      const batch = requested.slice(offset, offset + 1000);
      const xml = await auth.api("/song/info", {}, { form: { song: batch.join(",") } });
      for (const node of descendants(xml, "song")) {
        const id = idOf(node);
        if (batch.includes(id)) found.set(id, toTrack(node, byId.get(id), auth.entitlement));
      }
    }
    return found;
  }
  async function fetchList(path, params, offset) {
    const list = songList(await auth.api(path, { ...params, limit: PAGE, offset }));
    return {
      songs: children(list, "song"),
      total: list.attributes.total_found ?? list.attributes.total,
    };
  }
  async function trackPage(method, key, path, params, saved, playlist = null) {
    const offset = saved?.offset ?? 0;
    const page = saved?.prefetched ?? (await fetchList(path, params, offset));
    const raw = page.songs,
      seen = new Set(saved?.seen ?? []);
    const listings = raw.filter((node) => {
      const id = idOf(node);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    const ids = listings.map(idOf),
      found = await hydrate(ids, listings);
    // Search can advertise a total and then return an empty page. That ends
    // the cursor, matching lookahead. Other lists still reject that shape.
    const searchEnded = method === "search" && raw.length === 0;
    let next = searchEnded ? null : nextOffset(page.total, offset, raw.length);
    let prefetched = null;
    // KaraFun search stops serving pages well before total_found. Read ahead,
    // skip pages of tracks already returned, and keep a cursor if the bound
    // is reached before a novel page.
    if (next !== null && method === "search") {
      let scanned = 0;
      while (next !== null && scanned < SEARCH_LOOKAHEAD_PAGES) {
        const ahead = await fetchList(path, params, next);
        scanned++;
        if (!ahead.songs.length) {
          next = null;
          prefetched = null;
          break;
        }
        if (ahead.songs.some((node) => !seen.has(idOf(node)))) {
          prefetched = ahead;
          break;
        }
        next = nextOffset(ahead.total, next, ahead.songs.length);
        prefetched = null;
      }
    }
    if (playlist) playlist = { ...playlist, track_count: count(page.total) ?? playlist.track_count };
    return {
      ...(playlist ? { playlist } : {}),
      items: ids.map((id) => found.get(id) ?? missingTrack(id)),
      next_cursor: cursor(method, key, next === null ? null : { offset: next, seen: [...seen], prefetched, ...(playlist ? { playlist } : {}) }),
    };
  }

  async function curatedPage(category, offset) {
    const xml = await auth.api("/playlist/list", { cat: category, limit: PAGE, offset });
    const list = child(xml, "playlists");
    if (!list) fail("invalid_response");
    const raw = children(list, "playlist");
    const items = raw.map(node => {
      const playlist = toPlaylist(node, "pl");
      const existing = state.curated.get(playlist.id);
      if (!existing) {
        state.curated.set(playlist.id, playlist);
        return playlist;
      }
      // Keep the canonical object shared with pending playlist pages.
      if (existing.name === "KaraFun playlist") existing.name = playlist.name;
      for (const field of ["description", "artwork", "track_count"])
        existing[field] ??= playlist[field];
      return existing;
    });
    return { items, offset: nextOffset(list.attributes.total_found ?? list.attributes.total, offset, raw.length) };
  }
  async function curatedSummary(id) {
    if (state.curated.has(id)) return state.curated.get(id);
    for (const category of CATEGORIES) {
      let offset = 0;
      for (let page = 0; page < CURATED_SCAN_PAGES; page++) {
        const result = await curatedPage(category, offset);
        if (state.curated.has(id)) return state.curated.get(id);
        if (result.offset === null) break;
        offset = result.offset;
      }
    }
    fail("not_found");
  }

  async function initialPlaylists() {
    const xml = await auth.api("/setlist/list");
    if (!child(xml, "list") && !child(xml, "setlists")) fail("invalid_response");
    const nodes = descendants(xml, "setlist"),
      found = new Map(nodes.map((n) => [idOf(n), n]));
    const missing = [...found]
      .filter(([, n]) => !n.attributes.title && !valueOf(n, "caption"))
      .map(([id]) => id);
    for (let offset = 0; offset < missing.length; offset += PAGE) {
      const batch = missing.slice(offset, offset + PAGE);
      const details = await auth.api("/setlist/get", { ids: batch.join(",") });
      const resolved = new Set();
      for (const node of descendants(details, "setlist")) {
        const id = idOf(node);
        if (batch.includes(id)) {
          found.set(id, node);
          resolved.add(id);
        }
      }
      if (resolved.size !== batch.length) fail("invalid_response");
    }
    return {
      pending: [...found.values()].map((n) => toPlaylist(n, "setlist")),
      category: 0,
      offset: 0,
      seen: [],
    };
  }
  async function playlists(params) {
    const saved = position(params, "playlists", "") ?? (await initialPlaylists());
    const next = { ...saved, pending: [...saved.pending], seen: [...saved.seen] };
    const seen = new Set(next.seen);
    // Keep one item of lookahead so a cursor never points at an empty final page.
    // Stop after a fixed number of upstream pages so a huge total cannot loop.
    let scanned = 0;
    while (
      next.pending.length <= PAGE &&
      next.category < CATEGORIES.length &&
      scanned < CURATED_SCAN_PAGES
    ) {
      scanned++;
      const result = await curatedPage(CATEGORIES[next.category], next.offset);
      for (const playlist of result.items) {
        if (!seen.has(playlist.id)) {
          next.pending.push(playlist);
          seen.add(playlist.id);
        }
      }
      const offset = result.offset;
      if (offset === null) {
        next.category++;
        next.offset = 0;
      } else next.offset = offset;
    }
    const items = next.pending.splice(0, PAGE);
    next.seen = [...seen];
    const more = next.pending.length > 0 || next.category < CATEGORIES.length;
    return {
      items,
      next_cursor: cursor("playlists", "", more ? next : null),
    };
  }

  return {
    async search(params) {
      if (typeof params?.query !== "string" || !params.query.trim() || params.query.length > 4096)
        fail("invalid_request");
      const saved = position(params, "search", params.query);
      return trackPage("search", params.query, "/search/song", { query: params.query }, saved);
    },
    async liked_tracks(params) {
      const saved = position(params, "liked_tracks", "");
      return trackPage(
        "liked_tracks",
        "",
        "/song/list",
        {
          filters: "favorites",
          show_restricted: 0,
          show_explicit: 1,
        },
        saved,
      );
    },
    playlists,
    async "playlist.tracks"(params) {
      const id = params?.playlist_id;
      if (typeof id !== "string" || !/^(setlist|pl):[1-9][0-9]{0,19}$/.test(id))
        fail("invalid_request");
      let saved = position(params, "playlist.tracks", id);
      if (id.startsWith("pl:")) {
        const playlist = saved?.playlist ?? await curatedSummary(id);
        return trackPage(
          "playlist.tracks",
          id,
          "/song/list",
          {
            filters: `pl_${id.slice(3)}`,
            show_restricted: 0,
            show_explicit: 1,
          },
          saved,
          playlist,
        );
      }
      if (!saved) {
        const xml = await auth.api("/setlist/get", { ids: id.slice(8) });
        const node = descendants(xml, "setlist").find((n) => n.attributes.id === id.slice(8));
        if (!node) fail("not_found");
        saved = { ids: setlistSongs(node), offset: 0, playlist: toPlaylist(node, "setlist") };
      }
      const ids = saved.ids.slice(saved.offset, saved.offset + PAGE),
        found = await hydrate(ids);
      const next = saved.offset + ids.length;
      return {
        playlist: saved.playlist,
        items: ids.map((id) => found.get(id) ?? missingTrack(id)),
        next_cursor: cursor(
          "playlist.tracks",
          id,
          next < saved.ids.length ? { ...saved, offset: next } : null,
        ),
      };
    },
    async "tracks.get"(params) {
      auth.requireSession();
      const ids = params?.track_ids;
      if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 || !ids.every(numericId))
        fail("invalid_request");
      const ordered = unique(ids),
        found = await hydrate(ordered);
      return {
        items: ordered.filter((id) => found.has(id)).map((id) => found.get(id)),
        missing_ids: ordered.filter((id) => !found.has(id)),
      };
    },
  };
}
