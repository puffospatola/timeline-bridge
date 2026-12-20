import { ConversionError } from '../errors';

/** Result of a well-formedness check. */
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
    message: text || 'XML is not well-formed',
    line: m ? Number(m[1]) : undefined,
    column: m && m[2] ? Number(m[2]) : undefined,
  };
}

/** Parses an XML text; throws ConversionError if it is not well-formed. */
export function parseXml(text: string): Document {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const err = parserErrorOf(doc);
  if (err) {
    const d = describe(err);
    throw new ConversionError(
      'XML_MALFORMED',
      `The XML content is not well-formed${d.line ? ` (line ${d.line})` : ''}.`,
      'The file may be damaged or truncated. Try saving it again from Premiere Pro.',
    );
  }
  return doc;
}

/** Checks well-formedness without throwing. */
export function checkWellFormed(text: string): WellFormedness {
  try {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    const err = parserErrorOf(doc);
    return err ? describe(err) : { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}
