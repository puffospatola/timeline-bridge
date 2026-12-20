/**
 * Lettore di DTD: trasforma le dichiarazioni <!ELEMENT>, <!ATTLIST> e le
 * entità parametriche in uno SchemaSpec per il motore di validazione.
 * Serve a validare con una DTD fornita dall'utente (es. quella FCPXML
 * distribuita con Final Cut Pro), dato che la build WebAssembly di
 * libxml2 non include la validazione DTD.
 */
import type { AttrSpec, ElementSpec, SchemaSpec } from './engine';

export class DtdError extends Error {}

const NAME = '[A-Za-z_:][\\w.:-]*';

/** Rimuove i commenti ed espande le entità parametriche (anche annidate). */
function expandEntities(source: string): string {
  let text = source.replace(/<!--[\s\S]*?-->/g, ' ');
  const entities = new Map<string, string>();
  const declRe = new RegExp(`<!ENTITY\\s+%\\s+(${NAME})\\s+(?:"([^"]*)"|'([^']*)'|(?:SYSTEM|PUBLIC)[^>]*)\\s*>`, 'g');
  // Le entità vanno lette in ordine: una dichiarazione può usarne di precedenti.
  let out = '';
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = declRe.exec(text))) {
    out += text.slice(last, m.index);
    last = declRe.lastIndex;
    const value = m[2] ?? m[3];
    if (value !== undefined && !entities.has(m[1])) entities.set(m[1], value);
  }
  out += text.slice(last);
  text = out;

  const refRe = new RegExp(`%(${NAME});`, 'g');
  const expand = (s: string, depth: number): string => {
    if (depth > 32) throw new DtdError('Entità parametriche ricorsive o troppo annidate.');
    return s.replace(refRe, (_all, name: string) => {
      const value = entities.get(name);
      if (value === undefined) throw new DtdError(`Entità parametrica %${name}; non dichiarata.`);
      return expand(value, depth + 1);
    });
  };
  // Le entità possono contenere altre entità: espansione iterativa.
  for (const [k, v] of entities) entities.set(k, expand(v, 0));
  text = expand(text, 0);

  // Sezioni condizionali.
  for (let guard = 0; guard < 100 && /<!\[\s*(INCLUDE|IGNORE)\s*\[/.test(text); guard++) {
    text = text.replace(/<!\[\s*IGNORE\s*\[[\s\S]*?\]\]>/g, ' ').replace(/<!\[\s*INCLUDE\s*\[([\s\S]*?)\]\]>/g, '$1');
  }
  return text;
}

function parseContentSpec(name: string, spec: string): ElementSpec {
  const s = spec.replace(/\s+/g, ' ').trim();
  if (s === 'EMPTY') return {};
  if (s === 'ANY') return { content: 'ANY', text: 'string', anyAttrs: false };
  if (s.includes('#PCDATA')) {
    // Contenuto misto: (#PCDATA) oppure (#PCDATA | a | b)*
    const names = s
      .replace(/[()*\s]/g, '')
      .split('|')
      .filter((n) => n && n !== '#PCDATA');
    return { content: names.length ? `(${names.join(' | ')})*` : '', text: 'string' };
  }
  if (!/^\(.*\)[?*+]?$/.test(s)) throw new DtdError(`Modello di contenuto non valido per <${name}>: ${s}`);
  return { content: s };
}

function parseAttlist(body: string, target: Record<string, AttrSpec>): void {
  const tokens = body.match(/"[^"]*"|'[^']*'|\([^)]*\)|[^\s()]+/g) ?? [];
  let i = 0;
  while (i < tokens.length) {
    const attrName = tokens[i++];
    let type = tokens[i++];
    if (!type) throw new DtdError(`Dichiarazione di attributo incompleta: ${attrName}`);
    const spec: AttrSpec = {};
    if (type === 'NOTATION') type = tokens[i++];
    if (type.startsWith('(')) {
      spec.type = 'enum';
      spec.values = type
        .slice(1, -1)
        .split('|')
        .map((v) => v.trim());
    } else {
      switch (type) {
        case 'ID':
          spec.type = 'id';
          break;
        case 'IDREF':
          spec.type = 'idref';
          break;
        case 'IDREFS':
          spec.type = 'idrefs';
          break;
        case 'NMTOKEN':
          spec.type = 'nmtoken';
          break;
        case 'NMTOKENS':
          spec.type = 'nmtokens';
          break;
        case 'CDATA':
        case 'ENTITY':
        case 'ENTITIES':
          spec.type = 'string';
          break;
        default:
          throw new DtdError(`Tipo di attributo sconosciuto "${type}" per ${attrName}.`);
      }
    }
    let def = tokens[i++];
    if (def === '#REQUIRED') spec.required = true;
    else if (def === '#IMPLIED') {
      /* facoltativo */
    } else {
      if (def === '#FIXED') {
        def = tokens[i++];
        spec.fixed = def?.slice(1, -1);
      }
      if (!def || !/^["']/.test(def)) throw new DtdError(`Valore predefinito non valido per ${attrName}.`);
    }
    target[attrName] = spec;
  }
}

export interface ParsedDtd {
  elements: Record<string, ElementSpec>;
  elementCount: number;
}

export function parseDtd(source: string): ParsedDtd {
  const text = expandEntities(source.replace(/^﻿/, '').replace(/^<\?xml[^>]*\?>/, ''));
  const elements: Record<string, ElementSpec> = {};
  const attlists: Record<string, Record<string, AttrSpec>> = {};
  const declRe = /<!(ELEMENT|ATTLIST|ENTITY|NOTATION)\s+([^>]*?)\s*>/g;
  let m: RegExpExecArray | null;
  let count = 0;
  while ((m = declRe.exec(text))) {
    const [, kind, body] = m;
    if (kind === 'ELEMENT') {
      const em = new RegExp(`^(${NAME})\\s+([\\s\\S]+)$`).exec(body);
      if (!em) throw new DtdError(`Dichiarazione <!ELEMENT> non valida: ${body.slice(0, 80)}`);
      if (elements[em[1]]) throw new DtdError(`Elemento <${em[1]}> dichiarato due volte.`);
      elements[em[1]] = parseContentSpec(em[1], em[2]);
      count++;
    } else if (kind === 'ATTLIST') {
      const am = new RegExp(`^(${NAME})\\s*([\\s\\S]*)$`).exec(body);
      if (!am) throw new DtdError(`Dichiarazione <!ATTLIST> non valida: ${body.slice(0, 80)}`);
      const target = (attlists[am[1]] ??= {});
      // Per le DTD vale la prima dichiarazione di ciascun attributo.
      const fresh: Record<string, AttrSpec> = {};
      parseAttlist(am[2], fresh);
      for (const [k, v] of Object.entries(fresh)) if (!(k in target)) target[k] = v;
    }
  }
  if (count === 0) throw new DtdError('La DTD non contiene dichiarazioni <!ELEMENT>.');
  for (const [name, attrs] of Object.entries(attlists)) {
    if (elements[name]) elements[name].attrs = attrs;
  }
  return { elements, elementCount: count };
}

/** Crea lo schema per un documento: la radice è quella del DOCTYPE o del documento. */
export function dtdSchemaFor(dtd: ParsedDtd, fileName: string, rootName: string): SchemaSpec {
  return { id: `dtd:${fileName}`, name: fileName, root: rootName, elements: dtd.elements };
}
