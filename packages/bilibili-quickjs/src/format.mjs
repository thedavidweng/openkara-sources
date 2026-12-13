// SPDX-License-Identifier: AGPL-3.0-only
// Pure formatting and parsing helpers for the Bilibili source.

import manifest from "../manifest.json" with { type: "json" };

export const ARTWORK_SIZE = "@480w_480h_1c.jpg"; // covers are 16:9; the image server crops them square
export const TRACK_ID = /^(BV[0-9A-Za-z]{10})(?:_p([2-9]|[1-9][0-9]{1,3}))?$/;
export const PLAYLIST_ID = /^[1-9][0-9]{0,15}$/;
const PAGE = /^[1-9][0-9]{0,3}$/;
export const COOKIE_VALUE = /^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]{1,4096}$/;
export const SESSION_COOKIES = ["SESSDATA", "bili_jct", "DedeUserID", "DedeUserID__ckMd5"];
// Video does not exist, is not visible, is under review or is private.
export const MISSING_CODES = new Set([-404, 62002, 62004, 62012]);
export const RATE_CODES = new Set([-352, -412, -799]);
export const NO_PLAY_CODES = new Set([-101, -403, -10403, 87008]);

export const RESOURCE_ORIGINS = new Set(manifest.resource_origins);
export const MEDIA_ORIGINS = new Set(manifest.media_origins);

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };

export function fail(code, message) {
  const error = new Error(message || code.replaceAll("_", " "));
  error.code = code;
  throw error;
}

export const secure = (url) => (url.startsWith("//") ? `https:${url}` : url.replace(/^http:/, "https:"));
export const originOf = (url) => /^https:\/\/[^/?#]+/.exec(url)?.[0];
export function resource(url) {
  if (!url) return null;
  const https = secure(url);
  if (!RESOURCE_ORIGINS.has(originOf(https))) return null;
  return { url: https.includes("/bfs/") && !https.includes("@") ? https + ARTWORK_SIZE : https, headers: {}, expires_at: null };
}
export function pageOf(cursor) {
  if (cursor === null || cursor === undefined) return 1;
  if (!PAGE.test(cursor)) fail("invalid_cursor");
  return Number(cursor);
}
// Search titles carry <em> keyword highlights. Strip tags until none are left, then decode entities;
// the host renders the result as plain text.
export function plain(html) {
  if (!html.includes("<") && !html.includes("&")) return html;
  let text = html;
  for (let before; before !== text; ) {
    before = text;
    text = text.replace(/<[^>]*>/g, "");
  }
  return text.replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => ENTITIES[name]);
}
// "3:05" or "1:02:03" to milliseconds.
export const clock = (text) => text.split(":").reduce((total, part) => total * 60 + Number(part), 0) * 1000;

export function exclusive(v) {
  return v.is_upower_exclusive && !v.is_upower_play
    ? { reason: "no_play_rights", message: "This video is exclusive to the uploader's paying supporters." }
    : null;
}
export function tracksOf(v) {
  const multi = v.pages.length > 1;
  return v.pages.map((part) => ({
    id: part.page === 1 ? v.bvid : `${v.bvid}_p${part.page}`,
    title: multi ? part.part || `P${part.page} ${v.title}` : v.title,
    artists: [v.owner.name],
    album: multi ? v.title : null,
    duration_ms: part.duration * 1000,
    artwork: resource(v.pic),
    refusal: exclusive(v),
  }));
}
export function resultTrack(r) {
  return {
    id: r.bvid,
    title: plain(r.title),
    artists: [r.author],
    album: null,
    duration_ms: clock(r.duration),
    artwork: resource(r.pic),
    refusal: null,
  };
}
export function favoriteTrack(m) {
  return {
    id: m.bvid,
    title: m.title,
    artists: [m.upper.name],
    album: null,
    duration_ms: m.duration * 1000,
    artwork: resource(m.cover),
    refusal: m.attr === 9 ? { reason: "unavailable", message: "Bilibili removed this video." } : null,
  };
}
