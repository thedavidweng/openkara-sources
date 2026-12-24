// SPDX-License-Identifier: AGPL-3.0-only
// Reads NetEase lyrics: YRC becomes word-timed TTML, plain LRC stays LRC. The
// JSON objects between the lines (`{"t":0,"c":[...]}`) are credits. The YRC
// word pattern follows the MyGo Music NetEase plugin (AGPL-3.0-or-later,
// Kaede Akino).

import { withoutCredits, wordLyrics } from "openkara-source-kit";

const YRC_LINE = /^\[(\d+),(\d+)\](.*)$/;
const YRC_WORD = /\((\d+),(\d+),-?\d+\)(.*?)(?=\(\d+,\d+,-?\d+\)|$)/g;
const LRC_LINE = /^(?:\[\d+:\d+(?:[.:]\d+)?\])+(.*)$/;

function yrcLine(raw) {
  const line = YRC_LINE.exec(raw.trim());
  if (!line) return [];
  const words = [...line[3].matchAll(YRC_WORD)].map(([, start, length, text]) => ({ start: Number(start), end: Number(start) + Number(length), text }));
  return [{ start: Number(line[1]), end: Number(line[1]) + Number(line[2]), words }];
}

function lineTimed(lrc) {
  const lines = lrc.split(/\r?\n/).flatMap((raw) => {
    const line = LRC_LINE.exec(raw.trim());
    return line ? [{ raw: raw.trim(), text: line[1] }] : [];
  });
  const kept = withoutCredits(lines);
  return kept.length ? { format: "lrc", text: `${kept.map((line) => line.raw).join("\n")}\n` } : null;
}

export function lyricsFrom({ uncollected, nolyric, pureMusic, yrc, lrc }) {
  // These replies carry placeholder text such as "暂无歌词" or "纯音乐，请欣赏".
  if (uncollected || nolyric || pureMusic) return null;
  return wordLyrics(withoutCredits((yrc?.lyric ?? "").split(/\r?\n/).flatMap(yrcLine))) ?? lineTimed(lrc?.lyric ?? "");
}
