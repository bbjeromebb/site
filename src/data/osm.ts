import type { Frame } from '../geo/frame';
import type { Heightfield } from '../geo/heightfield';
import { fetchChecked } from '../services/http';
import type { Green } from './green';

export type Ring = [number, number][];
/** Gebouw in scènecoördinaten; ringen zonder herhaald eindpunt. */
export interface Building {
  id: string; name: string; polygons: Ring[][]; height: number; minHeight: number; estimated: boolean; absoluteTop?: number;
  /** Hoogte gemeten uit het lidar-oppervlaktemodel. */
  measured?: boolean;
  properties?: Record<string, unknown>;
}
export interface Way { kind: 'road' | 'path' | 'rail' | 'water'; width: number; points: Ring }
export interface Area { kind: 'water' | 'green' | 'forest' | 'road'; polygons: Ring[][] }
export interface OsmData { buildings: Building[]; ways: Way[]; areas: Area[]; trees: [number, number][]; /** 'grb': gebouwen, wegen en water uit het GRB, met groen als `green` er is. 'mixed': gebouwen uit het GRB, de rest uit OpenStreetMap. */ source?: 'grb' | 'mixed'; green?: Green; /** Het deel buiten Vlaanderen komt uit OpenStreetMap. */ abroad?: boolean }

/** Onafhankelijke publieke servers. overpass.kumi.systems wijst naar dezelfde machine als private.coffee en telt dus niet mee. */
const ENDPOINTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
/** Zoveel voorsprong krijgt een server voor de volgende ook de vraag krijgt. */
const HEAD_START = 6000;

interface OsmPoint { lat: number; lon: number }
interface OsmElement {
  type: 'way' | 'relation' | 'node'; id: number; tags?: Record<string, string>; lat?: number; lon?: number;
  geometry?: OsmPoint[]; members?: { type: string; role: string; geometry?: OsmPoint[] }[];
}

const metres = (v: string | undefined): number | null => {
  if (!v) return null;
  const n = parseFloat(v.replace(',', '.'));
  if (!Number.isFinite(n)) return null;
  return /ft|'/.test(v) ? n * 0.3048 : n;
};

export function buildingHeight(tags: Record<string, string>, fallback: number): { height: number; minHeight: number; estimated: boolean } {
  const minHeight = metres(tags.min_height) ?? (Number(tags['building:min_level']) || 0) * 3;
  const direct = metres(tags.height) ?? metres(tags['building:height']);
  if (direct && direct > 0) return { height: Math.max(direct, minHeight + 0.5), minHeight, estimated: false };
  const levels = Number(tags['building:levels']);
  if (levels > 0) return { height: Math.max(levels * 3 + (Number(tags['roof:levels']) || 0) * 2.5, minHeight + 0.5), minHeight, estimated: true };
  const small = /^(garage|garages|shed|carport|hut|greenhouse|roof)$/.test(tags.building ?? '');
  return { height: Math.max(small ? 3 : fallback, minHeight + 0.5), minHeight, estimated: true };
}

/** Voegt losse wegen van een relatie samen tot gesloten ringen. */
export function joinRings(parts: Ring[]): Ring[] {
  const same = (a: [number, number], b: [number, number]) => Math.abs(a[0] - b[0]) < 0.01 && Math.abs(a[1] - b[1]) < 0.01;
  const open = parts.filter((p) => p.length > 1).map((p) => [...p]);
  const rings: Ring[] = [];
  while (open.length) {
    let ring = open.shift()!;
    while (!same(ring[0], ring[ring.length - 1])) {
      const end = ring[ring.length - 1];
      const i = open.findIndex((p) => same(p[0], end) || same(p[p.length - 1], end));
      if (i < 0) break;
      const next = open.splice(i, 1)[0];
      if (!same(next[0], end)) next.reverse();
      ring = ring.concat(next.slice(1));
    }
    if (ring.length > 3 && same(ring[0], ring[ring.length - 1])) rings.push(ring.slice(0, -1));
  }
  return rings;
}

export function pointInRing(x: number, z: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
/** Punten waar een ring de lijn op hoogte z kruist. Wie een hele rij punten test, hoeft de ring zo maar een keer te doorlopen. */
export function crossings(z: number, ring: Ring): number[] {
  const out: number[] = [];
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if (zi > z !== zj > z) out.push(((xj - xi) * (z - zi)) / (zj - zi) + xi);
  }
  return out;
}
/** Zelfde uitkomst als pointInRing, uit de kruispunten van de rij. */
export function inRow(x: number, row: number[]): boolean { let inside = false; for (const c of row) if (x < c) inside = !inside; return inside; }

