import { ShapeUtils, Vector2 } from 'three';
import type { Ring } from '../data/osm';

export type Roof = 'flat' | 'gable' | 'hip' | 'shed';
export const ROOFS: [Roof, string][] = [['flat', 'Plat dak'], ['gable', 'Zadeldak'], ['hip', 'Schilddak'], ['shed', 'Lessenaarsdak']];

/** Een geschetst bouwvolume. Hoogtes in meter boven het maaiveld. */
export interface Volume {
  id: string; name: string; ring: [number, number][];
  floors: number; floorHeight: number; base: number;
  roof: Roof; roofHeight: number;
  /** Kwartslagen waarmee het dak gedraaid is. */
  turn: number;
  color: string; replace: boolean;
  /** Nummer van de zijde die als voorgevel geldt; zonder waarde de eerst getekende. */
  front?: number;
}
export const eaves = (v: Volume) => v.base + v.floors * v.floorHeight;
export const totalHeight = (v: Volume) => eaves(v) + (v.roof === 'flat' ? 0 : v.roofHeight);

export const signedArea = (r: Ring) => { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += r[j][0] * r[i][1] - r[i][0] * r[j][1]; return s / 2; };
export const centroid = (r: Ring): [number, number] => {
  const a = signedArea(r);
  if (Math.abs(a) < 1e-9) return [r.reduce((s, p) => s + p[0], 0) / r.length, r.reduce((s, p) => s + p[1], 0) / r.length];
  // Rond het eerste punt rekenen beperkt de afronding.
  const [ox, oy] = r[0]; let x = 0, y = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const f = (r[j][0] - ox) * (r[i][1] - oy) - (r[i][0] - ox) * (r[j][1] - oy); x += (r[j][0] + r[i][0] - 2 * ox) * f; y += (r[j][1] + r[i][1] - 2 * oy) * f; }
  return [ox + x / (6 * a), oy + y / (6 * a)];
};

/** Rechthoek uit een zijde en een derde punt dat de diepte bepaalt. */
export function rectangle(a: [number, number], b: [number, number], c: [number, number]): Ring {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1, nx = -dy / l, ny = dx / l;
  const d = (c[0] - b[0]) * nx + (c[1] - b[1]) * ny;
  return [a, b, [b[0] + nx * d, b[1] + ny * d], [a[0] + nx * d, a[1] + ny * d]];
}

/** Zijde die op haar plaats blijft als de breedte wijzigt, gezien met het gezicht naar de voorgevel. */
export type Hold = 'centre' | 'left' | 'right';
/** Assen van een grondvlak vanaf de voorgevel: `u` loopt naar rechts, `v` naar achter. Maten in meter. */
export interface Facade { o: [number, number]; u: [number, number]; v: [number, number]; left: number; right: number; near: number; far: number; width: number; depth: number }
export function facade(r: Ring, front = 0): Facade {
  const n = r.length;
  let i = front % n;
  for (let k = 0; k < n && Math.hypot(r[(i + 1) % n][0] - r[i][0], r[(i + 1) % n][1] - r[i][1]) < 1e-6; k++) i = (i + 1) % n;
  const o = r[i], q = r[(i + 1) % n], dx = q[0] - o[0], dz = q[1] - o[1], k = (signedArea(r) > 0 ? 1 : -1) / (Math.hypot(dx, dz) || 1);
  const v: [number, number] = [-dz * k, dx * k], u: [number, number] = [-v[1], v[0]];
  const s = r.map((p) => (p[0] - o[0]) * u[0] + (p[1] - o[1]) * u[1]), t = r.map((p) => (p[0] - o[0]) * v[0] + (p[1] - o[1]) * v[1]);
  const left = Math.min(...s), right = Math.max(...s), near = Math.min(...t), far = Math.max(...t);
  return { o, u, v, left, right, near, far, width: right - left, depth: far - near };
}
export const facadePoint = (f: Facade, s: number, t: number): [number, number] => [f.o[0] + f.u[0] * s + f.v[0] * t, f.o[1] + f.u[1] * s + f.v[1] * t];
/** Rekt een grondvlak in de breedte en de diepte. De voorgevel blijft op haar lijn, een vrije vorm behoudt haar verhoudingen. */
export function stretch(r: Ring, front: number | undefined, wide: number, deep: number, hold: Hold): Ring {
  const f = facade(r, front), c = hold === 'left' ? f.left : hold === 'right' ? f.right : (f.left + f.right) / 2;
  // Een getekende rechthoek is door de kaartprojectie tot 0,1 graad scheef. Hier krijgt ze zuivere hoeken, zodat breedte maal diepte klopt.
  const square = r.length === 4 && Math.abs(Math.abs(signedArea(r)) / (f.width * f.depth) - 1) < 0.005, snap = (v: number, a: number, b: number) => (!square ? v : Math.abs(v - a) < Math.abs(v - b) ? a : b);
  return r.map(([x, z]) => {
    const s = snap((x - f.o[0]) * f.u[0] + (z - f.o[1]) * f.u[1], f.left, f.right), t = snap((x - f.o[0]) * f.v[0] + (z - f.o[1]) * f.v[1], f.near, f.far);
    return facadePoint(f, c + (s - c) * wide, t * deep);
  });
}
/** Richting waarin het dak helt. */
function slopeOf(r: Ring, turn: number): [number, number] {
  const o = boundingRectangle(r), s = turn % 4 > 1 ? -1 : 1;
  return turn % 2 ? [o.ux * s, o.uz * s] : [-o.uz * s, o.ux * s];
}
/** Kwartslag die het dak dezelfde kant uit laat hellen, ook als de lange zijde van het grondvlak wisselt. */
export function keepTurn(before: Ring, turn: number, after: Ring): number {
  const [x, z] = slopeOf(before, turn), fit = (t: number) => { const [a, b] = slopeOf(after, t); return a * x + b * z; };
  return [0, 1, 2, 3].reduce((best, t) => (fit(t) > fit(best) + 1e-9 ? t : best), 0);
}

