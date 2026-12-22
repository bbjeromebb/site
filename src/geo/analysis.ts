import type { Heightfield } from './heightfield';

export type AnalysisKind = 'none' | 'slope' | 'aspect' | 'curvature' | 'roughness' | 'position' | 'wetness' | 'ponding' | 'sun';

export interface Hydrology {
  /** Benedenstroomse cel per cel, -1 aan de rand. */
  parent: Int32Array;
  /** Bijdragende oppervlakte in m². */
  area: Float32Array;
  /** Diepte van laagtes tot het overlooppeil, in meter. */
  depth: Float32Array;
}

/** Priority-flood (Barnes e.a., 2014): vult laagtes en legt voor elke cel een afvoerrichting vast. */
export function hydrology(hf: Heightfield): Hydrology {
  const { n, data } = hf;
  const N = n * n;
  const filled = Float32Array.from(data), parent = new Int32Array(N).fill(-1), done = new Uint8Array(N), order = new Int32Array(N);
  // Binaire hoop op (hoogte, volgorde).
  const heap: number[] = [];
  const rank = new Int32Array(N);
  let serial = 0, count = 0;
  const less = (a: number, b: number) => filled[a] < filled[b] || (filled[a] === filled[b] && rank[a] < rank[b]);
  const push = (k: number) => {
    rank[k] = serial++;
    let i = heap.push(k) - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (!less(heap[i], heap[p])) break; [heap[i], heap[p]] = [heap[p], heap[i]]; i = p; }
  };
  const pop = () => {
    const top = heap[0], last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ;) {
        let m = i; const l = 2 * i + 1, r = l + 1;
        if (l < heap.length && less(heap[l], heap[m])) m = l;
        if (r < heap.length && less(heap[r], heap[m])) m = r;
        if (m === i) break;
        [heap[i], heap[m]] = [heap[m], heap[i]]; i = m;
      }
    }
    return top;
  };
  for (let i = 0; i < n; i++) for (const k of [i, (n - 1) * n + i, i * n, i * n + n - 1]) if (!done[k]) { done[k] = 1; push(k); }
  while (heap.length) {
    const k = pop(); order[count++] = k;
    const x = k % n, y = (k - x) / n;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const u = x + dx, v = y + dy, q = v * n + u;
      if (u < 0 || v < 0 || u >= n || v >= n || done[q]) continue;
      done[q] = 1; parent[q] = k;
      if (filled[q] < filled[k]) filled[q] = filled[k];
      push(q);
    }
  }
  // Buiten laagtes volgt het water de steilste helling; dat geeft natuurlijkere lijnen dan de vulvolgorde.
  const position = new Int32Array(N);
  for (let i = 0; i < N; i++) position[order[i]] = i;
  for (let k = 0; k < N; k++) {
    if (parent[k] < 0) continue;
    const x = k % n, y = (k - x) / n;
    let best = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const u = x + dx, v = y + dy;
      if ((!dx && !dy) || u < 0 || v < 0 || u >= n || v >= n) continue;
      const q = v * n + u, drop = (filled[k] - filled[q]) / Math.hypot(dx, dy);
      if (drop > best && position[q] < position[k]) { best = drop; parent[k] = q; }
    }
  }
  const area = new Float32Array(N).fill(hf.step * hf.step);
  for (let i = N - 1; i >= 0; i--) { const k = order[i]; if (parent[k] >= 0) area[parent[k]] += area[k]; }
  const depth = new Float32Array(N);
  for (let k = 0; k < N; k++) depth[k] = filled[k] - data[k];
  return { parent, area, depth };
}

/** Afstroomlijnen als polylijnen in scènecoördinaten, met de bijdragende oppervlakte aan het einde. */
export function streams(hf: Heightfield, h: Hydrology, threshold: number): { points: [number, number][]; area: number }[] {
  const { n } = hf;
  const N = n * n;
  const at = (k: number): [number, number] => [((k % n) / (n - 1) - 0.5) * hf.size, (Math.floor(k / n) / (n - 1) - 0.5) * hf.size];
  const inflow = new Uint8Array(N);
  for (let k = 0; k < N; k++) if (h.area[k] >= threshold && h.parent[k] >= 0) inflow[h.parent[k]]++;
  const out: { points: [number, number][]; area: number }[] = [];
  for (let k = 0; k < N; k++) {
    if (h.area[k] < threshold || inflow[k] === 1) continue;
    const points = [at(k)];
    let c = k;
    while (h.parent[c] >= 0) { c = h.parent[c]; points.push(at(c)); if (inflow[c] !== 1) break; }
    if (points.length > 1) out.push({ points, area: h.area[c] });
  }
  return out;
}

