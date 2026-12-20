/**
 * Parser dei progetti Adobe Premiere Pro (.prproj, XML compresso gzip).
 *
 * La struttura è stata ricavata dai progetti modello distribuiti con
 * Premiere Pro 2026/2027. Catena principale:
 *
 *   Sequence ─TrackGroups→ VideoTrackGroup/AudioTrackGroup ─Tracks→ *ClipTrack
 *     ─ClipItems→ *ClipTrackItem ─SubClip→ SubClip ─Clip→ VideoClip/AudioClip
 *     ─Source→ *MediaSource ─Media→ Media (FilePath, VideoStream, AudioStream)
 *
 * Dove il formato non è documentato il parser è difensivo: legge i campi
 * noti, ricava i valori mancanti da quelli presenti (es. la velocità dal
 * rapporto tra durata sorgente e durata in timeline) e segnala ogni
 * incertezza nel resoconto invece di inventare dati.
 */
import { ConversionError } from '../errors';
import type {
  ClipKind,
  ClipModel,
  FieldOrder,
  Issue,
  MarkerModel,
  MediaModel,
  ProjectModel,
  SequenceModel,
  SyntheticKind,
  TrackModel,
  TransitionAlignment,
  TransitionModel,
} from '../model';
import { TICKS_PER_SECOND, frameRateFromTicksPerFrame, parseTicks, ticksPerFrame } from '../time';
import { ObjectTable, at, child, children, nodeProperties, parseBool, parseRatio, parseRect, textAt } from './objects';

export const MEDIA_TYPE = {
  video: '228cda18-3625-4d2d-951e-348879e4ed93',
  audio: '80b8e3d5-6dca-4195-aefb-cb5f407ab009',
  data: 'd8143ffe-eec4-4d2a-a909-d5f7bf094dc5',
} as const;

/** Codici MZ.Sequence.VideoTimeDisplayFormat (verificati sui modelli: 101, 102, 104, 110). */
export const DISPLAY_FORMATS: Record<number, { label: string; dropFrame: boolean }> = {
  100: { label: '24 fps', dropFrame: false },
  101: { label: '25 fps', dropFrame: false },
  102: { label: '29,97 fps drop-frame', dropFrame: true },
  103: { label: '29,97 fps non-drop', dropFrame: false },
  104: { label: '30 fps', dropFrame: false },
  105: { label: '50 fps', dropFrame: false },
  106: { label: '59,94 fps drop-frame', dropFrame: true },
  107: { label: '59,94 fps non-drop', dropFrame: false },
  108: { label: '60 fps', dropFrame: false },
  109: { label: 'Fotogrammi', dropFrame: false },
  110: { label: '23,976 fps', dropFrame: false },
  113: { label: '48 fps', dropFrame: false },
};

const SYNTHETIC_TITLES: [RegExp, SyntheticKind][] = [
  [/^graphic$/i, 'graphic'],
  [/caption/i, 'caption'],
  [/black video|video nero/i, 'black-video'],
  [/colou?r matte|mascherino/i, 'color-matte'],
  [/adjustment layer|livello di regolazione/i, 'adjustment-layer'],
  [/bars and tone|barre e tono/i, 'bars-and-tone'],
  [/transparent video|video trasparente/i, 'transparent-video'],
  [/counting leader|leader/i, 'counting-leader'],
];

function syntheticKindOf(title: string): SyntheticKind {
  for (const [re, kind] of SYNTHETIC_TITLES) if (re.test(title)) return kind;
  return 'other';
}

