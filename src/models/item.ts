import { Box3, BufferAttribute, BufferGeometry, Group, Material, Mesh, MeshStandardMaterial, Vector3 } from 'three';
import { guessCrs, isKnownCrs } from '../geo/frame';
import type { GeoReference, RawModel, UpAxis } from './types';

let counter = 0;

/**
 * Een opgeladen gebouw. `object` draagt positie en draaiing in de scène, de binnenste groep schaal en asrichting.
 * De oorsprong ligt in het midden van het grondvlak, zodat draaien en plaatsen voorspelbaar zijn.
 */
export class ModelItem {
  readonly id = `m${++counter}`;
  readonly object = new Group();
  readonly name: string;
  readonly format: string;
  readonly warnings: string[];
  readonly georef: GeoReference | null;
  readonly triangles: number;
  scale: number;
  up: UpAxis;
  offset = 0;
  placement: 'ground' | 'absolute' = 'ground';
  white = false;
  replaceBelow = true;
  /** Aangevinkt in de lijst. Of het model ook zichtbaar is, hangt af van de variant. */
  shown = true;
  /** Variant waarbij het model hoort; leeg voor elke toestand. */
  variant = '';
  private readonly inner = new Group();
  private readonly originals = new Map<Mesh, Material | Material[]>();
  private readonly whiteMaterial = new MeshStandardMaterial({ color: '#f4f1ea', roughness: 0.95, side: 2 });

  constructor(raw: RawModel) {
    this.name = raw.name; this.format = raw.format; this.warnings = [...raw.warnings];
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const p of raw.pieces) for (let i = 0; i < p.positions.length; i++) {
      const k = i % 3, v = p.positions[i];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
    if (!Number.isFinite(min[0])) throw new Error('Het model bevat ongeldige coördinaten.');
    const center = min.map((v, k) => (v + max[k]) / 2);
    this.up = raw.up; this.scale = raw.unitScale;
    this.georef = this.detect(raw, min, center);
    const largest = Math.max(...max.map((v, k) => v - min[k])) * raw.unitScale;
    if (!this.georef && largest > 1500) {
      this.scale = raw.unitScale * 0.001;
      this.warnings.push('Afmetingen wijzen op millimeter; schaal aangepast naar 0,001.');
    }

    let triangles = 0;
    for (const piece of raw.pieces) {
      const n = piece.positions.length;
      const positions = new Float32Array(n);
      for (let i = 0; i < n; i++) positions[i] = piece.positions[i] - center[i % 3];
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(positions, 3));
      if (piece.uvs) g.setAttribute('uv', new BufferAttribute(Float32Array.from(piece.uvs), 2));
      if (piece.colors) g.setAttribute('color', new BufferAttribute(Float32Array.from(piece.colors), 3));
      if (piece.indices) g.setIndex(new BufferAttribute(Uint32Array.from(piece.indices), 1));
      if (piece.normals) g.setAttribute('normal', new BufferAttribute(Float32Array.from(piece.normals), 3)); else g.computeVertexNormals();
      for (const gr of piece.groups ?? []) g.addGroup(gr.start, gr.count, gr.materialIndex);
      const mesh = new Mesh(g, piece.material);
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.userData.modelId = this.id;
      this.originals.set(mesh, piece.material);
      this.inner.add(mesh);
      triangles += (g.index?.count ?? n / 3) / 3;
    }
    this.triangles = Math.round(triangles);
    this.object.add(this.inner);
    this.object.name = this.name;
    this.refresh();
  }

  private detect(raw: RawModel, min: number[], center: number[]): GeoReference | null {
    const map = raw.mapConversion;
    // Naar oost, noord, hoogte in bronassen.
    const [e, n, base] = this.up === 'y' ? [center[0], -center[2], min[1]] : [center[0], center[1], min[2]];
    if (map && (map.e || map.n)) {
      const c = Math.cos(map.angle), s = Math.sin(map.angle);
      const x = map.e + e * c - n * s, y = map.n + e * s + n * c;
      const crs = map.crs && isKnownCrs(map.crs) ? map.crs : guessCrs(x, y);
      if (crs) return { crs, x, y, base: base + map.h, rotation: map.angle, guessed: crs !== map.crs };
    }
    if (raw.crs && isKnownCrs(raw.crs)) return { crs: raw.crs, x: e, y: n, base, rotation: 0, guessed: false };
    const guess = guessCrs(e, n);
    if (guess) return { crs: guess, x: e, y: n, base, rotation: 0, guessed: true };
    // OBJ-bestanden uit GIS-software staan vaak met Z omhoog.
    if (this.up === 'y' && guessCrs(center[0], center[1])) {
      this.up = 'z';
      return { crs: guessCrs(center[0], center[1])!, x: center[0], y: center[1], base: min[2], rotation: 0, guessed: true };
    }
    return null;
  }

  /** Past schaal, asrichting en materiaal toe en zet het laagste punt op nul. */
  refresh(): void {
    this.inner.position.set(0, 0, 0);
    this.inner.scale.setScalar(this.scale);
    this.inner.rotation.set(this.up === 'z' ? -Math.PI / 2 : 0, 0, 0);
    this.inner.updateMatrixWorld(true);
    const local = new Box3();
    this.inner.updateMatrix();
    for (const c of this.inner.children as Mesh[]) {
      c.geometry.computeBoundingBox();
      local.union(c.geometry.boundingBox!.clone().applyMatrix4(this.inner.matrix));
    }
    this.inner.position.y = -local.min.y;
    this.size.copy(local.getSize(new Vector3()));
    for (const [mesh, material] of this.originals) mesh.material = this.white ? this.whiteMaterial : material;
    this.object.updateMatrixWorld(true);
  }
  readonly size = new Vector3();

  get meshes(): Mesh[] { return this.inner.children as Mesh[]; }

  /** Grondvlak als vier hoekpunten in de scène. */
  footprint(): [number, number][] {
    const hx = this.size.x / 2, hz = this.size.z / 2;
    this.object.updateMatrixWorld(true);
    return [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]].map(([x, z]) => {
      const v = new Vector3(x, 0, z).applyMatrix4(this.object.matrixWorld);
      return [v.x, v.z];
    });
  }
  dispose(): void {
    for (const [mesh, material] of this.originals) {
      mesh.geometry.dispose();
      for (const m of ([] as Material[]).concat(material)) m.dispose();
    }
    this.whiteMaterial.dispose();
  }
}
