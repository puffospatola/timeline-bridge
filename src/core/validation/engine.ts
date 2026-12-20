/**
 * Structural validation engine.
 *
 * Each format is described by a SchemaSpec: for every element, the content
 * model (same syntax as DTDs: "a? (b | c)* d+"), the allowed attributes with
 * their type and whether they are required, and the allowed text.
 * The content model is compiled into a regular expression over the sequence
 * of child names, so the order check is exact.
 * The schema can then add semantic checks (references, times…).
 */
import { checkWellFormed } from '../xml/parse';

export type AttrType = 'string' | 'time' | 'id' | 'idref' | 'idrefs' | 'nmtoken' | 'nmtokens' | 'int' | 'uint' | 'bool01' | 'enum' | 'url';

export interface AttrSpec {
  type?: AttrType;
  required?: boolean;
  values?: string[];
  /** For IDREFs: names of the elements it may point to. */
  refTo?: string[];
  fixed?: string;
}

export type TextType = 'string' | 'int' | 'uint' | 'boolTF' | 'enum' | 'url';

export interface ElementSpec {
  /** Content model; absent = empty (EMPTY). */
  content?: string;
  /** Required children (useful for "any order" models). */
  requiredChildren?: string[];
  /** Text: absent = not allowed. */
  text?: TextType;
  textValues?: string[];
  attrs?: Record<string, AttrSpec>;
  anyAttrs?: boolean;
}

export interface ValidationMessage {
  level: 'error' | 'warning';
  source: 'xml' | 'structure' | 'semantics' | 'schema';
  message: string;
  path?: string;
  line?: number;
}

export interface SemanticContext {
  doc: Document;
  error(el: Element | null, message: string): void;
  warn(el: Element | null, message: string): void;
  ids: Map<string, Element>;
}

export interface SchemaSpec {
  id: string;
  name: string;
  root: string;
  elements: Record<string, ElementSpec>;
  /** Context-specific rules, keyed "parent/child". */
  contextual?: Record<string, ElementSpec>;
  semantic?: (ctx: SemanticContext) => void;
}

export interface ValidationReport {
  schemaId: string;
  schemaName: string;
  wellFormed: boolean;
  valid: boolean;
  errorCount: number;
  warningCount: number;
  elementCount: number;
  messages: ValidationMessage[];
  durationMs: number;
}

const MAX_MESSAGES = 500;

// ────────────────────────── Content models ──────────────────────────

const compiled = new Map<string, RegExp>();

/** Compiles a DTD-like model into a RegExp over the string "name1,name2,…,". */
export function compileContentModel(model: string): RegExp {
  const cached = compiled.get(model);
  if (cached) return cached;
  let out = '';
  const re = /\s*([A-Za-z_][\w.:-]*|[()|?*+,])\s*/g;
  let m: RegExpExecArray | null;
  let consumed = 0;
  while ((m = re.exec(model))) {
    if (m.index !== consumed) throw new Error(`Invalid content model: ${model}`);
    consumed = re.lastIndex;
    const tok = m[1];
    if (tok === '(') out += '(?:';
    else if (tok === ')' || tok === '|' || tok === '?' || tok === '*' || tok === '+') out += tok;
    else if (tok === ',') continue;
    else out += `(?:${tok.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')},)`;
  }
  if (consumed !== model.length) throw new Error(`Invalid content model: ${model}`);
  const rx = new RegExp(`^(?:${out})$`);
  compiled.set(model, rx);
  return rx;
}

// ───────────────────────────── Values ─────────────────────────────

const TIME_RE = /^-?\d+(\/[1-9]\d*)?s$/;

