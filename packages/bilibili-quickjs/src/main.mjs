// SPDX-License-Identifier: AGPL-3.0-only
// Bilibili Streaming Source, protocol major 2, openkara-js runtime 1.
// Endpoints and field names are ported from
// GentleM4dman/mygo-music-bilibili (MIT, see NOTICE and SOURCES.md). Audio is
// served as Bilibili's own DASH track, so nothing is transcoded. Only
// `openkara` is used; the manifest is inlined by the bundler so describe
// cannot drift from it.
//
// Track ids: `BV1xxxxxxxxx` is the first part of a video, `BV1xxxxxxxxx_p3`
// its third part. Each part of a multi-part video is one track.

import manifest from "../manifest.json" with { type: "json" };
import {
  MEDIA_ORIGINS,
  MISSING_CODES,
  NO_PLAY_CODES,
  PLAYLIST_ID,
  TRACK_ID,
  exclusive,
  fail,
  favoriteTrack,
  originOf,
  pageOf,
  resource,
  resultTrack,
  secure,
  tracksOf,
} from "./format.mjs";
import { POLL_AFTER_MS, QR_TTL_MS, REFERER, UA, check, get, known, requireSession, reset, scanCredentials, state, verify } from "./auth.mjs";

const API = "https://api.bilibili.com";
const PASSPORT = "https://passport.bilibili.com";
const SEARCH_PAGE = 20;
const FAVORITES_PAGE = 20;
const DETAIL_BATCH = 5;

// A mirror that drops the connection counts as a failed mirror, so the next one is tried.
const ranged = (url, range) =>
  openkara
    .request({ url, headers: { referer: REFERER, "user-agent": UA, range: `bytes=${range}` }, responseType: "bytes" })
    .catch((error) => {
      if (error.code !== "network") throw error;
      return { status: 0 };
    });
const refusal = (reason, message) => ({ kind: "refusal", refusal: { reason, message } });

// A video, or null when Bilibili has no visible video under that id.
async function view(id) {
  const param = id.startsWith("BV") ? `bvid=${id}` : `aid=${id.slice(2)}`;
  const { body } = await get(`${API}/x/web-interface/view?${param}`);
  if (MISSING_CODES.has(body.code)) return null;
  return check(body);
}

