import { Frame, fromLonLat, isGeographic, isKnownCrs, normalizeCrs, toLonLat } from '../geo/frame';
import { parseXml } from './capabilities';
import { fetchChecked, withParams } from './http';
import type { Feature, Geometry, LayerConfig, Position } from './types';

const LIMIT = 10000;

export function mapGeometry(g: Geometry, f: (p: Position) => Position): Geometry {
  switch (g.type) {
    case 'Point': return { type: g.type, coordinates: f(g.coordinates) };
    case 'MultiPoint': case 'LineString': return { type: g.type, coordinates: g.coordinates.map(f) };
    case 'MultiLineString': case 'Polygon': return { type: g.type, coordinates: g.coordinates.map((r) => r.map(f)) };
    case 'MultiPolygon': return { type: g.type, coordinates: g.coordinates.map((p) => p.map((r) => r.map(f))) };
    case 'GeometryCollection': return { type: g.type, geometries: g.geometries.map((x) => mapGeometry(x, f)) };
  }
}

export function firstPosition(g: Geometry | null): Position | null {
  if (!g) return null;
  if (g.type === 'GeometryCollection') return g.geometries.length ? firstPosition(g.geometries[0]) : null;
  let c: unknown = g.coordinates;
  while (Array.isArray(c) && Array.isArray(c[0])) c = c[0];
  return Array.isArray(c) && c.length >= 2 ? (c as Position) : null;
}

export function polygonsOf(g: Geometry | null): Position[][][] {
  if (!g) return [];
  if (g.type === 'Polygon') return [g.coordinates];
  if (g.type === 'MultiPolygon') return g.coordinates;
  if (g.type === 'GeometryCollection') return g.geometries.flatMap(polygonsOf);
  return [];
}

/** Zet objecten om naar lengte/breedte. Herkent een verwisselde asvolgorde aan de ligging van het gebied. */
export function toLonLatFeatures(features: Feature[], crs: string, frame: Frame): Feature[] {
  const probe = features.map((f) => firstPosition(f.geometry)).find(Boolean);
  if (!probe) return features;
  const [ex, ey] = fromLonLat(crs, frame.lon, frame.lat);
  const swapped = Math.hypot(probe[1] - ex, probe[0] - ey) < Math.hypot(probe[0] - ex, probe[1] - ey);
  const geographic = isGeographic(crs);
  if (geographic && !swapped) return features;
  return features.map((f) => ({
    ...f,
    geometry: f.geometry && mapGeometry(f.geometry, (p) => {
      const [x, y] = swapped ? [p[1], p[0]] : p;
      return geographic ? [x, y, ...p.slice(2)] : [...toLonLat(crs, x, y), ...p.slice(2)];
    }),
  }));
}

export function parseGeoJson(json: { type?: string; features?: Feature[]; crs?: { properties?: { name?: string } } }, frame: Frame, fallbackCrs = 'EPSG:4326'): Feature[] {
  const list = json.type === 'Feature' ? [json as unknown as Feature] : json.features;
  if (!Array.isArray(list)) throw new Error('Geen GeoJSON-objecten gevonden.');
  const features = list.map((f) => ({ ...f, properties: f.properties ?? {} }));
  const declared = normalizeCrs(json.crs?.properties?.name);
  let crs = declared && isKnownCrs(declared) ? declared : fallbackCrs;
  const p = features.map((f) => firstPosition(f.geometry)).find(Boolean);
  // Waarden binnen het gradenbereik zijn altijd graden, wat de dienst ook opgeeft.
  if (p && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 180) crs = 'EPSG:4326';
  return toLonLatFeatures(features, crs, frame);
}

function numbers(el: Element): number[] { return (el.textContent ?? '').trim().split(/[\s,]+/).map(Number); }

/** Coördinaten van een GML-ring of -lijn (posList, pos of coordinates). */
export function gmlPositions(el: Element, dimension = 2): Position[] {
  const list = el.getElementsByTagNameNS('*', 'posList')[0] ?? el.getElementsByTagNameNS('*', 'coordinates')[0];
  if (!list) return [...el.getElementsByTagNameNS('*', 'pos')].map(numbers);
  const dim = list.localName === 'coordinates' ? ((list.textContent ?? '').trim().split(/\s+/)[0].split(',').length) : Number(list.getAttribute('srsDimension')) || dimension;
  const v = numbers(list);
  const out: Position[] = [];
  for (let i = 0; i + dim <= v.length; i += dim) out.push(v.slice(i, i + dim));
  return out;
}

