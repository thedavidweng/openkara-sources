export const stream = "https://kf.assets.recis.io/fixture_ogg_dq.kit";
export const syllable = (text, start = "00:00:01,000", end = "00:00:01,500") =>
  `<syllabe><start>${start}</start><end>${end}</end><text>${text}</text></syllabe>`;
export function songXml(kind = "duet", padding = "") {
  const duet = kind === "duet", backing = kind !== "two";
  return `<karaoke duration="180.5"><files><file index="2" label="ins.ogg"/>${backing ? '<file index="3" label="bv.ogg"/>' : ""}<file index="4" label="${duet ? "ld_Alice" : "ld"}.ogg"/>${duet ? '<file index="5" label="ld_Bob.ogg"/>' : ""}</files><kfntracks><kfntrack id="1" caption="${duet ? "Alice &amp; Co" : ""}" file_index="4"/>${duet ? '<kfntrack id="2" caption="Bob"/>' : ""}${backing ? '<kfntrack id="10" file_index="3"/>' : ""}</kfntracks><page kfntrackid="1"><line><word>${syllable("Hel")}${syllable("lo", "00:00:01,500", "00:00:02,000")}</word><word>${syllable("&amp; &lt;world&gt;", "00:00:02,000", "00:00:03,000")}</word></line></page>${duet ? `<page kfntrackid="2"><line><word>${syllable("Second", "00:00:04,000", "00:00:05,000")}</word></line></page>` : ""}${backing ? `<page kfntrackid="10"><line><word>${syllable("Oh")}</word></line></page>` : ""}<!--${padding}--></karaoke>`;
}
const u32 = (value) => [
  Math.floor(value / 0x1000000) & 255, (value >>> 16) & 255,
  (value >>> 8) & 255, value & 255,
];
export function kitBytes(encode, xml = songXml(), options = {}) {
  const bytes = encode(xml);
  const entries = [[1, bytes.length], [2, 90000], [3, 80000], [4, 70000], [5, 60000]];
  const header = [1, 206, 215, 14, ...entries.flatMap(([id, size]) => [id, ...u32(size)])];
  const split = options.split ?? Math.floor(bytes.length / 2);
  const chunks = [
    [1, split, bytes.subarray(split)],
    [2, 0, new Uint8Array(options.audioPadding ?? 66000)],
    [1, 0, bytes.subarray(0, split)],
  ];
  const total = header.length + chunks.reduce((n, c) => n + 9 + c[2].length, 0);
  const result = new Uint8Array(total);
  result.set(header);
  let offset = header.length;
  for (const [id, start, data] of chunks) {
    result.set([id, ...u32(data.length), ...u32(start)], offset);
    result.set(data, offset + 9);
    offset += 9 + data.length;
  }
  return result;
}
export function rangeReply(bytes, wire) {
  const match = /^bytes=(\d+)-(\d+)$/.exec(wire.headers.Range);
  if (!match || wire.responseType !== "bytes") throw new Error("Expected bounded binary range");
  const start = Number(match[1]), end = Math.min(Number(match[2]), bytes.length - 1);
  return {
    status: 206,
    headers: { "content-range": `bytes ${start}-${end}/${bytes.length}` },
    body: bytes.slice(start, end + 1),
  };
}
