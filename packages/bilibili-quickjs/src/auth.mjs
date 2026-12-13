// SPDX-License-Identifier: AGPL-3.0-only
// Session state, signed networking and credential handling for the Bilibili source.

import { COOKIE_VALUE, RATE_CODES, SESSION_COOKIES, fail } from "./format.mjs";

export const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36";
export const REFERER = "https://www.bilibili.com/";
const API = "https://api.bilibili.com";
export const QR_TTL_MS = 180 * 1000;
export const POLL_AFTER_MS = 2000;

export const state = {
  cookie: "",
  mid: "",
  session: { state: "signed_out", account: null },
  challenge: null,
  visiting: undefined,
};

export function reset(next) {
  state.cookie = "";
  state.mid = "";
  state.session = { state: next, account: null };
  state.challenge = null;
  state.visiting = undefined;
}
export function requireSession() {
  if (state.session.state === "signed_in") return;
  fail(state.session.state === "expired" ? "session_expired" : "authentication_required");
}

// Bilibili turns away anonymous API calls that carry no buvid3; the host's
// cookie jar keeps the one the front page sets.
const visit = () =>
  (state.visiting ??= openkara.request({ url: REFERER, method: "HEAD", headers: { "user-agent": UA } }).catch((error) => {
    state.visiting = undefined;
    throw error;
  }));

export async function get(url, header = state.cookie) {
  await visit();
  const headers = { referer: REFERER, "user-agent": UA };
  if (header) headers.cookie = header;
  const res = await openkara.request({ url, headers });
  if (res.status === 412 || res.status === 429) fail("rate_limited");
  if (res.status !== 200) fail("network");
  return { body: JSON.parse(res.body), setCookies: res.setCookies };
}
export function check(body) {
  if (body.code === 0) return body.data;
  if (body.code === -101) fail(state.session.state === "signed_in" ? "session_expired" : "authentication_required");
  if (RATE_CODES.has(body.code)) fail("rate_limited");
  fail("internal", `Bilibili rejected the request (code ${body.code})`);
}

const valid = (value) => typeof value === "string" && COOKIE_VALUE.test(value);
export async function verify(credentials) {
  if (!SESSION_COOKIES.every((name) => valid(credentials[name]))) fail("session_expired");
  const header = SESSION_COOKIES.map((name) => `${name}=${credentials[name]}`).join("; ");
  const { body } = await get(`${API}/x/web-interface/nav`, header);
  if (body.code === -101) fail("session_expired", "Bilibili did not confirm the sign-in. Sign in again.");
  const data = check(body);
  state.cookie = header;
  state.mid = String(data.mid);
  state.session = { state: "signed_in", account: { id: state.mid, display_name: data.uname } };
  return state.session;
}
// The confirmed scan hands out the session cookies in the poll's Set-Cookie
// headers and in the query of the URL it answers; values stay percent-encoded.
export function scanCredentials(data, setCookies) {
  const found = {};
  for (const [, name, value] of data.url.matchAll(/[?&]([^=&]+)=([^&]*)/g)) found[name] = value;
  for (const line of setCookies) {
    const pair = line.split(";")[0];
    const at = pair.indexOf("=");
    found[pair.slice(0, at).trim()] = pair.slice(at + 1);
  }
  return Object.fromEntries(SESSION_COOKIES.map((name) => [name, found[name]]));
}
export function known(id) {
  if (state.challenge?.id !== id) fail("challenge_expired");
  return state.challenge;
}
