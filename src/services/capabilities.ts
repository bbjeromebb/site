import { isGeographic, isKnownCrs, normalizeCrs } from '../geo/frame';
import { fetchChecked, stripOgcParams, withParams } from './http';
import type { LayerCandidate, LayerKind, ServiceInfo, TileMatrix, VectorStyle, ExtrudeConfig } from './types';

const PREFERRED_CRS = ['EPSG:3857', 'EPSG:900913', 'EPSG:31370', 'EPSG:3812', 'EPSG:25831', 'EPSG:4326', 'OGC:CRS84', 'EPSG:4258'];
const PALETTE = ['#c2410c', '#0f766e', '#7c3aed', '#b91c1c', '#1d4ed8', '#4d7c0f'];
let paletteIndex = 0;

export const defaultVector = (): VectorStyle => ({ color: PALETTE[paletteIndex++ % PALETTE.length], fill: true, width: 1.5 });
export const defaultExtrude = (): ExtrudeConfig => ({ enabled: false, attribute: '', mode: 'relative', fallback: 6 });

const children = (el: Element, name: string) => [...el.children].filter((c) => c.localName === name);
const child = (el: Element | undefined, ...path: string[]): Element | undefined => {
  let cur = el;
  for (const p of path) cur = cur ? children(cur, p)[0] : undefined;
  return cur;
};
const text = (el: Element | undefined, ...path: string[]) => child(el, ...path)?.textContent?.trim() ?? '';
const descendants = (el: Element | Document, name: string) => [...el.getElementsByTagNameNS('*', name)];
const href = (el: Element | undefined) => el?.getAttribute('xlink:href') ?? el?.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ?? '';