function basename(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function versionLabel(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  // "24.3.0x36 - Tue Feb 20 17:08:50 2024" → "24.3.0 (build 36)"
  const m = /^(\d+(?:\.\d+)*)x(\d+)/.exec(raw.trim());
  return m ? `${m[1]} (build ${m[2]})` : raw.split(' - ')[0];
}

interface MasterInfo {
  projectItemName: string;
  binPath: string[];
}

const KNOWN_TRANSITIONS: [RegExp, string][] = [
  [/cross ?dissolve/i, 'Cross Dissolve'],
  [/dip to black/i, 'Dip to Black'],
  [/dip to white/i, 'Dip to White'],
  [/film dissolve/i, 'Film Dissolve'],
  [/additive dissolve/i, 'Additive Dissolve'],
  [/morph cut/i, 'Morph Cut'],
  [/constant power/i, 'Constant Power'],
  [/constant gain/i, 'Constant Gain'],
  [/exponential fade/i, 'Exponential Fade'],
];

class PrprojParser {
  private readonly table: ObjectTable;
  private readonly issues: Issue[] = [];
  private readonly mediaByElement = new Map<Element, MediaModel>();
  private readonly masterInfo = new Map<Element, MasterInfo>();
  private readonly sequenceMaster = new Map<string, Element>();
  private clipCounter = 0;

  constructor(root: Element) {
    this.table = new ObjectTable(root);
  }

  private issue(level: Issue['level'], code: string, message: string, context?: string): void {
    this.issues.push({ level, code, message, context });
  }

  parse(fileName: string): ProjectModel {
    const project = this.table.ofTag('Project')[0] ?? null;
    if (!project) {
      throw new ConversionError(
        'PROJECT_STRUCTURE',
        'Il file è un documento Premiere ma non contiene l\'oggetto Project.',
        'Il progetto potrebbe essere danneggiato: prova con un salvataggio automatico.',
      );
    }
    const props = nodeProperties(project);

    const rootItem = this.table.deref(child(project, 'RootProjectItem'));
    const binOrder: Element[] = [];
    if (rootItem) this.walkBins(rootItem, [], new Set(), binOrder);
    this.mapSequencesToMasters();

    // Ordine: prima come appaiono nel pannello Progetto, poi eventuali altre.
    const seqEls = this.table.ofTag('Sequence');
    const ordered: Element[] = [];
    const seen = new Set<Element>();
    for (const master of binOrder) {
      for (const seqEl of seqEls) {
        const uid = seqEl.getAttribute('ObjectUID') ?? '';
        if (!seen.has(seqEl) && this.sequenceMaster.get(uid) === master) {
          ordered.push(seqEl);
          seen.add(seqEl);
        }
      }
    }
    for (const seqEl of seqEls) if (!seen.has(seqEl)) ordered.push(seqEl);

    const sequences = ordered.map((s) => this.parseSequence(s));
    if (this.table.dangling.size > 0) {
      this.issue(
        'warning',
        'DANGLING_REFERENCES',
        this.table.dangling.size === 1
          ? 'Un riferimento interno del progetto non è risolvibile; l’elemento collegato è stato ignorato.'
          : `${this.table.dangling.size} riferimenti interni del progetto non sono risolvibili; gli elementi collegati sono stati ignorati.`,
      );
    }

    return {
      sourceFileName: fileName,
      projectFormatVersion: project.getAttribute('Version') ?? undefined,
      createdWith: versionLabel(props.get('MZ.BuildVersion.Created')),
      modifiedWith: versionLabel(props.get('MZ.BuildVersion.Modified')),
      sequences,
      media: [...this.mediaByElement.values()],
      issues: this.issues,
    };
  }

  // ───────────────────────── Pannello Progetto ─────────────────────────

  private walkBins(item: Element, path: string[], visited: Set<Element>, order: Element[]): void {
    if (visited.has(item)) return;
    visited.add(item);
    for (const ref of children(at(item, 'ProjectItemContainer/Items'), 'Item')) {
      const obj = this.table.deref(ref);
      if (!obj) continue;
      const name = textAt(obj, 'ProjectItem/Name') ?? '';
      if (obj.tagName === 'BinProjectItem') {
        this.walkBins(obj, [...path, name], visited, order);
      } else if (obj.tagName === 'ClipProjectItem') {
        const master = this.table.deref(child(obj, 'MasterClip'));
        if (master && !this.masterInfo.has(master)) {
          this.masterInfo.set(master, { projectItemName: name, binPath: path });
          order.push(master);
        }
      }
    }
  }

  private mapSequencesToMasters(): void {
    for (const master of this.table.ofTag('MasterClip')) {
      for (const clipRef of children(child(master, 'Clips'), 'Clip')) {
        const clipObj = this.table.deref(clipRef);
        const src = this.table.deref(at(clipObj, 'Clip/Source'));
        if (src && src.tagName.endsWith('SequenceSource')) {
          const uid = at(src, 'SequenceSource/Sequence')?.getAttribute('ObjectURef');
          if (uid && !this.sequenceMaster.has(uid)) this.sequenceMaster.set(uid, master);
        }
      }
    }
  }

  // ───────────────────────────── Sequenze ─────────────────────────────

  private parseSequence(seqEl: Element): SequenceModel {
    const id = seqEl.getAttribute('ObjectUID') ?? seqEl.getAttribute('ObjectID') ?? `seq-${Math.random()}`;
    const name = textAt(seqEl, 'Name') || 'Sequenza senza nome';
    const props = nodeProperties(seqEl);

    let videoGroup: Element | null = null;
    let audioGroup: Element | null = null;
    let dataGroup: Element | null = null;
    for (const tg of children(at(seqEl, 'TrackGroups'), 'TrackGroup')) {
      const group = this.table.deref(child(tg, 'Second'));
      const type = textAt(tg, 'First');
      if (!group) continue;
      if (group.tagName === 'VideoTrackGroup' || type === MEDIA_TYPE.video) videoGroup = group;
      else if (group.tagName === 'AudioTrackGroup' || type === MEDIA_TYPE.audio) audioGroup = group;
      else if (group.tagName === 'DataTrackGroup' || type === MEDIA_TYPE.data) dataGroup = group;
    }

    const tpf = parseTicks(textAt(videoGroup, 'TrackGroup/FrameRate'));
    let frameRate = tpf ? frameRateFromTicksPerFrame(tpf) : null;
    if (!frameRate) {
      frameRate = { num: 25, den: 1 };
      this.issue('warning', 'SEQUENCE_RATE_UNKNOWN', 'Frequenza fotogrammi non leggibile: usati 25 fps.', name);
    }
    const displayFormat = Number(props.get('MZ.Sequence.VideoTimeDisplayFormat'));
    const dropFrame = DISPLAY_FORMATS[displayFormat]?.dropFrame ?? false;

    const rect = parseRect(textAt(videoGroup, 'FrameRect'));
    if (!rect) this.issue('warning', 'SEQUENCE_SIZE_UNKNOWN', 'Dimensioni del fotogramma non leggibili: usato 1920×1080.', name);
    const pixelAspect = parseRatio(textAt(videoGroup, 'PixelAspectRatio')) ?? { num: 1, den: 1 };
    const fieldType = textAt(videoGroup, 'FieldType');
    const fieldOrder: FieldOrder = fieldType === '1' ? 'upper' : fieldType === '2' ? 'lower' : 'progressive';

    const audioTpf = parseTicks(textAt(audioGroup, 'TrackGroup/FrameRate'));
    const audioSampleRate = audioTpf && audioTpf > 0n ? Math.round(Number(TICKS_PER_SECOND) / Number(audioTpf)) : 48000;

    const clipByElement = new Map<Element, ClipModel>();
    const videoTracks = this.parseTracks(videoGroup, 'video', name, clipByElement);
    const audioTracks = this.parseTracks(audioGroup, 'audio', name, clipByElement);

    let captionItemCount = 0;
    for (const ref of children(at(dataGroup, 'TrackGroup/Tracks'), 'Track')) {
      const track = this.table.deref(ref);
      const items = at(track, 'ClipTrack/ClipItems/TrackItems') ?? at(track, 'DataClipTrack/ClipTrack/ClipItems/TrackItems');
      captionItemCount += children(items, 'TrackItem').length;
    }
    if (captionItemCount > 0) {
      this.issue(
        'info',
        'CAPTIONS_SKIPPED',
        `${captionItemCount} elementi di sottotitoli non hanno un equivalente nel formato di destinazione e non vengono convertiti.`,
        name,
      );
    }

    this.assignLinks(seqEl, clipByElement);

    let durationTicks = 0n;
    for (const t of [...videoTracks, ...audioTracks]) {
      for (const c of t.clips) if (c.endTicks > durationTicks) durationTicks = c.endTicks;
    }

    const master = this.sequenceMaster.get(id);
    const info = master ? this.masterInfo.get(master) : undefined;

    return {
      id,
      name,
      binPath: info?.binPath ?? [],
      frameRate,
      dropFrame,
      width: rect?.width ?? 1920,
      height: rect?.height ?? 1080,
      pixelAspect,
      fieldOrder,
      audioSampleRate,
      startTimecodeTicks: parseTicks(props.get('MZ.ZeroPoint')) ?? 0n,
      durationTicks,
      videoTracks,
      audioTracks,
      markers: this.parseMarkers(at(seqEl, 'MarkerOwner/Markers'), name),
      captionItemCount,
    };
  }

  private parseTracks(
    group: Element | null,
    kind: ClipKind,
    seqName: string,
    clipByElement: Map<Element, ClipModel>,
  ): TrackModel[] {
    const refs = children(at(group, 'TrackGroup/Tracks'), 'Track');
    refs.sort((a, b) => Number(a.getAttribute('Index') ?? 0) - Number(b.getAttribute('Index') ?? 0));
    const tracks: TrackModel[] = [];
    refs.forEach((ref, i) => {
      const trackEl = this.table.deref(ref);
      if (!trackEl) return;
      const t = at(trackEl, 'ClipTrack/Track');
      const label = `${kind === 'video' ? 'V' : 'A'}${i + 1}`;
      const context = `${seqName} › ${label}`;
      const channelType = textAt(trackEl, 'AudioTrack/ChannelType');
      const channels = kind === 'audio' ? ({ '0': 1, '1': 2, '2': 6 } as Record<string, number>)[channelType ?? ''] : undefined;

      const clips: ClipModel[] = [];
      for (const itemRef of children(at(trackEl, 'ClipTrack/ClipItems/TrackItems'), 'TrackItem')) {
        const itemEl = this.table.deref(itemRef);
        if (!itemEl) continue;
        const clip = this.parseClipItem(itemEl, kind, context);
        if (clip) {
          clips.push(clip);
          clipByElement.set(itemEl, clip);
        }
      }
      clips.sort((a, b) => (a.startTicks < b.startTicks ? -1 : a.startTicks > b.startTicks ? 1 : 0));

      const transitions: TransitionModel[] = [];
      for (const itemRef of children(at(trackEl, 'ClipTrack/TransitionItems/TrackItems'), 'TrackItem')) {
        const tr = this.parseTransition(this.table.deref(itemRef), kind, clips, context);
        if (tr) transitions.push(tr);
      }

      tracks.push({
        kind,
        index: i,
        name: textAt(t, 'Name') || (kind === 'video' ? `Video ${i + 1}` : `Audio ${i + 1}`),
        enabled: !(parseBool(textAt(t, 'IsMuted')) ?? false),
        locked: parseBool(textAt(t, 'IsLocked')) ?? false,
        channels,
        clips,
        transitions,
      });
    });
    return tracks;
  }

  // ─────────────────────────────── Clip ───────────────────────────────

  private isDisabled(itemEl: Element): boolean {
    const scopes = [itemEl, child(itemEl, 'ClipTrackItem'), at(itemEl, 'ClipTrackItem/TrackItem')];
    for (const scope of scopes) {
      for (const tag of ['Disabled', 'IsDisabled']) if (parseBool(textAt(scope, tag)) === true) return true;
      for (const tag of ['Enabled', 'IsEnabled']) if (parseBool(textAt(scope, tag)) === false) return true;
    }
    return false;
  }

  private parseClipItem(itemEl: Element, kind: ClipKind, context: string): ClipModel | null {
    const cti = child(itemEl, 'ClipTrackItem');
    if (!cti) {
      this.issue('warning', 'CLIP_UNREADABLE', `Elemento di timeline "${itemEl.tagName}" non riconosciuto: ignorato.`, context);
      return null;
    }
    const ti = child(cti, 'TrackItem');
    const startTicks = parseTicks(textAt(ti, 'Start')) ?? 0n;
    const endTicks = parseTicks(textAt(ti, 'End'));
    if (endTicks === null || endTicks <= startTicks) {
      this.issue('warning', 'CLIP_INVALID_RANGE', 'Clip con intervallo non valido: ignorata.', context);
      return null;
    }
    const sub = this.table.deref(child(cti, 'SubClip'));
    const master = this.table.deref(child(sub, 'MasterClip'));
    const clipObj = this.table.deref(child(sub, 'Clip'));
    const c = child(clipObj, 'Clip');
    const durTicks = endTicks - startTicks;

    const speedText = textAt(c, 'PlaybackSpeed');
    let speed = speedText !== null ? Number.parseFloat(speedText) : Number.NaN;
    const inTicks = parseTicks(textAt(c, 'InPoint')) ?? 0n;
    let outTicks = parseTicks(textAt(c, 'OutPoint'));
    if (outTicks === null) {
      const factor = Number.isFinite(speed) && speed !== 0 ? Math.abs(speed) : 1;
      outTicks = inTicks + BigInt(Math.round(Number(durTicks) * factor));
    }
    if (!Number.isFinite(speed) || speed === 0) {
      // Velocità non salvata: la si ricava dal rapporto sorgente/timeline.
      const ratio = Number(outTicks - inTicks) / Number(durTicks);
      speed = ratio > 0 && Math.abs(ratio - 1) > 0.0005 ? Number(ratio.toFixed(6)) : 1;
    }

    const src = this.table.deref(child(c, 'Source'));
    let media: MediaModel | null = null;
    let nestedSequenceId: string | undefined;
    if (src) {
      if (src.tagName.endsWith('SequenceSource')) {
        nestedSequenceId = at(src, 'SequenceSource/Sequence')?.getAttribute('ObjectURef') ?? undefined;
      } else {
        const mediaEl = this.table.deref(at(src, 'MediaSource/Media'));
        if (mediaEl) media = this.mediaFor(mediaEl, src);
      }
    }
    if (!media && !nestedSequenceId) {
      this.issue('warning', 'CLIP_NO_SOURCE', 'Clip senza sorgente risolvibile: esportata come offline.', context);
    }

    if (kind === 'audio' && media && media.audioChannels === undefined) {
      const layout = textAt(clipObj, 'AudioChannelLayout');
      if (layout) {
        try {
          const arr = JSON.parse(layout);
          if (Array.isArray(arr) && arr.length > 0) media.audioChannels = arr.length;
        } catch {
          /* layout non interpretabile: si lascia indefinito */
        }
      }
    }

    const name = textAt(sub, 'Name') || textAt(master, 'Name') || media?.name || 'Clip';
    return {
      id: `c${++this.clipCounter}`,
      kind,
      name,
      startTicks,
      endTicks,
      inTicks,
      outTicks,
      speed,
      enabled: !this.isDisabled(itemEl),
      media,
      nestedSequenceId,
      sourceChannelGroup: Number(textAt(sub, 'OrigChGrp') ?? 0) || 0,
      masterClipId: master?.getAttribute('ObjectUID') ?? master?.getAttribute('ObjectID') ?? undefined,
    };
  }

  // ─────────────────────────────── Media ───────────────────────────────

  private mediaFor(mediaEl: Element, sourceEl: Element): MediaModel {
    const cached = this.mediaByElement.get(mediaEl);
    if (cached) return cached;

    const title = textAt(mediaEl, 'Title') ?? '';
    const actual = textAt(mediaEl, 'ActualMediaFilePath') ?? '';
    const stored = textAt(mediaEl, 'FilePath') ?? '';
    const path = [actual, stored].find((p) => /[\\/]/.test(p));
    const relativePath = textAt(mediaEl, 'RelativePath') || undefined;

    const vs = this.table.deref(child(mediaEl, 'VideoStream'));
    const as = this.table.deref(child(mediaEl, 'AudioStream'));

    const media: MediaModel = {
      id: mediaEl.getAttribute('ObjectUID') ?? mediaEl.getAttribute('ObjectID') ?? `m${this.mediaByElement.size + 1}`,
      name: path ? basename(path) : title || 'Media',
      path,
      relativePath,
      synthetic: path ? undefined : syntheticKindOf(title),
      hasVideo: vs !== null,
      hasAudio: as !== null,
      isStill: parseBool(textAt(vs, 'IsStill')) === true,
    };

    if (vs) {
      const tpf = parseTicks(textAt(vs, 'FrameRate'));
      const rate = tpf ? frameRateFromTicksPerFrame(tpf) : null;
      if (rate) media.frameRate = rate;
      const rect = parseRect(textAt(vs, 'FrameRect'));
      if (rect) {
        media.width = rect.width;
        media.height = rect.height;
      }
      const par = parseRatio(textAt(vs, 'PixelAspectRatio'));
      if (par) media.pixelAspect = par;
      const ft = textAt(vs, 'FieldType');
      if (ft !== null) media.fieldOrder = ft === '1' ? 'upper' : ft === '2' ? 'lower' : 'progressive';
    }
    if (as) {
      const tps = parseTicks(textAt(as, 'FrameRate'));
      if (tps && tps > 0n) media.audioSampleRate = Math.round(Number(TICKS_PER_SECOND) / Number(tps));
      for (const tag of ['NumChannels', 'ChannelCount', 'Channels', 'NumberOfChannels']) {
        const n = Number(textAt(as, tag));
        if (Number.isInteger(n) && n > 0) {
          media.audioChannels = n;
          break;
        }
      }
    }
    const infinite = parseBool(textAt(mediaEl, 'Infinite')) === true;
    if (!infinite) {
      const duration =
        parseTicks(textAt(vs, 'Duration')) ?? parseTicks(textAt(as, 'Duration')) ?? parseTicks(textAt(sourceEl, 'OriginalDuration'));
      // 2^63-1 e simili indicano "indefinito".
      if (duration !== null && duration > 0n && duration < 9223372036854775807n) media.durationTicks = duration;
    }
    for (const tag of ['TimecodeStart', 'MediaStart', 'StartTime', 'Start']) {
      const t = parseTicks(textAt(mediaEl, tag));
      if (t !== null && t >= 0n) {
        media.timecodeStartTicks = t;
        break;
      }
    }
    if (media.timecodeStartTicks !== undefined && media.frameRate) {
      // Accetta il valore solo se cade su un fotogramma: evita di interpretare campi omonimi.
      if (media.timecodeStartTicks % ticksPerFrame(media.frameRate) !== 0n) media.timecodeStartTicks = undefined;
    }

    this.mediaByElement.set(mediaEl, media);
    return media;
  }

  // ──────────────────────────── Transizioni ────────────────────────────

  private findDescendant(el: Element, pred: (e: Element) => boolean, depth = 4): Element | null {
    if (depth < 0) return null;
    for (let c = el.firstElementChild; c; c = c.nextElementSibling) {
      if (pred(c)) return c;
      const found = this.findDescendant(c, pred, depth - 1);
      if (found) return found;
    }
    return null;
  }

  private transitionName(obj: Element): string | null {
    const candidates = new Set(['DisplayName', 'MatchName', 'Name', 'TransitionName']);
    const search = (el: Element): string | null => {
      const named = this.findDescendant(el, (e) => candidates.has(e.tagName) && !!e.textContent?.trim(), 5);
      return named ? named.textContent!.trim() : null;
    };
    let raw = search(obj);
    if (!raw) {
      // Il nome può stare in un componente referenziato.
      const refs = obj.querySelectorAll('[ObjectRef],[ObjectURef]');
      for (const r of Array.from(refs).slice(0, 8)) {
        const target = this.table.deref(r);
        if (target) raw = search(target);
        if (raw) break;
      }
    }
    if (!raw) return null;
    for (const [re, label] of KNOWN_TRANSITIONS) if (re.test(raw)) return label;
    return raw.replace(/^AE\.ADBE\s*/i, '').replace(/^ADBE\s*/i, '');
  }

  private parseTransition(obj: Element | null, kind: ClipKind, clips: ClipModel[], context: string): TransitionModel | null {
    if (!obj) return null;
    const ti = this.findDescendant(obj, (e) => e.tagName === 'TrackItem' && child(e, 'End') !== null);
    const startTicks = parseTicks(textAt(ti, 'Start')) ?? 0n;
    const endTicks = parseTicks(textAt(ti, 'End'));
    if (endTicks === null || endTicks <= startTicks) {
      this.issue('warning', 'TRANSITION_UNREADABLE', 'Transizione non leggibile: ignorata.', context);
      return null;
    }
    let name = this.transitionName(obj);
    if (!name) {
      name = kind === 'video' ? 'Cross Dissolve' : 'Cross Fade (+3dB)';
      this.issue('info', 'TRANSITION_NAME_DEFAULT', `Tipo di transizione non determinabile: esportata come "${name}".`, context);
    }
    return {
      id: `t${++this.clipCounter}`,
      kind,
      name,
      startTicks,
      endTicks,
      alignment: this.alignmentOf(startTicks, endTicks, clips),
    };
  }

  private alignmentOf(start: bigint, end: bigint, clips: ClipModel[]): TransitionAlignment {
    const endsAt = (t: bigint) => clips.some((c) => c.endTicks === t);
    const startsAt = (t: bigint) => clips.some((c) => c.startTicks === t);
    const cutInside = clips.some((c) => c.endTicks > start && c.endTicks < end && startsAt(c.endTicks));
    if (cutInside) return 'center';
    if (startsAt(start)) return endsAt(start) ? 'start' : 'start-black';
    if (endsAt(end)) return startsAt(end) ? 'end' : 'end-black';
    return 'center';
  }

  // ─────────────────────────── Collegamenti ───────────────────────────

  private assignLinks(seqEl: Element, clipByElement: Map<Element, ClipModel>): void {
    let group = 0;
    const linkContainer = at(seqEl, 'PersistentGroupContainer/LinkContainer');
    if (linkContainer) {
      const byParent = new Map<Element, ClipModel[]>();
      for (const refEl of Array.from(linkContainer.querySelectorAll('[ObjectRef]'))) {
        const target = this.table.deref(refEl);
        if (!target) continue;
        const direct = clipByElement.get(target);
        if (direct) {
          const parent = refEl.parentElement ?? linkContainer;
          const list = byParent.get(parent) ?? [];
          list.push(direct);
          byParent.set(parent, list);
          continue;
        }
        const members: ClipModel[] = [];
        for (const inner of Array.from(target.querySelectorAll('[ObjectRef]'))) {
          const clip = clipByElement.get(this.table.deref(inner) as Element);
          if (clip) members.push(clip);
        }
        if (members.length > 1) {
          group++;
          for (const m of members) m.linkGroup ??= group;
        }
      }
      for (const members of byParent.values()) {
        if (members.length > 1) {
          group++;
          for (const m of members) m.linkGroup ??= group;
        }
      }
    }
    // Ripiego: stessa ripresa, stessa posizione, tipi diversi ⇒ collegate.
    const buckets = new Map<string, ClipModel[]>();
    for (const clip of clipByElement.values()) {
      if (clip.linkGroup !== undefined || !clip.masterClipId) continue;
      const key = `${clip.masterClipId}|${clip.startTicks}|${clip.endTicks}`;
      const list = buckets.get(key) ?? [];
      list.push(clip);
      buckets.set(key, list);
    }
    for (const members of buckets.values()) {
      const kinds = new Set(members.map((m) => m.kind));
      if (members.length > 1 && kinds.size > 1) {
        group++;
        for (const m of members) m.linkGroup = group;
      }
    }
  }

  // ───────────────────────────── Marker ─────────────────────────────

  private parseMarkers(ref: Element | null, context: string): MarkerModel[] {
    const obj = this.table.deref(ref);
    if (!obj) return [];
    const markers: MarkerModel[] = [];
    for (const entry of children(child(obj, 'Markers'), 'Marker')) {
      const markerObj = this.table.deref(child(entry, 'Second')) ?? entry;
      const dva = textAt(markerObj, 'DVAMarker');
      if (!dva) continue;
      try {
        // I tick vanno letti come stringhe per non perdere precisione.
        const data = JSON.parse(dva.replace(/"ticks"\s*:\s*(-?\d+)/g, '"ticks":"$1"'));
        const m = data.DVAMarker ?? data;
        const start = parseTicks(m.mStartTime?.ticks);
        if (start === null) continue;
        markers.push({
          name: String(m.mName ?? ''),
          comment: String(m.mComment ?? m.mCommentText ?? m.mDescription ?? ''),
          startTicks: start,
          durationTicks: parseTicks(m.mDuration?.ticks) ?? 0n,
          type: String(m.mType ?? 'Comment'),
          color: m.mColor !== undefined ? String(m.mColor) : undefined,
        });
      } catch {
        this.issue('warning', 'MARKER_UNREADABLE', 'Un marker non è leggibile ed è stato ignorato.', context);
      }
    }
    markers.sort((a, b) => (a.startTicks < b.startTicks ? -1 : a.startTicks > b.startTicks ? 1 : 0));
    return markers;
  }
}

/** Converte il documento XML di un .prproj nel modello intermedio. */
export function parsePremiereProject(doc: Document, fileName: string): ProjectModel {
  const root = doc.documentElement;
  if (!root || root.tagName !== 'PremiereData') {
    throw new ConversionError('NOT_PREMIERE', 'Il documento non è un progetto Premiere Pro.', 'Carica il file .prproj del progetto.');
  }
  const model = new PrprojParser(root).parse(fileName);
  if (model.sequences.length === 0) {
    throw new ConversionError(
      'NO_SEQUENCES',
      'Il progetto non contiene sequenze da convertire.',
      'Apri il progetto in Premiere Pro e verifica che contenga almeno una sequenza.',
    );
  }
  return model;
}
