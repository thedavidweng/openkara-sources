import test from "node:test";
import assert from "node:assert/strict";
import { createSource } from "../src/main.mjs";
import { host, response, signIn } from "./support.mjs";
import { kitBytes, rangeReply, stream } from "./media-fixtures.mjs";

const plan = (limit, end) =>
  `<features><offline_limit>${limit}</offline_limit></features><subscription_end_date>${end}</subscription_end_date>`;
async function setup(extra) {
  const h = host();
  h.encoding.utf8Decode = (b) => new TextDecoder().decode(b);
  const source = createSource(h);
  return { h, source, session: (await signIn(source, h, "S", extra)).session };
}

test("the session carries the plan's offline terms", async () => {
  assert.deepEqual((await setup(plan(1000, "2030-01-31 23:59:59"))).session.offline,
    { limit: 1000, valid_until: "2030-01-31T23:59:59Z" });
  assert.deepEqual((await setup("<features><offline_limit>5</offline_limit></features>")).session.offline,
    { limit: 5, valid_until: null });
  for (const extra of ["", plan(0, "2030-01-31 23:59:59"), plan(1000, "soon")])
    assert.equal((await setup(extra)).session.offline, null);
});
test("an offline song asks KaraFun for its offline copy and says when a play counts", async () => {
  const { h, source } = await setup(plan(1000, "2030-01-31 23:59:59"));
  const bytes = kitBytes(h.encoding.utf8Encode);
  h.queue.push(response(`<song free="0"><stream>${stream}</stream><notifyplay>25</notifyplay></song>`),
    (wire) => rangeReply(bytes, wire), (wire) => rangeReply(bytes, wire));
  const before = h.calls.length;
  const result = await source["media.resolve"]({ track_id: "7", purpose: "offline" });
  assert.equal(result.kind, "multitrack");
  assert.equal(result.report_after_ms, 25000);
  assert.match(h.calls[before].url, /[?&]offline=1(&|$)/);
});
test("a plan without offline songs is refused before any request", async () => {
  const { h, source } = await setup("");
  const before = h.calls.length;
  const result = await source["media.resolve"]({ track_id: "7", purpose: "offline" });
  assert.equal(result.refusal.reason, "no_play_rights");
  assert.equal(h.calls.length, before);
});
test("offline plays are reported with their age", async () => {
  const { h, source } = await setup(plan(1000, "2030-01-31 23:59:59"));
  h.queue.push(response(""));
  const at = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();
  await source["plays.report"]({ plays: [{ track_id: "7", played_at: at(60) }, { track_id: "8", played_at: at(0) }] });
  const plays = new URL(h.calls.at(-1).url).searchParams.get("plays");
  assert.match(plays, /^7 6[01] 0,8 [01] 0$/);
  await assert.rejects(source["plays.report"]({ plays: [{ track_id: "7,8", played_at: at(0) }] }), { code: "invalid_request" });
});
