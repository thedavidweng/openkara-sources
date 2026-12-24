// SPDX-License-Identifier: AGPL-3.0-only
// Converts QQ Music lyrics to the protocol 2.2 `Lyrics` shape: QRC becomes
// word-timed TTML, plain LRC stays LRC.

import { decodeQrc } from "./qrc.mjs";

const QRC_LINE = /^\[(\d+),(\d+)\](.*)$/;
const QRC_WORD = /(.*?)\((\d+),(\d+)\)/g;
const LRC_LINE = /^\[\d+:\d+(?:[.:]\d+)?\](.*)$/;
// "词：…", "制作人 Produced by：…" and the like. A singer's name before a colon belongs to the song.
const CREDIT =
  /^(?=[^：:]{1,60}[：:])[^：:]*(?:词|曲|编|制作|监制|录音|录制|混音|母带|和声|和音|合声|伴唱|演唱|原唱|翻唱|歌手|吉他|贝斯|鼓|琴|键盘|弦|笛|箫|琵琶|二胡|萨克斯|乐|出品|发行|企划|策划|统筹|推广|设计|总监|工程|版权|\b(?:OP|SP|PGM)\b|by\b|lyric|compos|arrang|produc|mix|master|vocal|guitar|bass|drum|keyboard|piano|string|record|engineer|studio|publish|music)/i;
// What QQ Music sends in place of the lyrics of an instrumental.
const INSTRUMENTAL = /没有填词的纯音乐/;
const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };

const escapeXml = (text) => text.replace(/[&<>"]/g, (char) => ESCAPES[char]);
const seconds = (ms) => `${(ms / 1000).toFixed(3)}s`;

// The first lines name the song and its makers; QQ Music times them like lyrics.
function withoutCredits(lines) {
  const credit = (n) => n < lines.length && CREDIT.test(lines[n].text);
  let first = lines[0]?.text.includes(" - ") && credit(1) ? 1 : 0;
  while (credit(first)) first++;
  return lines.slice(first);
}

function qrcLine(raw) {
  const line = QRC_LINE.exec(raw.trim());
  if (!line) return null;
  const words = [];
  for (const [, text, start, length] of line[3].matchAll(QRC_WORD)) {
    if (text.trim()) words.push({ start: Number(start), end: Number(start) + Number(length), text });
    else if (words.length) words[words.length - 1].text += text;
  }
  const start = Number(line[1]);
  return words.length ? { start, end: start + Number(line[2]), words, text: words.map((word) => word.text).join("") } : null;
}

function wordSpan({ start, end, text }) {
  const [, lead, core, tail] = /^(\s*)(.*?)(\s*)$/s.exec(text);
  return `${lead}<span begin="${seconds(start)}" end="${seconds(end)}">${escapeXml(core)}</span>${tail}`;
}

export function qrcToTtml(qrc) {
  // QQ Music does not escape the attribute, so quotes can stand inside it.
  const content = /LyricContent="([\s\S]*)"\s*\/>/.exec(qrc)[1];
  const body = withoutCredits(content.split(/\r?\n/).map(qrcLine).filter(Boolean))
    .map((line) => `<p begin="${seconds(line.start)}" end="${seconds(line.end)}">${line.words.map(wordSpan).join("").trim()}</p>`)
    .join("");
  return body ? `<tt xmlns="http://www.w3.org/ns/ttml"><body><div>${body}</div></body></tt>` : null;
}

export function plainLrc(lrc) {
  const lines = lrc.split(/\r?\n/).flatMap((raw) => {
    const text = LRC_LINE.exec(raw.trim())?.[1];
    return text?.trim() ? [{ raw: raw.trim(), text }] : [];
  });
  const kept = withoutCredits(lines);
  return kept.length && !INSTRUMENTAL.test(kept[0].text) ? `${kept.map((line) => line.raw).join("\n")}\n` : null;
}

export function lyricsFrom({ lyric, qrc }) {
  if (!lyric) return null;
  if (qrc) {
    const text = qrcToTtml(decodeQrc(lyric));
    return text && { format: "ttml", text };
  }
  const text = plainLrc(openkara.encoding.utf8Decode(openkara.encoding.base64Decode(lyric)));
  return text && { format: "lrc", text };
}
