import { contours as d3contours } from 'd3-contour';
import type { Heightfield } from '../geo/heightfield';


type Path = [number, number][];
export interface Plate { index: number; elevation: number; outline: Path[]; score: Path[] }
export interface LaserResult { plates: Plate[]; sizeMm: number; stepM: number; exaggeration: number }

/**
 * Snijdt het reliëf in platen. Elke plaat is één materiaaldikte; de hoogtestap volgt uit schaal en dikte.
 * De contour van de volgende plaat wordt gegraveerd, zodat ze juist verlijmd kan worden.
 */
export function slicePlates(hf: Heightfield, ratio: number, thickness: number, exaggeration = 1): LaserResult {
  const sizeMm = (hf.size * 1000) / ratio;
  const stepM = (thickness * ratio) / 1000 / exaggeration;
  const count = Math.max(1, Math.ceil((hf.max - hf.min) / stepM + 1e-9));
  if (count > 60) throw new Error(`Dit geeft ${count} platen. Kies dikker materiaal of een kleinere schaal.`);
  const { n } = hf;
  // Een rand onder het laagste punt sluit elke contour netjes op de modelrand.
  const w = n + 2, padded = new Float64Array(w * w).fill(hf.min - 1e6);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) padded[(j + 1) * w + i + 1] = hf.data[j * n + i];
  const toMm = ([u, v]: number[]): [number, number] => [u, v].map((c) => Math.min(sizeMm, Math.max(0, ((c - 1.5) / (n - 1)) * sizeMm))) as [number, number];
  const square: Path = [[0, 0], [sizeMm, 0], [sizeMm, sizeMm], [0, sizeMm], [0, 0]];
  const outline = (level: number): Path[] => {
    const [c] = d3contours().size([w, w]).thresholds([level])(Array.from(padded));
    return c.coordinates.flatMap((poly) => poly.map((ring) => simplify(ring.map(toMm), 0.05))).filter((r) => r.length > 3 && area(r) > 4);
  };
  const plates: Plate[] = [];
  for (let i = 0; i < count; i++) plates.push({ index: i + 1, elevation: hf.min + i * stepM, outline: i === 0 ? [square] : outline(hf.min + i * stepM), score: [] });
  for (let i = 0; i < count - 1; i++) plates[i].score = plates[i + 1].outline;
  return { plates: plates.filter((p) => p.outline.length), sizeMm, stepM, exaggeration };
}

const area = (r: Path) => Math.abs(r.reduce((s, [x, y], i) => { const [a, b] = r[(i + 1) % r.length]; return s + x * b - a * y; }, 0) / 2);

/** Douglas-Peucker, iteratief. */
export function simplify(points: Path, tolerance: number): Path {
  if (points.length < 4) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  // Gesloten ringen krijgen een tweede vast punt, anders is de basislijn nul lang.
  const mid = points.length >> 1; keep[mid] = 1;
  const stack: [number, number][] = [[0, mid], [mid, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = points[a], [bx, by] = points[b], len = Math.hypot(bx - ax, by - ay);
    let best = tolerance, at = -1;
    for (let i = a + 1; i < b; i++) {
      const [x, y] = points[i];
      const d = len < 1e-9 ? Math.hypot(x - ax, y - ay) : Math.abs((bx - ax) * (ay - y) - (ax - x) * (by - ay)) / len;
      if (d > best) { best = d; at = i; }
    }
    if (at > 0) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return points.filter((_, i) => keep[i]);
}

/** Alle platen naast elkaar op één SVG in millimeter: rood snijden, blauw graveren. */
export function laserSvg(r: LaserResult): string {
  const gap = 10, cols = Math.ceil(Math.sqrt(r.plates.length)), cell = r.sizeMm + gap;
  const rows = Math.ceil(r.plates.length / cols);
  const W = cols * cell + gap, H = rows * (cell + 6) + gap;
  const d = (paths: Path[]) => paths.map((p) => `M${p.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join('L')}Z`).join('');
  const body = r.plates.map((p, i) => {
    const x = gap + (i % cols) * cell, y = gap + Math.floor(i / cols) * (cell + 6);
    return `<g id="plaat-${p.index}" transform="translate(${x.toFixed(2)} ${y.toFixed(2)})"><path class="g" d="${d(p.score)}"/><path class="s" d="${d(p.outline)}"/><text x="0" y="${(r.sizeMm + 5).toFixed(2)}">${p.index} · ${p.elevation.toFixed(2)} m</text></g>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${W.toFixed(1)}mm" height="${H.toFixed(1)}mm" viewBox="0 0 ${W.toFixed(1)} ${H.toFixed(1)}"><style>path{fill:none;stroke-width:.1}.s{stroke:#f00}.g{stroke:#00f}text{font:4px sans-serif;fill:#000}</style>\n${body}\n</svg>\n`;
}