function checkValue(type: AttrType | TextType, value: string, values?: string[]): string | null {
  switch (type) {
    case 'time':
      return TIME_RE.test(value) ? null : `"${value}" is not a valid FCPXML time (e.g. "5s" or "1001/30000s")`;
    case 'int':
      return /^-?\d+$/.test(value) ? null : `"${value}" is not an integer`;
    case 'uint':
      return /^\d+$/.test(value) ? null : `"${value}" is not a non-negative integer`;
    case 'bool01':
      return value === '0' || value === '1' ? null : `"${value}" must be 0 or 1`;
    case 'boolTF':
      return value === 'TRUE' || value === 'FALSE' ? null : `"${value}" must be TRUE or FALSE`;
    case 'enum':
      return values && !values.includes(value) ? `"${value}" is not one of the allowed values (${values.join(', ')})` : null;
    case 'url':
      return /^[a-z][a-z0-9+.-]*:/i.test(value) ? null : `"${value}" is not a URL`;
    case 'id':
    case 'idref':
      return /^[A-Za-z_:][\w.:-]*$/.test(value) ? null : `"${value}" is not a valid XML name`;
    case 'idrefs':
      return /^\s*[A-Za-z_:][\w.:-]*(\s+[A-Za-z_:][\w.:-]*)*\s*$/.test(value) ? null : `"${value}" is not a valid list of references`;
    case 'nmtoken':
      return /^[\w.:-]+$/.test(value) ? null : `"${value}" is not a valid NMTOKEN`;
    case 'nmtokens':
      return /^\s*[\w.:-]+(\s+[\w.:-]+)*\s*$/.test(value) ? null : `"${value}" is not a valid list of NMTOKENs`;
    default:
      return null;
  }
}

/** Readable path of an element, e.g. /fcpxml/library/event/project[2]/sequence. */
export function elementPath(el: Element): string {
  const parts: string[] = [];
  let cur: Element | null = el;
  while (cur) {
    const parent: Element | null = cur.parentElement;
    let suffix = '';
    if (parent) {
      const same = Array.from(parent.children).filter((c) => c.tagName === cur!.tagName);
      if (same.length > 1) suffix = `[${same.indexOf(cur) + 1}]`;
    }
    parts.unshift(cur.tagName + suffix);
    cur = parent;
  }
  return '/' + parts.join('/');
}

/** Start line of each opening tag, in document order. */
function startTagLines(text: string): number[] {
  const lines: number[] = [];
  let line = 1;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 10) line++;
    else if (ch === 60 /* < */) {
      const next = text[i + 1];
      if (next === '!') {
        // comment, CDATA or DOCTYPE: skip to its end
        const close = text.startsWith('<!--', i) ? '-->' : text.startsWith('<![CDATA[', i) ? ']]>' : '>';
        const end = text.indexOf(close, i);
        if (end < 0) break;
        for (let j = i; j < end; j++) if (text.charCodeAt(j) === 10) line++;
        i = end + close.length - 1;
      } else if (next !== '/' && next !== '?') {
        lines.push(line);
      }
    }
  }
  return lines;
}

// ─────────────────────────── Validation ───────────────────────────

