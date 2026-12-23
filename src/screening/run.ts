import { fetchChecked, withParams } from '../services/http';
import type { Feature } from '../services/types';
import { polygonsOf } from '../services/vector';
import { openRing, StudyArea, type Box } from './area';
import { formatDate, repairText, safeLink, THEMES, type Theme } from './themes';

export interface Row { label: string; area: number; share: number; count: number; phase: string; date: string; link?: string }
export interface Result { theme: Theme; status: 'found' | 'none' | 'error' | 'skipped'; rows: Row[]; message?: string }

const PAGE = { wfs: 5000, arcgis: 1000 };
const MAX_PAGES = { wfs: 6, arcgis: 16 };
/** Overlap onder een halve vierkante meter is afronding, geen ligging in de zone. */
const MIN_AREA = 0.5;

const boxText = (b: Box, margin = 0) => [b.minX - margin, b.minY - margin, b.maxX + margin, b.maxY + margin].map((v) => v.toFixed(2)).join(',');

export function requestUrl(t: Theme, box: Box, page: number): string {
  const { kind, url, name } = t.source;
  if (kind === 'arcgis') return withParams(`${url}/${name}/query`, {
    where: 'gridcode>0', geometry: boxText(box), geometryType: 'esriGeometryEnvelope', inSR: '31370', outSR: '31370', spatialRel: 'esriSpatialRelIntersects', outFields: 'gridcode',
    returnGeometry: 'true', geometryPrecision: '2', orderByFields: 'OBJECTID', resultOffset: String(page * PAGE.arcgis), resultRecordCount: String(PAGE.arcgis), f: 'geojson',
  });
  const crs = 'urn:ogc:def:crs:EPSG::31370';
  return withParams(url, {
    SERVICE: 'WFS', VERSION: '2.0.0', REQUEST: 'GetFeature', TYPENAMES: name, OUTPUTFORMAT: 'application/json', SRSNAME: crs, BBOX: `${boxText(box)},${crs}`, COUNT: String(PAGE.wfs),
    ...(page ? { STARTINDEX: String(page * PAGE.wfs) } : {}),
  });
}

async function fetchPage(t: Theme, box: Box, page: number, signal?: AbortSignal): Promise<Feature[]> {
  const url = requestUrl(t, box, page), host = new URL(url).host;
  const text = await (await fetchChecked(url, { signal, timeout: 40000 })).text();
  let json: { features?: Feature[]; error?: { message?: string } };
  try { json = JSON.parse(text); } catch {
    const detail = /ExceptionText>\s*([^<]+)/.exec(text)?.[1].trim();
    throw new Error(`${host} gaf geen kaartvlakken terug${detail ? `: ${detail.slice(0, 160)}` : ''}.`);
  }
  if (json.error) throw new Error(`${host} meldt: ${json.error.message || 'onbekende fout'}`);
  if (!Array.isArray(json.features)) throw new Error(`${host} gaf geen kaartvlakken terug.`);
  return json.features;
}

/** Haalt alle bladzijden op. Een onvolledig antwoord is een fout: een te kleine oppervlakte zou misleiden. */
async function fetchAll(t: Theme, box: Box, signal?: AbortSignal): Promise<Feature[]> {
  const { kind } = t.source;
  const out: Feature[] = [];
  for (let page = 0; page < MAX_PAGES[kind]; page++) {
    const list = await fetchPage(t, box, page, signal);
    out.push(...list);
    if (list.length < PAGE[kind]) return out;
  }
  throw new Error('Te veel objecten voor een volledige berekening. Kies een kleiner gebied.');
}

/** Verdeelt het gebied over de zones van een laag. Vlakken met hetzelfde opschrift en dezelfde bron worden samengeteld. */
export function summarize(t: Theme, features: Feature[], study: StudyArea): Row[] {
  const rows = new Map<string, Row>();
  for (const f of features) {
    const label = repairText(t.label(f.properties ?? {}));
    if (!label) continue;
    const area = polygonsOf(f.geometry).reduce((s, p) => s + study.overlap(p.map(openRing)), 0);
    if (area < MIN_AREA) continue;
    const link = safeLink(t.link?.(f.properties ?? {})), date = formatDate(t.date?.(f.properties ?? {})), phase = t.phase?.(f.properties ?? {}) ?? '';
    const key = `${label}|${link ?? ''}|${date}|${phase}`;
    const row = rows.get(key) ?? { label, area: 0, share: 0, count: 0, phase, date, link };
    row.area += area; row.count++;
    rows.set(key, row);
  }
  return [...rows.values()].map((r) => ({ ...r, share: r.area / study.area })).sort((a, b) => b.area - a.area);
}

export async function runTheme(t: Theme, study: StudyArea, signal?: AbortSignal): Promise<Result> {
  if (t.maxHa && study.area > t.maxHa * 1e4) return { theme: t, status: 'skipped', rows: [], message: `Enkel voor gebieden tot ${t.maxHa} ha.` };
  let error: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const rows = summarize(t, await fetchAll(t, study.box, signal), study);
      return { theme: t, status: rows.length ? 'found' : 'none', rows };
    } catch (e) { if (signal?.aborted) throw e; error = e; }
  }
  return { theme: t, status: 'error', rows: [], message: error instanceof Error ? error.message : String(error) };
}

/** Bevraagt de lagen met hoogstens zes tegelijk, om de bronnen niet te overbelasten. */
export async function runAll(study: StudyArea, themes: Theme[], progress: (done: number, total: number) => void, signal?: AbortSignal): Promise<Result[]> {
  const out: Result[] = new Array(themes.length);
  let next = 0, done = 0;
  const work = async () => { while (next < themes.length) { const i = next++; out[i] = await runTheme(themes[i], study, signal); progress(++done, themes.length); } };
  await Promise.all(Array.from({ length: 6 }, work));
  return out;
}

/** Perceel uit het GRB op een punt in Lambert 72. */
export async function parcelAt(x: number, y: number, signal?: AbortSignal): Promise<{ id: string; rings: [number, number][][] } | null> {
  const adp = THEMES.find((t) => t.id === 'grb_adp')!;
  const features = await fetchPage(adp, { minX: x - 1, minY: y - 1, maxX: x + 1, maxY: y + 1 }, 0, signal);
  for (const f of features) for (const p of polygonsOf(f.geometry)) {
    const rings = p.map(openRing);
    if (new StudyArea([rings]).contains(x, y)) return { id: String(f.properties?.CAPAKEY ?? f.id ?? 'Perceel'), rings };
  }
  return null;
}
