// SPDX-License-Identifier: AGPL-3.0-only
import { descendants, parseXml, textOf } from "./xml.mjs";
import { readKit, stemsFrom, validateStream } from "./kit.mjs";
import { lyricsFrom } from "./lyrics.mjs";
import { fail } from "./errors.mjs";

const TTL = 5 * 60 * 1000;
const CACHE_BYTES = 4 * 1024 * 1024;
const refusal = (reason, message) => ({ kind: "refusal", refusal: { reason, message } });

export function createMedia(getHost, state, auth) {
  async function load(id, { refresh = false, offline = false } = {}) {
    if (typeof id !== "string" || !/^[1-9][0-9]{0,15}$/.test(id)) fail("invalid_request");
    auth.requireSession();
    const epoch = state.epoch, user = state.credentials.user_id;
    const current = () => {
      if (state.epoch !== epoch || state.credentials?.user_id !== user) fail("cancelled");
    };
    const now = Date.now(), key = `${user}:${id}`;
    for (const [key, item] of state.xmlCache)
      if (item.expires <= now) state.xmlCache.delete(key);
    const cached = state.xmlCache.get(key);
    if (cached && !refresh) return cached.data;
    let request;
    try { request = await auth.api("/song/request", { song: id, offline: offline ? 1 : 0 }); }
    catch (error) {
      if (error.code === "no_play_rights") return refusal("no_play_rights", "KaraFun does not permit full-length playback of this song.");
      if (error.code === "not_found") return refusal("unavailable", "This KaraFun song is unavailable.");
      throw error;
    }
    current();
    const song = descendants(request, "song")[0] ?? request;
    const url = textOf(descendants(request, "stream")[0]).trim();
    if (descendants(request).some(n => n.attributes.preview === "1") ||
        descendants(request, "previewstartsec").length || /_pv\.kit(?:[?#]|$)/i.test(url))
      return refusal("trial_clip", "KaraFun returned a short preview clip. An active KaraFun subscription is required for full-length playback.");
    const denied = auth.entitlement(song.attributes);
    if (denied) return { kind: "refusal", refusal: denied };
    if (!url) return refusal("unavailable", "This KaraFun song is unavailable.");
    validateStream(url);
    const sameAsset = cached?.data.url.split("?")[0] === url.split("?")[0];
    const kit = sameAsset ? cached.data.kit : await readKit(getHost(), url, current);
    current();
    const xml = parseXml(kit.xmlText), stems = stemsFrom(xml, request, kit.directory);
    // song.xml keeps the duration on <karaoke>; /song/request has it as len.
    const karaoke = xml.name === "karaoke" ? xml : descendants(xml, "karaoke")[0];
    const seconds = Number(karaoke?.attributes.duration ?? song.attributes.len);
    const data = {
      kit, stems, url,
      report_after_ms: Number(textOf(descendants(request, "notifyplay")[0] ?? { children: [] })) * 1000 || 0,
      duration_ms: Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : null,
    };
    // Keep raw XML, not its much larger parsed tree, inside the bounded cache.
    const bytes = kit.xmlText.length * 2;
    state.xmlCache.delete(key);
    let used = [...state.xmlCache.values()].reduce((n, item) => n + item.bytes, 0);
    while (state.xmlCache.size >= 8 || used + bytes > CACHE_BYTES) {
      const oldest = state.xmlCache.keys().next().value;
      if (oldest === undefined) break;
      used -= state.xmlCache.get(oldest).bytes;
      state.xmlCache.delete(oldest);
    }
    state.xmlCache.set(key, { expires: cached?.expires ?? now + TTL, bytes, data });
    return data;
  }
  return {
    async "media.resolve"({ track_id, purpose } = {}) {
      if (purpose !== "preview" && purpose !== "offline") fail("unsupported_operation");
      const offline = purpose === "offline";
      if (offline && !state.session.offline) {
        auth.requireSession();
        return refusal("no_play_rights", "Your KaraFun account does not include offline songs.");
      }
      // Refresh the signed stream URL on each resolution, but reuse song.xml.
      const data = await load(track_id, { refresh: true, offline });
      if (data.kind === "refusal") return data;
      return {
        kind: "multitrack",
        container: { format: "kit_mux_v1", url: data.url, headers: {}, expires_at: null,
          size_bytes: data.kit.size, duration_ms: data.duration_ms },
        stems: data.stems,
        ...(offline ? { report_after_ms: data.report_after_ms } : {}),
      };
    },
    // KaraFun counts offline songs from "song seconds-ago mod" entries, where
    // mod 0 is the song without variations.
    async "plays.report"({ plays } = {}) {
      if (!Array.isArray(plays) || !plays.length || plays.length > 100) fail("invalid_request");
      const now = Date.now();
      const entries = plays.map(({ track_id, played_at }) => {
        const age = Math.max(0, Math.round((now - Date.parse(played_at)) / 1000));
        if (!/^[1-9][0-9]{0,15}$/.test(track_id) || !Number.isFinite(age)) fail("invalid_request");
        return `${track_id} ${age} 0`;
      });
      await auth.api("/session/offlinenotify", { plays: entries.join(",") });
      return {};
    },
    async "lyrics.get"({ track_id } = {}) {
      const data = await load(track_id);
      return { lyrics: data.kind === "refusal" ? null : lyricsFrom(parseXml(data.kit.xmlText), data.stems) };
    },
  };
}
