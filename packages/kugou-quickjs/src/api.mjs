// SPDX-License-Identifier: AGPL-3.0-only
// Session state and signed networking for the KuGou source. Requests are the
// ones the player on www.kugou.com makes, signed the way its scripts sign them.

const SALT = "NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt";
const APP_ID = 1014;
const CLIENT_VERSION = 20000;
export const REFERER = "https://www.kugou.com/";
export const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36";
const COOKIE_VALUE = /^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]{1,4096}$/;
export const NOT_ALLOWED = 30020; // the player's answer to a visitor or an expired sign-in
// Any published song tells whether the player accepts the sign-in.
const PROBE_SONG = "j410q60";

const md5 = (text) => openkara.encoding.hexEncode(openkara.crypto.digest("md5", text));
const visitor = () => ({ mid: openkara.encoding.hexEncode(openkara.crypto.randomBytes(16)), dfid: "-", token: "", userid: "0" });

export const state = { device: visitor(), session: { state: "signed_out", account: null }, challenge: null };

export function fail(code, message) {
  const error = new Error(message || code.replaceAll("_", " "));
  error.code = code;
  throw error;
}

export function reset(next) {
  state.device = visitor();
  state.session = { state: next, account: null };
  state.challenge = null;
}

export async function request(url, options = {}) {
  const res = await openkara.request({
    responseType: "json",
    ...options,
    url,
    headers: { referer: REFERER, "user-agent": UA, ...options.headers },
  });
  if (res.status === 429) fail("rate_limited");
  if (res.status !== 200) fail("network");
  return res.body;
}

const query = (params) => Object.entries(params).map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join("&");

export function signed(url, params, { body, headers, device = state.device } = {}) {
  const all = {
    srcappid: 2919, clientver: CLIENT_VERSION, clienttime: Date.now(),
    mid: device.mid, uuid: device.mid, dfid: device.dfid, appid: APP_ID, platid: 4, ...params,
  };
  const text = body ? JSON.stringify(body) : "";
  const joined = Object.keys(all).sort().map((key) => `${key}=${all[key]}`).join("");
  all.signature = md5(SALT + joined + text + SALT);
  return request(`${url}?${query(all)}`, body && { method: "POST", body: text, headers: { "content-type": "application/json", ...headers } });
}

export const songInfo = (encodedId, device = state.device) =>
  signed("https://wwwapi.kugou.com/play/songinfo", { encode_album_audio_id: encodedId, token: device.token, userid: device.userid }, { device });

export function resourceRights(resource) {
  return signed(
    "https://gateway.kugou.com/v2/get_res_privilege/lite",
    {},
    {
      headers: { "x-router": "media.store.kugou.com" },
      body: { appid: APP_ID, area_code: 1, behavior: "play", clientver: CLIENT_VERSION, relate: 0, support_verify: 1, resource, qualities: ["128"] },
    },
  );
}

export const lyricsApi = (path, params) => request(`https://lyrics.kugou.com/${path}?${query({ ver: 1, client: "pc", ...params })}`);

// The KuGoo cookie is itself a query string; NickName is escape()d in it.
function accountCookie(cookie) {
  const fields = Object.fromEntries(cookie.split("&").map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]));
  const name = (fields.NickName ?? "").replace(/%u([0-9a-f]{4})|%([0-9a-f]{2})/gi, (_, wide, byte) => String.fromCharCode(parseInt(wide ?? byte, 16)));
  return { userid: fields.KugooID, token: fields.t, name: name.trim() };
}

export const credentialsOf = ({ KuGoo, kg_mid, kg_dfid }) => ({ KuGoo, kg_mid, kg_dfid });

export async function verify(credentials) {
  const { KuGoo, kg_mid: mid, kg_dfid: dfid } = credentials;
  if (![KuGoo, mid, dfid].every((value) => typeof value === "string" && COOKIE_VALUE.test(value))) fail("session_expired");
  const { userid, token, name } = accountCookie(KuGoo);
  if (!/^[1-9][0-9]{0,19}$/.test(userid) || !token) fail("session_expired");
  const device = { mid, dfid, token, userid };
  const body = await songInfo(PROBE_SONG, device);
  if (body.err_code === NOT_ALLOWED) fail("session_expired", "KuGou did not confirm the sign-in. Sign in again.");
  if (body.status !== 1) fail("internal", `KuGou rejected the request (code ${body.err_code})`);
  state.device = device;
  state.session = { state: "signed_in", account: { id: userid, display_name: name || `KuGou ${userid}` } };
  return state.session;
}
