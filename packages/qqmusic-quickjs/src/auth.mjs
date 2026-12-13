// SPDX-License-Identifier: AGPL-3.0-only
// Session state, signed networking and credential handling for the QQ Music source.

import { COOKIE_VALUE, UIN, fail, hash33 } from "./format.mjs";

export const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36";
export const REFERER = "https://y.qq.com/";
const MUSICU = "https://u.y.qq.com/cgi-bin/musicu.fcg?format=json";
export const CHALLENGE_TTL_MS = 10 * 60 * 1000;

export const guid = String(1e9 + (openkara.crypto.randomBytes(4).reduce((n, b) => n * 256 + b, 0) % 9e9));

export const state = {
  cookie: "",
  gtk: 5381,
  uin: "",
  session: { state: "signed_out", account: null },
  challenge: null,
};

export function reset(next) {
  state.cookie = "";
  state.gtk = 5381;
  state.uin = "";
  state.session = { state: next, account: null };
  state.challenge = null;
}
export function requireSession() {
  if (state.session.state === "signed_in") return;
  fail(state.session.state === "expired" ? "session_expired" : "authentication_required");
}

export async function call(url, { method = "GET", body, cookie: header = state.cookie } = {}) {
  const headers = { referer: REFERER, "user-agent": UA };
  if (header) headers.cookie = header;
  if (body) headers["content-type"] = "application/json";
  const res = await openkara.request({
    url,
    method,
    headers,
    body: body && JSON.stringify(body),
    responseType: "json",
  });
  if (res.status === 429) fail("rate_limited");
  if (res.status !== 200) fail("network");
  return res.body;
}
export async function musicu(data) {
  const body = await call(`${MUSICU}&g_tk=${state.gtk}`, { method: "POST", body: data });
  if (body.code !== 0) fail("internal", `QQ Music rejected the request (code ${body.code})`);
  return body;
}

// A QQ sign-in names the account cookie `uin`; a WeChat sign-in names it `wxuin`.
export function account({ uin, wxuin, qm_keyst: key }) {
  return { uin: uin ?? wxuin, qm_keyst: key };
}

// WeChat accounts can carry a nickname made only of invisible characters.
const visible = (text) => typeof text === "string" && /[^\p{Cc}\p{Cf}\p{Z}]/u.test(text);

export async function verify(credentials) {
  const { uin: rawUin, qm_keyst: key } = account(credentials);
  if (!UIN.test(rawUin) || !COOKIE_VALUE.test(key)) fail("session_expired");
  const id = rawUin.replace(/^o?0*/, "");
  const loginType = key.startsWith("W_X") ? 1 : 2;
  const header = `uin=${rawUin}; qm_keyst=${key}; qqmusic_key=${key}; tmeLoginType=${loginType}`;
  const tk = hash33(key);
  const body = await call(
    "https://c6.y.qq.com/rsc/fcgi-bin/fcg_get_profile_homepage.fcg?cv=4747474&ct=24&format=json" +
      `&inCharset=utf-8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0&uin=${id}` +
      `&g_tk_new_20200303=${tk}&g_tk=725250446&cid=205360838&userid=${id}&reqfrom=1&reqtype=0` +
      `&hostUin=0&loginUin=${id}`,
    { cookie: header },
  );
  const creator = body.data?.creator; // a rejected key answers code 1000 with empty data
  if (!creator) fail("session_expired", "QQ Music did not confirm the sign-in. Sign in again.");
  state.cookie = header;
  state.gtk = tk;
  state.uin = id;
  state.session = {
    state: "signed_in",
    account: { id, display_name: visible(creator.nick) ? creator.nick.trim() : `QQ ${id}` },
  };
  return state.session;
}
