/**
 * Schematic preview of a sequence timeline: tracks, clips, transitions
 * and markers at their real positions.
 */
import type { ClipModel, SequenceModel, TrackModel } from '../core/model';
import { framesToTimecode, ticksPerFrame, ticksToFrames } from '../core/time';
import { h } from './dom';

function clipClass(clip: ClipModel): string {
  const cls = ['tl-clip', `tl-${clip.kind}`];
  if (clip.nestedSequenceId) cls.push('tl-nested');
  else if (clip.media?.synthetic) cls.push('tl-graphic');
  else if (clip.media?.isStill) cls.push('tl-still');
  else if (clip.media && !clip.media.path) cls.push('tl-offline');
  if (!clip.enabled) cls.push('tl-disabled');
  return cls.join(' ');
}

/** "Round" ruler interval in frames. */
function rulerStep(totalFrames: number, fps: number): number {
  const seconds = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
  const target = totalFrames / 6;
  for (const s of seconds) if (s * fps >= target) return Math.round(s * fps);
  return Math.round(3600 * fps);
}

export function renderTimeline(seq: SequenceModel): HTMLElement {
  const rate = seq.frameRate;
  const fpsValue = rate.num / rate.den;
  const tpf = ticksPerFrame(rate);
  const frames = (t: bigint) => ticksToFrames(t, rate).frames;
  const startFrames = frames(seq.startTimecodeTicks);
  const tc = (t: bigint) => framesToTimecode(startFrames + frames(t), rate, seq.dropFrame);

  let total = frames(seq.durationTicks);
  for (const m of seq.markers) total = Math.max(total, frames(m.startTicks + m.durationTicks) + 1);
  const empty = total === 0;
  if (empty) total = Math.round(fpsValue * 10);
  const pct = (t: bigint) => `${(Number((t * 10000n) / (BigInt(total) * tpf)) / 100).toFixed(2)}%`;

  const lane = (track: TrackModel) => {
    const items: HTMLElement[] = track.clips.map((clip) => {
      const span = (Number(clip.endTicks - clip.startTicks) / Number(BigInt(total) * tpf)) * 100;
      const speed = clip.speed !== 1 ? ` · ${Math.round(clip.speed * 100)}%` : '';
      return h(
        'div',
        {
          class: clipClass(clip),
          style: `left:${pct(clip.startTicks)};width:${span.toFixed(3)}%`,
          title: `${clip.name}\n${tc(clip.startTicks)} → ${tc(clip.endTicks)}${speed}${clip.enabled ? '' : ' · disabled'}`,
        },
        h('span', {}, clip.name),
      );
    });
    for (const t of track.transitions) {
      const span = (Number(t.endTicks - t.startTicks) / Number(BigInt(total) * tpf)) * 100;
      items.push(h('div', { class: 'tl-transition', style: `left:${pct(t.startTicks)};width:${span.toFixed(3)}%`, title: `${t.name}\n${tc(t.startTicks)} → ${tc(t.endTicks)}` }));
    }
    return h(
      'div',
      { class: `tl-track ${track.enabled ? '' : 'is-muted'}` },
      h('div', { class: 'tl-label', title: track.name }, `${track.kind === 'video' ? 'V' : 'A'}${track.index + 1}`),
      h('div', { class: 'tl-lane' }, items),
    );
  };

  const step = rulerStep(total, fpsValue);
  const ticks: HTMLElement[] = [];
  // No label right at the end: it would collide with the previous one.
  for (let f = 0; f < total - step / 2; f += step) {
    ticks.push(h('span', { class: `tl-tick ${f / total > 0.88 ? 'is-end' : ''}`, style: `left:${((f / total) * 100).toFixed(3)}%` }, framesToTimecode(startFrames + f, rate, seq.dropFrame)));
  }
  const markers = seq.markers.map((m) =>
    h('span', {
      class: `tl-marker ${m.type === 'Chapter' ? 'is-chapter' : ''}`,
      style: `left:${pct(m.startTicks)}`,
      title: `${m.name || 'Marker'}${m.comment ? ` — ${m.comment}` : ''}\n${tc(m.startTicks)}`,
    }),
  );

  const video = [...seq.videoTracks].reverse().map(lane);
  const audio = seq.audioTracks.map(lane);
  return h(
    'div',
    { class: `timeline ${empty ? 'is-empty' : ''}`, role: 'img', 'aria-label': `Timeline preview of ${seq.name}` },
    h('div', { class: 'tl-ruler' }, h('div', { class: 'tl-label' }), h('div', { class: 'tl-lane' }, ticks, markers)),
    h('div', { class: 'tl-group tl-group-video' }, video),
    h('div', { class: 'tl-divider' }),
    h('div', { class: 'tl-group tl-group-audio' }, audio),
    empty ? h('div', { class: 'tl-empty' }, 'Empty sequence: its format, tracks and markers will be exported.') : null,
  );
}
