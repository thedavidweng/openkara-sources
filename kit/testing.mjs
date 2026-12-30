// SPDX-License-Identifier: MIT
// Runs a source the way OpenKara does: bundled, in a context of its own that
// has nothing but the language and `openkara`, and with every request checked
// against the origins in the manifest.
import * as crypto from "node:crypto";
import vm from "node:vm";
import { types } from "node:util";
import { bundle, checkMethods, readManifest } from "./build.mjs";

const MAX_REDIRECTS = 5;

function coded(code, message) {
  return Object.assign(new Error(message), { code });
}

function bytes(value) {
  if (typeof value === "string" || ArrayBuffer.isView(value) || types.isAnyArrayBuffer(value))
    return ArrayBuffer.isView(value) ? Buffer.from(value.buffer, value.byteOffset, value.byteLength) : Buffer.from(value);
  throw new TypeError("expected a string, a Uint8Array or an ArrayBuffer");
}

function aes(encrypt, { mode, key, iv, padding = "pkcs7", aad }, data) {
  const secret = bytes(key);
  const make = encrypt ? crypto.createCipheriv : crypto.createDecipheriv;
  const cipher = make(`aes-${secret.length * 8}-${mode}`, secret, iv ? bytes(iv) : null);
  let input = bytes(data);
  if (mode === "ecb" || mode === "cbc") cipher.setAutoPadding(padding === "pkcs7");
  if (aad) cipher.setAAD(bytes(aad));
  if (mode === "gcm" && !encrypt) {
    cipher.setAuthTag(input.subarray(-16));
    input = input.subarray(0, -16);
  }
  return Buffer.concat([cipher.update(input), cipher.final(), ...(mode === "gcm" && encrypt ? [cipher.getAuthTag()] : [])]);
}

function rsaPublic({ pem, modulus, exponent }, data) {
  const base64 = (value) => bytes(value).toString("base64url");
  const key = pem ? crypto.createPublicKey(pem) : crypto.createPublicKey({ key: { kty: "RSA", n: base64(modulus), e: base64(exponent) }, format: "jwk" });
  const size = key.asymmetricKeyDetails.modulusLength / 8;
  const input = bytes(data);
  return crypto.publicEncrypt({ key, padding: crypto.constants.RSA_NO_PADDING }, Buffer.concat([Buffer.alloc(size - input.length), input]));
}

// Cookies the service sets come back to it, as from the host's own jar.
function cookieJar() {
  const kept = new Map();
  return {
    store(url, lines) {
      for (const line of lines) {
        const [pair, ...attributes] = line.split(";").map((part) => part.trim());
        const domain = attributes.find((part) => /^domain=/i.test(part))?.slice(7).replace(/^\./, "");
        const name = pair.slice(0, pair.indexOf("="));
        kept.set(`${domain ?? url.host} ${name}`, { host: url.host, domain, pair });
      }
    },
    header(url) {
      const matching = [...kept.values()].filter(({ host, domain }) => (domain ? url.host === domain || url.host.endsWith(`.${domain}`) : url.host === host));
      return matching.map(({ pair }) => pair);
    },
  };
}

async function overNetwork({ url, method, headers, body }) {
  const res = await fetch(url, { method, headers, body, redirect: "manual", signal: AbortSignal.timeout(30_000) }).catch((error) => {
    throw coded("network", `${new URL(url).host}: ${error.cause?.message ?? error.message}`);
  });
  const names = [...res.headers.keys()].filter((name) => name !== "set-cookie");
  return {
    status: res.status,
    headers: Object.fromEntries(names.map((name) => [name, res.headers.get(name)])),
    setCookies: res.headers.getSetCookie(),
    body: Buffer.from(await res.arrayBuffer()),
  };
}

/**
 * Loads the source in `dir`. Without `respond`, its requests go to the network.
 * With it, they go to `respond({url, method, headers, body})`, which returns
 * `{status, headers, setCookies, body}`: all optional, and an object as the
 * body is sent as JSON.
 */
