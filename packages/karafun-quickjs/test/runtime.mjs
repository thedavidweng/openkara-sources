// This suite runs inside the host's real rquickjs sandbox, not Node.
import source, { createSource } from "../dist/entry.mjs";
import { parseXml, textOf } from "../src/xml.mjs";

function check(condition) {
  if (!condition) throw new Error("External source runtime contract failed.");
}
const ok = (body) => ({
  status: 200,
  body: `<response status="OK">${body}</response>`,
});
const session = (id = "42", sk = "fixture-sk") =>
  ok(
    `<session><key>${sk}</key><user_id>${id}</user_id><plan>S</plan><use_full_catalog>0</use_full_catalog></session>`,
  );

async function run() {
  const queue = [],
    calls = [];
  const fixture = createSource({
    crypto: openkara.crypto,
    encoding: openkara.encoding,
    request: async (wire) => {
      calls.push(wire);
      if (!queue.length) throw new Error("Unexpected fixture request.");
      return queue.shift();
    },
  });
  check(source.describe({ protocol_majors: [2] }).protocol.minor === 3);
  check(
    textOf(parseXml('<a x="&quot;"><b/>A&amp;B<![CDATA[<c>]]></a>')) ===
      "A&B<c>",
  );
  queue.push(
    session("0"),
    ok(
      '<remote_login code="0000" url="https://www.karafun.com/connect?code=0000"/>',
    ),
  );
  const qr = await fixture["auth.start"]({});
  check(qr.presentation.content === qr.presentation.qr_text);
  queue.push(ok('<remote_login status="waiting"/>'));
  check(
    (await fixture["auth.poll"]({ challenge: qr.challenge })).state ===
      "pending",
  );
  queue.push(
    ok(
      '<remote_login status="done"><user id="42" login="fixture" pwd="fixture-hash"/></remote_login>',
    ),
    session(),
  );
  const done = await fixture["auth.poll"]({ challenge: qr.challenge });
  check(done.state === "complete" && done.session.state === "signed_in");
  check(fixture.entitlement({ free: "0" }) === null);
  const fresh = createSource({
    crypto: openkara.crypto,
    encoding: openkara.encoding,
    request: async () => queue.shift(),
  });
  queue.push(
    {
      status: 200,
      body: '<response status="Error"><error action="restart">INVALID_SESSION</error></response>',
    },
    session("42", "fresh-key"),
  );
  check(
    (await fresh["session.restore"]({ credentials: done.credentials }))
      .state === "signed_in",
  );
  queue.push(ok("<list/>"));
  await fixture.api(
    "/song/info",
    { query: "!'()* 中文" },
    { form: { song: "1,2" }, now: 1700000000000 },
  );
  const wire = calls[calls.length - 1];
  check(wire.url.includes("query=%21%27%28%29%2A%20%E4%B8%AD%E6%96%87&sk="));
  check(/^[a-f0-9]{64}$/.test(wire.headers["X-Request-Signature"]));
  check(wire.body === "song=1%2C2");
  check((await fixture["auth.sign_out"]({})).state === "signed_out");
  return { ...source.describe({}), contract_passed: true };
}
export default { describe: run, "auth.sign_out": source["auth.sign_out"] };
