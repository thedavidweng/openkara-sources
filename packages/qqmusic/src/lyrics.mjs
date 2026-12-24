// SPDX-License-Identifier: AGPL-3.0-only
// Reads QQ Music lyrics: QRC becomes word-timed TTML, plain LRC stays LRC.

import { withoutCredits, wordLyrics } from "openkara-source-kit";
import { decodeQrc } from "./qrc.mjs";

const QRC_LINE = /^\[(\d+),(\d+)\](.*)$/;
const QRC_WORD = /(.*?)\((\d+),(\d+)\)/g;
const LRC_LINE = /^\[\d+:\d+(?:[.:]\d+)?\](.*)$/;
// What QQ Music sends in place of the lyrics of an instrumental.
const INSTRUMENTAL = /没有填词的纯音乐/;

function qrcLine(raw) {
  const line = QRC_LINE.exec(raw.trim());
  if (!line) return [];
  const words = [...line[3].matchAll(QRC_WORD)].map(([, text, start, length]) => ({ start: Number(start), end: Number(start) + Number(length), text }));
  return [{ start: Number(line[1]), end: Number(line[1]) + Number(line[2]), words }];
}

function wordTimed(qrc) {
  // QQ Music does not escape the attribute, so quotes can stand inside it.
  const content = /LyricContent="([\s\S]*)"\s*\/>/.exec(qrc)[1];
  return wordLyrics(withoutCredits(content.split(/\r?\n/).flatMap(qrcLine)));
}

function lineTimed(lrc) {
  const lines = lrc.split(/\r?\n/).flatMap((raw) => {
    const line = LRC_LINE.exec(raw.trim());
    return line ? [{ raw: raw.trim(), text: line[1] }] : [];
  });
  const kept = withoutCredits(lines);
  if (!kept.length || INSTRUMENTAL.test(kept[0].text)) return null;
  return { format: "lrc", text: `${kept.map((line) => line.raw).join("\n")}\n` };
}

export function lyricsFrom({ lyric, qrc }) {
  if (!lyric) return null;
  return qrc ? wordTimed(decodeQrc(lyric)) : lineTimed(openkara.encoding.utf8Decode(openkara.encoding.base64Decode(lyric)));
}
