// SPDX-License-Identifier: MIT
// The part of the kit that is bundled into a source. It answers the protocol
// methods every source has to answer the same way (describe, the session and
// the sign-in), so a source holds only what is particular to its service.

let manifest;
let epoch = 0; // changes with the session, so late replies can tell

/** Who is signed in. `credentials` are the ones the host keeps in the keychain. */
export const session = { state: "signed_out", account: null, offline: null, credentials: null };

/**
 * What the host running this source offers, from the describe handshake:
 * `capabilities` lists core capabilities and registered native media backends
 * as "native_media:<backend>". Sources that can fall back should check before
 * returning native media or calling optional methods.
 */
export const host = { capabilities: [], minor: 0 };

/** Whether the host supports a capability such as "native_media:apple". */
export function hostSupports(capability) {
  return host.capabilities.includes(capability);
}

/** Ends the call with a protocol error code. The message only reaches the log. */
export function fail(code, message = code.replaceAll("_", " ")) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function requireSession() {
  if (session.state === "signed_in") return;
  fail(session.state === "expired" ? "session_expired" : "authentication_required");
}

const publicSession = () => ({ state: session.state, account: session.account, offline: session.offline });

function describe(params) {
  const majors = params?.protocol_majors;
  if (majors && !majors.includes(2)) fail("incompatible_plugin");
  host.capabilities = Array.isArray(params?.host_capabilities) ? params.host_capabilities.filter((c) => typeof c === "string") : [];
  host.minor = typeof params?.protocol_minor === "number" ? params.protocol_minor : 0;
  const { protocol, package_id, source_id, version, name, description, capabilities, authentication, requires_authentication } = manifest;
  return {
    protocol: { major: 2, minor: protocol.minor },
    package_id,
    source_id,
    package_version: version,
    name,
    description,
    capabilities,
    authentication,
    requires_authentication,
    session: publicSession(),
  };
}

// What the protocol says about the params, checked once for every source.
const checks = {
  search(params) {
    if (!params.query?.trim()) fail("invalid_request");
    return params;
  },
  "tracks.get": (params) => ({ ...params, track_ids: [...new Set(params.track_ids)] }),
  "media.resolve"(params) {
    if (!manifest.capabilities.includes(params.purpose)) fail("unsupported_operation");
    return params;
  },
};

function signInMethods({ start, poll, verify }, changeSession) {
  let challenge = null;

  function known(id) {
    if (challenge?.id !== id) fail("challenge_expired");
    if (challenge.state === "pending" && Date.now() >= challenge.expires) challenge.state = "expired";
    return challenge;
  }
  async function accept(credentials) {
    const started = epoch;
    const verified = await verify(credentials);
    if (epoch !== started) fail("cancelled");
    changeSession("signed_in", { credentials, ...verified });
  }

  const methods = {
    async "session.restore"({ credentials }) {
      try {
        await accept(credentials);
      } catch (error) {
        if (error.code === "session_expired") changeSession("expired");
        throw error;
      }
      return publicSession();
    },
    async "auth.start"() {
      const { presentation, expires_in_ms, poll_after_ms, state } = start
        ? { poll_after_ms: 2000, ...(await start()) }
        : { presentation: { kind: "web" }, expires_in_ms: 10 * 60 * 1000 };
      const id = openkara.encoding.hexEncode(openkara.crypto.randomBytes(16));
      challenge = { id, expires: Date.now() + expires_in_ms, state: "pending", poll_after_ms, data: state };
      return { challenge: id, expires_at: new Date(challenge.expires).toISOString(), poll_after_ms, presentation };
    },
    async "auth.cancel"({ challenge: id }) {
      const current = known(id);
      if (current.state === "pending") current.state = "cancelled";
      return { state: "cancelled" };
    },
    async "auth.sign_out"() {
      challenge = null;
      changeSession("signed_out");
      return publicSession();
    },
  };

  if (manifest.authentication.flow === "web") {
    methods["auth.complete"] = async ({ challenge: id, credentials }) => {
      const current = known(id);
      if (current.state !== "pending") fail("challenge_expired");
      await accept(credentials);
      current.state = "complete";
      return { session: publicSession(), credentials: session.credentials };
    };
  } else {
    methods["auth.poll"] = async ({ challenge: id }) => {
      const current = known(id);
      if (current.state !== "pending") return { state: current.state };
      if (current.polling) fail("busy");
      current.polling = true;
      try {
        const answer = await poll(current.data);
        if (challenge !== current || current.state === "cancelled") return { state: "cancelled" };
        if (answer === "pending") return { state: "pending", poll_after_ms: current.poll_after_ms };
        if (answer === "expired") return { state: (current.state = "expired") };
        await accept(answer);
        current.state = "complete";
        return { state: "complete", session: publicSession(), credentials: session.credentials };
      } finally {
        current.polling = false;
      }
    };
  }
  return methods;
}

/**
 * Turns a manifest and the source's own methods into the object OpenKara calls.
 * See index.d.ts for every method.
 */
