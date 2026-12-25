import { BufferGeometry, Float32BufferAttribute, Group, Mesh, MeshStandardMaterial, Object3D, Vector3 } from 'three';
import type { Contour } from '../geo/contours';
import type { Frame } from '../geo/frame';
import type { Building } from '../data/osm';

export function download(data: Blob, name: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(data); a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

export async function toGlb(content: Object3D): Promise<Blob> {
  const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
  // Een vlakke tint bestaat niet in GLB: die netten gaan mee met losse driehoeken en hun eigen normalen.
  const swapped: [Mesh, BufferGeometry][] = [];
  content.traverseVisible((o) => {
    const m = o as Mesh;
    if (m.isMesh && m.geometry.index && (m.material as MeshStandardMaterial).flatShading) { swapped.push([m, m.geometry]); m.geometry = m.geometry.toNonIndexed(); m.geometry.computeVertexNormals(); }
  });
  let out: ArrayBuffer | object;
  try { out = await new GLTFExporter().parseAsync(content, { binary: true, onlyVisible: true, maxTextureSize: 4096 }); } finally { for (const [m, g] of swapped) { m.geometry.dispose(); m.geometry = g; } }
  return new Blob([out as ArrayBuffer], { type: 'model/gltf-binary' });
}

/** Kopie met enkel zichtbare driehoeken, geschaald en met Z omhoog. */
function flatten(content: Object3D, scale: number): Group {
  const out = new Group();
  content.updateMatrixWorld(true);
  const v = new Vector3();
  content.traverseVisible((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    const source = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
    const pos = source.getAttribute('position');
    const arr = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      arr[i * 3] = v.x * scale; arr[i * 3 + 1] = -v.z * scale; arr[i * 3 + 2] = v.y * scale;
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(arr, 3));
    g.computeVertexNormals();
    const m = new Mesh(g, new MeshStandardMaterial());
    m.name = mesh.name || mesh.parent?.parent?.name || 'object';
    out.add(m);
  });
  return out;
}

/** STL in millimeter op de gekozen kaartschaal, bv. 1:1000. */
export async function toStl(content: Object3D, ratio: number): Promise<Blob> {
  const { STLExporter } = await import('three/examples/jsm/exporters/STLExporter.js');
  const data = new STLExporter().parse(flatten(content, 1000 / ratio), { binary: true });
  return new Blob([data as unknown as BlobPart], { type: 'model/stl' });
}

/** OBJ in meter met Z omhoog, één object per onderdeel. Gedeelde punten blijven gedeeld, op millimeter afgerond. */
export function toObj(content: Object3D): Blob {
  const parts: string[] = ['# Terreinmodel, meter, Z omhoog\n'];
  let offset = 1;
  const v = new Vector3();
  content.updateMatrixWorld(true);
  content.traverseVisible((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    const pos = mesh.geometry.getAttribute('position'), idx = mesh.geometry.index;
    const seen = new Map<string, number>(), lines: string[] = [], faces: string[] = [];
    const map = new Uint32Array(pos.count);
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      const key = `${+v.x.toFixed(3)} ${+(-v.z).toFixed(3)} ${+v.y.toFixed(3)}`;
      let k = seen.get(key);
      if (k === undefined) { k = offset + seen.size; seen.set(key, k); lines.push(`v ${key}`); }
      map[i] = k;
    }
    const count = idx?.count ?? pos.count;
    for (let i = 0; i + 2 < count; i += 3) {
      const [a, b, c] = [i, i + 1, i + 2].map((q) => map[idx ? idx.getX(q) : q]);
      if (a !== b && b !== c && a !== c) faces.push(`f ${a} ${b} ${c}`);
    }
    if (!faces.length) return;
    offset += seen.size;
    const name = (mesh.name || mesh.parent?.parent?.name || 'object').replace(/\s+/g, '_');
    parts.push(`o ${name}\n${lines.join('\n')}\n${faces.join('\n')}\n`);
  });
  return new Blob(parts, { type: 'text/plain' });
}

export interface DxfInput { frame: Frame; crs: string; contours: Contour[]; buildings: { building: Building; base: number }[]; footprints: { name: string; ring: [number, number][]; base: number }[] }

/** DXF R12 met polylijnen op werkelijke coördinaten (standaard Lambert 72). */
export function toDxf({ frame, crs, contours, buildings, footprints }: DxfInput): string {
  const out: string[] = ['0', 'SECTION', '2', 'ENTITIES'];
  const polyline = (layer: string, pts: [number, number][], z: number, closed: boolean) => {
    out.push('0', 'POLYLINE', '8', layer, '66', '1', '70', closed ? '9' : '8', '10', '0', '20', '0', '30', '0');
    for (const [x, zz] of pts) {
      const [e, n] = frame.sceneToCrs(crs, x, zz);
      out.push('0', 'VERTEX', '8', layer, '70', '32', '10', e.toFixed(3), '20', n.toFixed(3), '30', z.toFixed(3));
    }
    out.push('0', 'SEQEND', '8', layer);
  };
  const h = frame.half;
  polyline('GEBIED', [[-h, -h], [h, -h], [h, h], [-h, h]], 0, true);
  for (const c of contours) for (const l of c.lines) polyline(c.major ? 'HOOGTELIJN_HOOFD' : 'HOOGTELIJN', l, c.elevation, false);
  for (const { building, base } of buildings) for (const rings of building.polygons) for (const r of rings) polyline('GEBOUW', r, base, true);
  for (const f of footprints) polyline('EIGEN_GEBOUW', f.ring, f.base, true);
  out.push('0', 'ENDSEC', '0', 'EOF', '');
  return out.join('\r\n');
}
