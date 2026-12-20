import { clipCount, ConversionError, convert, validateOutput } from '../src/core';
import { framesToTimecode as tc, ticksToFrames } from '../src/core/time';
import { hasTemplates, loadSpec, loadTemplate } from './helpers/load';
import { referenceProjectSpec } from './helpers/prprojBuilder';


describe.skipIf(!hasTemplates)('real Premiere Pro template projects', () => {
  it.each(['2026', '2027'] as const)('Social Media %s: 10 vertical/square sequences with graphics', async (v) => {
    const { project, compressed } = await loadTemplate(v, 'Social Media');
    expect(compressed).toBe(true);
    expect(project.createdWith).toMatch(/^22\.4\.0/);
    expect(project.sequences).toHaveLength(10);
    const tiktok = project.sequences[0];
    expect(tiktok.name).toBe('Tiktok vertical 9:16 (1080x1920)');
    expect([tiktok.width, tiktok.height]).toEqual([1080, 1920]);
    expect(tiktok.frameRate).toEqual({ num: 30, den: 1 });
    expect(tiktok.videoTracks).toHaveLength(2);
    expect(tiktok.audioTracks).toHaveLength(3);
    const clip = tiktok.videoTracks[0].clips[0];
    expect(clip.name).toBe('Replace this layer with your content');
    expect(clip.media?.synthetic).toBe('graphic');
    expect(ticksToFrames(clip.endTicks, tiktok.frameRate).frames).toBe(1800);
    expect(tiktok.markers[0]).toMatchObject({ name: '1 Minute', type: 'Comment' });
    expect(ticksToFrames(tiktok.markers[0].startTicks, tiktok.frameRate).frames).toBe(1800);
    // Captions in the template: counted but not converted.
    expect(project.sequences.some((s) => s.captionItemCount > 0)).toBe(true);
    expect(project.issues.some((i) => i.code === 'CAPTIONS_SKIPPED')).toBe(true);
  });

  it('Broadcast: frame rates, drop-frame, interlacing, start timecode and bins', async () => {
    const { project } = await loadTemplate('2027', 'Broadcast');
    expect(project.sequences).toHaveLength(9);
    const ntsc = project.sequences.find((s) => s.name === '29.97i 8 mono discrete')!;
    expect(ntsc.frameRate).toEqual({ num: 30000, den: 1001 });
    expect(ntsc.dropFrame).toBe(true);
    expect(ntsc.fieldOrder).toBe('upper');
    expect(ntsc.audioTracks).toHaveLength(8);
    expect(ntsc.audioTracks.every((t) => t.channels === 1)).toBe(true);
    expect(ntsc.binPath).toEqual(['06 Sequences', '29.97i NTSC']);
    const start = ticksToFrames(ntsc.startTimecodeTicks, ntsc.frameRate);
    expect(start.exact).toBe(true);
    expect(tc(start.frames, ntsc.frameRate, true)).toBe('00:59:58;00');

    const film = project.sequences.find((s) => s.name === '23.98p 6 mono discrete')!;
    expect(film.frameRate).toEqual({ num: 24000, den: 1001 });
    expect(film.dropFrame).toBe(false);
    expect(tc(ticksToFrames(film.startTimecodeTicks, film.frameRate).frames, film.frameRate, false)).toBe('00:59:58:00');

    const pal = project.sequences.find((s) => s.name === '25i 4 mono discrete')!;
    expect(pal.frameRate).toEqual({ num: 25, den: 1 });
    expect(tc(ticksToFrames(pal.startTimecodeTicks, pal.frameRate).frames, pal.frameRate, false)).toBe('00:59:58:00');
  });

  it('Standard: 1080p and UHD 23.976', async () => {
    const { project } = await loadTemplate('2026', 'Standard');
    expect(project.sequences.map((s) => [s.name, s.width, s.height])).toEqual([
      ['1080p 23.98', 1920, 1080],
      ['UHD 4K 23.98', 3840, 2160],
    ]);
  });

  it('localized (Italian) template is read the same way', async () => {
    const { project } = await loadTemplate('2027', 'Social Media', 'it_IT');
    expect(project.sequences.length).toBeGreaterThan(0);
    expect(project.sequences[0].videoTracks[0].clips[0].media?.synthetic).toBe('graphic');
  });

  it.each(['Social Media', 'Broadcast', 'Standard'])('%s: all sequences converted and valid in both formats', async (name) => {
    const { project } = await loadTemplate('2027', name);
    const ids = project.sequences.map((s) => s.id);
    for (const format of ['xmeml', 'fcpxml'] as const) {
      for (const sequenceIds of [ids, ...ids.map((id) => [id])]) {
        const result = convert(project, format, { sequenceIds });
        const report = validateOutput(result.xml, format);
        expect(report.messages.filter((m) => m.level === 'error')).toEqual([]);
        expect(report.valid).toBe(true);
      }
    }
  });
});

