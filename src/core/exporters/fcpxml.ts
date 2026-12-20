/**
 * FCPXML 1.9 exporter (Final Cut Pro 10.4.1+ and DaVinci Resolve 17+).
 *
 * Final Cut has no tracks but a "magnetic timeline":
 *  - V1 becomes the primary storyline (<spine>), with <gap> in the empty spots;
 *  - V2, V3… become connected clips with lane 1, 2…; A1, A2… with lane -1, -2…
 *    (anchored to the storyline element playing at that moment);
 *  - linked video and audio from the same source with the same times become a
 *    single <asset-clip> (as in Final Cut), otherwise srcEnable is used;
 *  - all times are exact fractions of a second aligned to the frame.
 *
 * The content model follows Apple's FCPXML 1.9 DTD.
 */
import type { ClipModel, Issue, MediaModel, ProjectModel, SequenceModel, TrackModel } from '../model';
import { type FrameRate, frameDurationFcp, framesToFcpTime, ticksToFcpTime } from '../time';
import { type XNode, el, leaf, pathToFileUrl, remapPath, serialize } from '../xml/writer';
import {
  type ClipFrames,
  FrameMapper,
  clipFrames,
  issue,
  mediaDurationFrames,
  safeFileName,
  sequencesWithDependencies,
  stripExtension,
} from './common';
import type { ExportOptions, ExportResult, ExportStats, Exporter } from './types';

const CROSS_DISSOLVE_UID = 'FxPlug:4731E73A-8DAC-4113-9A30-AE85B1761265';
const BASIC_TITLE_UID = '.../Titles.localized/Bumper:Opener.localized/Basic Title.localized/Basic Title.moti';

const AUDIO_RATES: Record<number, string> = {
  32000: '32k',
  44100: '44.1k',
  48000: '48k',
  88200: '88.2k',
  96000: '96k',
  176400: '176.4k',
  192000: '192k',
};

function rateSuffix(rate: FrameRate): string | null {
  const key = `${rate.num}/${rate.den}`;
  const map: Record<string, string> = {
    '24000/1001': '2398',
    '24/1': '24',
    '25/1': '25',
    '30000/1001': '2997',
    '30/1': '30',
    '50/1': '50',
    '60000/1001': '5994',
    '60/1': '60',
  };
  return map[key] ?? null;
}

/** Video format name as Final Cut uses it (optional in the DTD). */
function formatName(width: number, height: number, rate: FrameRate, interlaced: boolean): string | undefined {
  const r = rateSuffix(rate);
  if (!r) return undefined;
  if (interlaced) {
    if (width === 1920 && height === 1080) {
      const fieldRate: Record<string, string> = { '25': '50', '2997': '5994', '30': '60' };
      return fieldRate[r] ? `FFVideoFormat1080i${fieldRate[r]}` : undefined;
    }
    return undefined;
  }
  if (width === 1920 && height === 1080) return `FFVideoFormat1080p${r}`;
  if (width === 1280 && height === 720) return `FFVideoFormat720p${r}`;
  if ((width === 3840 && height === 2160) || (width === 4096 && height === 2160)) return `FFVideoFormat${width}x${height}p${r}`;
  return undefined;
}

interface SpineEntry {
  name: string;
  attrs: Record<string, string | undefined>;
  head: XNode[];
  /** Position in the storyline (sequence frames). */
  offset: number;
  duration: number;
  /** Local time at the start of the element (start attribute). */
  localStart: number;
  anchors: { offset: number; lane: number; node: XNode }[];
  markers: XNode[];
}

interface ClipElement {
  name: string;
  attrs: Record<string, string | undefined>;
  head: XNode[];
  localStart: number;
}

interface AssetRecord {
  id: string;
  media: MediaModel;
  attrs: Record<string, string | undefined>;
  src: string;
  /** Latest out point used (ticks), to estimate the duration when unknown. */
  maxOutTicks: bigint;
}

class FcpxmlBuilder {
  private readonly issues: Issue[] = [];
  private readonly stats: ExportStats = { sequences: 0, clips: 0, media: 0, transitions: 0, markers: 0, skipped: 0 };
  private idCounter = 0;
  private readonly formats = new Map<string, XNode>();
  private readonly effects = new Map<string, XNode>();
  private readonly assets = new Map<string, AssetRecord>();
  private readonly compounds = new Map<string, { id: string; node?: XNode }>();
  private textStyleCounter = 0;
  private readonly seqById: Map<string, SequenceModel>;

