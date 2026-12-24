// SPDX-License-Identifier: AGPL-3.0-only
// The requests that the player on www.kugou.com makes, signed the way its
// scripts sign them.

import { fail, query, request, session } from "openkara-source-kit";

const SALT = "NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt";
const APP_ID = 1014;
const CLIENT_VERSION = 20000;
export const REFERER = "https://www.kugou.com/";
const HEADERS = {
  referer: REFERER,
  "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36",
};
const NOT_ALLOWED = 30020; // the player's answer to a visitor or an expired sign-in
// Any published song tells whether the player accepts the sign-in.
const PROBE_SONG = "j410q60";

const md5 = (text) => openkara.encoding.hexEncode(openkara.crypto.digest("md5", text));
const visitor = { mid: openkara.encoding.hexEncode(openkara.crypto.randomBytes(16)), dfid: "-", token: "", userid: "0" };

// The KuGoo cookie is itself a query string; NickName is escape()d in it.
function listener({ KuGoo, kg_mid: mid, kg_dfid: dfid }) {
  const fields = Object.fromEntries(KuGoo.split("&").map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]));
  const name = (fields.NickName ?? "").replace(/%u([0-9a-f]{4})|%([0-9a-f]{2})/gi, (_, wide, byte) => String.fromCharCode(parseInt(wide ?? byte, 16)));
  return { mid, dfid, userid: fields.KugooID, token: fields.t, name: name.trim() };
}

const current = () => (session.credentials ? listener(session.credentials) : visitor);

function signed(url, params, { body, headers, device: { mid, dfid } = current() } = {}) {
  const all = {
    srcappid: 2919, clientver: CLIENT_VERSION, clienttime: Date.now(),
    mid, uuid: mid, dfid, appid: APP_ID, platid: 4, ...params,
  };
  const text = body ? JSON.stringify(body) : "";
  const joined = Object.keys(all).sort().map((key) => `${key}=${all[key]}`).join("");
  all.signature = md5(SALT + joined + text + SALT);
  const post = body && { method: "POST", body: text };
  return request(`${url}?${query(all)}`, { ...post, headers: { ...HEADERS, ...(post && { "content-type": "application/json" }), ...headers } });
}

function accepted(body) {
  if (body.status !== 1) fail("internal", `KuGou rejected the request (code ${body.err_code ?? body.error_code})`);
  return body.data;
}

export async function searchSongs(keyword, page, pagesize) {
  const params = {
    keyword, page, pagesize, platform: "WebFilter", filter: 10, bitrate: 0, isfuzzy: 0,
    inputtype: 0, iscorrection: 1, privilege_filter: 0, userid: 0, token: "",
  };
  return accepted(await signed("https://complexsearch.kugou.com/v2/search/song", params));
}

export async function playerSong(encodedId, device = current()) {
  const params = { encode_album_audio_id: encodedId, token: device.token, userid: device.userid };
  const body = await signed("https://wwwapi.kugou.com/play/songinfo", params, { device });
  if (body.err_code === NOT_ALLOWED) fail("session_expired", "KuGou did not confirm the sign-in. Sign in again.");
  return accepted(body);
}

export async function songDetails(songs) {
  const resource = songs.map(({ hash, mix }) => ({ type: "audio", page_id: 0, hash, album_audio_id: mix }));
  return accepted(
    await signed("https://gateway.kugou.com/v2/get_res_privilege/lite", {}, {
      headers: { "x-router": "media.store.kugou.com" },
      body: { appid: APP_ID, area_code: 1, behavior: "play", clientver: CLIENT_VERSION, relate: 0, support_verify: 1, resource, qualities: ["128"] },
    }),
  );
}

export const lyricsApi = (path, params) =>
  request(`https://lyrics.kugou.com/${path}?${query({ ver: 1, client: "pc", ...params })}`, { headers: HEADERS });

export async function verify({ KuGoo, kg_mid, kg_dfid }) {
  const credentials = { KuGoo, kg_mid, kg_dfid };
  const device = listener(credentials);
  await playerSong(PROBE_SONG, device);
  const { userid, name } = device;
  return { account: { id: userid, display_name: name || `KuGou ${userid}` }, credentials };
}
