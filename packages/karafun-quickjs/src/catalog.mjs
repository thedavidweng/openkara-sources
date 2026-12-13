// SPDX-License-Identifier: AGPL-3.0-only
import { child, children, descendants, valueOf } from "./xml.mjs";
import { PAGE, count, idOf, missingTrack, nextOffset, numericId, setlistSongs, toPlaylist, toTrack, unique } from "./catalog-format.mjs";
import { issueCursor, redeemCursor } from "./cursor.mjs";
import { fail } from "./errors.mjs";

const SEARCH_LOOKAHEAD_PAGES = 5;
const CURATED_SCAN_PAGES = 20;
const CATEGORIES = ["popularity", "theme", "news"];

function songList(xml) {
  const list = child(xml, "list");
  if (!list) fail("invalid_response");
  return list;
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
      const batchIds = new Set(batch);
      for (const node of descendants(xml, "song")) {
        const id = idOf(node);
        if (batchIds.has(id)) found.set(id, toTrack(node, byId.get(id), auth.entitlement));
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
      const batchIds = new Set(batch);
      const resolved = new Set();
      for (const node of descendants(details, "setlist")) {
        const id = idOf(node);
        if (batchIds.has(id)) {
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
