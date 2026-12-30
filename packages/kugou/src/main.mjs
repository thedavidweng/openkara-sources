// SPDX-License-Identifier: AGPL-3.0-only
// KuGou Music as a Streaming Source.

import { artwork, defineSource, fail, mediaUrls, numberFrom, refuse } from "openkara-source-kit";
import manifest from "../manifest.json" with { type: "json" };
import { REFERER, lyricsApi, playerSong, searchSongs, songDetails, verify } from "./api.mjs";
import { krcLyrics } from "./lyrics.mjs";

const PAGE = 30;
// The hash finds the details and lyrics; the player takes the encoded id.
const TRACK_ID = /^([0-9A-F]{32})_([1-9][0-9]{0,15})_([0-9a-z]{1,16})$/;

function parseId(id) {
  const match = TRACK_ID.exec(id);
  if (!match) fail("invalid_request");
  return { id, hash: match[1], mix: Number(match[2]), encoded: match[3] };
}

const cover = (url) => artwork(url?.replace("{size}", "480"));

const LANGUAGES = {
  国语: "zh", 粤语: "yue", 闽南语: "nan", 日语: "ja", 韩语: "ko", 英语: "en", 法语: "fr", 德语: "de",
  俄语: "ru", 泰语: "th", 西班牙语: "es", 葡萄牙语: "pt", 意大利语: "it", 越南语: "vi",
};
function languages(song) {
  const code = LANGUAGES[song.trans_param?.language];
  return code && { languages: [code] };
}

const fromSearch = (song) => ({
  id: `${song.FileHash}_${song.MixSongID}_${song.EMixSongID}`,
  title: song.SongName,
  artists: song.Singers.map((singer) => singer.name),
  album: song.AlbumName || null,
  duration_ms: song.Duration ? song.Duration * 1000 : null,
  artwork: cover(song.Image),
  refusal: null,
  ...languages(song),
});

// Details name a song "artist - title".
function fromDetails(id, song) {
  const prefix = `${song.singername} - `;
  return {
    id,
    title: song.name.startsWith(prefix) ? song.name.slice(prefix.length) : song.name,
    artists: song.singername.split("、"),
    album: song.albumname || null,
    duration_ms: song.info.duration || null,
    artwork: cover(song.info.image),
    refusal: null,
    ...languages(song),
  };
}

export default defineSource(manifest, {
  signIn: { verify },

  async search({ query, cursor }) {
    const page = numberFrom(cursor, 1);
    const { lists, total } = await searchSongs(query, page, PAGE);
    return {
      items: lists.map(fromSearch).filter((track) => TRACK_ID.test(track.id) && track.title),
      next_cursor: lists.length > 0 && page * PAGE < total ? String(page + 1) : null,
    };
  },

  async "tracks.get"({ track_ids }) {
    const wanted = track_ids.map(parseId);
    const songs = await songDetails(wanted);
    // KuGou answers an unknown hash with some other song.
    const found = wanted.map(({ id, hash }) => ({ id, song: songs.find((entry) => entry.hash === hash) }));
    return {
      items: found.filter(({ song }) => song).map(({ id, song }) => fromDetails(id, song)),
      missing_ids: found.filter(({ song }) => !song).map(({ id }) => id),
    };
  },

  // The player turns away everyone who has not signed in.
  async "media.resolve"({ track_id }) {
    const song = await playerSong(parseId(track_id).encoded);
    if (song.is_free_part === 1) return refuse("trial_clip", "KuGou only provides a short preview clip of this track.");
    const offered = [song.play_url, song.play_backup_url];
    if (!offered.some(Boolean)) return refuse("no_play_rights", "KuGou gave no play URL for this track. It may need VIP or be unavailable in your region.");
    const [url] = mediaUrls(offered);
    if (!url) return refuse("unavailable", "KuGou served this audio from a host this source package does not permit. Update the source.");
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

  async "lyrics.get"({ track_id }) {
    const { hash, mix } = parseId(track_id);
    const { candidates } = await lyricsApi("search", { man: "yes", keyword: "", duration: "", hash, album_audio_id: mix });
    if (!candidates?.length) return { lyrics: null };
    const [{ id, accesskey }] = candidates;
    const { content } = await lyricsApi("download", { id, accesskey, fmt: "krc", charset: "utf8" });
    return { lyrics: content ? krcLyrics(content) : null };
  },
});
