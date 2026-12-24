// SPDX-License-Identifier: AGPL-3.0-only
// NetEase Cloud Music as a Streaming Source.

import { artwork, defineSource, fail, mediaUrls, numberFrom, refuse, session } from "openkara-source-kit";
import manifest from "../manifest.json" with { type: "json" };
import { call } from "./api.mjs";
import { lyricsFrom } from "./lyrics.mjs";

const SEARCH_PAGE = 30;
const TRACK_PAGE = 100;
const PLAYLIST_PAGE = 200;
const DETAIL_BATCH = 500;
const KEPT_TRACKS = 20000;
const NUMERIC_ID = /^[1-9][0-9]{0,18}$/;
const CONTENT_TYPES = { mp3: "audio/mpeg", flac: "audio/flac", wav: "audio/wav", ogg: "audio/ogg", aac: "audio/aac", m4a: "audio/mp4" };
const TRIAL_CLIP = "NetEase only provides a 30-second trial clip for this track.";
const NO_PLAY_RIGHTS = "NetEase does not grant play rights for this track on this account.";

// What the account's library was made of when its first page was read, and the
// tracks seen on the way.
const tracks = new Map();
const playlists = new Map();
let liked = [];

function checkId(id) {
  if (!NUMERIC_ID.test(id)) fail("invalid_request");
}

function picture(url, size) {
  return artwork(url && `${url.split("?")[0]}?param=${size}y${size}`);
}

function refusalOf(song, privilege) {
  if (privilege?.pl > 0 || privilege?.cs) return null;
  const fees = [song.fee, privilege?.fee];
  if (fees.includes(1)) return { reason: "trial_clip", message: TRIAL_CLIP };
  const barred = fees.includes(4) || song.noCopyrightRcmd || privilege?.st < 0;
  return barred ? { reason: "no_play_rights", message: NO_PLAY_RIGHTS } : null;
}

// Songs from a cloud disk can lack a title, artists and an album.
function toTrack(song, privilege = song.privilege) {
  return {
    id: String(song.id),
    title: song.name?.trim() || "Untitled",
    artists: (song.ar ?? []).map((artist) => artist.name).filter(Boolean),
    album: song.al?.name || null,
    duration_ms: song.dt || null,
    artwork: picture(song.al?.picUrl, 200),
    refusal: refusalOf(song, privilege),
  };
}

function toPlaylist(playlist) {
  return {
    id: String(playlist.id),
    name: playlist.name,
    description: playlist.description?.trim() || null,
    artwork: picture(playlist.coverImgUrl, 300),
    track_count: playlist.trackCount ?? null,
  };
}

function remember(songs, privileges) {
  const byId = new Map(privileges.map((privilege) => [privilege.id, privilege]));
  if (tracks.size + songs.length > KEPT_TRACKS) tracks.clear();
  for (const song of songs) tracks.set(String(song.id), toTrack(song, byId.get(song.id)));
}

// The tracks NetEase knows, in the order of the ids.
async function tracksByIds(ids) {
  const found = new Map(ids.filter((id) => tracks.has(id)).map((id) => [id, tracks.get(id)]));
  const unknown = ids.filter((id) => !found.has(id));
  for (let start = 0; start < unknown.length; start += DETAIL_BATCH) {
    const batch = unknown.slice(start, start + DETAIL_BATCH);
    const { songs, privileges } = await call("song_detail", { ids: batch });
    remember(songs, privileges);
    for (const id of batch) if (tracks.has(id)) found.set(id, tracks.get(id));
  }
  return ids.filter((id) => found.has(id)).map((id) => found.get(id));
}

async function pageOf(ids, position) {
  const next = position + TRACK_PAGE;
  return { items: await tracksByIds(ids.slice(position, next)), next_cursor: next < ids.length ? String(next) : null };
}

// Preview plays at exhigh. Import asks the download endpoint for lossless and
// falls back to the player endpoint at the same level when it gives no URL.
async function songData(id, purpose) {
  if (purpose === "import") {
    const { data } = await call("song_download_url", { id, level: "lossless" }).catch((error) => {
      if (error.code !== "internal") throw error;
      return {};
    });
    // The download API can serve formats OpenKara cannot decode, such as APE;
    // the player API then supplies the same level as FLAC or MP3.
    if (data?.freeTrialInfo || (data?.url && CONTENT_TYPES[data.type?.toLowerCase()])) return data;
  }
  const { data } = await call("song_url", { id, level: purpose === "import" ? "lossless" : "exhigh" });
  return data[0];
}