export function validateDocument(text: string, spec: SchemaSpec): ValidationReport {
  const t0 = performance.now();
  const messages: ValidationMessage[] = [];
  let errorCount = 0;
  let warningCount = 0;
  const report = (): ValidationReport => ({
    schemaId: spec.id,
    schemaName: spec.name,
    wellFormed,
    valid: errorCount === 0,
    errorCount,
    warningCount,
    elementCount,
    messages,
    durationMs: performance.now() - t0,
  });

  let elementCount = 0;
  const wf = checkWellFormed(text);
  const wellFormed = wf.ok;
  if (!wf.ok) {
    errorCount++;
    messages.push({ level: 'error', source: 'xml', message: `XML is not well-formed: ${wf.message ?? ''}`.trim(), line: wf.line });
    return report();
  }

  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const lines = startTagLines(text);
  const lineOf = new Map<Element, number>();

  const push = (level: 'error' | 'warning', source: ValidationMessage['source'], el: Element | null, message: string) => {
    if (level === 'error') errorCount++;
    else warningCount++;
    if (messages.length >= MAX_MESSAGES) return;
    messages.push({ level, source, message, path: el ? elementPath(el) : undefined, line: el ? lineOf.get(el) : undefined });
  };

  const ids = new Map<string, Element>();
  const idrefs: { el: Element; attr: string; value: string; refTo?: string[] }[] = [];

  const root = doc.documentElement;
  if (root.tagName !== spec.root) {
    push('error', 'structure', root, `Unexpected root element <${root.tagName}>: expected <${spec.root}>.`);
  }

  // Visit in document order (iterative: no depth limit).
  const stack: Element[] = [root];
  while (stack.length) {
    const el = stack.pop()!;
    lineOf.set(el, lines[elementCount]);
    elementCount++;
    for (let i = el.children.length - 1; i >= 0; i--) stack.push(el.children[i]);

    const parent = el.parentElement;
    const elSpec = (parent && spec.contextual?.[`${parent.tagName}/${el.tagName}`]) ?? spec.elements[el.tagName];
    if (!elSpec) {
      push('error', 'structure', el, `Element <${el.tagName}> is not defined in the ${spec.name} schema.`);
      continue;
    }

    // Children
    const childNames = Array.from(el.children, (c) => c.tagName);
    if (elSpec.content === undefined) {
      if (childNames.length > 0) push('error', 'structure', el, `<${el.tagName}> must be empty but contains <${childNames[0]}>.`);
    } else if (elSpec.content !== 'ANY') {
      const rx = compileContentModel(elSpec.content);
      if (!rx.test(childNames.map((n) => n + ',').join(''))) {
        const found = childNames.length ? childNames.join(', ') : 'no children';
        push('error', 'structure', el, `Invalid content for <${el.tagName}>: found (${found}); expected (${elSpec.content.replace(/\s+/g, ' ')}).`);
      }
    }
    for (const req of elSpec.requiredChildren ?? []) {
      if (!childNames.includes(req)) push('error', 'structure', el, `<${el.tagName}> requires the element <${req}>.`);
    }

    // Text
    let textContent = '';
    for (let n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3 || n.nodeType === 4) textContent += n.nodeValue ?? '';
    }
    const trimmed = textContent.trim();
    if (trimmed && !elSpec.text) {
      push('error', 'structure', el, `<${el.tagName}> does not allow text.`);
    } else if (elSpec.text && trimmed) {
      const problem = checkValue(elSpec.text, trimmed, elSpec.textValues);
      if (problem) push('error', 'structure', el, `<${el.tagName}>: ${problem}.`);
    }

    // Attributes
    const attrSpecs = elSpec.attrs ?? {};
    for (const attr of Array.from(el.attributes)) {
      const a = attrSpecs[attr.name];
      if (!a) {
        if (!elSpec.anyAttrs) push('error', 'structure', el, `Attribute "${attr.name}" is not allowed on <${el.tagName}>.`);
        continue;
      }
      if (a.fixed !== undefined && attr.value !== a.fixed) {
        push('error', 'structure', el, `Attribute ${attr.name} of <${el.tagName}> must be "${a.fixed}".`);
      }
      const problem = checkValue(a.type ?? 'string', attr.value, a.values);
      if (problem) push('error', 'structure', el, `Attribute ${attr.name} of <${el.tagName}>: ${problem}.`);
      if (a.type === 'id') {
        if (ids.has(attr.value)) push('error', 'structure', el, `Duplicate ID "${attr.value}".`);
        else ids.set(attr.value, el);
      }
      if (a.type === 'idref') idrefs.push({ el, attr: attr.name, value: attr.value, refTo: a.refTo });
      if (a.type === 'idrefs') for (const v of attr.value.trim().split(/\s+/)) if (v) idrefs.push({ el, attr: attr.name, value: v, refTo: a.refTo });
    }
    for (const [name, a] of Object.entries(attrSpecs)) {
      if (a.required && !el.hasAttribute(name)) push('error', 'structure', el, `Required attribute "${name}" is missing on <${el.tagName}>.`);
    }
  }

  for (const r of idrefs) {
    const target = ids.get(r.value);
    if (!target) push('error', 'structure', r.el, `Reference ${r.attr}="${r.value}" does not match any ID.`);
    else if (r.refTo && !r.refTo.includes(target.tagName)) {
      push('error', 'structure', r.el, `${r.attr}="${r.value}" points to <${target.tagName}>, expected ${r.refTo.map((n) => `<${n}>`).join(' or ')}.`);
    }
  }

  spec.semantic?.({
    doc,
    ids,
    error: (el, message) => push('error', 'semantics', el, message),
    warn: (el, message) => push('warning', 'semantics', el, message),
  });

  return report();
}
