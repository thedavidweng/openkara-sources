// SPDX-License-Identifier: AGPL-3.0-only
import { SourceError } from "./errors.mjs";

const UPSTREAM_CONCURRENCY = 4;
const UPSTREAM_TIMEOUT_MS = 25000;

const cancelled = () => new SourceError("cancelled");

/** Resolves with `promise`, or rejects `cancelled` as soon as `signal` aborts. */
export function raceAbort(promise, signal) {
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(cancelled());
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(cancelled());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/** Bounds concurrent upstream calls; waiting callers can be cancelled. */
export class Gate {
  #free;
  #waiting = new Set();
  constructor(limit) {
    this.#free = limit;
  }
  async run(signal, task) {
    if (signal.aborted) throw cancelled();
    if (this.#free > 0) this.#free -= 1;
    else {
      await new Promise((resolve, reject) => {
        const waiter = () => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        };
        const onAbort = () => {
          this.#waiting.delete(waiter);
          reject(cancelled());
        };
        this.#waiting.add(waiter);
        signal.addEventListener("abort", onAbort, { once: true });
      });
    }
    try {
      return await task();
    } finally {
      const next = this.#waiting.values().next().value;
      if (next) {
        this.#waiting.delete(next);
        next();
      } else this.#free += 1;
    }
  }
}

/** Maps an upstream body code to a protocol error. */
export function upstreamError(code) {
  if (code === 301) return new SourceError("session_expired", "NetEase rejected the saved sign-in. Sign in again.");
  if (code === 404) return new SourceError("not_found", "NetEase could not find that item.");
  if (code === 502) return new SourceError("network", "NetEase request failed");
  if (code === 405 || code === 429)
    return new SourceError("rate_limited", "NetEase is limiting requests. Try again shortly.");
  return new SourceError("internal", `NetEase rejected the request (code ${code})`);
}

/** Bounded, cancellable calls into the NetEase API module seam. */
export function createUpstreamCaller(upstream) {
  const gate = new Gate(UPSTREAM_CONCURRENCY);
  return async function upstreamCall(operation, query, signal, credentials) {
    let response;
    try {
      response = await gate.run(signal, () =>
        raceAbort(
          Promise.resolve().then(() =>
            upstream.call(operation, {
              ...query,
              cookie: credentials,
              timeout: UPSTREAM_TIMEOUT_MS,
              unblock: "false",
              realIP: upstream.chinaClientAddress,
            }),
          ),
          signal,
        ),
      );
    } catch (error) {
      if (error instanceof SourceError) throw error;
      if (Number.isInteger(error?.body?.code)) throw upstreamError(error.body.code);
      throw new SourceError("network", "NetEase request failed");
    }
    const code = response?.body?.code;
    if (code === undefined) throw new SourceError("internal", "NetEase returned an unreadable response");
    if (code !== 200) throw upstreamError(code);
    return response.body;
  };
}
