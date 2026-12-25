import { Box3, Matrix4, Mesh, Ray, Sphere, Vector3, type BufferGeometry, type Intersection, type Raycaster } from 'three';

/** Aaneengesloten stuk van een net, met het kader eromheen: x0, y0, z0, x1, y1, z1. */
export interface Part { start: number; count: number; box: [number, number, number, number, number, number] }

const inverse = new Matrix4(), local = new Ray(), box = new Box3(), spot = new Vector3();
/**
 * Laat een straal enkel de driehoeken testen van de stukken waarvan ze het kader raakt. Een groot net als het terrein telt
 * meer dan een miljoen driehoeken; die allemaal aflopen duurt te lang voor elke beweging van de muis.
 */
export function castParts(mesh: Mesh<BufferGeometry>, parts: () => Part[]): void {
  mesh.raycast = (raycaster: Raycaster, hits: Intersection[]) => {
    const g = mesh.geometry;
    if (!g.getAttribute('position')) return;
    const { start, count } = g.drawRange;
    local.copy(raycaster.ray).applyMatrix4(inverse.copy(mesh.matrixWorld).invert());
    for (const p of parts()) {
      const [a, b, c, d, e, f] = p.box;
      box.min.set(a - 0.01, b - 0.01, c - 0.01); box.max.set(d + 0.01, e + 0.01, f + 0.01);
      if (!local.intersectBox(box, spot)) continue;
      g.setDrawRange(p.start, p.count);
      Mesh.prototype.raycast.call(mesh, raycaster, hits);
    }
    g.setDrawRange(start, count);
  };
}
/** Bol om alle stukken, zodat three.js niet zelf alle punten hoeft af te lopen. */
export function sphereOf(parts: Part[]): Sphere {
  const all = new Box3();
  for (const { box: [a, b, c, d, e, f] } of parts) { all.expandByPoint(spot.set(a, b, c)); all.expandByPoint(spot.set(d, e, f)); }
  return all.getBoundingSphere(new Sphere());
}
