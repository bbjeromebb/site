import { describe, expect, it } from 'vitest';
import type { Ring } from '../src/data/osm';
import { Frame } from '../src/geo/frame';
import { emptyDesign, readDesign } from '../src/design/data';
import { distances, fromGeometry, shapeOf } from '../src/design/distance';
import { boundingRectangle, buildVolume, centroid, rectangle, signedArea, type Roof } from '../src/design/volume';

/** Inhoud van een gesloten net; negatief als de vlakken naar binnen kijken. */
function content(p: Float32Array): number {
  let v = 0;
  for (let i = 0; i < p.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = p.subarray(i, i + 9);
    v += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
  }
  return v;
}
const box: Ring = [[-10, -4], [10, -4], [10, 4], [-10, 4]];
const turned = (r: Ring, a: number): Ring => r.map(([x, z]) => [x * Math.cos(a) - z * Math.sin(a) + 30, x * Math.sin(a) + z * Math.cos(a) - 12]);
const make = (ring: Ring, roof: Roof, extra = {}) => buildVolume(ring, { floors: 2, floorHeight: 3, base: 1, roof, roofHeight: 4, turn: 0, ...extra });
// Grondvlak 160 m², gevels 6 m hoog vanaf 1 m.
const BODY = 160 * 6;

describe('bouwvolumes', () => {
  it.each<[Roof, number]>([['flat', 0], ['gable', 160 * 4 / 2], ['shed', 160 * 4 / 2], ['hip', 8 * 4 / 2 * 12 + 64 * 4 / 3]])('sluit het net van een dak: %s', (roof, extra) => {
    for (const ring of [box, [...box].reverse(), turned(box, 0.7)]) expect(content(make(ring, roof).positions)).toBeCloseTo(BODY + extra, 1);
  });
  it('sluit ook boven een L-vormig grondvlak en met een gedraaid dak', () => {
    const l: Ring = [[0, 0], [20, 0], [20, 8], [8, 8], [8, 20], [0, 20]];
    const flat = content(make(l, 'flat').positions);
    expect(flat).toBeCloseTo(256 * 6, 1);
    for (const roof of ['gable', 'hip', 'shed'] as const) for (const turn of [0, 1, 2, 3]) {
      const p = make(l, roof, { turn }).positions, v = content(p), ys = [...p].filter((_, i) => i % 3 === 1);
      expect(v).toBeGreaterThan(flat); expect(v).toBeLessThan(flat + 256 * 4);
      expect(Math.max(...ys)).toBeCloseTo(11, 3); expect(Math.min(...ys)).toBeCloseTo(1, 6);
      // Een gesloten net heeft dezelfde inhoud, waar de oorsprong ook ligt.
      expect(content(p.map((c, i) => c + [100, 50, -70][i % 3]) as Float32Array)).toBeCloseTo(v, -1);
    }
  });
  it('tekent een rechthoek uit drie punten', () => {
    const r = rectangle([0, 0], [10, 0], [7, -5]);
    expect(r).toEqual([[0, 0], [10, 0], [10, -5], [0, -5]]);
    expect(Math.abs(signedArea(r))).toBe(50); expect(centroid(r)).toEqual([5, -2.5]);
    expect(boundingRectangle(turned(box, 0.4))).toMatchObject({ length: expect.closeTo(20, 6), width: expect.closeTo(8, 6), cx: expect.closeTo(30, 6), cz: expect.closeTo(-12, 6) });
  });
});

describe('afstanden', () => {
  const square = (x: number, y: number, s = 10): Ring => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
  it('meet de kortste afstand tot punten, lijnen en vlakken', () => {
    const source = [shapeOf({ points: [[0, 0]] })];
    const targets = [shapeOf({ polygons: [[square(30, -5)]] }), shapeOf({ polygons: [[square(-5, -5)]] }), shapeOf({ lines: [[[3, -50], [3, 50]]] }), shapeOf({ points: [[60, 80]] })];
    expect(distances(source, targets, 100)).toEqual([30, 0, 3, 100]);
    expect(distances(source, targets, 99)).toEqual([30, 0, 3, Infinity]);
  });
  it('houdt rekening met gaten, kruisingen en meerdere bronnen', () => {
    const ring = shapeOf({ polygons: [[square(-50, -50, 100), square(-20, -20, 40)]] });
    expect(distances([ring], [shapeOf({ points: [[0, 0]] }), shapeOf({ points: [[30, 0]] })], 100)).toEqual([20, 0]);
    expect(distances([shapeOf({ lines: [[[-9, 0], [9, 0]]] })], [shapeOf({ lines: [[[0, -9], [0, 9]]] })], 5)).toEqual([0]);
    expect(distances([shapeOf({ points: [[0, 0]] }), shapeOf({ points: [[90, 0]] })], [shapeOf({ points: [[80, 0]] })], 50)).toEqual([10]);
  });
  it('leest GeoJSON-geometrie', () => {
    const s = fromGeometry({ type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [1, 2] }, { type: 'Polygon', coordinates: [[[0, 0], [4, 0], [4, 4], [0, 0]]] }] }, (a, b) => [a * 10, b * 10]);
    expect(s.points).toEqual([[10, 20]]); expect(s.box).toEqual([0, 0, 40, 40]);
  });
  it('blijft vlot bij duizenden gebouwen', () => {
    const many = (n: number, o: number) => Array.from({ length: n }, (_, i) => shapeOf({ polygons: [[square((i % 80) * 25 + o, Math.floor(i / 80) * 25, 9)]] }));
    const t = performance.now(), d = distances(many(1500, 3), many(5000, 0), 400);
    expect(d.filter(Number.isFinite).length).toBeGreaterThan(1500);
    expect(performance.now() - t).toBeLessThan(3000);
  });
});

describe('meetvlak en bewaard ontwerp', () => {
  it('meet in echte meter, los van de vertekening van het scènevlak', () => {
    const f = new Frame(3.2649, 50.828, 2000);
    const [ax, ay] = f.metric(-800, 300), [bx, by] = f.metric(700, -500);
    const [cx, cy] = f.sceneToCrs('EPSG:31370', -800, 300), [dx, dy] = f.sceneToCrs('EPSG:31370', 700, -500);
    expect(Math.hypot(bx - ax, by - ay) / Math.hypot(dx - cx, dy - cy)).toBeCloseTo(1, 3);
  });
  it('vult een onvolledig bestand aan en laat foute verwijzingen vallen', () => {
    expect(readDesign(undefined)).toEqual(emptyDesign());
    const d = readDesign({ variants: [{ id: 'a', name: 'A', volumes: [{ ring: [[0, 0]] }, null] }], active: 'weg', other: 'weg', compare: true, zones: [{ radius: 5 }], views: [{}] });
    expect(d).toMatchObject({ active: '', other: '', compare: false, zones: [], views: [] });
    expect(d.variants[0]).toMatchObject({ volumes: [], removed: [] });
  });
});
