// SPDX-License-Identifier: MIT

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
    /** The capabilities the simulated host offers in the describe handshake, e.g. ["native_media:apple"]. */
    hostCapabilities?: string[];
  },
): Promise<LoadedSource>;
