// SPDX-License-Identifier: AGPL-3.0-only
// Writes a ustar archive with nothing in it that depends on the machine.
const BLOCK = 512;
const octal = (value, width) => `${value.toString(8).padStart(width - 1, "0")}\0`;

function header(path, size) {
  // A long path is split at a slash into a prefix of up to 155 bytes and a name of up to 100.
  const cut = Buffer.byteLength(path) <= 100 ? -1 : path.indexOf("/", path.length - 101);
  const prefix = path.slice(0, Math.max(cut, 0));
  const name = path.slice(cut + 1);
  if (Buffer.byteLength(name) > 100 || Buffer.byteLength(prefix) > 155) throw new Error(`The path is too long to pack: ${path}`);
  const block = Buffer.alloc(BLOCK);
  block.write(name, 0);
  block.write(octal(0o644, 8), 100);
  block.write(octal(0, 8), 108);
  block.write(octal(0, 8), 116);
  block.write(octal(size, 12), 124);
  block.write(octal(0, 12), 136);
  block.write("        0", 148);
  block.write("ustar\x0000", 257);
  block.write(prefix, 345);
  block.write(`${octal(block.reduce((sum, byte) => sum + byte), 7)} `, 148);
  return block;
}

export function writeTar(files) {
  const sorted = files.toSorted((a, b) => (a.path < b.path ? -1 : 1));
  return Buffer.concat([
    ...sorted.flatMap(({ path, data }) => [header(path, data.length), data, Buffer.alloc(-data.length & (BLOCK - 1))]),
    Buffer.alloc(BLOCK * 2),
  ]);
}
