import { BufferAttribute, BufferGeometry, Color, Mesh, MeshStandardMaterial, ShapeUtils, Vector2 } from 'three';
import { pointInRing, type Building, type Ring } from '../data/osm';
import { castParts, sphereOf, type Part } from './parts';

export interface BuildingRange extends Part { building: Building; base: number }
const highlight = new Color('#e4572e');

/** Eén samengevoegd net voor alle gebouwen; het bereik per gebouw blijft gekend voor selectie. */
export class BuildingMesh {
  readonly mesh = new Mesh(new BufferGeometry(), new MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }));
  ranges: BuildingRange[] = [];
  private chosen: string | null = null;
  private base = new Color();
  private tints?: Map<string, string>;

  constructor(name: string) {
    this.mesh.name = name;
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    castParts(this.mesh, () => this.ranges);
  }
  private colorOf(id: string, on: boolean): Color {
    if (on) return highlight;
    const tint = this.tints?.get(id);
    return tint ? this.base.clone().lerp(new Color(tint), 0.6) : this.base;
  }
  /** Kleurt het gekozen gebouw; de rest van het net blijft zoals het is. */
  select(id: string | null): void {
    const col = this.mesh.geometry.getAttribute('color') as BufferAttribute | undefined;
    if (id === this.chosen || !col) return;
    for (const r of this.ranges) if (r.building.id === id || r.building.id === this.chosen) {
      const c = this.colorOf(r.building.id, r.building.id === id);
      for (let i = r.start; i < r.start + r.count; i++) col.setXYZ(i, c.r, c.g, c.b);
      col.addUpdateRange(r.start * 3, r.count * 3); col.needsUpdate = true;
    }
    this.chosen = id;
  }

  update(buildings: Building[], groundY: (x: number, z: number) => number, absoluteY: (elevation: number) => number, color: string, selected: string | null, tints?: Map<string, string>): void {
    const pos: number[] = [], col: number[] = [];
    this.base.set(color); this.tints = tints; this.chosen = selected;
    this.ranges = [];
    for (const b of buildings) {
      const start = pos.length / 3;
      let low = Infinity;
      for (const [outer] of b.polygons) for (const [x, z] of outer) low = Math.min(low, groundY(x, z));
      if (!Number.isFinite(low)) continue;
      const y0 = low + b.minHeight;
      const y1 = b.absoluteTop !== undefined ? Math.max(y0 + 0.5, absoluteY(b.absoluteTop)) : low + b.height;
      for (const rings of b.polygons) extrude(rings, b.minHeight > 0 ? y0 : y0 - 0.5, y1, pos, b.minHeight > 0);
      const c = this.colorOf(b.id, b.id === selected), box: Part['box'] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (let i = start * 3; i < pos.length; i += 3) {
        col.push(c.r, c.g, c.b);
        for (let k = 0; k < 3; k++) { const v = pos[i + k]; if (v < box[k]) box[k] = v; if (v > box[k + 3]) box[k + 3] = v; }
      }
      if (pos.length / 3 > start) this.ranges.push({ building: b, start, count: pos.length / 3 - start, base: low, box });
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(col), 3));
    g.computeVertexNormals(); g.boundingSphere = sphereOf(this.ranges);
    this.mesh.geometry.dispose();
    this.mesh.geometry = g;
    this.mesh.visible = pos.length > 0;
  }

  find(faceIndex: number): BuildingRange | undefined {
    const v = faceIndex * 3;
    let lo = 0, hi = this.ranges.length - 1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1, r = this.ranges[m];
      if (v < r.start) hi = m - 1; else if (v >= r.start + r.count) lo = m + 1; else return r;
    }
    return undefined;
  }
  dispose(): void { this.mesh.geometry.dispose(); this.mesh.material.dispose(); }
}

function extrude(rings: Ring[], y0: number, y1: number, out: number[], bottom: boolean): void {
  const shape = rings.map((r) => r.map(([x, z]) => new Vector2(x, -z)));
  shape.forEach((r, i) => { if (ShapeUtils.isClockWise(r) !== i > 0) r.reverse(); });
  const all = shape.flat();
  for (const [a, b, c] of ShapeUtils.triangulateShape(shape[0], shape.slice(1))) {
    const A = all[a], B = all[b], C = all[c];
    const ccw = (B.x - A.x) * (C.y - A.y) - (B.y - A.y) * (C.x - A.x) >= 0;
    const [P, Q, S] = ccw ? [A, B, C] : [A, C, B];
    out.push(P.x, y1, -P.y, Q.x, y1, -Q.y, S.x, y1, -S.y);
    if (bottom) out.push(P.x, y0, -P.y, S.x, y0, -S.y, Q.x, y0, -Q.y);
  }
  for (const r of shape) for (let i = 0; i < r.length; i++) {
    const p = r[i], q = r[(i + 1) % r.length];
    out.push(p.x, y0, -p.y, q.x, y0, -q.y, q.x, y1, -q.y, p.x, y0, -p.y, q.x, y1, -q.y, p.x, y1, -p.y);
  }
}

/** Gebouwen waarvan het midden binnen een contour valt, of die het midden van de contour omvatten. */
export function buildingsUnder(buildings: Building[], footprint: Ring): Set<string> {
  const mid = (r: Ring): [number, number] => [r.reduce((s, p) => s + p[0], 0) / r.length, r.reduce((s, p) => s + p[1], 0) / r.length];
  const [mx, mz] = mid(footprint);
  const hit = new Set<string>();
  for (const b of buildings) if (b.polygons.some(([o]) => { const [x, z] = mid(o); return pointInRing(x, z, footprint) || pointInRing(mx, mz, o); })) hit.add(b.id);
  return hit;
}
