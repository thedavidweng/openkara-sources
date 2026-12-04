import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { request, encodeQuery } from "../src/api.mjs";
import { parseXml, child, textOf } from "../src/xml.mjs";
import { host, response, apiError } from "./support.mjs";

test("RFC 3986 UTF-8 encoding and sk last", () => {
  assert.equal(
    encodeQuery({ sk: "last!", query: "!'()* 中文", empty: "" }),
    "query=%21%27%28%29%2A%20%E4%B8%AD%E6%96%87&empty=&sk=last%21",
  );
  assert.equal(encodeQuery({ query: "𝄞" }), `query=${encodeURIComponent("𝄞")}`);
  assert.throws(() => encodeQuery({ query: "\ud800" }), { code: "invalid_request" });
});
test("GET and POST sign the exact wire URL, payload, timestamp and session", async () => {
  const h = host();
  for (const form of [undefined, { song: "1,2", query: "!'()*" }]) {
    h.queue.push(response("<list/>"));
    await request(
      h,
      "/song/info",
      { query: "!'()* 中文" },
      { sk: "fixture-sk", form, now: 1700000000000 },
    );
    const wire = h.calls.at(-1);
    assert.equal(
      wire.url,
      "https://api.karafun.com/song/info?client=7&client_version=3.14.2.160&protocol=1&key=zS%40nfy_j&query=%21%27%28%29%2A%20%E4%B8%AD%E6%96%87&sk=fixture-sk",
    );
    assert.equal(wire.headers["X-Request-Timestamp"], "1700000000");
    assert.ok(wire.url.endsWith("&sk=fixture-sk"));
    assert.ok(wire.url.includes("query=%21%27%28%29%2A%20%E4%B8%AD%E6%96%87"));
    assert.equal(wire.method, form ? "POST" : "GET");
    if (form) assert.equal(wire.body, "song=1%2C2&query=%21%27%28%29%2A");
    const vector = [
      "kfun-v1.5",
      wire.url,
      wire.body,
      "1700000000",
      "fixture-sk",
    ]
      .filter(Boolean)
      .join("|");
    assert.equal(
      wire.headers["X-Request-Signature"],
      createHash("sha256").update(vector).digest("hex"),
    );
    // Independent Python hashlib vectors for the public client identity above.
    assert.equal(
      wire.headers["X-Request-Signature"],
      form
        ? "c961cde85fc8fbb18104bda679b90247f51abaaa2ea5e4c5a6988adc4d4259b8"
        : "d1f3542284eb448decbbaf4ffe3e6e1ff760a3dbcbea455bbb26ac35de611683",
    );
  }
});
test("XML preserves entities, CDATA, self-closing elements and mixed text", () => {
  const xml = parseXml(
    '<?xml version="1.0"?><root a="&quot;&apos;&#65;&#x1F3B5;"><item/>A&amp;B<![CDATA[<raw>&x;]]><b>C</b>D</root>',
  );
  assert.equal(xml.attributes.a, "\"'A🎵");
  assert.equal(child(xml, "item").name, "item");
  assert.equal(textOf(xml), "A&B<raw>&x;CD");
});
test("XML rejects malformed and unbounded input without echoing content", () => {
  for (const xml of [
    "<a><b></a>",
    "<a>&secret;</a>",
    '<!DOCTYPE a [<!ENTITY secret "bad">]><a/>',
    '<a x="1" x="2"/>',
    "<a/>trailing",
    "<a>".repeat(65) + "</a>".repeat(65),
    "<a>" + "<b/>".repeat(50000) + "</a>",
    "x".repeat(2 * 1024 * 1024 + 1),
  ]) {
    assert.throws(
      () => parseXml(xml),
      (e) => e.code === "invalid_response" && !e.message.includes("secret"),
    );
  }
});
test("HTTP-200 error envelopes and transport exceptions are typed and redacted", async () => {
  const h = host();
  for (const result of [
    apiError("INVALID_SESSION"),
    apiError("UNRECOGNIZED_secret"),
    () => {
      throw new Error("pwd=secret signed URL");
    },
    { status: 503 },
  ]) {
    h.queue.push(result);
    await assert.rejects(
      request(h, "/session/info", {}, { sk: "secret" }),
      (e) =>
        Boolean(e.code) &&
        !JSON.stringify(e).includes("secret") &&
        !e.message.includes("secret") &&
        !e.stack.includes("https://"),
    );
  }
});
