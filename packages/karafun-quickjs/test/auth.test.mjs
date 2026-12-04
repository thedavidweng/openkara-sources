import test from "node:test";
import assert from "node:assert/strict";
import { createSource } from "../src/main.mjs";
import { createState } from "../src/state.mjs";
import { issueCursor, redeemCursor } from "../src/cursor.mjs";
import {
  host,
  start,
  signIn,
  session,
  response,
  apiError,
  approved,
} from "./support.mjs";

test("QR uses protocol v2 content/complete, verifies session, and saves no partial credentials", async () => {
  const h = host(),
    source = createSource(h);
  const qr = await start(source, h);
  assert.equal(qr.presentation.kind, "qr");
  assert.equal(
    qr.presentation.content,
    "https://www.karafun.com/connect?code=0000",
  );
  assert.equal(qr.presentation.qr_text, qr.presentation.content);
  assert.equal(qr.presentation.user_code, "0000");
  assert.ok(Date.parse(qr.expires_at) > Date.now());
  assert.ok(h.calls[0].url.includes("/session/open?"));
  assert.ok(h.calls[0].url.includes("login="));
  assert.ok(h.calls[1].url.includes("/remotelogin/request?"));
  h.queue.push(response('<remote_login status="waiting"/>'));
  assert.equal(
    (await source["auth.poll"]({ challenge: qr.challenge })).state,
    "pending",
  );
  assert.equal(source.describe({}).session.state, "signed_out");
  h.queue.push(approved, session());
  const done = await source["auth.poll"]({ challenge: qr.challenge });
  assert.equal(done.state, "complete");
  assert.equal(done.session.state, "signed_in");
  assert.equal(done.credentials.plan, "S");
  assert.ok(!h.calls.at(-1).url.includes("device_id"));
  assert.deepEqual(h.writes, []);
});
test("MISSING_DEVICE retries only a single unambiguous device once", async () => {
  for (const count of [1, 2]) {
    const h = host(),
      source = createSource(h),
      qr = await start(source, h);
    h.queue.push(
      approved,
      apiError(
        "MISSING_DEVICE",
        `<devices>${Array.from({ length: count }, (_, i) => `<device id="${i + 1}"/>`).join("")}</devices>`,
      ),
    );
    if (count === 1) {
      h.queue.push(session());
      assert.equal(
        (await source["auth.poll"]({ challenge: qr.challenge })).state,
        "complete",
      );
      assert.ok(h.calls.at(-1).url.includes("device_id=1"));
    } else {
      await assert.rejects(source["auth.poll"]({ challenge: qr.challenge }), {
        code: "authentication_required",
      });
      assert.equal(source.describe({}).session.state, "signed_out");
    }
    assert.deepEqual(h.writes, []);
  }
});
test("cancel, unknown, expired, anonymous approval and rejected open retain zero partial state", async () => {
  for (const mode of [
    "cancel",
    "unknown",
    "expired",
    "anonymous",
    "reject",
    "remote-expired",
  ]) {
    const h = host(),
      state = createState(),
      source = createSource(h, state),
      qr = await start(source, h);
    if (mode === "cancel") {
      await source["auth.cancel"]({ challenge: qr.challenge });
      assert.equal(
        (await source["auth.cancel"]({ challenge: qr.challenge })).state,
        "cancelled",
      );
      assert.equal(
        (await source["auth.poll"]({ challenge: qr.challenge })).state,
        "cancelled",
      );
    } else if (mode === "unknown") {
      await assert.rejects(source["auth.poll"]({ challenge: "unknown" }), {
        code: "challenge_expired",
      });
    } else if (mode === "expired") {
      state.challenge.expires = 0;
      assert.equal(
        (await source["auth.poll"]({ challenge: qr.challenge })).state,
        "expired",
      );
    } else if (mode === "remote-expired") {
      h.queue.push(response('<remote_login status="expired"/>'));
      assert.equal(
        (await source["auth.poll"]({ challenge: qr.challenge })).state,
        "expired",
      );
    } else {
      h.queue.push(
        approved,
        mode === "anonymous" ? session("0") : apiError("INVALID_LOGIN"),
      );
      await assert.rejects(source["auth.poll"]({ challenge: qr.challenge }), {
        code: "authentication_required",
      });
    }
    assert.equal(state.credentials, null);
    if (mode === "unknown") assert.equal(state.challenge.id, qr.challenge);
    else assert.ok(!state.challenge?.sk);
    assert.equal(source.describe({}).session.state, "signed_out");
    assert.deepEqual(h.writes, []);
  }
});
test("Premium plan S ignores use_full_catalog=0; Free and signed out refuse only non-free tracks", async () => {
  const h = host(),
    source = createSource(h);
  assert.equal(source.entitlement({ free: "0" }).reason, "no_play_rights");
  assert.equal(source.entitlement({ free: "1" }), null);
  await signIn(source, h);
  assert.equal(source.entitlement({ free: "0" }), null);
  await signIn(source, h, "F");
  assert.equal(source.entitlement({ free: "0" }).reason, "no_play_rights");
  assert.equal(source.entitlement({ free: "1" }), null);
});
test("fresh instance restore verifies info and refreshes INVALID_SESSION once", async () => {
  const h = host(),
    original = createSource(h),
    signed = await signIn(original, h);
  const fresh = createSource(h);
  h.queue.push(session());
  assert.equal(
    (await fresh["session.restore"]({ credentials: signed.credentials })).state,
    "signed_in",
  );
  assert.ok(h.calls.at(-1).url.includes("/session/info?"));
  const next = createSource(h),
    state = createState(),
    refreshed = createSource(h, state);
  h.queue.push(
    apiError("INVALID_SESSION"),
    session("42", "S", "refreshed-key"),
  );
  await refreshed["session.restore"]({ credentials: signed.credentials });
  assert.equal(state.credentials.sk, "refreshed-key");
  h.queue.push(apiError("INVALID_SESSION"), apiError("INVALID_LOGIN"));
  await assert.rejects(
    next["session.restore"]({ credentials: signed.credentials }),
    { code: "session_expired" },
  );
  assert.equal(next.describe({}).session.state, "expired");
  h.queue.push(apiError("INVALID_SESSION"), apiError("CREDENTIALS_REJECTED"));
  await assert.rejects(
    createSource(h)["session.restore"]({ credentials: signed.credentials }),
    { code: "session_expired" },
  );
  assert.deepEqual(h.writes, []);
});
test("authenticated calls retry with refreshed sk once; second failure expires session", async () => {
  const h = host(),
    source = createSource(h);
  await signIn(source, h);
  h.queue.push(
    apiError("INVALID_SESSION"),
    session("42", "S", "fresh"),
    response("<list/>"),
  );
  await source.api("/song/list");
  assert.ok(h.calls.at(-1).url.endsWith("sk=fresh"));
  h.queue.push(
    apiError("INVALID_SESSION"),
    session(),
    apiError("INVALID_SESSION"),
  );
  await assert.rejects(source.api("/song/list"), { code: "session_expired" });
  assert.equal(source.describe({}).session.state, "expired");
});
test("sign out clears credentials, challenges, cursors, XML cache and invalidates old cursor", async () => {
  const h = host(),
    state = createState(),
    source = createSource(h, state);
  await signIn(source, h);
  const cursor = issueCursor(h, state, "search", "q", { offset: 50 });
  state.xmlCache.set("song", "cached XML");
  state.challenge = { id: "pending", sk: "anon" };
  assert.equal((await source["auth.sign_out"]({})).state, "signed_out");
  assert.equal(state.credentials, null);
  assert.equal(state.challenge, null);
  assert.equal(state.cursors.size, 0);
  assert.equal(state.xmlCache.size, 0);
  assert.throws(() => redeemCursor(state, cursor, "search", "q"), {
    code: "invalid_cursor",
  });
});
function pausedRequest() {
  let markStarted;
  let release;
  const started = new Promise((resolve) => {
    markStarted = resolve;
  });
  return {
    started,
    handler: () => {
      markStarted("started");
      return new Promise((resolve) => {
        release = resolve;
      });
    },
    release: (value) => release(value),
  };
}

