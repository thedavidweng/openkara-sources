// SPDX-License-Identifier: AGPL-3.0-only
// QQ Music Streaming Source, protocol major 2, openkara-js runtime 1.
// Endpoints and field names are ported from dddaniel1/mygo-plugin-qqmusic
// (MIT, see NOTICE and SOURCES.md). Only `openkara` is used; the manifest is
// inlined by the bundler so describe cannot drift from it.

import manifest from "../manifest.json" with { type: "json" };
import {
  MEDIA_ORIGINS,
  PLAYLIST_ID,
  QUALITIES,
  TRACK_ID,
  fail,
  offsetOf,
  originOf,
  refusal,
  resource,
  secure,
  toTracks,
} from "./format.mjs";
import { lyricsFrom } from "./lyrics.mjs";
import { CHALLENGE_TTL_MS, REFERER, account, call, guid, musicu, requireSession, reset, state, verify } from "./auth.mjs";

const SEARCH_PAGE = 30;
const TRACK_PAGE = 100;
const PLAYLIST_PAGE = 40;
const DETAIL_BATCH = 30; // musicu answers code 500000 above roughly 40 requests

async function detailBatch(batch) {
  const request = { comm: { ct: 24, cv: 0 } };
  batch.forEach((mid, n) => {
    request[`t${n}`] = {
      module: "music.pf_song_detail_svr",
      method: "get_song_detail_yqq",
      param: { song_mid: mid },
    };
  });
  const body = await musicu(request);
  const found = new Map();
  batch.forEach((mid, n) => {
    const info = body[`t${n}`]?.data?.track_info; // code 404 carries an empty mid
    if (info?.mid === mid) found.set(mid, info);
  });
  return found;
}

async function details(ids) {
  const batches = [];
  for (let start = 0; start < ids.length; start += DETAIL_BATCH) batches.push(ids.slice(start, start + DETAIL_BATCH));
  const results = await Promise.all(batches.map(detailBatch));
  const found = new Map();
  for (const partial of results) for (const [mid, info] of partial) found.set(mid, info);
  return found;
}

