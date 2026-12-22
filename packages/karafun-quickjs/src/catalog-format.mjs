// SPDX-License-Identifier: AGPL-3.0-only
import { child, children, descendants, textOf, valueOf } from "./xml.mjs";
import { fail } from "./errors.mjs";

export const PAGE = 50;
export const numericId = (id) => typeof id === "string" && /^[1-9][0-9]{0,19}$/.test(id);
export const count = (value) =>
  /^(?:0|[1-9][0-9]*)$/.test(value ?? "") && Number.isSafeInteger(Number(value))
    ? Number(value)
    : null;
export const clean = (value) => value.trim().replace(/\s+/g, " ");
export const unique = (values) => [...new Set(values)];
export const unavailable = () => ({
  reason: "unavailable",
  message: "This song is unavailable on KaraFun.",
});
export const missingTrack = (id) => ({
  id,
  title: "Unavailable song",
  artists: [],
  album: null,
  duration_ms: null,
  artwork: null,
  refusal: unavailable(),
});
export function idOf(node) {
  const id = node?.attributes.id;
  if (!numericId(id)) fail("invalid_response");
  return id;
}
export function artwork(id, size = 250) {
  if (!id) return null;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) fail("invalid_response");
  return {
    url: `https://cdnaws.recis.io/i/api/${id}/sq${size}.jpg`,
    headers: {},
    expires_at: null,
  };
}
export function toTrack(node, listing, entitlement) {
  const a = { ...node.attributes, ...listing?.attributes };
  const tracks = children(child(node, "tracks"), "track");
  const duration = /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(a.len ?? "")
    ? Math.round(Number(a.len) * 1000)
    : null;
  return {
    id: idOf(node),
    title: clean(valueOf(node, "title")) || "Unavailable song",
    artists: children(node, "artist")
      .map((artist) => clean(textOf(artist)))
      .filter(Boolean),
    album: null,
    duration_ms: Number.isSafeInteger(duration) ? duration : null,
    artwork: artwork((child(node, "image") ?? child(node, "img"))?.attributes.id),
    key: clean(valueOf(node, "keys")) || null,
    release_year: count(valueOf(node, "year")),
    singers: tracks.filter((t) => t.attributes.type === "ld").length || null,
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
export function nextOffset(totalValue, offset, length) {
  const total = count(totalValue);
  if (total !== null && length === 0 && offset < total) fail("invalid_response");
  const next = offset + length;
  return length > 0 && (total === null ? length === PAGE : next < total) ? next : null;
}
export function setlistSongs(node) {
  const values = child(node, "items");
  const ids = values
    ? children(values, "song").map((song) => song.attributes.id ?? valueOf(song, "id"))
    : descendants(node, "item").map((item) => item.attributes.song);
  if (!ids.every(numericId)) fail("invalid_response");
  return unique(ids);
}
export function toGenre(node) {
  const { filter = "", image_id, count: total } = node.attributes;
  if (!/^st_[1-9][0-9]{0,19}$/.test(filter)) fail("invalid_response");
  return {
    id: filter.replace("_", ":"),
    name: clean(textOf(node)),
    description: null,
    artwork: artwork(image_id, 500),
    track_count: count(total),
    section: "genres",
  };
}
export function toPlaylist(node, prefix, section) {
  const a = node.attributes;
  return {
    id: `${prefix}:${idOf(node)}`,
    name: clean(a.title ?? "") || clean(valueOf(node, "caption")) || "KaraFun playlist",
    description: valueOf(node, "description") || null,
    artwork: artwork(a.image_id ?? child(node, "image")?.attributes.id, 500),
    track_count: count(a.nb_items) ?? (child(node, "items") ? setlistSongs(node).length : null),
    section,
  };
}
