// SPDX-License-Identifier: AGPL-3.0-only
// Decrypts QRC, QQ Music's word-timed lyrics: zlib data under three passes of a
// DES variant (decrypt, encrypt, decrypt) whose S-boxes differ from the
// standard in places. Tables and bit order follow Lorpaves/mygo-music-qqmusic
// (AGPL-3.0, see NOTICE). Bit positions count from the lowest of 64.

import { unzlibSync } from "fflate";

const IP = [
  6, 14, 22, 30, 38, 46, 54, 62, 4, 12, 20, 28, 36, 44, 52, 60, 2, 10, 18, 26, 34, 42, 50, 58, 0, 8, 16, 24, 32, 40, 48, 56,
  7, 15, 23, 31, 39, 47, 55, 63, 5, 13, 21, 29, 37, 45, 53, 61, 3, 11, 19, 27, 35, 43, 51, 59, 1, 9, 17, 25, 33, 41, 49, 57,
];
const FP = [
  24, 56, 16, 48, 8, 40, 0, 32, 25, 57, 17, 49, 9, 41, 1, 33, 26, 58, 18, 50, 10, 42, 2, 34, 27, 59, 19, 51, 11, 43, 3, 35,
  28, 60, 20, 52, 12, 44, 4, 36, 29, 61, 21, 53, 13, 45, 5, 37, 30, 62, 22, 54, 14, 46, 6, 38, 31, 63, 23, 55, 15, 47, 7, 39,
];
const P = [16, 25, 12, 11, 3, 20, 4, 15, 31, 17, 9, 6, 27, 14, 1, 22, 30, 24, 8, 18, 0, 5, 29, 23, 13, 19, 2, 26, 10, 21, 28, 7];
const PC1 = [
  7, 15, 23, 31, 39, 47, 55, 63, 6, 14, 22, 30, 38, 46, 54, 62, 5, 13, 21, 29, 37, 45, 53, 61, 4, 12, 20, 28,
  1, 9, 17, 25, 33, 41, 49, 57, 2, 10, 18, 26, 34, 42, 50, 58, 3, 11, 19, 27, 35, 43, 51, 59, 36, 44, 52, 60,
];
const PC2 = [
  42, 39, 45, 32, 55, 51, 53, 28, 41, 50, 35, 46, 33, 37, 44, 52, 30, 48, 40, 49, 29, 36, 43, 54,
  15, 4, 25, 19, 9, 1, 26, 16, 5, 11, 23, 8, 12, 7, 17, 0, 22, 3, 10, 14, 6, 20, 27, 24,
];
// Four rows of sixteen hex digits a box.
const S_BOXES = [
  "e4d12fb83a6c5907" + "0f74e2d1a6cb9538" + "41e8d62bfc973a50" + "fc8249175b3ea06d",
  "f18e6b34972dc05a" + "3d47f28fc01a69b5" + "0e7ba4d158c6932f" + "d8a13f42b67c05e9",
  "a09e63f51dc7b428" + "d709346a285ecbf1" + "d6498f30b12c5ae7" + "1ad069874fe3b52c",
  "7de3069a1285bc4f" + "d8b56f03472c1ae9" + "a690cb7df13e5284" + "3f06aad8945bc72e",
  "2c417ab6853fd0e9" + "eb2c47d150fa3986" + "421bad78f9c5630e" + "b8c71e2d6f09a453",
  "c1af92680d34e75b" + "af427c9561de0b38" + "9ef528c3704a1db6" + "432c95fabe17608d",
  "4b2ef08d3c975a61" + "d0b7491ae35c2f86" + "14bdc37eaf680592" + "6bd814a7950fe23c",
  "d2846fb1a93e50c7" + "1fd8a374c56b0e92" + "7b419ce206adf358" + "21e74a8dfc90356b",
];
const ROTATIONS = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1];

const bit = (high, low, position) => (position > 31 ? high >>> (position - 32) : low >>> position) & 1;
const pick = (high, low, positions) => positions.reduce((out, position) => (out << 1) | bit(high, low, position), 0);

// Each box's output for its six input bits, already moved to its place by P.
const SP = S_BOXES.map((box, n) =>
  Uint32Array.from({ length: 64 }, (_, input) => {
    const row = ((input & 32) >> 4) | (input & 1);
    const value = parseInt(box[row * 16 + ((input >> 1) & 15)], 16);
    return pick(0, value << (28 - 4 * n), P);
  }),
);

const word = (bytes, at) => bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24);

// Sixteen round keys of eight six-bit groups.
function schedule(text) {
  const key = Uint8Array.from(text, (char) => char.charCodeAt(0));
  const [high, low] = [word(key, 0), word(key, 4)];
  let left = pick(high, low, PC1.slice(0, 28));
  let right = pick(high, low, PC1.slice(28));
  return ROTATIONS.map((shift) => {
    left = ((left << shift) | (left >>> (28 - shift))) & 0xfffffff;
    right = ((right << shift) | (right >>> (28 - shift))) & 0xfffffff;
    // This variant reads the right half one bit low, and 0 for the first.
    const bits = PC2.map((at) => (at > 27 ? (left >>> (at - 28)) & 1 : at > 0 ? (right >>> (at - 1)) & 1 : 0));
    return Array.from({ length: 8 }, (_, group) => bits.slice(group * 6, group * 6 + 6).reduce((n, b) => (n << 1) | b, 0));
  });
}
const ROUNDS = [
  ...schedule("!@#)(NHL").reverse(),
  null,
  ...schedule("123ZXC!@"),
  null,
  ...schedule("!@#)(*$%").reverse(),
];

const [IP_HIGH, IP_LOW, FP_HIGH, FP_LOW] = [IP.slice(0, 32), IP.slice(32), FP.slice(0, 32), FP.slice(32)];

function decryptBlock(bytes, at) {
  const [high, low] = [word(bytes, at), word(bytes, at + 4)];
  let left = pick(high, low, IP_HIGH);
  let right = pick(high, low, IP_LOW);
  for (const key of ROUNDS) {
    // Between passes the final and initial permutations cancel out; the swap stays.
    if (!key) {
      [left, right] = [right, left];
      continue;
    }
    let mixed = left;
    for (let box = 0; box < 8; box++) {
      const turn = (27 - 4 * box) & 31;
      mixed ^= SP[box][(((right >>> turn) | (right << (32 - turn))) & 63) ^ key[box]];
    }
    left = right;
    right = mixed;
  }
  const out = [pick(right, left, FP_HIGH), pick(right, left, FP_LOW)];
  for (let n = 0; n < 8; n++) bytes[at + n] = out[n >> 2] >>> (8 * (n & 3));
}

export function decodeQrc(hex) {
  const bytes = openkara.encoding.hexDecode(hex);
  for (let at = 0; at < bytes.length; at += 8) decryptBlock(bytes, at);
  return openkara.encoding.utf8Decode(unzlibSync(bytes));
}
