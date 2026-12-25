import { defaults, type App, type Settings } from '../app';
import { readCut, emptyDesign, readDesign, type DesignData, type Measure, type ViewPoint, type Zone } from '../design/data';
import { ROOFS, type Volume } from '../design/volume';
import { THEMES } from '../scene/drape';
import type { Pose } from '../scene/viewer';
import type { Part, Scope } from '../screening/screening';
import { eraDefaults } from '../time/travel';
import { hasSecret, num, pack, readArea, readLayer, record, str, unpack, web } from './sets';
import type { Feature, Geometry, LayerConfig, Position } from './types';

/** Alles wat nodig is om een beeld elders opnieuw op te bouwen. */
export interface SharedView {
  title: string; settings: Settings; /** Camerastand met hoogtes op absoluut peil. */ pose: Pose; section: number;
  /** Van onder naar boven. Een opgeladen kaartbestand draagt zijn objecten zelf mee. */
  layers: { config: LayerConfig; features?: Feature[] }[];
  /** Objecten van een kaartlaag staan als "@volgnummer/object", want elke browser geeft lagen een eigen nummer. */
  hidden: string[]; edits: Record<string, number>; design: DesignData;
  study: { scope: Scope; parts: Part[] } | null; basin: [number, number] | null; rain: boolean; grb: boolean;
}
export interface ShareResult { link: string; /** Wat niet in een link past. */ missing: string[]; secret: boolean }

/** Boven deze lengte blijven opgeladen kaartbestanden uit de link. */
const COMFORT = 12_000, MAX_SETTINGS_TEXT = 300;

// Maken --------------------------------------------------------------------------

/** Zeven decimalen in graden is ongeveer een centimeter; meer maakt de link enkel langer. */
const short = (_: string, v: unknown) => (typeof v === 'number' ? +v.toFixed(7) : v);

export function describeView(app: App, title: string, all: boolean, files: boolean): unknown {
  const { settings: s, design: { data } } = app, layers = app.layers.filter((l) => l.config.kind !== 'file' || files);
  const alias = (id: string) => { const i = layers.findIndex((l) => id.startsWith(`${l.config.id}/`)); return i < 0 ? id : `@${i}/${id.slice(layers[i].config.id.length + 1)}`; };
  const shown = new Set([data.active, ...(data.compare ? [data.other] : [])]);
  const design: DesignData = {
    ...data, variants: data.variants.filter((v) => all || shown.has(v.id)).map((v) => ({ ...v, removed: v.removed.map(alias) })), other: all || data.compare ? data.other : '',
    measures: data.showMeasures || all ? data.measures : [], zones: data.zones.filter((z) => all || z.visible), views: all ? data.views : [],
  };
  const { era, wcs, elevation, ...rest } = s;
  return {
    v: 1, title: title.trim() || undefined, pose: app.design.framing(), section: app.section,
    settings: { ...rest, lat: app.frame.lat, lon: app.frame.lon, size: app.frame.size, elevation: elevation === 'file' ? 'auto' : elevation, wcs: elevation === 'wcs' ? wcs : undefined, era: era.on || data.compare ? era : undefined },
    layers: layers.map((l) => ({ ...l.config, id: undefined, features: l.fileFeatures?.map((f) => ({ id: f.id, properties: slim(f, l.config), geometry: f.geometry })) })),
    hidden: [...app.hidden].map(alias), edits: Object.fromEntries(Object.entries(app.edits).map(([k, v]) => [alias(k), v])), design,
    study: app.screening.parts.length ? { scope: app.screening.scope, parts: app.screening.parts } : undefined,
    basin: app.basin ? app.basinAt : undefined, rain: app.rain.running || undefined, grb: Boolean(app.osm?.source) || undefined,
  };
}
/** Van een opgeladen bestand gaan enkel de naam en het hoogteveld mee. */
const slim = (f: Feature, c: LayerConfig) => Object.fromEntries(Object.entries(f.properties).filter(([k]) => k === c.extrude?.attribute || /^(name|naam)$/i.test(k)));

