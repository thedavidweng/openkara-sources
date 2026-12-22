// SPDX-License-Identifier: AGPL-3.0-only
import { request } from "./api.mjs";
import { child, descendants, textOf, valueOf } from "./xml.mjs";
import { reset } from "./state.mjs";
import { fail } from "./errors.mjs";

const POLL_MS = 2000;
const QR_TTL_MS = 180000;
const validText = (value) =>
  typeof value === "string" && value.length > 0 && value.length <= 4096;
const isRetryable = (error) => error.code === "network" || error.code === "rate_limited";
const needsRefresh = (error) => error.upstreamCode === "INVALID_SESSION" || Boolean(error.restart);

// The number of songs the plan keeps offline, until the paid period ends.
function offlineRights(data) {
  const text = (name) => textOf(descendants(data, name)[0] ?? { children: [] }).trim();
  const limit = Number(text("offline_limit"));
  if (!Number.isInteger(limit) || limit <= 0) return null;
  const end = text("subscription_end_date");
  if (!end) return { limit, valid_until: null };
  if (!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(end)) return null;
  return { limit, valid_until: `${end.replace(" ", "T")}Z` };
}
function verified(xml, credentials) {
  const data = child(xml, "session");
  const user_id = valueOf(data, "user_id");
  const sk = valueOf(data, "key") || credentials.sk;
  if (!/^[1-9][0-9]*$/.test(user_id) || !validText(sk))
    fail("authentication_required", "KaraFun did not confirm the sign-in.");
  return {
    session: {
      state: "signed_in",
      account: {
        id: user_id,
        display_name: valueOf(data, "user_login") || "KaraFun account",
      },
      offline: offlineRights(data),
    },
    credentials: {
      login: credentials.login,
      pwd: credentials.pwd,
      sk,
      user_id,
      plan: valueOf(data, "plan"),
      images_schema: valueOf(data, "images_schema"),
    },
  };
}
async function open(host, credentials) {
  const params = { login: credentials.login, pwd: credentials.pwd };
  let xml;
  try {
    xml = await request(host, "/session/open", params);
  } catch (error) {
    if (error.upstreamCode !== "MISSING_DEVICE") throw error;
    if (
      error.devices.length !== 1 ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(error.devices[0] ?? "")
    )
      fail(
        "authentication_required",
        "KaraFun requires a device choice. Manage connected devices and try again.",
      );
    xml = await request(host, "/session/open", {
      ...params,
      device_id: error.devices[0],
    });
  }
  return verified(xml, { login: credentials.login, pwd: credentials.pwd });
}
function commit(state, result) {
  state.credentials = result.credentials;
  state.session = result.session;
}
function requireSession(state) {
  if (state.session.state !== "signed_in")
    fail(
      state.session.state === "expired"
        ? "session_expired"
        : "authentication_required",
    );
}

