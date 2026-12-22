import type { Frame } from '../geo/frame';
import { loadVector, polygonsOf } from '../services/vector';
import type { Feature, Geometry } from '../services/types';
import type { OsmData, Ring } from './osm';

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

export function grbToOsm(sets: { buildings: Feature[]; roads: Feature[]; water: Feature[] }, frame: Frame, fallbackHeight: number): OsmData {
  const area = (kind: 'road' | 'water', list: Feature[]) => ({ kind, polygons: list.flatMap((f) => scenePolygons(f.geometry, frame)) });
  return {
    source: 'grb', ways: [], trees: [], areas: [area('water', sets.water), area('road', sets.roads)],
    buildings: sets.buildings.flatMap((f, i) => {
      const polygons = scenePolygons(f.geometry, frame).filter((p) => onBlock(p, frame));
      return polygons.length ? [{ id: `grb/${f.id ?? i}`, name: 'Gebouw', polygons, height: fallbackHeight, minHeight: 0, estimated: true, properties: f.properties }] : [];
    }),
  };
}

/** Vervangt OpenStreetMap in Vlaanderen: gebouwen, wegbaan en water uit het Grootschalig Referentiebestand. */
export async function loadGrb(frame: Frame, fallbackHeight: number, signal?: AbortSignal): Promise<OsmData> {
  const get = async (name: string) => (await loadVector({
    id: name, kind: 'wfs', title: name, url: GRB, name: `GRB:${name}`, crs: 'EPSG:31370', format: 'application/json', visible: true, opacity: 1,
  }, frame, signal)).features;
  const [buildings, roads, water] = await Promise.all([get('GBG'), get('WBN'), get('WTZ')]);
  if (!buildings.length && !roads.length) throw new Error('Het GRB heeft hier geen gegevens.');
  return grbToOsm({ buildings, roads, water }, frame, fallbackHeight);
}
