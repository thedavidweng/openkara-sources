import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

test("bundle has no forbidden globals and describes protocol 2.3 without importing runtime dependencies", async () => {
  execFileSync(process.execPath, ["tools/bundle.mjs"], {
    cwd: new URL("../", import.meta.url),
  });
  const { default: source } = await import("../dist/entry.mjs");
  const manifest = JSON.parse(
    readFileSync(new URL("../manifest.json", import.meta.url), "utf8"),
  );
  const description = source.describe({ protocol_majors: [2] });
  assert.deepEqual(description.protocol, { major: 2, minor: 3 });
  assert.equal(description.package_id, "org.openkara.karafun-quickjs");
  assert.deepEqual(description.capabilities, manifest.capabilities);
  assert.equal(description.capabilities.includes("import"), false);
  assert.equal(description.session.state, "signed_out");
  assert.throws(() => source.describe({ protocol_majors: [3] }), {
    code: "incompatible_plugin",
  });
});
