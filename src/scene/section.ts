export type Flat = [number, number];
/** Verticale snede door het model. Je kijkt langs `look`; `along` loopt in beeld van links naar rechts. */
export interface Section { a: Flat; b: Flat; mid: Flat; along: Flat; look: Flat; length: number }

/** Snede van A naar B in het scènevlak (x oost, z zuid), met A links in beeld. */
export function sectionOf(a: Flat, b: Flat): Section {
  const dx = b[0] - a[0], dz = b[1] - a[1], length = Math.hypot(dx, dz) || 1, along: Flat = [dx / length, dz / length];
  return { a, b, mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], along, look: [along[1], -along[0]], length };
}
/** Afstand van het midden van het gebied tot de snede, in de kijkrichting. */
export const depth = (s: Section): number => s.mid[0] * s.look[0] + s.mid[1] * s.look[1];
/** Hoe ver de snede evenwijdig kan schuiven met haar midden binnen het gebied. */
export function slideRange(s: Section, limit: number): [number, number] {
  const t = s.mid[0] * s.along[0] + s.mid[1] * s.along[1];
  let lo = -Infinity, hi = Infinity;
  for (const i of [0, 1]) {
    const k = s.look[i], c = t * s.along[i];
    if (Math.abs(k) < 1e-9) continue;
    const p = (-limit - c) / k, q = (limit - c) / k;
    lo = Math.max(lo, Math.min(p, q)); hi = Math.min(hi, Math.max(p, q));
  }
  return [lo, hi];
}
export function slideTo(s: Section, d: number): Section {
  const k = d - depth(s), move = ([x, z]: Flat): Flat => [x + s.look[0] * k, z + s.look[1] * k];
  return sectionOf(move(s.a), move(s.b));
}
/** Deel van de oneindige snedelijn binnen het vierkante gebied, of null als ze het niet raakt. */
export function chord(s: Section, half: number): [Flat, Flat] | null {
  let lo = -Infinity, hi = Infinity;
  for (const i of [0, 1]) {
    const k = s.along[i], c = s.a[i];
    if (Math.abs(k) < 1e-9) { if (Math.abs(c) > half) return null; continue; }
    const p = (-half - c) / k, q = (half - c) / k;
    lo = Math.max(lo, Math.min(p, q)); hi = Math.min(hi, Math.max(p, q));
  }
  const at = (t: number): Flat => [s.a[0] + s.along[0] * t, s.a[1] + s.along[1] * t];
  return lo < hi ? [at(lo), at(hi)] : null;
}
/** Windstreken achter en voor de kijker: "Z ↔ N" kijkt naar het noorden. */
export function compass(s: Section): string {
  const names = ['N', 'NO', 'O', 'ZO', 'Z', 'ZW', 'W', 'NW'], i = Math.round(Math.atan2(s.look[0], -s.look[1]) / (Math.PI / 4)) + 8;
  return `${names[(i + 4) % 8]} ↔ ${names[i % 8]}`;
}