  constructor(private readonly project: ProjectModel, private readonly options: ExportOptions) {
    this.seqById = new Map(project.sequences.map((s) => [s.id, s]));
  }

  private nextId(): string {
    return `r${++this.idCounter}`;
  }

  build(): { xml: string; issues: Issue[]; stats: ExportStats } {
    // Check that all the sequences (and the nested ones) exist.
    sequencesWithDependencies(this.project, this.options.sequenceIds);
    const projects = this.options.sequenceIds.map((id) => {
      const seq = this.seqById.get(id)!;
      return el('project', { name: seq.name }, [this.sequenceNode(seq, false)]);
    });

    const resources: XNode[] = [
      ...this.formats.values(),
      ...this.effects.values(),
      ...[...this.assets.values()].map((a) => this.assetNode(a)),
      ...[...this.compounds.values()].map((c) => c.node!).filter(Boolean),
    ];
    const root = el('fcpxml', { version: '1.9' }, [
      el('resources', null, resources),
      el('library', null, [el('event', { name: stripExtension(this.project.sourceFileName) }, projects)]),
    ]);
    return { xml: serialize(root, { doctype: 'fcpxml', indent: '    ' }), issues: this.issues, stats: this.stats };
  }

  // ───────────────────────────── Resources ─────────────────────────────

  private formatFor(
    width: number,
    height: number,
    rate: FrameRate | null,
    fieldOrder: 'progressive' | 'upper' | 'lower',
    par: { num: number; den: number },
  ): string {
    const key = `${width}x${height}|${rate ? `${rate.num}/${rate.den}` : 'still'}|${fieldOrder}|${par.num}:${par.den}`;
    const existing = this.formats.get(key);
    if (existing) return existing.attrs.find(([k]) => k === 'id')![1];
    const id = this.nextId();
    const square = par.num === par.den;
    this.formats.set(
      key,
      el('format', {
        id,
        name: rate ? formatName(width, height, rate, fieldOrder !== 'progressive') : 'FFVideoFormatRateUndefined',
        frameDuration: rate ? frameDurationFcp(rate) : undefined,
        fieldOrder: fieldOrder === 'upper' ? 'upper first' : fieldOrder === 'lower' ? 'lower first' : undefined,
        width,
        height,
        paspH: square ? undefined : par.num,
        paspV: square ? undefined : par.den,
        colorSpace: '1-1-1 (Rec. 709)',
      }),
    );
    return id;
  }

  private effectFor(key: 'dissolve' | 'title'): string {
    const existing = this.effects.get(key);
    if (existing) return existing.attrs.find(([k]) => k === 'id')![1];
    const id = this.nextId();
    this.effects.set(
      key,
      key === 'dissolve'
        ? el('effect', { id, name: 'Cross Dissolve', uid: CROSS_DISSOLVE_UID })
        : el('effect', { id, name: 'Basic Title', uid: BASIC_TITLE_UID }),
    );
    return id;
  }

  private assetFor(media: MediaModel, seq: SequenceModel, clip: ClipModel): AssetRecord {
    let rec = this.assets.get(media.id);
    if (!rec) {
      const id = this.nextId();
      let format: string | undefined;
      if (media.hasVideo) {
        format = media.isStill
          ? this.formatFor(media.width ?? seq.width, media.height ?? seq.height, null, 'progressive', media.pixelAspect ?? { num: 1, den: 1 })
          : this.formatFor(
              media.width ?? seq.width,
              media.height ?? seq.height,
              media.frameRate ?? seq.frameRate,
              media.fieldOrder ?? 'progressive',
              media.pixelAspect ?? { num: 1, den: 1 },
            );
      }
      rec = {
        id,
        media,
        src: pathToFileUrl(remapPath(media.path!, this.options.pathMapping), false),
        maxOutTicks: 0n,
        attrs: {
          id,
          name: stripExtension(media.name),
          start: ticksToFcpTime(media.timecodeStartTicks ?? 0n),
          hasVideo: media.hasVideo ? '1' : undefined,
          format,
          videoSources: media.hasVideo ? '1' : undefined,
          hasAudio: media.hasAudio ? '1' : undefined,
          audioSources: media.hasAudio ? '1' : undefined,
          audioChannels: media.hasAudio ? String(media.audioChannels ?? 2) : undefined,
          audioRate: media.hasAudio ? String(media.audioSampleRate ?? 48000) : undefined,
        },
      };
      this.assets.set(media.id, rec);
      this.stats.media++;
    }
    if (clip.outTicks > rec.maxOutTicks) rec.maxOutTicks = clip.outTicks;
    return rec;
  }

