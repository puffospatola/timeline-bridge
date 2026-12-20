import { existsSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { loadProjectFile } from '../../src/core';
import { type ProjectSpec, buildPrproj } from './prprojBuilder';

/** Progetti modello installati con Premiere Pro (se presenti su questa macchina). */
export function templatePath(version: '2026' | '2027', name: string, locale = 'en_US'): string {
  return `/Applications/Adobe Premiere Pro ${version}/Adobe Premiere Pro ${version}.app/Contents/Resources/TemplateProjects/${locale}/${name} Template Project.prproj`;
}

export const hasTemplates = existsSync(templatePath('2027', 'Standard')) && existsSync(templatePath('2026', 'Standard'));

export async function loadTemplate(version: '2026' | '2027', name: string, locale = 'en_US') {
  const bytes = new Uint8Array(readFileSync(templatePath(version, name, locale)));
  return loadProjectFile(`${name} Template Project.prproj`, bytes);
}

export async function loadSpec(spec: ProjectSpec, fileName = 'Progetto di prova.prproj', compress = true) {
  const xml = buildPrproj(spec);
  const bytes = compress ? new Uint8Array(gzipSync(Buffer.from(xml, 'utf8'))) : new TextEncoder().encode(xml);
  return loadProjectFile(fileName, bytes);
}
