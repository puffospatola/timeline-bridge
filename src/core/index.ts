/**
 * Public API of the conversion core (independent of the interface).
 *
 *   const loaded = await loadProjectFile(fileName, bytes);
 *   const result = convert(loaded.project, 'fcpxml', { sequenceIds: [...] });
 *   const report = validateOutput(result.xml, 'fcpxml');
 */
import { detectSource } from './detect';
import { ConversionError } from './errors';
import { type ExportFormatId, type ExportOptions, type ExportResult, getExporter } from './exporters';
import type { ProjectModel } from './model';
import { parsePremiereProject } from './prproj/parser';
import { parseXml } from './xml/parse';

export * from './model';
export * from './errors';
export * from './exporters';
export * from './validation';
export { detectSource } from './detect';

export interface LoadedProject {
  project: ProjectModel;
  compressed: boolean;
  originalBytes: number;
  xmlBytes: number;
  /** Duration of each phase (ms). */
  timings: { decode: number; parse: number; analyze: number };
}

/** Detects, decompresses and analyzes a project file. */
export async function loadProjectFile(fileName: string, bytes: Uint8Array): Promise<LoadedProject> {
  const t0 = performance.now();
  const source = await detectSource(bytes);
  const t1 = performance.now();
  const doc = parseXml(source.xmlText);
  const t2 = performance.now();
  const project = parsePremiereProject(doc, fileName);
  const t3 = performance.now();
  return {
    project,
    compressed: source.compressed,
    originalBytes: source.originalBytes,
    xmlBytes: source.xmlBytes,
    timings: { decode: t1 - t0, parse: t2 - t1, analyze: t3 - t2 },
  };
}

/** Converts the project to the requested format. */
export function convert(project: ProjectModel, format: ExportFormatId, options: ExportOptions): ExportResult {
  if (options.sequenceIds.length === 0) {
    throw new ConversionError('SEQUENCE_NOT_FOUND', 'Select at least one sequence to convert.');
  }
  try {
    return getExporter(format).export(project, options);
  } catch (e) {
    if (e instanceof ConversionError) throw e;
    throw new ConversionError('EXPORT_FAILED', `Error while generating the XML: ${e instanceof Error ? e.message : String(e)}`);
  }
}
