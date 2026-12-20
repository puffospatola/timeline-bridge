/**
 * Detects the format of the uploaded file from its content
 * (binary signature and XML root), not from its extension.
 */
import { ConversionError } from './errors';

export const MAX_INPUT_BYTES = 1024 * 1024 * 1024; // 1 GiB decompressed

export type SourceFormat = 'prproj';

export interface DetectedSource {
  format: SourceFormat;
  /** Project XML text (already decompressed). */
  xmlText: string;
  compressed: boolean;
  originalBytes: number;
  xmlBytes: number;
}

const GZIP = [0x1f, 0x8b];
const ZIP = [0x50, 0x4b, 0x03, 0x04];
const RIFX = [0x52, 0x49, 0x46, 0x58];

function startsWith(bytes: Uint8Array, sig: number[]): boolean {
  return sig.every((b, i) => bytes[i] === b);
}

/** Decompresses gzip with the native DecompressionStream API (no external library). */
export async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const source = new ReadableStream<BufferSource>({
    start(controller) {
      controller.enqueue(bytes as Uint8Array<ArrayBuffer>);
      controller.close();
    },
  });
  const reader = source.pipeThrough<Uint8Array>(new DecompressionStream('gzip')).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
      if (total > MAX_INPUT_BYTES) {
        throw new ConversionError('FILE_TOO_LARGE', 'The decompressed project is larger than 1 GB.', 'Split the project into smaller parts.');
      }
    }
  } catch (e) {
    if (e instanceof ConversionError) throw e;
    throw new ConversionError(
      'CORRUPT_GZIP',
      'The file is compressed but cannot be decompressed: it is probably damaged or incomplete.',
      'Try again with an intact copy of the project (for example from Premiere\'s Auto-Save folder).',
    );
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes);
}

/** Returns the root element name (skipping the declaration, comments and DOCTYPE). */
export function sniffRootElement(text: string): string | null {
  const head = text
    .slice(0, 64 * 1024)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!DOCTYPE[^>]*>/i, '');
  const m = /<([A-Za-z_][\w.:-]*)/.exec(head);
  return m ? m[1] : null;
}

function classifyText(text: string, compressed: boolean, originalBytes: number, xmlBytes: number): DetectedSource {
  const trimmed = text.replace(/^﻿/, '').trimStart();
  if (!trimmed.startsWith('<')) {
    throw new ConversionError(
      'NOT_XML',
      'The file does not contain a recognizable Premiere Pro project.',
      'Upload the .prproj file saved by Adobe Premiere Pro.',
    );
  }
  const root = sniffRootElement(trimmed);
  switch (root) {
    case 'PremiereData':
      return { format: 'prproj', xmlText: trimmed, compressed, originalBytes, xmlBytes };
    case 'fcpxml':
      throw new ConversionError('ALREADY_FCPXML', 'This file is already FCPXML: there is nothing to convert.', 'Import it directly into Final Cut Pro or DaVinci Resolve.');
    case 'xmeml':
      throw new ConversionError('ALREADY_XMEML', 'This file is already a Final Cut Pro 7 XML (XMEML): there is nothing to convert.', 'Import it directly into DaVinci Resolve or Premiere Pro.');
    default:
      throw new ConversionError(
        'NOT_PREMIERE',
        `The file is XML but not a Premiere Pro project (root element: <${root ?? '?'}>).`,
        'Upload the project\'s .prproj file.',
      );
  }
}

/** Detects the format and returns the project's XML text. */
export async function detectSource(bytes: Uint8Array): Promise<DetectedSource> {
  if (bytes.byteLength === 0) {
    throw new ConversionError('EMPTY_FILE', 'The file is empty.', 'Check that you selected the right file.');
  }
  if (bytes.byteLength > MAX_INPUT_BYTES) {
    throw new ConversionError('FILE_TOO_LARGE', 'The file is larger than 1 GB.', 'Split the project into smaller parts.');
  }
  if (startsWith(bytes, GZIP)) {
    const xml = await gunzip(bytes);
    return classifyText(decodeUtf8(xml), true, bytes.byteLength, xml.byteLength);
  }
  if (startsWith(bytes, ZIP)) {
    throw new ConversionError(
      'UNSUPPORTED_ZIP',
      'The file is a ZIP archive (for example a DaVinci .drp project or a zipped project).',
      'Extract the .prproj file from the archive and upload it on its own.',
    );
  }
  if (startsWith(bytes, RIFX)) {
    throw new ConversionError('UNSUPPORTED_AFTER_EFFECTS', 'This is an After Effects project (.aep), not a Premiere Pro one.', 'Upload a .prproj project.');
  }
  // Uncompressed text? Make sure it is not binary.
  const sample = bytes.subarray(0, Math.min(bytes.byteLength, 4096));
  let control = 0;
  for (const b of sample) if (b === 0 || (b < 9)) control++;
  if (control > 0) {
    throw new ConversionError('UNSUPPORTED_BINARY', 'Unrecognized file format (binary content).', 'Upload the .prproj file saved by Adobe Premiere Pro.');
  }
  return classifyText(decodeUtf8(bytes), false, bytes.byteLength, bytes.byteLength);
}
