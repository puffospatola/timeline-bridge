/**
 * Esportatore XMEML (Final Cut Pro 7 XML, versione 4).
 * È il formato di interscambio letto da DaVinci Resolve, Premiere Pro,
 * Avid (tramite strumenti), Vegas e molti altri.
 *
 * Regole principali:
 *  - start/end e in/out in fotogrammi alla frequenza della sequenza;
 *  - con velocità ≠ 100% in/out e durata sono in tempo "rallentato" e si
 *    aggiunge il filtro Time Remap (come fa Premiere);
 *  - ogni <file> è definito per intero la prima volta e poi solo richiamato;
 *  - le sequenze annidate sono definite prima dei contenitori (o inline).
 */
import type { ClipModel, Issue, MediaModel, ProjectModel, SequenceModel, TrackModel, TransitionModel } from '../model';
import { type FrameRate, framesToTimecode, isNtsc, timebase } from '../time';
import { type XNode, el, leaf, pathToFileUrl, remapPath, serialize } from '../xml/writer';
import {
  FrameMapper,
  clipFrames,
  issue,
  mediaDurationFrames,
  safeFileName,
  sequencesWithDependencies,
  stripExtension,
} from './common';
import type { ExportOptions, ExportResult, ExportStats, Exporter } from './types';

const bool = (b: boolean) => (b ? 'TRUE' : 'FALSE');

function rateNode(rate: FrameRate): XNode {
  return el('rate', null, [leaf('timebase', timebase(rate)), leaf('ntsc', bool(isNtsc(rate)))]);
}

function pixelAspectName(par: { num: number; den: number }, width: number): string | null {
  const r = par.num / par.den;
  if (Math.abs(r - 1) < 0.001) return 'square';
  if (Math.abs(r - 10 / 11) < 0.01 || Math.abs(r - 0.9) < 0.01) return 'NTSC-601';
  if (Math.abs(r - 59 / 54) < 0.01 || Math.abs(r - 12 / 11) < 0.01) return 'PAL-601';
  if (Math.abs(r - 4 / 3) < 0.01) return width === 960 ? 'HD-(960x720)' : 'HD-(1440x1080)';
  if (Math.abs(r - 1.5) < 0.01) return 'HD-(1280x1080)';
  return null;
}

const TRANSITION_IDS: Record<string, { effectid: string; category: string }> = {
  'Cross Dissolve': { effectid: 'Cross Dissolve', category: 'Dissolve' },
  'Additive Dissolve': { effectid: 'Additive Dissolve', category: 'Dissolve' },
  'Dip to Black': { effectid: 'Dip to Color Dissolve', category: 'Dissolve' },
  'Dip to White': { effectid: 'Dip to Color Dissolve', category: 'Dissolve' },
  'Film Dissolve': { effectid: 'Cross Dissolve', category: 'Dissolve' },
  'Cross Fade (+3dB)': { effectid: 'KGAudioTransCrossFade3dB', category: 'Crossfade' },
  'Constant Power': { effectid: 'KGAudioTransCrossFade3dB', category: 'Crossfade' },
  'Cross Fade (0dB)': { effectid: 'KGAudioTransCrossFade0dB', category: 'Crossfade' },
  'Constant Gain': { effectid: 'KGAudioTransCrossFade0dB', category: 'Crossfade' },
  'Exponential Fade': { effectid: 'KGAudioTransCrossFade3dB', category: 'Crossfade' },
};

class XmemlBuilder {
  private readonly issues: Issue[] = [];
  private readonly stats: ExportStats = { sequences: 0, clips: 0, media: 0, transitions: 0, markers: 0, skipped: 0 };
  private readonly fileIds = new Map<string, string>();
  private readonly definedFiles = new Set<string>();
  private readonly masterIds = new Map<string, string>();
  private readonly sequenceIds = new Map<string, string>();
  private readonly definedSequences = new Set<string>();
  private readonly clipItemIds = new Map<string, string>();
  private generatorCounter = 0;
  private readonly seqById: Map<string, SequenceModel>;

  constructor(private readonly project: ProjectModel, private readonly options: ExportOptions) {
    this.seqById = new Map(project.sequences.map((s) => [s.id, s]));
  }

