/**
 * XML building and serialization.
 * Builds a lightweight tree (XNode) and serializes it with indentation, so
 * exporters can order the children according to the required content model
 * before writing.
 */

export type AttrValue = string | number | boolean | undefined | null;

export interface XNode {
  name: string;
  attrs: [string, string][];
  children: XNode[];
  text?: string;
}

// Characters not allowed in XML 1.0 (C0 controls except TAB/LF/CR, lone surrogates, FFFE/FFFF).
const INVALID_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

export function sanitize(text: string): string {
  return text.replace(INVALID_XML_CHARS, '');
}

export function escapeText(text: string): string {
  return sanitize(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function escapeAttr(text: string): string {
  return escapeText(text).replace(/"/g, '&quot;').replace(/\t/g, '&#9;').replace(/\n/g, '&#10;').replace(/\r/g, '&#13;');
}

/** Creates an element. undefined/null attributes are omitted; booleans become "1"/"0". */
export function el(name: string, attrs?: Record<string, AttrValue> | null, children?: (XNode | null | undefined | false)[]): XNode {
  const list: [string, string][] = [];
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null) continue;
      list.push([k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v)]);
    }
  }
  return { name, attrs: list, children: (children ?? []).filter((c): c is XNode => !!c) };
}

/** Text-only element, e.g. <name>Clip</name>. */
export function leaf(name: string, text: string | number, attrs?: Record<string, AttrValue> | null): XNode {
  const node = el(name, attrs);
  node.text = String(text);
  return node;
}

export interface SerializeOptions {
  doctype?: string;
  indent?: string;
}

export function serialize(root: XNode, options: SerializeOptions = {}): string {
  const indent = options.indent ?? '\t';
  const out: string[] = ['<?xml version="1.0" encoding="UTF-8"?>'];
  if (options.doctype) out.push(`<!DOCTYPE ${options.doctype}>`);
  const write = (node: XNode, depth: number) => {
    const pad = indent.repeat(depth);
    const attrs = node.attrs.map(([k, v]) => ` ${k}="${escapeAttr(v)}"`).join('');
    if (node.text !== undefined && node.children.length === 0) {
      out.push(`${pad}<${node.name}${attrs}>${escapeText(node.text)}</${node.name}>`);
    } else if (node.children.length === 0) {
      out.push(`${pad}<${node.name}${attrs}/>`);
    } else {
      out.push(`${pad}<${node.name}${attrs}>`);
      for (const c of node.children) write(c, depth + 1);
      out.push(`${pad}</${node.name}>`);
    }
  };
  write(root, 0);
  return out.join('\n') + '\n';
}

/** Converts a local file path (macOS, Linux or Windows) to a file: URL. */
export function pathToFileUrl(path: string, withLocalhost: boolean): string {
  let p = path.replace(/\\/g, '/');
  let prefix = '';
  const drive = /^([A-Za-z]):\//.exec(p);
  if (drive) {
    prefix = `/${drive[1].toUpperCase()}:`;
    p = p.slice(2);
  } else if (p.startsWith('//')) {
    // UNC network path: //server/share/...
    const parts = p.slice(2).split('/');
    const host = parts.shift() ?? '';
    const encoded = parts.map((s) => encodeURIComponent(s)).join('/');
    return `file://${encodeURIComponent(host)}/${encoded}`;
  }
  if (!p.startsWith('/')) p = '/' + p;
  const encoded = p
    .split('/')
    .map((seg) => encodeURIComponent(seg).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()))
    .join('/');
  return `file://${withLocalhost ? 'localhost' : ''}${prefix}${encoded}`;
}

/** Applies the path remapping rules (prefix → new prefix). */
export function remapPath(path: string, rules: { from: string; to: string }[] | undefined): string {
  if (!rules) return path;
  for (const r of rules) {
    const from = r.from.trim();
    if (!from) continue;
    const norm = (s: string) => s.replace(/\\/g, '/');
    if (norm(path).toLowerCase().startsWith(norm(from).toLowerCase())) {
      return r.to.trim() + norm(path).slice(norm(from).length);
    }
  }
  return path;
}
