import { describe, expect, it } from 'vitest';
import { LIBRARY } from '../src/screening/themes';
import { coverage, PERIODS } from '../src/time/periods';

describe('tijdreis', () => {
  it('zet de periodes chronologisch, zonder dubbels', () => {
    const start = PERIODS.map((p) => Number(/\d{4}/.exec(p.label)![0]));
    expect(start).toEqual([...start].sort((a, b) => a - b));
    expect(new Set(PERIODS.map((p) => p.id)).size).toBe(PERIODS.length);
    expect(PERIODS.at(-1)!.id).toBe('OMWRGB26VL');
  });
  it('biedt dezelfde beelden aan in de themalijst', () => {
    expect(LIBRARY.filter((g) => /kaarten|foto/.test(g.group)).flatMap((g) => g.layers).length).toBe(PERIODS.length);
  });
  it('meet welk deel van een beeld getekend is', () => {
    expect(coverage([1, 1, 1, 255, 0, 0, 0, 0])).toBe(0.5);
    expect(coverage(new Uint8ClampedArray(16))).toBe(0);
  });
});