interface Plane { a: number; b: number; c: number }
const at = (p: Plane, x: number, z: number) => p.a * x + p.b * z + p.c;

/** Kleinste omhullende rechthoek: midden, lange as en afmetingen. */
export function boundingRectangle(r: Ring): { cx: number; cz: number; ux: number; uz: number; length: number; width: number } {
  let best = { cx: 0, cz: 0, ux: 1, uz: 0, length: Infinity, width: Infinity };
  r.forEach(([x, z], i) => {
    const [qx, qz] = r[(i + 1) % r.length], l = Math.hypot(qx - x, qz - z);
    if (l < 1e-6) return;
    const ux = (qx - x) / l, uz = (qz - z) / l;
    const u = r.map(([px, pz]) => px * ux + pz * uz), v = r.map(([px, pz]) => -px * uz + pz * ux);
    const u0 = Math.min(...u), u1 = Math.max(...u), v0 = Math.min(...v), v1 = Math.max(...v);
    if ((u1 - u0) * (v1 - v0) >= best.length * best.width - 1e-9) return;
    const mu = (u0 + u1) / 2, mv = (v0 + v1) / 2, centre = { cx: mu * ux - mv * uz, cz: mu * uz + mv * ux };
    best = u1 - u0 >= v1 - v0 ? { ...centre, ux, uz, length: u1 - u0, width: v1 - v0 } : { ...centre, ux: -uz, uz: ux, length: v1 - v0, width: u1 - u0 };
  });
  return best;
}

/** Het dak is overal het laagste van een reeks hellende vlakken. */
function roofPlanes(r: Ring, roof: Roof, turn: number): Plane[] {
  if (roof === 'flat') return [{ a: 0, b: 0, c: 0 }];
  const o = boundingRectangle(r);
  const side = (nx: number, nz: number, half: number): Plane => ({ a: nx, b: nz, c: half - nx * o.cx - nz * o.cz });
  const across = [-o.uz, o.ux] as const, along = [o.ux, o.uz] as const;
  if (roof === 'gable') { const [n, w] = turn % 2 ? [along, o.length] : [across, o.width]; return [side(n[0], n[1], w / 2), side(-n[0], -n[1], w / 2)]; }
  if (roof === 'shed') { const [n, w] = turn % 2 ? [along, o.length] : [across, o.width], s = turn % 4 > 1 ? -1 : 1; return [side(n[0] * s, n[1] * s, w / 2)]; }
  const ccw = signedArea(r) > 0;
  const edges = r.flatMap(([x, z], i): Plane[] => {
    const [qx, qz] = r[(i + 1) % r.length], l = Math.hypot(qx - x, qz - z);
    if (l < 1e-6) return [];
    const nx = (ccw ? -(qz - z) : qz - z) / l, nz = (ccw ? qx - x : -(qx - x)) / l;
    return [{ a: nx, b: nz, c: -nx * x - nz * z }];
  });
  // Bij een bol grondvlak vertrekt het schild van elke gevel; anders van de omhullende rechthoek.
  if (edges.every((e) => r.every(([x, z]) => at(e, x, z) > -1e-3))) return edges;
  return [side(along[0], along[1], o.length / 2), side(-along[0], -along[1], o.length / 2), side(across[0], across[1], o.width / 2), side(-across[0], -across[1], o.width / 2)];
}