/** Alle cellen die naar een punt afwateren. */
export function catchment(hf: Heightfield, h: Hydrology, x: number, z: number): { mask: Uint8Array; area: number } {
  const { n } = hf;
  const index = (v: number) => Math.max(0, Math.min(n - 1, Math.round((v / hf.size + 0.5) * (n - 1))));
  const ci = index(x), cj = index(z);
  // Klikken naast een afstroomlijn klikt vast op de grootste afvoer vlakbij.
  let target = cj * n + ci;
  for (let j = Math.max(0, cj - 3); j <= Math.min(n - 1, cj + 3); j++) for (let i = Math.max(0, ci - 3); i <= Math.min(n - 1, ci + 3); i++) if (h.area[j * n + i] > h.area[target]) target = j * n + i;
  const state = new Uint8Array(n * n);
  state[target] = 1;
  const path: number[] = [];
  for (let k = 0; k < n * n; k++) {
    let c = k; path.length = 0;
    while (c >= 0 && !state[c]) { path.push(c); c = h.parent[c]; }
    const result = c >= 0 && state[c] === 1 ? 1 : 2;
    for (const p of path) state[p] = result;
  }
  let count = 0;
  for (let k = 0; k < n * n; k++) { if (state[k] === 1) count++; else state[k] = 0; }
  return { mask: state, area: count * hf.step * hf.step };
}

export function derive(hf: Heightfield, kind: Exclude<AnalysisKind, 'none' | 'sun'>, h: Hydrology): Float32Array {
  const { n, data, step } = hf;
  if (kind === 'ponding') return h.depth;
  const out = new Float32Array(n * n);
  const at = (i: number, j: number) => data[Math.min(n - 1, Math.max(0, j)) * n + Math.min(n - 1, Math.max(0, i))];
  // TPI vergelijkt met de ruimere omgeving via een integraalbeeld.
  const r = Math.max(2, Math.round(Math.max(50, hf.size / 20) / step));
  let integral: Float64Array | null = null;
  if (kind === 'position') {
    integral = new Float64Array((n + 1) * (n + 1));
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) integral[(j + 1) * (n + 1) + i + 1] = data[j * n + i] + integral[j * (n + 1) + i + 1] + integral[(j + 1) * (n + 1) + i] - integral[j * (n + 1) + i];
  }
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = j * n + i, z = data[k];
    // Horn (1981), de gangbare GIS-methode.
    const a = at(i - 1, j - 1), b = at(i, j - 1), c = at(i + 1, j - 1), d = at(i - 1, j), f = at(i + 1, j), g = at(i - 1, j + 1), e = at(i, j + 1), q = at(i + 1, j + 1);
    const dx = (c + 2 * f + q - a - 2 * d - g) / (8 * step), dy = (g + 2 * e + q - a - 2 * b - c) / (8 * step);
    const s = Math.hypot(dx, dy);
    switch (kind) {
      case 'slope': out[k] = (Math.atan(s) * 180) / Math.PI; break;
      case 'aspect': out[k] = s < 0.0087 ? -1 : ((Math.atan2(-dx, dy) * 180) / Math.PI + 360) % 360; break;
      // Positief = bol (rug), negatief = hol (geul), in 1/100 m.
      case 'curvature': out[k] = (-(b + d + f + e - 4 * z) / (step * step)) * 100; break;
      case 'roughness': out[k] = Math.sqrt([a, b, c, d, f, g, e, q].reduce((t, v) => t + (v - z) ** 2, 0) / 8); break;
      case 'wetness': out[k] = Math.log(h.area[k] / step / Math.max(s, 0.001)); break;
      case 'position': {
        const i0 = Math.max(0, i - r), i1 = Math.min(n, i + r + 1), j0 = Math.max(0, j - r), j1 = Math.min(n, j + r + 1), I = integral!, w = n + 1;
        out[k] = z - (I[j1 * w + i1] - I[j0 * w + i1] - I[j1 * w + i0] + I[j0 * w + i0]) / ((i1 - i0) * (j1 - j0));
        break;
      }
    }
  }
  return out;
}

/** Zonuren per cel op een dag, met schaduw van terrein en bebouwing. `surface` bevat de bovenkant, `eye` het meetvlak. */
export async function sunHours(
  n: number, size: number, surface: Float32Array, eye: Float32Array, positions: { azimuth: number; altitude: number; hours: number }[], signal?: AbortSignal,
): Promise<Float32Array> {
  const out = new Float32Array(n * n);
  const step = size / (n - 1);
  let top = -Infinity;
  for (const v of surface) if (v > top) top = v;
  let last = performance.now();
  for (const p of positions) {
    if (p.altitude < 0.03) continue;
    const dx = Math.sin(p.azimuth), dy = -Math.cos(p.azimuth), rise = Math.tan(p.altitude) * step;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const k = j * n + i;
      let x = i, y = j, h = eye[k] + 0.3, lit = true;
      for (;;) {
        x += dx; y += dy; h += rise;
        if (h > top || x < 0 || y < 0 || x > n - 1 || y > n - 1) break;
        if (surface[Math.round(y) * n + Math.round(x)] > h) { lit = false; break; }
      }
      if (lit) out[k] += p.hours;
    }
    if (performance.now() - last > 30) { await new Promise((r) => setTimeout(r)); last = performance.now(); if (signal?.aborted) throw signal.reason; }
  }
  return out;
}

