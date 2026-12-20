import { fcpxmlExporter } from './fcpxml';
import type { ExportFormatId, Exporter } from './types';
import { xmemlExporter } from './xmeml';

export type { ExportFormatId, ExportOptions, ExportResult, ExportStats, Exporter } from './types';

/** Registro dei formati di uscita: per aggiungerne uno basta inserirlo qui. */
export const exporters: readonly Exporter[] = [xmemlExporter, fcpxmlExporter];

export function getExporter(id: ExportFormatId): Exporter {
  const e = exporters.find((x) => x.id === id);
  if (!e) throw new Error(`Formato di esportazione sconosciuto: ${id}`);
  return e;
}