type P3 = [number, number, number];
/** Houdt het deel van een veelhoek waar plane >= 0. */
function clip(poly: Ring, p: Plane): Ring {
  const out: Ring = [];
  poly.forEach((q, i) => {
    const prev = poly[(i + poly.length - 1) % poly.length], d = at(p, ...q), e = at(p, ...prev);
    if (d >= 0 !== e >= 0) { const k = e / (e - d); out.push([prev[0] + k * (q[0] - prev[0]), prev[1] + k * (q[1] - prev[1])]); }
    if (d >= 0) out.push(q);
  });
  return out;
}

export interface VolumeShape { positions: Float32Array; /** Vloerlijnen, als losse lijnstukken. */ lines: Float32Array }

/** Net van een volume rond zijn eigen oorsprong; y = 0 is het laagste maaiveld onder het grondvlak. */
export function buildVolume(ring: Ring, v: Pick<Volume, 'floors' | 'floorHeight' | 'base' | 'roof' | 'roofHeight' | 'turn'>): VolumeShape {
  // Met de klok mee in (x, z) is tegenwijzerzin gezien van boven.
  const r: Ring = signedArea(ring) > 0 ? [...ring].reverse() : ring;
  const planes = roofPlanes(r, v.roof, v.turn), top = v.base + v.floors * v.floorHeight, bottom = v.base > 0 ? v.base : -0.5;
  const f = (x: number, z: number) => Math.max(0, Math.min(...planes.map((p) => at(p, x, z))));
  const faces = ShapeUtils.triangulateShape(r.map(([x, z]) => new Vector2(x, -z)), []);
  const roof: Ring[] = [];
  for (const t of faces) planes.forEach((p, i) => {
    let piece: Ring = t.map((k) => r[k]);
    for (let j = 0; j < planes.length && piece.length; j++) if (j !== i) piece = clip(piece, { a: planes[j].a - p.a, b: planes[j].b - p.b, c: planes[j].c - p.c });
    if (piece.length > 2 && Math.abs(signedArea(piece)) > 1e-7) roof.push(piece);
  });
  const peak = Math.max(1e-6, ...roof.flat().map(([x, z]) => f(x, z)));
  const y = (x: number, z: number) => top + (v.roof === 'flat' ? 0 : (f(x, z) / peak) * v.roofHeight);
  const out: number[] = [];
  const up = (a: P3, b: P3, c: P3) => { const n = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]); out.push(...a, ...(n >= 0 ? [...b, ...c] : [...c, ...b])); };
  for (const piece of roof) { const q = piece.map(([x, z]): P3 => [x, y(x, z), z]); for (let i = 1; i + 1 < q.length; i++) up(q[0], q[i], q[i + 1]); }
  for (const t of faces) { const q = t.map((k): P3 => [r[k][0], bottom, r[k][1]]); const n = (q[1][2] - q[0][2]) * (q[2][0] - q[0][0]) - (q[1][0] - q[0][0]) * (q[2][2] - q[0][2]); out.push(...q[0], ...(n >= 0 ? [...q[2], ...q[1]] : [...q[1], ...q[2]])); }
  const lines: number[] = [];
  r.forEach(([x0, z0], i) => {
    const [x1, z1] = r[(i + 1) % r.length], point = (k: number): [number, number] => [x0 + k * (x1 - x0), z0 + k * (z1 - z0)];
    // De bovenrand van een gevel knikt waar twee dakvlakken elkaar snijden.
    const stops = [0, 1];
    for (let a = 0; a < planes.length; a++) for (let b = a + 1; b < planes.length; b++) {
      const d0 = at(planes[a], x0, z0) - at(planes[b], x0, z0), d1 = at(planes[a], x1, z1) - at(planes[b], x1, z1);
      if (d0 * d1 >= 0) continue;
      const k = d0 / (d0 - d1), q = point(k);
      if (Math.abs(at(planes[a], ...q) - Math.min(...planes.map((p) => at(p, ...q)))) < 1e-6) stops.push(k);
    }
    stops.sort((a, b) => a - b);
    for (let s = 0; s + 1 < stops.length; s++) {
      const [ax, az] = point(stops[s]), [bx, bz] = point(stops[s + 1]), ya = y(ax, az), yb = y(bx, bz);
      out.push(ax, bottom, az, bx, bottom, bz, bx, yb, bz, ax, bottom, az, bx, yb, bz, ax, ya, az);
      lines.push(ax, ya, az, bx, yb, bz);
    }
    for (let k = v.base > 0 ? 0 : 1; k <= v.floors; k++) lines.push(x0, v.base + k * v.floorHeight, z0, x1, v.base + k * v.floorHeight, z1);
    lines.push(x0, v.base, z0, x0, y(x0, z0), z0);
  });
  return { positions: new Float32Array(out), lines: new Float32Array(lines) };
}
