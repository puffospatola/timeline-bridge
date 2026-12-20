/**
 * Modello intermedio della timeline, indipendente da Premiere e dai formati
 * di destinazione. Il parser .prproj produce questo modello; gli esportatori
 * (XMEML, FCPXML, …) lo consumano. Per aggiungere un nuovo formato di
 * ingresso basta produrre un ProjectModel; per uno nuovo di uscita basta
 * registrare un Exporter.
 *
 * Tutti i tempi sono in tick Premiere (BigInt, 254.016.000.000 al secondo):
 * nessuna conversione con perdita avviene prima dell'esportazione.
 */
import type { FrameRate } from './time';

export type IssueLevel = 'error' | 'warning' | 'info';

export interface Issue {
  level: IssueLevel;
  /** Codice stabile, utile per test e filtri. */
  code: string;
  message: string;
  /** Contesto leggibile (sequenza, traccia, clip…). */
  context?: string;
}

export type FieldOrder = 'progressive' | 'upper' | 'lower';

/** Tipo di elemento senza file su disco, generato da Premiere. */
export type SyntheticKind =
  | 'graphic'
  | 'caption'
  | 'black-video'
  | 'color-matte'
  | 'adjustment-layer'
  | 'bars-and-tone'
  | 'transparent-video'
  | 'counting-leader'
  | 'other';

export interface MediaModel {
  /** Identificativo stabile (ObjectUID del Media in Premiere). */
  id: string;
  /** Nome del file o titolo del media. */
  name: string;
  /** Percorso assoluto come salvato nel progetto (se è un file reale). */
  path?: string;
  /** Percorso relativo al progetto, se presente. */
  relativePath?: string;
  /** Presente solo per media generati (grafiche, mascherini, …). */
  synthetic?: SyntheticKind;
  hasVideo: boolean;
  hasAudio: boolean;
  isStill: boolean;
  frameRate?: FrameRate;
  width?: number;
  height?: number;
  pixelAspect?: { num: number; den: number };
  fieldOrder?: FieldOrder;
  /** Durata nota del media (tick). */
  durationTicks?: bigint;
  audioChannels?: number;
  audioSampleRate?: number;
  /** Timecode di partenza del media in tick, se noto. */
  timecodeStartTicks?: bigint;
}

export type ClipKind = 'video' | 'audio';

export interface ClipModel {
  id: string;
  kind: ClipKind;
  name: string;
  /** Posizione in timeline (tick, relativi all'inizio della sequenza). */
  startTicks: bigint;
  endTicks: bigint;
  /** Punto di attacco/stacco nel media sorgente (tick, relativi all'inizio del media). */
  inTicks: bigint;
  outTicks: bigint;
  /** Velocità di riproduzione (1 = normale). Negativa = al contrario. */
  speed: number;
  enabled: boolean;
  media: MediaModel | null;
  /** Se la clip è una sequenza annidata, l'id della sequenza. */
  nestedSequenceId?: string;
  /** Gruppo di canali audio sorgente (0 = primo). */
  sourceChannelGroup?: number;
  /** Clip collegate (video/audio della stessa ripresa). */
  linkGroup?: number;
  /** Identificativo del master clip (stessa ripresa = stesso master). */
  masterClipId?: string;
}

export type TransitionAlignment = 'center' | 'start' | 'end' | 'start-black' | 'end-black';

export interface TransitionModel {
  id: string;
  kind: ClipKind;
  name: string;
  startTicks: bigint;
  endTicks: bigint;
  alignment: TransitionAlignment;
}

export interface TrackModel {
  kind: ClipKind;
  /** Indice 0-based (V1 = 0). */
  index: number;
  name: string;
  enabled: boolean;
  locked: boolean;
  /** Canali della traccia audio (1 = mono, 2 = stereo, …), se noto. */
  channels?: number;
  clips: ClipModel[];
  transitions: TransitionModel[];
}

export interface MarkerModel {
  name: string;
  comment: string;
  startTicks: bigint;
  durationTicks: bigint;
  /** Tipo Premiere: Comment, Chapter, Segmentation, WebLink, FlashCuePoint. */
  type: string;
  color?: string;
}

export interface SequenceModel {
  id: string;
  name: string;
  /** Percorso del contenitore nel pannello Progetto. */
  binPath: string[];
  frameRate: FrameRate;
  dropFrame: boolean;
  width: number;
  height: number;
  pixelAspect: { num: number; den: number };
  fieldOrder: FieldOrder;
  audioSampleRate: number;
  /** Timecode di inizio sequenza (tick). */
  startTimecodeTicks: bigint;
  durationTicks: bigint;
  videoTracks: TrackModel[];
  audioTracks: TrackModel[];
  markers: MarkerModel[];
  /** Elementi presenti ma non convertibili (sottotitoli, …), solo a fini di resoconto. */
  captionItemCount: number;
}

export interface ProjectModel {
  sourceFileName: string;
  /** Versione del formato del progetto (attributo Version dell'oggetto Project). */
  projectFormatVersion?: string;
  createdWith?: string;
  modifiedWith?: string;
  sequences: SequenceModel[];
  media: MediaModel[];
  issues: Issue[];
}

export function trackLabel(track: TrackModel): string {
  return `${track.kind === 'video' ? 'V' : 'A'}${track.index + 1}`;
}

export function clipCount(seq: SequenceModel): number {
  return [...seq.videoTracks, ...seq.audioTracks].reduce((n, t) => n + t.clips.length, 0);
}