  build(): { xml: string; issues: Issue[]; stats: ExportStats } {
    const sequences = sequencesWithDependencies(this.project, this.options.sequenceIds);
    sequences.forEach((s, i) => this.sequenceIds.set(s.id, `sequence-${i + 1}`));
    // Id delle clip assegnati in anticipo: i <link> possono puntare a clip non ancora scritte.
    for (const s of sequences) {
      for (const t of [...s.videoTracks, ...s.audioTracks]) {
        for (const c of t.clips) {
          if (!c.media?.synthetic) this.clipItemIds.set(c.id, `clipitem-${this.clipItemIds.size + 1}`);
        }
      }
    }
    // In modalità singola le annidate vengono definite dentro le clip; con più
    // sequenze ognuna è definita al primo livello, con le annidate prima.
    const topLevel = this.options.sequenceIds.length === 1 ? sequences.filter((s) => s.id === this.options.sequenceIds[0]) : sequences;
    const seqNodes = topLevel.map((s) => this.sequenceNode(s));
    let root: XNode;
    if (seqNodes.length === 1) {
      root = el('xmeml', { version: '4' }, seqNodes);
    } else {
      root = el('xmeml', { version: '4' }, [
        el('project', null, [leaf('name', stripExtension(this.project.sourceFileName)), el('children', null, seqNodes)]),
      ]);
    }
    return { xml: serialize(root, { doctype: 'xmeml' }), issues: this.issues, stats: this.stats };
  }

  private sequenceNode(seq: SequenceModel): XNode {
    const id = this.sequenceIds.get(seq.id)!;
    if (this.definedSequences.has(seq.id)) return el('sequence', { id });
    this.definedSequences.add(seq.id);
    this.stats.sequences++;

    const fm = new FrameMapper(seq.frameRate);
    const duration = fm.f(seq.durationTicks);
    const tcFrames = fm.f(seq.startTimecodeTicks);
    const par = pixelAspectName(seq.pixelAspect, seq.width);
    if (!par) {
      this.issues.push(issue('warning', 'XMEML_PAR', `Rapporto pixel ${seq.pixelAspect.num}:${seq.pixelAspect.den} non previsto da XMEML: esportato come quadrato.`, seq.name));
    }

    const video = el('video', null, [
      el('format', null, [
        el('samplecharacteristics', null, [
          rateNode(seq.frameRate),
          leaf('width', seq.width),
          leaf('height', seq.height),
          leaf('anamorphic', bool(seq.width <= 720 && seq.pixelAspect.num / seq.pixelAspect.den > 1.1)),
          leaf('pixelaspectratio', par ?? 'square'),
          leaf('fielddominance', seq.fieldOrder === 'progressive' ? 'none' : seq.fieldOrder),
          leaf('colordepth', 24),
        ]),
      ]),
      ...seq.videoTracks.map((t) => this.trackNode(seq, t, fm)),
    ]);
    const audio = el('audio', null, [
      leaf('numOutputChannels', 2),
      el('format', null, [el('samplecharacteristics', null, [leaf('depth', 16), leaf('samplerate', seq.audioSampleRate)])]),
      ...seq.audioTracks.map((t) => this.trackNode(seq, t, fm)),
    ]);

    const markers = seq.markers.map((m) => {
      this.stats.markers++;
      const inF = fm.f(m.startTicks);
      const out = m.durationTicks > 0n ? inF + Math.max(1, fm.f(m.durationTicks)) : -1;
      return el('marker', null, [leaf('name', m.name), leaf('comment', m.comment), leaf('in', inF), leaf('out', out)]);
    });

    if (fm.inexact > 0) {
      this.issues.push(issue('info', 'ROUNDED_TIMES', `${fm.inexact} tempi non allineati al fotogramma sono stati arrotondati al fotogramma più vicino.`, seq.name));
    }

    return el('sequence', { id }, [
      leaf('uuid', seq.id),
      leaf('duration', duration),
      rateNode(seq.frameRate),
      leaf('name', seq.name),
      el('media', null, [video, audio]),
      el('timecode', null, [
        rateNode(seq.frameRate),
        leaf('string', framesToTimecode(tcFrames, seq.frameRate, seq.dropFrame)),
        leaf('frame', tcFrames),
        leaf('displayformat', seq.dropFrame ? 'DF' : 'NDF'),
      ]),
      ...markers,
    ]);
  }