async function untilStarted(started, pending) {
  const deadline = new Promise((resolve) => setTimeout(() => resolve("timeout"), 1000));
  const winner = await Promise.race([
    started,
    deadline,
    pending.then(
      () => "settled",
      () => "settled",
    ),
  ]);
  assert.equal(winner, "started");
}

test("cancellation and sign out overtake in-flight opens without resurrecting credentials", async () => {
  for (const method of ["auth.cancel", "auth.sign_out"]) {
    const h = host(),
      source = createSource(h),
      qr = await start(source, h);
    const paused = pausedRequest();
    h.queue.push(approved, paused.handler);
    const poll = source["auth.poll"]({ challenge: qr.challenge });
    await untilStarted(paused.started, poll);
    await source[method]({ challenge: qr.challenge });
    paused.release(session());
    const result = await poll;
    assert.notEqual(result.state, "complete");
    assert.equal(source.describe({}).session.state, "signed_out");
  }
});

test("a transport failure while polling keeps the unexpired challenge", async () => {
  for (const bad of [() => { throw new Error("offline"); }, { status: 429, body: "" }]) {
    const h = host(), state = createState(), source = createSource(h, state);
    const qr = await start(source, h);
    h.queue.push(bad);
    const code = bad.status === 429 ? "rate_limited" : "network";
    await assert.rejects(source["auth.poll"]({ challenge: qr.challenge }), { code });
    assert.equal(state.challenge.id, qr.challenge);
    assert.equal(state.challenge.status, "pending");
    h.queue.push(approved, session());
    assert.equal((await source["auth.poll"]({ challenge: qr.challenge })).state, "complete");
  }
});

