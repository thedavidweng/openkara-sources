// SPDX-License-Identifier: AGPL-3.0-only
// QQ Music as a Streaming Source. Endpoints and field names are ported from
// dddaniel1/mygo-plugin-qqmusic (MIT, see NOTICE and SOURCES.md).

import { artwork, defineSource, fail, mediaUrls, numberFrom, refuse, session } from "openkara-source-kit";
import manifest from "../manifest.json" with { type: "json" };
import { REFERER, call, musicu, searchComm, token, verify } from "./api.mjs";
import { lyricsFrom } from "./lyrics.mjs";

const SEARCH_PAGE = 30;
const TRACK_PAGE = 100;
const PLAYLIST_PAGE = 40;
const DETAIL_BATCH = 30; // musicu answers code 500000 above roughly 40 requests
const TRACK_ID = /^[0-9A-Za-z]{1,32}$/;
const PLAYLIST_ID = /^[1-9][0-9]{0,15}$/;
// Best first. A file size of 0 means QQ Music has no such file for the track.
const QUALITIES = [
  { prefix: "RS03", size: "size_320mp3", bitRate: 320000 },
  { prefix: "RS02", size: "size_128mp3", bitRate: 128000 },
];

const guid = String(1e9 + (openkara.crypto.randomBytes(4).reduce((n, byte) => n * 256 + byte, 0) % 9e9));

// Other codes mean another language or no singing at all.
const LANGUAGES = { 0: "zh", 1: "yue", 2: "nan", 3: "ja", 4: "ko", 5: "en", 6: "fr", 10: "de", 11: "ru", 12: "hi", 13: "th", 16: "es", 18: "pt", 19: "it", 24: "vi" };

// Search results use flat songmid/songname keys; details and playlist items
// use mid/name with a nested album.
function toTrack(song) {
  const album = song.albummid || song.album?.mid;
  const language = LANGUAGES[song.language];
  return {
    id: song.songmid || song.mid,
    title: song.songname || song.name,
    artists: song.singer.map((artist) => artist.name),
    album: song.albumname || song.album?.name || null,
    duration_ms: song.interval ? song.interval * 1000 : null,
    artwork: album ? artwork(`https://y.gtimg.cn/music/photo_new/T002R300x300M000${album}.jpg`) : null,
    refusal: null,
    ...(language && { languages: [language] }),
  };
}
const toTracks = (songs) => songs.map(toTrack).filter((track) => track.id && track.title);

function checkTrackId(id) {
  if (!TRACK_ID.test(id)) fail("invalid_request");
}

async function detailBatch(ids) {
  const asked = ids.map((id, n) => [`t${n}`, { module: "music.pf_song_detail_svr", method: "get_song_detail_yqq", param: { song_mid: id } }]);
  const body = await musicu({ comm: { ct: 24, cv: 0 }, ...Object.fromEntries(asked) });
  // An unknown id answers code 404 with an empty mid.
  return ids.map((id, n) => [id, body[`t${n}`]?.data?.track_info]).filter(([id, info]) => info?.mid === id);
}

async function details(ids) {
  ids.forEach(checkTrackId);
  const batches = [];
  for (let start = 0; start < ids.length; start += DETAIL_BATCH) batches.push(ids.slice(start, start + DETAIL_BATCH));
  return new Map((await Promise.all(batches.map(detailBatch))).flat());
}

// The few songs that QQ Music suggests for a text.
async function suggested(query) {
  const { data } = await call(
    `https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?format=json&inCharset=utf-8&platform=yqq&needNewCode=0&key=${encodeURIComponent(query)}`,
  );
  const found = await details((data?.song?.itemlist ?? []).map((song) => song.mid));
  return toTracks([...found.values()]);
}

