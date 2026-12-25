import type { Frame } from '../geo/frame';
import { fetchChecked, withParams } from '../services/http';
import type { Tree } from '../scene/trees';
import { crossings, inRow, type Building, type OsmData } from './osm';

/** Groenkaart Vlaanderen 2024: raster van 1 m uit de zomerluchtfoto's. Hoog groen is hoger dan 3 m. */
export const GREEN_SOURCE = 'Groenkaart Vlaanderen 2024, Agentschap voor Natuur en Bos';
const WCS = 'https://geo.api.vlaanderen.be/ANB/wcs', COVERAGE = 'Grnkrt24', CRS = 'EPSG:31370';
/** Klassen in het raster. 0 is niet ingedeeld: buiten Vlaanderen of op zee. */
export const OUTSIDE = 0, HIGH = 1, LOW = 2, FIELD = 3;

export interface Green { /** Cellen per zijde; rij 0 ligt in het noorden. */ n: number; size: number; data: Uint8Array; /** Aandeel van het gebied, 0 tot 1. */ high: number; low: number; outside: number }

export function makeGreen(n: number, size: number, data: Uint8Array): Green {
  const count = [0, 0, 0, 0, 0];
  for (const v of data) count[v]++;
  const part = (v: number) => count[v] / Math.max(1, data.length);
  return { n, size, data, high: part(HIGH), low: part(LOW), outside: part(OUTSIDE) };
}
export function classAt(g: Green, x: number, z: number): number {
  const i = Math.floor((x / g.size + 0.5) * g.n), j = Math.floor((z / g.size + 0.5) * g.n);
  return i < 0 || j < 0 || i >= g.n || j >= g.n ? OUTSIDE : g.data[j * g.n + i];
}

export async function loadGreen(frame: Frame, signal?: AbortSignal): Promise<Green> {
  const n = Math.min(1500, Math.ceil(frame.size)), b = frame.bounds(CRS, 5), pixels = String(Math.min(1600, Math.ceil(frame.size + 10)));
  const res = await fetchChecked(withParams(WCS, {
    SERVICE: 'WCS', VERSION: '1.0.0', REQUEST: 'GetCoverage', COVERAGE, CRS, BBOX: [b.minX, b.minY, b.maxX, b.maxY].map((v) => v.toFixed(2)).join(','), WIDTH: pixels, HEIGHT: pixels, FORMAT: 'GeoTIFF',
  }), { signal, timeout: 30000 });
  const buffer = await res.arrayBuffer(), head = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength));
  if (!(head[0] === 0x49 && head[1] === 0x49) && !(head[0] === 0x4d && head[1] === 0x4d)) throw new Error('De Groenkaart gaf geen raster terug.');
  const { fromArrayBuffer } = await import('geotiff');
  const image = await (await fromArrayBuffer(buffer)).getImage(), w = image.getWidth(), h = image.getHeight(), [minX, minY, maxX, maxY] = image.getBoundingBox();
  const raster = (await image.readRasters({ samples: [0], interleave: true })) as unknown as ArrayLike<number>;
  // Over enkele kilometers is de omzetting naar Lambert 72 een rechte lijn, op minder dan een meter na.
  const f = frame.half, o = frame.sceneToCrs(CRS, 0, 0), side = (x: number, z: number) => { const p = frame.sceneToCrs(CRS, x, z), q = frame.sceneToCrs(CRS, -x, -z); return [(p[0] - q[0]) / frame.size, (p[1] - q[1]) / frame.size]; };
  const ex = side(f, 0), ez = side(0, f), data = new Uint8Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = ((i + 0.5) / n - 0.5) * frame.size, z = ((j + 0.5) / n - 0.5) * frame.size;
    const px = Math.floor(((o[0] + x * ex[0] + z * ez[0] - minX) / (maxX - minX)) * w), py = Math.floor(((maxY - (o[1] + x * ex[1] + z * ez[1])) / (maxY - minY)) * h);
    const v = px < 0 || py < 0 || px >= w || py >= h ? OUTSIDE : raster[py * w + px];
    data[j * n + i] = v >= HIGH && v <= 4 ? v : OUTSIDE;
  }
  return makeGreen(n, frame.size, data);
}

/** Cellen waar een gebouw staat, met een rand van een cel: daar meet het oppervlaktemodel het dak en niet de boom. */
const masks = new WeakMap<Building[], { of: Green; mask: Uint8Array }>();
function built(g: Green, buildings: Building[]): Uint8Array {
  const kept = masks.get(buildings);
  if (kept?.of === g) return kept.mask;
  const { n, size } = g, mask = new Uint8Array(n * n), step = size / n;
  for (const b of buildings) for (const [outer, ...holes] of b.polygons) {
    const xs = outer.map((p) => p[0]), zs = outer.map((p) => p[1]);
    const cell = (v: number) => Math.min(n - 1, Math.max(0, Math.floor((v / size + 0.5) * n)));
    const i0 = cell(Math.min(...xs)), i1 = cell(Math.max(...xs));
    for (let j = cell(Math.min(...zs)), j1 = cell(Math.max(...zs)); j <= j1; j++) {
      const z = (j + 0.5) * step - size / 2, row = crossings(z, outer), gaps = holes.map((r) => crossings(z, r));
      for (let i = i0; i <= i1; i++) {
        const x = (i + 0.5) * step - size / 2;
        if (!inRow(x, row) || gaps.some((r) => inRow(x, r))) continue;
        for (let q = Math.max(0, j - 1); q <= Math.min(n - 1, j + 1); q++) for (let p = Math.max(0, i - 1); p <= Math.min(n - 1, i + 1); p++) mask[q * n + p] = 1;
      }
    }
  }
  masks.set(buildings, { of: g, mask });
  return mask;
}

