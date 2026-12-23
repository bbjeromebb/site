import type { App, LayerState } from '../app';
import { fromLonLat, type Frame } from '../geo/frame';
import { fetchChecked } from '../services/http';
import { localLegend, namedLegend, ROW } from '../services/legend';
import type { Feature, Geometry, Position } from '../services/types';
import { Sheet, textWidth, toPdf, wrap, type Picture, type Pt } from './pdf';
import { zip, type Entry } from './zip';

/** Lagen waarvan de gegevens binnen zijn, van boven naar onder zoals in het paneel. */
export const exportable = (app: App): LayerState[] => app.layers.filter((l) => l.status === 'ready' && (l.raster || l.features)).reverse();
export const isImage = (l: LayerState): boolean => !l.features;

const ascii = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
export const fileName = (title: string): string => ascii(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-$/, '') || 'kaartlaag';
/** Laagnaam die ook oude tekenprogramma's aanvaarden: 31 tekens, letters, cijfers en streepje. */
export const dxfName = (title: string): string => ascii(title).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 31).replace(/_$/, '') || 'KAARTLAAG';

// Dichtste kleur uit het vaste palet van DXF.
const ACI: [number, number, number, number][] = [[1, 255, 0, 0], [2, 255, 255, 0], [3, 0, 255, 0], [4, 0, 255, 255], [5, 0, 0, 255], [6, 255, 0, 255], [8, 128, 128, 128], [30, 255, 127, 0], [150, 0, 127, 255], [200, 191, 0, 255], [14, 127, 0, 0], [34, 127, 63, 0], [54, 127, 127, 0], [94, 0, 127, 0], [134, 0, 127, 127], [174, 0, 0, 127], [214, 127, 0, 127]];
export function aci(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const far = ([, r, g, b]: (typeof ACI)[number]) => (r - c[0]) ** 2 + (g - c[1]) ** 2 + (b - c[2]) ** 2;
  return ACI.reduce((a, b) => (far(b) < far(a) ? b : a))[0];
}

interface Shapes { points: Position[]; lines: Position[][]; polygons: Position[][][] }
export function shapes(list: Feature[]): Shapes {
  const out: Shapes = { points: [], lines: [], polygons: [] };
  const add = (g: Geometry | null): void => {
    switch (g?.type) {
      case 'Point': out.points.push(g.coordinates); break;
      case 'MultiPoint': out.points.push(...g.coordinates); break;
      case 'LineString': out.lines.push(g.coordinates); break;
      case 'MultiLineString': out.lines.push(...g.coordinates); break;
      case 'Polygon': out.polygons.push(g.coordinates); break;
      case 'MultiPolygon': out.polygons.push(...g.coordinates); break;
      case 'GeometryCollection': g.geometries.forEach(add);
    }
  };
  for (const f of list) add(f.geometry);
  return out;
}

// DXF ----------------------------------------------------------------------------

