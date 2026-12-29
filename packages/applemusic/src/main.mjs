// SPDX-License-Identifier: AGPL-3.0-only
import { artwork, defineSource, fail, numberFrom, query, request } from "openkara-source-kit";
import manifest from "../manifest.json" with { type: "json" };

async function songs(country, endpoint, params) {
  const { results } = await request("https://itunes.apple.com/" + endpoint + "?" + query({ country, ...params }));
  if (!Array.isArray(results)) fail("source_unavailable");
  return results.filter(s => s.kind === "song" && s.trackId && s.trackName).map(s => ({
    id: country + "-" + s.trackId,
    title: s.trackName,
    artists: [s.artistName],
    album: s.collectionName ?? null,
    duration_ms: s.trackTimeMillis ?? null,
    artwork: artwork(s.artworkUrl100?.replace("100x100bb", "600x600bb")),
    refusal: { reason: "no_media", message: "Import your own audio file to sing this song." },
  }));
}

export default defineSource(manifest, {
  async search({ query: term, cursor }) {
    const link = /^https:\/\/music\.apple\.com\/([a-z]{2})\/(album|song)\/(?:[^/?#]+\/)?(\d+)(?:[?#]|$)/.exec(term);
    if (link) {
      const [, country, type, id] = link;
      const track = /[?&]i=(\d+)(?:&|#|$)/.exec(term)?.[1];
      const params = type === "album" && !track ? { id, entity: "song", limit: 200 } : { id: track ?? id };
      return { items: await songs(country, "lookup", params), next_cursor: null };
    }
    const offset = numberFrom(cursor, 0);
    const items = await songs("us", "search", { term, entity: "song", limit: 200 });
    return { items: items.slice(offset, offset + 25), next_cursor: items.length > offset + 25 ? String(offset + 25) : null };
  },

  async "tracks.get"({ track_ids }) {
    const groups = new Map();
    for (const id of track_ids) {
      const match = /^([a-z]{2})-(\d+)$/.exec(id);
      if (!match) fail("invalid_request");
      const [, country, number] = match;
      if (!groups.has(country)) groups.set(country, []);
      groups.get(country).push(number);
    }
    const found = new Map();
    for (const [country, ids] of groups) {
      for (const song of await songs(country, "lookup", { id: ids.join(",") })) found.set(song.id, song);
    }
    return {
      items: track_ids.map(id => found.get(id)).filter(Boolean),
      missing_ids: track_ids.filter(id => !found.has(id)),
    };
  },
});
