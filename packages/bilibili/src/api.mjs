// SPDX-License-Identifier: AGPL-3.0-only
// Requests to Bilibili with the listener's cookies, and the QR sign-in.

import { fail, session } from "openkara-source-kit";

export const API = "https://api.bilibili.com";
const PASSPORT = "https://passport.bilibili.com/x/passport-login/web/qrcode";
export const REFERER = "https://www.bilibili.com/";
export const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36";
const SESSION_COOKIES = ["SESSDATA", "bili_jct", "DedeUserID", "DedeUserID__ckMd5"];
const NOT_SIGNED_IN = -101;
const RATE_CODES = [-352, -412, -799];

let visiting;
// Bilibili turns away anonymous API calls that carry no buvid3; the host's
// cookie jar keeps the one the front page sets.
const visit = () =>
  (visiting ??= openkara.request({ url: REFERER, method: "HEAD", headers: { "user-agent": UA } }).catch((error) => {
    visiting = undefined;
    throw error;
  }));

export async function get(url, credentials = session.credentials) {
  await visit();
  const headers = { referer: REFERER, "user-agent": UA };
  if (credentials) headers.cookie = SESSION_COOKIES.map((name) => `${name}=${credentials[name]}`).join("; ");
  const { status, body, setCookies } = await openkara.request({ url, headers });
  if (status === 412 || status === 429) fail("rate_limited");
  if (status !== 200) fail("network", `HTTP ${status}`);
  return { ...JSON.parse(body), setCookies };
}

export function check({ code, data }) {
  if (code === 0) return data;
  if (code === NOT_SIGNED_IN) fail(session.state === "signed_in" ? "session_expired" : "authentication_required");
  if (RATE_CODES.includes(code)) fail("rate_limited");
  fail("internal", `Bilibili rejected the request (code ${code})`);
}

// The confirmed scan hands out the session cookies in the Set-Cookie headers
// and in the query of the URL it answers; values stay percent-encoded.
function scanCredentials(url, setCookies) {
  const found = {};
  for (const [, name, value] of url.matchAll(/[?&]([^=&]+)=([^&]*)/g)) found[name] = value;
  for (const line of setCookies) {
    const [, name, value] = /^\s*([^=]+)=([^;]*)/.exec(line);
    found[name] = value;
  }
  return Object.fromEntries(SESSION_COOKIES.map((name) => [name, found[name]]));
}

export const signIn = {
  async start() {
    const { qrcode_key, url } = check(await get(`${PASSPORT}/generate`));
    return {
      presentation: { kind: "qr", content: url, text: "Scan the QR code with the Bilibili app, then confirm the sign-in on your phone." },
      expires_in_ms: 180 * 1000,
      state: qrcode_key,
    };
  },
  async poll(key) {
    const answer = await get(`${PASSPORT}/poll?qrcode_key=${encodeURIComponent(key)}`);
    const { code, url } = check(answer);
    if (code === 86101 || code === 86090) return "pending"; // not scanned yet, not confirmed yet
    if (code === 86038) return "expired";
    if (code !== 0) fail("internal", `Bilibili sign-in answered code ${code}`);
    return scanCredentials(url, answer.setCookies);
  },
  async verify(credentials) {
    const answer = await get(`${API}/x/web-interface/nav`, credentials);
    if (answer.code === NOT_SIGNED_IN) fail("session_expired", "Bilibili did not confirm the sign-in. Sign in again.");
    const { mid, uname } = check(answer);
    return { account: { id: String(mid), display_name: uname } };
  },
  // Signing out empties the host's cookie jar.
  reset() {
    visiting = undefined;
  },
};
