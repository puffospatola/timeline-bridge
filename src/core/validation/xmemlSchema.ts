/**
 * XMEML schema (Final Cut Pro 7 XML, versions 4-5).
 * The FCP7 DTD does not impose an order on the children of most elements
 * and importers (Resolve, Premiere) are tolerant, so this checks the allowed
 * elements, the required ones, the value types and the internal consistency
 * (ids, references, overlaps, durations).
 */
import type { ElementSpec, SchemaSpec, SemanticContext } from './engine';

const anyOf = (...names: string[]) => `(${names.join(' | ')})*`;
const intLeaf: ElementSpec = { text: 'int' };
const uintLeaf: ElementSpec = { text: 'uint' };
const boolLeaf: ElementSpec = { text: 'boolTF' };
const strLeaf: ElementSpec = { text: 'string' };

const elements: Record<string, ElementSpec> = {
  xmeml: { content: anyOf('sequence', 'project', 'clip', 'bin', 'importoptions'), attrs: { version: { required: true, type: 'enum', values: ['1', '2', '3', '4', '5'] } } },
  project: { content: anyOf('name', 'children'), requiredChildren: ['children'] },
  children: { content: anyOf('sequence', 'clip', 'bin') },
  sequence: {
    content: anyOf('uuid', 'name', 'duration', 'rate', 'timecode', 'in', 'out', 'media', 'marker', 'labels', 'comments', 'logginginfo', 'ismasterclip'),
    attrs: { id: { type: 'string' } },
    anyAttrs: true,
  },
  uuid: strLeaf,
  name: strLeaf,
  duration: intLeaf,
  in: intLeaf,
  out: intLeaf,
  start: intLeaf,
  end: intLeaf,
  frame: intLeaf,
  timebase: uintLeaf,
  ntsc: boolLeaf,
  enabled: boolLeaf,
  locked: boolLeaf,
  anamorphic: boolLeaf,
  reverse: boolLeaf,
  width: uintLeaf,
  height: uintLeaf,
  depth: uintLeaf,
  samplerate: uintLeaf,
  channelcount: uintLeaf,
  colordepth: uintLeaf,
  numOutputChannels: uintLeaf,
  trackindex: uintLeaf,
  clipindex: uintLeaf,
  groupindex: uintLeaf,
  wipecode: intLeaf,
  wipeaccuracy: intLeaf,
  startratio: strLeaf,
  endratio: strLeaf,
  pproTicksIn: intLeaf,
  pproTicksOut: intLeaf,
  masterclipid: strLeaf,
  linkclipref: strLeaf,
  pathurl: { text: 'url' },
  string: strLeaf,
  comment: strLeaf,
  pixelaspectratio: strLeaf,
  effectid: strLeaf,
  effectcategory: strLeaf,
  parameterid: strLeaf,
  valuemin: strLeaf,
  valuemax: strLeaf,
  value: strLeaf,
  displayformat: { text: 'enum', textValues: ['DF', 'NDF'] },
  fielddominance: { text: 'enum', textValues: ['none', 'upper', 'lower'] },
  mediatype: { text: 'enum', textValues: ['video', 'audio'] },
  alignment: { text: 'enum', textValues: ['center', 'start', 'end', 'end-black', 'start-black'] },
  effecttype: { text: 'enum', textValues: ['transition', 'generator', 'filter', 'motion', 'effect'] },
  rate: { content: anyOf('timebase', 'ntsc'), requiredChildren: ['timebase'] },
  timecode: { content: anyOf('rate', 'string', 'frame', 'displayformat', 'source', 'reel', 'field'), requiredChildren: ['rate'] },
  media: { content: anyOf('video', 'audio') },
  'media/video': { content: anyOf('format', 'track', 'samplecharacteristics', 'duration') },
  'media/audio': { content: anyOf('numOutputChannels', 'format', 'outputs', 'track', 'samplecharacteristics', 'channelcount', 'layout', 'audiochannel') },
  format: { content: anyOf('samplecharacteristics') },
  samplecharacteristics: {
    content: anyOf('rate', 'width', 'height', 'anamorphic', 'pixelaspectratio', 'fielddominance', 'colordepth', 'codec', 'depth', 'samplerate'),
  },
  codec: { content: anyOf('name', 'appspecificdata') },
  track: {
    content: anyOf('clipitem', 'transitionitem', 'generatoritem', 'enabled', 'locked', 'outputchannelindex'),
    anyAttrs: true,
  },
  clipitem: {
    content: anyOf(
      'masterclipid', 'name', 'enabled', 'duration', 'rate', 'start', 'end', 'in', 'out', 'pproTicksIn', 'pproTicksOut',
      'alphatype', 'pixelaspectratio', 'anamorphic', 'file', 'sequence', 'sourcetrack', 'filter', 'link', 'marker',
      'comments', 'labels', 'logginginfo', 'colorinfo', 'stillframe', 'ismasterclip',
    ),
    requiredChildren: ['name', 'start', 'end', 'in', 'out'],
    attrs: { id: { type: 'string', required: true } },
    anyAttrs: true,
  },
  generatoritem: {
    content: anyOf('name', 'enabled', 'duration', 'rate', 'start', 'end', 'in', 'out', 'alphatype', 'effect', 'filter', 'marker', 'link'),
    requiredChildren: ['name', 'start', 'end', 'effect'],
    attrs: { id: { type: 'string', required: true } },
  },
  alphatype: { text: 'enum', textValues: ['none', 'straight', 'black', 'white'] },
  file: {
    content: anyOf('name', 'pathurl', 'rate', 'duration', 'timecode', 'media'),
    attrs: { id: { type: 'string', required: true } },
  },
  sourcetrack: { content: anyOf('mediatype', 'trackindex'), requiredChildren: ['mediatype'] },
  link: { content: anyOf('linkclipref', 'mediatype', 'trackindex', 'clipindex', 'groupindex'), requiredChildren: ['linkclipref'] },
  transitionitem: {
    content: anyOf('rate', 'start', 'end', 'alignment', 'cutPointTicks', 'effect'),
    requiredChildren: ['start', 'end', 'effect'],
  },
  cutPointTicks: intLeaf,
  effect: {
    content: anyOf('name', 'effectid', 'effectcategory', 'effecttype', 'mediatype', 'wipecode', 'wipeaccuracy', 'startratio', 'endratio', 'reverse', 'parameter'),
    requiredChildren: ['name', 'effectid'],
  },
  filter: { content: anyOf('effect', 'enabled', 'start', 'end') },
  parameter: { content: anyOf('parameterid', 'name', 'valuemin', 'valuemax', 'value', 'keyframe'), anyAttrs: true },
  marker: { content: anyOf('name', 'comment', 'in', 'out'), requiredChildren: ['in'] },
};