const methods = {
  describe(params) {
    const majors = params?.protocol_majors;
    if (Array.isArray(majors) && !majors.includes(2)) fail("incompatible_plugin");
    return {
      protocol: { major: 2, minor: manifest.protocol.minor },
      package_id: manifest.package_id,
      source_id: manifest.source_id,
      package_version: manifest.version,
      name: manifest.name,
      description: manifest.description,
      capabilities: manifest.capabilities,
      authentication: manifest.authentication,
      requires_authentication: manifest.requires_authentication,
      session: state.session,
    };
  },

  "session.restore": async ({ credentials }) => {
    try {
      return await verify(credentials);
    } catch (error) {
      if (error.code === "session_expired") reset("expired");
      throw error;
    }
  },

  "auth.start": async () => {
    const id = openkara.encoding.base64Encode(openkara.crypto.randomBytes(18), {
      urlSafe: true,
      padding: false,
    });
    const expires = Date.now() + CHALLENGE_TTL_MS;
    state.challenge = { id, expires };
    return { challenge: id, expires_at: new Date(expires).toISOString(), presentation: { kind: "web" } };
  },

  "auth.complete": async (params) => {
    if (state.challenge?.id !== params.challenge || Date.now() >= state.challenge.expires) fail("challenge_expired");
    const signedIn = await verify(params.credentials);
    state.challenge = null;
    return { session: signedIn, credentials: account(params.credentials) };
  },

  "auth.cancel": async (params) => {
    if (state.challenge?.id !== params.challenge) fail("challenge_expired");
    state.challenge = null;
    return { state: "cancelled" };
  },

  "auth.sign_out": async () => {
    reset("signed_out");
    return state.session;
  },

  search: async ({ query, cursor }) => {
    if (typeof query !== "string" || !query.trim()) fail("invalid_request");
    const offset = offsetOf(cursor);
    const body = await call(
      "https://c.y.qq.com/soso/fcgi-bin/client_search_cp?ct=24&qqmusic_ver=1298&remoteplace=txt.yqq.top" +
        "&t=0&aggr=0&cr=1&catZhida=0&lossless=0&flag_qc=0" +
        `&p=${offset / SEARCH_PAGE + 1}&n=${SEARCH_PAGE}&w=${encodeURIComponent(query)}&format=json&g_tk=${state.gtk}`,
    );
    const song = body.data.song;
    const next = offset + SEARCH_PAGE;
    return {
      items: toTracks(song.list),
      next_cursor: song.list.length > 0 && next < song.totalnum ? String(next) : null,
    };
  },

  playlists: async ({ cursor }) => {
    requireSession();
    const offset = offsetOf(cursor);
    const body = await call(
      "https://c.y.qq.com/rsc/fcgi-bin/fcg_user_created_diss?cv=4747474&ct=24&format=json" +
        "&inCharset=utf-8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=1" +
        `&uin=${state.uin}&hostuin=${state.uin}&sin=${offset}&size=${PLAYLIST_PAGE}&g_tk=${state.gtk}`,
    );
    const list = body.data.disslist;
    const next = offset + list.length;
    return {
      items: list
        .filter((diss) => diss.tid > 0)
        .map((diss) => ({
          id: String(diss.tid),
          name: diss.diss_name,
          description: null,
          artwork: diss.diss_cover ? resource(diss.diss_cover) : null,
          track_count: diss.song_cnt,
        })),
      next_cursor: list.length === PLAYLIST_PAGE ? String(next) : null,
    };
  },

  "playlist.tracks": async ({ playlist_id: id, cursor }) => {
    if (!PLAYLIST_ID.test(id)) fail("invalid_request");
    const begin = offsetOf(cursor);
    const { pl } = await musicu({
      comm: { ct: 24, cv: 1859 },
      pl: {
        module: "music.srfDissInfo.aiDissInfo",
        method: "uniform_get_Dissinfo",
        param: { song_begin: begin, song_num: TRACK_PAGE, disstid: Number(id), ctx: 1 },
      },
    });
    if (pl.code === 10006) fail("authentication_required");
    const data = pl.data;
    if (data?.code !== 0) fail("not_found", "QQ Music could not find that playlist.");
    const info = data.dirinfo;
    const next = begin + data.songlist.length;
    return {
      playlist: {
        id,
        name: info.title,
        description: info.desc || null,
        artwork: info.picurl ? resource(info.picurl) : null,
        track_count: data.total_song_num,
      },
      items: toTracks(data.songlist.map((item) => item.songinfo || item)),
      next_cursor: data.songlist.length > 0 && next < data.total_song_num ? String(next) : null,
    };
  },

  "tracks.get": async ({ track_ids: requested }) => {
    if (!Array.isArray(requested) || requested.length < 1 || requested.length > 100) fail("invalid_request");
    if (!requested.every((id) => typeof id === "string" && TRACK_ID.test(id))) fail("invalid_request");
    const ids = [...new Set(requested)];
    const found = await details(ids);
    const present = [];
    const missing_ids = [];
    for (const id of ids) (found.has(id) ? present : missing_ids).push(found.get(id) ?? id);
    return { items: toTracks(present), missing_ids };
  },

  "lyrics.get": async ({ track_id: id }) => {
    if (typeof id !== "string" || !TRACK_ID.test(id)) fail("invalid_request");
    const { req_0: found } = await musicu({
      comm: { ct: 24, cv: 0 },
      req_0: {
        module: "music.musichallSong.PlayLyricInfo",
        method: "GetPlayLyricInfo",
        param: { songMID: id, crypt: 0, ct: 24, cv: 0, qrc: 1 },
      },
    });
    if (found.code !== 0) fail("internal", `QQ Music rejected the lyrics request (code ${found.code})`);
    return { lyrics: lyricsFrom(found.data) };
  },

  // Signed out, QQ Music serves a short clip of nearly every track.
  "media.resolve": async ({ track_id: id, purpose }) => {
    requireSession();
    if (typeof id !== "string" || !TRACK_ID.test(id)) fail("invalid_request");
    if (purpose !== "preview" && purpose !== "import") fail("unsupported_operation");
    const info = (await details([id])).get(id);
    if (!info) fail("not_found", "QQ Music could not find that track.");
    const offered = QUALITIES.filter(([, sizeKey]) => info.file[sizeKey] > 0);
    if (!offered.length) return refusal("no_media", "QQ Music has no audio file for this track.");

    const { req_0: vkey } = await musicu({
      comm: { uin: state.uin, format: "json", ct: 24, cv: 0 },
      req_0: {
        module: "vkey.GetVkeyServer",
        method: "CgiGetVkey",
        param: {
          guid,
          songmid: offered.map(() => id),
          filename: offered.map(([prefix]) => `${prefix}${info.file.media_mid}.mp3`),
          songtype: offered.map(() => 0),
          uin: state.uin,
          loginflag: 1,
          platform: "20",
        },
      },
    });
    const granted = vkey.data.midurlinfo.findIndex((entry) => entry.purl);
    if (granted < 0)
      return refusal(
        "no_play_rights",
        "QQ Music gave no play URL for this track. It may need VIP, or be unavailable in your region.",
      );
    const sip = vkey.data.sip.map(secure).find((origin) => MEDIA_ORIGINS.has(originOf(origin)));
    if (!sip)
      return refusal(
        "unavailable",
        "QQ Music served this audio from a host this source package does not permit. Update the source.",
      );

    const [, sizeKey, bitRate] = offered[granted];
    const url = sip + vkey.data.midurlinfo[granted].purl;
    // Past the account's rights QQ Music serves a short clip under the same file
    // name. A ranged GET reports the real size; the CDN answers HEAD with 401 at times.
    const probe = await openkara.request({
      url,
      headers: { referer: REFERER, range: "bytes=0-0" },
      responseType: "bytes",
    });
    if (probe.status !== 206) return refusal("unavailable", "QQ Music did not serve the audio file for this track.");
    const size = Number(probe.headers["content-range"].split("/")[1]);
    if (size < info.file[sizeKey] / 2)
      return refusal("trial_clip", "QQ Music only provides a short preview clip of this track.");
    const lifetime = vkey.data.expiration;
    return {
      kind: "media",
      media: {
        url,
        headers: { Referer: REFERER },
        expires_at: lifetime > 0 ? new Date(Date.now() + lifetime * 1000).toISOString() : null,
        content_type: "audio/mpeg",
        file_extension: "mp3",
        size_bytes: size,
        duration_ms: info.interval ? info.interval * 1000 : null,
        bit_rate: bitRate,
      },
    };
  },
};

export default methods;
