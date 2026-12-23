import type { Frame } from '../geo/frame';
import { fetchChecked, withParams } from './http';
import type { LayerConfig } from './types';

/** Een rij uit de legende: een staal van 60 op 60 pixels, zodat arceringen zichtbaar zijn, en de naam. */
export interface LegendRow { icon: HTMLCanvasElement; label: string }
/** Hoogte van een rij in de pdf. */
export const ROW = 20;
const ICON = 60;

const codeOf = (c: LayerConfig) => (c.crs && c.crs !== 'EPSG:4326' && c.crs !== 'CRS:84' ? c.crs : 'EPSG:3857');
/** Vraagt een legende met enkel de klassen in het gebied. GeoServer kent die opties, andere servers negeren ze. */
export function localLegend(c: LayerConfig, frame: Frame, extra: Record<string, string> = {}): string | null {
  if (c.kind !== 'wms' || !c.legend || !/request=getlegendgraphic/i.test(c.legend)) return null;
  const u = new URL(c.legend), crs = codeOf(c), b = frame.bounds(crs);
  for (const key of [...u.searchParams.keys()]) if (/^(srs|crs|bbox|srcwidth|srcheight)$/i.test(key) || Object.keys(extra).some((k) => k.toLowerCase() === key.toLowerCase())) u.searchParams.delete(key);
  const own = [...u.searchParams].find(([key]) => /^legend_options$/i.test(key));
  if (own) u.searchParams.delete(own[0]);
  for (const [key, v] of Object.entries({ SRS: crs, CRS: crs, BBOX: [b.minX, b.minY, b.maxX, b.maxY].map((x) => x.toFixed(2)).join(','), SRCWIDTH: '800', SRCHEIGHT: '800', LEGEND_OPTIONS: `${own?.[1] ? `${own[1]};` : ''}hideEmptyRules:true`, ...extra })) u.searchParams.set(key, v);
  return u.href;
}

/** De klassen in dezelfde volgorde als de rijen van het beeld. Null als de legende geen loutere codes toont. */
export function legendCodes(json: unknown): string[] | null {
  const layers = (json as { Legend?: { rules?: { title?: string; filter?: string }[] }[] })?.Legend;
  if (!Array.isArray(layers) || layers.length !== 1 || !Array.isArray(layers[0].rules)) return null;
  const codes = layers[0].rules.map((r) => /\blegende = '([^']+)'/.exec(r.filter ?? '')?.[1] ?? '');
  return codes.length && codes.every(Boolean) && layers[0].rules.every((r, i) => (r.title ?? codes[i]) === codes[i]) ? codes : null;
}
/** Meest voorkomende naam per code. */
export function codeNames(list: { legende?: unknown; svnaam?: unknown }[]): Map<string, string> {
  const count = new Map<string, Map<string, number>>();
  for (const { legende, svnaam } of list) {
    const code = String(legende ?? ''), name = String(svnaam ?? '').trim();
    if (!code || !name) continue;
    const m = count.get(code) ?? new Map<string, number>();
    m.set(name, (m.get(name) ?? 0) + 1); count.set(code, m);
  }
  return new Map([...count].map(([code, m]) => [code, [...m].sort((a, b) => b[1] - a[1])[0][0]]));
}

/**
 * De plannen van het Departement Omgeving tonen in hun legende enkel codes, zoals "0100". De naam staat wel bij de objecten.
 * Geeft null als de laag zo niet werkt; dan volstaat het beeld van de dienst.
 */
export async function namedLegend(c: LayerConfig, frame: Frame): Promise<LegendRow[] | null> {
  const picture = localLegend(c, frame, { WIDTH: String(ICON), HEIGHT: String(ICON) }), rules = localLegend(c, frame, { FORMAT: 'application/json' });
  if (!picture || !rules || !/\/wms\b/i.test(c.url)) return null;
  const crs = codeOf(c), b = frame.bounds(crs), get = (url: string) => fetchChecked(url, { timeout: 12000 });
  const codes = legendCodes(await (await get(rules)).json());
  if (!codes) return null;
  const wfs = withParams(c.url.replace(/\/wms\b/i, '/wfs').split('?')[0], {
    SERVICE: 'WFS', VERSION: '2.0.0', REQUEST: 'GetFeature', TYPENAMES: c.name, PROPERTYNAME: 'legende,svnaam', COUNT: '5000', OUTPUTFORMAT: 'application/json', BBOX: `${[b.minX, b.minY, b.maxX, b.maxY].map((x) => x.toFixed(2)).join(',')},${crs}`,
  });
  const [img, found] = await Promise.all([get(picture).then((r) => r.blob()).then((x) => createImageBitmap(x)), get(wfs).then((r) => r.json() as Promise<{ features?: { properties: Record<string, unknown> }[] }>)]);
  const props = (found.features ?? []).map((f) => f.properties), names = codeNames(props), here = new Set(props.map((x) => String(x.legende ?? '')));
  if (!names.size || img.height !== codes.length * ICON) return null;
  const rows: LegendRow[] = [], seen = new Set<string>();
  codes.forEach((code, i) => {
    // De dienst rekent met een ruimere rand dan het gebied.
    if (props.length < 5000 && !here.has(code)) return;
    const icon = document.createElement('canvas'); icon.width = icon.height = ICON;
    icon.getContext('2d')!.drawImage(img, 0, i * ICON, ICON, ICON, 0, 0, ICON, ICON);
    // De dienst noemt elke klasse per schaalniveau; enkel een ander staal is een nieuwe rij.
    const key = `${code}|${icon.toDataURL()}`;
    if (seen.has(key)) return;
    seen.add(key); rows.push({ icon, label: names.get(code) ?? `Code ${code}` });
  });
  return rows;
}

const kept = new WeakMap<Frame, Map<string, LegendRow[] | null | 'busy'>>();
/** Namen voor het paneel: haalt ze eenmaal per gebied op en meldt wanneer ze er zijn. */
export function legendRows(c: LayerConfig, frame: Frame, done: () => void): LegendRow[] | null {
  let m = kept.get(frame);
  if (!m) kept.set(frame, (m = new Map()));
  const key = `${c.legend}|${c.name}`, had = m.get(key);
  if (had !== undefined) return had === 'busy' ? null : had;
  m.set(key, 'busy');
  void namedLegend(c, frame).catch((e) => { console.warn('Legende', e); return null; }).then((rows) => { m!.set(key, rows); if (rows) done(); });
  return null;
}
