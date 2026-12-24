// SPDX-License-Identifier: AGPL-3.0-only
// Converts KRC, KuGou's word-timed lyrics, to TTML. The KRC key and word
// layout follow bitbyte404/mygo-music-kugou-lite (MIT, see NOTICE).

import { unzlibSync } from "fflate";

const KEY = [64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105];
const HEADER = 4; // "krc1"
const LINE = /^\[(\d+),(\d+)\](.*)$/;
const WORD = /<(\d+),(\d+),-?\d+>([^<]*)/g;
// "词：…", "制作人 Produced by：…" and the like. A singer's name before a colon belongs to the song.
const CREDIT =
  /^(?=[^：:]{1,60}[：:])[^：:]*(?:词|曲|编|制作|监制|录音|录制|混音|母带|和声|和音|合声|伴唱|演唱|原唱|翻唱|歌手|吉他|贝斯|鼓|琴|键盘|弦|笛|箫|琵琶|二胡|萨克斯|乐|出品|发行|企划|策划|统筹|推广|设计|总监|工程|版权|\b(?:OP|SP|PGM)\b|by\b|lyric|compos|arrang|produc|mix|master|vocal|guitar|bass|drum|keyboard|piano|string|record|engineer|studio|publish|music)/i;
const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };

const escapeXml = (text) => text.replace(/[&<>"]/g, (char) => ESCAPES[char]);
const seconds = (ms) => `${(ms / 1000).toFixed(3)}s`;

export function decodeKrc(content) {
  const packed = openkara.encoding.base64Decode(content).slice(HEADER);
  for (let i = 0; i < packed.length; i++) packed[i] ^= KEY[i % KEY.length];
  return openkara.encoding.utf8Decode(unzlibSync(packed));
}

function parseLine(raw) {
  const line = LINE.exec(raw.trim());
  if (!line) return null;
  const start = Number(line[1]);
  const words = [];
  for (const [, offset, length, text] of line[3].matchAll(WORD)) {
    if (text.trim()) words.push({ start: start + Number(offset), end: start + Number(offset) + Number(length), text });
    else if (words.length) words[words.length - 1].text += text;
  }
  return words.length ? { start, end: start + Number(line[2]), words, text: words.map((word) => word.text).join("") } : null;
}

function wordSpan({ start, end, text }) {
  const [, lead, core, tail] = /^(\s*)(.*?)(\s*)$/s.exec(text);
  return `${lead}<span begin="${seconds(start)}" end="${seconds(end)}">${escapeXml(core)}</span>${tail}`;
}

// The first lines name the song and its makers; KuGou times them like lyrics.
export function krcToTtml(krc) {
  const lines = krc.split(/\r?\n/).map(parseLine).filter(Boolean);
  const credit = (n) => n < lines.length && CREDIT.test(lines[n].text);
  let first = lines[0]?.text.includes(" - ") && credit(1) ? 1 : 0;
  while (credit(first)) first++;
  const body = lines
    .slice(first)
    .map((line) => `<p begin="${seconds(line.start)}" end="${seconds(line.end)}">${line.words.map(wordSpan).join("").trim()}</p>`)
    .join("");
  return body ? `<tt xmlns="http://www.w3.org/ns/ttml"><body><div>${body}</div></body></tt>` : null;
}