  private assetNode(rec: AssetRecord): XNode {
    const m = rec.media;
    let duration: string;
    if (m.isStill) duration = '0s';
    else if (m.durationTicks !== undefined) duration = ticksToFcpTime(m.durationTicks);
    else {
      duration = ticksToFcpTime(rec.maxOutTicks);
      this.issues.push(issue('info', 'ASSET_DURATION_ESTIMATED', `Duration of media "${m.name}" is not in the project: estimated from its use in the timeline.`));
    }
    const attrs = { ...rec.attrs };
    // The attribute order follows the one used by Final Cut.
    const ordered: Record<string, string | undefined> = {
      id: attrs.id,
      name: attrs.name,
      start: attrs.start,
      duration,
      hasVideo: attrs.hasVideo,
      format: attrs.format,
      videoSources: attrs.videoSources,
      hasAudio: attrs.hasAudio,
      audioSources: attrs.audioSources,
      audioChannels: attrs.audioChannels,
      audioRate: attrs.audioRate,
    };
    return el('asset', ordered, [el('media-rep', { kind: 'original-media', src: rec.src })]);
  }

  private compoundFor(seq: SequenceModel): string {
    const existing = this.compounds.get(seq.id);
    if (existing) return existing.id;
    const rec: { id: string; node?: XNode } = { id: this.nextId() };
    this.compounds.set(seq.id, rec);
    rec.node = el('media', { id: rec.id, name: seq.name }, [this.sequenceNode(seq, true)]);
    return rec.id;
  }

  // ──────────────────────────── Sequences ────────────────────────────

