import { gzipSync } from 'node:zlib';
import { ConversionError, detectSource } from '../src/core';

const enc = (s: string) => new TextEncoder().encode(s);
async function codeOf(bytes: Uint8Array): Promise<string> {
  try {
    await detectSource(bytes);
    return 'OK';
  } catch (e) {
    expect(e).toBeInstanceOf(ConversionError);
    return (e as ConversionError).code;
  }
}

describe('riconoscimento del formato', () => {
  const project = '<?xml version="1.0" encoding="UTF-8" ?>\n<PremiereData Version="3"><Project ObjectRef="1"/></PremiereData>';

  it('progetto compresso gzip', async () => {
    const r = await detectSource(new Uint8Array(gzipSync(project)));
    expect(r.format).toBe('prproj');
    expect(r.compressed).toBe(true);
    expect(r.xmlText).toContain('<PremiereData');
  });

  it('progetto XML non compresso (anche con BOM e commenti)', async () => {
    const r = await detectSource(enc('\uFEFF<!-- copia --><?xml version="1.0"?>\n' + project.replace(/^<\?xml[^>]*>\n/, '')));
    expect(r.compressed).toBe(false);
  });

  it.each([
    ['vuoto', new Uint8Array(), 'EMPTY_FILE'],
    ['gzip troncato', new Uint8Array(gzipSync(project)).slice(0, 30), 'CORRUPT_GZIP'],
    ['zip', new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]), 'UNSUPPORTED_ZIP'],
    ['After Effects', new Uint8Array([0x52, 0x49, 0x46, 0x58, 0, 0, 0, 1]), 'UNSUPPORTED_AFTER_EFFECTS'],
    ['binario', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]), 'UNSUPPORTED_BINARY'],
    ['testo', enc('ciao mondo'), 'NOT_XML'],
    ['FCPXML', enc('<?xml version="1.0"?><!DOCTYPE fcpxml><fcpxml version="1.9"/>'), 'ALREADY_FCPXML'],
    ['XMEML', enc('<?xml version="1.0"?><xmeml version="4"/>'), 'ALREADY_XMEML'],
    ['altro XML', enc('<?xml version="1.0"?><svg/>'), 'NOT_PREMIERE'],
    ['gzip non Premiere', new Uint8Array(gzipSync('<root/>')), 'NOT_PREMIERE'],
  ])('%s', async (_label, bytes, code) => {
    expect(await codeOf(bytes)).toBe(code);
  });
});