const directChild = (el: Element, name: string) => Array.from(el.children).find((c) => c.tagName === name) ?? null;
const intOf = (el: Element | null, name: string): number | null => {
  const c = el ? directChild(el, name) : null;
  if (!c) return null;
  const n = Number((c.textContent ?? '').trim());
  return Number.isInteger(n) ? n : null;
};

function semantic(ctx: SemanticContext): void {
  const { doc } = ctx;

  // Files and sequences: the first occurrence must contain the full definition.
  for (const tag of ['file', 'sequence']) {
    const defined = new Set<string>();
    for (const el of Array.from(doc.getElementsByTagName(tag))) {
      const id = el.getAttribute('id');
      if (!id) continue;
      const isDefinition = el.children.length > 0;
      if (isDefinition) {
        if (defined.has(id)) ctx.error(el, `<${tag} id="${id}"> is defined more than once.`);
        defined.add(id);
      } else if (!defined.has(id)) {
        ctx.error(el, `<${tag} id="${id}"/> references an element that is not defined yet.`);
      }
    }
  }

  // Unique clip ids and link references.
  const clipIds = new Set<string>();
  for (const tag of ['clipitem', 'generatoritem']) {
    for (const el of Array.from(doc.getElementsByTagName(tag))) {
      const id = el.getAttribute('id') ?? '';
      if (clipIds.has(id)) ctx.error(el, `Duplicate clip id "${id}".`);
      clipIds.add(id);
    }
  }
  for (const ref of Array.from(doc.getElementsByTagName('linkclipref'))) {
    const id = (ref.textContent ?? '').trim();
    if (!clipIds.has(id)) ctx.error(ref, `The link points to a clip that does not exist: "${id}".`);
  }

  // Tracks: valid ranges and no overlaps.
  for (const track of Array.from(doc.getElementsByTagName('track'))) {
    const items = Array.from(track.children).filter((c) => c.tagName === 'clipitem' || c.tagName === 'generatoritem');
    const spans: { s: number; e: number; el: Element }[] = [];
    for (const item of items) {
      const s = intOf(item, 'start');
      const e = intOf(item, 'end');
      if (s === null || e === null || s < 0 || e < 0) continue; // -1 = next to a transition
      if (e <= s) ctx.error(item, `Invalid range: start ${s}, end ${e}.`);
      spans.push({ s, e, el: item });
      const inF = intOf(item, 'in');
      const outF = intOf(item, 'out');
      const hasRemap = Array.from(item.getElementsByTagName('effectid')).some((x) => x.textContent?.trim() === 'timeremap');
      if (inF !== null && outF !== null) {
        if (outF <= inF) ctx.error(item, `Invalid in/out points: in ${inF}, out ${outF}.`);
        else if (!hasRemap && outF - inF !== e - s) ctx.warn(item, `The source duration (out − in = ${outF - inF}) differs from the timeline duration (${e - s}).`);
      }
    }
    spans.sort((a, b) => a.s - b.s);
    for (let i = 1; i < spans.length; i++) {
      if (spans[i].s < spans[i - 1].e) ctx.error(spans[i].el, 'The clip overlaps the previous one on the same track.');
    }
  }

  for (const seq of Array.from(doc.getElementsByTagName('sequence'))) {
    if (seq.children.length === 0) continue;
    const duration = intOf(seq, 'duration');
    let maxEnd = 0;
    for (const e of Array.from(seq.getElementsByTagName('end'))) {
      if (e.parentElement?.parentElement?.parentElement?.parentElement?.parentElement !== seq) continue;
      const n = Number(e.textContent);
      if (Number.isFinite(n)) maxEnd = Math.max(maxEnd, n);
    }
    if (duration !== null && duration < maxEnd) ctx.warn(seq, `The sequence duration (${duration}) is shorter than the end of the last clip (${maxEnd}).`);
    if (!directChild(seq, 'rate')) ctx.error(seq, 'The sequence does not specify its rate (<rate>).');
  }

  for (const p of Array.from(doc.getElementsByTagName('pathurl'))) {
    if (!(p.textContent ?? '').trim().startsWith('file://')) ctx.warn(p, 'The media path is not a file:// URL.');
  }
  for (const m of Array.from(doc.getElementsByTagName('marker'))) {
    const inF = intOf(m, 'in');
    const outF = intOf(m, 'out');
    if (inF !== null && outF !== null && outF !== -1 && outF < inF) ctx.error(m, 'The marker out point is before its in point.');
  }
}

export const xmemlSchema: SchemaSpec = {
  id: 'xmeml-4',
  name: 'XMEML 4 (Final Cut Pro 7 XML)',
  root: 'xmeml',
  elements,
  contextual: {
    'media/video': elements['media/video'],
    'media/audio': elements['media/audio'],
  },
  semantic,
};