/** Lijnen, vlakken en punten van een vectorlaag, op hun volledige lengte en op hoogte nul. */
export function vectorDxf(features: Feature[], title: string, color: string, crs: string): string {
  const layer = dxfName(title), s = shapes(features);
  const out = ['0', 'SECTION', '2', 'TABLES', '0', 'TABLE', '2', 'LAYER', '70', '1', '0', 'LAYER', '2', layer, '70', '0', '62', String(aci(color)), '6', 'CONTINUOUS', '0', 'ENDTAB', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES'];
  const xy = (p: Position) => { const [e, n] = fromLonLat(crs, p[0], p[1]); return ['10', e.toFixed(3), '20', n.toFixed(3), '30', '0.0']; };
  const polyline = (pts: Position[], closed: boolean) => {
    const a = pts[0], b = pts[pts.length - 1], list = closed && pts.length > 1 && a[0] === b[0] && a[1] === b[1] ? pts.slice(0, -1) : pts;
    if (list.length < 2) return;
    out.push('0', 'POLYLINE', '8', layer, '66', '1', '10', '0.0', '20', '0.0', '30', '0.0', '70', closed ? '1' : '0');
    for (const p of list) out.push('0', 'VERTEX', '8', layer, ...xy(p));
    out.push('0', 'SEQEND', '8', layer);
  };
  for (const p of s.points) out.push('0', 'POINT', '8', layer, ...xy(p));
  for (const l of s.lines) polyline(l, false);
  for (const p of s.polygons) for (const r of p) polyline(r, true);
  out.push('0', 'ENDSEC', '0', 'EOF', '');
  return out.join('\r\n');
}

/** Hoeken van het gebied in kaartcoördinaten, en de stap per pixel naar rechts en naar boven. */
function placing(frame: Frame, crs: string, w: number, h: number) {
  const s = frame.half, bl = frame.sceneToCrs(crs, -s, s), br = frame.sceneToCrs(crs, s, s), tl = frame.sceneToCrs(crs, -s, -s);
  return { bl, tl, u: [(br[0] - bl[0]) / w, (br[1] - bl[1]) / w] as Pt, v: [(tl[0] - bl[0]) / h, (tl[1] - bl[1]) / h] as Pt };
}
/** Tekening die naar een beeld verwijst, op zijn plaats en gedraaid volgens het kaartstelsel. */
export async function imageDxf(frame: Frame, crs: string, w: number, h: number, title: string, file: string): Promise<string> {
  const { default: template } = await import('./image.dxf?raw');
  const { bl, u, v } = placing(frame, crs, w, h), mid = frame.sceneToCrs(crs, 0, 0);
  const values: Record<string, string | number> = {
    X: bl[0].toFixed(4), Y: bl[1].toFixed(4), UX: u[0], UY: u[1], TX: v[0], TY: v[1], W: w.toFixed(1), H: h.toFixed(1), W5: w - 0.5, H5: h - 0.5,
    VX: mid[0].toFixed(2), VY: mid[1].toFixed(2), VH: (frame.size * 1.1).toFixed(1), BESTAND: file, LAAG: dxfName(title),
  };
  return template.replace(/__([A-Z0-9]+)__/g, (all, k: string) => String(values[k] ?? all)).replace(/\r?\n/g, '\r\n');
}
/** Wereldbestand bij het beeld, voor GIS: stap per kolom en rij, en het midden van de pixel linksboven. */
export function worldFile(frame: Frame, crs: string, w: number, h: number): string {
  const { tl, u, v } = placing(frame, crs, w, h);
  return [u[0], u[1], -v[0], -v[1], tl[0] + u[0] / 2 - v[0] / 2, tl[1] + u[1] / 2 - v[1] / 2].map((x) => x.toFixed(8)).join('\r\n') + '\r\n';
}

const encode = (t: string) => new TextEncoder().encode(t);
const blobOf = (c: HTMLCanvasElement, type: string, quality?: number) => new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => c.toBlob((b) => (b ? void b.arrayBuffer().then((a) => resolve(new Uint8Array(a)), reject) : reject(new Error('Het kaartbeeld kan niet gemaakt worden.'))), type, quality));

async function dxfFiles(app: App, l: LayerState, crs: string, name: string): Promise<Entry[]> {
  if (l.features) {
    if (!l.features.length) throw new Error(`${l.config.title} heeft geen objecten in dit gebied.`);
    return [{ name: `${name}.dxf`, data: encode(vectorDxf(l.features, l.config.title, l.config.vector?.color ?? '#808080', crs)) }];
  }
  const c = l.raster!;
  return [
    { name: `${name}.dxf`, data: encode(await imageDxf(app.frame, crs, c.width, c.height, l.config.title, `${name}.png`)) },
    { name: `${name}.png`, data: await blobOf(c, 'image/png') }, { name: `${name}.pgw`, data: encode(worldFile(app.frame, crs, c.width, c.height)) },
  ];
}
/** Een vectorlaag wordt één DXF. Een beeldlaag of meerdere lagen samen worden een zip. */
export async function layersDxf(app: App, layers: LayerState[], crs: string): Promise<{ blob: Blob; ext: 'dxf' | 'zip' }> {
  const used = new Set<string>(), entries: Entry[] = [];
  for (const l of layers) {
    const base = fileName(l.config.title); let name = base;
    for (let i = 2; used.has(name); i++) name = `${base}-${i}`;
    used.add(name);
    if (layers.length > 1 && l.features && !l.features.length) continue;
    entries.push(...(await dxfFiles(app, l, crs, name)));
  }
  if (!entries.length) throw new Error('De lagen hebben geen objecten in dit gebied.');
  return entries.length === 1 ? { blob: new Blob([entries[0].data], { type: 'application/dxf' }), ext: 'dxf' } : { blob: zip(entries), ext: 'zip' };
}

