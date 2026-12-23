import type { LayerConfig, LayerKind, TileMatrix, WmtsConfig } from './types';

/** Een vaste combinatie van kaartlagen, van onder naar boven. */
export interface LayerSet { name: string; layers: LayerConfig[] }
export interface Area { lat: number; lon: number; size: number }
interface Library { favourites: LayerConfig[]; sets: LayerSet[] }

const STORE = 'terreinmodel.lagen.v1';
const KINDS: LayerKind[] = ['wms', 'wmts', 'xyz', 'arcgis', 'wfs', 'ogcapi'];
const MAX_LAYERS = 60, MAX_LINK = 60_000, MAX_JSON = 1_000_000;

export const layerKey = (c: Pick<LayerConfig, 'kind' | 'url' | 'name'>): string => `${c.kind}|${c.url}|${c.name}`;

// Controle ---------------------------------------------------------------------
// Een link komt van iemand anders: enkel bekende velden met een geldige waarde blijven over.

type Raw = Record<string, unknown>;
export const record = (v: unknown): Raw => (v && typeof v === 'object' ? (v as Raw) : {});
export const str = (v: unknown, max = 300): string | undefined => (typeof v === 'string' && v ? v.slice(0, max) : undefined);
export const num = (v: unknown, min: number, max: number, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback);
export const web = (v: unknown): string | undefined => { const s = str(v, 2000); return s && /^https?:\/\//i.test(s) && URL.canParse(s.replace(/[{}]/g, '')) ? s : undefined; };

function readWmts(v: unknown): WmtsConfig | undefined {
  const w = record(v), crs = str(w.crs), matrixSet = str(w.matrixSet);
  if (!crs || !matrixSet || !Array.isArray(w.matrices)) return undefined;
  const fields = ['metersPerUnitPixel', 'originX', 'originY', 'tileWidth', 'tileHeight', 'cols', 'rows'] as const;
  const matrices = w.matrices.slice(0, 40).map(record).filter((m) => str(m.id) !== undefined && fields.every((f) => typeof m[f] === 'number' && Number.isFinite(m[f])) && Number(m.metersPerUnitPixel) > 0 && Number(m.tileWidth) > 0 && Number(m.tileHeight) > 0)
    .map((m) => ({ id: str(m.id), ...Object.fromEntries(fields.map((f) => [f, m[f]])) }) as unknown as TileMatrix);
  const template = web(w.template), kvpUrl = web(w.kvpUrl);
  if (!matrices.length || (!template && !kvpUrl)) return undefined;
  const dimensions = Object.fromEntries(Object.entries(record(w.dimensions)).slice(0, 10).filter((d): d is [string, string] => typeof d[1] === 'string'));
  return { crs, matrixSet, matrices, style: str(w.style) ?? '', format: str(w.format) ?? 'image/png', template, kvpUrl, dimensions };
}

export function readLayer(v: unknown): LayerConfig | null {
  const c = record(v), kind = KINDS.find((k) => k === c.kind), url = web(c.url);
  if (!kind || !url) return null;
  const wmts = kind === 'wmts' ? readWmts(c.wmts) : undefined;
  if (kind === 'wmts' && !wmts) return null;
  const out: LayerConfig = {
    id: '', kind, url, title: str(c.title) ?? 'Kaartlaag', name: str(c.name) ?? '', visible: c.visible !== false, opacity: num(c.opacity, 0.05, 1, 1),
    attribution: str(c.attribution), version: str(c.version, 20), crs: str(c.crs, 80), format: str(c.format, 120), style: str(c.style), legend: web(c.legend), wmts,
    queryable: typeof c.queryable === 'boolean' ? c.queryable : undefined, axisYX: typeof c.axisYX === 'boolean' ? c.axisYX : undefined,
    maxSize: typeof c.maxSize === 'number' ? num(c.maxSize, 64, 8192, 2048) : undefined,
    infoFormats: Array.isArray(c.infoFormats) ? c.infoFormats.map((f) => str(f, 120)).filter((f): f is string => Boolean(f)).slice(0, 20) : undefined,
  };
  if (kind === 'wfs' || kind === 'ogcapi') {
    const s = record(c.vector), x = record(c.extrude), color = str(s.color);
    out.vector = { color: color && /^#[0-9a-f]{6}$/i.test(color) ? color : '#e4572e', fill: s.fill !== false, width: num(s.width, 0.1, 20, 1.5) };
    out.extrude = { enabled: x.enabled === true, attribute: str(x.attribute) ?? '', mode: x.mode === 'absolute' ? 'absolute' : 'relative', fallback: num(x.fallback, 0.5, 500, 6) };
  }
  // Lege velden weglaten houdt de link kort.
  return JSON.parse(JSON.stringify(out)) as LayerConfig;
}
export function readSet(v: unknown): LayerSet | null {
  const s = record(v);
  const layers = (Array.isArray(s.layers) ? s.layers : []).slice(0, MAX_LAYERS).map(readLayer).filter((l): l is LayerConfig => l !== null);
  return layers.length ? { name: str(s.name, 80) ?? 'Laagset', layers } : null;
}

// Bewaren in de browser ----------------------------------------------------------

export function loadLibrary(): Library {
  try {
    const raw = record(JSON.parse(localStorage.getItem(STORE) ?? 'null'));
    return {
      favourites: (Array.isArray(raw.favourites) ? raw.favourites : []).map(readLayer).filter((l): l is LayerConfig => l !== null),
      sets: (Array.isArray(raw.sets) ? raw.sets : []).map(readSet).filter((s): s is LayerSet => s !== null),
    };
  } catch { return { favourites: [], sets: [] }; }
}
function store(library: Library): void {
  try { localStorage.setItem(STORE, JSON.stringify(library)); } catch { throw new Error('De browser kan niets meer bewaren. De opslag is vol of uitgeschakeld.'); }
}
export const isFavourite = (c: LayerConfig): boolean => loadLibrary().favourites.some((f) => layerKey(f) === layerKey(c));
/** Voegt de laag toe aan de eigen lijst of haalt ze eruit; geeft terug of ze er nu in staat. */
export function toggleFavourite(c: LayerConfig): boolean {
  const library = loadLibrary(), key = layerKey(c), rest = library.favourites.filter((f) => layerKey(f) !== key);
  const added = rest.length === library.favourites.length;
  const layer = added ? readLayer({ ...c, visible: true, opacity: 1 }) : null;
  store({ ...library, favourites: layer ? [...rest, layer] : rest });
  return layer !== null;
}
/** Bewaart een set; een set met dezelfde naam wordt vervangen. */
export function saveSet(set: LayerSet): void {
  const clean = readSet(set);
  if (!clean) throw new Error('Er zijn geen lagen om te bewaren.');
  const library = loadLibrary(), i = library.sets.findIndex((s) => s.name.toLowerCase() === clean.name.toLowerCase());
  if (i >= 0) library.sets[i] = clean; else library.sets.push(clean);
  store(library);
}
export function deleteSet(name: string): void {
  const library = loadLibrary();
  store({ ...library, sets: library.sets.filter((s) => s.name !== name) });
}

// Delen via een link --------------------------------------------------------------

const through = (data: Uint8Array<ArrayBuffer>, stream: CompressionStream | DecompressionStream) => new Response(data).body!.pipeThrough(stream).getReader();
async function collect(reader: ReadableStreamDefaultReader<Uint8Array>, max: number): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Uint8Array[] = []; let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) { void reader.cancel(); throw new Error('De link bevat te veel gegevens.'); }
    chunks.push(value);
  }
  const out = new Uint8Array(size); let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

