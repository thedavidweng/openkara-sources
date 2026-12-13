// SPDX-License-Identifier: AGPL-3.0-only
import { fail } from "./errors.mjs";
import { descendants } from "./xml.mjs";

const WINDOW = 65536;
const MAX_XML = 1024 * 1024;
const MAX_READ = 2 * 1024 * 1024;
const MAX_SCAN = 8 * 1024 * 1024;
const invalid = () => fail("invalid_response", "KaraFun returned an invalid song container.");
const u32 = (bytes, offset) =>
  bytes[offset] * 0x1000000 + bytes[offset + 1] * 65536 +
  bytes[offset + 2] * 256 + bytes[offset + 3];

export function validateStream(url) {
  if (typeof url !== "string" || url.length > 8192 ||
      !/^https:\/\/kf\.assets\.recis\.io\/[^\s\\#]*\.kit(?:\?[^\s\\#]*)?$/.test(url))
    invalid();
}

export async function readKit(host, url, current) {
  validateStream(url);
  let window = new Uint8Array(), windowStart = 0, total = null, downloaded = 0;
  async function read(offset, size) {
    if (offset + size > MAX_SCAN || (total !== null && offset + size > total)) invalid();
    const result = new Uint8Array(size);
    let copied = 0;
    while (copied < size) {
      const at = offset + copied;
      if (at < windowStart || at >= windowStart + window.length) {
        if (downloaded + WINDOW > MAX_READ) invalid();
        const end = total === null ? at + WINDOW - 1 : Math.min(at + WINDOW - 1, total - 1);
        let response;
        try {
          response = await host.request({
            url, headers: { Range: `bytes=${at}-${end}` }, responseType: "bytes",
          });
        } catch {
          current();
          fail("network", "KaraFun song container request failed.");
        }
        current();
        const header = Object.entries(response.headers ?? {})
          .find(([key]) => key.toLowerCase() === "content-range")?.[1];
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(header ?? "");
        if (response.status !== 206 || !range || !(response.body instanceof Uint8Array)) invalid();
        const [from, to, length] = range.slice(1).map(Number);
        if (!Number.isSafeInteger(length) || length <= 0 || from !== at ||
            to !== Math.min(end, length - 1) || to < from ||
            response.body.length !== to - from + 1 ||
            (total !== null && length !== total)) invalid();
        total = length;
        window = response.body;
        windowStart = at;
        downloaded += window.length;
      }
      const length = Math.min(size - copied, windowStart + window.length - at);
      result.set(window.subarray(at - windowStart, at - windowStart + length), copied);
      copied += length;
    }
    return result;
  }
  // The fourth header byte is the directory entry count.
  const header = await read(0, 4);
  if (header[0] !== 1 || header[1] !== 206 || header[2] !== 215 || !header[3]) invalid();
  const directory = new Map();
  let position = 4;
  while (directory.size < header[3]) {
    const entry = await read(position, 5), id = entry[0];
    if (!id || directory.has(id) || !u32(entry, 1)) invalid();
    directory.set(id, u32(entry, 1));
    position += 5;
  }
  const xmlSize = directory.get(1);
  const minimumSize = 4 + 14 * directory.size + [...directory.values()].reduce((sum, size) => sum + size, 0);
  if (!xmlSize || xmlSize > MAX_XML || minimumSize > total) invalid();
  const xml = new Uint8Array(xmlSize), written = new Map();
  let received = 0;
  for (let chunks = 0; received < xmlSize; chunks++) {
    if (chunks >= 4096) invalid();
    const header = await read(position, 9), id = header[0],
      size = u32(header, 1), offset = u32(header, 5);
    if (!directory.has(id) || !size || offset !== (written.get(id) ?? 0) ||
        offset + size > directory.get(id) ||
        position + 9 + size > total) invalid();
    written.set(id, offset + size);
    if (id === 1) {
      xml.set(await read(position + 9, size), offset);
      received += size;
    }
    position += 9 + size;
  }
  let xmlText;
  try { xmlText = host.encoding.utf8Decode(xml); } catch { invalid(); }
  return { xmlText, directory: [...directory], size: total };
}

export function stemsFrom(xml, request, directory) {
  const sizes = new Map(directory), used = new Set();
  const captions = descendants(request, "track").filter(n => n.attributes.type === "ld");
  const captionsByEntry = new Map();
  for (const caption of captions) {
    const entry = Number(caption.attributes.index);
    if (!captionsByEntry.has(entry)) captionsByEntry.set(entry, caption);
  }
  let lead = 0;
  const stems = [];
  for (const file of descendants(xml, "file")) {
    const { index, label = "" } = file.attributes;
    const match = /^(ins|bv|ld(?:_(.+))?)\.ogg$/.exec(label);
    if (!match) continue;
    const entry_id = Number(index);
    if (!sizes.has(entry_id) || entry_id === 1 || used.has(entry_id)) invalid();
    used.add(entry_id);
    const role = match[1] === "ins" ? "accompaniment" : match[1] === "bv" ? "backing_vocal" : "lead_vocal";
    const caption = role === "lead_vocal"
      ? captionsByEntry.get(entry_id)?.attributes.caption ??
        captions[lead]?.attributes.caption ?? match[2]?.replaceAll("_", " ") ?? null
      : null;
    stems.push({
      id: role === "lead_vocal" ? `lead_vocal_${lead++}` : role,
      entry_id, role, label: caption || null, file_extension: "ogg",
      content_type: "audio/ogg", size_bytes: sizes.get(entry_id),
    });
  }
  if (!stems.length || stems.length > 8 || !stems.some(s => s.role === "accompaniment") ||
      new Set(stems.map(s => s.id)).size !== stems.length) invalid();
  return stems;
}
