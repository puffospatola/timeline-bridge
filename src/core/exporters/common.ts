import { ConversionError } from '../errors';
import type { ClipModel, Issue, ProjectModel, SequenceModel } from '../model';
import { type FrameRate, ticksToFrames } from '../time';

/** Converte tick in fotogrammi e conta gli arrotondamenti (valori non allineati al fotogramma). */
export class FrameMapper {
  inexact = 0;
  constructor(readonly rate: FrameRate) {}

  f(ticks: bigint): number {
    const r = ticksToFrames(ticks, this.rate);
    if (!r.exact) this.inexact++;
    return r.frames;
  }
}

/** Posizione di una clip in fotogrammi, con in/out coerenti con la durata. */
export interface ClipFrames {
  start: number;
  end: number;
  /** Punto di attacco nel media (fotogrammi alla frequenza della sequenza, tempo sorgente). */
  srcIn: number;
  srcOut: number;
}

export function clipFrames(clip: ClipModel, fm: FrameMapper): ClipFrames {
  const start = fm.f(clip.startTicks);
  const end = Math.max(start + 1, fm.f(clip.endTicks));
  const srcIn = fm.f(clip.inTicks);
  const srcLen = Math.max(1, fm.f(clip.outTicks) - srcIn);
  return { start, end, srcIn, srcOut: srcIn + srcLen };
}

/** Restituisce le sequenze richieste più quelle annidate, con le annidate prima dei contenitori. */
export function sequencesWithDependencies(project: ProjectModel, ids: string[]): SequenceModel[] {
  const byId = new Map(project.sequences.map((s) => [s.id, s]));
  const ordered: SequenceModel[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (id: string) => {
    const seq = byId.get(id);
    if (!seq || state.get(id) === 'done') return;
    if (state.get(id) === 'visiting') return; // ciclo: impossibile in Premiere, ma non si rischia la ricorsione infinita
    state.set(id, 'visiting');
    for (const t of [...seq.videoTracks, ...seq.audioTracks]) {
      for (const c of t.clips) if (c.nestedSequenceId) visit(c.nestedSequenceId);
    }
    state.set(id, 'done');
    ordered.push(seq);
  };
  for (const id of ids) {
    if (!byId.has(id)) throw new ConversionError('SEQUENCE_NOT_FOUND', 'La sequenza selezionata non esiste nel progetto.');
    visit(id);
  }
  return ordered;
}

export function stripExtension(name: string): string {
  return name.replace(/\.[^./\\]+$/, '');
}

/** Nome di file sicuro per il download. */
export function safeFileName(name: string): string {
  const cleaned = name
    .normalize('NFC')
    .replace(/[\\/:*?"<>|\u0000-\u001F]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, 120) || 'timeline';
}

export function issue(level: Issue['level'], code: string, message: string, context?: string): Issue {
  return { level, code, message, context };
}

/** Durata del media in fotogrammi (se nota). */
export function mediaDurationFrames(clip: ClipModel, fm: FrameMapper): number | undefined {
  const d = clip.media?.durationTicks;
  return d !== undefined ? Math.max(1, fm.f(d)) : undefined;
}
