import { describe, expect, it } from 'vitest';
import { addAbroad, classAt, findTrees, makeGreen } from '../src/data/green';
import { addressText, grbToOsm, wayKind } from '../src/data/grb';
import { sourceFor } from '../src/app';
import type { Building, OsmData } from '../src/data/osm';
import { Frame } from '../src/geo/frame';
import { random, treeId, TreeMesh, treesAt, type Tree } from '../src/scene/trees';
import { codeNames, legendCodes } from '../src/services/legend';
import { readSettings, readView } from '../src/services/share';

const square = (x: number, z: number, r: number): [number, number][] => [[x - r, z - r], [x + r, z - r], [x + r, z + r], [x - r, z + r], [x - r, z - r]];
const building = (id: string, x: number, z: number, r: number): Building => ({ id, name: '', polygons: [[square(x, z, r)]], height: 8, minHeight: 0, estimated: false });
/** Raster van 1 m; `value` krijgt het midden van de cel in scènecoördinaten. */
const green = (n: number, value: (x: number, z: number) => number) => makeGreen(n, n, Uint8Array.from({ length: n * n }, (_, k) => value((k % n) + 0.5 - n / 2, Math.floor(k / n) + 0.5 - n / 2)));

describe('Groenkaart', () => {
  it('kent de klasse op een plek en het aandeel', () => {
    const g = green(100, (x) => (x < 0 ? 1 : 4));
    expect([classAt(g, -10, 0), classAt(g, 10, 0), classAt(g, 60, 0)]).toEqual([1, 4, 0]);
    expect([g.high, g.low, g.outside]).toEqual([0.5, 0, 0]);
  });
  it('zet een boom op elke top uit de lidar', () => {
    const tops = [[-30, -30, 20], [20, 25, 12]], cone = (x: number, z: number) => Math.max(0, ...tops.map(([a, b, h]) => h - Math.hypot(x - a, z - b) * 2));
    const g = green(100, (x, z) => (tops.some(([a, b, h]) => Math.hypot(x - a, z - b) < h * 0.3) ? 1 : 2)), trees = findTrees(g, cone, [], random(1), 6000), high = trees.filter((t) => t.measured).sort((a, b) => b.height - a.height);
    expect(Math.hypot(high[0].x + 30, high[0].z + 30)).toBeLessThan(1.5); expect(high[0].height).toBeCloseTo(18.6, 0);
    expect(high.some((t) => Math.hypot(t.x - 20, t.z - 25) < 1.5)).toBe(true);
    expect(trees.length).toBeLessThan(12);
  });
  it('schat de hoogte van bomen die de lidar nog niet zag', () => {
    const trees = findTrees(green(60, () => 1), () => 0.4, [], random(1), 6000);
    expect(trees.length).toBeGreaterThan(20);
    expect(trees.every((t) => !t.measured && t.height >= 5 && t.height <= 9)).toBe(true);
    expect(findTrees(green(60, () => 1), null, [], random(1), 6000).every((t) => !t.measured)).toBe(true);
  });
  it('zet geen bomen op gebouwen, in laag groen of op een losse cel', () => {
    const trees = findTrees(green(100, () => 1), () => 10, [building('a', 0, 0, 15)], random(1), 6000);
    expect(trees.some((t) => Math.abs(t.x) < 15 && Math.abs(t.z) < 15)).toBe(false);
    expect(findTrees(green(60, () => 2), () => 10, [], random(1), 6000)).toHaveLength(0);
    expect(findTrees(green(60, (x, z) => (x === 0.5 && z === 0.5 ? 1 : 4)), () => 10, [], random(1), 6000)).toHaveLength(0);
  });
  it('blijft onder de grens en geeft dan grotere kruinen', () => {
    const g = green(300, () => 1), all = findTrees(g, () => 12, [], random(1), 6000), few = findTrees(g, () => 12, [], random(1), 200);
    expect(few.length).toBeLessThanOrEqual(200); expect(few.length).toBeGreaterThan(80);
    expect(few[0].crown!).toBeGreaterThan(all[0].crown!);
  });
  it('vult enkel het deel buiten Vlaanderen aan', () => {
    const g = green(200, (x) => (x < 0 ? 0 : 4)), d: OsmData = { source: 'grb', green: g, buildings: [building('grb/1', 50, 0, 5)], ways: [], areas: [], trees: [] };
    const osm: OsmData = { buildings: [building('way/1', 50, 0, 5), building('way/2', -50, 0, 5)], ways: [{ kind: 'road', width: 5, points: [[-90, 0], [-40, 0], [40, 0], [90, 0]] }], areas: [{ kind: 'forest', polygons: [[square(-60, 40, 10)], [square(60, 40, 10)]] }], trees: [[-20, 20], [20, 20]] };
    const out = addAbroad(d, osm);
    expect(out.buildings.map((b) => b.id)).toEqual(['grb/1', 'way/2']);
    expect(out.ways[0].points[0]).toEqual([-90, 0]); expect(out.ways[0].points.at(-1)![0]).toBeLessThanOrEqual(40);
    expect(out.areas[0].polygons).toHaveLength(1); expect(out.trees).toEqual([[-20, 20]]); expect(out.abroad).toBe(true);
  });
});