export function parseGml(xml: string, frame: Frame, fallbackCrs: string): Feature[] {
  const doc = parseXml(xml);
  const srs = [...doc.querySelectorAll('[srsName]')].map((e) => normalizeCrs(e.getAttribute('srsName'))).find((c) => c && isKnownCrs(c));
  const members = [...doc.getElementsByTagNameNS('*', 'member'), ...doc.getElementsByTagNameNS('*', 'featureMember')].map((m) => m.firstElementChild);
  for (const m of doc.getElementsByTagNameNS('*', 'featureMembers')) members.push(...m.children);
  const features: Feature[] = [];
  for (const el of members) {
    if (!el) continue;
    const properties: Record<string, unknown> = {};
    for (const c of el.children) if (!c.children.length && c.textContent) properties[c.localName] = c.textContent.trim();
    const dim = Number(el.querySelector('[srsDimension]')?.getAttribute('srsDimension')) || 2;
    const all = (name: string) => [...el.getElementsByTagNameNS('*', name)];
    const polygons = [...all('Polygon'), ...all('PolygonPatch')].map((p) => [...all('exterior'), ...all('outerBoundaryIs'), ...all('interior'), ...all('innerBoundaryIs')].filter((r) => p.contains(r)).map((r) => gmlPositions(r, dim)));
    const lines = [...all('LineString'), ...all('LineStringSegment')].map((l) => gmlPositions(l, dim));
    const points = all('Point').flatMap((p) => gmlPositions(p, dim));
    let geometry: Geometry | null = null;
    if (polygons.length) geometry = { type: 'MultiPolygon', coordinates: polygons };
    else if (lines.length) geometry = { type: 'MultiLineString', coordinates: lines };
    else if (points.length) geometry = { type: 'MultiPoint', coordinates: points };
    if (geometry) features.push({ type: 'Feature', properties, geometry });
  }
  return toLonLatFeatures(features, srs ?? fallbackCrs, frame);
}

export interface VectorResult { features: Feature[]; truncated: boolean }

export async function loadVector(layer: LayerConfig, frame: Frame, signal?: AbortSignal): Promise<VectorResult> {
  if (layer.kind === 'ogcapi') {
    const b = frame.bounds('EPSG:4326');
    let url: string | null = withParams(`${layer.url}/collections/${encodeURIComponent(layer.name)}/items`, { bbox: [b.minX, b.minY, b.maxX, b.maxY].join(','), limit: '1000', f: 'json' });
    const features: Feature[] = [];
    while (url && features.length < LIMIT) {
      const json: { links?: { rel: string; href: string }[]; features?: Feature[] } = await (await fetchChecked(url, { signal, headers: { Accept: 'application/geo+json, application/json' } })).json();
      const page = parseGeoJson(json, frame);
      features.push(...page);
      const next: string | undefined = json.links?.find((l) => l.rel === 'next')?.href;
      const target: string | null = next ? new URL(next, url).toString() : null;
      url = page.length && target !== url ? target : null;
    }
    return { features, truncated: Boolean(url) };
  }
  const crs = layer.crs ?? 'EPSG:4326';
  const version = layer.version ?? '2.0.0';
  const v2 = version.startsWith('2');
  const b = frame.bounds(crs);
  const urn = crs === 'OGC:CRS84' ? 'urn:ogc:def:crs:OGC:1.3:CRS84' : crs.replace(':', '::').replace(/^/, 'urn:ogc:def:crs:');
  // Bij de URN-notatie hoort voor EPSG:4326 en 4258 de volgorde breedte, lengte.
  const flip = crs === 'EPSG:4326' || crs === 'EPSG:4258';
  const box = flip ? [b.minY, b.minX, b.maxY, b.maxX] : [b.minX, b.minY, b.maxX, b.maxY];
  const res = await fetchChecked(withParams(layer.url, {
    SERVICE: 'WFS', VERSION: version, REQUEST: 'GetFeature', [v2 ? 'TYPENAMES' : 'TYPENAME']: layer.name, [v2 ? 'COUNT' : 'MAXFEATURES']: String(LIMIT),
    SRSNAME: urn, BBOX: `${box.join(',')},${urn}`, ...(layer.format ? { OUTPUTFORMAT: layer.format } : {}),
  }), { signal, timeout: 60000 });
  const body = await res.text();
  const features = body.trimStart().startsWith('{') ? parseGeoJson(JSON.parse(body), frame, crs) : parseGml(body, frame, crs);
  return { features, truncated: features.length >= LIMIT };
}

/** Attributen met numerieke waarden, met waarschijnlijke hoogtevelden vooraan. */
export function numericAttributes(features: Feature[]): string[] {
  const names = new Set<string>();
  for (const f of features.slice(0, 200)) for (const [k, v] of Object.entries(f.properties)) {
    if (v !== null && v !== '' && typeof v !== 'boolean' && Number.isFinite(Number(v))) names.add(k);
  }
  const score = (k: string) => (/^HN_P99$/i.test(k) ? 0 : /^HN_/i.test(k) ? 1 : /height|hoogte/i.test(k) ? 2 : /^H_|_h$|^h$/i.test(k) ? 3 : 9);
  return [...names].sort((a, b) => score(a) - score(b) || a.localeCompare(b));
}
export const looksLikeHeight = (name: string) => /^HN_|height|hoogte/i.test(name);
