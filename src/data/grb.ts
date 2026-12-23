import { Frame } from '../geo/frame';
import { loadVector, polygonsOf } from '../services/vector';
import type { Feature, Geometry, Position } from '../services/types';
import { pointInRing, type Building, type OsmData, type Ring, type Way } from './osm';

const GRB = 'https://geo.api.vlaanderen.be/GRB/wfs';

/** Vlakken in scènecoördinaten, zonder herhaald eindpunt. */
export function scenePolygons(geometry: Geometry | null, frame: Frame): Ring[][] {
  return polygonsOf(geometry).map((rings) => rings.map((r) => {
    const pts = r.map(([lon, lat]) => frame.toScene(lon, lat));
    const [a, b] = [pts[0], pts[pts.length - 1]];
    return pts.length > 1 && a[0] === b[0] && a[1] === b[1] ? pts.slice(0, -1) : pts;
  }).filter((r) => r.length > 2)).filter((p) => p.length);
}

/** Staat het vlak met zijn middelpunt op het terreinblok? Wat ernaast ligt, zou zweven. */
export function onBlock([outer]: Ring[], frame: Frame): boolean {
  const [x, z] = outer.reduce((s, p) => [s[0] + p[0] / outer.length, s[1] + p[1] / outer.length], [0, 0]);
  return Math.abs(x) <= frame.half && Math.abs(z) <= frame.half;
}

const linesOf = (g: Geometry | null): Position[][] => (!g ? [] : g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : g.type === 'GeometryCollection' ? g.geometries.flatMap(linesOf) : []);

/** Soort weg uit de morfologische wegklasse van het Wegenregister. Een veer is geen weg. */
export function wayKind(morphology: unknown): Way['kind'] | null {
  const m = String(morphology ?? '').toLowerCase();
  if (/veer/.test(m)) return null;
  if (/tram/.test(m)) return 'rail';
  return /wandel|fiets|voetganger|aardeweg/.test(m) ? 'path' : 'road';
}

export function grbToOsm(sets: { buildings: Feature[]; roads: Feature[]; water: Feature[]; segments?: Feature[]; rails?: Feature[] }, frame: Frame, fallbackHeight: number): OsmData {
  const area = (kind: 'road' | 'water', list: Feature[]) => ({ kind, polygons: list.flatMap((f) => scenePolygons(f.geometry, frame)) });
  const ways = (list: Feature[], kind: (f: Feature) => Way['kind'] | null, width: Record<string, number>): Way[] => list.flatMap((f) => {
    const k = kind(f);
    return k ? linesOf(f.geometry).map((l) => ({ kind: k, width: width[k], points: l.map(([lon, lat]) => frame.toScene(lon, lat)) })) : [];
  });
  return {
    source: 'grb', trees: [], areas: [area('water', sets.water), area('road', sets.roads)],
    // De rijbaan zelf is een vlak in het GRB; de aslijn van het Wegenregister is dus smal, anders steekt ze buiten de weg uit.
    ways: [
      ...ways((sets.segments ?? []).filter((f) => /in gebruik|gerealiseerd/i.test(String(f.properties.LBLSTATUS ?? 'in gebruik'))), (f) => wayKind(f.properties.LBLMORF), { road: 3, path: 1.8, rail: 1.5, water: 0 }),
      ...ways(sets.rails ?? [], () => 'rail', { rail: 1.5 }),
    ],
    buildings: sets.buildings.flatMap((f, i) => {
      const polygons = scenePolygons(f.geometry, frame).filter((p) => onBlock(p, frame));
      return polygons.length ? [{ id: `grb/${f.id ?? i}`, name: 'Gebouw', polygons, height: fallbackHeight, minHeight: 0, estimated: true, properties: f.properties }] : [];
    }),
  };
}

/** De dienst geeft hoogstens 10.000 objecten per vraag: een groot gebied gaat daarom in vakken. */
async function layer(name: string, frame: Frame, signal: AbortSignal | undefined, tile: number): Promise<Feature[]> {
  const k = Math.ceil(frame.size / tile), side = frame.size / k, seen = new Map<string | number, Feature>(), loose: Feature[] = [];
  const spots = Array.from({ length: k * k }, (_, i) => ((c) => (k === 1 ? frame : new Frame(...frame.toLonLat(c(i % k), c(Math.floor(i / k))), side)))((v: number) => (v + 0.5) * side - frame.half));
  const lists = await Promise.all(spots.map((f) => loadVector({ id: name, kind: 'wfs', title: name, url: GRB, name: `GRB:${name}`, crs: 'EPSG:31370', format: 'application/json', visible: true, opacity: 1 }, f, signal)));
  for (const { features, truncated } of lists) {
    if (truncated) console.warn(`GRB ${name}: niet alle objecten zijn geladen.`);
    for (const f of features) if (f.id === undefined) loose.push(f); else seen.set(f.id, f);
  }
  return [...seen.values(), ...loose];
}

/** Gebouwen, wegbaan, wegassen (Wegenregister), sporen en water uit het Grootschalig Referentiebestand. */
export async function loadGrb(frame: Frame, fallbackHeight: number, signal?: AbortSignal): Promise<OsmData> {
  // Zonder wegassen of sporen blijft het model bruikbaar; zonder gebouwen of wegbaan niet.
  const extra = (name: string) => layer(name, frame, signal, 3000).catch((e) => { if (!signal?.aborted) console.warn(`GRB ${name}`, e); return []; });
  const [buildings, roads, water, segments, rails] = await Promise.all([layer('GBG', frame, signal, 1500), layer('WBN', frame, signal, 3000), layer('WTZ', frame, signal, 3000), extra('Wegsegment'), extra('WRL')]);
  return grbToOsm({ buildings, roads, water, segments, rails }, frame, fallbackHeight);
}

/** Adressen van een GRB-gebouw: "Stationsplein 8" of "Hoveniersstraat 25 (12 adressen)". */
export async function buildingAddress(b: Building, frame: Frame, signal?: AbortSignal): Promise<string> {
  const pts = b.polygons.flatMap((p) => p[0]), xs = pts.map((p) => p[0]), zs = pts.map((p) => p[1]);
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  const spot = new Frame(...frame.toLonLat((x0 + x1) / 2, (z0 + z1) / 2), Math.max(x1 - x0, z1 - z0) + 2);
  const inside = (await layer('Adres', spot, signal, 1e9)).filter((f) => {
    if (f.geometry?.type !== 'Point' || !/in gebruik/i.test(String(f.properties.LBLSTATUS ?? 'in gebruik'))) return false;
    const [x, z] = frame.toScene(f.geometry.coordinates[0], f.geometry.coordinates[1]);
    return b.polygons.some(([outer]) => pointInRing(x, z, outer));
  });
  return addressText(inside.map((f) => ({ street: String(f.properties.STRAATNM ?? ''), number: String(f.properties.HUISNR ?? '') })));
}
export function addressText(list: { street: string; number: string }[]): string {
  const count = new Map<string, number>();
  for (const { street, number } of list) if (street) { const k = `${street} ${number}`.trim(); count.set(k, (count.get(k) ?? 0) + 1); }
  const [first, ...rest] = [...count.keys()].sort((a, b) => a.localeCompare(b, 'nl', { numeric: true }));
  return !first ? '' : rest.length || count.get(first)! > 1 ? `${first} (${list.length} adressen)` : first;
}
