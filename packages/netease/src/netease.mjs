// SPDX-License-Identifier: AGPL-3.0-only
import { SourceError } from "./errors.mjs";
import { isObject, isText } from "./protocol.mjs";
import { createUpstreamCaller } from "./gate.mjs";
import { createSession, parseCredentials } from "./session.mjs";
import {
  array,
  contentTypeFor,
  httpsUrl,
  refusal,
  safeCount,
  toPlaylist,
  toTrack,
  toTracks,
} from "./convert.mjs";

const PAGE_SIZE = { search: 30, liked_tracks: 100, playlists: 200, playlist_tracks: 100 };
const DETAIL_BATCH = 500;
const NUMERIC_ID = /^[1-9][0-9]{0,18}$/;

/**
 * The NetEase Streaming Source. `upstream.call(operation, query)` is the API
 * module seam; `manifest` supplies the permitted resource and media origins.
 */
export function createNetease({ upstream, manifest, now = () => Date.now() }) {
  const resourceOrigins = new Set(manifest.resource_origins);
  const mediaOrigins = new Set(manifest.media_origins);
  const upstreamCall = createUpstreamCaller(upstream);
  const sess = createSession({ now, upstreamCall });
  const { state, trackCache } = sess;

  /** Runs an authenticated upstream call and expires the session on rejection. */
  async function authed(operation, query, signal) {
    requireSession();
    const started = state.epoch;
    try {
      return await upstreamCall(operation, query, signal, state.cookie);
    } catch (error) {
      if (error.code === "session_expired" && started === state.epoch) sess.resetSession("expired");
      throw error;
    }
  }

  function requireSession() {
    if (state.session.state === "signed_in" && state.cookie) return;
    throw new SourceError(state.session.state === "expired" ? "session_expired" : "authentication_required");
  }

  function cursorParam(params) {
    if (params.cursor === undefined || params.cursor === null) return null;
    if (!isText(params.cursor)) throw new SourceError("invalid_request");
    return params.cursor;
  }

  /** Tracks by id: cached ids locally, the rest in song_detail batches. */
  async function tracksByIds(ids, signal) {
    const found = new Map();
    const missing = [];
    const missingSet = new Set();
    for (const id of ids) {
      const cached = trackCache.get(id);
      if (cached) found.set(id, cached);
      else if (!missingSet.has(id)) {
        missingSet.add(id);
        missing.push(id);
      }
    }
    for (let start = 0; start < missing.length; start += DETAIL_BATCH) {
      const batch = missing.slice(start, start + DETAIL_BATCH);
      const body = await authed("song_detail", { ids: batch.join(",") }, signal);
      const tracks = toTracks(array(body.songs), array(body.privileges), resourceOrigins);
      const requested = new Set(batch);
      const wanted = [];
      for (const track of tracks) if (requested.has(track.id)) wanted.push(track);
      sess.remember(wanted);
      for (const track of wanted) found.set(track.id, track);
    }
    return found;
  }

  function orderedTracks(ids, found) {
    const tracks = [];
    for (const id of ids) {
      const track = found.get(id);
      if (track !== undefined) tracks.push(track);
    }
    return tracks;
  }

  function requireIds(ids) {
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 100 || !ids.every(isText))
      throw new SourceError("invalid_request");
    if (!ids.every((id) => NUMERIC_ID.test(id))) throw new SourceError("invalid_request");
  }

  /** One page of an id-list pagination shared by liked_tracks and playlist.tracks. */
  async function paginateIds(pageState, pageSize, signal) {
    const page = pageState.ids.slice(pageState.position, pageState.position + pageSize);
    const items = orderedTracks(page, await tracksByIds(page, signal));
    const position = pageState.position + page.length;
    return { items, position, done: position >= pageState.ids.length };
  }

  const operations = {
    async search(params, { signal }) {
      requireSession();
      if (!isText(params.query)) throw new SourceError("invalid_request");
      const cursor = cursorParam(params);
      const query = params.query;
      const offset = cursor ? sess.redeemCursor(cursor, "search", query).offset : 0;
      const body = await authed(
        "cloudsearch",
        { keywords: query, type: 1, limit: PAGE_SIZE.search, offset },
        signal,
      );
      const songs = array(body.result?.songs);
      const items = [];
      for (const song of songs) {
        const track = toTrack(song, undefined, resourceOrigins);
        if (track) items.push(track);
      }
      const total = safeCount(body.result?.songCount) ?? 0;
      const next = offset + songs.length;
      return {
        items,
        next_cursor:
          songs.length > 0 && next < total ? sess.issueCursor("search", query, { offset: next }) : null,
      };
    },

    async liked_tracks(params, { signal }) {
      requireSession();
      const cursor = cursorParam(params);
      let pageState;
      if (cursor) pageState = sess.redeemCursor(cursor, "liked_tracks", "");
      else {
        const body = await authed("likelist", { uid: state.uid }, signal);
        const ids = [
          ...new Set(
            array(body.ids)
              .map((id) => (Number.isSafeInteger(id) ? String(id) : id))
              .filter((id) => typeof id === "string" && NUMERIC_ID.test(id)),
          ),
        ];
        pageState = { ids, position: 0 };
      }
      const { items, position, done } = await paginateIds(pageState, PAGE_SIZE.liked_tracks, signal);
      return {
        items,
        next_cursor: done
          ? null
          : sess.issueCursor("liked_tracks", "", { ids: pageState.ids, position }),
      };
    },

    async playlists(params, { signal }) {
      requireSession();
      const cursor = cursorParam(params);
      const offset = cursor ? sess.redeemCursor(cursor, "playlists", "").offset : 0;
      const body = await authed(
        "user_playlist",
        { uid: state.uid, limit: PAGE_SIZE.playlists, offset },
        signal,
      );
      const raw = array(body.playlist);
      const items = [];
      for (const entry of raw) {
        const playlist = toPlaylist(entry, resourceOrigins);
        if (playlist) items.push(playlist);
      }
      const next = offset + raw.length;
      return {
        items,
        next_cursor:
          body.more === true && raw.length > 0
            ? sess.issueCursor("playlists", "", { offset: next })
            : null,
      };
    },

    async "playlist.tracks"(params, { signal }) {
      requireSession();
      if (!isText(params.playlist_id) || !NUMERIC_ID.test(params.playlist_id))
        throw new SourceError("invalid_request");
      const playlistId = params.playlist_id;
      const cursor = cursorParam(params);
      let pageState;
      if (cursor) pageState = sess.redeemCursor(cursor, "playlist.tracks", playlistId);
      else {
        const body = await authed("playlist_detail", { id: playlistId, s: 0 }, signal);
        const summary = toPlaylist(body.playlist, resourceOrigins);
        if (!summary) throw new SourceError("not_found", "NetEase could not find that playlist.");
        // playlist_detail already carries the first tracks and their privileges.
        sess.remember(toTracks(array(body.playlist.tracks), array(body.privileges), resourceOrigins));
        const ids = array(body.playlist.trackIds)
          .map((entry) => (Number.isSafeInteger(entry?.id) ? String(entry.id) : null))
          .filter(Boolean);
        pageState = { summary, ids, position: 0 };
      }
      const { items, position, done } = await paginateIds(pageState, PAGE_SIZE.playlist_tracks, signal);
      return {
        playlist: pageState.summary,
        items,
        next_cursor: done
          ? null
          : sess.issueCursor("playlist.tracks", playlistId, { ...pageState, position }),
      };
    },

    async "tracks.get"(params, { signal }) {
      requireSession();
      requireIds(params.track_ids);
      const found = await tracksByIds(params.track_ids, signal);
      const unique = [...new Set(params.track_ids)];
      return {
        items: orderedTracks(unique, found),
        missing_ids: unique.filter((id) => !found.has(id)),
      };
    },

    async "media.resolve"(params, { signal, progress }) {
      requireSession();
      if (!isText(params.track_id) || !NUMERIC_ID.test(params.track_id))
        throw new SourceError("invalid_request");
      if (params.purpose !== "preview" && params.purpose !== "import")
        throw new SourceError("unsupported_operation");
      const id = params.track_id;
      await progress({ phase: "resolve", completed: 0, total: 2 });
      const track = (await tracksByIds([id], signal)).get(id);
      if (!track) throw new SourceError("not_found", "NetEase could not find that track.");
      // Listing-time rights first; a refusal never falls back to another source.
      if (track.refusal) return { kind: "refusal", refusal: track.refusal };
      await progress({ phase: "resolve", completed: 1, total: 2 });
      const body = await authed("song_url", { id, br: 320000 }, signal);
      const data = array(body.data)[0] ?? {};
      if (data.freeTrialInfo !== undefined && data.freeTrialInfo !== null)
        return { kind: "refusal", refusal: refusal("trial_clip") };
      const url = httpsUrl(data.url);
      if (!url) return { kind: "refusal", refusal: refusal("no_media") };
      const extension = typeof data.type === "string" ? data.type.toLowerCase() : "";
      const contentType = contentTypeFor(extension);
      if (!contentType)
        throw new SourceError("internal", "NetEase returned an unsupported audio format");
      if (!mediaOrigins.has(url.origin))
        return {
          kind: "refusal",
          refusal: refusal(
            "unavailable",
            "NetEase served this audio from a host this source package does not permit. Update the source.",
          ),
        };
      const lifetime = safeCount(data.expi);
      return {
        kind: "media",
        media: {
          url: url.href,
          headers: {},
          expires_at: lifetime ? new Date(now() + lifetime * 1000).toISOString() : null,
          content_type: contentType,
          file_extension: extension,
          size_bytes: safeCount(data.size),
          duration_ms: track.duration_ms ?? safeCount(data.time),
          bit_rate: safeCount(data.br),
        },
      };
    },
  };

  function describe() {
    return {
      name: manifest.name,
      description: manifest.description,
      capabilities: manifest.capabilities,
      authentication: manifest.authentication,
      requires_authentication: manifest.requires_authentication,
      session: state.session,
    };
  }

  return async function handle(method, params, context) {
    const { signal } = context;
    if (Object.hasOwn(operations, method)) return operations[method](params, context);
    switch (method) {
      case "describe":
        return describe();
      case "session.restore": {
        const credentials = isObject(params.credentials) ? parseCredentials(params.credentials) : undefined;
        if (credentials === undefined) throw new SourceError("invalid_request");
        if (!credentials) {
          sess.resetSession("expired");
          throw new SourceError("session_expired", "Saved NetEase sign-in is incomplete. Sign in again.");
        }
        try {
          return await sess.establish(credentials, signal);
        } catch (error) {
          if (error.code === "session_expired") sess.resetSession("expired");
          throw error;
        }
      }
      case "auth.start": {
        const { challenge, expires } = sess.startChallenge();
        return {
          challenge,
          expires_at: new Date(expires).toISOString(),
          presentation: { kind: "web" },
        };
      }
      case "auth.complete": {
        if (!isText(params.challenge)) throw new SourceError("invalid_request");
        const entry = sess.known(params.challenge);
        if (entry.state !== "pending") throw new SourceError("challenge_expired");
        const credentials = parseCredentials(params.credentials);
        if (!credentials)
          throw new SourceError(
            "authentication_required",
            "NetEase sign-in did not provide a complete session. Try signing in again.",
          );
        // A failed verification keeps the challenge so the window can retry.
        await sess.establish(credentials, signal);
        return {
          session: state.session,
          credentials: { MUSIC_U: credentials.MUSIC_U, __csrf: credentials.__csrf },
        };
      }
      case "auth.cancel": {
        if (!isText(params.challenge)) throw new SourceError("invalid_request");
        const entry = sess.known(params.challenge);
        if (entry.state === "pending") entry.state = "cancelled";
        return { state: "cancelled" };
      }
      case "auth.sign_out":
        context.abortOthers((other) => Object.hasOwn(operations, other));
        sess.resetSession();
        return state.session;
      default:
        // auth.poll (web flow), unknown methods, and undeclared capabilities.
        throw new SourceError("unsupported_operation");
    }
  };
}
