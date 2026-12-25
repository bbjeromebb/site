import { BufferAttribute, BufferGeometry, CanvasTexture, Group, Mesh, MeshStandardMaterial, SRGBColorSpace } from 'three';
import type { Heightfield } from '../geo/heightfield';
import { castParts, sphereOf, type Part } from './parts';

/** Cellen per zijde van een blok driehoeken. */
const BLOCK = 16;

/** Terreinblok: bovenvlak met gedrapeerde kaart, zijwanden en bodem. */
export class Terrain {
  readonly group = new Group();
  readonly surface: Mesh<BufferGeometry, MeshStandardMaterial>;
  readonly block: Mesh<BufferGeometry, MeshStandardMaterial>;
  exaggeration = 1;
  private hf!: Heightfield;
  thickness = 10;
  private parts: Part[] = [];

  constructor() {
    this.surface = new Mesh(new BufferGeometry(), new MeshStandardMaterial({ roughness: 1, metalness: 0 }));
    this.block = new Mesh(new BufferGeometry(), new MeshStandardMaterial({ color: '#cfc6b6', roughness: 1, side: 2 }));
    this.surface.receiveShadow = this.surface.castShadow = true;
    this.block.receiveShadow = true;
    this.surface.name = 'terrein'; this.block.name = 'sokkel';
    this.group.add(this.surface, this.block);
    castParts(this.surface, () => this.parts);
  }
  get heightfield(): Heightfield { return this.hf; }

  /** Hoogte in de scène (laagste punt = 0). */
  y(x: number, z: number): number { return (this.hf.sample(x, z) - this.hf.min) * this.exaggeration; }

  update(hf: Heightfield, exaggeration: number): void {
    this.hf = hf; this.exaggeration = exaggeration;
    this.thickness = Math.max(4, hf.size * 0.02);
    const { n, size } = hf;
    const pos = new Float32Array(n * n * 3), uv = new Float32Array(n * n * 2), nor = new Float32Array(n * n * 3), step = size / (n - 1);
    for (let j = 0, k = 0; j < n; j++) for (let i = 0; i < n; i++, k++) {
      pos[k * 3] = (i / (n - 1) - 0.5) * size;
      pos[k * 3 + 1] = (hf.data[k] - hf.min) * exaggeration;
      pos[k * 3 + 2] = (j / (n - 1) - 0.5) * size;
      // Normaal uit de helling tussen de buurpunten.
      const w = i ? k - 1 : k, e = i < n - 1 ? k + 1 : k, u = j ? k - n : k, d = j < n - 1 ? k + n : k;
      const sx = ((hf.data[e] - hf.data[w]) * exaggeration) / ((e - w) * step), sz = ((hf.data[d] - hf.data[u]) * exaggeration) / (((d - u) / n) * step), l = Math.sqrt(sx * sx + sz * sz + 1);
      nor[k * 3] = -sx / l; nor[k * 3 + 1] = 1 / l; nor[k * 3 + 2] = -sz / l;
      uv[k * 2] = i / (n - 1); uv[k * 2 + 1] = 1 - j / (n - 1);
    }
    const idx = new Uint32Array((n - 1) * (n - 1) * 6);
    this.parts = [];
    let p = 0;
    // Per blok geordend, zodat de muis enkel de blokken onder de straal hoeft te testen.
    for (let bj = 0; bj < n - 1; bj += BLOCK) for (let bi = 0; bi < n - 1; bi += BLOCK) {
      const start = p, i1 = Math.min(n - 1, bi + BLOCK), j1 = Math.min(n - 1, bj + BLOCK);
      let low = Infinity, high = -Infinity;
      for (let j = bj; j <= j1; j++) for (let i = bi; i <= i1; i++) { const y = pos[(j * n + i) * 3 + 1]; if (y < low) low = y; if (y > high) high = y; }
      for (let j = bj; j < j1; j++) for (let i = bi; i < i1; i++) {
        const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
        idx[p++] = a; idx[p++] = c; idx[p++] = b; idx[p++] = b; idx[p++] = c; idx[p++] = d;
      }
      this.parts.push({ start, count: p - start, box: [pos[bi * 3], low, pos[bj * n * 3 + 2], pos[i1 * 3], high, pos[j1 * n * 3 + 2]] });
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(pos, 3));
    g.setAttribute('uv', new BufferAttribute(uv, 2));
    g.setIndex(new BufferAttribute(idx, 1));
    g.setAttribute('normal', new BufferAttribute(nor, 3)); g.boundingSphere = sphereOf(this.parts);
    this.surface.geometry.dispose();
    this.surface.geometry = g;

    // Zijwanden: rand tegenwijzerzin gezien van boven, plus een bodemvlak.
    const edge: number[] = [];
    for (let j = 0; j < n - 1; j++) edge.push(j * n);
    for (let i = 0; i < n - 1; i++) edge.push((n - 1) * n + i);
    for (let j = n - 1; j > 0; j--) edge.push(j * n + n - 1);
    for (let i = n - 1; i > 0; i--) edge.push(i);
    const side: number[] = [];
    const bottom = -this.thickness;
    const v = (k: number, low: boolean) => side.push(pos[k * 3], low ? bottom : pos[k * 3 + 1], pos[k * 3 + 2]);
    for (let e = 0; e < edge.length; e++) {
      const a = edge[e], b = edge[(e + 1) % edge.length];
      v(a, false); v(a, true); v(b, false); v(b, false); v(a, true); v(b, true);
      // Bodem als waaier vanuit het midden, zodat het blok waterdicht aansluit op de rand.
      side.push(0, bottom, 0); v(b, true); v(a, true);
    }
    const s = new BufferGeometry();
    s.setAttribute('position', new BufferAttribute(new Float32Array(side), 3));
    s.computeVertexNormals();
    this.block.geometry.dispose();
    this.block.geometry = s;
  }

  private readonly textures: (CanvasTexture | null)[] = [null, null];
  /** Beeld 0 is het gewone zicht, beeld 1 de rechterkant bij het vergelijken van twee periodes. */
  setTexture(canvas: HTMLCanvasElement, anisotropy: number, slot = 0): void {
    const old = this.textures[slot];
    if (old && old.image === canvas) { old.needsUpdate = true; return; }
    old?.dispose();
    const t = new CanvasTexture(canvas);
    t.colorSpace = SRGBColorSpace; t.anisotropy = anisotropy;
    this.textures[slot] = t;
    if (slot === 0) { this.surface.material.map = t; this.surface.material.needsUpdate = true; }
  }
  useTexture(slot: number): void { this.surface.material.map = this.textures[slot] ?? this.textures[0]; }
}