  private sequenceNode(seq: SequenceModel, compound: boolean): XNode {
    this.stats.sequences++;
    const rate = seq.frameRate;
    const fm = new FrameMapper(rate);
    const T = (f: number) => framesToFcpTime(f, rate);
    const format = this.formatFor(seq.width, seq.height, rate, seq.fieldOrder, seq.pixelAspect);
    const sourceKey = (c: ClipModel) => c.media?.id ?? (c.nestedSequenceId ? `seq:${c.nestedSequenceId}` : undefined);

    // 1. Audio to merge into the linked video clip.
    const mergedAudio = new Set<string>();
    const carriesAudio = new Set<string>();
    for (const vt of seq.videoTracks) {
      for (const v of vt.clips) {
        const key = sourceKey(v);
        if (v.linkGroup === undefined || !key || v.media?.synthetic || !v.enabled || !vt.enabled) continue;
        if (v.media && !v.media.hasAudio) continue;
        const vf = clipFrames(v, fm);
        for (const at of seq.audioTracks) {
          if (!at.enabled) continue;
          for (const a of at.clips) {
            if (a.linkGroup !== v.linkGroup || sourceKey(a) !== key || !a.enabled || mergedAudio.has(a.id) || a.speed !== v.speed) continue;
            const af = clipFrames(a, fm);
            if (af.start === vf.start && af.end === vf.end && af.srcIn === vf.srcIn) {
              mergedAudio.add(a.id);
              carriesAudio.add(v.id);
            }
          }
        }
      }
    }

    // 2. Total duration.
    let total = 0;
    for (const t of [...seq.videoTracks, ...seq.audioTracks]) for (const c of t.clips) total = Math.max(total, clipFrames(c, fm).end);
    // In FCPXML a marker must sit inside a storyline element: if a marker falls at
    // the end (or beyond), extend the storyline with a gap instead of moving it.
    const markerEnd = seq.markers.reduce((mx, m) => Math.max(mx, fm.f(m.startTicks) + 1), 0);
    if (markerEnd > total) {
      this.issues.push(issue('info', 'MARKER_TAIL_GAP', 'Added a trailing gap to keep the markers placed at the end of the sequence.', seq.name));
      total = markerEnd;
    }

    // 3. Primary storyline (V1).
    const entries: SpineEntry[] = [];
    const overflow: { track: TrackModel; clip: ClipModel }[] = [];
    const gap = (offset: number, duration: number, name = 'Gap'): SpineEntry => ({
      name: 'gap',
      attrs: { name, offset: T(offset), start: '0s', duration: T(duration) },
      head: [],
      offset,
      duration,
      localStart: 0,
      anchors: [],
      markers: [],
    });
    const primary = seq.videoTracks[0];
    let cursor = 0;
    for (const clip of primary?.clips ?? []) {
      const f = clipFrames(clip, fm);
      if (f.start < cursor) {
        if (cursor - f.start <= 1 && f.end > cursor + 1) {
          f.srcIn += cursor - f.start;
          f.start = cursor;
        } else {
          overflow.push({ track: primary, clip });
          continue;
        }
      }
      if (f.start > cursor) entries.push(gap(cursor, f.start - cursor));
      const elx = this.clipElement(seq, primary, clip, f, fm, { offset: f.start, lane: 0 }, carriesAudio.has(clip.id), true);
      if (elx && elx.name === 'gap') entries.push(gap(f.start, f.end - f.start, clip.name));
      else if (elx) {
        entries.push({ ...elx, offset: f.start, duration: f.end - f.start, anchors: [], markers: [] });
      } else entries.push(gap(f.start, f.end - f.start, clip.name));
      cursor = f.end;
    }
    if (cursor < total) entries.push(gap(cursor, total - cursor));

    const findEntry = (frame: number) => entries.find((e) => e.offset <= frame && frame < e.offset + e.duration);

    // 4. Connected clips.
    const connect = (track: TrackModel, clip: ClipModel, lane: number) => {
      if (mergedAudio.has(clip.id)) return;
      const f = clipFrames(clip, fm);
      const parent = findEntry(f.start);
      if (!parent) {
        this.stats.skipped++;
        this.issues.push(issue('warning', 'NO_PARENT', 'The clip could not be connected to the storyline: skipped.', `${seq.name} › ${clip.name}`));
        return;
      }
      const local = parent.localStart + (f.start - parent.offset);
      const elx = this.clipElement(seq, track, clip, f, fm, { offset: local, lane }, carriesAudio.has(clip.id), false);
      if (!elx || elx.name === 'gap') return;
      parent.anchors.push({ offset: local, lane, node: el(elx.name, elx.attrs, elx.head) });
    };
    for (const { track, clip } of overflow) connect(track, clip, 1);
    for (const vt of seq.videoTracks.slice(1)) for (const clip of vt.clips) connect(vt, clip, vt.index);
    for (const at of seq.audioTracks) for (const clip of at.clips) connect(at, clip, -(at.index + 1));

    // 5. Transitions (primary storyline only).
    const transitions: { before: number; node: XNode }[] = [];
    for (const t of seq.videoTracks.slice(1).concat(seq.audioTracks)) {
      if (t.transitions.length) {
        this.issues.push(
          issue('info', 'TRANSITION_LANE', `FCPXML cannot represent transitions on connected clips: skipped ${t.transitions.length} on a track other than V1.`, seq.name),
        );
      }
    }
    for (const tr of primary?.transitions ?? []) {
      const s = fm.f(tr.startTicks);
      const e = fm.f(tr.endTicks);
      if (e <= s) continue;
      let cut = tr.alignment === 'start' || tr.alignment === 'start-black' ? s : tr.alignment === 'end' || tr.alignment === 'end-black' ? e : -1;
      if (cut < 0) {
        const boundary = entries.find((x) => x.offset > s && x.offset < e);
        cut = boundary ? boundary.offset : Math.round((s + e) / 2);
      }
      if (tr.name !== 'Cross Dissolve') {
        this.issues.push(issue('info', 'TRANSITION_MAPPED', `Transition "${tr.name}" exported as Cross Dissolve.`, seq.name));
      }
      this.stats.transitions++;
      transitions.push({
        before: cut,
        node: el('transition', { name: tr.name, offset: T(s), duration: T(e - s) }, [
          el('filter-video', { ref: this.effectFor('dissolve'), name: 'Cross Dissolve' }),
        ]),
      });
    }

    // 6. Sequence markers, on the storyline element at that point.
    for (const m of seq.markers) {
      const mf = fm.f(m.startTicks);
      const parent = findEntry(mf);
      if (!parent) {
        this.stats.skipped++;
        this.issues.push(issue('warning', 'MARKER_OUTSIDE', `Marker "${m.name || m.comment}" is past the end of the sequence: skipped.`, seq.name));
        continue;
      }
      this.stats.markers++;
      const local = parent.localStart + (mf - parent.offset);
      const duration = Math.max(1, fm.f(m.durationTicks));
      const value = m.name || m.comment || 'Marker';
      const note = m.name && m.comment ? m.comment : undefined;
      parent.markers.push(
        m.type === 'Chapter'
          ? el('chapter-marker', { start: T(local), duration: T(duration), value, note })
          : el('marker', { start: T(local), duration: T(duration), value, note }),
      );
    }

    // 7. Assembly in DTD order: head, connected clips, markers.
    const spineChildren: XNode[] = [];
    for (const e of entries) {
      for (const t of transitions.filter((x) => x.before === e.offset)) spineChildren.push(t.node);
      e.anchors.sort((a, b) => a.offset - b.offset || b.lane - a.lane);
      spineChildren.push(el(e.name, e.attrs, [...e.head, ...e.anchors.map((a) => a.node), ...e.markers]));
    }
    for (const t of transitions.filter((x) => !entries.some((e) => e.offset === x.before))) spineChildren.push(t.node);

    if (fm.inexact > 0) {
      this.issues.push(issue('info', 'ROUNDED_TIMES', `Times not aligned to a frame were rounded to the nearest frame: ${fm.inexact}.`, seq.name));
    }

    const firstAudio = seq.audioTracks[0];
    const audioRate = AUDIO_RATES[seq.audioSampleRate];
    if (!audioRate) {
      this.issues.push(issue('warning', 'AUDIO_RATE', `FCPXML does not support a ${seq.audioSampleRate} Hz audio rate: 48 kHz used.`, seq.name));
    }
    return el(
      'sequence',
      {
        format,
        duration: T(total),
        tcStart: compound ? '0s' : T(fm.f(seq.startTimecodeTicks)),
        tcFormat: seq.dropFrame ? 'DF' : 'NDF',
        audioLayout: firstAudio?.channels === 1 && seq.audioTracks.every((t) => t.channels === 1) ? 'mono' : 'stereo',
        audioRate: audioRate ?? '48k',
      },
      [el('spine', null, spineChildren)],
    );
  }

