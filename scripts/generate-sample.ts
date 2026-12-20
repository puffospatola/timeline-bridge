/**
 * Regenerates the sample project served by the app (public/sample).
 * Usage: node scripts/generate-sample.ts
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { buildPrproj, referenceProjectSpec } from '../tests/helpers/prprojBuilder.ts';

const xml = buildPrproj(referenceProjectSpec('/Volumes/Media/Demo Project'));
const out = new URL('../public/sample/', import.meta.url);
mkdirSync(out, { recursive: true });
writeFileSync(new URL('sample-project.prproj', out), gzipSync(Buffer.from(xml, 'utf8'), { level: 9 }));
console.log(`Wrote public/sample/sample-project.prproj (${xml.length} bytes of XML)`);
