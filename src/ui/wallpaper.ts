/**
 * The wallpaper: five timeline tracks that rise over a bridge and come down
 * on the other side. It is drawn in code (no image files, no network) and its
 * colors come from the stylesheet, so it follows the light and dark themes.
 */

/** Distance between tracks and their thickness, in viewBox units. */
const PITCH = 52;
const THICKNESS = 47;
/** Clip lengths are counted in units, so that cuts never fall on a film hole or a waveform bar. */
const UNIT = 20;
const CUT = 5;
/** Every track repeats after this many units, which makes the movement loop seamlessly. */
const LOOP_UNITS = 90;

type Tone = 'a' | 'b' | '-';
type Clip = [units: number, tone: Tone];

interface Track {
  kind: 'film' | 'wave' | 'plain';
  clips: Clip[];
}

/** From the outer edge of the bridge to the inner one. "-" leaves the track empty. */
const TRACKS: Track[] = [
  { kind: 'plain', clips: [[14, 'a'], [9, 'b'], [22, 'a'], [26, '-'], [11, 'b'], [8, 'a']] },
  { kind: 'film', clips: [[17, 'a'], [9, 'b'], [23, 'a'], [13, 'a'], [6, 'b'], [22, 'a']] },
  { kind: 'plain', clips: [[8, 'b'], [19, 'a'], [12, 'a'], [5, 'b'], [26, 'a'], [20, 'b']] },
  { kind: 'wave', clips: [[27, 'a'], [14, 'b'], [31, 'a'], [18, 'b']] },
  { kind: 'plain', clips: [[37, 'a'], [6, '-'], [29, 'b'], [18, 'a']] },
];

/** Center line of the bridge: left leg, right leg, deck height, ground height, bend radii. */
const BRIDGE = { left: 900, right: 1360, top: 380, bottom: 846, inner: 150, outer: 150 };

/** Path of a line parallel to the bridge, `d` units towards its outer edge. */
function bridgePath(d: number): string {
  const { left, right, top, bottom, inner, outer } = BRIDGE;
  const r1 = inner - d;
  const r2 = outer + d;
  return [
    `M-60 ${bottom - d}`,
    `H${left - inner}`,
    `A${r1} ${r1} 0 0 0 ${left - d} ${bottom - inner}`,
    `V${top + outer}`,
    `A${r2} ${r2} 0 0 1 ${left + outer} ${top - d}`,
    `H${right - outer}`,
    `A${r2} ${r2} 0 0 1 ${right + d} ${top + outer}`,
    `V${bottom - inner}`,
    `A${r1} ${r1} 0 0 0 ${right + inner} ${bottom - d}`,
    'H2100',
  ].join('');
}

/** Dash pattern that draws only the clips of one tone. */
function dashes(clips: Clip[], tone: Tone): string {
  const out: number[] = [];
  let gap = 0;
  for (const [units, t] of clips) {
    const length = units * UNIT;
    if (t === tone) {
      if (!out.length) out.push(0, gap);
      else out.push(gap);
      out.push(length - CUT);
      gap = CUT;
    } else {
      gap += length;
    }
  }
  out.push(gap);
  return out.join(' ');
}

function trackMarkup(track: Track, index: number): string {
  const d = ((TRACKS.length - 1) / 2 - index) * PITCH;
  const line = (offset: number, width: number, dash: string, cls: string) =>
    `<path class="wp-line ${cls}" d="${bridgePath(d + offset)}" stroke-width="${width}" stroke-dasharray="${dash}"/>`;
  let out = '';
  for (const tone of ['a', 'b'] as const) {
    if (track.clips.some(([, t]) => t === tone)) out += line(0, THICKNESS, dashes(track.clips, tone), `wp-t${index}${tone}`);
  }
  if (track.kind === 'film') out += line(16, 7, '0 3 8 9', 'wp-hole') + line(-16, 7, '0 3 8 9', 'wp-hole');
  if (track.kind === 'wave') {
    out += line(0, 8, '0 2 2.5 7.5', 'wp-bar') + line(0, 20, '0 12 2.5 27.5', 'wp-bar') + line(0, 32, '0 42 2.5 57.5', 'wp-bar');
  }
  return out;
}

export function wallpaper(): string {
  const { left, right, bottom } = BRIDGE;
  const horizon = bottom - 52;
  const loop = LOOP_UNITS * UNIT;
  return (
    `<svg viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice" fill="none" style="--loop:${loop}px" aria-hidden="true" focusable="false">` +
    `<circle class="wp-sun" cx="${(left + right) / 2}" cy="${horizon}" r="122"/>` +
    `<path class="wp-ground" d="M-400 ${horizon}H2100V1400H-400z"/>` +
    TRACKS.map(trackMarkup).join('') +
    '</svg>'
  );
}