  // ─────────────────────────────── Clips ──────────────────────────────

  private clipElement(
    seq: SequenceModel,
    track: TrackModel,
    clip: ClipModel,
    f: ClipFrames,
    fm: FrameMapper,
    place: { offset: number; lane: number },
    withAudio: boolean,
    primary: boolean,
  ): ClipElement | null {
    const T = (frames: number) => framesToFcpTime(frames, seq.frameRate);
    const context = `${seq.name} › ${track.kind === 'video' ? 'V' : 'A'}${track.index + 1} › ${clip.name}`;
    const length = f.end - f.start;
    const enabled = clip.enabled && track.enabled ? undefined : '0';
    const lane = place.lane === 0 ? undefined : String(place.lane);
    const skip = (level: Issue['level'], code: string, message: string): null => {
      this.stats.skipped++;
      this.issues.push(issue(level, code, message, context));
      return null;
    };
    const speed = Math.abs(clip.speed) || 1;
    const retimed = Math.abs(speed - 1) > 0.0005 || clip.speed < 0;

    // Nested sequence → compound clip (<media> + <ref-clip>).
    if (clip.nestedSequenceId) {
      const nested = this.seqById.get(clip.nestedSequenceId);
      if (!nested) return skip('warning', 'NESTED_MISSING', 'Nested sequence not found: skipped.');
      if (retimed) this.issues.push(issue('warning', 'NESTED_SPEED', 'Speed change on a nested sequence not converted: reapply it in Final Cut.', context));
      this.stats.clips++;
      return {
        name: 'ref-clip',
        attrs: {
          ref: this.compoundFor(nested),
          lane,
          offset: T(place.offset),
          name: clip.name,
          start: T(f.srcIn),
          duration: T(length),
          enabled,
          srcEnable: clip.kind === 'audio' ? 'audio' : withAudio ? undefined : 'video',
        },
        head: [],
        localStart: f.srcIn,
      };
    }

    const media = clip.media;
    if (!media) {
      return primary ? { name: 'gap', attrs: {}, head: [], localStart: 0 } : skip('warning', 'CLIP_OFFLINE', 'Clip without media: skipped.');
    }

    if (media.synthetic) {
      if (clip.kind === 'audio') return skip('warning', 'SYNTHETIC_AUDIO', 'Audio generated by Premiere (e.g. a tone) cannot be exported: skipped.');
      switch (media.synthetic) {
        case 'graphic':
        case 'other': {
          this.stats.clips++;
          this.issues.push(issue('info', 'GRAPHIC_PLACEHOLDER', 'Premiere graphic exported as a placeholder title with the same name.', context));
          const styleId = `ts${++this.textStyleCounter}`;
          return {
            name: 'title',
            attrs: { ref: this.effectFor('title'), lane, offset: T(place.offset), name: clip.name, start: '0s', duration: T(length), enabled },
            head: [
              el('text', null, [leaf('text-style', clip.name, { ref: styleId })]),
              el('text-style-def', { id: styleId }, [
                el('text-style', { font: 'Helvetica', fontSize: '63', fontFace: 'Regular', fontColor: '1 1 1 1', alignment: 'center' }),
              ]),
            ],
            localStart: 0,
          };
        }
        case 'black-video':
        case 'color-matte':
          if (primary) return { name: 'gap', attrs: {}, head: [], localStart: 0 };
          return skip('warning', 'SYNTHETIC_SKIPPED', 'Black video/color matte on an upper track: skipped (it covered the tracks below).');
        case 'adjustment-layer':
          return skip('warning', 'SYNTHETIC_SKIPPED', 'FCPXML cannot represent an adjustment layer: skipped (its effects must be reapplied).');
        default:
          return skip('info', 'SYNTHETIC_SKIPPED', 'Element generated by Premiere with no FCPXML equivalent: skipped.');
      }
    }

    if (!media.path) {
      return primary
        ? (this.issues.push(issue('warning', 'MEDIA_NO_PATH', 'Media without a path on disk: replaced by a gap.', context)), { name: 'gap', attrs: {}, head: [], localStart: 0 })
        : skip('warning', 'MEDIA_NO_PATH', 'Media without a path on disk: skipped.');
    }

    const asset = this.assetFor(media, seq, clip);
    this.stats.clips++;

    if (media.isStill && clip.kind === 'video') {
      return {
        name: 'video',
        attrs: { ref: asset.id, lane, offset: T(place.offset), name: clip.name, start: '0s', duration: T(length), enabled },
        head: [],
        localStart: 0,
      };
    }

    const assetStart = media.timecodeStartTicks !== undefined ? fm.f(media.timecodeStartTicks) : 0;
    let localStart = assetStart + f.srcIn;
    const head: XNode[] = [];
    if (retimed) {
      // Constant speed: linear map from local time to source time.
      const mediaLen = mediaDurationFrames(clip, fm) ?? f.srcOut;
      const localLen = Math.max(1, Math.round(mediaLen / speed));
      const forward = clip.speed > 0;
      localStart = assetStart + Math.round((forward ? f.srcIn : mediaLen - f.srcOut) / speed);
      head.push(
        el('timeMap', null, [
          el('timept', { time: T(assetStart), value: T(forward ? assetStart : assetStart + mediaLen), interp: 'linear' }),
          el('timept', { time: T(assetStart + localLen), value: T(forward ? assetStart + mediaLen : assetStart), interp: 'linear' }),
        ]),
      );
      if (!forward) this.issues.push(issue('warning', 'REVERSE_SPEED', 'Clip playing in reverse: check the result.', context));
    }

    let srcEnable: string | undefined;
    if (clip.kind === 'video') srcEnable = media.hasAudio && !withAudio ? 'video' : undefined;
    else srcEnable = media.hasVideo ? 'audio' : undefined;

    return {
      name: 'asset-clip',
      attrs: {
        ref: asset.id,
        lane,
        offset: T(place.offset),
        name: clip.name,
        start: T(localStart),
        duration: T(length),
        enabled,
        srcEnable,
      },
      head,
      localStart,
    };
  }
}

export const fcpxmlExporter: Exporter = {
  id: 'fcpxml',
  label: 'FCPXML 1.9',
  description: 'For Final Cut Pro (10.4.1 and later) and DaVinci Resolve 17+.',
  extension: 'fcpxml',
  export(project: ProjectModel, options: ExportOptions): ExportResult {
    const { xml, issues, stats } = new FcpxmlBuilder(project, options).build();
    const first = project.sequences.find((s) => s.id === options.sequenceIds[0]);
    const base = options.sequenceIds.length === 1 && first ? first.name : stripExtension(project.sourceFileName);
    return { format: 'fcpxml', xml, fileName: `${safeFileName(base)}.fcpxml`, mimeType: 'application/xml', issues, stats };
  },
};
