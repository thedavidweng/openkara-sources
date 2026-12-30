import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { exportTrack } from "../export.mjs";

const dir = mkdtempSync("/tmp/openkara-export-");
try {
  const track = { path: dir + "/song.m4a", lyrics: "[00:01]Test" };
  writeFileSync(track.path, "audio");
  exportTrack(track, dir + "/one");
  assert.equal(readFileSync(dir + "/one/song.m4a", "utf8"), "audio");
  assert.equal(readFileSync(dir + "/one/song.lrc", "utf8"), track.lyrics);
  assert.throws(() => exportTrack(track, dir + "/one"), { code: "EEXIST" });
  writeFileSync(dir + "/song.ttml", "<tt/>");
  exportTrack(track, dir + "/two");
  assert.equal(readFileSync(dir + "/two/song.ttml", "utf8"), "<tt/>");
  assert.throws(() => exportTrack({ path: "song.m4p" }, dir + "/three"), /Unsupported/);
} finally {
  rmSync(dir, { recursive: true });
}
