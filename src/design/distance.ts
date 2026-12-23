import { pointInRing, type Ring } from '../data/osm';
import type { Geometry, Position } from '../services/types';

/** Vorm in meter: losse punten, lijnen en vlakken met gaten. */
export interface Shape { points: Ring; lines: Ring[]; polygons: Ring[][]; box: [number, number, number, number] }

export function shapeOf(parts: { points?: Ring; lines?: Ring[]; polygons?: Ring[][] }): Shape {
  const s = { points: parts.points ?? [], lines: parts.lines ?? [], polygons: parts.polygons ?? [] };
  const box: Shape['box'] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of [...s.points, ...s.lines.flat(), ...s.polygons.flat(2)]) { box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y); }
  return { ...s, box };
}
export function fromGeometry(g: Geometry, to: (lon: number, lat: number) => [number, number]): Shape {
  const points: Ring = [], lines: Ring[] = [], polygons: Ring[][] = [];
  const line = (l: Position[]): Ring => l.map((p) => to(p[0], p[1]));
  const visit = (q: Geometry): void => {
    if (q.type === 'Point') points.push(to(q.coordinates[0], q.coordinates[1]));
    else if (q.type === 'MultiPoint') points.push(...line(q.coordinates));
    else if (q.type === 'LineString') lines.push(line(q.coordinates));
    else if (q.type === 'MultiLineString') lines.push(...q.coordinates.map(line));
    else if (q.type === 'Polygon') polygons.push(q.coordinates.map(line));
    else if (q.type === 'MultiPolygon') polygons.push(...q.coordinates.map((p) => p.map(line)));
    else if (q.type === 'GeometryCollection') q.geometries.forEach(visit);
  };
  visit(g);
  return shapeOf({ points, lines, polygons });
}

const toSegment = (px: number, py: number, ax: number, ay: number, bx: number, by: number) => {
  const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
};
const side = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
type Segment = [number, number, number, number];
function between(p: Segment, q: Segment): number {
  const [a, b, c, d] = p, [e, f, g, h] = q;
  if (side(a, b, c, d, e, f) * side(a, b, c, d, g, h) < 0 && side(e, f, g, h, a, b) * side(e, f, g, h, c, d) < 0) return 0;
  return Math.min(toSegment(a, b, e, f, g, h), toSegment(c, d, e, f, g, h), toSegment(e, f, a, b, c, d), toSegment(g, h, a, b, c, d));
}
function segments(s: Shape): Segment[] {
  const out: Segment[] = s.points.map(([x, y]) => [x, y, x, y]);
  const run = (r: Ring, close: boolean) => { if (r.length === 1) out.push([...r[0], ...r[0]]); for (let i = close ? 0 : 1; i < r.length; i++) { const p = r[(i + r.length - 1) % r.length], q = r[i]; out.push([p[0], p[1], q[0], q[1]]); } };
  for (const l of s.lines) run(l, false);
  for (const p of s.polygons) for (const r of p) run(r, true);
  return out;
}
const inside = (s: Shape, x: number, y: number) => s.polygons.some((p) => pointInRing(x, y, p[0]) && !p.slice(1).some((h) => pointInRing(x, y, h)));
const gap = (a: readonly number[], b: readonly number[]) => Math.hypot(Math.max(0, a[0] - b[2], b[0] - a[2]), Math.max(0, a[1] - b[3], b[1] - a[3]));

/** Kortste afstand in vogelvlucht van elk doel tot de bronnen; Infinity als die groter is dan max. */
export function distances(sources: Shape[], targets: Shape[], max: number): number[] {
  const from = sources.map((s) => ({ s, segments: segments(s) }));
  return targets.map((t) => {
    let best = Infinity;
    const own = segments(t);
    if (!own.length) return best;
    for (const f of from) {
      if (gap(f.s.box, t.box) > Math.min(best, max)) continue;
      if (inside(f.s, own[0][0], own[0][1]) || (f.segments.length && inside(t, f.segments[0][0], f.segments[0][1]))) return 0;
      for (const p of f.segments) for (const q of own) { const d = between(p, q); if (d < best) { best = d; if (!d) return 0; } }
    }
    return best <= max ? best : Infinity;
  });
}
