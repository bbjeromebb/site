import { ShapeUtils, Vector2 } from 'three';

export type Point = [number, number];
/** Buitenring gevolgd door gaten, in meter (Lambert 72), zonder herhaald eindpunt. */
export type Polygon = Point[][];
export interface Box { minX: number; minY: number; maxX: number; maxY: number }

export const openRing = (r: ArrayLike<number>[]): Point[] => {
  const pts = r.map((p): Point => [p[0], p[1]]);
  const [a, b] = [pts[0], pts[pts.length - 1]];
  return pts.length > 1 && a[0] === b[0] && a[1] === b[1] ? pts.slice(0, -1) : pts;
};
const signed = (r: Point[]) => { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += r[j][0] * r[i][1] - r[i][0] * r[j][1]; return s / 2; };
export const polygonArea = (p: Polygon) => p.reduce((t, r, i) => t + (i ? -1 : 1) * Math.abs(signed(r)), 0);
export function boxOf(points: Point[]): Box {
  const b: Box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const [x, y] of points) { b.minX = Math.min(b.minX, x); b.maxX = Math.max(b.maxX, x); b.minY = Math.min(b.minY, y); b.maxY = Math.max(b.maxY, y); }
  return b;
}
const apart = (a: Box, b: Box) => a.maxX < b.minX || b.maxX < a.minX || a.maxY < b.minY || b.maxY < a.minY;

export function contains(p: Polygon, x: number, y: number): boolean {
  let inside = false;
  for (const r of p) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Snijden twee niet-aangrenzende zijden van de ring elkaar? */
export function selfIntersects(r: Point[]): boolean {
  const side = (a: Point, b: Point, c: Point) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  const n = r.length;
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
    if (i === 0 && j === n - 1) continue;
    const [a, b, c, d] = [r[i], r[i + 1], r[j], r[(j + 1) % n]];
    if (side(a, b, c) !== side(a, b, d) && side(c, d, a) !== side(c, d, b)) return true;
  }
  return false;
}

/** Knipt een ring bij op een driehoek (tegenwijzerzin). De oppervlakte klopt ook voor holle ringen. */
function clipToTriangle(ring: Point[], t: Point[]): Point[] {
  let out = ring;
  for (let e = 0; e < 3 && out.length; e++) {
    const a = t[e], b = t[(e + 1) % 3], input = out;
    const dist = (p: Point) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    out = [];
    let prev = input[input.length - 1], dp = dist(prev);
    for (const cur of input) {
      const dc = dist(cur);
      if (dc >= 0 !== dp >= 0) { const k = dp / (dp - dc); out.push([prev[0] + k * (cur[0] - prev[0]), prev[1] + k * (cur[1] - prev[1])]); }
      if (dc >= 0) out.push(cur);
      prev = cur; dp = dc;
    }
  }
  return out;
}

/** Onderzoeksgebied dat exacte overlappende oppervlaktes met kaartvlakken berekent. */
export class StudyArea {
  readonly area: number;
  readonly box: Box;
  private readonly triangles: { points: Point[]; box: Box }[] = [];
  /** Rekenen rond een lokale oorsprong houdt de afronding klein. */
  private readonly origin: Point;

  constructor(readonly polygons: Polygon[]) {
    this.area = polygons.reduce((t, p) => t + polygonArea(p), 0);
    this.box = boxOf(polygons.flatMap((p) => p[0]));
    this.origin = [this.box.minX, this.box.minY];
    for (const p of polygons) {
      const rings = p.map((r) => this.local(r));
      const v = rings.map((r) => r.map(([x, y]) => new Vector2(x, y)));
      const all = rings.flat();
      for (const face of ShapeUtils.triangulateShape(v[0], v.slice(1))) {
        const points = face.map((i) => all[i]);
        const s = signed(points);
        if (Math.abs(s) < 1e-9) continue;
        if (s < 0) points.reverse();
        this.triangles.push({ points, box: boxOf(points) });
      }
    }
  }
  private local(r: Point[]): Point[] { return r.map(([x, y]) => [x - this.origin[0], y - this.origin[1]]); }

  overlap(p: Polygon): number {
    if (!p[0]?.length || apart(boxOf(p[0]), this.box)) return 0;
    let total = 0;
    p.forEach((ring, i) => {
      const r = this.local(ring), box = boxOf(r);
      let a = 0;
      for (const t of this.triangles) if (!apart(box, t.box)) a += Math.abs(signed(clipToTriangle(r, t.points)));
      total += i ? -a : a;
    });
    return Math.max(0, total);
  }
  contains(x: number, y: number): boolean { return this.polygons.some((p) => contains(p, x, y)); }
}
