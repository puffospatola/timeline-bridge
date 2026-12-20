/**
 * Schema FCPXML 1.9 trascritto dalla DTD di Apple (FCPXMLv1_9.dtd).
 * Copre gli elementi che l'esportatore può generare più quelli che la DTD
 * ammette negli stessi punti; un elemento fuori da questo insieme viene
 * segnalato. Le entità parametriche della DTD sono espanse qui sotto.
 */
import { parseFcpTime } from '../time';
import type { AttrSpec, ElementSpec, SchemaSpec, SemanticContext } from './engine';

const ANCHOR = '(audio | video | clip | title | caption | mc-clip | ref-clip | sync-clip | asset-clip | audition | spine)';
const CLIP_ITEM = '(audio | video | clip | title | mc-clip | ref-clip | sync-clip | asset-clip | audition | gap)';
const MARKER = '(marker | chapter-marker | rating | keyword | analysis-marker)';
const TIMING = 'conform-rate? timeMap?';
const INTRINSIC_VIDEO =
  'adjust-crop? adjust-corners? adjust-conform? adjust-transform? adjust-blend? adjust-stabilization? adjust-rollingShutter? adjust-360-transform? adjust-reorient? adjust-orientation?';
const INTRINSIC_AUDIO = 'adjust-volume? adjust-panner?';
const VIDEO_FILTER = '(filter-video | filter-video-mask)';
const EVENT_ITEM = '(clip | audition | mc-clip | ref-clip | sync-clip | asset-clip | collection-folder | keyword-collection | smart-collection | project)';

const time = (required = false): AttrSpec => ({ type: 'time', required });
const str = (required = false): AttrSpec => ({ type: 'string', required });
const bool01: AttrSpec = { type: 'bool01' };
const FRAME_SAMPLING = ['floor', 'nearest-neighbor', 'frame-blending', 'optical-flow-classic', 'optical-flow'];

const aoAttrs: Record<string, AttrSpec> = { lane: { type: 'int' }, offset: time() };
const clipAttrs = (durationRequired: boolean): Record<string, AttrSpec> => ({
  ...aoAttrs,
  name: str(),
  start: time(),
  duration: time(durationRequired),
  enabled: bool01,
});

