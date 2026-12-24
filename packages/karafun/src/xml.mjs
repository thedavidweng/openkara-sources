// SPDX-License-Identifier: AGPL-3.0-only
import { fail } from "./errors.mjs";

const invalid = () => fail("invalid_response", "KaraFun returned invalid XML.");
const NAME = "[A-Za-z_][A-Za-z0-9_.:-]*";
const OPEN = new RegExp(`^(${NAME})([\\s\\S]*)$`);
const ATTRIBUTE = new RegExp(
  `\\s+(${NAME})\\s*=\\s*(?:"([^"]*)"|'([^']*)')`,
  "y",
);
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const WHITESPACE = /\s+/y;

function decode(value) {
  if (!value.includes("&")) return value;
  return value.replace(/&([^;]*);|&/g, (whole, entity) => {
    if (Object.hasOwn(ENTITIES, entity)) return ENTITIES[entity];
    if (!/^#(?:[0-9]+|x[0-9a-fA-F]+)$/.test(entity ?? "")) invalid();
    const code =
      entity[1] === "x"
        ? parseInt(entity.slice(2), 16)
        : Number(entity.slice(1));
    if (
      !(
        code === 9 ||
        code === 10 ||
        code === 13 ||
        (code >= 32 && code <= 0xd7ff) ||
        (code >= 0xe000 && code <= 0xfffd) ||
        (code >= 0x10000 && code <= 0x10ffff)
      )
    )
      invalid();
    return String.fromCodePoint(code);
  });
}

export function parseXml(input) {
  if (typeof input !== "string" || input.length > 2 * 1024 * 1024) invalid();
  const document = { children: [] },
    stack = [document];
  const tokens =
    /<!--[\s\S]*?-->|<\?xml\s[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<\/[^<>]*>|<(?:[^<>"']|"[^"]*"|'[^']*')*>|[^<]+/gy;
  let offset = 0,
    count = 0;
  while (offset < input.length) {
    tokens.lastIndex = offset;
    const match = tokens.exec(input);
    if (!match) invalid();
    const token = match[0],
      parent = stack[stack.length - 1];
    offset = tokens.lastIndex;
    if (++count > 50000) invalid();
    if (token.startsWith("<!--") || token.startsWith("<?xml")) continue;
    if (token.startsWith("<![CDATA[")) {
      if (stack.length === 1) invalid();
      parent.children.push(token.slice(9, -3));
    } else if (token.startsWith("</")) {
      if (stack.length === 1 || token.slice(2, -1).trim() !== parent.name)
        invalid();
      stack.pop();
    } else if (token.startsWith("<")) {
      const selfClosing = token.endsWith("/>");
      const found = OPEN.exec(token.slice(1, selfClosing ? -2 : -1));
      if (!found || stack.length > 64) invalid();
      const node = {
        name: found[1],
        attributes: Object.create(null),
        children: [],
      };
      let rest = found[2],
        position = 0,
        attributes = 0;
      while (position < rest.length) {
        WHITESPACE.lastIndex = position;
        const trailing = WHITESPACE.exec(rest);
        if (trailing && position + trailing[0].length === rest.length) break;
        ATTRIBUTE.lastIndex = position;
        const attr = ATTRIBUTE.exec(rest);
        if (
          !attr ||
          ++attributes > 64 ||
          Object.hasOwn(node.attributes, attr[1]) ||
          attr[2]?.includes("<") ||
          attr[3]?.includes("<")
        )
          invalid();
        node.attributes[attr[1]] = decode(attr[2] ?? attr[3]);
        position = ATTRIBUTE.lastIndex;
      }
      parent.children.push(node);
      if (!selfClosing) stack.push(node);
    } else {
      if (stack.length === 1 && token.trim()) invalid();
      parent.children.push(decode(token));
    }
  }
  const roots = document.children.filter((item) => typeof item !== "string");
  if (stack.length !== 1 || roots.length !== 1) invalid();
  return roots[0];
}

export const children = (node, name) =>
  (node?.children ?? []).filter(
    (item) => typeof item !== "string" && (!name || item.name === name),
  );
export function child(node, name) {
  for (const item of node?.children ?? [])
    if (typeof item !== "string" && (!name || item.name === name)) return item;
  return null;
}
export function descendants(node, name) {
  const result = [],
    pending = node ? [node] : [];
  while (pending.length) {
    const current = pending.pop();
    if (!name || current.name === name) result.push(current);
    for (let i = current.children.length - 1; i >= 0; i--) {
      const nested = current.children[i];
      if (typeof nested !== "string") pending.push(nested);
    }
  }
  return result;
}
export function textOf(node) {
  if (!node?.children.length) return "";
  if (node.children.length === 1 && typeof node.children[0] === "string") return node.children[0];
  const parts = [],
    pending = node ? [...node.children].reverse() : [];
  while (pending.length) {
    const item = pending.pop();
    if (typeof item === "string") parts.push(item);
    else
      for (let i = item.children.length - 1; i >= 0; i--)
        pending.push(item.children[i]);
  }
  return parts.join("");
}
export const valueOf = (node, name) => textOf(child(node, name)).trim();