/** Perst gegevens samen tot tekens die in een adres mogen staan. */
export async function pack(data: unknown, replacer?: (key: string, value: unknown) => unknown): Promise<string> {
  const bytes = await collect(through(new TextEncoder().encode(JSON.stringify(data, replacer)), new CompressionStream('deflate-raw')), MAX_JSON);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  const code = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  if (code.length > MAX_LINK) throw new Error('Dit is te groot voor een link. Bewaar het project als bestand.');
  return code;
}
export async function unpack(code: string): Promise<unknown> {
  if (code.length > MAX_LINK) throw new Error('De link bevat te veel gegevens.');
  const bytes = Uint8Array.from(atob(code.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(await collect(through(bytes, new DecompressionStream('deflate-raw')), MAX_JSON)));
}

/** De set zit volledig in het deel na #, dat de browser niet naar de server stuurt. */
export async function setLink(page: string, set: LayerSet, area?: Area): Promise<string> {
  const clean = readSet(set);
  if (!clean) throw new Error('Er zijn geen lagen om te delen.');
  return `${page.split('#')[0]}#${area ? `${area.lat.toFixed(5)},${area.lon.toFixed(5)},${Math.round(area.size)}&` : ''}lagen=${await pack(clean)}`;
}

/** Het gebied vooraan in het adres, met of zonder laagset erachter. */
export function readArea(hash: string): Area | null {
  const m = /^#(-?[\d.]+),(-?[\d.]+),(\d+)(?=&|$)/.exec(hash);
  return m && Math.abs(+m[1]) <= 80 && Math.abs(+m[2]) <= 180 ? { lat: +m[1], lon: +m[2], size: Math.min(6000, Math.max(200, +m[3])) } : null;
}
export const hasSet = (hash: string): boolean => /[#&]lagen=/.test(hash);
export async function readLink(hash: string): Promise<LayerSet> {
  const code = /[#&]lagen=([\w-]+)/.exec(hash)?.[1];
  const broken = new Error('De link met kaartlagen is onvolledig of beschadigd. Vraag de volledige link opnieuw.');
  if (!code || code.length > MAX_LINK) throw broken;
  let set: LayerSet | null;
  try { set = readSet(await unpack(code)); } catch { throw broken; }
  if (!set) throw new Error('De link bevat geen bruikbare kaartlagen.');
  return set;
}

/** Een adres met een sleutel of wachtwoord hoort niet zomaar in een gedeelde link. */
export const hasSecret = (layers: LayerConfig[]): boolean => layers.some((l) => [l.url, l.legend, l.wmts?.template, l.wmts?.kvpUrl].some((u) => u && (/[?&][^=&]*(key|token|passw|secret|auth)[^=&]*=/i.test(u) || /^https?:\/\/[^/]*@/i.test(u))));
