// SPDX-License-Identifier: AGPL-3.0-only
// Bilibili's videos, search results and favorites as tracks.

import { artwork } from "openkara-source-kit";

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };

// Covers are 16:9; the image server crops them square.
export const cover = (url) => artwork(url?.includes("/bfs/") && !url.includes("@") ? `${url}@480w_480h_1c.jpg` : url);

// Search titles carry <em> keyword highlights. Strip tags until none are left, then decode entities;
// the host renders the result as plain text.
function plain(html) {
  let text = html;
  for (let before; before !== text; ) {
    before = text;
    text = text.replace(/<[^>]*>/g, "");
  }
  return text.replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => ENTITIES[name]);
}
// "3:05" or "1:02:03" to milliseconds.
const clock = (text) => text.split(":").reduce((total, part) => total * 60 + Number(part), 0) * 1000;

export function exclusive(video) {
  return video.is_upower_exclusive && !video.is_upower_play
    ? { reason: "no_play_rights", message: "This video is exclusive to the uploader's paying supporters." }
    : null;
}
export function tracksOf(video) {
  const multi = video.pages.length > 1;
  return video.pages.map((part) => ({
    id: part.page === 1 ? video.bvid : `${video.bvid}_p${part.page}`,
    title: multi ? part.part || `P${part.page} ${video.title}` : video.title,
    artists: [video.owner.name],
    album: multi ? video.title : null,
    duration_ms: part.duration * 1000,
    artwork: cover(video.pic),
    refusal: exclusive(video),
  }));
}
export function resultTrack(result) {
  return {
    id: result.bvid,
    title: plain(result.title),
    artists: [result.author],
    album: null,
    duration_ms: clock(result.duration),
    artwork: cover(result.pic),
    refusal: null,
  };
}
export function favoriteTrack(media) {
  return {
    id: media.bvid,
    title: media.title,
    artists: [media.upper.name],
    album: null,
    duration_ms: media.duration * 1000,
    artwork: cover(media.cover),
    refusal: media.attr === 9 ? { reason: "unavailable", message: "Bilibili removed this video." } : null,
  };
}