/**
 * Meet de gebouwhoogte als het 90e percentiel van (oppervlak - maaiveld) binnen de contour.
 * Geeft null terug onder 2 m: dan stond het gebouw er nog niet bij de lidarvlucht.
 */
export function measureHeight(polygons: Ring[][], surface: Heightfield, ground: Heightfield): number | null {
  const values: number[] = [];
  const { step, size, n } = surface;
  for (const [outer, ...holes] of polygons) {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [x, z] of outer) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
    const cell = (v: number) => (v / size + 0.5) * (n - 1);
    for (let j = Math.max(0, Math.ceil(cell(z0))); j <= Math.min(n - 1, Math.floor(cell(z1))); j++) {
      const z = j * step - size / 2, row = crossings(z, outer), gaps = holes.map((h) => crossings(z, h));
      for (let i = Math.max(0, Math.ceil(cell(x0))); i <= Math.min(n - 1, Math.floor(cell(x1))); i++) {
        const x = i * step - size / 2;
        if (inRow(x, row) && !gaps.some((h) => inRow(x, h))) values.push(surface.data[j * n + i] - ground.sample(x, z));
      }
    }
    // Zeer kleine gebouwen vallen soms tussen de rasterpunten.
    if (!values.length && Math.abs(x0 + x1) < size && Math.abs(z0 + z1) < size) { const x = (x0 + x1) / 2, z = (z0 + z1) / 2; values.push(surface.sample(x, z) - ground.sample(x, z)); }
  }
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  const h = values[Math.floor((values.length - 1) * 0.9)];
  return h >= 2 ? Math.round(h * 10) / 10 : null;
}

export function parseOsm(elements: OsmElement[], frame: Frame, fallbackHeight: number): OsmData {
  const data: OsmData = { buildings: [], ways: [], areas: [], trees: [] };
  const project = (g: OsmPoint[]): Ring => g.map((p) => frame.toScene(p.lon, p.lat));
  const inside = (x: number, z: number) => Math.abs(x) <= frame.half && Math.abs(z) <= frame.half;
  const polygonsOf = (el: OsmElement): Ring[][] => {
    if (el.type === 'way') return el.geometry ? joinRings([project(el.geometry)]).map((r) => [r]) : [];
    const pick = (role: RegExp) => joinRings((el.members ?? []).filter((m) => m.type === 'way' && role.test(m.role) && m.geometry).map((m) => project(m.geometry!)));
    const holes = pick(/^inner$/);
    return pick(/^(outer|outline|)$/).map((o) => [o, ...holes.filter((h) => pointInRing(h[0][0], h[0][1], o))]);
  };
  const parts: Building[] = [];
  for (const el of elements) {
    const t = el.tags ?? {};
    if (el.type === 'node') {
      if (t.natural === 'tree') { const p = frame.toScene(el.lon!, el.lat!); if (inside(...p)) data.trees.push(p); }
      continue;
    }
    if (t.building || t['building:part']) {
      if (t.building === 'no' || t['building:part'] === 'no') continue;
      const polygons = polygonsOf(el).filter(([o]) => inside(o.reduce((s, p) => s + p[0], 0) / o.length, o.reduce((s, p) => s + p[1], 0) / o.length));
      if (!polygons.length) continue;
      const address = t['addr:street'] ? `${t['addr:street']} ${t['addr:housenumber'] ?? ''}`.trim() : '';
      const b: Building = { id: `${el.type}/${el.id}`, name: t.name || address || 'Gebouw', polygons, ...buildingHeight(t, fallbackHeight) };
      (t['building:part'] ? parts : data.buildings).push(b);
    } else if (t.highway && el.geometry) {
      const path = /^(footway|path|cycleway|steps|pedestrian|track|bridleway)$/.test(t.highway);
      const width = metres(t.width) ?? ({ motorway: 14, trunk: 12, primary: 9, secondary: 8, tertiary: 7, residential: 5.5, service: 3.5 } as Record<string, number>)[t.highway] ?? (path ? 2 : 5);
      data.ways.push({ kind: path ? 'path' : 'road', width, points: project(el.geometry) });
    } else if (t.railway && el.geometry) data.ways.push({ kind: 'rail', width: 3, points: project(el.geometry) });
    else if (t.waterway && el.geometry && t.waterway !== 'riverbank') data.ways.push({ kind: 'water', width: metres(t.width) ?? ({ river: 15, canal: 15, stream: 2.5 } as Record<string, number>)[t.waterway] ?? 1.5, points: project(el.geometry) });
    else if (t.natural === 'water' || t.waterway === 'riverbank') data.areas.push({ kind: 'water', polygons: polygonsOf(el) });
    else if (t.landuse === 'forest' || t.natural === 'wood') data.areas.push({ kind: 'forest', polygons: polygonsOf(el) });
    else if (t.leisure || t.landuse) data.areas.push({ kind: 'green', polygons: polygonsOf(el) });
  }
  // Waar gebouwdelen gekarteerd zijn, vervangen ze de contour van het geheel.
  const centre = (b: Building): [number, number] => { const o = b.polygons[0][0]; return [o.reduce((s, p) => s + p[0], 0) / o.length, o.reduce((s, p) => s + p[1], 0) / o.length]; };
  data.buildings = data.buildings.filter((b) => !parts.some((p) => b.polygons.some(([o]) => pointInRing(...centre(p), o)) && !p.estimated)).concat(parts.filter((p) => !p.estimated));
  return data;
}

