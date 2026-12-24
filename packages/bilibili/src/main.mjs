// SPDX-License-Identifier: AGPL-3.0-only
// Bilibili as a Streaming Source. Endpoints and field names are ported from
// GentleM4dman/mygo-music-bilibili (MIT, see NOTICE and SOURCES.md). Audio is
// served as Bilibili's own DASH track, so nothing is transcoded.
//
// Track ids: `BV1xxxxxxxxx` is the first part of a video, `BV1xxxxxxxxx_p3`
// its third part. Each part of a multi-part video is one track.

import { defineSource, fail, mediaUrls, numberFrom, query as params, refuse, session } from "openkara-source-kit";
import manifest from "../manifest.json" with { type: "json" };
import { API, REFERER, UA, check, get, signIn } from "./api.mjs";
import { cover, exclusive, favoriteTrack, resultTrack, tracksOf } from "./format.mjs";

const PAGE = 20;
const DETAIL_BATCH = 5;
const TRACK_ID = /^(BV[0-9A-Za-z]{10})(?:_p([2-9]|[1-9][0-9]{1,3}))?$/;
const PLAYLIST_ID = /^[1-9][0-9]{0,15}$/;
// The video does not exist, is not visible, is under review or is private.
const MISSING_CODES = [-404, 62002, 62004, 62012];
const NO_PLAY_CODES = [-101, -403, -10403, 87008];

function parseId(id) {
  const match = TRACK_ID.exec(id);
  if (!match) fail("invalid_request");
  return { bvid: match[1], part: Number(match[2] ?? 1) };
}

// A video, or null when Bilibili has no visible video under that id.
async function view(id) {
  const answer = await get(`${API}/x/web-interface/view?${id.startsWith("BV") ? `bvid=${id}` : `aid=${id.slice(2)}`}`);
  return MISSING_CODES.includes(answer.code) ? null : check(answer);
}

// A pasted BV or av number, a bilibili.com/video link or a b23.tv short link
// (resolved by following its redirect to the video page). Null for anything else.
async function pasted(text) {
  const short = /https:\/\/b23\.tv\/[0-9A-Za-z]+/.exec(text);
  const target = short ? (await openkara.request({ url: short[0], method: "HEAD", headers: { "user-agent": UA } })).url : text;
  const found = /^(BV[0-9A-Za-z]{10}|av[0-9]+)$|bilibili\.com\/video\/(BV[0-9A-Za-z]{10}|av[0-9]+)/.exec(target);
  return found && { id: found[1] ?? found[2], part: Number(/[?&]p=([0-9]+)/.exec(target)?.[1] ?? 0) };
}

// A mirror that drops the connection counts as a failed mirror, so the next one is tried.
const ranged = (url, range) =>
  openkara
    .request({ url, headers: { referer: REFERER, "user-agent": UA, range: `bytes=${range}` }, responseType: "bytes" })
    .catch((error) => {
      if (error.code !== "network") throw error;
      return { status: 0 };
    });

// A mirror can serve the start of a file and answer 504 for the rest, or for all of it, while another
// mirror is fine. Ranged GETs of the first and last byte tell them apart and report the size.
async function firstWorking(mirrors) {
  for (const url of mirrors) {
    const head = await ranged(url, "0-0");
    if (head.status !== 206) continue;
    const size = Number(head.headers["content-range"].split("/")[1]);
    if ((await ranged(url, `${size - 1}-${size - 1}`)).status === 206) return { url, size };
  }
  return null;
}

