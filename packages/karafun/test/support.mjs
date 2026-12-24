import { createHash, randomBytes } from "node:crypto";
import assert from "node:assert/strict";

export const response = (body) => ({
  status: 200,
  body: `<response status="OK">${body}</response>`,
});
export const session = (id = "42", plan = "S", key = "test-key", extra = "") =>
  response(
    `<session><key>${key}</key><user_id>${id}</user_id><user_login>Fixture account</user_login><plan caption="Premium">${plan}</plan><use_full_catalog>0</use_full_catalog>${extra}</session>`,
  );
export const apiError = (
  code,
  extra = "",
  action = code === "INVALID_SESSION" ? "restart" : "fail",
) => ({
  status: 200,
  body: `<response status="Error"><error action="${action}">${code}</error><message>pwd=secret sk=secret https://api.karafun.com/private</message>${extra}</response>`,
});
export function host() {
  const queue = [],
    calls = [],
    writes = [];
  return {
    queue,
    calls,
    writes,
    request: async (request) => {
      calls.push(request);
      const next = queue.shift();
      assert.ok(next, "Unexpected request (URL redacted)");
      return typeof next === "function" ? next(request) : next;
    },
    crypto: {
      digest: (alg, value) =>
        new Uint8Array(createHash(alg).update(value).digest()),
      randomBytes: (n) => new Uint8Array(randomBytes(n)),
    },
    encoding: {
      hexEncode: (b) => Buffer.from(b).toString("hex"),
      utf8Encode: (s) => new TextEncoder().encode(s),
    },
    storage: {
      set: (...args) => writes.push(args),
      get: () => null,
      delete: (...args) => writes.push(args),
    },
    log: () => assert.fail("Source must not log credentials"),
  };
}
export const requestQR = response(
  '<remote_login code="0000" display_url="https://www.karafun.com/connect" url="https://www.karafun.com/connect?code=0000" status="waiting"/>',
);
export const approved = response(
  '<remote_login status="done"><user id="42" login="fixture-login" pwd="fixture-hash"/></remote_login>',
);
export async function start(source, h) {
  h.queue.push(session("0", "F", "anon-key"), requestQR);
  return source["auth.start"]({});
}
export async function signIn(source, h, plan = "S", extra = "") {
  const qr = await start(source, h);
  h.queue.push(approved, session("42", plan, "test-key", extra));
  return source["auth.poll"]({ challenge: qr.challenge });
}