describe('reference project (files on disk, audio, transitions, speed)', () => {
  it('reads sequences, bins, media and clips', async () => {
    const { project } = await loadSpec(referenceProjectSpec());
    expect(project.createdWith).toBe('25.0.0 (build 61)');
    expect(project.sequences.map((s) => s.name)).toEqual(['Insert', 'Sample edit']);
    const seq = project.sequences[1];
    expect(seq.binPath).toEqual(['Sequences']);
    expect(clipCount(seq)).toBe(10);
    expect(tc(ticksToFrames(seq.startTimecodeTicks, seq.frameRate).frames, seq.frameRate, false)).toBe('01:00:00:00');

    const [v1, v2, v3] = seq.videoTracks;
    const first = v1.clips[0];
    expect(first.startTicks).toBe(0n); // missing <Start> = 0
    expect(first.media).toMatchObject({ name: 'A001_C001.mov', path: '/Volumes/Media/Demo Project/A001_C001.mov', hasVideo: true, hasAudio: true });
    expect(first.media?.frameRate).toEqual({ num: 25, den: 1 });
    expect(ticksToFrames(first.media!.durationTicks!, seq.frameRate).frames).toBe(300);
    expect(first.media?.audioSampleRate).toBe(48000);

    const fast = v1.clips[2];
    expect(fast.speed).toBe(2);
    expect(ticksToFrames(fast.outTicks - fast.inTicks, seq.frameRate).frames).toBe(100);

    expect(v1.clips[3].media?.synthetic).toBe('graphic');
    expect(v1.transitions).toHaveLength(1);
    expect(v1.transitions[0]).toMatchObject({ name: 'Cross Dissolve', alignment: 'center' });

    expect(v2.clips[0].media?.isStill).toBe(true);
    expect(v2.clips[1].enabled).toBe(false);
    expect(v3.clips[0].nestedSequenceId).toBe(project.sequences[0].id);

    // Video/audio link derived from the same source and position.
    const a1 = seq.audioTracks[0].clips[0];
    expect(a1.linkGroup).toBeDefined();
    expect(a1.linkGroup).toBe(first.linkGroup);
    expect(seq.audioTracks[1].clips[0].linkGroup).toBeUndefined();
    expect(a1.media?.audioChannels).toBe(2);

    expect(seq.markers.map((m) => [m.name, m.comment, m.type])).toEqual([
      ['Start', 'First marker', 'Comment'],
      ['End', 'Marker with duration', 'Comment'],
      ['Chapter 1', '', 'Chapter'],
    ]);
    expect(ticksToFrames(seq.markers[1].durationTicks, seq.frameRate).frames).toBe(25);
  });

  it('also accepts the uncompressed project', async () => {
    const { project, compressed } = await loadSpec(referenceProjectSpec(), 'x.prproj', false);
    expect(compressed).toBe(false);
    expect(project.sequences).toHaveLength(2);
  });

  it('reports a project without sequences', async () => {
    await expect(loadSpec({ media: [], sequences: [] })).rejects.toMatchObject({ code: 'NO_SEQUENCES' });
    await expect(loadSpec({ media: [], sequences: [] })).rejects.toBeInstanceOf(ConversionError);
  });
});

describe('reference project integrity', () => {
  it('no unresolved internal references', async () => {
    const { project } = await loadSpec(referenceProjectSpec());
    expect(project.issues.filter((i) => i.code === 'DANGLING_REFERENCES')).toEqual([]);
  });
});