export async function viewLink(page: string, app: App, title: string, all: boolean): Promise<ShareResult> {
  const own = app.layers.filter((l) => l.config.kind === 'file'), missing: string[] = [];
  const make = async (files: boolean) => {
    const { lat, lon, size } = app.frame;
    return `${page.split('#')[0]}#${lat.toFixed(5)},${lon.toFixed(5)},${Math.round(size)}&zicht=${await pack(describeView(app, title, all, files), short)}`;
  };
  let link = own.length ? await make(true).catch(() => '') : await make(false);
  if (own.length && (!link || link.length > COMFORT)) { link = await make(false); missing.push(...own.map((l) => `kaartbestand ${l.config.title} (te groot)`)); }
  missing.push(...app.models.filter((m) => app.inVariant(m, app.design.data.active)).map((m) => `3D-model ${m.name}`));
  if (app.settings.elevation === 'file') missing.push('eigen hoogtebestand; de ontvanger ziet het standaard hoogtemodel');
  return { link, missing, secret: hasSecret([...app.layers.map((l) => l.config), ...(app.settings.elevation === 'wcs' ? [{ url: app.settings.wcs.url } as LayerConfig] : [])]) };
}

// Lezen --------------------------------------------------------------------------
// De link komt van iemand anders: elk veld krijgt een geldige waarde of valt weg.

const one = <T>(v: unknown, list: readonly T[], other: T): T => (list.includes(v as T) ? (v as T) : other);
const bool = (v: unknown, other: boolean) => (typeof v === 'boolean' ? v : other);
const color = (v: unknown, other: string) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : other);
const items = (v: unknown, max: number) => (Array.isArray(v) ? v.slice(0, max).map(record) : []);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const triple = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every((x) => finite(x) && Math.abs(x) < 1e6);
const position = (v: unknown): v is Position => Array.isArray(v) && v.length >= 2 && v.length <= 4 && v.every(finite) && Math.abs(v[0]) <= 180 && Math.abs(v[1]) <= 90;
const positions = (v: unknown, min: number): Position[] | null => (Array.isArray(v) && v.length >= min && v.length <= 20000 && v.every(position) ? v : null);
const all = <T>(v: unknown, read: (x: unknown) => T | null): T[] | null => { if (!Array.isArray(v) || !v.length || v.length > 5000) return null; const out = v.map(read); return out.every((x) => x !== null) ? (out as T[]) : null; };

export function readGeometry(v: unknown): Geometry | null {
  const { type, coordinates: c } = record(v), rings = (x: unknown) => all(x, (r) => positions(r, 3));
  switch (type) {
    case 'Point': return position(c) ? { type, coordinates: c } : null;
    case 'MultiPoint': case 'LineString': { const p = positions(c, 1); return p && { type, coordinates: p }; }
    case 'MultiLineString': { const p = all(c, (l) => positions(l, 2)); return p && { type, coordinates: p }; }
    case 'Polygon': { const p = rings(c); return p && { type, coordinates: p }; }
    case 'MultiPolygon': { const p = all(c, rings); return p && { type, coordinates: p }; }
    default: return null;
  }
}
function readPose(v: unknown): Pose | null {
  const p = record(v), kind = one(p.kind, ['persp', 'axo', 'plan', 'section'] as const, 'persp');
  if (!triple(p.position) || !triple(p.target)) return null;
  return { kind, position: p.position, target: p.target, zoom: num(p.zoom, 0.01, 1000, 1), span: num(p.span, 1, 100000, 1000), aspect: finite(p.aspect) ? num(p.aspect, 0.2, 6, 1) : undefined };
}
const date = (v: unknown, other: string) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : other);

