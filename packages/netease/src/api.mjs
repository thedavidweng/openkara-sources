// SPDX-License-Identifier: AGPL-3.0-only
// Requests to NetEase: operations of the NetEase API modules at
// @neteasecloudmusicapienhanced/api 4.41.1 (module/*.js, util/createOption.js,
// util/request.js), in the eapi request shape Kumone uses (LGPL-3.0, behavioral
// reference only; see SOURCES.md). All go through eapi on the interface host,
// except song_url, which goes through weapi on the web host because NetEase
// answers its eapi form with risk-control code -460.

import { fail, query, session } from "openkara-source-kit";
import { eapi, randomKey16, weapi } from "./crypto.mjs";

const DOMAIN = "https://music.163.com";
const EAPI_DOMAIN = "https://interfacepc.music.163.com";
const UA_API_IPHONE = "NeteaseMusic 9.0.90/5038 (iPhone; iOS 16.2; zh_CN)";
// 4.41.1 userAgentMap pc row, the agent its weapi branch sends.
const UA_WEB =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Edg/124.0.0.0";

// OpenKara ADR 0035: one China Client Address per run, sent with every call.
const between = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const chinaClientAddress = `116.${between(25, 94)}.${between(1, 255)}.${between(1, 255)}`;

// NMTID is issued by the server; like Kumone, remember it for the eapi header
// for the rest of the run. The host cookie jar carries it as a cookie.
let nmtid;

// Made once and kept in the package's storage. Not a credential.
function deviceId() {
  const stored = openkara.storage.get("device-id");
  if (stored) return stored;
  const made = openkara.encoding.hexEncode(openkara.crypto.randomBytes(26)).toUpperCase();
  openkara.storage.set("device-id", made);
  return made;
}

const cookies = (fields) =>
  Object.entries(fields)
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
    .join("; ");

// 4.41.1 util/request.js weapi branch: csrf_token in the payload, session
// cookies in the header.
function weapiRequest(uri, data, { MUSIC_U, __csrf }) {
  return {
    url: `${DOMAIN}/weapi/${uri.slice(5)}`,
    headers: { "User-Agent": UA_WEB, Cookie: cookies({ MUSIC_U, __csrf, NMTID: nmtid }) },
    body: weapi({ ...data, csrf_token: __csrf }, randomKey16()),
  };
}

// Kumone MusicClient.eapi header fields over the 4.41.1 osMap pc row. With
// `e_r: false` NetEase answers in plain JSON.
function eapiRequest(uri, data, credentials) {
  const now = Date.now();
  const header = {
    osver: "Microsoft-Windows-10-Professional-build-19045-64bit",
    deviceId: deviceId(),
    os: "pc",
    appver: "3.1.17.204416",
    versioncode: "140",
    mobilename: "",
    buildver: String(now).slice(0, 10),
    resolution: "1920x1080",
    channel: "netease",
    requestId: `${now}_${String(between(0, 999)).padStart(4, "0")}`,
    __csrf: credentials?.__csrf ?? "",
    MUSIC_U: credentials?.MUSIC_U,
    NMTID: nmtid,
  };
  return {
    url: `${EAPI_DOMAIN}/eapi/${uri.slice(5)}`,
    headers: { "User-Agent": UA_API_IPHONE, Cookie: cookies(header) },
    body: eapi(uri, { ...data, header, e_r: false }),
  };
}

const OPERATIONS = {
  user_account: { uri: "/api/nuser/account/get", data: () => ({}) },
  user_playlist: { uri: "/api/user/playlist", data: ({ uid, limit, offset }) => ({ uid, limit, offset, includeVideo: true }) },
  song_detail: { uri: "/api/v3/song/detail", data: ({ ids }) => ({ c: `[${ids.map((id) => `{"id":${id}}`).join(",")}]` }) },
  likelist: { uri: "/api/song/like/get", data: ({ uid }) => ({ uid }) },
  playlist_detail: { uri: "/api/v6/playlist/detail", data: ({ id }) => ({ id, n: 100000, s: 8 }) },
  cloudsearch: { uri: "/api/cloudsearch/pc", data: ({ keywords, limit, offset }) => ({ s: keywords, type: 1, limit, offset, total: true }) },
  // Kumone songURL: playback URL by quality level.
  song_url: { build: weapiRequest, uri: "/api/song/enhance/player/url/v1", data: ({ id, level }) => ({ ids: `[${id}]`, level, encodeType: "flac" }) },
  // Kumone songDownloadURL: download eligibility is resolved separately.
  song_download_url: { uri: "/api/song/enhance/download/url/v1", data: ({ id, level }) => ({ id, level }) },
  // Line (lrc) and word-timed (yrc) lyrics; anonymous access works.
  song_lyric: { uri: "/api/song/lyric/v1", data: ({ id }) => ({ id, cp: false, tv: 0, lv: 0, rv: 0, kv: 0, yv: 0, ytv: 0, yrv: 0 }) },
};

function check(body) {
  const code = Number(body.code);
  if (code === 200) return body;
  if (code === 301) fail("session_expired", "NetEase rejected the saved sign-in. Sign in again.");
  if (code === 404) fail("not_found", "NetEase could not find that item.");
  if (code === 502) fail("network", "NetEase request failed");
  // -460 is NetEase's risk control: 检测到您的网络环境存在风险，请稍后再试.
  if ([405, 429, -460].includes(code)) fail("rate_limited", "NetEase is limiting requests. Try again shortly.");
  fail("internal", `NetEase rejected the request (code ${body.code})`);
}

export async function call(operation, input, credentials = session.credentials) {
  const { build = eapiRequest, uri, data } = OPERATIONS[operation];
  const { url, headers, body } = build(uri, data(input), credentials);
  const answer = await openkara.request({
    url,
    method: "POST",
    headers: {
      Referer: DOMAIN,
      "X-Real-IP": chinaClientAddress,
      "X-Forwarded-For": chinaClientAddress,
      "Content-Type": "application/x-www-form-urlencoded",
      ...headers,
    },
    body: query(body),
  });
  if (answer.status >= 500) fail("network", `HTTP ${answer.status}`);
  const issued = answer.setCookies.map((line) => /^NMTID=([^;]+)/.exec(line)?.[1]).find(Boolean);
  if (issued) nmtid = issued;
  return check(JSON.parse(answer.body));
}
