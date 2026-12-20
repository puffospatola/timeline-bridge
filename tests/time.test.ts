import {
  TICKS_PER_SECOND,
  frameRateFromTicksPerFrame,
  framesToFcpTime,
  framesToTicks,
  framesToTimecode,
  parseFcpTime,
  parseTicks,
  ticksPerFrame,
  ticksToFcpTime,
  ticksToFrames,
  timebase,
} from '../src/core/time';

describe('frequenze', () => {
  it.each([
    [10594584000n, 24000, 1001],
    [10584000000n, 24, 1],
    [10160640000n, 25, 1],
    [8475667200n, 30000, 1001],
    [8467200000n, 30, 1],
    [5080320000n, 50, 1],
    [4237833600n, 60000, 1001],
    [4233600000n, 60, 1],
  ])('%s tick/fotogramma → %i/%i', (tpf, num, den) => {
    expect(frameRateFromTicksPerFrame(tpf)).toEqual({ num, den });
    expect(ticksPerFrame({ num, den })).toBe(tpf);
  });

  it('scarta valori non definiti', () => {
    expect(frameRateFromTicksPerFrame(9223372036854775807n)).toBeNull();
    expect(frameRateFromTicksPerFrame(0n)).toBeNull();
  });

  it('timebase XMEML', () => {
    expect(timebase({ num: 24000, den: 1001 })).toBe(24);
    expect(timebase({ num: 30000, den: 1001 })).toBe(30);
  });
});

describe('tick', () => {
  it('mantiene la precisione oltre 2^53', () => {
    expect(parseTicks('10973491200000000')).toBe(10973491200000000n);
    expect(parseTicks('-101606400000000000')).toBe(-101606400000000000n);
    expect(parseTicks('1.5')).toBeNull();
  });

  it('converte tick ↔ fotogrammi con arrotondamento esatto', () => {
    const r = { num: 30000, den: 1001 };
    expect(ticksToFrames(framesToTicks(107832, r), r)).toEqual({ frames: 107832, exact: true });
    expect(ticksToFrames(TICKS_PER_SECOND, { num: 25, den: 1 })).toEqual({ frames: 25, exact: true });
    expect(ticksToFrames(TICKS_PER_SECOND / 50n, { num: 25, den: 1 }).exact).toBe(false);
  });
});

describe('timecode', () => {
  it('drop-frame 29,97', () => {
    const r = { num: 30000, den: 1001 };
    expect(framesToTimecode(1800, r, true)).toBe('00:01:00;02');
    expect(framesToTimecode(17982, r, true)).toBe('00:10:00;00');
    expect(framesToTimecode(107832, r, true)).toBe('00:59:58;00');
    expect(framesToTimecode(107892, r, true)).toBe('01:00:00;00');
  });
  it('non-drop', () => {
    expect(framesToTimecode(90000, { num: 25, den: 1 }, false)).toBe('01:00:00:00');
    expect(framesToTimecode(86352, { num: 24000, den: 1001 }, false)).toBe('00:59:58:00');
  });
});

describe('tempi FCPXML', () => {
  it('frazioni ridotte e allineate', () => {
    expect(framesToFcpTime(0, { num: 25, den: 1 })).toBe('0s');
    expect(framesToFcpTime(50, { num: 25, den: 1 })).toBe('2s');
    expect(framesToFcpTime(1, { num: 25, den: 1 })).toBe('1/25s');
    expect(framesToFcpTime(1, { num: 30000, den: 1001 })).toBe('1001/30000s');
    expect(ticksToFcpTime(TICKS_PER_SECOND * 3600n)).toBe('3600s');
    expect(parseFcpTime('1001/30000s')).toEqual([1001n, 30000n]);
    expect(parseFcpTime('5')).toBeNull();
  });
});
