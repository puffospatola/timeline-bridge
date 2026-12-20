/**
 * Gestione del tempo.
 *
 * Premiere Pro misura il tempo in "tick": 254.016.000.000 tick al secondo
 * (minimo comune multiplo di tutte le frequenze video e audio supportate).
 * I valori superano spesso Number.MAX_SAFE_INTEGER (es. durate "infinite"
 * delle grafiche), quindi qui si lavora sempre con BigInt per non perdere
 * precisione.
 */

export const TICKS_PER_SECOND = 254016000000n;

/** Frequenza come frazione esatta: fps = num / den (es. 24000/1001). */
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

/** Converte una stringa intera in BigInt; restituisce null se non è un intero valido. */
export function parseTicks(text: string | null | undefined): bigint | null {
  if (text == null) return null;
  const t = text.trim();
  if (!/^-?\d+$/.test(t)) return null;
  return BigInt(t);
}

/** Frequenza a partire dai tick per fotogramma (campo FrameRate di Premiere). */
export function frameRateFromTicksPerFrame(ticksPerFrame: bigint): FrameRate | null {
  if (ticksPerFrame <= 0n) return null;
  const g = gcdBig(TICKS_PER_SECOND, ticksPerFrame);
  const num = TICKS_PER_SECOND / g;
  const den = ticksPerFrame / g;
  // Valori assurdi (es. 9223372036854775807 = "non definito") vengono scartati.
  if (num > 1_000_000n || den > 1_000_000n) return null;
  return { num: Number(num), den: Number(den) };
}

export function ticksPerFrame(rate: FrameRate): bigint {
  return (TICKS_PER_SECOND * BigInt(rate.den)) / BigInt(rate.num);
}

export function fps(rate: FrameRate): number {
  return rate.num / rate.den;
}

/** true per le frequenze NTSC (x/1001). */
export function isNtsc(rate: FrameRate): boolean {
  return rate.den === 1001;
}

/** Timebase intero usato da XMEML (es. 24 per 23,976). */
export function timebase(rate: FrameRate): number {
  return Math.round(rate.num / rate.den);
}

export function frameRateLabel(rate: FrameRate): string {
  const v = rate.num / rate.den;
  const s = Number.isInteger(v) ? String(v) : v.toFixed(3).replace(/0+$/, '');
  return s.replace('.', ',') + ' fps';
}

function divRound(n: bigint, d: bigint): bigint {
  // Arrotondamento al più vicino (metà verso l'alto), corretto anche per i negativi.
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
  /** false se il valore in tick non cade esattamente su un fotogramma. */
  exact: boolean;
}

/** Converte tick in fotogrammi della frequenza indicata (arrotondando). */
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

/** Tempo razionale FCPXML ("0s", "5s", "1001/30000s") da numeratore/denominatore in secondi. */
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
 * Tempo FCPXML per un numero di fotogrammi, con la convenzione di Final Cut:
 * secondi interi quando possibile, altrimenti fotogrammi×den / num
 * (es. "260/25s", "107999892/30000s").
 */
export function framesToFcpTime(frames: number, rate: FrameRate): string {
  const num = BigInt(frames) * BigInt(rate.den);
  const den = BigInt(rate.num);
  if (num === 0n) return '0s';
  return num % den === 0n ? `${num / den}s` : `${num}/${den}s`;
}

/** Tempo FCPXML esatto a partire dai tick. */
export function ticksToFcpTime(ticks: bigint): string {
  return rationalSeconds(ticks, TICKS_PER_SECOND);
}

/** Durata di un fotogramma in formato FCPXML (es. "1001/24000s"). */
export function frameDurationFcp(rate: FrameRate): string {
  return rationalSeconds(BigInt(rate.den), BigInt(rate.num));
}

/** Interpreta un tempo FCPXML ("10s", "1001/30000s") come frazione [num, den]. */
export function parseFcpTime(value: string): [bigint, bigint] | null {
  const m = /^(-?\d+)(?:\/(\d+))?s$/.exec(value.trim());
  if (!m) return null;
  const den = m[2] ? BigInt(m[2]) : 1n;
  if (den === 0n) return null;
  return [BigInt(m[1]), den];
}

/** true se il drop-frame è applicabile alla frequenza (29,97 e 59,94). */
export function supportsDropFrame(rate: FrameRate): boolean {
  return rate.den === 1001 && (rate.num === 30000 || rate.num === 60000);
}

/** Timecode SMPTE da un conteggio di fotogrammi (drop-frame per 29,97/59,94 se richiesto). */
export function framesToTimecode(totalFrames: number, rate: FrameRate, dropFrame: boolean): string {
  const base = timebase(rate);
  const negative = totalFrames < 0;
  let frames = Math.abs(totalFrames);
  const df = dropFrame && supportsDropFrame(rate);
  if (df) {
    // Algoritmo standard SMPTE 12M: si saltano 2 (o 4) numeri al minuto, tranne ogni 10 minuti.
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

/** Durata leggibile (es. "1:02:03" o "0:45"). */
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