// A trial clip is announced by freeTrialInfo, or shows as a response duration
// that disagrees with the track's by more than max(2 s, 3%).
function isTrial({ freeTrialInfo, time }, { duration_ms: known }) {
  return Boolean(freeTrialInfo) || (time > 0 && known > 0 && Math.abs(time - known) > Math.max(2000, known * 0.03));
}

export default defineSource(manifest, {
  signIn: {
    async verify({ MUSIC_U, __csrf }) {
      const credentials = { MUSIC_U, __csrf };
      const { account, profile } = await call("user_account", {}, credentials);
      if (!account?.id) fail("session_expired", "NetEase did not confirm the sign-in. Sign in again.");
      return { account: { id: String(account.id), display_name: profile?.nickname?.trim() || "NetEase account" }, credentials };
    },
    reset() {
      tracks.clear();
      playlists.clear();
      liked = [];
    },
  },

  async search({ query, cursor }) {
    const offset = numberFrom(cursor, 0);
    const { result } = await call("cloudsearch", { keywords: query, limit: SEARCH_PAGE, offset });
    const songs = result?.songs ?? [];
    const next = offset + songs.length;
    return { items: songs.map((song) => toTrack(song)), next_cursor: songs.length > 0 && next < result.songCount ? String(next) : null };
  },

  async liked_tracks({ cursor }) {
    if (cursor === null || !liked.length) liked = (await call("likelist", { uid: session.account.id })).ids.map(String);
    return pageOf(liked, numberFrom(cursor, 0));
  },

  async playlists({ cursor }) {
    const offset = numberFrom(cursor, 0);
    const { playlist: page, more } = await call("user_playlist", { uid: session.account.id, limit: PLAYLIST_PAGE, offset });
    return { items: page.map(toPlaylist), next_cursor: more && page.length > 0 ? String(offset + page.length) : null };
  },

  async "playlist.tracks"({ playlist_id: id, cursor }) {
    checkId(id);
    if (cursor === null || !playlists.has(id)) {
      const { playlist, privileges } = await call("playlist_detail", { id });
      remember(playlist.tracks, privileges);
      playlists.set(id, { playlist: toPlaylist(playlist), ids: playlist.trackIds.map((entry) => String(entry.id)) });
    }
    const { playlist, ids } = playlists.get(id);
    return { playlist, ...(await pageOf(ids, numberFrom(cursor, 0))) };
  },

  async "tracks.get"({ track_ids }) {
    track_ids.forEach(checkId);
    const items = await tracksByIds(track_ids);
    const found = new Set(items.map((track) => track.id));
    return { items, missing_ids: track_ids.filter((id) => !found.has(id)) };
  },

  async "lyrics.get"({ track_id }) {
    checkId(track_id);
    return { lyrics: lyricsFrom(await call("song_lyric", { id: track_id })) };
  },

  async "media.resolve"({ track_id, purpose }) {
    checkId(track_id);
    const [track] = await tracksByIds([track_id]);
    if (!track) fail("not_found", "NetEase could not find that track.");
    if (track.refusal) return refuse(track.refusal.reason, track.refusal.message);
    const data = await songData(track_id, purpose);
    if (isTrial(data, track)) return refuse("trial_clip", TRIAL_CLIP);
    if (!data.url) return refuse("no_media", "NetEase returned no audio for this track.");
    const extension = data.type?.toLowerCase();
    if (!CONTENT_TYPES[extension])
      return refuse("unavailable", `NetEase only offers this track as ${extension?.toUpperCase() ?? "an unknown format"}, which OpenKara cannot play.`);
    const [url] = mediaUrls([data.url]);
    if (!url) return refuse("unavailable", "NetEase served this audio from a host this source package does not permit. Update the source.");
    return {
      kind: "media",
      media: {
        url,
        headers: {},
        expires_at: data.expi ? new Date(Date.now() + data.expi * 1000).toISOString() : null,
        content_type: CONTENT_TYPES[extension],
        file_extension: extension,
        size_bytes: data.size || null,
        duration_ms: track.duration_ms ?? data.time ?? null,
        bit_rate: data.br || null,
      },
    };
  },
});