  private trackNode(seq: SequenceModel, track: TrackModel, fm: FrameMapper): XNode {
    const items: { start: number; node: XNode }[] = [];
    for (const clip of track.clips) {
      const node = this.clipNode(seq, track, clip, fm);
      if (node) items.push({ start: fm.f(clip.startTicks), node });
    }
    for (const tr of track.transitions) {
      items.push({ start: fm.f(tr.startTicks), node: this.transitionNode(seq, tr, fm) });
    }
    items.sort((a, b) => a.start - b.start);
    const attrs: Record<string, string | undefined> = {};
    if (!/^(Video|Audio) \d+$/.test(track.name)) attrs['MZ.TrackName'] = track.name;
    if (track.kind === 'audio' && track.channels) {
      attrs.premiereTrackType = track.channels === 1 ? 'Mono' : track.channels === 2 ? 'Stereo' : track.channels === 6 ? '51' : undefined;
    }
    return el('track', attrs, [...items.map((i) => i.node), leaf('enabled', bool(track.enabled)), leaf('locked', bool(track.locked))]);
  }

  private transitionNode(seq: SequenceModel, tr: TransitionModel, fm: FrameMapper): XNode {
    this.stats.transitions++;
    const known = TRANSITION_IDS[tr.name];
    if (!known) {
      this.issues.push(issue('info', 'TRANSITION_MAPPED', `Transizione "${tr.name}" esportata come dissolvenza standard.`, seq.name));
    }
    const fallback = tr.kind === 'video' ? TRANSITION_IDS['Cross Dissolve'] : TRANSITION_IDS['Cross Fade (+3dB)'];
    const ids = known ?? fallback;
    const effectChildren: XNode[] = [
      leaf('name', tr.name),
      leaf('effectid', ids.effectid),
      leaf('effectcategory', ids.category),
      leaf('effecttype', 'transition'),
      leaf('mediatype', tr.kind),
    ];
    if (tr.kind === 'video') {
      effectChildren.push(leaf('wipecode', 0), leaf('wipeaccuracy', 100), leaf('startratio', 0), leaf('endratio', 1), leaf('reverse', 'FALSE'));
    }
    return el('transitionitem', null, [
      rateNode(seq.frameRate),
      leaf('start', fm.f(tr.startTicks)),
      leaf('end', fm.f(tr.endTicks)),
      leaf('alignment', tr.alignment),
      el('effect', null, effectChildren),
    ]);
  }

  private fileNode(media: MediaModel, fm: FrameMapper, fallbackDuration: number): XNode {
    let id = this.fileIds.get(media.id);
    if (!id) {
      id = `file-${this.fileIds.size + 1}`;
      this.fileIds.set(media.id, id);
    }
    if (this.definedFiles.has(media.id)) return el('file', { id });
    this.definedFiles.add(media.id);
    this.stats.media++;

    const rate = media.frameRate && !media.isStill ? media.frameRate : fm.rate;
    const mediaFm = new FrameMapper(rate);
    const children: XNode[] = [leaf('name', media.name)];
    if (media.path) {
      children.push(leaf('pathurl', pathToFileUrl(remapPath(media.path, this.options.pathMapping), true)));
    }
    children.push(rateNode(rate));
    if (!media.isStill) {
      children.push(leaf('duration', media.durationTicks !== undefined ? mediaFm.f(media.durationTicks) : fallbackDuration));
    }
    if (media.timecodeStartTicks !== undefined && media.frameRate) {
      const tc = mediaFm.f(media.timecodeStartTicks);
      children.push(
        el('timecode', null, [rateNode(rate), leaf('string', framesToTimecode(tc, rate, false)), leaf('frame', tc), leaf('displayformat', 'NDF')]),
      );
    }
    const mediaChildren: XNode[] = [];
    if (media.hasVideo) {
      const par = media.pixelAspect ? pixelAspectName(media.pixelAspect, media.width ?? 0) : 'square';
      mediaChildren.push(
        el('video', null, [
          el('samplecharacteristics', null, [
            rateNode(rate),
            media.width ? leaf('width', media.width) : null,
            media.height ? leaf('height', media.height) : null,
            leaf('anamorphic', 'FALSE'),
            leaf('pixelaspectratio', par ?? 'square'),
            leaf('fielddominance', !media.fieldOrder || media.fieldOrder === 'progressive' ? 'none' : media.fieldOrder),
          ]),
        ]),
      );
    }
    if (media.hasAudio) {
      mediaChildren.push(
        el('audio', null, [
          el('samplecharacteristics', null, [leaf('depth', 16), leaf('samplerate', media.audioSampleRate ?? 48000)]),
          leaf('channelcount', media.audioChannels ?? 2),
        ]),
      );
    }
    if (mediaChildren.length) children.push(el('media', null, mediaChildren));
    return el('file', { id }, children);
  }

