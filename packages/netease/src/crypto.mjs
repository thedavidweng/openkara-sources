// SPDX-License-Identifier: AGPL-3.0-only
// The weapi and eapi wire of @neteasecloudmusicapienhanced/api 4.41.1
// (util/crypto.js, sha256 45bdb719176d66d864f876da3d7436eab5d99a37f031d1f6fd5025b4191c577c;
// see SOURCES.md). weapi: double AES-128-CBC, base64 params, and the reversed
// 16-char key under raw RSA. eapi: the MD5 of the joined message, then
// AES-128-ECB of the joined text as uppercase hex.

const { aesEncrypt, digest, randomBytes, rsaPublic } = openkara.crypto;
const { base64Encode, hexEncode } = openkara.encoding;

const BASE62 = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const PRESET_KEY = "0CoJUm6Qyw8W8jud";
const IV = "0102030405060708";
const EAPI_KEY = "e82ckenh8dichen8";
const WEAPI_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDgtQn2JZ34ZC28NWYpAUd98iZ37BUrX/aKzmFbt7clFSs6sXqHauqKWqdtLkF2KexO40H1YTX8z2lSgBBOAxLsvaklV8k4cBFK9snQXE9/DDaFt6Rr7iVZMldczhC0JNgTz+SHXT6CBHuX3e9SdB1Ua44oncaTWz7OBGLbCiK45wIDAQAB
-----END PUBLIC KEY-----`;

export const randomKey16 = () => Array.from(randomBytes(16), (byte) => BASE62[byte % 62]).join("");

const cbc = (key, text) => base64Encode(aesEncrypt({ mode: "cbc", key, iv: IV }, text));

export const weapi = (data, key) => ({
  params: cbc(key, cbc(PRESET_KEY, JSON.stringify(data))),
  encSecKey: hexEncode(rsaPublic({ pem: WEAPI_PUBLIC_KEY }, [...key].reverse().join(""))),
});

export function eapi(uri, data) {
  const json = JSON.stringify(data);
  const sum = hexEncode(digest("md5", `nobody${uri}use${json}md5forencrypt`));
  return { params: hexEncode(aesEncrypt({ mode: "ecb", key: EAPI_KEY }, `${uri}-36cd479b6b5-${json}-36cd479b6b5-${sum}`)).toUpperCase() };
}
