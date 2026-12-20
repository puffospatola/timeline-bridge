/**
 * Index of the objects in a Premiere project.
 *
 * A .prproj is a serialized graph: each object is a direct child of
 * <PremiereData> with an ObjectID (numeric) or ObjectUID (GUID) attribute;
 * the other objects point to it with ObjectRef / ObjectURef.
 */

export class ObjectTable {
  private readonly byId = new Map<string, Element>();
  private readonly byTag = new Map<string, Element[]>();
  /** Unresolved references found while reading. */
  readonly dangling = new Set<string>();

  constructor(root: Element) {
    for (let el = root.firstElementChild; el; el = el.nextElementSibling) {
      const id = el.getAttribute('ObjectID') ?? el.getAttribute('ObjectUID');
      if (id === null) continue;
      this.byId.set(id, el);
      const list = this.byTag.get(el.tagName);
      if (list) list.push(el);
      else this.byTag.set(el.tagName, [el]);
    }
  }

  get size(): number {
    return this.byId.size;
  }

  get(id: string | null | undefined): Element | null {
    if (!id) return null;
    return this.byId.get(id) ?? null;
  }

  /** Resolves the reference element (ObjectRef/ObjectURef) to the object it points to. */
  deref(ref: Element | null | undefined): Element | null {
    if (!ref) return null;
    const id = ref.getAttribute('ObjectRef') ?? ref.getAttribute('ObjectURef');
    if (id === null) return null;
    const target = this.byId.get(id);
    if (!target) this.dangling.add(id);
    return target ?? null;
  }

  /** All top-level objects with the given tag (definitions only, not references). */
  ofTag(tag: string): Element[] {
    return this.byTag.get(tag) ?? [];
  }
}

/** First direct child with the given tag. */
export function child(el: Element | null | undefined, tag: string): Element | null {
  if (!el) return null;
  for (let c = el.firstElementChild; c; c = c.nextElementSibling) {
    if (c.tagName === tag) return c;
  }
  return null;
}

/** Direct children with the given tag. */
export function children(el: Element | null | undefined, tag?: string): Element[] {
  const out: Element[] = [];
  if (!el) return out;
  for (let c = el.firstElementChild; c; c = c.nextElementSibling) {
    if (!tag || c.tagName === tag) out.push(c);
  }
  return out;
}

/** Path of direct children separated by "/" (e.g. "ClipTrackItem/TrackItem/Start"). */
export function at(el: Element | null | undefined, path: string): Element | null {
  let cur: Element | null = el ?? null;
  for (const part of path.split('/')) {
    cur = child(cur, part);
    if (!cur) return null;
  }
  return cur;
}

export function textAt(el: Element | null | undefined, path: string): string | null {
  const t = at(el, path);
  return t ? (t.textContent ?? '').trim() : null;
}

/** Reads the node properties (Node/Properties) as a key → text map. */
export function nodeProperties(el: Element | null | undefined): Map<string, string> {
  const map = new Map<string, string>();
  const props = at(el, 'Node/Properties');
  for (const p of children(props)) map.set(p.tagName, (p.textContent ?? '').trim());
  return map;
}

export function parseBool(text: string | null | undefined): boolean | null {
  if (text == null) return null;
  const t = text.trim().toLowerCase();
  if (t === 'true' || t === '1') return true;
  if (t === 'false' || t === '0') return false;
  return null;
}

/** "0,0,1920,1080" → { width: 1920, height: 1080 } */
export function parseRect(text: string | null | undefined): { width: number; height: number } | null {
  if (!text) return null;
  const parts = text.split(',').map((s) => Number(s.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  const width = parts[2] - parts[0];
  const height = parts[3] - parts[1];
  return width > 0 && height > 0 ? { width, height } : null;
}

/** "1,1" or "1000000,1000000" → reduced ratio. */
export function parseRatio(text: string | null | undefined): { num: number; den: number } | null {
  if (!text) return null;
  const m = /^\s*(\d+)\s*[,:/]\s*(\d+)\s*$/.exec(text);
  if (!m) return null;
  let a = Number(m[1]);
  let b = Number(m[2]);
  if (a <= 0 || b <= 0) return null;
  const g = (x: number, y: number): number => (y === 0 ? x : g(y, x % y));
  const d = g(a, b);
  a /= d;
  b /= d;
  return { num: a, den: b };
}