test("remote user zero, repeated device rejection, missing session key and invalid saved credentials never authenticate", async () => {
  for (const result of [
    response(
      '<remote_login status="done"><user id="0" login="fixture" pwd="fixture"/></remote_login>',
    ),
    approved,
  ]) {
    const h = host(),
      source = createSource(h),
      qr = await start(source, h);
    h.queue.push(result);
    if (result === approved)
      h.queue.push(
        response("<session><user_id>42</user_id><plan>S</plan></session>"),
      );
    await assert.rejects(source["auth.poll"]({ challenge: qr.challenge }), {
      code: "authentication_required",
    });
    assert.equal(source.describe({}).session.state, "signed_out");
    assert.deepEqual(h.writes, []);
  }
  const h = host(),
    source = createSource(h),
    qr = await start(source, h);
  const missing = apiError(
    "MISSING_DEVICE",
    '<devices><device id="1"/></devices>',
  );
  h.queue.push(approved, missing, missing);
  await assert.rejects(source["auth.poll"]({ challenge: qr.challenge }), {
    code: "authentication_required",
  });
  assert.equal(h.queue.length, 0);
  assert.equal(source.describe({}).session.state, "signed_out");
  await assert.rejects(
    source["session.restore"]({ credentials: { login: "fixture" } }),
    { code: "session_expired" },
  );
  assert.equal(source.describe({}).session.state, "expired");
});

test("action restart refreshes once; restore cannot resurrect a session after sign out", async () => {
  const h = host(),
    source = createSource(h),
    { credentials } = await signIn(source, h);
  h.queue.push(apiError("RESTART_REQUIRED", "", "restart"), session());
  assert.equal(
    (await source["session.restore"]({ credentials })).state,
    "signed_in",
  );
  const paused = pausedRequest();
  h.queue.push(paused.handler);
  const restoring = source["session.restore"]({ credentials });
  await untilStarted(paused.started, restoring);
  await source["auth.sign_out"]({});
  paused.release(session());
  await assert.rejects(restoring, { code: "cancelled" });
  assert.equal(source.describe({}).session.state, "signed_out");
});

test("a QR session must belong to the approved user", async () => {
  const h = host(),
    source = createSource(h),
    qr = await start(source, h);
  h.queue.push(approved, session("99"));
  await assert.rejects(source["auth.poll"]({ challenge: qr.challenge }), {
    code: "authentication_required",
  });
  assert.equal(source.describe({}).session.state, "signed_out");
});

test("restoring a different account drops the previous account's cursors", async () => {
  const h = host(),
    state = createState(),
    source = createSource(h, state);
  const signed = await signIn(source, h);
  const cursor = issueCursor(h, state, "search", "q", { offset: 50 });
  const epoch = state.epoch;
  h.queue.push(session("42", "S", "same-key"));
  await source["session.restore"]({ credentials: signed.credentials });
  assert.equal(state.epoch, epoch);
  assert.equal(state.cursors.has(cursor), true);
  h.queue.push(session("99", "S", "other-key"));
  const restored = await source["session.restore"]({ credentials: signed.credentials });
  assert.equal(restored.account.id, "99");
  assert.equal(state.cursors.has(cursor), false);
  assert.throws(() => redeemCursor(state, cursor, "search", "q"), {
    code: "invalid_cursor",
  });
});

test("a stale session refresh does not clear a newer session", async () => {
  const h = host(),
    state = createState(),
    source = createSource(h, state);
  await signIn(source, h);
  const openA = pausedRequest();
  const openB = pausedRequest();
  const retryA = pausedRequest();
  h.queue.push(
    apiError("INVALID_SESSION"),
    apiError("INVALID_SESSION"),
    openA.handler,
    openB.handler,
    retryA.handler,
    response("<list/>"),
  );
  const stale = source.api("/song/list");
  const fresh = source.api("/song/list");
  await untilStarted(Promise.all([openA.started, openB.started]).then(() => "started"), stale);
  openA.release(session("42", "S", "key-a"));
  await untilStarted(retryA.started, stale);
  openB.release(session("42", "S", "key-b"));
  await fresh;
  assert.equal(state.credentials.sk, "key-b");
  retryA.release(apiError("INVALID_SESSION"));
  await assert.rejects(stale, { code: "session_expired" });
  assert.equal(state.session.state, "signed_in");
  assert.equal(state.credentials.sk, "key-b");
});

test("cursors bind to query/method/session, expire, and cap retained entries", () => {
  const h = host(),
    state = createState();
  const first = issueCursor(h, state, "search", "q", { offset: 50 });
  assert.deepEqual(redeemCursor(state, first, "search", "q"), { offset: 50 });
  assert.throws(() => redeemCursor(state, first, "search", "other"), {
    code: "invalid_cursor",
  });
  const second = issueCursor(h, state, "search", "q", { offset: 50 });
  assert.throws(() => redeemCursor(state, second, "liked_tracks", "q"), {
    code: "invalid_cursor",
  });
  const third = issueCursor(h, state, "search", "q", { offset: 50 });
  state.cursors.get(third).expires = 0;
  assert.throws(() => redeemCursor(state, third, "search", "q"), {
    code: "invalid_cursor",
  });
  const fourth = issueCursor(h, state, "search", "q", { offset: 50 });
  state.epoch++;
  assert.throws(() => redeemCursor(state, fourth, "search", "q"), {
    code: "invalid_cursor",
  });
  for (let i = 0; i < 300; i++)
    issueCursor(h, state, "search", "q", { offset: i });
  assert.equal(state.cursors.size, 256);
});
