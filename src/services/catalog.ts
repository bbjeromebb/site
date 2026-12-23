import { fetchChecked } from './http';
import type { LayerCandidate, LayerKind } from './types';

/** Metadatacatalogus van Digitaal Vlaanderen, de bron achter de Vlaamse datavindplaats. */
const CATALOG = 'https://metadata.vlaanderen.be/srv';
export const PAGE = 15;

export interface CatalogService { kind: LayerKind; url: string; names: string[] }
export interface CatalogItem { id: string; title: string; organisation: string; abstract: string; page: string; image?: CatalogService; vector?: CatalogService }

interface Text { default?: string }
interface Link { protocol?: string; urlObject?: Text; nameObject?: Text }
interface Hit { _id: string; _source: { resourceTitleObject?: Text; resourceAbstractObject?: Text; OrgObject?: Text | Text[]; link?: Link | Link[] } }

const list = <T>(v: T | T[] | undefined): T[] => (Array.isArray(v) ? v : v ? [v] : []);

/** Elk woord moet voorkomen, ook als begin van een langer woord. */
export function catalogQuery(text: string, from = 0): object | null {
  const words = text.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean).slice(0, 8);
  if (!words.length) return null;
  return {
    from, size: PAGE, track_total_hits: true, _source: ['resourceTitleObject.default', 'resourceAbstractObject.default', 'OrgObject', 'link'],
    query: { bool: {
      must: [{ simple_query_string: { query: words.map((w) => `(${w} | ${w}*)`).join(' '), fields: ['resourceTitleObject.default^6', 'tag.default^3', 'resourceAbstractObject.default'], default_operator: 'and' } }],
      filter: [{ prefix: { linkProtocol: 'OGC:' } }, { terms: { resourceType: ['dataset', 'series'] } }],
    } },
  };
}

const KINDS: [RegExp, LayerKind][] = [[/^OGC:WMS\b/i, 'wms'], [/^OGC:WMTS\b/i, 'wmts'], [/^OGC:WFS\b/i, 'wfs'], [/^OGC:OGC-API-Features/i, 'ogcapi']];

/** Leest de bruikbare kaartdiensten uit een catalogusfiche. */
export function readHit(hit: Hit): CatalogItem {
  const s = hit._source;
  const services = new Map<LayerKind, CatalogService>();
  for (const l of list(s.link)) {
    const kind = KINDS.find(([r]) => r.test(l.protocol ?? ''))?.[1];
    // De app draait op https; oude fiches vermelden soms nog http.
    const url = (l.urlObject?.default ?? '').trim().replace(/^http:\/\//i, 'https://');
    if (!kind || !URL.canParse(url) || !url.startsWith('https://')) continue;
    const found = services.get(kind) ?? { kind, url, names: [] };
    services.set(kind, found);
    const params = [...new URL(url).searchParams].filter(([k]) => /^(layers?|typenames?)$/i.test(k)).map(([, v]) => v);
    const collection = kind === 'ogcapi' ? /\/collections\/([^/?#]+)/.exec(url)?.[1] : undefined;
    for (const n of [...params, collection && decode(collection), l.nameObject?.default].flatMap((v) => (v ? v.split(',') : []))) if (n.trim() && !found.names.includes(n.trim())) found.names.push(n.trim());
  }
  return {
    id: hit._id, title: s.resourceTitleObject?.default ?? 'Zonder titel', abstract: s.resourceAbstractObject?.default ?? '',
    organisation: [...new Set(list(s.OrgObject).map((o) => o.default).filter(Boolean))].join(', '),
    page: `${CATALOG}/dut/catalog.search#/metadata/${encodeURIComponent(hit._id)}`,
    image: services.get('wms') ?? services.get('wmts'), vector: services.get('wfs') ?? services.get('ogcapi'),
  };
}
const decode = (v: string) => { try { return decodeURIComponent(v); } catch { return v; } };

export async function searchCatalog(text: string, from: number, signal?: AbortSignal): Promise<{ total: number; items: CatalogItem[] }> {
  const query = catalogQuery(text, from);
  if (!query) return { total: 0, items: [] };
  const res = await fetchChecked(`${CATALOG}/api/search/records/_search`, { method: 'POST', signal, timeout: 20000, headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(query) });
  const json = await res.json() as { hits?: { total?: { value: number }; hits?: Hit[] } };
  if (!json.hits?.hits) throw new Error('De catalogus gaf een onverwacht antwoord.');
  return { total: json.hits.total?.value ?? json.hits.hits.length, items: json.hits.hits.map(readHit).filter((i) => i.image || i.vector) };
}

/** Zoekt de lagen uit de fiche in de dienst zelf. Fiches laten het voorvoegsel van de werkruimte soms weg. */
export function matchLayers(layers: LayerCandidate[], names: string[]): LayerCandidate[] {
  const exact = layers.filter((l) => l.name && names.includes(l.name));
  if (exact.length) return exact;
  const plain = (n: string) => n.toLowerCase().replace(/^.*:/, '');
  const wanted = new Set(names.map(plain));
  return layers.filter((l) => l.name && wanted.has(plain(l.name)));
}
