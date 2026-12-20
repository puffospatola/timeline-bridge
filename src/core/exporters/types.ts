import type { Issue, ProjectModel } from '../model';

export type ExportFormatId = 'xmeml' | 'fcpxml';

export interface ExportOptions {
  /** Sequenze da esportare, nell'ordine desiderato (id del modello). */
  sequenceIds: string[];
  /** Rimappatura dei percorsi dei media (es. disco di un altro computer). */
  pathMapping?: { from: string; to: string }[];
}

export interface ExportStats {
  sequences: number;
  clips: number;
  media: number;
  transitions: number;
  markers: number;
  skipped: number;
}

export interface ExportResult {
  format: ExportFormatId;
  xml: string;
  fileName: string;
  mimeType: string;
  issues: Issue[];
  stats: ExportStats;
}

export interface Exporter {
  id: ExportFormatId;
  label: string;
  description: string;
  extension: string;
  export(project: ProjectModel, options: ExportOptions): ExportResult;
}
