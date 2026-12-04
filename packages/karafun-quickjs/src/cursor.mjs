// SPDX-License-Identifier: AGPL-3.0-only
import { fail } from "./errors.mjs";

export function issueCursor(host, state, method, key, position) {
  const token = host.encoding.hexEncode(host.crypto.randomBytes(18));
  state.cursors.set(token, {
    method,
    key,
    position,
    epoch: state.epoch,
    user_id: state.credentials?.user_id,
    expires: Date.now() + 30 * 60 * 1000,
  });
  while (state.cursors.size > 256) state.cursors.delete(state.cursors.keys().next().value);
  return token;
}
export function redeemCursor(state, token, method, key) {
  const entry = state.cursors.get(token);
  if (!entry || entry.expires <= Date.now()) {
    state.cursors.delete(token);
    fail("invalid_cursor");
  }
  if (
    entry.method !== method ||
    entry.key !== key ||
    entry.epoch !== state.epoch ||
    entry.user_id !== state.credentials?.user_id
  )
    fail("invalid_cursor");
  return entry.position;
}
