/**
 * Motore di validazione strutturale.
 *
 * Ogni formato è descritto da uno SchemaSpec: per ciascun elemento il
 * modello di contenuto (stessa sintassi delle DTD: "a? (b | c)* d+"),
 * gli attributi ammessi con tipo e obbligatorietà, il testo ammesso.
 * Il modello di contenuto viene compilato in un'espressione regolare sulla
 * sequenza dei nomi dei figli, quindi la verifica dell'ordine è esatta.
 * Poi lo schema può aggiungere controlli semantici (riferimenti, tempi…).
 */
import { checkWellFormed } from '../xml/parse';

export type AttrType = 'string' | 'time' | 'id' | 'idref' | 'idrefs' | 'nmtoken' | 'nmtokens' | 'int' | 'uint' | 'bool01' | 'enum' | 'url';

export interface AttrSpec {
  type?: AttrType;
  required?: boolean;
  values?: string[];
  /** Per gli IDREF: nomi degli elementi a cui può puntare. */
  refTo?: string[];
  fixed?: string;
}

export type TextType = 'string' | 'int' | 'uint' | 'boolTF' | 'enum' | 'url';

export interface ElementSpec {
  /** Modello di contenuto; assente = vuoto (EMPTY). */
  content?: string;
  /** Figli obbligatori (utile per modelli "in qualsiasi ordine"). */
  requiredChildren?: string[];
  /** Testo: assente = non ammesso. */
  text?: TextType;
  textValues?: string[];
  attrs?: Record<string, AttrSpec>;
  anyAttrs?: boolean;
}

