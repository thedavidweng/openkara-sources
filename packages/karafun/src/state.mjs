// SPDX-License-Identifier: AGPL-3.0-only
export function createState() {
  return {
    session: { state: "signed_out", account: null },
    credentials: null,
    challenge: null,
    epoch: 0,
    cursors: new Map(),
    xmlCache: new Map(),
    curated: new Map(),
    favorites: null,
  };
}
export function reset(state, status = "signed_out") {
  state.epoch++;
  state.session = { state: status, account: null };
  state.credentials = null;
  state.challenge = null;
  state.cursors.clear();
  state.xmlCache.clear();
  state.curated.clear();
  state.favorites = null;
}
