// SPDX-License-Identifier: AGPL-3.0-only
// Pure formatting and parsing helpers for the QQ Music source.

import manifest from "../manifest.json" with { type: "json" };

export const TRACK_ID = /^[0-9A-Za-z]{1,32}$/;
export const PLAYLIST_ID = /^[1-9][0-9]{0,15}$/;
export const COOKIE_VALUE = /^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]{1,4096}$/;
export const UIN = /^o?[0-9]{1,20}$/;
// Best first. A file size of 0 means QQ Music has no such file for the track.
export const QUALITIES = [
  ["RS03", "size_320mp3", 320000],
  ["RS02", "size_128mp3", 128000],
];

export const RESOURCE_ORIGINS = new Set(manifest.resource_origins);
export const MEDIA_ORIGINS = new Set(manifest.media_origins);

export function fail(code, message) {
  const error = new Error(message || code.replaceAll("_", " "));
  error.code = code;
  throw error;
}

export const secure = (url) => url.replace(/^http:/, "https:");
export const originOf = (url) => /^https:\/\/[^/?#]+/.exec(url)?.[0];
export function resource(url) {
  const https = secure(url);
  return RESOURCE_ORIGINS.has(originOf(https)) ? { url: https, headers: {}, expires_at: null } : null;
}
export function offsetOf(cursor) {
  if (cursor === null || cursor === undefined) return 0;
  if (!/^[0-9]{1,9}$/.test(cursor)) fail("invalid_cursor");
  return Number(cursor);
}
// QQ Music's login-key hash, sent as g_tk; 5381 when anonymous.
export function hash33(text) {
  let n = 5381;
  for (let i = 0; i < text.length; i++) n += (n << 5) + text.charCodeAt(i);
  return n & 0x7fffffff;
}

// Search results use flat songmid/songname keys; detail and playlist items
// use mid/name with a nested album.
export function toTrack(s) {
  const albumMid = s.albummid || s.album?.mid;
  return {
    id: s.songmid || s.mid,
    title: s.songname || s.name,
    artists: s.singer.map((artist) => artist.name),
    album: s.albumname || s.album?.name || null,
    duration_ms: s.interval ? s.interval * 1000 : null,
    artwork: albumMid ? resource(`https://y.gtimg.cn/music/photo_new/T002R300x300M000${albumMid}.jpg`) : null,
    refusal: null,
  };
}
export const toTracks = (list) => list.map(toTrack).filter((track) => track.id && track.title);

export function refusal(reason, message) {
  return { kind: "refusal", refusal: { reason, message } };
}
