// SPDX-License-Identifier: AGPL-3.0-only

export interface Exchange {
  status?: number;
  headers?: Record<string, string>;
  setCookies?: string[];
  /** An object is sent as JSON. */
  body?: string | Uint8Array | object;
}

export interface LoadedSource {
  /** The manifest as OpenKara gets it. */
  manifest: Record<string, any>;
  call(method: string, params?: object): Promise<any>;
}

export declare function loadSource(
  dir?: string,
  options?: {
    respond?(request: { url: string; method: string; headers: Record<string, string>; body?: Buffer }): Exchange | Promise<Exchange>;
  },
): Promise<LoadedSource>;
