import { describe, expect, it } from 'vitest';
import { cleanDesign } from '../src/services/share';
import { readCut, readDesign } from '../src/design/data';
import { chord, compass, depth, sectionOf, slideRange, slideTo } from '../src/scene/section';

describe('snede', () => {
  it('kijkt van west naar oost getrokken naar het noorden, omgekeerd naar het zuiden', () => {
    const s = sectionOf([-100, 20], [100, 20]);
    expect(s.look.map((v) => v + 0)).toEqual([0, -1]);
    expect(depth(s)).toBe(-20);
    expect(compass(s)).toBe('Z ↔ N');
    expect(compass(sectionOf(s.b, s.a))).toBe('N ↔ Z');
    expect(compass(sectionOf([0, 100], [0, -100]))).toBe('O ↔ W');
    expect(compass(sectionOf([-50, 50], [50, -50]))).toBe('ZO ↔ NW');
  });
  it('schuift evenwijdig en houdt het midden binnen het gebied', () => {
    const s = sectionOf([-10, 40], [70, -20]), [lo, hi] = slideRange(s, 98);
    for (const d of [lo, 0, hi]) {
      const m = slideTo(s, d);
      expect(depth(m)).toBeCloseTo(d, 6); expect(m.length).toBeCloseTo(s.length, 6); expect(compass(m)).toBe(compass(s));
    }
    for (const d of [lo, hi]) expect(Math.max(...slideTo(s, d).mid.map(Math.abs))).toBeCloseTo(98, 6);
    expect(slideRange(sectionOf([-100, 0], [100, 0]), 98)).toEqual([-98, 98]);
  });
  it('verlengt de lijn tot de rand van het gebied', () => {
    expect(chord(sectionOf([-10, 0], [10, 0]), 100)).toEqual([[-100, 0], [100, 0]]);
    const c = chord(sectionOf([0, 50], [50, 0]), 100)!;
    expect(c.flat().map((v) => Math.round(v))).toEqual([-50, 100, 100, -50]);
    expect(chord(sectionOf([0, 150], [10, 150]), 100)).toBeNull();
  });
  it('leest een bewaarde lijn en weigert onzin', () => {
    const cut = [[3.26, 50.82], [3.27, 50.83]];
    expect(readDesign({ cut }).cut).toEqual(cut);
    expect(readDesign({}).cut).toBeNull();
    const pose = { kind: 'section', position: [3.26, 40, 50.81], target: [3.26, 20, 50.82], zoom: 1, span: 300 };
    const shared = cleanDesign({ cut, views: [{ name: 'Snede', pose, cut }, { name: 'Oud', pose }] });
    expect(shared.cut).toEqual(cut); expect(shared.views.map((v) => v.cut)).toEqual([cut, null]);
    for (const bad of [null, 'x', [[3, 50]], [[3, 50], [3, 50]], [[3, 50], [3, 'a']], [[3, 50], [400, 50]], [null, [3, 50]]]) expect(readCut(bad)).toBeNull();
  });
});
