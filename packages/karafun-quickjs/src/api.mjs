// SPDX-License-Identifier: AGPL-3.0-only
import { parseXml, child, descendants, textOf } from "./xml.mjs";
import { fail } from "./errors.mjs";

const API = "https://api.karafun.com";
// Public WEB_PREMIUM client identity, not an account credential.
const CLIENT = {
  client: "7",
  client_version: "3.14.2.160",
  protocol: "1",
  key: "zS@nfy_j",
};
const KNOWN_ERRORS = {
  INVALID_SESSION: "session_expired",
  INVALID_LOGIN: "authentication_required",
  INVALID_PASSWORD: "authentication_required",
  AUTHENTICATION_FAILED: "authentication_required",
  MISSING_DEVICE: "authentication_required",
  SONG_NOT_FOUND: "not_found",
  NO_PLAY_RIGHTS: "no_play_rights",
  TOO_MANY_CONNECTIONS: "busy",
  CONCURRENT_SESSION: "busy",
};
const encode = (value) => {
  let text;
  try {
    text = encodeURIComponent(String(value));
  } catch (error) {
    if (error instanceof URIError) fail("invalid_request");
    throw error;
  }
  return text.replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
};
export function encodeQuery(params) {
  const entries = Object.entries(params).filter(
    ([key, value]) => key !== "sk" && value !== undefined && value !== null,
  );
  if (params.sk) entries.push(["sk", params.sk]);
  return entries
    .map(([key, value]) => `${encode(key)}=${encode(value)}`)
    .join("&");
}

export async function request(
  host,
  path,
  params = {},
  { sk = "", form, now = Date.now() } = {},
) {
  if (!/^\/[a-z]+\/[a-z]+$/.test(path)) fail("invalid_request");
  const url = `${API}${path}?${encodeQuery({ ...CLIENT, ...params, sk })}`;
  const body = form ? encodeQuery(form) : "";
  const timestamp = String(Math.floor(now / 1000));
  const signature = host.encoding
    .hexEncode(
      host.crypto.digest(
        "sha256",
        host.encoding.utf8Encode(
          ["kfun-v1.5", url, body, timestamp, sk].filter(Boolean).join("|"),
        ),
      ),
    )
    .toLowerCase();
  const headers = {
    "X-Request-Timestamp": timestamp,
    "X-Request-Signature": signature,
  };
  if (form)
    headers["Content-Type"] = "application/x-www-form-urlencoded;charset=UTF-8";
  let response;
  try {
    response = await host.request({
      url,
      method: form ? "POST" : "GET",
      headers,
      ...(form ? { body } : {}),
    });
  } catch {
    fail("network", "KaraFun request failed.");
  }
  if (response.status === 429)
    fail("rate_limited", "KaraFun is limiting requests.");
  if (typeof response.status !== "number" || response.status < 200 || response.status > 299)
    fail("network", "KaraFun request failed.");
  const xml = parseXml(response.body);
  if (xml.name !== "response")
    fail("invalid_response", "KaraFun returned an invalid response.");
  if (xml.attributes.status === "Error") {
    const upstream = textOf(child(xml, "error")).trim();
    const restart =
      child(xml, "error")?.attributes.action === "restart" &&
      upstream !== "MISSING_DEVICE";
    const code = restart
      ? "session_expired"
      : Object.hasOwn(KNOWN_ERRORS, upstream)
        ? KNOWN_ERRORS[upstream]
        : path === "/session/open"
          ? "authentication_required"
          : "source_unavailable";
    const error = new Error(
      code === "session_expired"
        ? "KaraFun session expired. Sign in again."
        : "KaraFun rejected the request.",
    );
    error.code = code;
    // Do not retain server messages, signed URLs, credentials or arbitrary error text.
    Object.defineProperty(error, "upstreamCode", {
      value: Object.hasOwn(KNOWN_ERRORS, upstream) ? upstream : null,
    });
    Object.defineProperty(error, "restart", { value: restart });
    if (upstream === "MISSING_DEVICE")
      Object.defineProperty(error, "devices", {
        value: descendants(xml, "device").map((device) => device.attributes.id),
      });
    throw error;
  }
  if (xml.attributes.status !== "OK")
    fail("invalid_response", "KaraFun returned an invalid response.");
  return xml;
}