export interface ValidationMessage {
  level: 'error' | 'warning';
  source: 'xml' | 'struttura' | 'semantica' | 'schema';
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
  /** Regole specifiche per contesto, chiave "genitore/figlio". */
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

// ───────────────────────── Modelli di contenuto ─────────────────────────

const compiled = new Map<string, RegExp>();

/** Compila un modello DTD-like in RegExp sulla stringa "nome1,nome2,…,". */
export function compileContentModel(model: string): RegExp {
  const cached = compiled.get(model);
  if (cached) return cached;
  let out = '';
  const re = /\s*([A-Za-z_][\w.:-]*|[()|?*+,])\s*/g;
  let m: RegExpExecArray | null;
  let consumed = 0;
  while ((m = re.exec(model))) {
    if (m.index !== consumed) throw new Error(`Modello di contenuto non valido: ${model}`);
    consumed = re.lastIndex;
    const tok = m[1];
    if (tok === '(') out += '(?:';
    else if (tok === ')' || tok === '|' || tok === '?' || tok === '*' || tok === '+') out += tok;
    else if (tok === ',') continue;
    else out += `(?:${tok.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')},)`;
  }
  if (consumed !== model.length) throw new Error(`Modello di contenuto non valido: ${model}`);
  const rx = new RegExp(`^(?:${out})$`);
  compiled.set(model, rx);
  return rx;
}

// ───────────────────────────── Valori ─────────────────────────────

const TIME_RE = /^-?\d+(\/[1-9]\d*)?s$/;

function checkValue(type: AttrType | TextType, value: string, values?: string[]): string | null {
  switch (type) {
    case 'time':
      return TIME_RE.test(value) ? null : `"${value}" non è un tempo FCPXML valido (es. "5s" o "1001/30000s")`;
    case 'int':
      return /^-?\d+$/.test(value) ? null : `"${value}" non è un intero`;
    case 'uint':
      return /^\d+$/.test(value) ? null : `"${value}" non è un intero non negativo`;
    case 'bool01':
      return value === '0' || value === '1' ? null : `"${value}" deve essere 0 o 1`;
    case 'boolTF':
      return value === 'TRUE' || value === 'FALSE' ? null : `"${value}" deve essere TRUE o FALSE`;
    case 'enum':
      return values && !values.includes(value) ? `"${value}" non è tra i valori ammessi (${values.join(', ')})` : null;
    case 'url':
      return /^[a-z][a-z0-9+.-]*:/i.test(value) ? null : `"${value}" non è un URL`;
    case 'id':
    case 'idref':
      return /^[A-Za-z_:][\w.:-]*$/.test(value) ? null : `"${value}" non è un nome XML valido`;
    case 'idrefs':
      return /^\s*[A-Za-z_:][\w.:-]*(\s+[A-Za-z_:][\w.:-]*)*\s*$/.test(value) ? null : `"${value}" non è un elenco di riferimenti valido`;
    case 'nmtoken':
      return /^[\w.:-]+$/.test(value) ? null : `"${value}" non è un NMTOKEN valido`;
    case 'nmtokens':
      return /^\s*[\w.:-]+(\s+[\w.:-]+)*\s*$/.test(value) ? null : `"${value}" non è un elenco di NMTOKEN valido`;
    default:
      return null;
  }
}

/** Percorso leggibile di un elemento, es. /fcpxml/library/event/project[2]/sequence. */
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

/** Riga di inizio di ciascun tag di apertura, nell'ordine del documento. */
function startTagLines(text: string): number[] {
  const lines: number[] = [];
  let line = 1;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 10) line++;
    else if (ch === 60 /* < */) {
      const next = text[i + 1];
      if (next === '!') {
        // commento, CDATA o DOCTYPE: salta fino alla chiusura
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

// ─────────────────────────── Validazione ───────────────────────────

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
    messages.push({ level: 'error', source: 'xml', message: `XML non ben formato: ${wf.message ?? ''}`.trim(), line: wf.line });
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
    push('error', 'struttura', root, `Elemento radice <${root.tagName}> inatteso: atteso <${spec.root}>.`);
  }

  // Visita in ordine di documento (iterativa: nessun limite di profondità).
  const stack: Element[] = [root];
  while (stack.length) {
    const el = stack.pop()!;
    lineOf.set(el, lines[elementCount]);
    elementCount++;
    for (let i = el.children.length - 1; i >= 0; i--) stack.push(el.children[i]);

    const parent = el.parentElement;
    const elSpec = (parent && spec.contextual?.[`${parent.tagName}/${el.tagName}`]) ?? spec.elements[el.tagName];
    if (!elSpec) {
      push('error', 'struttura', el, `Elemento <${el.tagName}> non previsto dallo schema ${spec.name}.`);
      continue;
    }

    // Figli
    const childNames = Array.from(el.children, (c) => c.tagName);
    if (elSpec.content === undefined) {
      if (childNames.length > 0) push('error', 'struttura', el, `<${el.tagName}> deve essere vuoto ma contiene <${childNames[0]}>.`);
    } else if (elSpec.content !== 'ANY') {
      const rx = compileContentModel(elSpec.content);
      if (!rx.test(childNames.map((n) => n + ',').join(''))) {
        const found = childNames.length ? childNames.join(', ') : 'nessun figlio';
        push('error', 'struttura', el, `Contenuto non valido per <${el.tagName}>: trovato (${found}); atteso (${elSpec.content.replace(/\s+/g, ' ')}).`);
      }
    }
    for (const req of elSpec.requiredChildren ?? []) {
      if (!childNames.includes(req)) push('error', 'struttura', el, `<${el.tagName}> richiede l'elemento <${req}>.`);
    }

    // Testo
    let textContent = '';
    for (let n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3 || n.nodeType === 4) textContent += n.nodeValue ?? '';
    }
    const trimmed = textContent.trim();
    if (trimmed && !elSpec.text) {
      push('error', 'struttura', el, `<${el.tagName}> non ammette testo.`);
    } else if (elSpec.text && trimmed) {
      const problem = checkValue(elSpec.text, trimmed, elSpec.textValues);
      if (problem) push('error', 'struttura', el, `<${el.tagName}>: ${problem}.`);
    }

    // Attributi
    const attrSpecs = elSpec.attrs ?? {};
    for (const attr of Array.from(el.attributes)) {
      const a = attrSpecs[attr.name];
      if (!a) {
        if (!elSpec.anyAttrs) push('error', 'struttura', el, `Attributo "${attr.name}" non previsto su <${el.tagName}>.`);
        continue;
      }
      if (a.fixed !== undefined && attr.value !== a.fixed) {
        push('error', 'struttura', el, `L'attributo ${attr.name} di <${el.tagName}> deve valere "${a.fixed}".`);
      }
      const problem = checkValue(a.type ?? 'string', attr.value, a.values);
      if (problem) push('error', 'struttura', el, `Attributo ${attr.name} di <${el.tagName}>: ${problem}.`);
      if (a.type === 'id') {
        if (ids.has(attr.value)) push('error', 'struttura', el, `ID duplicato "${attr.value}".`);
        else ids.set(attr.value, el);
      }
      if (a.type === 'idref') idrefs.push({ el, attr: attr.name, value: attr.value, refTo: a.refTo });
      if (a.type === 'idrefs') for (const v of attr.value.trim().split(/\s+/)) if (v) idrefs.push({ el, attr: attr.name, value: v, refTo: a.refTo });
    }
    for (const [name, a] of Object.entries(attrSpecs)) {
      if (a.required && !el.hasAttribute(name)) push('error', 'struttura', el, `Attributo obbligatorio "${name}" mancante su <${el.tagName}>.`);
    }
  }

  for (const r of idrefs) {
    const target = ids.get(r.value);
    if (!target) push('error', 'struttura', r.el, `Il riferimento ${r.attr}="${r.value}" non corrisponde a nessun ID.`);
    else if (r.refTo && !r.refTo.includes(target.tagName)) {
      push('error', 'struttura', r.el, `${r.attr}="${r.value}" punta a <${target.tagName}>, atteso ${r.refTo.map((n) => `<${n}>`).join(' o ')}.`);
    }
  }

  spec.semantic?.({
    doc,
    ids,
    error: (el, message) => push('error', 'semantica', el, message),
    warn: (el, message) => push('warning', 'semantica', el, message),
  });

  return report();
}