/**
 * Leest een Overpass-antwoord. Een overbelaste server stuurt soms een XML- of HTML-pagina met status 200,
 * of geldige JSON met een `remark` en een onvolledige lijst; beide zijn fouten.
 */
export function readOverpass(text: string, host: string): OsmElement[] {
  let json: { elements?: OsmElement[]; remark?: string };
  try { json = JSON.parse(text); } catch {
    const detail = /Error<\/strong>\s*:?\s*([^<]+)/i.exec(text)?.[1].trim() ?? '';
    if (/too busy|timeout|timed out|rate_limited|dispatcher/i.test(detail)) throw new Error(`${host} is overbelast.`);
    if (/no such file|osm3s/i.test(detail)) throw new Error(`${host} heeft een storing.`);
    throw new Error(`${host} stuurde geen kaartgegevens${detail ? ` (${detail.slice(0, 160)})` : ''}.`);
  }
  if (json.remark && /error/i.test(json.remark)) throw new Error(`${host} brak de zoekopdracht af (${json.remark.slice(0, 160)}).`);
  if (!Array.isArray(json.elements)) throw new Error(`${host} stuurde geen kaartgegevens.`);
  return json.elements;
}

/**
 * Vraagt hetzelfde aan meerdere servers: de volgende start na `delay` ms, of meteen als een vorige faalt.
 * Het eerste goede antwoord wint en breekt de andere vragen af.
 */
export function firstAnswer<T, R>(items: T[], ask: (item: T, signal: AbortSignal) => Promise<R>, delay: number, signal?: AbortSignal): Promise<R> {
  return new Promise((resolve, reject) => {
    const abort = new AbortController(), errors: string[] = [];
    let next = 0, open = 0, timer: ReturnType<typeof setTimeout> | undefined;
    const end = (finish: () => void) => { clearTimeout(timer); signal?.removeEventListener('abort', cancel); abort.abort(); finish(); };
    const cancel = () => end(() => reject(signal!.reason));
    const start = () => {
      clearTimeout(timer);
      if (abort.signal.aborted || next >= items.length) return;
      const item = items[next++]; open++;
      if (next < items.length) timer = setTimeout(start, delay);
      ask(item, abort.signal).then((r) => { if (!abort.signal.aborted) end(() => resolve(r)); }, (e) => {
        if (abort.signal.aborted) return;
        open--; errors.push(e instanceof Error ? e.message : String(e));
        if (next < items.length) start(); else if (!open) end(() => reject(new Error([...new Set(errors)].join(' '))));
      });
    };
    if (signal?.aborted) { reject(signal.reason); return; }
    signal?.addEventListener('abort', cancel, { once: true });
    start();
  });
}

// Bewaren in de browser ----------------------------------------------------------
// Een antwoord van OpenStreetMap blijft bruikbaar voor hetzelfde gebied en voor elk gebied dat erin past.

const CACHE = 'terreinmodel.osm.v1', KEEP = 20, FRESH = 30 * 86400_000, MARGIN = 0.0001;
type Box = { s: number; w: number; n: number; e: number };
const boxOf = (frame: Frame): Box => { const b = frame.bounds('EPSG:4326'); return { s: b.minY, w: b.minX, n: b.maxY, e: b.maxX }; };
const keyOf = (b: Box) => `https://osm.terreinmodel.invalid/?${new URLSearchParams(Object.entries(b).map(([k, v]) => [k, v.toFixed(6)]))}`;
const readKey = (url: string): Box => { const q = new URL(url).searchParams, v = (k: string) => Number(q.get(k)); return { s: v('s'), w: v('w'), n: v('n'), e: v('e') }; };
/** Past het gebied, op een tiental meter na, in wat bewaard is? */
export const covers = (big: Box, small: Box): boolean => big.s <= small.s + MARGIN && big.w <= small.w + MARGIN && big.n >= small.n - MARGIN && big.e >= small.e - MARGIN;
const store = async () => (typeof caches === 'undefined' ? null : caches.open(CACHE).catch(() => null));