// A pasted BV or av number, a bilibili.com/video link or a b23.tv short link
// (resolved by following its redirect to the video page). Null for anything else.
async function pasted(text) {
  const short = /https:\/\/b23\.tv\/[0-9A-Za-z]+/.exec(text);
  const target = short ? (await openkara.request({ url: short[0], method: "HEAD", headers: { "user-agent": UA } })).url : text;
  const found = /^(BV[0-9A-Za-z]{10}|av[0-9]+)$|bilibili\.com\/video\/(BV[0-9A-Za-z]{10}|av[0-9]+)/.exec(target);
  if (!found) return null;
  return { id: found[1] ?? found[2], part: Number(/[?&]p=([0-9]+)/.exec(target)?.[1] ?? 0) };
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
    const data = check((await get(`${PASSPORT}/x/passport-login/web/qrcode/generate`)).body);
    state.challenge = { id: data.qrcode_key, expires: Date.now() + QR_TTL_MS, state: "pending" };
    return {
      challenge: data.qrcode_key,
      expires_at: new Date(state.challenge.expires).toISOString(),
      poll_after_ms: POLL_AFTER_MS,
      presentation: {
        kind: "qr",
        content: data.url,
        text: "Scan the QR code with the Bilibili app, then confirm the sign-in on your phone.",
      },
    };
  },

  "auth.poll": async (params) => {
    const current = known(params.challenge);
    if (current.state === "pending" && Date.now() >= current.expires) current.state = "expired";
    if (current.state !== "pending") return { state: current.state };
    const res = await get(`${PASSPORT}/x/passport-login/web/qrcode/poll?qrcode_key=${encodeURIComponent(current.id)}`);
    const data = check(res.body);
    if (data.code === 86101 || data.code === 86090) return { state: "pending", poll_after_ms: POLL_AFTER_MS };
    if (data.code === 86038) {
      current.state = "expired";
      return { state: "expired" };
    }
    if (data.code !== 0) fail("internal", `Bilibili sign-in answered code ${data.code}`);
    const credentials = scanCredentials(data, res.setCookies);
    const signedIn = await verify(credentials);
    state.challenge = null;
    return { state: "complete", session: signedIn, credentials };
  },

  "auth.cancel": async (params) => {
    known(params.challenge).state = "cancelled";
    return { state: "cancelled" };
  },

  "auth.sign_out": async () => {
    reset("signed_out");
    return state.session;
  },

  search: async ({ query, cursor }) => {
    if (typeof query !== "string" || !query.trim()) fail("invalid_request");
    const link = await pasted(query.trim());
    if (link) {
      const v = await view(link.id);
      const tracks = v ? tracksOf(v) : [];
      return { items: link.part ? tracks.filter((_, n) => n + 1 === link.part) : tracks, next_cursor: null };
    }
    const page = pageOf(cursor);
    // The wbi-signed variant is often answered with a captcha voucher and no
    // results once the front page's buvid3 cookie is sent; this one is not.
    const data = check(
      (
        await get(
          `${API}/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(query.trim())}&page=${page}&page_size=${SEARCH_PAGE}`,
        )
      ).body,
    );
    return {
      items: (data.result ?? []).filter((r) => r.type === "video").map(resultTrack),
      next_cursor: page < data.numPages ? String(page + 1) : null,
    };
  },

  playlists: async ({ cursor }) => {
    requireSession();
    if (cursor !== null && cursor !== undefined) fail("invalid_cursor");
    const data = check((await get(`${API}/x/v3/fav/folder/created/list-all?up_mid=${state.mid}`)).body);
    return {
      items: data.list.map((folder) => ({
        id: String(folder.id),
        name: folder.title,
        description: null,
        artwork: null,
        track_count: folder.media_count,
      })),
      next_cursor: null,
    };
  },

  "playlist.tracks": async ({ playlist_id: id, cursor }) => {
    if (typeof id !== "string" || !PLAYLIST_ID.test(id)) fail("invalid_request");
    requireSession();
    const page = pageOf(cursor);
    const data = check(
      (await get(`${API}/x/v3/fav/resource/list?media_id=${id}&pn=${page}&ps=${FAVORITES_PAGE}&platform=web`)).body,
    );
    if (!data) fail("not_found", "Bilibili could not find that favorites folder.");
    return {
      playlist: {
        id,
        name: data.info.title,
        description: data.info.intro || null,
        artwork: resource(data.info.cover),
        track_count: data.info.media_count,
      },
      items: (data.medias ?? []).filter((m) => m.type === 2).map(favoriteTrack),
      next_cursor: data.has_more ? String(page + 1) : null,
    };
  },

  "tracks.get": async ({ track_ids: requested }) => {
    if (!Array.isArray(requested) || requested.length < 1 || requested.length > 100) fail("invalid_request");
    if (!requested.every((id) => typeof id === "string" && TRACK_ID.test(id))) fail("invalid_request");
    const parsed = new Map();
    const ids = [];
    for (const id of new Set(requested)) {
      const match = TRACK_ID.exec(id);
      parsed.set(id, match);
      ids.push(id);
    }
    const videos = [...new Set(ids.map((id) => parsed.get(id)[1]))];
    const found = new Map();
    for (let start = 0; start < videos.length; start += DETAIL_BATCH) {
      const batch = await Promise.all(videos.slice(start, start + DETAIL_BATCH).map(view));
      for (const v of batch) for (const track of v ? tracksOf(v) : []) found.set(track.id, track);
    }
    const items = [];
    const missing_ids = [];
    for (const id of ids) (found.has(id) ? items : missing_ids).push(found.get(id) ?? id);
    return { items, missing_ids };
  },

  "media.resolve": async ({ track_id: id, purpose }) => {
    const parsed = typeof id === "string" ? TRACK_ID.exec(id) : null;
    if (!parsed) fail("invalid_request");
    if (purpose !== "preview" && purpose !== "import") fail("unsupported_operation");
    const v = await view(parsed[1]);
    const part = v?.pages[Number(parsed[2] ?? 1) - 1];
    if (!part) fail("not_found", "Bilibili could not find that video.");
    const barred = exclusive(v);
    if (barred) return { kind: "refusal", refusal: barred };

    // Signed in, fnval 4048 also asks for the lossless track.
    const fnval = state.session.state === "signed_in" ? 4048 : 16;
    const { body } = await get(`${API}/x/player/playurl?bvid=${v.bvid}&cid=${part.cid}&fnval=${fnval}`);
    if (body.code === -10403 && /地区/.test(body.message))
      return refusal("unavailable", "Bilibili does not offer this video in your region.");
    if (NO_PLAY_CODES.has(body.code))
      return refusal("no_play_rights", "This video needs a Bilibili sign-in, membership or payment.");
    if (body.code === -404) return refusal("no_media", "Bilibili has no audio for this video.");
    const { dash, is_preview: preview } = check(body);
    if (preview) return refusal("trial_clip", "Bilibili only provides a short preview of this video.");
    const flac = dash?.flac?.audio;
    let audio = flac;
    if (!audio) {
      for (const candidate of dash?.audio ?? []) if (!audio || candidate.bandwidth > audio.bandwidth) audio = candidate;
    }
    if (!audio) return refusal("no_media", "Bilibili has no audio for this video.");

    // baseUrl and backupUrl are mirrors of one file; some are peer-to-peer hosts the manifest leaves out.
    const mirrors = [audio.baseUrl, ...(audio.backupUrl ?? [])]
      .map(secure)
      .filter((candidate) => MEDIA_ORIGINS.has(originOf(candidate)));
    if (!mirrors.length)
      return refusal("unavailable", "Bilibili served this audio from a host this source package does not permit. Update the source.");
    // A mirror can serve the start of a file and answer 504 for the rest, or for all of it, while another
    // mirror is fine. Ranged GETs of the first and last byte tell them apart and report the size.
    let served;
    for (const mirror of mirrors) {
      const head = await ranged(mirror, "0-0");
      if (head.status !== 206) continue;
      const size = Number(head.headers["content-range"].split("/")[1]);
      if ((await ranged(mirror, `${size - 1}-${size - 1}`)).status === 206) {
        served = { url: mirror, size };
        break;
      }
    }
    if (!served) return refusal("unavailable", "Bilibili did not serve the audio file for this video.");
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
};

export default methods;
