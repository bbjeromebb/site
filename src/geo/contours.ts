import { contours as d3contours } from 'd3-contour';
import type { Heightfield } from './heightfield';

export interface Contour { elevation: number; major: boolean; lines: [number, number][][] }

export function autoInterval(range: number): number {
  for (const step of [0.25, 0.5, 1, 2, 5, 10, 20, 50, 100]) if (range / step <= 25) return step;
  return 200;
}

/** Hoogtelijnen als open of gesloten polylijnen in scènecoördinaten, zonder de lijnen langs de rand. */
export function buildContours(hf: Heightfield, interval: number): Contour[] {
  if (hf.max - hf.min < 1e-6 || interval <= 0) return [];
  const levels: number[] = [];
  for (let k = Math.floor(hf.min / interval) + 1; k * interval < hf.max; k++) levels.push(+(k * interval).toFixed(4));
  const n = hf.n;
  const half = hf.size / 2;
  const toScene = ([u, v]: number[]): [number, number] => [((u - 0.5) / (n - 1)) * hf.size - half, ((v - 0.5) / (n - 1)) * hf.size - half];
  const onEdge = ([u, v]: number[]) => u <= 0.5 + 1e-6 || v <= 0.5 + 1e-6 || u >= n - 0.5 - 1e-6 || v >= n - 0.5 - 1e-6;
  const result = d3contours().size([n, n]).thresholds(levels)(Array.from(hf.data));
  return result.map((c) => {
    const lines: [number, number][][] = [];
    for (const poly of c.coordinates) for (const ring of poly) {
      let current: [number, number][] = [];
      for (let i = 0; i < ring.length; i++) {
        const prevEdge = i > 0 && onEdge(ring[i - 1]) && onEdge(ring[i]);
        if (prevEdge) { if (current.length > 1) lines.push(current); current = []; }
        current.push(toScene(ring[i]));
      }
      if (current.length > 1) lines.push(current);
    }
    return { elevation: c.value, major: Math.abs(Math.round(c.value / interval) % 5) === 0, lines };
  });
}
