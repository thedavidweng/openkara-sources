// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes } from "node:crypto";
import { SourceError } from "./errors.mjs";
import { isObject, isText } from "./protocol.mjs";

const TRACK_CACHE_LIMIT = 20000;
const CURSOR_LIMIT = 256;
const CURSOR_TTL_MS = 30 * 60 * 1000;
const CHALLENGE_TTL_MS = 10 * 60 * 1000;
const COOKIE_VALUE = /^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]{1,8192}$/;

export function parseCredentials(value) {
  if (!isObject(value) || !Object.values(value).every((entry) => typeof entry === "string"))
    throw new SourceError("invalid_request");
  const MUSIC_U = value.MUSIC_U;
  const csrf = value.__csrf;
  if (!COOKIE_VALUE.test(MUSIC_U ?? "") || !COOKIE_VALUE.test(csrf ?? ""))
    return null;
  return { MUSIC_U, __csrf: csrf };
}

export function accountFrom(body) {
  const id = body?.account?.id;
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new SourceError("session_expired", "NetEase did not confirm the sign-in. Sign in again.");
  const nickname = body?.profile?.nickname;
  return {
    id: String(id),
    display_name: isText(nickname) && nickname.trim() ? nickname.trim() : "NetEase account",
  };
}

/** Sign-in, cookie, challenge, cursor and track-cache state for one source. */
export function createSession({ now, upstreamCall }) {
  const challenges = new Map();
  const cursors = new Map();
  const trackCache = new Map();
  const state = {
    cookie: null,
    session: { state: "signed_out", account: null },
    uid: null,
    epoch: 0,
  };

  function resetSession(signed = "signed_out") {
    state.epoch += 1;
    state.cookie = null;
    state.uid = null;
    state.session = { state: signed, account: null };
    cursors.clear();
    challenges.clear();
    trackCache.clear();
  }

  /** Verifies cookies with a user_account call and makes them the session. */
  async function establish(credentials, signal) {
    const body = await upstreamCall("user_account", {}, signal, credentials);
    const account = accountFrom(body);
    resetSession();
    state.cookie = credentials;
    state.uid = Number(account.id);
    state.session = { state: "signed_in", account };
    return state.session;
  }

  // Cursors bind to operation, query/playlist, and session; they expire.
  function issueCursor(method, key, cursorState) {
    const token = randomBytes(18).toString("base64url");
    cursors.set(token, { method, key, epoch: state.epoch, state: cursorState, expires: now() + CURSOR_TTL_MS });
    while (cursors.size > CURSOR_LIMIT) cursors.delete(cursors.keys().next().value);
    return token;
  }

  function redeemCursor(token, method, key) {
    const entry = cursors.get(token);
    if (
      !entry ||
      entry.method !== method ||
      entry.key !== key ||
      entry.epoch !== state.epoch ||
      entry.expires < now()
    ) {
      cursors.delete(token);
      throw new SourceError("invalid_cursor");
    }
    return entry.state;
  }

  function known(token) {
    const entry = challenges.get(token);
    if (!entry) throw new SourceError("challenge_expired");
    if (entry.state === "pending" && now() >= entry.expires) entry.state = "expired";
    return entry;
  }

  function startChallenge() {
    challenges.clear();
    const challenge = randomBytes(18).toString("base64url");
    const expires = now() + CHALLENGE_TTL_MS;
    challenges.set(challenge, { state: "pending", expires });
    return { challenge, expires };
  }

  function remember(tracks) {
    if (trackCache.size + tracks.length > TRACK_CACHE_LIMIT) trackCache.clear();
    for (const track of tracks) trackCache.set(track.id, track);
  }

  return {
    state,
    trackCache,
    remember,
    resetSession,
    establish,
    issueCursor,
    redeemCursor,
    known,
    startChallenge,
  };
}
