// SPDX-License-Identifier: AGPL-3.0-only
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

await build({
  absWorkingDir: fileURLToPath(new URL("../", import.meta.url)),
  entryPoints: ["test/runtime.mjs"],
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: "es2020",
  outfile: "dist/runtime-test.mjs",
});
