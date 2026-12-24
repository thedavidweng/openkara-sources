// SPDX-License-Identifier: AGPL-3.0-only
// Reads KRC, KuGou's word-timed lyrics. The key and the word layout follow
// bitbyte404/mygo-music-kugou-lite (MIT, see NOTICE).

import { unzlibSync } from "fflate";
import { withoutCredits, wordLyrics } from "openkara-source-kit";

const KEY = [64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105];
const HEADER = 4; // "krc1"
const LINE = /^\[(\d+),(\d+)\](.*)$/;
const WORD = /<(\d+),(\d+),-?\d+>([^<]*)/g;

function decode(content) {
  const packed = openkara.encoding.base64Decode(content).slice(HEADER);
  for (let i = 0; i < packed.length; i++) packed[i] ^= KEY[i % KEY.length];
  return openkara.encoding.utf8Decode(unzlibSync(packed));
}

function parseLine(raw) {
  const line = LINE.exec(raw.trim());
  if (!line) return [];
  const start = Number(line[1]);
  const words = [...line[3].matchAll(WORD)].map(([, offset, length, text]) => ({
    start: start + Number(offset),
    end: start + Number(offset) + Number(length),
    text,
  }));
  return [{ start, end: start + Number(line[2]), words }];
}

export const krcLyrics = (content) => wordLyrics(withoutCredits(decode(content).split(/\r?\n/).flatMap(parseLine)));