describe('Wegenregister en adressen', () => {
  it('deelt wegen in', () => {
    expect(['weg bestaande uit één rijbaan', 'autosnelweg', 'ventweg', 'aardeweg', 'wandel- of fietsweg, niet toegankelijk voor andere voertuigen', 'tramweg, niet toegankelijk voor andere voertuigen', 'veer'].map(wayKind)).toEqual(['road', 'road', 'road', 'path', 'path', 'rail', null]);
  });
  it('neemt enkel wegen in gebruik', () => {
    const f = new Frame(3.26, 50.82, 400), line = (LBLSTATUS: string) => ({ type: 'Feature' as const, properties: { LBLMORF: 'ventweg', LBLSTATUS }, geometry: { type: 'LineString' as const, coordinates: [f.toLonLat(-50, 0), f.toLonLat(50, 0)] } });
    const d = grbToOsm({ buildings: [], roads: [], water: [], segments: [line('in gebruik'), line('vergunning aangevraagd'), line('buiten gebruik')] }, f, 7);
    expect(d.ways).toHaveLength(1); expect(d.ways[0].points[1][0]).toBeCloseTo(50, 3);
  });
  it('vat adressen samen', () => {
    expect(addressText([])).toBe(''); expect(addressText([{ street: 'Kerkstraat', number: '8' }])).toBe('Kerkstraat 8');
    expect(addressText([{ street: 'Kerkstraat', number: '10' }, { street: 'Kerkstraat', number: '8' }, { street: 'Kerkstraat', number: '8' }])).toBe('Kerkstraat 8 (3 adressen)');
  });
});

describe('keuze van de bron', () => {
  it('laat bestaand werk met gebouwen uit OpenStreetMap ongemoeid', () => {
    expect(sourceFor(['way/12'])).toBe('osm'); expect(sourceFor(['grb/GBG.1', 'laag/3'])).toBe('vlaanderen'); expect(sourceFor([])).toBe('vlaanderen');
    expect(readSettings({}).source).toBe('osm'); expect(readSettings({ source: 'vlaanderen' }).source).toBe('vlaanderen'); expect(readSettings({ source: 'x' }).source).toBe('osm');
  });
  it('leest een oude link met gebouwen uit het GRB', () => {
    const view = (extra: object) => readView({ v: 1, settings: { lat: 50.8, lon: 3.2, size: 500 }, pose: { kind: 'persp', position: [0, 100, 100], target: [0, 0, 0], zoom: 1 }, layers: [], hidden: [], edits: {}, design: {}, ...extra });
    expect(view({ grb: true })?.settings.source).toBe('vlaanderen'); expect(view({})?.settings.source).toBe('osm');
  });
});

describe('legende met namen', () => {
  const rule = (code: string, title = code) => ({ title, filter: `[NOT (legende IS NULL OR legende = '') AND legende = '${code}']` });
  it('herkent een legende met enkel codes', () => {
    expect(legendCodes({ Legend: [{ rules: [rule('0100'), rule('0100'), rule('0200')] }] })).toEqual(['0100', '0100', '0200']);
    expect(legendCodes({ Legend: [{ rules: [rule('0100', 'woongebied')] }] })).toBeNull(); expect(legendCodes({ Legend: [{ rules: [{ title: 'Alles' }] }] })).toBeNull(); expect(legendCodes('x')).toBeNull();
  });
  it('kiest de meest voorkomende naam', () => expect([...codeNames([{ legende: '0100', svnaam: 'woongebieden' }, { legende: '0100', svnaam: 'woongebieden' }, { legende: '0100', svnaam: 'x' }, { legende: '0200' }])]).toEqual([['0100', 'woongebieden']]));
});

describe('bomen verbergen', () => {
  const f = new Frame(3.26, 50.82, 400), tree = (x: number, z: number): Tree => ({ x, z, height: 10, mapped: true, measured: true });
  const to = (lon: number, lat: number) => f.toScene(lon, lat), trees = [tree(0, 0), tree(3, 0), tree(50, -50)];
  it('vindt de boom terug, ook als het raster wat verschuift', () => {
    const id = treeId(...f.toLonLat(3, 0));
    expect([...treesAt(trees, [id, 'grb/GBG.1'], to)]).toEqual([trees[1]]);
    expect([...treesAt(trees, [treeId(...f.toLonLat(50.9, -50.6))], to)]).toEqual([trees[2]]);
    expect(treesAt(trees, [treeId(...f.toLonLat(20, 20)), 'boom/x'], to).size).toBe(0);
  });
  it('koppelt een driehoek aan de juiste boom', () => {
    const m = new TreeMesh(); m.update(trees, () => 0, '#00ff00', trees[2]);
    const faces = m.mesh.geometry.index!.count / 3;
    expect([m.find(0), m.find(faces / 3), m.find(faces - 1), m.find(faces)]).toEqual([...trees, null]);
    const c = m.mesh.geometry.getAttribute('color'); const last = c.count - c.count / 3; expect(c.getX(last)).toBeGreaterThan(c.getY(last));
    m.select(null); expect(c.getX(last)).toBeLessThan(c.getY(last)); m.select(trees[0]); expect(c.getX(0)).toBeGreaterThan(c.getY(0));
  });
  it('gaat mee in een gedeelde link', () => expect(readView({ v: 1, settings: { lat: 50.8, lon: 3.2, size: 500 }, pose: { kind: 'persp', position: [0, 100, 100], target: [0, 0, 0], zoom: 1 }, layers: [], hidden: ['boom/3.264512,50.824512'], edits: {}, design: {} })?.hidden).toEqual(['boom/3.264512,50.824512']));
});