const elements: Record<string, ElementSpec> = {
  fcpxml: {
    content: `import-options? resources? (library | event* | ${EVENT_ITEM}*)`,
    attrs: { version: { required: true, fixed: '1.9' } },
  },
  resources: { content: '(asset | effect | format | media)*' },
  format: {
    attrs: {
      id: { type: 'id', required: true },
      name: str(),
      frameDuration: time(),
      fieldOrder: str(),
      width: { type: 'uint' },
      height: { type: 'uint' },
      paspH: { type: 'uint' },
      paspV: { type: 'uint' },
      colorSpace: str(),
      projection: str(),
      stereoscopic: str(),
    },
  },
  asset: {
    content: 'media-rep+ metadata?',
    attrs: {
      id: { type: 'id', required: true },
      name: str(),
      uid: str(),
      start: time(),
      duration: time(),
      hasVideo: bool01,
      format: { type: 'idref', refTo: ['format'] },
      hasAudio: bool01,
      videoSources: { type: 'uint' },
      audioSources: { type: 'uint' },
      audioChannels: { type: 'uint' },
      audioRate: { type: 'uint' },
      customLUTOverride: str(),
      colorSpaceOverride: str(),
      projectionOverride: str(),
      stereoscopicOverride: str(),
    },
  },
  'media-rep': {
    content: 'bookmark?',
    attrs: {
      kind: { type: 'enum', values: ['original-media', 'proxy-media'] },
      src: { type: 'url', required: true },
      sig: str(),
      suggestedFilename: str(),
    },
  },
  bookmark: { text: 'string' },
  media: {
    content: '(multicam | sequence)?',
    attrs: { id: { type: 'id', required: true }, name: str(), uid: str(), projectRef: str(), modDate: str() },
  },
  effect: { attrs: { id: { type: 'id', required: true }, name: str(), uid: str(true), src: str() } },
  library: {
    content: '(event | smart-collection)*',
    attrs: { location: str(), colorProcessing: { type: 'enum', values: ['standard', 'wide', 'wide-hdr'] } },
  },
  event: { content: `${EVENT_ITEM}*`, attrs: { name: str(), uid: str() } },
  project: { content: 'sequence', attrs: { name: str(), uid: str(), id: { type: 'id' }, modDate: str() } },
  sequence: {
    content: 'note? spine metadata?',
    attrs: {
      format: { type: 'idref', required: true, refTo: ['format'] },
      duration: time(),
      tcStart: time(),
      tcFormat: { type: 'enum', values: ['DF', 'NDF'] },
      audioLayout: { type: 'enum', values: ['mono', 'stereo', 'surround'] },
      audioRate: { type: 'enum', values: ['32k', '44.1k', '48k', '88.2k', '96k', '176.4k', '192k'] },
      renderFormat: str(),
      keywords: str(),
    },
  },
  spine: { content: `(${CLIP_ITEM} | transition)*`, attrs: { ...aoAttrs, name: str(), format: { type: 'idref', refTo: ['format'] } } },
  'asset-clip': {
    content: `note? ${TIMING} ${INTRINSIC_VIDEO} ${INTRINSIC_AUDIO} ${ANCHOR}* ${MARKER}* audio-channel-source* ${VIDEO_FILTER}* filter-audio* metadata?`,
    attrs: {
      ref: { type: 'idref', required: true, refTo: ['asset'] },
      ...clipAttrs(false),
      srcEnable: { type: 'enum', values: ['all', 'audio', 'video'] },
      audioStart: time(),
      audioDuration: time(),
      format: { type: 'idref', refTo: ['format'] },
      tcStart: time(),
      tcFormat: { type: 'enum', values: ['DF', 'NDF'] },
      modDate: str(),
      audioRole: str(),
      videoRole: str(),
    },
  },
  video: {
    content: `param* note? ${TIMING} ${INTRINSIC_VIDEO} ${ANCHOR}* ${MARKER}* ${VIDEO_FILTER}* reserved?`,
    attrs: { ref: { type: 'idref', required: true, refTo: ['asset', 'effect'] }, ...clipAttrs(true), srcID: str(), role: str() },
  },
  'ref-clip': {
    content: `note? ${TIMING} ${INTRINSIC_VIDEO} ${INTRINSIC_AUDIO} ${ANCHOR}* ${MARKER}* audio-role-source* ${VIDEO_FILTER}* filter-audio* metadata?`,
    attrs: {
      ref: { type: 'idref', required: true, refTo: ['media'] },
      ...clipAttrs(true),
      srcEnable: { type: 'enum', values: ['all', 'audio', 'video'] },
      useAudioSubroles: bool01,
      modDate: str(),
    },
  },
  title: {
    content: `param* text* text-style-def* note? ${INTRINSIC_VIDEO} ${ANCHOR}* ${MARKER}* ${VIDEO_FILTER}* metadata?`,
    attrs: { ref: { type: 'idref', required: true, refTo: ['effect'] }, ...clipAttrs(true), role: str() },
  },
  text: {
    content: 'text-style*',
    text: 'string',
    attrs: {
      'display-style': { type: 'enum', values: ['pop-on', 'paint-on', 'roll-up'] },
      'roll-up-height': str(),
      position: str(),
      placement: { type: 'enum', values: ['left', 'right', 'top', 'bottom'] },
      alignment: { type: 'enum', values: ['left', 'center', 'right'] },
    },
  },
  'text-style-def': { content: 'text-style', attrs: { id: { type: 'id', required: true }, name: str() } },
  'text-style': {
    content: 'param*',
    text: 'string',
    attrs: {
      ref: { type: 'idref', refTo: ['text-style-def'] },
      font: str(),
      fontSize: str(),
      fontFace: str(),
      fontColor: str(),
      backgroundColor: str(),
      bold: bool01,
      italic: bool01,
      strokeColor: str(),
      strokeWidth: str(),
      baseline: str(),
      shadowColor: str(),
      shadowOffset: str(),
      shadowBlurRadius: str(),
      kerning: str(),
      alignment: { type: 'enum', values: ['left', 'center', 'right', 'justified'] },
      lineSpacing: str(),
      tabStops: str(),
      baselineOffset: str(),
      underline: bool01,
    },
  },
  gap: {
    content: `note? ${ANCHOR}* ${MARKER}* metadata?`,
    attrs: { name: str(), offset: time(), start: time(), duration: time(true), enabled: bool01 },
  },
  transition: {
    content: `filter-video? filter-audio? ${MARKER}* metadata? reserved?`,
    attrs: { name: str(), offset: time(), duration: time(true) },
  },
  'filter-video': {
    content: 'info-asc-cdl? data* param*',
    attrs: { ref: { type: 'idref', required: true, refTo: ['effect'] }, name: str(), enabled: bool01 },
  },
  param: { content: 'fadeIn? fadeOut? keyframeAnimation? param*', attrs: { name: str(true), key: str(), value: str(), enabled: bool01 } },
  marker: { attrs: { start: time(true), duration: time(), value: str(true), completed: str(), note: str() } },
  'chapter-marker': { attrs: { start: time(true), duration: time(), value: str(true), note: str(), posterOffset: time() } },
  'conform-rate': {
    attrs: {
      scaleEnabled: bool01,
      srcFrameRate: { type: 'enum', values: ['23.98', '24', '25', '29.97', '30', '60', '47.95', '48', '50', '59.94'] },
      frameSampling: { type: 'enum', values: FRAME_SAMPLING },
    },
  },
  timeMap: { content: 'timept*', attrs: { frameSampling: { type: 'enum', values: FRAME_SAMPLING }, preservesPitch: bool01 } },
  timept: {
    attrs: {
      time: time(true),
      value: str(true),
      interp: { type: 'enum', values: ['smooth2', 'linear', 'smooth'] },
      inTime: time(),
      outTime: time(),
    },
  },
  note: { text: 'string' },
  metadata: { content: 'md*' },
  md: { content: 'array?', attrs: { key: str(true), value: str(), editable: bool01, type: str(), displayName: str(), description: str(), source: str() } },
  array: { content: 'string*' },
  string: { text: 'string' },
};

