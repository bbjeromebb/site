import { BufferAttribute, BufferGeometry, Color, IcosahedronGeometry, Mesh, MeshStandardMaterial, CylinderGeometry } from 'three';
import { pointInRing, type OsmData } from '../data/osm';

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

const crown = new IcosahedronGeometry(1, 1).getAttribute('position').array;
const trunk = new CylinderGeometry(0.02, 0.03, 0.4, 5, 1, true).toNonIndexed().getAttribute('position').array;

export class TreeMesh {
  readonly mesh = new Mesh(new BufferGeometry(), new MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: true }));
  constructor() { this.mesh.name = 'bomen'; this.mesh.castShadow = this.mesh.receiveShadow = true; }

  update(trees: Tree[], y: (x: number, z: number) => number, color: string): void {
    const per = (crown.length + trunk.length) / 3;
    const pos = new Float32Array(trees.length * per * 3), col = new Float32Array(pos.length);
    const leaf = new Color(color), wood = new Color('#8b7560'), c = new Color();
    let p = 0;
    trees.forEach((t, i) => {
      const g = y(t.x, t.z), w = t.crown ?? t.height * 0.27, shade = 0.88 + ((i * 37) % 25) / 100;
      c.copy(leaf).multiplyScalar(shade);
      for (let k = 0; k < crown.length; k += 3, p += 3) {
        pos[p] = t.x + crown[k] * w; pos[p + 1] = g + t.height * 0.64 + crown[k + 1] * t.height * 0.36; pos[p + 2] = t.z + crown[k + 2] * w;
        col[p] = c.r; col[p + 1] = c.g; col[p + 2] = c.b;
      }
      for (let k = 0; k < trunk.length; k += 3, p += 3) {
        pos[p] = t.x + trunk[k] * t.height; pos[p + 1] = g + (trunk[k + 1] + 0.18) * t.height; pos[p + 2] = t.z + trunk[k + 2] * t.height;
        col[p] = wood.r; col[p + 1] = wood.g; col[p + 2] = wood.b;
      }
    });
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(pos, 3));
    g.setAttribute('color', new BufferAttribute(col, 3));
    g.computeVertexNormals();
    this.mesh.geometry.dispose(); this.mesh.geometry = g;
    this.mesh.visible = trees.length > 0;
  }
}