const TALLEST = 45;
interface Top extends Tree { /** 0: echte top in de lidar, 1: ander punt in de kruin, 2: niet in de lidar te zien. */ rank: 0 | 1 | 2 }
const crownOf = (t: Tree) => Math.min(6.5, Math.max(1.8, t.height * 0.3));
/**
 * Zet bomen waar de Groenkaart hoog groen toont. `heightAt` geeft de hoogte boven het maaiveld uit de lidar. Eerst krijgt elke top een boom,
 * daarna vullen andere punten de open plekken. Ziet de lidar er nog niets, dan is de boom later gegroeid en is de hoogte geschat;
 * vlak naast een gemeten boom is het de gegroeide kruin en geen nieuwe boom.
 */
export function findTrees(g: Green, heightAt: ((x: number, z: number) => number) | null, buildings: Building[], random: () => number, max: number): Tree[] {
  const { n, size, data } = g, step = size / n, mask = built(g, buildings), up = new Float32Array(n * n);
  const at = (i: number) => (i + 0.5) * step - size / 2;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = j * n + i;
    if (data[k] !== HIGH || mask[k]) up[k] = -1; else { const h = heightAt ? heightAt(at(i), at(j)) : 0; up[k] = h >= 3 && h <= TALLEST ? h : 0; }
  }
  const bin = Math.max(1, Math.round(Math.max(3, size / 500) / step)), m = Math.ceil(n / bin), near = Math.max(1, Math.round(2.5 / step)), tops: Top[] = [];
  const isTop = (i: number, j: number) => {
    for (let q = Math.max(0, j - near); q <= Math.min(n - 1, j + near); q++) for (let p = Math.max(0, i - near); p <= Math.min(n - 1, i + near); p++) if (up[q * n + p] > up[j * n + i]) return false;
    return true;
  };
  for (let bj = 0; bj < m; bj++) for (let bi = 0; bi < m; bi++) {
    let best = -1, ci = 0, cj = 0, cells = 0;
    for (let j = bj * bin; j < Math.min(n, (bj + 1) * bin); j++) for (let i = bi * bin; i < Math.min(n, (bi + 1) * bin); i++) {
      const h = up[j * n + i];
      if (h < 0) continue;
      cells++;
      if (h > best || (h === best && random() * cells < 1)) { best = h; ci = i; cj = j; }
    }
    // Een enkele cel is meestal ruis aan de rand van een klasse.
    if (cells < Math.min(3, bin * bin)) continue;
    tops.push({ x: at(ci), z: at(cj), height: best > 0 ? Math.round(best * 10) / 10 : 5 + random() * 4, mapped: true, measured: best > 0, rank: best > 0 ? (isTop(ci, cj) ? 0 : 1) : 2 });
  }
  tops.sort((a, b) => a.rank - b.rank || b.height - a.height);
  // Te veel bomen voor een vlot model: dan staat een grotere kruin voor een groepje.
  for (let wide = 1; ; wide *= 1.25) {
    const reach = 10 * wide, grid = new Map<number, Top[]>(), out: Top[] = [];
    const apart = (o: Top, t: Top) => (t.rank === 0 ? crownOf(o) : t.rank === 1 ? crownOf(o) * 1.4 : o.rank === 2 ? 4.5 : crownOf(o) + 3) * wide;
    for (const t of tops) {
      const cx = Math.floor((t.x + size) / reach), cz = Math.floor((t.z + size) / reach);
      let free = true;
      for (let q = cz - 1; free && q <= cz + 1; q++) for (let p = cx - 1; free && p <= cx + 1; p++) for (const o of grid.get(q * 100003 + p) ?? []) if (Math.hypot(o.x - t.x, o.z - t.z) < apart(o, t)) { free = false; break; }
      if (!free) continue;
      if (out.length >= max) { out.length = 0; break; }
      const key = cz * 100003 + cx, list = grid.get(key);
      if (list) list.push(t); else grid.set(key, [t]);
      out.push(t);
    }
    if (out.length || !tops.length) return out.map(({ rank, ...t }) => ({ ...t, crown: Math.min(9.5, crownOf(t) * (rank === 2 ? 1.2 : 1) * Math.min(wide, 2)) }));
  }
}

/** Voegt uit OpenStreetMap enkel toe wat buiten de Vlaamse gegevens ligt, zodat niets dubbel staat. */
export function addAbroad(d: OsmData, osm: OsmData): OsmData {
  const g = d.green;
  if (!g) return d;
  const out = (x: number, z: number) => Math.abs(x) <= g.size / 2 && Math.abs(z) <= g.size / 2 && classAt(g, x, z) === OUTSIDE;
  const centre = (r: [number, number][]): [number, number] => [r.reduce((s, p) => s + p[0], 0) / r.length, r.reduce((s, p) => s + p[1], 0) / r.length];
  const ways = osm.ways.flatMap((w) => {
    const parts: [number, number][][] = [];
    let open: [number, number][] | null = null;
    for (let i = 1; i < w.points.length; i++) {
      const a = w.points[i - 1], b = w.points[i];
      if (out((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)) { if (open) open.push(b); else parts.push((open = [a, b])); } else open = null;
    }
    return parts.map((points) => ({ ...w, points }));
  });
  return {
    ...d, abroad: true, buildings: [...d.buildings, ...osm.buildings.filter((b) => out(...centre(b.polygons[0][0])))], ways: [...d.ways, ...ways],
    areas: [...d.areas, ...osm.areas.map((a) => ({ ...a, polygons: a.polygons.filter((p) => p.length && out(...centre(p[0]))) })).filter((a) => a.polygons.length)], trees: [...d.trees, ...osm.trees.filter((p) => out(...p))],
  };
}