export function defineSource(declared, { signIn, ...methods }) {
  manifest = declared;
  const changeSession = (state, { account = null, offline = null, credentials = null } = {}) => {
    epoch += 1;
    Object.assign(session, { state, account, offline, credentials });
    signIn?.reset?.();
  };
  const source = { describe };
  for (const [name, method] of Object.entries(methods)) {
    source[name] = async (params) => {
      const checked = checks[name] ? checks[name](params) : params;
      if (manifest.requires_authentication.includes(name)) requireSession();
      const started = epoch;
      try {
        return await method({ ...checked, cursor: params.cursor ?? null });
      } catch (error) {
        if (error.code === "session_expired" && session.state === "signed_in" && started === epoch) changeSession("expired");
        throw error;
      }
    };
  }
  return signIn ? Object.assign(source, signInMethods(signIn, changeSession)) : source;
}

/** Fetches a URL. Anything but a 2xx answer ends the call: 429 as `rate_limited`, the rest as `network`. */
export async function request(url, { responseType = "json", ...options } = {}) {
  // Parsed here, after the status check: an error page is seldom JSON.
  const res = await openkara.request({ ...options, url, responseType: responseType === "json" ? "text" : responseType });
  if (res.status === 429) fail("rate_limited");
  if (res.status < 200 || res.status > 299) fail("network", `HTTP ${res.status}`);
  return responseType === "json" ? JSON.parse(res.body) : res.body;
}

/** `{a: 1, b: "x y"}` as `a=1&b=x%20y`. */
export const query = (params) =>
  Object.entries(params)
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join("&");

const https = (url) => url.replace(/^(http:)?\/\//, "https://");
const originOf = (url) => /^https:\/\/[^/?#]+/.exec(url)?.[0];

/** Artwork at a URL, or null without one or when its host is not in `resource_origins`. */
export function artwork(url) {
  const secure = url && https(url);
  return secure && manifest.resource_origins.includes(originOf(secure)) ? { url: secure, headers: {}, expires_at: null } : null;
}

/** Those of the service's audio URLs that OpenKara may open, that is, whose host is in `media_origins`. */
export const mediaUrls = (urls) => urls.filter(Boolean).map(https).filter((url) => manifest.media_origins.includes(originOf(url)));

/** The answer of `media.resolve` for a track that cannot be played in full. */
export const refuse = (reason, message) => ({ kind: "refusal", refusal: { reason, message } });

/** The page or offset in a cursor that is a plain number; `first` for the first page. */
export function numberFrom(cursor, first) {
  if (cursor === null) return first;
  if (!/^[0-9]{1,9}$/.test(cursor)) fail("invalid_cursor");
  return Number(cursor);
}

// "词：…", "制作人 Produced by：…" and the like. A singer's name before a colon belongs to the song.
const CREDIT =
  /^(?=[^：:]{1,60}[：:])[^：:]*(?:词|曲|编|制作|监制|录音|录制|混音|母带|和声|和音|合声|伴唱|演唱|原唱|翻唱|歌手|吉他|贝斯|鼓|琴|键盘|弦|笛|箫|琵琶|二胡|萨克斯|乐|出品|发行|企划|策划|统筹|推广|设计|总监|工程|版权|\b(?:OP|SP|PGM)\b|by\b|lyric|compos|arrang|produc|mix|master|vocal|guitar|bass|drum|keyboard|piano|string|record|engineer|studio|publish|music)/i;

/**
 * Drops empty lines and the opening lines that name the song and its makers,
 * which Chinese services time like lyrics. A line has `words`, as for
 * `wordLyrics`, or `text`.
 */
export function withoutCredits(lines) {
  const sung = lines
    .map((line) => ({ line, text: line.text ?? line.words.map((word) => word.text).join("") }))
    .filter(({ text }) => text.trim());
  const isCredit = (n) => n < sung.length && CREDIT.test(sung[n].text);
  let first = sung[0]?.text.includes(" - ") && isCredit(1) ? 1 : 0;
  while (isCredit(first)) first++;
  return sung.slice(first).map(({ line }) => line);
}

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const seconds = (ms) => `${(ms / 1000).toFixed(3)}s`;

function wordSpan({ start, end, text }) {
  const lead = text.slice(0, text.length - text.trimStart().length);
  const tail = text.slice(text.trimEnd().length);
  return `${lead}<span begin="${seconds(start)}" end="${seconds(end)}">${text.trim().replace(/[&<>"]/g, (char) => ESCAPES[char])}</span>${tail}`;
}

/** Word-timed lines as the `Lyrics` that `lyrics.get` answers, or null without any. Times are milliseconds. */
export function wordLyrics(lines) {
  const body = lines
    .map(({ start, end, words }) => {
      const spans = [];
      for (const word of words) {
        if (word.text.trim()) spans.push({ ...word });
        else if (spans.length) spans[spans.length - 1].text += word.text; // a space with a time of its own
      }
      return spans.length ? `<p begin="${seconds(start)}" end="${seconds(end)}">${spans.map(wordSpan).join("").trim()}</p>` : "";
    })
    .join("");
  return body ? { format: "ttml", text: `<tt xmlns="http://www.w3.org/ns/ttml"><body><div>${body}</div></body></tt>` } : null;
}
