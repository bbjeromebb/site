import { BufferAttribute, BufferGeometry, Color, IcosahedronGeometry, Mesh, MeshStandardMaterial, CylinderGeometry } from 'three';
import { pointInRing, type OsmData } from '../data/osm';
import { castParts, sphereOf, type Part } from './parts';

export const MAX = 6000;
/** Vaste toevalsreeks, zodat bomen bij elke opbouw op dezelfde plaats staan. */
export function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export interface Tree { x: number; z: number; height: number; mapped: boolean; /** Hoogte gemeten uit lidar. */ measured?: boolean; /** Straal van de kruin, in meter. */ crown?: number }

export function plantTrees(osm: OsmData, half: number): Tree[] {
  const r = random(7);
  const out: Tree[] = osm.trees.slice(0, MAX).map(([x, z]) => ({ x, z, height: 7 + r() * 5, mapped: true }));
  const woods = osm.areas.filter((a) => a.kind === 'forest').flatMap((a) => a.polygons);
  let area = 0;
  const boxes = woods.map((rings) => {
    const xs = rings[0].map((p) => p[0]), zs = rings[0].map((p) => p[1]);
    const b = { x0: Math.max(-half, Math.min(...xs)), x1: Math.min(half, Math.max(...xs)), z0: Math.max(-half, Math.min(...zs)), z1: Math.min(half, Math.max(...zs)) };
    area += Math.max(0, b.x1 - b.x0) * Math.max(0, b.z1 - b.z0);
    return b;
  });
  const spacing = Math.max(7, Math.sqrt(area / Math.max(1, MAX - out.length)));
  woods.forEach((rings, i) => {
    const b = boxes[i];
    for (let x = b.x0; x < b.x1; x += spacing) for (let z = b.z0; z < b.z1; z += spacing) {
      const px = x + r() * spacing, pz = z + r() * spacing;
      if (Math.abs(px) > half || Math.abs(pz) > half || out.length >= MAX) continue;
      if (pointInRing(px, pz, rings[0]) && !rings.slice(1).some((h) => pointInRing(px, pz, h))) out.push({ x: px, z: pz, height: 11 + r() * 8, mapped: false });
    }
  });
  return out;
}

/** Een boom heeft geen nummer in de bron: zijn plaats is zijn naam, op een decimeter na. */
export const treeId = (lon: number, lat: number): string => `boom/${lon.toFixed(6)},${lat.toFixed(6)}`;
export const isTree = (id: string): boolean => id.startsWith('boom/');
/**
 * Zoekt de bomen die bij de namen horen. Een ander kader verschuift het raster en dus de bomen soms wat;
 * daarom telt de dichtste boom binnen twee meter.
 */
export function treesAt(trees: Tree[], ids: Iterable<string>, toScene: (lon: number, lat: number) => [number, number]): Set<Tree> {
  const out = new Set<Tree>();
  for (const id of ids) {
    const m = /^boom\/(-?[\d.]+),(-?[\d.]+)$/.exec(id);
    if (!m) continue;
    const [x, z] = toScene(+m[1], +m[2]);
    let best: Tree | null = null, near = 2;
    for (const t of trees) {
      if (Math.abs(t.x - x) > near || Math.abs(t.z - z) > near) continue;
      const d = Math.hypot(t.x - x, t.z - z);
      if (d < near) { near = d; best = t; }
    }
    if (best) out.add(best);
  }
  return out;
}

/** Net van een boom met gedeelde hoekpunten: de kruin als bol met straal 1 en de stam. De vlakke tint komt uit het materiaal. */
function shape(g: BufferGeometry): { points: number[]; faces: number[] } {
  const pos = g.getAttribute('position'), idx = g.index, points: number[] = [], faces: number[] = [], seen = new Map<string, number>();
  for (let i = 0; i < (idx?.count ?? pos.count); i++) {
    const k = idx ? idx.getX(i) : i, p = [pos.getX(k), pos.getY(k), pos.getZ(k)], key = p.map((v) => v.toFixed(5)).join();
    let n = seen.get(key);
    if (n === undefined) { n = seen.size; seen.set(key, n); points.push(...p); }
    faces.push(n);
  }
  return { points, faces };
}
const crown = shape(new IcosahedronGeometry(1, 1)), trunk = shape(new CylinderGeometry(0.02, 0.03, 0.4, 5, 1, true));
const TOP = crown.points.length / 3, POINTS = TOP + trunk.points.length / 3, FACES = [...crown.faces, ...trunk.faces.map((k) => k + TOP)];
const wood = new Color('#8b7560'), marked = new Color('#e4572e');

