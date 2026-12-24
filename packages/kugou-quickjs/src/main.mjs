// SPDX-License-Identifier: AGPL-3.0-only
// KuGou Music Streaming Source, protocol major 2, openkara-js runtime 1.
// Only `openkara` is used; the manifest is inlined by the bundler so describe
// cannot drift from it.

import manifest from "../manifest.json" with { type: "json" };
import { NOT_ALLOWED, REFERER, credentialsOf, fail, lyricsApi, reset, resourceRights, signed, songInfo, state, verify } from "./api.mjs";
import { decodeKrc, krcToTtml } from "./lyrics.mjs";

const PAGE = 30;
const CHALLENGE_TTL_MS = 10 * 60 * 1000;
// The hash finds the details and lyrics; the player takes the encoded id.
const TRACK_ID = /^([0-9A-F]{32})_([1-9][0-9]{0,15})_([0-9a-z]{1,16})$/;
const MEDIA_ORIGINS = new Set(manifest.media_origins);
const RESOURCE_ORIGINS = new Set(manifest.resource_origins);

const secure = (url) => url.replace(/^http:/, "https:");
const originOf = (url) => /^https:\/\/[^/?#]+/.exec(url)?.[0];

function artwork(url) {
  const sized = secure(url || "").replace("{size}", "480");
  return RESOURCE_ORIGINS.has(originOf(sized)) ? { url: sized, headers: {}, expires_at: null } : null;
}

function parseId(id) {
  const match = typeof id === "string" && TRACK_ID.exec(id);
  if (!match) fail("invalid_request");
  return { id, hash: match[1], mix: Number(match[2]), encoded: match[3] };
}

const fromSearch = (song) => ({
  id: `${song.FileHash}_${song.MixSongID}_${song.EMixSongID}`,
  title: song.SongName,
  artists: song.Singers.map((singer) => singer.name),
  album: song.AlbumName || null,
  duration_ms: song.Duration ? song.Duration * 1000 : null,
  artwork: artwork(song.Image),
  refusal: null,
});

// Details name a song "artist - title".
function fromRights(id, song) {
  const prefix = `${song.singername} - `;
  return {
    id,
    title: song.name.startsWith(prefix) ? song.name.slice(prefix.length) : song.name,
    artists: song.singername.split("、"),
    album: song.albumname || null,
    duration_ms: song.info.duration || null,
    artwork: artwork(song.info.image),
    refusal: null,
  };
}

const refusal = (reason, message) => ({ kind: "refusal", refusal: { reason, message } });

export default {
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
    const id = openkara.encoding.base64Encode(openkara.crypto.randomBytes(18), { urlSafe: true, padding: false });
    const expires = Date.now() + CHALLENGE_TTL_MS;
    state.challenge = { id, expires };
    return { challenge: id, expires_at: new Date(expires).toISOString(), presentation: { kind: "web" } };
  },

  "auth.complete": async ({ challenge, credentials }) => {
    if (state.challenge?.id !== challenge || Date.now() >= state.challenge.expires) fail("challenge_expired");
    const session = await verify(credentials);
    state.challenge = null;
    return { session, credentials: credentialsOf(credentials) };
  },

  "auth.cancel": async ({ challenge }) => {
    if (state.challenge?.id !== challenge) fail("challenge_expired");
    state.challenge = null;
    return { state: "cancelled" };
  },

  "auth.sign_out": async () => {
    reset("signed_out");
    return state.session;
  },

  search: async ({ query, cursor }) => {
    if (typeof query !== "string" || !query.trim()) fail("invalid_request");
    if (cursor != null && !/^[1-9][0-9]{0,4}$/.test(cursor)) fail("invalid_cursor");
    const page = Number(cursor ?? 1);
    const body = await signed("https://complexsearch.kugou.com/v2/search/song", {
      keyword: query, page, pagesize: PAGE, platform: "WebFilter", filter: 10,
      bitrate: 0, isfuzzy: 0, inputtype: 0, iscorrection: 1, privilege_filter: 0, userid: 0, token: "",
    });
    if (body.status !== 1) fail("internal", `KuGou rejected the search (code ${body.error_code})`);
    const { lists, total } = body.data;
    return {
      items: lists.map(fromSearch).filter((track) => TRACK_ID.test(track.id) && track.title),
      next_cursor: lists.length > 0 && page * PAGE < total ? String(page + 1) : null,
    };
  },

  "tracks.get": async ({ track_ids: requested }) => {
    if (!Array.isArray(requested) || requested.length < 1 || requested.length > 100) fail("invalid_request");
    const ids = [...new Set(requested)].map(parseId);
    const body = await resourceRights(ids.map(({ hash, mix }) => ({ type: "audio", page_id: 0, hash, album_audio_id: mix })));
    if (body.status !== 1) fail("internal", `KuGou rejected the request (code ${body.error_code})`);
    const items = [];
    const missing_ids = [];
    for (const { id, hash } of ids) {
      // KuGou answers an unknown hash with some other song.
      const song = body.data.find((entry) => entry.hash === hash);
      if (song) items.push(fromRights(id, song));
      else missing_ids.push(id);
    }
    return { items, missing_ids };
  },

  "media.resolve": async ({ track_id, purpose }) => {
    const { encoded } = parseId(track_id);
    if (purpose !== "preview" && purpose !== "import") fail("unsupported_operation");
    // The player turns away everyone who has not signed in.
    if (state.session.state !== "signed_in") fail(state.session.state === "expired" ? "session_expired" : "authentication_required");
    const body = await songInfo(encoded);
    if (body.status !== 1) {
      if (body.err_code === NOT_ALLOWED) fail("session_expired");
      fail("internal", `KuGou rejected the request (code ${body.err_code})`);
    }
    const song = body.data;
    if (song.is_free_part === 1) return refusal("trial_clip", "KuGou only provides a short preview clip of this track.");
    const offered = [song.play_url, song.play_backup_url].filter(Boolean).map(secure);
    if (!offered.length) return refusal("no_play_rights", "KuGou gave no play URL for this track. It may need VIP or be unavailable in your region.");
    const url = offered.find((candidate) => MEDIA_ORIGINS.has(originOf(candidate)));
    if (!url) return refusal("unavailable", "KuGou served this audio from a host this source package does not permit. Update the source.");
    return {
      kind: "media",
      media: {
        url,
        headers: { Referer: REFERER },
        expires_at: null,
        content_type: "audio/mpeg",
        file_extension: "mp3",
        size_bytes: song.filesize || null,
        duration_ms: song.timelength || null,
        bit_rate: song.bitrate ? song.bitrate * 1000 : null,
      },
    };
  },

  "lyrics.get": async ({ track_id }) => {
    const { hash, mix } = parseId(track_id);
    const found = await lyricsApi("search", { man: "yes", keyword: "", duration: "", hash, album_audio_id: mix });
    const best = found.candidates?.[0];
    if (!best) return { lyrics: null };
    const { content } = await lyricsApi("download", { id: best.id, accesskey: best.accesskey, fmt: "krc", charset: "utf8" });
    const text = content ? krcToTtml(decodeKrc(content)) : null;
    return { lyrics: text && { format: "ttml", text } };
  },
};
