import { describe, expect, it } from 'vitest';
import { runInNewContext } from 'node:vm';
import { createSimulationClock, readSimulationDate } from '../../src/packages/runtime/src/simulation-clock.ts';

describe('simulation clock', () => {
  it('accumulates fractional steps at UTC epoch scale without per-frame Date truncation', () => {
    const start = Date.UTC(2026, 5, 21, 4), clock = createSimulationClock(start);
    for (let i = 0; i < 600; i++) clock.advance(1 / 60);
    expect(clock.timeMs).toBe(start + 10000);
    expect(clock.revision).toBe(0);
    clock.setMultiplier(0.001);
    for (let i = 0; i < 600; i++) clock.advance(1 / 60);
    expect(clock.timeMs).toBe(start + 10010);
  });

  it('pauses, changes rate and distinguishes continuous motion from explicit jumps', () => {
    const clock = createSimulationClock(0, 0);
    expect(clock.advance(100)).toBe(0);
    clock.setMultiplier(60);
    expect(clock.advance(0.5)).toBe(30000);
    expect(clock.setTime(30000)).toBe(false);
    expect(clock.revision).toBe(0);
    expect(clock.setTime(-1000)).toBe(true);
    expect(clock.revision).toBe(1);
    expect(clock.advance(0)).toBe(-1000);
    expect(clock.advance(1)).toBe(59000);
  });

  it('rejects invalid input atomically and preserves compensated time after an overflow', () => {
    for (const time of [NaN, Infinity, -Infinity, 8.64e15 + 1, -8.64e15 - 1]) {
      expect(() => createSimulationClock(time)).toThrow(/Simulation time/);
    }
    for (const rate of [-1, NaN, Infinity]) expect(() => createSimulationClock(0, rate)).toThrow(/multiplier/);
    const clock = createSimulationClock(8.64e15 - 1000);
    expect(clock.advance(1)).toBe(8.64e15);
    expect(() => clock.advance(1)).toThrow(/Simulation time/);
    expect(clock.timeMs).toBe(8.64e15);
    expect(clock.revision).toBe(0);
    for (const delta of [-1, NaN, Infinity]) expect(() => clock.advance(delta)).toThrow(/deltaTimeSeconds/);
    expect(() => clock.setTime(Infinity)).toThrow();
    expect(() => clock.setMultiplier(-1)).toThrow();
    expect(clock.multiplier).toBe(1);
    clock.setTime(0); clock.setMultiplier(Number.MAX_VALUE);
    expect(() => clock.advance(1)).toThrow();
    expect(clock.timeMs).toBe(0);
    clock.setMultiplier(1);
    expect(clock.advance(1)).toBe(1000);
  });

  it('extracts real Date values across realms without trusting overridden methods', () => {
    expect(readSimulationDate(runInNewContext('new Date(12345)') as Date)).toBe(12345);
    const date = new Date(0); date.getTime = () => NaN;
    expect(readSimulationDate(date)).toBe(0);
    for (const value of [null, 0, '2026-01-01', {}, { getTime: () => 0 }, new Date(NaN)]) {
      expect(() => readSimulationDate(value as Date)).toThrow();
    }
  });
});
