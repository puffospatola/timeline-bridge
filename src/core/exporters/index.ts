import { fcpxmlExporter } from './fcpxml';
import type { ExportFormatId, Exporter } from './types';
import { xmemlExporter } from './xmeml';

export type { ExportFormatId, ExportOptions, ExportResult, ExportStats, Exporter } from './types';

/** Output format registry: to add a format, just list it here. */
export const exporters: readonly Exporter[] = [xmemlExporter, fcpxmlExporter];

export function getExporter(id: ExportFormatId): Exporter {
  const e = exporters.find((x) => x.id === id);
  if (!e) throw new Error(`Unknown export format: ${id}`);
  return e;
}
