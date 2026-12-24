// SPDX-License-Identifier: AGPL-3.0-only
export function fail(code, message = code.replaceAll("_", " ")) {
  const error = new Error(message);
  error.code = code;
  throw error;
}
