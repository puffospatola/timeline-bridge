/**
 * Riconoscimento del formato del file caricato, basato sul contenuto
 * (firma binaria e radice XML) e non sull'estensione.
 */
import { ConversionError } from './errors';

export const MAX_INPUT_BYTES = 1024 * 1024 * 1024; // 1 GiB decompresso

export type SourceFormat = 'prproj';

export interface DetectedSource {
  format: SourceFormat;
  /** Testo XML del progetto (già decompresso). */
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

/** Decomprime gzip con l'API nativa DecompressionStream (nessuna libreria esterna). */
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
        throw new ConversionError('FILE_TOO_LARGE', 'Il progetto decompresso supera 1 GB.', 'Dividi il progetto in parti più piccole.');
      }
    }
  } catch (e) {
    if (e instanceof ConversionError) throw e;
    throw new ConversionError(
      'CORRUPT_GZIP',
      'Il file è compresso ma non può essere decompresso: probabilmente è danneggiato o incompleto.',
      'Riprova con una copia integra del progetto (ad esempio dalla cartella Auto-Save di Premiere).',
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

/** Restituisce il nome dell'elemento radice (ignorando dichiarazione, commenti e DOCTYPE). */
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
      'Il file non contiene un progetto Premiere Pro riconoscibile.',
      'Carica il file .prproj salvato da Adobe Premiere Pro.',
    );
  }
  const root = sniffRootElement(trimmed);
  switch (root) {
    case 'PremiereData':
      return { format: 'prproj', xmlText: trimmed, compressed, originalBytes, xmlBytes };
    case 'fcpxml':
      throw new ConversionError('ALREADY_FCPXML', 'Questo file è già in formato FCPXML: non serve convertirlo.', 'Importalo direttamente in Final Cut Pro o DaVinci Resolve.');
    case 'xmeml':
      throw new ConversionError('ALREADY_XMEML', 'Questo file è già un Final Cut Pro 7 XML (XMEML): non serve convertirlo.', 'Importalo direttamente in DaVinci Resolve o Premiere Pro.');
    default:
      throw new ConversionError(
        'NOT_PREMIERE',
        `Il file è XML ma non è un progetto Premiere Pro (elemento radice: <${root ?? '?'}>).`,
        'Carica il file .prproj del progetto.',
      );
  }
}

/** Riconosce il formato e restituisce il testo XML del progetto. */
export async function detectSource(bytes: Uint8Array): Promise<DetectedSource> {
  if (bytes.byteLength === 0) {
    throw new ConversionError('EMPTY_FILE', 'Il file è vuoto.', 'Verifica di aver selezionato il file corretto.');
  }
  if (bytes.byteLength > MAX_INPUT_BYTES) {
    throw new ConversionError('FILE_TOO_LARGE', 'Il file supera 1 GB.', 'Dividi il progetto in parti più piccole.');
  }
  if (startsWith(bytes, GZIP)) {
    const xml = await gunzip(bytes);
    return classifyText(decodeUtf8(xml), true, bytes.byteLength, xml.byteLength);
  }
  if (startsWith(bytes, ZIP)) {
    throw new ConversionError(
      'UNSUPPORTED_ZIP',
      'Il file è un archivio ZIP (ad esempio un progetto DaVinci .drp o un progetto compresso).',
      'Estrai il file .prproj dall\'archivio e caricalo da solo.',
    );
  }
  if (startsWith(bytes, RIFX)) {
    throw new ConversionError('UNSUPPORTED_AFTER_EFFECTS', 'Questo è un progetto After Effects (.aep), non Premiere Pro.', 'Carica un progetto .prproj.');
  }
  // Testo non compresso? Controlla che non sia binario.
  const sample = bytes.subarray(0, Math.min(bytes.byteLength, 4096));
  let control = 0;
  for (const b of sample) if (b === 0 || (b < 9)) control++;
  if (control > 0) {
    throw new ConversionError('UNSUPPORTED_BINARY', 'Formato di file non riconosciuto (contenuto binario).', 'Carica il file .prproj salvato da Adobe Premiere Pro.');
  }
  return classifyText(decodeUtf8(bytes), false, bytes.byteLength, bytes.byteLength);
}