// ───────────────────────────── Semantica ─────────────────────────────

type Q = [bigint, bigint];
const add = (a: Q, b: Q): Q => [a[0] * b[1] + b[0] * a[1], a[1] * b[1]];
const cmp = (a: Q, b: Q): number => {
  const l = a[0] * b[1];
  const r = b[0] * a[1];
  return l < r ? -1 : l > r ? 1 : 0;
};
const isMultiple = (t: Q, unit: Q): boolean => (t[0] * unit[1]) % (unit[0] * t[1]) === 0n;
const fmt = (q: Q) => `${q[0]}/${q[1]}s`;

function timeAttr(el: Element, name: string, fallback: Q | null = null): Q | null {
  const v = el.getAttribute(name);
  return v === null ? fallback : parseFcpTime(v);
}

const SPINE_ITEMS = new Set(['audio', 'video', 'clip', 'title', 'mc-clip', 'ref-clip', 'sync-clip', 'asset-clip', 'audition', 'gap']);
const ANCHORABLE = new Set(['audio', 'video', 'clip', 'title', 'caption', 'mc-clip', 'ref-clip', 'sync-clip', 'asset-clip', 'audition']);

function semantic(ctx: SemanticContext): void {
  const { doc, ids } = ctx;
  for (const seq of Array.from(doc.getElementsByTagName('sequence'))) {
    const format = ids.get(seq.getAttribute('format') ?? '');
    const frame = format ? timeAttr(format, 'frameDuration') : null;
    const spine = Array.from(seq.children).find((c) => c.tagName === 'spine');
    if (!spine) continue;

    // Storyline principale contigua: ogni elemento inizia dove finisce il precedente.
    let expected: Q = [0n, 1n];
    let first = true;
    for (const item of Array.from(spine.children)) {
      if (item.tagName === 'transition') continue;
      if (!SPINE_ITEMS.has(item.tagName)) continue;
      if (item.hasAttribute('lane')) ctx.error(item, `Gli elementi della storyline principale non devono avere l'attributo lane.`);
      const offset = timeAttr(item, 'offset', [0n, 1n]);
      const duration = timeAttr(item, 'duration');
      if (!offset || !duration) continue;
      if (first) {
        expected = offset;
        first = false;
      } else if (cmp(offset, expected) !== 0) {
        ctx.error(item, `Storyline non contigua: offset ${fmt(offset)}, atteso ${fmt(expected)}.`);
      }
      if (cmp(duration, [0n, 1n]) <= 0) ctx.error(item, 'Durata nulla o negativa.');
      if (frame && (!isMultiple(offset, frame) || !isMultiple(duration, frame))) {
        ctx.warn(item, 'Offset o durata non allineati al fotogramma della sequenza: Final Cut potrebbe segnalarlo.');
      }
      expected = add(offset, duration);
    }
    const seqDuration = timeAttr(seq, 'duration');
    if (seqDuration && !first && cmp(seqDuration, expected) !== 0) {
      ctx.warn(seq, `Durata della sequenza (${fmt(seqDuration)}) diversa dalla lunghezza della storyline (${fmt(expected)}).`);
    }
  }

  // Clip collegate: devono avere una lane.
  for (const el of Array.from(doc.getElementsByTagName('*'))) {
    const parent = el.parentElement;
    if (!parent || !ANCHORABLE.has(el.tagName) || parent.tagName === 'spine' || parent.tagName === 'event') continue;
    if (!SPINE_ITEMS.has(parent.tagName)) continue;
    const lane = el.getAttribute('lane');
    if (lane === null || lane === '0') ctx.warn(el, 'Clip collegata senza lane: verrà inserita dentro la clip genitore.');
    const duration = timeAttr(el, 'duration');
    if (duration && cmp(duration, [0n, 1n]) <= 0) ctx.error(el, 'Durata nulla o negativa.');
  }

  // Clip entro i limiti del media (se non c'è una rimappatura del tempo).
  for (const clip of Array.from(doc.getElementsByTagName('asset-clip'))) {
    const asset = ids.get(clip.getAttribute('ref') ?? '');
    if (!asset || asset.tagName !== 'asset') continue;
    if (Array.from(clip.children).some((c) => c.tagName === 'timeMap')) continue;
    const aStart = timeAttr(asset, 'start', [0n, 1n])!;
    const aDur = timeAttr(asset, 'duration');
    const start = timeAttr(clip, 'start', aStart);
    const duration = timeAttr(clip, 'duration');
    if (!aDur || !start || !duration || aDur[0] === 0n) continue;
    if (cmp(start, aStart) < 0) ctx.warn(clip, 'Il punto di attacco precede l\'inizio del media.');
    if (cmp(add(start, duration), add(aStart, aDur)) > 0) ctx.warn(clip, 'Il punto di uscita supera la fine del media.');
  }

  for (const rep of Array.from(doc.getElementsByTagName('media-rep'))) {
    const src = rep.getAttribute('src') ?? '';
    if (!src.startsWith('file://')) ctx.warn(rep, `Il percorso del media non è un URL file:// (${src}).`);
  }
}

export const fcpxmlSchema: SchemaSpec = {
  id: 'fcpxml-1.9',
  name: 'FCPXML 1.9 (DTD Apple)',
  root: 'fcpxml',
  elements,
  semantic,
};