export default defineSource(manifest, {
  signIn,

  async search({ query, cursor }) {
    const link = await pasted(query.trim());
    if (link) {
      const video = await view(link.id);
      const tracks = video ? tracksOf(video) : [];
      return { items: link.part ? tracks.filter((_, n) => n + 1 === link.part) : tracks, next_cursor: null };
    }
    const page = numberFrom(cursor, 1);
    // The wbi-signed variant is often answered with a captcha voucher and no
    // results once the front page's buvid3 cookie is sent; this one is not.
    const { result, numPages } = check(
      await get(`${API}/x/web-interface/search/type?${params({ search_type: "video", keyword: query.trim(), page, page_size: PAGE })}`),
    );
    return {
      items: (result ?? []).filter((entry) => entry.type === "video").map(resultTrack),
      next_cursor: page < numPages ? String(page + 1) : null,
    };
  },

  async playlists() {
    const { list } = check(await get(`${API}/x/v3/fav/folder/created/list-all?up_mid=${session.account.id}`));
    return {
      items: list.map((folder) => ({ id: String(folder.id), name: folder.title, description: null, artwork: null, track_count: folder.media_count })),
      next_cursor: null,
    };
  },

  async "playlist.tracks"({ playlist_id: id, cursor }) {
    if (!PLAYLIST_ID.test(id)) fail("invalid_request");
    const page = numberFrom(cursor, 1);
    const data = check(await get(`${API}/x/v3/fav/resource/list?${params({ media_id: id, pn: page, ps: PAGE, platform: "web" })}`));
    if (!data) fail("not_found", "Bilibili could not find that favorites folder.");
    const { info, medias, has_more } = data;
    return {
      playlist: { id, name: info.title, description: info.intro || null, artwork: cover(info.cover), track_count: info.media_count },
      items: (medias ?? []).filter((media) => media.type === 2).map(favoriteTrack),
      next_cursor: has_more ? String(page + 1) : null,
    };
  },

  async "tracks.get"({ track_ids }) {
    const videos = [...new Set(track_ids.map((id) => parseId(id).bvid))];
    const found = new Map();
    for (let start = 0; start < videos.length; start += DETAIL_BATCH) {
      const batch = await Promise.all(videos.slice(start, start + DETAIL_BATCH).map(view));
      for (const video of batch) for (const track of video ? tracksOf(video) : []) found.set(track.id, track);
    }
    return {
      items: track_ids.filter((id) => found.has(id)).map((id) => found.get(id)),
      missing_ids: track_ids.filter((id) => !found.has(id)),
    };
  },

  async "media.resolve"({ track_id }) {
    const { bvid, part: number } = parseId(track_id);
    const video = await view(bvid);
    const part = video?.pages[number - 1];
    if (!part) fail("not_found", "Bilibili could not find that video.");
    const barred = exclusive(video);
    if (barred) return refuse(barred.reason, barred.message);

    // Signed in, fnval 4048 also asks for the lossless track.
    const fnval = session.state === "signed_in" ? 4048 : 16;
    const answer = await get(`${API}/x/player/playurl?${params({ bvid, cid: part.cid, fnval })}`);
    if (answer.code === -10403 && answer.message.includes("地区")) return refuse("unavailable", "Bilibili does not offer this video in your region.");
    if (NO_PLAY_CODES.includes(answer.code)) return refuse("no_play_rights", "This video needs a Bilibili sign-in, membership or payment.");
    if (answer.code === -404) return refuse("no_media", "Bilibili has no audio for this video.");
    const { dash, is_preview: preview } = check(answer);
    if (preview) return refuse("trial_clip", "Bilibili only provides a short preview of this video.");
    const audio = dash?.flac?.audio ?? [...(dash?.audio ?? [])].sort((a, b) => b.bandwidth - a.bandwidth)[0];
    if (!audio) return refuse("no_media", "Bilibili has no audio for this video.");

    // baseUrl and backupUrl are mirrors of one file; some are peer-to-peer hosts the manifest leaves out.
    const mirrors = mediaUrls([audio.baseUrl, ...(audio.backupUrl ?? [])]);
    if (!mirrors.length) return refuse("unavailable", "Bilibili served this audio from a host this source package does not permit. Update the source.");
    const served = await firstWorking(mirrors);
    if (!served) return refuse("unavailable", "Bilibili did not serve the audio file for this video.");
    const deadline = /[?&]deadline=([0-9]+)/.exec(served.url)?.[1];
    return {
      kind: "media",
      media: {
        url: served.url,
        headers: { Referer: REFERER, "User-Agent": UA },
        expires_at: deadline ? new Date(Number(deadline) * 1000).toISOString() : null,
        // The lossless track is FLAC inside the same fragmented MP4 container.
        content_type: "audio/mp4",
        file_extension: "m4a",
        size_bytes: served.size,
        duration_ms: part.duration * 1000,
        bit_rate: audio.bandwidth,
      },
    };
  },
});