export default defineSource(manifest, {
  signIn: { verify },

  async search({ query, cursor }) {
    const offset = numberFrom(cursor, 0);
    const { req_0: found } = await musicu({
      comm: searchComm(),
      req_0: {
        module: "music.search.SearchCgiService",
        method: "DoSearchForQQMusicDesktop",
        param: { query, search_type: 0, num_per_page: SEARCH_PAGE, page_num: offset / SEARCH_PAGE + 1 },
      },
    });
    const { body, meta } = found.data ?? {};
    // QQ Music refuses most searches without a sign-in, but still answers suggestions.
    if (found.code !== 0 || meta.is_filter < 0) {
      const items = offset === 0 ? await suggested(query) : [];
      if (items.length === 0) fail("rate_limited", "QQ Music refused the search. Sign in or try again later.");
      return { items, next_cursor: null };
    }
    const { list } = body.song;
    return { items: toTracks(list), next_cursor: list.length > 0 && meta.nextpage > 0 ? String(offset + SEARCH_PAGE) : null };
  },

  async playlists({ cursor }) {
    const offset = numberFrom(cursor, 0);
    const { id } = session.account;
    const { data } = await call(
      "https://c.y.qq.com/rsc/fcgi-bin/fcg_user_created_diss?cv=4747474&ct=24&format=json" +
        "&inCharset=utf-8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=1" +
        `&uin=${id}&hostuin=${id}&sin=${offset}&size=${PLAYLIST_PAGE}&g_tk=${token()}`,
    );
    const list = data.disslist;
    return {
      items: list
        .filter((diss) => diss.tid > 0)
        .map((diss) => ({
          id: String(diss.tid),
          name: diss.diss_name,
          description: null,
          artwork: artwork(diss.diss_cover),
          track_count: diss.song_cnt,
        })),
      next_cursor: list.length === PLAYLIST_PAGE ? String(offset + list.length) : null,
    };
  },

  async "playlist.tracks"({ playlist_id: id, cursor }) {
    if (!PLAYLIST_ID.test(id)) fail("invalid_request");
    const begin = numberFrom(cursor, 0);
    const { pl } = await musicu({
      comm: { ct: 24, cv: 1859 },
      pl: {
        module: "music.srfDissInfo.aiDissInfo",
        method: "uniform_get_Dissinfo",
        param: { song_begin: begin, song_num: TRACK_PAGE, disstid: Number(id), ctx: 1 },
      },
    });
    if (pl.code === 10006) fail("authentication_required");
    if (pl.data?.code !== 0) fail("not_found", "QQ Music could not find that playlist.");
    const { dirinfo, songlist, total_song_num: total } = pl.data;
    const next = begin + songlist.length;
    return {
      playlist: { id, name: dirinfo.title, description: dirinfo.desc || null, artwork: artwork(dirinfo.picurl), track_count: total },
      items: toTracks(songlist.map((item) => item.songinfo || item)),
      next_cursor: songlist.length > 0 && next < total ? String(next) : null,
    };
  },

  async "tracks.get"({ track_ids }) {
    const found = await details(track_ids);
    return {
      items: toTracks(track_ids.filter((id) => found.has(id)).map((id) => found.get(id))),
      missing_ids: track_ids.filter((id) => !found.has(id)),
    };
  },

  async "lyrics.get"({ track_id }) {
    checkTrackId(track_id);
    const { req_0: found } = await musicu({
      comm: { ct: 24, cv: 0 },
      req_0: {
        module: "music.musichallSong.PlayLyricInfo",
        method: "GetPlayLyricInfo",
        param: { songMID: track_id, crypt: 0, ct: 24, cv: 0, qrc: 1 },
      },
    });
    if (found.code !== 0) fail("internal", `QQ Music rejected the lyrics request (code ${found.code})`);
    return { lyrics: lyricsFrom(found.data) };
  },

  // Signed out, QQ Music serves a short clip of nearly every track.
  async "media.resolve"({ track_id }) {
    const info = (await details([track_id])).get(track_id);
    if (!info) fail("not_found", "QQ Music could not find that track.");
    const offered = QUALITIES.filter(({ size }) => info.file[size] > 0);
    if (!offered.length) return refuse("no_media", "QQ Music has no audio file for this track.");

    const { req_0: vkey } = await musicu({
      comm: { uin: session.account.id, format: "json", ct: 24, cv: 0 },
      req_0: {
        module: "vkey.GetVkeyServer",
        method: "CgiGetVkey",
        param: {
          guid,
          songmid: offered.map(() => track_id),
          filename: offered.map(({ prefix }) => `${prefix}${info.file.media_mid}.mp3`),
          songtype: offered.map(() => 0),
          uin: session.account.id,
          loginflag: 1,
          platform: "20",
        },
      },
    });
    const { midurlinfo, sip, expiration } = vkey.data;
    const granted = midurlinfo.findIndex((entry) => entry.purl);
    if (granted < 0) return refuse("no_play_rights", "QQ Music gave no play URL for this track. It may need VIP, or be unavailable in your region.");
    const [url] = mediaUrls(sip.map((origin) => origin + midurlinfo[granted].purl));
    if (!url) return refuse("unavailable", "QQ Music served this audio from a host this source package does not permit. Update the source.");

    // Past the account's rights QQ Music serves a short clip under the same file
    // name. A ranged GET reports the real size; the CDN answers HEAD with 401 at times.
    const probe = await openkara.request({ url, headers: { referer: REFERER, range: "bytes=0-0" }, responseType: "bytes" });
    if (probe.status !== 206) return refuse("unavailable", "QQ Music did not serve the audio file for this track.");
    const size = Number(probe.headers["content-range"].split("/")[1]);
    const quality = offered[granted];
    if (size < info.file[quality.size] / 2) return refuse("trial_clip", "QQ Music only provides a short preview clip of this track.");
    return {
      kind: "media",
      media: {
        url,
        headers: { Referer: REFERER },
        expires_at: expiration > 0 ? new Date(Date.now() + expiration * 1000).toISOString() : null,
        content_type: "audio/mpeg",
        file_extension: "mp3",
        size_bytes: size,
        duration_ms: info.interval ? info.interval * 1000 : null,
        bit_rate: quality.bitRate,
      },
    };
  },
});