// PDF ----------------------------------------------------------------------------

export const PAPERS = { A4: [210, 297], A3: [297, 420] } as const;
export type Paper = keyof typeof PAPERS;
const SCALES = [250, 500, 750, 1000, 1250, 1500, 2000, 2500, 3000, 4000, 5000, 6000, 7500, 8000, 10000, 12500, 15000, 20000, 25000, 30000, 40000, 50000];
const EDGE = 12, SMALL = 2.9;
/** Grootste ronde schaal waarop het gebied binnen de marges past. */
export const paperScale = (size: number, paper: Paper): number => SCALES.find((s) => (size * 1000) / s <= PAPERS[paper][0] - 2 * EDGE) ?? SCALES[SCALES.length - 1];

async function jpeg(source: CanvasImageSource, w: number, h: number, opacity = 1): Promise<Picture> {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d')!;
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h); g.globalAlpha = opacity; g.drawImage(source, 0, 0, w, h);
  return { jpeg: await blobOf(c, 'image/jpeg', 0.94), width: w, height: h };
}
interface Legend { image: CanvasImageSource; width: number; height: number; /** Beeldpunten per pixel. */ scale: number; /** Namen die als tekst in de pdf komen, een per rij. */ labels: string[] }
const NAME = 2.6, SHARP = 3, PX = 0.2646; // Letterhoogte in mm; een pixel op 96 dpi.
async function legendOf(l: LayerState, frame: Frame): Promise<Legend | null> {
  const rows = await namedLegend(l.config, frame).catch(() => null);
  if (rows?.length) {
    const c = document.createElement('canvas');
    const width = Math.ceil(ROW + 8 + Math.max(...rows.map((r) => textWidth(r.label, NAME))) / PX), height = rows.length * ROW;
    c.width = width * SHARP; c.height = height * SHARP;
    const g = c.getContext('2d')!; g.fillStyle = '#ffffff'; g.fillRect(0, 0, c.width, c.height);
    rows.forEach((r, i) => g.drawImage(r.icon, 0, i * ROW * SHARP, ROW * SHARP, ROW * SHARP));
    return { image: c, width, height, scale: SHARP, labels: rows.map((r) => r.label) };
  }
  for (const url of [localLegend(l.config, frame), l.config.legend]) {
    if (!url) continue;
    try { const img = await createImageBitmap(await (await fetchChecked(url, { timeout: 12000 })).blob()); if (img.width > 4 && img.height > 4) return { image: img, width: img.width, height: img.height, scale: 1, labels: [] }; } catch { /* Zonder beperking opnieuw, of zonder legende. */ }
  }
  return null;
}

export interface PdfOptions { paper: Paper; /** Gebouwen en wegen mee tekenen om de plek te herkennen. */ context: boolean }
export async function layersPdf(app: App, layers: LayerState[], o: PdfOptions): Promise<Blob> {
  const sheets: Sheet[] = [];
  for (const l of layers) sheets.push(...(await sheet(app, l, o)));
  return toPdf(sheets, layers.length === 1 ? layers[0].config.title : 'Kaartlagen');
}

