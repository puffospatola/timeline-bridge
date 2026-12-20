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

describe('format detection', () => {
  const project = '<?xml version="1.0" encoding="UTF-8" ?>\n<PremiereData Version="3"><Project ObjectRef="1"/></PremiereData>';

  it('gzip-compressed project', async () => {
    const r = await detectSource(new Uint8Array(gzipSync(project)));
    expect(r.format).toBe('prproj');
    expect(r.compressed).toBe(true);
    expect(r.xmlText).toContain('<PremiereData');
  });

  it('uncompressed XML project (with BOM and comments too)', async () => {
    const r = await detectSource(enc('\uFEFF<!-- copy --><?xml version="1.0"?>\n' + project.replace(/^<\?xml[^>]*>\n/, '')));
    expect(r.compressed).toBe(false);
  });

  it.each([
    ['empty', new Uint8Array(), 'EMPTY_FILE'],
    ['truncated gzip', new Uint8Array(gzipSync(project)).slice(0, 30), 'CORRUPT_GZIP'],
    ['zip', new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]), 'UNSUPPORTED_ZIP'],
    ['After Effects', new Uint8Array([0x52, 0x49, 0x46, 0x58, 0, 0, 0, 1]), 'UNSUPPORTED_AFTER_EFFECTS'],
    ['binary', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]), 'UNSUPPORTED_BINARY'],
    ['text', enc('hello world'), 'NOT_XML'],
    ['FCPXML', enc('<?xml version="1.0"?><!DOCTYPE fcpxml><fcpxml version="1.9"/>'), 'ALREADY_FCPXML'],
    ['XMEML', enc('<?xml version="1.0"?><xmeml version="4"/>'), 'ALREADY_XMEML'],
    ['other XML', enc('<?xml version="1.0"?><svg/>'), 'NOT_PREMIERE'],
    ['non-Premiere gzip', new Uint8Array(gzipSync('<root/>')), 'NOT_PREMIERE'],
  ])('%s', async (_label, bytes, code) => {
    expect(await codeOf(bytes)).toBe(code);
  });
});
