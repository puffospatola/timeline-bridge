/**
 * Time handling.
 *
 * Premiere Pro measures time in "ticks": 254,016,000,000 ticks per second
 * (a common multiple of all the supported video and audio rates). Values
 * often exceed Number.MAX_SAFE_INTEGER (e.g. the "infinite" durations of
 * graphics), so everything here uses BigInt to avoid losing precision.
 *
 */

export const TICKS_PER_SECOND = 254016000000n;

/** Rate as an exact fraction: fps = num / den (e.g. 24000/1001). */
export interface FrameRate {
  num: number;
  den: number;
}

export function gcdBig(a: bigint, b: bigint): bigint {
  a = a < 0n ? -a : a;
  b = b < 0n ? -b : b;
  while (b !== 0n) {
    [a, b] = [b, a % b];
  }
  return a;
}

/** Converts an integer string to BigInt; returns null if it is not a valid integer. */
export function parseTicks(text: string | null | undefined): bigint | null {
  if (text == null) return null;
  const t = text.trim();
  if (!/^-?\d+$/.test(t)) return null;
  return BigInt(t);
}

/** Rate from the ticks per frame (Premiere's FrameRate field). */
export function frameRateFromTicksPerFrame(ticksPerFrame: bigint): FrameRate | null {
  if (ticksPerFrame <= 0n) return null;
  const g = gcdBig(TICKS_PER_SECOND, ticksPerFrame);
  const num = TICKS_PER_SECOND / g;
  const den = ticksPerFrame / g;
  // Absurd values (e.g. 9223372036854775807 = "undefined") are discarded.
  if (num > 1_000_000n || den > 1_000_000n) return null;
  return { num: Number(num), den: Number(den) };
}

export function ticksPerFrame(rate: FrameRate): bigint {
  return (TICKS_PER_SECOND * BigInt(rate.den)) / BigInt(rate.num);
}

export function fps(rate: FrameRate): number {
  return rate.num / rate.den;
}

/** true for NTSC rates (x/1001). */
export function isNtsc(rate: FrameRate): boolean {
  return rate.den === 1001;
}

/** Integer timebase used by XMEML (e.g. 24 for 23.976). */
export function timebase(rate: FrameRate): number {
  return Math.round(rate.num / rate.den);
}

export function frameRateLabel(rate: FrameRate): string {
  const v = rate.num / rate.den;
  const s = Number.isInteger(v) ? String(v) : v.toFixed(3).replace(/0+$/, '');
  return s + ' fps';
}

function divRound(n: bigint, d: bigint): bigint {
  // Round to nearest (half up), correct for negatives too.
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const q = n / d;
  const r = n % d;
  if (r === 0n) return q;
  if (n >= 0n) return 2n * r >= d ? q + 1n : q;
  return 2n * -r > d ? q - 1n : q;
}

export interface FrameConversion {
  frames: number;
  /** false if the tick value does not fall exactly on a frame. */
  exact: boolean;
}

/** Converts ticks to frames at the given rate (rounding). */
export function ticksToFrames(ticks: bigint, rate: FrameRate): FrameConversion {
  const n = ticks * BigInt(rate.num);
  const d = TICKS_PER_SECOND * BigInt(rate.den);
  const frames = divRound(n, d);
  return { frames: Number(frames), exact: n % d === 0n };
}

export function framesToTicks(frames: number, rate: FrameRate): bigint {
  return (BigInt(frames) * TICKS_PER_SECOND * BigInt(rate.den)) / BigInt(rate.num);
}

export function ticksToSeconds(ticks: bigint): number {
  return Number(ticks) / Number(TICKS_PER_SECOND);
}

/** FCPXML rational time ("0s", "5s", "1001/30000s") from numerator/denominator in seconds. */
export function rationalSeconds(num: bigint, den: bigint): string {
  if (num === 0n) return '0s';
  if (den < 0n) {
    num = -num;
    den = -den;
  }
  const g = gcdBig(num, den);
  const n = num / g;
  const d = den / g;
  return d === 1n ? `${n}s` : `${n}/${d}s`;
}

/**
 * FCPXML time for a number of frames, following Final Cut's convention:
 * whole seconds when possible, otherwise frames×den / num
 * (e.g. "260/25s", "107999892/30000s").
 */
export function framesToFcpTime(frames: number, rate: FrameRate): string {
  const num = BigInt(frames) * BigInt(rate.den);
  const den = BigInt(rate.num);
  if (num === 0n) return '0s';
  return num % den === 0n ? `${num / den}s` : `${num}/${den}s`;
}

/** Exact FCPXML time from ticks. */
export function ticksToFcpTime(ticks: bigint): string {
  return rationalSeconds(ticks, TICKS_PER_SECOND);
}

/** Duration of one frame in FCPXML format (e.g. "1001/24000s"). */
export function frameDurationFcp(rate: FrameRate): string {
  return rationalSeconds(BigInt(rate.den), BigInt(rate.num));
}

/** Parses an FCPXML time ("10s", "1001/30000s") as a [num, den] fraction. */
export function parseFcpTime(value: string): [bigint, bigint] | null {
  const m = /^(-?\d+)(?:\/(\d+))?s$/.exec(value.trim());
  if (!m) return null;
  const den = m[2] ? BigInt(m[2]) : 1n;
  if (den === 0n) return null;
  return [BigInt(m[1]), den];
}

/** true if drop-frame applies to the rate (29.97 and 59.94). */
export function supportsDropFrame(rate: FrameRate): boolean {
  return rate.den === 1001 && (rate.num === 30000 || rate.num === 60000);
}

/** SMPTE timecode from a frame count (drop-frame for 29.97/59.94 if requested). */
export function framesToTimecode(totalFrames: number, rate: FrameRate, dropFrame: boolean): string {
  const base = timebase(rate);
  const negative = totalFrames < 0;
  let frames = Math.abs(totalFrames);
  const df = dropFrame && supportsDropFrame(rate);
  if (df) {
    // Standard SMPTE 12M algorithm: skip 2 (or 4) numbers per minute, except every tenth minute.
    const dropPerMinute = base === 60 ? 4 : 2;
    const framesPer10Min = base * 600 - dropPerMinute * 9;
    const framesPerMin = base * 60 - dropPerMinute;
    const tens = Math.floor(frames / framesPer10Min);
    const rem = frames % framesPer10Min;
    frames += dropPerMinute * 9 * tens;
    if (rem > dropPerMinute) {
      frames += dropPerMinute * Math.floor((rem - dropPerMinute) / framesPerMin);
    }
  }
  const ff = frames % base;
  const totalSeconds = Math.floor(frames / base);
  const ss = totalSeconds % 60;
  const mm = Math.floor(totalSeconds / 60) % 60;
  const hh = Math.floor(totalSeconds / 3600) % 24;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${negative ? '-' : ''}${p(hh)}:${p(mm)}:${p(ss)}${df ? ';' : ':'}${p(ff)}`;
}

/** Readable duration (e.g. "1:02:03" or "0:45"). */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
    : `${m}:${String(sec).padStart(2, '0')}`;
}
