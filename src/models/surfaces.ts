import { Color, MeshStandardMaterial, ShapeUtils, Vector2 } from 'three';
import type { Piece } from './types';

/** Verzamelt 3D-vlakken (met gaten) per kleur en trianguleert ze. */
export class SurfaceCollector {
  private readonly buckets = new Map<string, number[]>();
  skipped = 0;

  add(rings: number[][][], color: string): void {
    const clean = rings.map((r) => {
      const last = r[r.length - 1];
      const closed = r.length > 1 && r[0].every((v, i) => v === last[i]);
      return closed ? r.slice(0, -1) : r;
    }).filter((r) => r.length >= 3);
    if (!clean.length) { this.skipped++; return; }
    // Newell-normaal: robuust voor licht gebogen of concave vlakken.
    const outer = clean[0], o = outer[0];
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < outer.length; i++) {
      const a = outer[i], b = outer[(i + 1) % outer.length];
      nx += (a[1] - b[1]) * (a[2] + b[2] - 2 * o[2]);
      ny += (a[2] - b[2]) * (a[0] + b[0] - 2 * o[0]);
      nz += (a[0] - b[0]) * (a[1] + b[1] - 2 * o[1]);
    }
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-9) { this.skipped++; return; }
    nx /= len; ny /= len; nz /= len;
    const ref = Math.abs(nz) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    let ux = ref[1] * nz - ref[2] * ny, uy = ref[2] * nx - ref[0] * nz, uz = ref[0] * ny - ref[1] * nx;
    const ul = Math.hypot(ux, uy, uz); ux /= ul; uy /= ul; uz /= ul;
    const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux;
    const project = (p: number[]) => new Vector2((p[0] - o[0]) * ux + (p[1] - o[1]) * uy + (p[2] - o[2]) * uz, (p[0] - o[0]) * vx + (p[1] - o[1]) * vy + (p[2] - o[2]) * vz);
    const flat = clean.map((r) => r.map(project));
    const points = clean.flat();
    const plane = flat.flat();
    const out = this.buckets.get(color) ?? [];
    this.buckets.set(color, out);
    for (const [a, b, c] of ShapeUtils.triangulateShape(flat[0], flat.slice(1))) {
      const A = plane[a], B = plane[b], C = plane[c];
      const ccw = (B.x - A.x) * (C.y - A.y) - (B.y - A.y) * (C.x - A.x) >= 0;
      for (const k of ccw ? [a, b, c] : [a, c, b]) out.push(points[k][0], points[k][1], points[k][2]);
    }
  }

  pieces(): Piece[] {
    return [...this.buckets].filter(([, p]) => p.length).map(([color, positions]) => ({
      positions, material: new MeshStandardMaterial({ color: new Color(color), roughness: 0.9, side: 2 }),
    }));
  }
}

export const SURFACE_COLORS: Record<string, string> = {
  RoofSurface: '#b5654a', WallSurface: '#e8e2d6', GroundSurface: '#a8a29a', Window: '#8fb3c7', Door: '#8a6b4f',
};
export const surfaceColor = (type?: string) => SURFACE_COLORS[type ?? ''] ?? '#ddd6c8';