  private masterId(clip: ClipModel): string {
    const key = clip.masterClipId ?? clip.media?.id ?? clip.id;
    let id = this.masterIds.get(key);
    if (!id) {
      id = `masterclip-${this.masterIds.size + 1}`;
      this.masterIds.set(key, id);
    }
    return id;
  }

  private clipNode(seq: SequenceModel, track: TrackModel, clip: ClipModel, fm: FrameMapper): XNode | null {
    const context = `${seq.name} › ${track.kind === 'video' ? 'V' : 'A'}${track.index + 1} › ${clip.name}`;
    const f = clipFrames(clip, fm);
    const length = f.end - f.start;
    const speed = Math.abs(clip.speed) || 1;
    const retimed = Math.abs(speed - 1) > 0.0005 || clip.speed < 0;

    if (clip.media?.synthetic) return this.generatorNode(seq, clip, f, context);

    // In/out in tempo "rallentato" quando la velocità non è 100%.
    const inF = retimed ? Math.round(f.srcIn / speed) : f.srcIn;
    const outF = inF + length;
    const mediaDur = mediaDurationFrames(clip, fm);
    const duration = mediaDur !== undefined ? Math.max(outF, Math.round(mediaDur / speed)) : outF;

    this.stats.clips++;
    const children: XNode[] = [
      leaf('masterclipid', this.masterId(clip)),
      leaf('name', clip.name),
      leaf('enabled', bool(clip.enabled)),
      leaf('duration', duration),
      rateNode(seq.frameRate),
      leaf('start', f.start),
      leaf('end', f.end),
      leaf('in', inF),
      leaf('out', outF),
      leaf('pproTicksIn', clip.inTicks.toString()),
      leaf('pproTicksOut', clip.outTicks.toString()),
    ];

    if (clip.nestedSequenceId) {
      const nested = this.seqById.get(clip.nestedSequenceId);
      if (nested) children.push(this.sequenceNode(nested));
      else this.issues.push(issue('warning', 'NESTED_MISSING', 'Sequenza annidata non trovata nel progetto: clip esportata senza sorgente.', context));
    } else if (clip.media) {
      if (!clip.media.path) {
        this.issues.push(issue('warning', 'MEDIA_NO_PATH', 'Media senza percorso su disco: risulterà offline.', context));
      }
      children.push(this.fileNode(clip.media, fm, duration));
    } else {
      this.issues.push(issue('warning', 'CLIP_OFFLINE', 'Clip senza media: risulterà offline nel programma di destinazione.', context));
    }

    if (clip.kind === 'audio') {
      children.push(el('sourcetrack', null, [leaf('mediatype', 'audio'), leaf('trackindex', (clip.sourceChannelGroup ?? 0) + 1)]));
    }
    if (retimed) {
      children.push(this.timeRemapFilter(clip));
      if (clip.speed < 0) {
        this.issues.push(issue('warning', 'REVERSE_SPEED', 'Clip in riproduzione inversa: verificare il risultato nel programma di destinazione.', context));
      }
    }
    children.push(...this.linkNodes(seq, clip));
    return el('clipitem', { id: this.clipItemIds.get(clip.id) }, children);
  }

  private timeRemapFilter(clip: ClipModel): XNode {
    const param = (id: string, value: string | number, extra: XNode[] = []) =>
      el('parameter', { authoringApp: 'PremierePro' }, [leaf('parameterid', id), leaf('name', id), ...extra, leaf('value', value)]);
    return el('filter', null, [
      el('effect', null, [
        leaf('name', 'Time Remap'),
        leaf('effectid', 'timeremap'),
        leaf('effectcategory', 'motion'),
        leaf('effecttype', 'motion'),
        leaf('mediatype', 'video'),
        param('variablespeed', 0, [leaf('valuemin', 0), leaf('valuemax', 1)]),
        param('speed', Number((Math.abs(clip.speed) * 100).toFixed(4)), [leaf('valuemin', -100000), leaf('valuemax', 100000)]),
        param('reverse', bool(clip.speed < 0)),
        param('frameblending', 'FALSE'),
      ]),
    ]);
  }