export class TreeMesh {
  private shown: Tree[] = [];
  private parts: Part[] = [];
  private leaf = new Color();
  private chosen = -1;
  readonly mesh = new Mesh(new BufferGeometry(), new MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: true }));
  constructor() { this.mesh.name = 'bomen'; this.mesh.castShadow = this.mesh.receiveShadow = true; castParts(this.mesh, () => this.parts); }

  /** De boom achter een driehoek van het geheel. */
  find(face: number): Tree | null { return this.shown[Math.floor((face * 3) / FACES.length)] ?? null; }
  /** Kleurt de gekozen boom; de rest van het net blijft zoals het is. */
  select(tree: Tree | null): void {
    const i = tree ? this.shown.indexOf(tree) : -1, col = this.mesh.geometry.getAttribute('color') as BufferAttribute | undefined;
    if (i === this.chosen || !col) return;
    for (const k of [this.chosen, i]) if (k >= 0) { this.tint(col.array as Float32Array, k, k === i); col.addUpdateRange(k * POINTS * 3, TOP * 3); }
    col.needsUpdate = true; this.chosen = i;
  }
  private tint(col: Float32Array, i: number, on: boolean): void {
    const c = on ? marked : this.leaf, shade = on ? 1 : 0.88 + ((i * 37) % 25) / 100;
    for (let p = i * POINTS * 3, end = p + TOP * 3; p < end; p += 3) { col[p] = c.r * shade; col[p + 1] = c.g * shade; col[p + 2] = c.b * shade; }
  }
  update(trees: Tree[], y: (x: number, z: number) => number, color: string, selected: Tree | null = null): void {
    this.shown = trees; this.leaf.set(color); this.chosen = selected ? trees.indexOf(selected) : -1;
    const size = trees.length * POINTS * 3, pos = new Float32Array(size), nor = new Float32Array(size), col = new Float32Array(size), idx = new Uint32Array(trees.length * FACES.length);
    let p = 0, q = 0;
    this.parts = trees.map((t, i) => {
      const g = y(t.x, t.z), w = t.crown ?? t.height * 0.27, h = t.height * 0.36, first = i * POINTS;
      this.tint(col, i, i === this.chosen);
      for (let k = 0; k < crown.points.length; k += 3, p += 3) {
        const [a, b, c] = [crown.points[k], crown.points[k + 1], crown.points[k + 2]];
        pos[p] = t.x + a * w; pos[p + 1] = g + t.height * 0.64 + b * h; pos[p + 2] = t.z + c * w;
        const l = Math.hypot(a / w, b / h, c / w); nor[p] = a / w / l; nor[p + 1] = b / h / l; nor[p + 2] = c / w / l;
      }
      for (let k = 0; k < trunk.points.length; k += 3, p += 3) {
        const [a, b, c] = [trunk.points[k], trunk.points[k + 1], trunk.points[k + 2]], l = Math.hypot(a, c);
        pos[p] = t.x + a * t.height; pos[p + 1] = g + (b + 0.18) * t.height; pos[p + 2] = t.z + c * t.height;
        nor[p] = a / l; nor[p + 2] = c / l;
        col[p] = wood.r; col[p + 1] = wood.g; col[p + 2] = wood.b;
      }
      const start = q, r = Math.max(w, t.height * 0.03);
      for (const f of FACES) idx[q++] = first + f;
      return { start, count: FACES.length, box: [t.x - r, g - t.height * 0.02, t.z - r, t.x + r, g + t.height, t.z + r] };
    });
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(pos, 3)); g.setAttribute('normal', new BufferAttribute(nor, 3)); g.setAttribute('color', new BufferAttribute(col, 3));
    g.setIndex(new BufferAttribute(idx, 1)); g.boundingSphere = sphereOf(this.parts);
    this.mesh.geometry.dispose(); this.mesh.geometry = g;
    this.mesh.visible = trees.length > 0;
  }
}
