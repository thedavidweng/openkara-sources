#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
await build({
  absWorkingDir: root,
  entryPoints: ["src/main.mjs"],
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: "es2020",
  outfile: "dist/entry.mjs",
});
const bundle = readFileSync(
  new URL("../dist/entry.mjs", import.meta.url),
  "utf8",
);
const forbidden =
  /\b(?:fetch|URL|URLSearchParams|TextDecoder|TextEncoder|Buffer|atob|btoa|DOMParser|eval|Function|AbortController|WebAssembly|process|require)\b|\bimport\s*(?:\(|["'{*])/;
if (forbidden.test(bundle))
  throw new Error("Forbidden sandbox token in bundle.");
console.log(JSON.stringify({ bytes: Buffer.byteLength(bundle), problems: [] }));