  private linkNodes(seq: SequenceModel, clip: ClipModel): XNode[] {
    if (clip.linkGroup === undefined) return [];
    const links: XNode[] = [];
    for (const tracks of [seq.videoTracks, seq.audioTracks]) {
      for (const t of tracks) {
        t.clips.forEach((c, i) => {
          const ref = this.clipItemIds.get(c.id);
          if (c.linkGroup !== clip.linkGroup || !ref) return;
          links.push(
            el('link', null, [
              leaf('linkclipref', ref),
              leaf('mediatype', c.kind),
              leaf('trackindex', t.index + 1),
              leaf('clipindex', i + 1),
            ]),
          );
        });
      }
    }
    return links.length > 1 ? links : [];
  }

  private generatorNode(seq: SequenceModel, clip: ClipModel, f: ReturnType<typeof clipFrames>, context: string): XNode | null {
    const kind = clip.media!.synthetic!;
    const length = f.end - f.start;
    if (clip.kind === 'audio') {
      this.stats.skipped++;
      this.issues.push(issue('warning', 'SYNTHETIC_AUDIO', 'Audio generato da Premiere (es. tono) non esportabile: omesso.', context));
      return null;
    }
    if (kind === 'adjustment-layer' || kind === 'transparent-video' || kind === 'caption') {
      this.stats.skipped++;
      this.issues.push(
        issue(
          kind === 'transparent-video' ? 'info' : 'warning',
          'SYNTHETIC_SKIPPED',
          kind === 'adjustment-layer'
            ? 'Livello di regolazione non rappresentabile in XMEML: omesso (gli effetti andranno riapplicati).'
            : 'Elemento generato senza contenuto visivo esportabile: omesso.',
          context,
        ),
      );
      return null;
    }
    let effect: XNode;
    if (kind === 'graphic' || kind === 'other') {
      effect = el('effect', null, [
        leaf('name', 'Text'),
        leaf('effectid', 'Text'),
        leaf('effectcategory', 'Text'),
        leaf('effecttype', 'generator'),
        leaf('mediatype', 'video'),
        el('parameter', null, [leaf('parameterid', 'str'), leaf('name', 'Text'), leaf('value', clip.name)]),
      ]);
      this.issues.push(issue('info', 'GRAPHIC_PLACEHOLDER', 'Grafica Premiere esportata come titolo segnaposto con il suo nome.', context));
    } else if (kind === 'color-matte') {
      effect = el('effect', null, [
        leaf('name', 'Color'),
        leaf('effectid', 'Color'),
        leaf('effectcategory', 'Matte'),
        leaf('effecttype', 'generator'),
        leaf('mediatype', 'video'),
      ]);
    } else {
      effect = el('effect', null, [
        leaf('name', 'Slug'),
        leaf('effectid', 'Slug'),
        leaf('effectcategory', 'Matte'),
        leaf('effecttype', 'generator'),
        leaf('mediatype', 'video'),
      ]);
      if (kind !== 'black-video') {
        this.issues.push(issue('info', 'GENERATOR_SLUG', 'Elemento generato esportato come video nero (Slug).', context));
      }
    }
    this.stats.clips++;
    return el('generatoritem', { id: `generatoritem-${++this.generatorCounter}` }, [
      leaf('name', clip.name),
      leaf('enabled', bool(clip.enabled)),
      leaf('duration', length),
      rateNode(seq.frameRate),
      leaf('start', f.start),
      leaf('end', f.end),
      leaf('in', 0),
      leaf('out', length),
      effect,
    ]);
  }
}

export const xmemlExporter: Exporter = {
  id: 'xmeml',
  label: 'XMEML · FCP7 XML',
  description: 'Per DaVinci Resolve, Premiere Pro e la maggior parte dei programmi di montaggio.',
  extension: 'xml',
  export(project, options): ExportResult {
    const builder = new XmemlBuilder(project, options);
    const { xml, issues, stats } = builder.build();
    const first = project.sequences.find((s) => s.id === options.sequenceIds[0]);
    const base = options.sequenceIds.length === 1 && first ? first.name : stripExtension(project.sourceFileName);
    return { format: 'xmeml', xml, fileName: `${safeFileName(base)}.xml`, mimeType: 'application/xml', issues, stats };
  },
};
