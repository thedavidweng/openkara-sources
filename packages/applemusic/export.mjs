// SPDX-License-Identifier: AGPL-3.0-only
import { execFileSync } from "node:child_process";
import { constants, copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, parse } from "node:path";

export function exportTrack({ path, lyrics }, directory) {
  const { dir, name, base, ext } = parse(path);
  if (!/^\.(mp3|m4a|aac|wav|aiff?|flac)$/i.test(ext)) throw new Error("Unsupported audio file: " + base);
  const sidecar = [".ttml", ".lys", ".lrc"].find(s => existsSync(join(dir, name + s)));
  mkdirSync(directory);
  copyFileSync(path, join(directory, base), constants.COPYFILE_EXCL);
  if (sidecar) {
    copyFileSync(join(dir, name + sidecar), join(directory, name + sidecar), constants.COPYFILE_EXCL);
  } else if (lyrics?.trim()) {
    const format = /<tt[\s>]/.test(lyrics) ? ".ttml" : ".lrc";
    writeFileSync(join(directory, name + format), lyrics, { flag: "wx" });
  }
}

if (import.meta.main) {
  const destination = process.argv[2];
  if (!destination) throw new Error("Pass a new destination folder.");
  const tracks = JSON.parse(execFileSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", `
    JSON.stringify(Application("Music").selection().map(track => {
      if (track.class() !== "file track" || track.cloudStatus() === "subscription") return null;
      const file = track.location();
      return file && { path: file.toString(), lyrics: track.lyrics() };
    }))
  `], { encoding: "utf8" }));
  if (!tracks.some(Boolean)) throw new Error("Select local, non-subscription files in Music.");
  mkdirSync(destination);
  tracks.forEach((track, i) => {
    if (track) exportTrack(track, join(destination, String(i + 1)));
    else console.warn("Skipped selection " + (i + 1) + " without an eligible local file.");
  });
}