export function createAuth(getHost, state) {
  const current = (epoch) => {
    if (state.epoch !== epoch) fail("cancelled");
  };
  const terminal = (status) => {
    if (state.challenge) state.challenge = { id: state.challenge.id, status };
    return { state: status };
  };
  const known = (id) => {
    if (!id || state.challenge?.id !== id) {
      fail("challenge_expired");
    }
    return state.challenge;
  };
  const methods = {
    async "auth.start"() {
      reset(state);
      const epoch = state.epoch,
        host = getHost();
      const anonymous = await request(host, "/session/open", { login: "" });
      current(epoch);
      const sk = valueOf(child(anonymous, "session"), "key");
      if (!validText(sk)) fail("invalid_response");
      const xml = await request(
        host,
        "/remotelogin/request",
        { device_name: "OpenKara" },
        { sk },
      );
      current(epoch);
      const data = child(xml, "remote_login")?.attributes;
      if (
        !data ||
        !/^https:\/\/www\.karafun\.com\/connect\?code=[A-Za-z0-9%-]+$/.test(
          data.url ?? "",
        ) ||
        !validText(data.code)
      )
        fail("invalid_response");
      const expires = Date.now() + QR_TTL_MS;
      const id = host.encoding.hexEncode(host.crypto.randomBytes(18));
      state.challenge = { id, sk, expires, status: "pending", polling: false };
      return {
        challenge: id,
        expires_at: new Date(expires).toISOString(),
        poll_after_ms: POLL_MS,
        presentation: {
          kind: "qr",
          content: data.url,
          qr_text: data.url,
          user_code: data.code,
          verification_uri: "https://www.karafun.com/connect",
          text: "Scan the QR code to sign in with your KaraFun account.",
        },
      };
    },
    async "auth.poll"({ challenge } = {}) {
      const entry = known(challenge);
      if (entry.status !== "pending") return { state: entry.status };
      if (Date.now() >= entry.expires) return terminal("expired");
      if (entry.polling) fail("busy");
      entry.polling = true;
      const epoch = state.epoch;
      try {
        const xml = await request(
          getHost(),
          "/remotelogin/status",
          {},
          { sk: entry.sk },
        );
        if (epoch !== state.epoch) return { state: "cancelled" };
        if (Date.now() >= entry.expires) return terminal("expired");
        const remote = child(xml, "remote_login");
        if (remote?.attributes.status === "waiting")
          return { state: "pending", poll_after_ms: POLL_MS };
        if (remote?.attributes.status === "expired") return terminal("expired");
        if (remote?.attributes.status !== "done")
          fail("authentication_required");
        const user = child(remote, "user")?.attributes;
        if (
          !user ||
          !/^[1-9][0-9]*$/.test(user.id ?? "") ||
          !validText(user.login) ||
          !validText(user.pwd)
        )
          fail("authentication_required");
        const result = await open(getHost(), {
          login: user.login,
          pwd: user.pwd,
        });
        if (epoch !== state.epoch) return { state: "cancelled" };
        if (result.credentials.user_id !== user.id)
          fail("authentication_required");
        if (Date.now() >= entry.expires) return terminal("expired");
        reset(state);
        commit(state, result);
        return { state: "complete", ...result };
      } catch (error) {
        if (epoch !== state.epoch) return { state: "cancelled" };
        if (!isRetryable(error) || Date.now() >= entry.expires) reset(state);
        throw error;
      } finally {
        entry.polling = false;
      }
    },
    async "auth.cancel"({ challenge } = {}) {
      known(challenge);
      const id = state.challenge.id;
      reset(state);
      state.challenge = { id, status: "cancelled" };
      return { state: "cancelled" };
    },
    async "auth.sign_out"() {
      reset(state);
      return state.session;
    },
    async "session.restore"({ credentials } = {}) {
      const epoch = state.epoch;
      if (
        !credentials ||
        !["login", "pwd", "sk"].every((key) => validText(credentials[key]))
      ) {
        reset(state, "expired");
        fail("session_expired");
      }
      try {
        let result;
        try {
          result = verified(
            await request(
              getHost(),
              "/session/info",
              {},
              { sk: credentials.sk },
            ),
            credentials,
          );
        } catch (error) {
          current(epoch);
          if (!needsRefresh(error)) throw error;
          result = await open(getHost(), credentials);
        }
        current(epoch);
        if (
          state.credentials &&
          state.credentials.user_id !== result.credentials.user_id
        )
          reset(state);
        commit(state, result);
        return state.session;
      } catch (error) {
        current(epoch);
        if (isRetryable(error)) throw error;
        reset(state, "expired");
        fail(
          "session_expired",
          "KaraFun rejected the saved sign-in. Sign in again.",
        );
      }
    },
  };

  async function api(path, params = {}, options = {}) {
    requireSession(state);
    const epoch = state.epoch;
    try {
      const result = await request(getHost(), path, params, {
        ...options,
        sk: state.credentials.sk,
      });
      current(epoch);
      return result;
    } catch (error) {
      current(epoch);
      if (!needsRefresh(error)) throw error;
    }
    const previousKey = state.credentials.sk;
    let openedKey = null;
    try {
      const result = await open(getHost(), state.credentials);
      current(epoch);
      openedKey = result.credentials.sk;
      commit(state, result);
      const xml = await request(getHost(), path, params, {
        ...options,
        sk: openedKey,
      });
      current(epoch);
      return xml;
    } catch (error) {
      current(epoch);
      if (["authentication_required", "session_expired"].includes(error.code)) {
        const active = state.credentials?.sk;
        if (active === previousKey || active === openedKey)
          reset(state, "expired");
        fail("session_expired");
      }
      throw error;
    }
  }
  function entitlement(attributes) {
    if (
      attributes.free === "1" ||
      (state.session.state === "signed_in" &&
        state.credentials.plan &&
        state.credentials.plan !== "F")
    )
      return null;
    return {
      reason: "no_play_rights",
      message:
        state.session.state === "signed_in"
          ? "An active KaraFun subscription is required to play this full-length song."
          : "Sign in with an active KaraFun subscription to play this full-length song.",
    };
  }
  return {
    methods,
    api,
    entitlement,
    requireSession: () => requireSession(state),
  };
}
