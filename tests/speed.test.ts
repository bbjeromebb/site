import { Group, Mesh, Raycaster, Vector3, type BufferGeometry, type Intersection } from 'three';
import { describe, expect, it } from 'vitest';
import { crossings, inRow, pointInRing, type Building, type Ring } from '../src/data/osm';
import { toGlb, toStl } from '../src/export/export';
import { Heightfield } from '../src/geo/heightfield';
import { BuildingMesh } from '../src/scene/buildings';
import { Terrain } from '../src/scene/terrain';
import { random, TreeMesh, type Tree } from '../src/scene/trees';

const r = random(3), size = 200, n = 61, between = (a: number, b: number) => a + r() * (b - a);
/** Alle driehoeken aflopen, zoals three.js dat zelf doet. */
const brute = (m: Mesh<BufferGeometry>, ray: Raycaster) => { const out: Intersection[] = []; Mesh.prototype.raycast.call(m, ray, out); return out.sort((a, b) => a.distance - b.distance)[0]; };
const quick = (m: Mesh<BufferGeometry>, ray: Raycaster) => { const out: Intersection[] = []; m.raycast(ray, out); return out.sort((a, b) => a.distance - b.distance)[0]; };
function compare(m: Mesh<BufferGeometry>, lift: number): number {
  m.position.y = lift; m.updateMatrixWorld(true);
  let hits = 0;
  for (let i = 0; i < 300; i++) {
    const from = new Vector3(between(-200, 200), between(60, 200), between(-200, 200)), to = new Vector3(between(-110, 110), 5, between(-110, 110));
    // Een op de drie stralen valt recht naar beneden, zoals in het plan, en soms precies op een celgrens.
    if (i % 3 === 0) { from.x = to.x = Math.round(to.x / 10) * 10; from.z = to.z; }
    const ray = new Raycaster(from, to.sub(from).normalize()), a = brute(m, ray), b = quick(m, ray);
    expect(b?.distance).toBe(a?.distance); if (a) { hits++; expect(b.point.distanceTo(a.point)).toBeLessThan(1e-9); }
  }
  expect(m.geometry.drawRange).toEqual({ start: 0, count: Infinity });
  return hits;
}

describe('snel aanwijzen geeft hetzelfde als alle driehoeken aflopen', () => {
  it('op het terrein', () => {
    const t = new Terrain(); t.update(new Heightfield(n, size, Float32Array.from({ length: n * n }, (_, k) => 10 + 6 * Math.sin(k / 7) + 4 * Math.cos((k / n) * 0.3)), 'test'), 1.5);
    expect(t.surface.geometry.index!.count).toBe((n - 1) ** 2 * 6);
    expect(compare(t.surface, 3)).toBeGreaterThan(150);
    const { boundingSphere } = t.surface.geometry; const p = t.surface.geometry.getAttribute('position'), v = new Vector3();
    for (let i = 0; i < p.count; i += 13) expect(boundingSphere!.distanceToPoint(v.fromBufferAttribute(p, i))).toBeLessThan(1e-3);
  });
  it('op gebouwen en bomen', () => {
    const list: Building[] = Array.from({ length: 120 }, (_, i) => { const x = between(-100, 100), z = between(-100, 100), w = between(4, 12); return { id: `g${i}`, name: '', polygons: [[[[x, z], [x + w, z], [x + w, z + w], [x, z + w]]]], height: between(4, 20), minHeight: 0, estimated: false }; });
    const b = new BuildingMesh('g'); b.update(list, () => 2, (e) => e, '#ffffff', null); expect(compare(b.mesh, 0)).toBeGreaterThan(40);
    const trees: Tree[] = Array.from({ length: 400 }, () => ({ x: between(-100, 100), z: between(-100, 100), height: between(4, 20), mapped: true, crown: between(1.8, 6) }));
    const t = new TreeMesh(); t.update(trees, () => 1, '#00ff00'); expect(compare(t.mesh, 5)).toBeGreaterThan(60);
  });
  it('kleurt een keuze zonder herbouw precies zoals met herbouw', () => {
    const ring: Ring = [[0, 0], [5, 0], [5, 5], [0, 5]], list = ['a', 'b', 'c'].map((id, i): Building => ({ id, name: '', polygons: [[ring.map(([x, z]): [number, number] => [x + i * 9, z])]], height: 6, minHeight: 0, estimated: false }));
    const tints = new Map([['b', '#0000ff']]), made = (s: string | null) => { const m = new BuildingMesh(''); m.update(list, () => 0, (e) => e, '#cccccc', s, tints); return m; };
    const colors = (m: BuildingMesh) => [...m.mesh.geometry.getAttribute('color').array], m = made(null);
    for (const s of ['b', 'c', null]) { m.select(s); expect(colors(m)).toEqual(colors(made(s))); }
  });
});
it('kruispunten per rij geven dezelfde punten als pointInRing', () => {
  const ring: Ring = Array.from({ length: 9 }, () => [Math.round(between(-20, 20)), Math.round(between(-20, 20))]);
  for (let z = -21; z <= 21; z += 0.5) { const row = crossings(z, ring); for (let x = -21; x <= 21; x += 0.5) expect(inRow(x, row)).toBe(pointInRing(x, z, ring)); }
});
const read = (b: Blob) => new Promise<ArrayBuffer>((ok, no) => { const f = new FileReader(); f.onload = () => ok(f.result as ArrayBuffer); f.onerror = () => no(f.error); f.readAsArrayBuffer(b); });
it('zet bomen met gedeelde hoekpunten volledig in de export', async () => {
  const t = new TreeMesh(), root = new Group(); t.update([{ x: 0, z: 0, height: 10, mapped: true }, { x: 20, z: 5, height: 8, mapped: true }], () => 0, '#00ff00'); root.add(t.mesh);
  const before = t.mesh.geometry, faces = before.index!.count / 3, blob = await toGlb(root), bytes = new DataView(await read(blob));
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes.buffer, 20, bytes.getUint32(12, true))));
  const part = json.meshes[0].primitives[0]; expect(json.accessors[(part.indices ?? part.attributes.POSITION)].count).toBe(faces * 3); expect(part.attributes.NORMAL).toBeDefined();
  expect(t.mesh.geometry).toBe(before);
  const stl = await toStl(root, 1); expect(new DataView(await read(stl)).getUint32(80, true)).toBe(faces);
});