export function readSettings(v: unknown): Settings {
  const r = record(v), d = defaults(), w = record(r.wcs), e = record(r.era), ed = eraDefaults(), url = web(w.url);
  const wcs = url && str(w.coverage) && /^EPSG:\d{4,6}$/.test(String(w.crs)) ? { url, coverage: str(w.coverage)!, crs: String(w.crs) } : null;
  return {
    lon: num(r.lon, -180, 180, d.lon), lat: num(r.lat, -80, 80, d.lat), size: num(r.size, 200, 6000, d.size),
    elevation: r.elevation === 'wcs' ? (wcs ? 'wcs' : 'auto') : one(r.elevation, ['auto', 'terrarium', 'flat'] as const, 'auto'), detail: one(r.detail, [257, 513, 1025], d.detail), wcs: wcs ?? d.wcs,
    exaggeration: num(r.exaggeration, 0.5, 20, d.exaggeration), smoothing: Math.round(num(r.smoothing, 0, 6, d.smoothing)), contours: bool(r.contours, d.contours), interval: one(r.interval, [0, 0.25, 0.5, 1, 2, 5, 10, 20, 50], 0),
    buildings: bool(r.buildings, d.buildings), fallbackHeight: num(r.fallbackHeight, 1, 100, d.fallbackHeight), osm: bool(r.osm, d.osm), source: one(r.source, ['vlaanderen', 'osm'] as const, 'osm'), trees: bool(r.trees, d.trees),
    analysis: one(r.analysis, ['none', 'slope', 'aspect', 'curvature', 'roughness', 'position', 'wetness', 'ponding', 'sun'] as const, 'none'), analysisOpacity: num(r.analysisOpacity, 0, 1, d.analysisOpacity),
    streams: bool(r.streams, false), flood: bool(r.flood, false), floodLevel: num(r.floodLevel, -500, 9000, 0), explode: num(r.explode, 0, 3, 0), sunPaths: bool(r.sunPaths, false),
    theme: typeof r.theme === 'string' && Object.hasOwn(THEMES, r.theme) ? r.theme : d.theme, date: date(r.date, d.date), time: num(r.time, 0, 24, d.time), shadows: bool(r.shadows, d.shadows), block: bool(r.block, d.block),
    era: { on: bool(e.on, false), left: str(e.left, 60) ?? '', right: str(e.right, 60) ?? '', compare: bool(e.compare, false), split: num(e.split, 0, 1, ed.split), opacity: num(e.opacity, 0, 1, ed.opacity), buildings: bool(e.buildings, ed.buildings), layers: bool(e.layers, ed.layers) },
  };
}
/** Nummers van gebouwen: uit OpenStreetMap, het GRB of een kaartlaag in dezelfde link. */
const ids = (v: unknown) => (Array.isArray(v) ? v : []).filter((x): x is string => typeof x === 'string' && x.length < 200 && /^(way|relation|grb|boom|@\d+)\//.test(x)).slice(0, 5000);

export function cleanDesign(v: unknown): DesignData {
  const r = record(v), name = (x: unknown, other: string) => str(x, 80) ?? other, id = (x: unknown, i: number) => str(x, 40) ?? `x${i}`;
  const volume = (q: Record<string, unknown>, i: number): Volume | null => {
    const ring = positions(q.ring, 3);
    return ring && ring.length <= 500 ? {
      id: id(q.id, i), name: name(q.name, `Volume ${i + 1}`), ring: ring.map(([a, b]) => [a, b]), floors: Math.round(num(q.floors, 1, 60, 3)), floorHeight: num(q.floorHeight, 2, 12, 3), base: num(q.base, 0, 60, 0),
      roof: one(q.roof, ROOFS.map(([k]) => k), 'flat'), roofHeight: num(q.roofHeight, 0.5, 40, 3), turn: Math.round(num(q.turn, 0, 3, 0)), color: color(q.color, '#e0a458'), replace: bool(q.replace, true), front: Math.round(num(q.front, 0, 499, 0)),
    } : null;
  };
  const clean = {
    active: r.active, other: r.other, cut: readCut(r.cut), compare: r.compare, showMeasures: bool(r.showMeasures, true),
    variants: items(r.variants, 26).map((x, i) => ({ id: id(x.id, i), name: name(x.name, `Variant ${i + 1}`), color: color(x.color, '#e0a458'), volumes: items(x.volumes, 500).map(volume).filter((q) => q !== null), removed: ids(x.removed) })),
    measures: items(r.measures, 500).map((m, i): Measure => ({ id: id(m.id, i), kind: one(m.kind, ['distance', 'area', 'note'] as const, 'note'), points: (Array.isArray(m.points) ? m.points : []).slice(0, 500).filter((p): p is [number, number, number] => triple(p) && position(p)), text: str(m.text, MAX_SETTINGS_TEXT) ?? '' })),
    zones: items(r.zones, 100).map((z, i) => ({ id: id(z.id, i), name: name(z.name, 'Zone'), source: str(z.source) ?? '', geometry: readGeometry(z.geometry), radius: num(z.radius, 1, 5000, 400), color: color(z.color, '#7b5cd6'), visible: bool(z.visible, true) })).filter((z) => z.geometry) as Zone[],
    views: items(r.views, 200).map((x, i) => ({ id: id(x.id, i), name: name(x.name, `Standpunt ${i + 1}`), pose: readPose(x.pose), date: date(x.date, defaults().date), time: num(x.time, 0, 24, 12), section: num(x.section, -100, 100, 0), variant: str(x.variant, 40) ?? '', compare: x.compare === null ? null : str(x.compare, 40) ?? (x.compare === '' ? '' : null), split: num(x.split, 0, 1, 0.5), cut: readCut(x.cut) })).filter((x) => x.pose) as ViewPoint[],
  };
  return readDesign({ ...emptyDesign(), ...clean });
}
function readFile(v: Record<string, unknown>): SharedView['layers'][number] | null {
  // Dezelfde controle als een vectorlaag van een dienst, met een adres dat nergens heen gaat.
  const base = readLayer({ ...v, kind: 'wfs', url: 'https://bestand.invalid/' });
  const features = items(v.features, 50000).map((f): Feature => ({ type: 'Feature', id: typeof f.id === 'number' ? f.id : str(f.id), properties: record(f.properties), geometry: readGeometry(f.geometry) })).filter((f) => f.geometry);
  return base && features.length ? { config: { ...base, kind: 'file', url: '' }, features } : null;
}
export function readView(v: unknown): SharedView | null {
  const r = record(v), pose = readPose(r.pose), study = record(r.study);
  if (!pose) return null;
  const raw = items(r.layers, 60), kept = raw.map((l) => { if (l.kind === 'file') return readFile(l); const config = readLayer(l); return config && { config }; });
  // Een laag die wegvalt, mag de nummering van de andere niet verschuiven.
  const place = new Map<number, number>(); let n = 0;
  kept.forEach((l, i) => { if (l) place.set(i, n++); });
  const move = (id: string): string | null => { const m = /^@(\d+)(\/.*)$/s.exec(id); if (!m) return id; const to = place.get(+m[1]); return to === undefined ? null : `@${to}${m[2]}`; };
  const design = cleanDesign(r.design), real = (x: string | null): x is string => x !== null, edits = record(r.edits);
  for (const x of design.variants) x.removed = x.removed.map(move).filter(real);
  const point = (p: unknown): p is [number, number] => Array.isArray(p) && p.length === 2 && p.every(finite);
  const parts = items(study.parts, 500).map((p): Part => ({ label: str(p.label) ?? 'Gebied', rings: (Array.isArray(p.rings) ? p.rings : []).slice(0, 200).filter((g): g is [number, number][] => Array.isArray(g) && g.length > 2 && g.length < 20000 && g.every(point)) })).filter((p) => p.rings.length);
  return {
    title: str(r.title, 80) ?? '', settings: { ...readSettings(r.settings), ...(record(r.settings).source || r.grb !== true ? {} : { source: 'vlaanderen' as const }) }, pose, section: num(r.section, -100, 100, 0), layers: kept.filter((l) => l !== null),
    hidden: ids(r.hidden).map(move).filter(real), design,
    edits: Object.fromEntries(ids(Object.keys(edits)).map((k) => [move(k), edits[k]] as const).filter((e): e is [string, number] => e[0] !== null && finite(e[1]) && e[1] > 0 && e[1] < 1000)),
    study: parts.length ? { scope: one<Scope>(study.scope, ['parcels', 'draw', 'feature'], 'draw'), parts } : null,
    basin: Array.isArray(r.basin) && position(r.basin) ? [r.basin[0], r.basin[1]] : null, rain: r.rain === true, grb: r.grb === true,
  };
}

export const hasView = (hash: string): boolean => /[#&]zicht=/.test(hash);
export async function readViewLink(hash: string): Promise<SharedView> {
  const broken = new Error('De link naar het beeld is onvolledig of beschadigd. Vraag de volledige link opnieuw.');
  const code = /[#&]zicht=([\w-]+)/.exec(hash)?.[1];
  if (!code || !readArea(hash)) throw broken;
  let view: SharedView | null;
  try { view = readView(await unpack(code)); } catch { throw broken; }
  if (!view) throw broken;
  return view;
}

/** Overheidsdiensten en vaste bronnen van de app; voor andere adressen vraagt de app eerst toestemming. */
const KNOWN = /(^|\.)(vlaanderen\.be|waterinfo\.be|onroerenderfgoed\.be|ngi\.be|openstreetmap\.org|informatievlaanderen\.be)$/i;
export function unknownHosts(v: SharedView): string[] {
  const urls = v.layers.filter((l) => l.config.kind !== 'file').flatMap(({ config: c }) => [c.url, c.legend, c.wmts?.template, c.wmts?.kvpUrl]);
  if (v.settings.elevation === 'wcs') urls.push(v.settings.wcs.url);
  return [...new Set(urls.filter((u): u is string => Boolean(u)).map((u) => new URL(u.replace(/[{}]/g, '')).hostname))].filter((x) => !KNOWN.test(x));
}
