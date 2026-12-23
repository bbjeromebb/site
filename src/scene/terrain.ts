import { BufferAttribute, BufferGeometry, CanvasTexture, Group, Mesh, MeshStandardMaterial, SRGBColorSpace } from 'three';
import type { Heightfield } from '../geo/heightfield';

/** Terreinblok: bovenvlak met gedrapeerde kaart, zijwanden en bodem. */
export class Terrain {
  readonly group = new Group();
  readonly surface: Mesh<BufferGeometry, MeshStandardMaterial>;
  readonly block: Mesh<BufferGeometry, MeshStandardMaterial>;
  exaggeration = 1;
  private hf!: Heightfield;
  thickness = 10;

  constructor() {
    this.surface = new Mesh(new BufferGeometry(), new MeshStandardMaterial({ roughness: 1, metalness: 0 }));
    this.block = new Mesh(new BufferGeometry(), new MeshStandardMaterial({ color: '#cfc6b6', roughness: 1, side: 2 }));
    this.surface.receiveShadow = this.surface.castShadow = true;
    this.block.receiveShadow = true;
    this.surface.name = 'terrein'; this.block.name = 'sokkel';
    this.group.add(this.surface, this.block);
  }
  get heightfield(): Heightfield { return this.hf; }

  /** Hoogte in de scène (laagste punt = 0). */
  y(x: number, z: number): number { return (this.hf.sample(x, z) - this.hf.min) * this.exaggeration; }

  update(hf: Heightfield, exaggeration: number): void {
    this.hf = hf; this.exaggeration = exaggeration;
    this.thickness = Math.max(4, hf.size * 0.02);
    const { n, size } = hf;
    const pos = new Float32Array(n * n * 3), uv = new Float32Array(n * n * 2);
    for (let j = 0, k = 0; j < n; j++) for (let i = 0; i < n; i++, k++) {
      pos[k * 3] = (i / (n - 1) - 0.5) * size;
      pos[k * 3 + 1] = (hf.data[k] - hf.min) * exaggeration;
      pos[k * 3 + 2] = (j / (n - 1) - 0.5) * size;
      uv[k * 2] = i / (n - 1); uv[k * 2 + 1] = 1 - j / (n - 1);
    }
    const idx = new Uint32Array((n - 1) * (n - 1) * 6);
    for (let j = 0, p = 0; j < n - 1; j++) for (let i = 0; i < n - 1; i++) {
      const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
      idx.set([a, c, b, b, c, d], p); p += 6;
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(pos, 3));
    g.setAttribute('uv', new BufferAttribute(uv, 2));
    g.setIndex(new BufferAttribute(idx, 1));
    g.computeVertexNormals();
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