type RGB = [number, number, number];
export interface Legend { title: string; unit: string; stops: { value: number; color: string; label: string }[]; categorical?: boolean; note?: string }

const hex = (c: string): RGB => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) as RGB;
const fmt = (v: number) => (Math.abs(v) < 1e-9 ? '0' : v.toFixed(Math.abs(v) >= 10 ? 0 : Math.abs(v) < 1 ? 2 : 1)).replace('.', ',').replace('-', '−');

export function legendFor(kind: Exclude<AnalysisKind, 'none'>, values: Float32Array): Legend {
  const sorted = Float32Array.from(values).sort();
  const p = (q: number) => sorted[Math.floor(q * (sorted.length - 1))];
  const ramp = (title: string, unit: string, lo: number, hi: number, colors: string[], note?: string): Legend => ({
    title, unit, note, stops: colors.map((color, i) => { const value = lo + ((hi - lo) * i) / (colors.length - 1); return { value, color, label: fmt(value) }; }),
  });
  const spread = Math.max(1e-3, Math.max(Math.abs(p(0.02)), Math.abs(p(0.98))));
  switch (kind) {
    case 'slope': return { title: 'Helling', unit: '°', stops: [[0, '#f4f1e4', '0'], [2, '#e6dfa8', '2'], [5, '#e3b65b', '5'], [10, '#d47c3c', '10'], [20, '#a63d32', '20'], [35, '#5a1f36', '35+']].map(([value, color, label]) => ({ value, color, label }) as Legend['stops'][number]) };
    case 'aspect': return { title: 'Oriëntatie', unit: '', categorical: true, stops: [[-1, '#d9d5ca', 'vlak'], [0, '#4668a8', 'N'], [45, '#5f9fb8', 'NO'], [90, '#7fb685', 'O'], [135, '#d8c65a', 'ZO'], [180, '#e08a3c', 'Z'], [225, '#c9553f', 'ZW'], [270, '#97508a', 'W'], [315, '#665aa6', 'NW']].map(([value, color, label]) => ({ value, color, label }) as Legend['stops'][number]) };
    case 'curvature': return ramp('Kromming', '1/100 m', -spread, spread, ['#2f6690', '#a9c7d8', '#f1eee4', '#e2b48c', '#a4502f'], 'Blauw is hol, bruin is bol.');
    case 'position': return ramp('Relatieve ligging', 'm', -spread, spread, ['#2f6690', '#a9c7d8', '#f1eee4', '#e2b48c', '#a4502f'], 'Hoogte tegenover het gemiddelde van de omgeving.');
    case 'roughness': return ramp('Ruwheid', 'm', 0, Math.max(0.05, p(0.98)), ['#f4f1e4', '#d9c9a0', '#b08f68', '#74574c', '#3a2c33']);
    case 'wetness': return ramp('Natheidsindex', '', p(0.02), Math.max(p(0.98), p(0.02) + 1), ['#efe6cf', '#c9d8b6', '#7fb8ad', '#3b83a3', '#1f3f73'], 'Hoger betekent meer kans op natte bodem.');
    case 'ponding': return { title: 'Laagtes', unit: 'm diep', note: 'Diepte tot het overlooppeil. Duikers en riolering zijn niet meegerekend.', stops: [[0.05, '#cfe3ea', '0,05'], [0.25, '#86b9d0', '0,25'], [0.5, '#4488b3', '0,5'], [1, '#22578f', '1'], [2, '#132c5a', '2+']].map(([value, color, label]) => ({ value, color, label }) as Legend['stops'][number]) };
    case 'sun': return ramp('Zonuren', 'uur', 0, Math.max(1, sorted[sorted.length - 1]), ['#26305c', '#6a4f86', '#c1666b', '#eba65a', '#fbeb9e'], 'Heldere hemel, met schaduw van terrein en gebouwen in het model.');
  }
}

export function colorize(values: Float32Array, n: number, legend: Legend, kind: AnalysisKind): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = n;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(n, n);
  const stops = legend.stops.map((s) => ({ v: s.value, c: hex(s.color) }));
  for (let k = 0; k < n * n; k++) {
    const v = values[k];
    let c: RGB = stops[0].c, a = 255;
    if (kind === 'ponding' && v < 0.05) a = 0;
    if (kind === 'aspect') c = v < 0 ? stops[0].c : stops[1 + (Math.round(v / 45) % 8)].c;
    else if (v >= stops[stops.length - 1].v) c = stops[stops.length - 1].c;
    else for (let i = 1; i < stops.length; i++) if (v < stops[i].v) {
      const t = Math.max(0, (v - stops[i - 1].v) / (stops[i].v - stops[i - 1].v));
      c = stops[i].c.map((x, q) => stops[i - 1].c[q] + (x - stops[i - 1].c[q]) * t) as RGB;
      break;
    }
    img.data[k * 4] = c[0]; img.data[k * 4 + 1] = c[1]; img.data[k * 4 + 2] = c[2]; img.data[k * 4 + 3] = a;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}