export interface Dated { data: OsmData; /** Tijdstip waarop de server de gegevens gaf. */ date: number }
export async function cachedOsm(frame: Frame, fallbackHeight: number, maxAge = FRESH): Promise<Dated | null> {
  try {
    const cache = await store(), wanted = boxOf(frame);
    if (!cache) return null;
    let best: { url: string; size: number } | null = null;
    for (const { url } of await cache.keys()) { const b = readKey(url), size = (b.n - b.s) * (b.e - b.w); if (covers(b, wanted) && (!best || size < best.size)) best = { url, size }; }
    const res = best && (await cache.match(best.url)), date = Number(res?.headers.get('x-date'));
    if (!res || !(Date.now() - date < maxAge)) return null;
    return { data: parseOsm((await res.json()).elements, frame, fallbackHeight), date };
  } catch { return null; }
}
async function keep(frame: Frame, text: string): Promise<void> {
  try {
    const cache = await store();
    if (!cache) return;
    const key = keyOf(boxOf(frame));
    await cache.delete(key);
    await cache.put(key, new Response(text, { headers: { 'content-type': 'application/json', 'x-date': String(Date.now()) } }));
    const keys = await cache.keys();
    for (const k of keys.slice(0, Math.max(0, keys.length - KEEP))) await cache.delete(k);
  } catch { /* opslag vol of geblokkeerd: dan zonder */ }
}

/** De server die laatst antwoordde, staat de volgende keer vooraan. */
const LAST = 'terreinmodel.osm.server';
function servers(): string[] {
  let last: string | null = null;
  try { last = localStorage.getItem(LAST); } catch { /* zonder voorkeur */ }
  return [...ENDPOINTS].sort((a, b) => Number(b === last) - Number(a === last));
}

export async function loadOsm(frame: Frame, fallbackHeight: number, signal?: AbortSignal): Promise<Dated> {
  const b = boxOf(frame), large = frame.half > 1500;
  const box = [b.s, b.w, b.n, b.e].map((v) => v.toFixed(6)).join(',');
  // Een server laat een vraag vlotter toe als ze weinig tijd en geheugen reserveert.
  const query = `[out:json][timeout:${large ? 60 : 25}]${large ? '' : '[maxsize:134217728]'}[bbox:${box}];(way[building];relation[building];way["building:part"];relation["building:part"];way[highway][area!=yes];way[railway~"^(rail|tram|light_rail)$"];way[waterway];relation[waterway=riverbank];way[natural~"^(water|wood)$"];relation[natural~"^(water|wood)$"];way[landuse~"^(forest|grass|meadow|recreation_ground|village_green|cemetery)$"];relation[landuse=forest];way[leisure~"^(park|garden|pitch)$"];node[natural=tree];);out geom;`;
  return firstAnswer(servers(), async (url, stop) => {
    try {
      const res = await fetchChecked(url, { method: 'POST', body: new URLSearchParams({ data: query }), signal: stop, timeout: large ? 70000 : 30000 });
      const text = await res.text(), elements = readOverpass(text, new URL(url).host);
      try { localStorage.setItem(LAST, url); } catch { /* zonder voorkeur */ }
      void keep(frame, text);
      return { data: parseOsm(elements, frame, fallbackHeight), date: Date.now() };
    } catch (e) { if (!stop.aborted) console.warn('Overpass', url, e); throw e; }
  }, HEAD_START, signal);
}

export interface Place { label: string; lon: number; lat: number }
export async function geocode(query: string, signal?: AbortSignal): Promise<Place[]> {
  const coords = /^\s*(-?\d+[.,]\d+)\s*[,;\s]\s*(-?\d+[.,]\d+)\s*$/.exec(query);
  if (coords) {
    const [lat, lon] = [coords[1], coords[2]].map((v) => Number(v.replace(',', '.')));
    if (Math.abs(lat) <= 85 && Math.abs(lon) <= 180) return [{ label: `${lat}, ${lon}`, lat, lon }];
  }
  const url = `https://nominatim.openstreetmap.org/search?${new URLSearchParams({ q: query, format: 'jsonv2', limit: '6', 'accept-language': 'nl' })}`;
  const json = (await (await fetchChecked(url, { signal, timeout: 15000 })).json()) as { display_name: string; lat: string; lon: string }[];
  return json.map((r) => ({ label: r.display_name, lat: Number(r.lat), lon: Number(r.lon) }));
}
