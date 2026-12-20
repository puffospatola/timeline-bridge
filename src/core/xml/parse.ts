import { ConversionError } from '../errors';

/** Esito di un controllo di buona formazione. */
export interface WellFormedness {
  ok: boolean;
  message?: string;
  line?: number;
  column?: number;
}

function parserErrorOf(doc: Document): Element | null {
  const list = doc.getElementsByTagName('parsererror');
  if (list.length > 0) return list[0];
  const ns = doc.getElementsByTagNameNS('http://www.mozilla.org/newlayout/xml/parsererror.xml', 'parsererror');
  return ns.length > 0 ? ns[0] : null;
}

function describe(err: Element): WellFormedness {
  const text = (err.textContent ?? '').replace(/\s+/g, ' ').trim();
  const m = /line(?: number)?\s*(\d+)(?:[^\d]+column\s*(\d+))?/i.exec(text) ?? /(\d+):(\d+)/.exec(text);
  return {
    ok: false,
    message: text || 'XML non ben formato',
    line: m ? Number(m[1]) : undefined,
    column: m && m[2] ? Number(m[2]) : undefined,
  };
}

/** Analizza un testo XML; lancia ConversionError se non è ben formato. */
export function parseXml(text: string): Document {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const err = parserErrorOf(doc);
  if (err) {
    const d = describe(err);
    throw new ConversionError(
      'XML_MALFORMED',
      `Il contenuto XML non è ben formato${d.line ? ` (riga ${d.line})` : ''}.`,
      'Il file potrebbe essere danneggiato o troncato. Prova a salvarlo di nuovo da Premiere Pro.',
    );
  }
  return doc;
}

/** Verifica la buona formazione senza lanciare eccezioni. */
export function checkWellFormed(text: string): WellFormedness {
  try {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    const err = parserErrorOf(doc);
    return err ? describe(err) : { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}
