// SPDX-License-Identifier: AGPL-3.0-only
// Requests to QQ Music with the listener's cookies.

import { fail, request, session } from "openkara-source-kit";

export const REFERER = "https://y.qq.com/";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36";
const UIN = /^o?0*([1-9][0-9]{0,19})$/;

// QQ Music's hash of the login key, sent as g_tk; 5381 when signed out.
function tokenOf(credentials) {
  let n = 5381;
  for (const char of credentials?.qm_keyst ?? "") n += (n << 5) + char.charCodeAt(0);
  return n & 0x7fffffff;
}
export const token = () => tokenOf(session.credentials);

const loginType = (key) => (key.startsWith("W_X") ? 1 : 2); // WeChat or QQ

function cookieOf({ uin, qm_keyst: key }) {
  return `uin=${uin}; qm_keyst=${key}; qqmusic_key=${key}; tmeLoginType=${loginType(key)}`;
}

// Search reads the sign-in from the request, not from the cookies.
export function searchComm() {
  if (!session.credentials) return { ct: 11, cv: 0, uin: "0" };
  const { id } = session.account;
  const key = session.credentials.qm_keyst;
  return { ct: 11, cv: 0, uin: id, qq: id, authst: key, tmeLoginType: loginType(key) };
}

export function call(url, { body, credentials = session.credentials } = {}) {
  const headers = { referer: REFERER, "user-agent": UA };
  if (credentials) headers.cookie = cookieOf(credentials);
  if (!body) return request(url, { headers });
  return request(url, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) });
}

export async function musicu(data) {
  const body = await call(`https://u.y.qq.com/cgi-bin/musicu.fcg?format=json&g_tk=${token()}`, { body: data });
  if (body.code !== 0) fail("internal", `QQ Music rejected the request (code ${body.code})`);
  return body;
}

// WeChat accounts can carry a nickname made only of invisible characters.
const visible = (text) => /[^\p{Cc}\p{Cf}\p{Z}]/u.test(text);

// A QQ sign-in names the account cookie `uin`; a WeChat sign-in names it `wxuin`.
export async function verify({ uin, wxuin, qm_keyst }) {
  const credentials = { uin: uin ?? wxuin, qm_keyst };
  const id = UIN.exec(credentials.uin)?.[1];
  if (!id) fail("session_expired");
  const body = await call(
    "https://c6.y.qq.com/rsc/fcgi-bin/fcg_get_profile_homepage.fcg?cv=4747474&ct=24&format=json" +
      `&inCharset=utf-8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0&uin=${id}` +
      `&g_tk_new_20200303=${tokenOf(credentials)}&g_tk=725250446&cid=205360838&userid=${id}&reqfrom=1&reqtype=0` +
      `&hostUin=0&loginUin=${id}`,
    { credentials },
  );
  const creator = body.data?.creator; // a rejected key answers code 1000 with empty data
  if (!creator) fail("session_expired", "QQ Music did not confirm the sign-in. Sign in again.");
  return { account: { id, display_name: visible(creator.nick) ? creator.nick.trim() : `QQ ${id}` }, credentials };
}