export function parseXml(source: string): Document {
  const doc = new DOMParser().parseFromString(source, 'text/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('De dienst gaf geen geldige XML terug.');
  const exception = descendants(doc, 'ExceptionText')[0] ?? descendants(doc, 'ServiceException')[0];
  if (exception) throw new Error(`De dienst meldt: ${exception.textContent?.trim() || 'onbekende fout'}`);
  return doc;
}

export function pickCrs(available: string[]): string | null {
  const set = available.map(normalizeCrs).filter((c): c is string => Boolean(c));
  return PREFERRED_CRS.find((c) => set.includes(c)) ?? set.find(isKnownCrs) ?? null;
}

/** http-diensten worden op een https-pagina geblokkeerd; volg dan het protocol van het ingevoerde adres. */
function matchProtocol(url: string, base: string): string {
  try {
    const u = new URL(url, base);
    if (u.protocol === 'http:' && new URL(base).protocol === 'https:') u.protocol = 'https:';
    return u.toString();
  } catch { return base; }
}

export function parseWms(xml: string, url: string): ServiceInfo {
  const doc = parseXml(xml);
  const root = doc.documentElement;
  if (!/WMS_Capabilities|WMT_MS_Capabilities/.test(root.localName)) throw new Error('Dit is geen WMS-capabilities-document.');
  const version = root.getAttribute('version') ?? '1.3.0';
  const service = child(root, 'Service');
  const capability = child(root, 'Capability');
  const getMap = child(capability, 'Request', 'GetMap');
  const formats = getMap ? children(getMap, 'Format').map((f) => f.textContent?.trim() ?? '') : [];
  const format = ['image/png', 'image/png; mode=8bit', 'image/png8', 'image/jpeg'].find((f) => formats.includes(f)) ?? 'image/png';
  const online = getMap && href(descendants(getMap, 'OnlineResource')[0]);
  const infoRequest = child(capability, 'Request', 'GetFeatureInfo');
  const infoFormats = infoRequest ? children(infoRequest, 'Format').map((f) => f.textContent?.trim() ?? '') : [];
  const maxSize = Math.min(Number(text(service, 'MaxWidth')) || 4096, Number(text(service, 'MaxHeight')) || 4096);
  const warnings: string[] = [];
  const layers: LayerCandidate[] = [];
  const walk = (el: Element, inheritedCrs: string[], inheritedQuery: boolean) => {
    const own = [...children(el, 'CRS'), ...children(el, 'SRS')].flatMap((c) => (c.textContent ?? '').trim().split(/\s+/));
    const all = [...inheritedCrs, ...own];
    const q = el.getAttribute('queryable');
    const queryable = q === null ? inheritedQuery : q === '1' || q === 'true';
    const name = text(el, 'Name');
    if (name) {
      const crs = pickCrs(all);
      const title = text(el, 'Title') || name;
      if (!crs) warnings.push(`${title}: geen ondersteund coördinatenstelsel.`);
      else layers.push({
        name, title, abstract: text(el, 'Abstract'),
        config: {
          kind: 'wms', title, name, url: matchProtocol(online || url, url), version, crs, format, style: '', queryable, infoFormats, maxSize,
          legend: matchProtocol(href(child(el, 'Style', 'LegendURL', 'OnlineResource')) || '', url) || undefined,
          attribution: text(el, 'Attribution', 'Title') || text(service, 'Title'),
        },
      });
      const last = layers[layers.length - 1];
      if (last && !child(el, 'Style', 'LegendURL')) last.config.legend = undefined;
    }
    for (const c of children(el, 'Layer')) walk(c, all, queryable);
  };
  if (capability) for (const l of children(capability, 'Layer')) walk(l, [], false);
  return { kind: 'wms', title: text(service, 'Title') || 'WMS', layers, warnings };
}

export function parseWmts(xml: string, url: string): ServiceInfo {
  const doc = parseXml(xml);
  const root = doc.documentElement;
  const contents = child(root, 'Contents');
  if (root.localName !== 'Capabilities' || !contents) throw new Error('Dit is geen WMTS-capabilities-document.');
  const sets = new Map<string, { crs: string; matrices: TileMatrix[] }>();
  for (const s of children(contents, 'TileMatrixSet')) {
    const crs = normalizeCrs(text(s, 'SupportedCRS'));
    if (!crs || !isKnownCrs(crs)) continue;
    // Volgens de WMTS-norm: pixelgrootte 0,28 mm, omgerekend naar kaarteenheden.
    const unit = isGeographic(crs) ? 111319.49079327358 : 1;
    const flip = /EPSG/.test(crs) && isGeographic(crs);
    sets.set(text(s, 'Identifier'), {
      crs,
      matrices: children(s, 'TileMatrix').map((m) => {
        const [a, b] = text(m, 'TopLeftCorner').split(/\s+/).map(Number);
        return {
          id: text(m, 'Identifier'), metersPerUnitPixel: (Number(text(m, 'ScaleDenominator')) * 0.00028) / unit,
          originX: flip ? b : a, originY: flip ? a : b,
          tileWidth: Number(text(m, 'TileWidth')), tileHeight: Number(text(m, 'TileHeight')),
          cols: Number(text(m, 'MatrixWidth')), rows: Number(text(m, 'MatrixHeight')),
        };
      }).sort((p, q) => q.metersPerUnitPixel - p.metersPerUnitPixel),
    });
  }
  const operation = descendants(root, 'Operation').find((o) => o.getAttribute('name') === 'GetTile');
  const kvp = operation && descendants(operation, 'Get').find((g) => {
    const values = descendants(g, 'Value').map((v) => v.textContent?.trim());
    return !values.length || values.includes('KVP');
  });
  const warnings: string[] = [];
  const layers: LayerCandidate[] = [];
  for (const l of children(contents, 'Layer')) {
    const name = text(l, 'Identifier');
    const title = text(l, 'Title') || name;
    const links = children(l, 'TileMatrixSetLink').map((k) => text(k, 'TileMatrixSet')).filter((k) => sets.has(k));
    links.sort((p, q) => PREFERRED_CRS.indexOf(sets.get(p)!.crs) - PREFERRED_CRS.indexOf(sets.get(q)!.crs));
    if (!links.length) { warnings.push(`${title}: geen ondersteunde tegelmatrix.`); continue; }
    const set = sets.get(links[0])!;
    const formats = children(l, 'Format').map((f) => f.textContent?.trim() ?? '').filter((f) => f.startsWith('image/'));
    const format = formats.find((f) => f === 'image/png') ?? formats[0];
    if (!format) { warnings.push(`${title}: geen beeldformaat beschikbaar.`); continue; }
    const template = children(l, 'ResourceURL').find((r) => r.getAttribute('resourceType') === 'tile' && r.getAttribute('format') === format)?.getAttribute('template');
    const styles = children(l, 'Style');
    const style = text(styles.find((s) => s.getAttribute('isDefault') === 'true') ?? styles[0], 'Identifier');
    const dimensions: Record<string, string> = {};
    for (const d of children(l, 'Dimension')) dimensions[text(d, 'Identifier')] = text(d, 'Default') || text(d, 'Value');
    layers.push({
      name, title, abstract: text(l, 'Abstract'),
      config: {
        kind: 'wmts', title, name, url, attribution: text(root, 'ServiceIdentification', 'Title'),
        wmts: {
          crs: set.crs, matrixSet: links[0], matrices: set.matrices, style, format, dimensions,
          template: template ? template.replace(/^http:/, url.startsWith('https:') ? 'https:' : 'http:') : undefined,
          kvpUrl: matchProtocol(href(kvp) || stripOgcParams(url), url),
        },
      },
    });
  }
  return { kind: 'wmts', title: text(root, 'ServiceIdentification', 'Title') || 'WMTS', layers, warnings };
}

export function parseWfs(xml: string, url: string): ServiceInfo {
  const doc = parseXml(xml);
  const root = doc.documentElement;
  if (root.localName !== 'WFS_Capabilities') throw new Error('Dit is geen WFS-capabilities-document.');
  const version = root.getAttribute('version') ?? '2.0.0';
  const operation = descendants(root, 'Operation').find((o) => o.getAttribute('name') === 'GetFeature');
  const formats = operation
    ? children(operation, 'Parameter').filter((p) => p.getAttribute('name') === 'outputFormat').flatMap((p) => descendants(p, 'Value').map((v) => v.textContent?.trim() ?? ''))
    : [];
  // GeoServer van DOV vermeldt geo+json maar weigert het; application/json werkt overal.
  const json = formats.find((f) => /^application\/json\b/i.test(f)) ?? formats.find((f) => /^application\/geo\+json|^application\/vnd\.geo\+json/i.test(f)) ?? formats.find((f) => /json/i.test(f) && !/javascript|jsonp/i.test(f));
  const get = operation && descendants(operation, 'Get')[0];
  const layers: LayerCandidate[] = descendants(root, 'FeatureType').map((f) => {
    const name = text(f, 'Name');
    const available = ['DefaultCRS', 'DefaultSRS', 'OtherCRS', 'OtherSRS'].flatMap((t) => children(f, t).map((c) => c.textContent ?? ''));
    const title = text(f, 'Title') || name;
    return {
      name, title, abstract: text(f, 'Abstract'),
      config: {
        kind: 'wfs' as const, title, name, url: matchProtocol(href(get) || url, url), version, crs: pickCrs(available) ?? 'EPSG:4326', format: json ?? '',
        vector: defaultVector(), extrude: defaultExtrude(), attribution: text(root, 'ServiceIdentification', 'Title'),
      },
    };
  });
  const warnings = json ? [] : ['De dienst vermeldt geen GeoJSON; de app valt terug op GML.'];
  return { kind: 'wfs', title: text(root, 'ServiceIdentification', 'Title') || 'WFS', layers, warnings };
}

export function parseOgcApi(json: { title?: string; collections?: { id: string; title?: string; description?: string; itemType?: string }[] }, base: string): ServiceInfo {
  if (!Array.isArray(json.collections)) throw new Error('Geen OGC API-collecties gevonden.');
  return {
    kind: 'ogcapi', title: json.title ?? new URL(base).host, warnings: [],
    layers: json.collections.filter((c) => !c.itemType || c.itemType === 'feature').map((c) => ({
      name: c.id, title: c.title ?? c.id, abstract: c.description,
      config: { kind: 'ogcapi' as const, title: c.title ?? c.id, name: c.id, url: base, vector: defaultVector(), extrude: defaultExtrude() },
    })),
  };
}

export function detectKind(url: string): LayerKind | null {
  if (/\{z\}/i.test(url) && /\{x\}/i.test(url) && /\{-?y\}/i.test(url)) return 'xyz';
  const service = /[?&]service=(wms|wmts|wfs)\b/i.exec(url)?.[1].toLowerCase();
  if (service) return service as LayerKind;
  if (/\/(MapServer|ImageServer)\b/i.test(url)) return 'arcgis';
  if (/wmts/i.test(url)) return 'wmts';
  if (/wfs/i.test(url)) return 'wfs';
  if (/wms/i.test(url)) return 'wms';
  if (/\/ogc\/features|\/collections\b/i.test(url)) return 'ogcapi';
  return null;
}

export async function discover(rawUrl: string, kind: LayerKind, signal?: AbortSignal): Promise<ServiceInfo> {
  const url = rawUrl.trim();
  if (!/^https?:\/\//i.test(url)) throw new Error('Geef een volledig adres op, met https:// vooraan.');
  if (kind === 'xyz') {
    if (detectKind(url) !== 'xyz') throw new Error('Een XYZ-adres bevat {z}, {x} en {y}.');
    const title = new URL(url.replace(/[{}]/g, '')).host;
    return { kind, title, warnings: [], layers: [{ name: 'tegels', title, config: { kind, title, name: 'tegels', url } }] };
  }
  if (kind === 'arcgis') {
    const base = /^(.*\/(?:MapServer|ImageServer))/i.exec(url)?.[1];
    if (!base) throw new Error('Een ArcGIS-adres eindigt op MapServer of ImageServer.');
    const json = await (await fetchChecked(`${base}?f=json`, { signal })).json();
    if (json.error) throw new Error(`De dienst meldt: ${json.error.message ?? 'onbekende fout'}`);
    const title = json.mapName || json.name || json.documentInfo?.Title || new URL(base).host;
    const common = { kind, url: base, attribution: json.copyrightText || undefined, maxSize: Math.min(json.maxImageWidth ?? 4096, json.maxImageHeight ?? 4096) };
    const whole: LayerCandidate = { name: '', title: `${title} (alle lagen)`, config: { ...common, name: '', title } };
    const subs = (json.layers ?? []) as { id: number; name: string }[];
    return { kind, title, warnings: [], layers: [whole, ...subs.map((l) => ({ name: String(l.id), title: l.name, config: { ...common, name: String(l.id), title: l.name } }))] };
  }
  if (kind === 'ogcapi') {
    const base = url.split(/[?#]/)[0].replace(/\/collections.*$/i, '').replace(/\/$/, '');
    return parseOgcApi(await (await fetchChecked(`${base}/collections?f=json`, { signal, headers: { Accept: 'application/json' } })).json(), base);
  }
  const isDocument = /\.xml($|\?)/i.test(url);
  const service = kind.toUpperCase();
  const version = { wms: '1.3.0', wmts: '1.0.0', wfs: '2.0.0' }[kind as 'wms' | 'wmts' | 'wfs'];
  const base = isDocument ? url : stripOgcParams(url);
  const capabilities = isDocument ? url : withParams(base, { SERVICE: service, REQUEST: 'GetCapabilities', VERSION: version });
  const xml = await (await fetchChecked(capabilities, { signal })).text();
  const parse = { wms: parseWms, wmts: parseWmts, wfs: parseWfs }[kind as 'wms' | 'wmts' | 'wfs'];
  const info = parse(xml, base);
  if (!info.layers.length) throw new Error(['De dienst bevat geen bruikbare lagen.', ...info.warnings.slice(0, 2)].join(' '));
  return info;
}