async function sheet(app: App, l: LayerState, { paper, context }: PdfOptions): Promise<Sheet[]> {
  const { frame } = app, [pw, ph] = PAPERS[paper], ratio = paperScale(frame.size, paper), k = 1000 / ratio, side = frame.size * k;
  const s = new Sheet(pw, ph), cx = pw / 2, inner = pw - 2 * EDGE;
  const title = wrap(l.config.title, 5.4, inner).slice(0, 2);
  title.forEach((t, i) => s.text(EDGE, ph - EDGE - 4.5 - i * 6.4, 5.4, t, { bold: true }));
  const [mx, my] = frame.sceneToCrs('EPSG:31370', 0, 0), whole = (v: number) => Math.round(v).toLocaleString('nl-BE');
  let y = ph - EDGE - 4.5 - (title.length - 1) * 6.4 - 5.6;
  s.text(EDGE, y, SMALL, `${whole(frame.size)} bij ${whole(frame.size)} m, midden X ${whole(mx)}, Y ${whole(my)} (Lambert 72)`, { color: '#5b625e' });
  const cy = y - 4 - side / 2;
  // Echte meters rond het midden, noord boven: de schaal klopt op papier.
  const at = (x: number, z: number): Pt => { const [e, nn] = frame.metric(x, z); return [cx + e * k, cy + nn * k]; };
  const geo = (p: Position): Pt => at(...frame.toScene(p[0], p[1]));
  const H = frame.half, corners: Pt[] = [at(-H, H), at(H, H), at(H, -H), at(-H, -H)];
  const picture = l.raster && (await jpeg(l.raster, l.raster.width, l.raster.height, l.config.opacity));
  const surroundings = () => {
    const { osm } = app;
    if (!context || !osm) return;
    if (!picture) {
      for (const a of osm.areas) if (a.kind === 'road' || a.kind === 'water') for (const p of a.polygons) s.path(p.map((r) => r.map(([x, z]) => at(x, z))), true, { fill: a.kind === 'water' ? '#dbe6ea' : '#ececea' });
      for (const w of osm.ways) if (w.kind === 'road' || w.kind === 'water') s.path([w.points.map(([x, z]) => at(x, z))], false, { stroke: w.kind === 'water' ? '#dbe6ea' : '#e4e4e1', width: Math.max(0.15, w.width * k) });
    }
    for (const b of osm.buildings) for (const p of b.polygons) s.path(p.map((r) => r.map(([x, z]) => at(x, z))), true, { fill: picture ? undefined : '#d9d9d5', stroke: picture ? '#3a3f3d' : '#b4b5b0', width: 0.1, alpha: picture ? 0.6 : 1 });
  };
  s.clip(corners, () => {
    if (picture) s.picture(picture, corners[0], corners[1], corners[3]);
    surroundings();
    const style = l.config.vector;
    if (l.features && style) {
      const g = shapes(l.features), width = Math.max(0.18, style.width * k), alpha = l.config.opacity;
      for (const p of g.polygons) s.path(p.map((r) => r.map(geo)), true, { fill: style.fill ? style.color : undefined, stroke: style.color, width, alpha, fillAlpha: alpha * 0.3 });
      for (const p of g.lines) s.path([p.map(geo)], false, { stroke: style.color, width, alpha });
      for (const p of g.points) s.dot(geo(p), Math.max(1.4, style.width * 3 * k), style.color, alpha);
    }
  });
  s.path([corners], true, { stroke: '#1c211f', width: 0.25 });
  // Onder de kaart: schaalstok, noordpijl, bron en legende.
  const left = cx - side / 2;
  y = cy - side / 2 - 6;
  const bar = [10, 20, 50, 100, 200, 500, 1000, 2000].filter((m) => m * k <= 45).pop() ?? 10;
  s.path([[[left, y], [left + (bar * k) / 2, y], [left + (bar * k) / 2, y + 1.6], [left, y + 1.6]]], true, { fill: '#1c211f' });
  s.path([[[left, y], [left + bar * k, y], [left + bar * k, y + 1.6], [left, y + 1.6]]], true, { stroke: '#1c211f', width: 0.2 });
  s.text(left + bar * k + 2, y, SMALL, `${whole(bar)} m`);
  s.text(left + bar * k + 18, y, SMALL + 0.4, `Schaal 1:${whole(ratio)}`, { bold: true });
  const nx = cx + side / 2 - 2.5;
  s.path([[[nx, y + 3.4], [nx + 1.7, y - 1.6], [nx, y - 0.4], [nx - 1.7, y - 1.6]]], true, { fill: '#1c211f' });
  s.text(nx - 6, y - 0.6, SMALL + 0.6, 'N', { bold: true });
  y -= 7;
  const source = [`Bron: ${l.config.attribution || (l.config.kind === 'file' ? `bestand ${l.config.title}` : l.config.title)}.`, context && app.osm && `Ondergrond: ${[app.osm.source && 'Grootschalig Referentiebestand, Digitaal Vlaanderen', (app.osm.source !== 'grb' || app.osm.abroad) && '© OpenStreetMap-bijdragers'].filter(Boolean).join(' en ')}.`, `Afdruk van ${new Date().toLocaleDateString('nl-BE')}.`].filter(Boolean).join(' ');
  for (const line of wrap(source, SMALL, inner).slice(0, 4)) { s.text(EDGE, y, SMALL, line, { color: '#5b625e' }); y -= 4; }
  y -= 2;
  if (l.features && l.config.vector) {
    const c = l.config.vector;
    s.path([[[EDGE, y - 1], [EDGE + 7, y - 1], [EDGE + 7, y + 2.6], [EDGE, y + 2.6]]], true, { fill: c.fill ? c.color : undefined, fillAlpha: 0.3, stroke: c.color, width: 0.3 });
    const label = `${l.config.title}, ${l.features.length} objecten`;
    s.text(EDGE + 9.5, y, SMALL + 0.3, textWidth(label, SMALL + 0.3) > inner - 10 ? wrap(label, SMALL + 0.3, inner - 14)[0] + '…' : label);
    return [s];
  }
  const legend = await legendOf(l, frame);
  if (!legend) return [s];
  const mm = PX, room = y - EDGE + 2; // Op 96 dpi, hoogstens verkleind tot 60%.
  const place = async (on: Sheet, top: number, limit: number, source: CanvasImageSource, w0: number, h0: number, columns: { from: number; height: number; x: number }[]) => {
    const f = Math.min(1, inner / (w0 * mm), limit / (h0 * mm)) * mm, w = w0 * f, h = h0 * f;
    on.picture(await jpeg(source, w0 * legend.scale, h0 * legend.scale), [EDGE, top - h], [EDGE + w, top - h], [EDGE, top]);
    const size = NAME * (f / mm);
    for (const c of columns) legend.labels.slice(c.from / ROW, (c.from + c.height) / ROW).forEach((t, i) => on.text(EDGE + (c.x + ROW + 6) * f, top - (i + 0.5) * ROW * f - size * 0.35, size, t));
  };
  if (room > 8 && legend.height * mm * 0.6 <= room) { await place(s, y + 2, room, legend.image, legend.width, legend.height, [{ from: 0, height: legend.height, x: 0 }]); return [s]; }
  const out = [s], tall = ph - 2 * EDGE - 16;
  for (const [i, p] of legendColumns(legend.width, legend.height, inner / mm / 0.7, tall / mm / 0.7).entries()) {
    const on = new Sheet(pw, ph), c = document.createElement('canvas'); c.width = p.width * legend.scale; c.height = p.height * legend.scale;
    const g = c.getContext('2d')!; g.fillStyle = '#ffffff'; g.fillRect(0, 0, c.width, c.height);
    for (const { from, height, x } of p.columns) g.drawImage(legend.image, ...([0, from, legend.width, height, x, 0, legend.width, height].map((v) => v * legend.scale) as [number, number, number, number, number, number, number, number]));
    on.text(EDGE, ph - EDGE - 4.5, 4.6, `Legende bij ${l.config.title}${i ? `, vervolg ${i}` : ''}`.slice(0, 80), { bold: true });
    await place(on, ph - EDGE - 11, tall, c, p.width, p.height, p.columns);
    if (p.cut) on.text(EDGE, EDGE, SMALL, 'De legende van de dienst is langer dan hier past.', { color: '#5b625e' });
    out.push(on);
  }
  return out;
}

export interface LegendPage { width: number; height: number; columns: { from: number; height: number; x: number }[]; cut: boolean }
/** Verdeelt een lange legende over kolommen en hoogstens zes bladen. Rijen zijn bij GeoServer 20 pixels hoog. */
export function legendColumns(w: number, h: number, pageWidth: number, pageHeight: number): LegendPage[] {
  const tall = Math.max(20, Math.floor(pageHeight / 20) * 20), step = w + 24, across = Math.max(1, Math.floor((pageWidth + 24) / step)), pages: LegendPage[] = [];
  // Een smalle maar te brede legende blijft een kolom; ze wordt dan verkleind.
  for (let from = 0; from < h && pages.length < 6;) {
    const columns: LegendPage['columns'] = [];
    for (let i = 0; i < across && from < h; i++) { const height = Math.min(tall, h - from); columns.push({ from, height, x: i * step }); from += height; }
    pages.push({ width: columns.length * step - 24, height: columns[0].height, columns, cut: pages.length === 5 && from < h });
  }
  return pages;
}
