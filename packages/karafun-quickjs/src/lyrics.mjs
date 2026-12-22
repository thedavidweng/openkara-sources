// SPDX-License-Identifier: AGPL-3.0-only
import { child, children, descendants, valueOf } from "./xml.mjs";
import { fail } from "./errors.mjs";

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const ESCAPABLE = /[&<>"]/g;
const escape = (text) =>
  !text.includes("&") && !text.includes("<") && !text.includes(">") && !text.includes('"')
    ? text
    : text.replace(ESCAPABLE, (char) => ESCAPES[char]);
function timestamp(text) {
  const match = /^(\d{2}):([0-5]\d):([0-5]\d),(\d{3})$/.exec(text);
  if (!match) fail("invalid_response", "KaraFun returned invalid lyric timing.");
  return ((Number(match[1]) * 60 + Number(match[2])) * 60 + Number(match[3])) * 1000 + Number(match[4]);
}
const clock = (ms) => `${String(Math.floor(ms / 3600000)).padStart(2, "0")}:${String(Math.floor(ms / 60000) % 60).padStart(2, "0")}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`;

function timedLine(line, mapping) {
  const words = children(line, "word").map(word => children(word, "syllabe").map(s => {
    if (!child(s, "start") && !child(s, "end")) return null;
    return {
      start: timestamp(valueOf(s, "start")), end: timestamp(valueOf(s, "end")),
      text: valueOf(s, "text"),
    };
  }).filter(s => s?.text)).filter(word => word.length);
  const tokens = words.flatMap((word, i) => word.map((token, j) => ({
    ...token, text: token.text + (j === word.length - 1 && i < words.length - 1 ? " " : ""),
  })));
  if (!tokens.length) return null;
  for (let i = 0; i < tokens.length; i++)
    if (tokens[i].end < tokens[i].start || (i && tokens[i].start < tokens[i - 1].start))
      fail("invalid_response", "KaraFun returned invalid lyric timing.");
  return {
    start: tokens[0].start, end: Math.max(...tokens.map(t => t.end)),
    tokens, agent: mapping?.agent ?? null, backing: mapping?.backing ?? false, bg: [],
  };
}
const spans = (tokens) => tokens.map(t => `<span begin="${clock(t.start)}" end="${clock(t.end)}">${escape(t.text)}</span>`).join("");

export function lyricsFrom(song, stems) {
  // <mods> repeats the lyrics for each way to split a duet.
  const xml = song.name === "karaoke" ? song : descendants(song, "karaoke")[0];
  const leads = stems.filter(s => s.role === "lead_vocal"), assigned = new Set(), mapping = new Map(),
    stemsByEntry = new Map(stems.map(s => [s.entry_id, s]));
  const tracks = descendants(xml, "kfntrack");
  for (const track of tracks) {
    if (track.attributes.id === "10") continue;
    const lead = leads.find(s => s.entry_id === Number(track.attributes.file_index));
    if (lead) assigned.add(lead.entry_id);
  }
  const agents = [];
  for (const track of tracks) {
    const { id, file_index, caption } = track.attributes;
    const file = stemsByEntry.get(Number(file_index));
    if (id === "10" || file?.role === "backing_vocal") {
      mapping.set(id, { backing: true });
      continue;
    }
    const lead = file?.role === "lead_vocal" ? file : leads.find(s => !assigned.has(s.entry_id));
    if (!lead) continue;
    assigned.add(lead.entry_id);
    const agent = `v${leads.indexOf(lead) + 1}`;
    mapping.set(id, { agent });
    if (!agents.some(a => a.id === agent)) agents.push({ id: agent, name: caption || lead.label || "" });
  }
  agents.sort((a, b) => a.id.localeCompare(b.id));
  const lines = descendants(xml, "page").flatMap(page =>
    children(page, "line").map(line => timedLine(line, mapping.get(page.attributes.kfntrackid))).filter(Boolean));
  if (!lines.length) return null;
  const primary = lines.filter(line => !line.backing);
  const dedicated = [];
  for (const bg of lines.filter(line => line.backing)) {
    const target = primary.find(line => line.start <= bg.start && line.end > bg.start);
    if (target) { target.bg.push(...bg.tokens); target.end = Math.max(target.end, bg.end); }
    else dedicated.push(bg);
  }
  const display = [...primary, ...dedicated].sort((a, b) => a.start - b.start);
  const body = display.map(line => {
    // Dedicated backing lines need display text as well as x-bg timed tokens.
    const content = line.backing
      ? `${escape(line.tokens.map(t => t.text).join(""))}<span ttm:role="x-bg">${spans(line.tokens)}</span>`
      : spans(line.tokens) + (line.bg.length ? `<span ttm:role="x-bg">${spans(line.bg)}</span>` : "");
    return `<p begin="${clock(line.start)}" end="${clock(line.end)}"${line.agent ? ` ttm:agent="${line.agent}"` : ""}>${content}</p>`;
  }).join("");
  const metadata = agents.map(a => `<ttm:agent xml:id="${a.id}" type="person"><ttm:name>${escape(a.name)}</ttm:name></ttm:agent>`).join("");
  return { format: "ttml", text: `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata"><head><metadata>${metadata}</metadata></head><body><div>${body}</div></body></tt>` };
}
