/**
 * Rigenera il progetto di esempio servito dall'app (public/esempio).
 * Uso: node scripts/generate-sample.ts
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { buildPrproj, referenceProjectSpec } from '../tests/helpers/prprojBuilder.ts';

const xml = buildPrproj(referenceProjectSpec('/Volumes/Media/Progetto Demo'));
const out = new URL('../public/esempio/', import.meta.url);
mkdirSync(out, { recursive: true });
writeFileSync(new URL('progetto-di-esempio.prproj', out), gzipSync(Buffer.from(xml, 'utf8'), { level: 9 }));
console.log(`Scritto public/esempio/progetto-di-esempio.prproj (${xml.length} byte di XML)`);
