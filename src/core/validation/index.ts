import type { ExportFormatId } from '../exporters/types';
import { type ValidationMessage, type ValidationReport, validateDocument } from './engine';
import { fcpxmlSchema } from './fcpxmlSchema';
import { xmemlSchema } from './xmemlSchema';
import { DtdError, type ParsedDtd, dtdSchemaFor, parseDtd } from './dtd';
import { checkWellFormed } from '../xml/parse';

export type { ValidationMessage, ValidationReport } from './engine';

export const builtInSchemas = { xmeml: xmemlSchema, fcpxml: fcpxmlSchema } as const;

/** Validation with the format's built-in schema. */
export function validateOutput(xml: string, format: ExportFormatId): ValidationReport {
  return validateDocument(xml, builtInSchemas[format]);
}

export type CustomSchemaKind = 'xsd' | 'dtd' | 'rng';

export interface CustomSchema {
  fileName: string;
  text: string;
  kind: CustomSchemaKind;
}

export interface CustomValidationResult {
  schemaName: string;
  valid: boolean;
  messages: ValidationMessage[];
  durationMs: number;
}

export function schemaKindFromFileName(name: string, text: string): CustomSchemaKind | null {
  const lower = name.toLowerCase();
  if (lower.endsWith('.xsd')) return 'xsd';
  if (lower.endsWith('.dtd')) return 'dtd';
  if (lower.endsWith('.rng')) return 'rng';
  if (/<(xs|xsd):schema\b/.test(text)) return 'xsd';
  if (/<!ELEMENT\b/.test(text)) return 'dtd';
  if (/relaxng\.org\/ns\/structure/.test(text)) return 'rng';
  return null;
}

/**
 * Validates against a schema supplied by the user (XSD, DTD or RelaxNG).
 * XSD and RelaxNG use libxml2 compiled to WebAssembly: everything is local.
 */
export async function validateWithCustomSchema(xml: string, schema: CustomSchema): Promise<CustomValidationResult> {
  const t0 = performance.now();
  if (schema.kind === 'dtd') return validateWithDtd(xml, schema, t0);
  const { validateXML, memoryPages } = await import('xmllint-wasm');
  const schemaFile = `schema.${schema.kind}`;
  const docFile = 'document.xml';
  // Memory proportional to the document (libxml2 keeps the tree in RAM).
  const needed = Math.ceil((xml.length * 12) / (64 * 1024)) + memoryPages.defaultInitialMemoryPages;
  const maxMemoryPages = Math.min(memoryPages.max, Math.max(memoryPages.defaultMaxMemoryPages, needed));
  const common = { xml: [{ fileName: docFile, contents: xml }], maxMemoryPages };
  const result = await validateXML({
    ...common,
    schema: [{ fileName: schemaFile, contents: schema.text }],
    extension: schema.kind === 'rng' ? 'relaxng' : 'schema',
  });
  const messages: ValidationMessage[] = result.errors.map((e) => ({
    level: 'error',
    source: 'schema',
    message: e.message,
    line: e.loc?.fileName === docFile ? e.loc.lineNumber : undefined,
  }));
  if (!result.valid && messages.length === 0) {
    messages.push({ level: 'error', source: 'schema', message: result.rawOutput.trim() || 'Validation failed.' });
  }
  return { schemaName: schema.fileName, valid: result.valid, messages, durationMs: performance.now() - t0 };
}

/** DTD validation with the internal engine (the libxml2 WASM build does not include it). */
function validateWithDtd(xml: string, schema: CustomSchema, t0: number): CustomValidationResult {
  let dtd: ParsedDtd;
  try {
    dtd = parseDtd(schema.text);
  } catch (e) {
    const message = e instanceof DtdError ? e.message : String(e);
    return { schemaName: schema.fileName, valid: false, messages: [{ level: 'error', source: 'schema', message: `DTD could not be read: ${message}` }], durationMs: performance.now() - t0 };
  }
  const wf = checkWellFormed(xml);
  if (!wf.ok) {
    return { schemaName: schema.fileName, valid: false, messages: [{ level: 'error', source: 'xml', message: `XML is not well-formed: ${wf.message ?? ''}`, line: wf.line }], durationMs: performance.now() - t0 };
  }
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const rootName = doc.documentElement.tagName;
  const doctypeName = doc.doctype?.name;
  const spec = dtdSchemaFor(dtd, schema.fileName, doctypeName || rootName);
  const report = validateDocument(xml, spec);
  const messages = report.messages.map((m) => ({ ...m, source: m.source === 'structure' ? ('schema' as const) : m.source }));
  return { schemaName: schema.fileName, valid: report.valid, messages, durationMs: performance.now() - t0 };
}
