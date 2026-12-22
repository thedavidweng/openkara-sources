// SPDX-License-Identifier: AGPL-3.0-only
import { child, children, descendants, valueOf } from "./xml.mjs";
import { PAGE, count, idOf, missingTrack, nextOffset, numericId, setlistSongs, toGenre, toPlaylist, toTrack, unique } from "./catalog-format.mjs";
import { issueCursor, redeemCursor } from "./cursor.mjs";
import { fail } from "./errors.mjs";

const SEARCH_LOOKAHEAD_PAGES = 5;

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

  const songFilter = (filters) => ({ filters, show_restricted: 0, show_explicit: 1 });
  async function favorites() {
    if (!state.favorites) {
      const list = songList(await auth.api("/song/list", { ...songFilter("favorites"), limit: 0, offset: 0 }));
      state.favorites = new Set(children(list, "song").map(idOf));
    }
    return state.favorites;
  }

  async function hydrate(ids, listings = []) {
    const liked = await favorites(),
      found = new Map(),
      byId = new Map(listings.map((node) => [idOf(node), node]));
    const requested = unique(ids);
    for (let offset = 0; offset < requested.length; offset += 1000) {
      const batch = requested.slice(offset, offset + 1000);
      const xml = await auth.api("/song/info", {}, { form: { song: batch.join(",") } });
      const batchIds = new Set(batch);
      for (const node of descendants(xml, "song")) {
        const id = idOf(node);
        if (batchIds.has(id)) found.set(id, {
          ...toTrack(node, byId.get(id), auth.entitlement),
          liked: liked.has(id),
        });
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
    const ids = listings.map(idOf);
    // Favorites can also change in KaraFun after they were first read.
    if (method === "liked_tracks") for (const id of ids) (await favorites()).add(id);
    const found = await hydrate(ids, listings);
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

  // Every list KaraFun publishes, by playlist id. KaraFun returns each one whole.
  async function curated() {
    if (state.curated.size) return state.curated;
    // One request first: it renews a stale session once, not once per list.
    const newest = songList(await auth.api("/song/list", { ...songFilter("news"), limit: 1, offset: 0 }));
    const [charts, themes, latest, styles, covers] = await Promise.all([
      auth.api("/playlist/list", { cat: "popularity" }),
      auth.api("/playlist/list", { cat: "theme" }),
      auth.api("/playlist/list", { cat: "news" }),
      auth.api("/style/list", { no_favorite: 1 }),
      hydrate(children(newest, "song").map(idOf)),
    ]);
    const [cover] = covers.values();
    const lists = (xml) => children(child(xml, "playlists") ?? fail("invalid_response"), "playlist");
    const all = [
      {
        id: "news",
        name: "New Releases",
        description: null,
        artwork: cover?.artwork ?? null,
        track_count: count(newest.attributes.total),
        section: "charts",
      },
      ...lists(charts).map((node) => toPlaylist(node, "pl", "charts")),
      ...lists(themes).concat(lists(latest)).map((node) => toPlaylist(node, "pl", "featured")),
      ...children(child(styles, "styles") ?? fail("invalid_response"), "style").map(toGenre),
    ];
    for (const playlist of all)
      if (!state.curated.has(playlist.id)) state.curated.set(playlist.id, playlist);
    return state.curated;
  }

  async function setlists() {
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
    return [...found.values()].map((n) => toPlaylist(n, "setlist", "personal"));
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
        songFilter("favorites"),
        saved,
      );
    },
    async playlists(params) {
      position(params, "playlists", "");
      const personal = await setlists();
      return { items: [...personal, ...(await curated()).values()], next_cursor: null };
    },
    async similar_tracks(params) {
      const id = params?.track_id;
      if (!numericId(id)) fail("invalid_request");
      const saved = position(params, "similar_tracks", id);
      return trackPage("similar_tracks", id, "/song/list", songFilter(`si_${id}`), saved);
    },
    async "tracks.like"(params) {
      auth.requireSession();
      const { track_id: id, liked } = params ?? {};
      if (!numericId(id) || typeof liked !== "boolean") fail("invalid_request");
      const saved = await favorites();
      await auth.api(liked ? "/favorite/add" : "/favorite/remove", {}, { form: { song: id } });
      if (liked) saved.add(id);
      else saved.delete(id);
      return { liked };
    },
    async "playlist.tracks"(params) {
      const id = params?.playlist_id;
      if (typeof id !== "string" || !/^(news|(setlist|pl|st):[1-9][0-9]{0,19})$/.test(id))
        fail("invalid_request");
      let saved = position(params, "playlist.tracks", id);
      if (!id.startsWith("setlist:")) {
        const playlist = saved?.playlist ?? (await curated()).get(id) ?? fail("not_found");
        return trackPage(
          "playlist.tracks",
          id,
          "/song/list",
          songFilter(id.replace(":", "_")),
          saved,
          playlist,
        );
      }
      if (!saved) {
        const xml = await auth.api("/setlist/get", { ids: id.slice(8) });
        const node = descendants(xml, "setlist").find((n) => n.attributes.id === id.slice(8));
        if (!node) fail("not_found");
        saved = { ids: setlistSongs(node), offset: 0, playlist: toPlaylist(node, "setlist", "personal") };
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