export async function loadSource(dir = ".", { respond, hostCapabilities = [] } = {}) {
  const manifest = readManifest(dir);
  const origins = new Set([...manifest.resource_origins, ...manifest.media_origins]);
  const code = await bundle(dir, manifest, { format: "iife", globalName: "exported", footer: { js: "exported.default" } });
  const context = vm.createContext({ setTimeout, clearTimeout }, { codeGeneration: { strings: false, wasm: false } });
  const inside = vm.runInContext("delete globalThis.console; delete globalThis.WebAssembly; ({ Uint8Array, JSON })", context);
  const toSource = (buffer) => new inside.Uint8Array(buffer);
  const storage = new Map();
  let jar = cookieJar();

  async function send(request, hops = 0) {
    const url = new URL(request.url);
    if (!origins.has(url.origin)) throw coded("invalid_resource", `${url.origin} is not in resource_origins or media_origins`);
    if (hops > MAX_REDIRECTS) throw coded("network", "too many redirects");
    const own = Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name.toLowerCase(), value]));
    const cookie = [own.cookie, ...jar.header(url)].filter(Boolean).join("; ");
    const wire = { ...request, headers: cookie ? { ...own, cookie } : own };
    const answer = respond ? { ...(await respond(wire)) } : await overNetwork(wire);
    const { status = 200, headers = {}, setCookies = [], body = "" } = answer;
    jar.store(url, setCookies);
    if (status >= 300 && status < 400 && headers.location) {
      const next = new URL(headers.location, url);
      const { cookie: _, authorization: __, "music-user-token": ___, ...kept } = own;
      const asGet = status === 303 || ((status === 301 || status === 302) && request.method === "POST");
      return send({ url: next.href, method: asGet ? "GET" : request.method, body: asGet ? undefined : request.body, headers: next.origin === url.origin ? own : kept }, hops + 1);
    }
    const plain = typeof body === "string" || ArrayBuffer.isView(body);
    return { status, url: url.href, headers, setCookies, body: plain ? Buffer.from(body) : Buffer.from(JSON.stringify(body)) };
  }

  context.openkara = {
    async request({ url, method = "GET", headers = {}, body, responseType = "text" }) {
      const answer = await send({ url, method, headers: { ...headers }, body: body == null ? undefined : bytes(body) });
      if (responseType === "bytes") return { ...answer, body: toSource(answer.body) };
      const text = answer.body.toString("utf8");
      return { ...answer, body: responseType === "json" ? inside.JSON.parse(text) : text };
    },
    crypto: {
      digest: (algorithm, data) => toSource(crypto.createHash(algorithm).update(bytes(data)).digest()),
      hmac: (algorithm, key, data) => toSource(crypto.createHmac(algorithm, bytes(key)).update(bytes(data)).digest()),
      aesEncrypt: (options, data) => toSource(aes(true, options, data)),
      aesDecrypt: (options, data) => toSource(aes(false, options, data)),
      rsaPublic: (key, data) => toSource(rsaPublic(key, data)),
      randomBytes: (length) => toSource(crypto.randomBytes(length)),
    },
    encoding: {
      base64Encode(data, { urlSafe = false, padding = true } = {}) {
        const text = bytes(data).toString(urlSafe ? "base64url" : "base64");
        return padding ? text.padEnd(Math.ceil(text.length / 4) * 4, "=") : text.replace(/=+$/, "");
      },
      base64Decode: (text) => toSource(Buffer.from(text, "base64")),
      hexEncode: (data) => bytes(data).toString("hex"),
      hexDecode: (text) => toSource(Buffer.from(text, "hex")),
      utf8Encode: (text) => toSource(Buffer.from(text)),
      utf8Decode: (data) => bytes(data).toString("utf8"),
    },
    storage: {
      get: (key) => storage.get(key),
      set: (key, value) => void storage.set(key, value),
      remove: (key) => void storage.delete(key),
      clear: () => storage.clear(),
      keys: () => [...storage.keys()].sort(),
    },
    log: Object.fromEntries(["debug", "info", "warn", "error"].map((level) => [level, (...args) => console.error(`[${level}]`, ...args)])),
  };

  const source = vm.runInContext(code, context, { filename: `${manifest.source_id}.mjs` });
  checkMethods(manifest, source);
  if (typeof source.describe === "function") {
    source.describe({ protocol_majors: [2], protocol_minor: 5, host_version: "test", host_capabilities: hostCapabilities });
  }
  return {
    manifest,
    /** Calls a protocol method. Params and the result pass through JSON, as in OpenKara. */
    async call(method, params = {}) {
      if (typeof source[method] !== "function") throw coded("unsupported_operation", `the source has no method "${method}"`);
      const result = await source[method](inside.JSON.parse(JSON.stringify(params)));
      if (method === "auth.sign_out") jar = cookieJar();
      return JSON.parse(JSON.stringify(result ?? null));
    },
  };
}
