import type { Contour } from '../geo/contours';
import type { Heightfield } from '../geo/heightfield';
import type { Frame } from '../geo/frame';
import { FIELD, HIGH, LOW, type Green } from '../data/green';
import type { OsmData, Ring } from '../data/osm';
import type { Feature, Geometry, LayerConfig, Position } from '../services/types';

export interface DrapeTheme { name: string; ground: string; low: string; high: string; road: string; path: string; rail: string; water: string; green: string; forest: string; contour: string; building: string; tree: string; block: string; background: string }

export const THEMES: Record<string, DrapeTheme> = {
  maquette: { name: 'Maquette', ground: '#f3efe6', low: '#ebe5d8', high: '#fbf9f4', road: '#ffffff', path: '#e2dccf', rail: '#b9b1a2', water: '#b8ccd2', green: '#dde2cb', forest: '#c9d2b4', contour: '#8a7a5f', building: '#ffffff', tree: '#c3cbb0', block: '#d6cdbc', background: '#e9e6df' },
  terrein: { name: 'Hoogtekleur', ground: '#dfe3c8', low: '#7fa38a', high: '#d8b787', road: '#f7f3ea', path: '#e8dfcb', rail: '#6d6a63', water: '#5f93ab', green: '#a9c08a', forest: '#6f9468', contour: '#5a5340', building: '#f6f1e7', tree: '#5f8459', block: '#8d7b62', background: '#dfe6e8' },
  nacht: { name: 'Donker', ground: '#23282b', low: '#1c2124', high: '#343c40', road: '#586268', path: '#444d52', rail: '#6d5f4a', water: '#17394a', green: '#29382d', forest: '#223327', contour: '#728087', building: '#c9ced0', tree: '#3f5a46', block: '#15191b', background: '#101416' },
};

const mix = (a: string, b: string, t: number): number[] => {
  const p = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  const x = p(a), y = p(b);
  return x.map((v, i) => v + (y[i] - v) * t);
};

const greens = new WeakMap<Green, Map<DrapeTheme, HTMLCanvasElement>>();
/** Groenkaart in de kleuren van het thema; buiten het groen is het beeld doorzichtig. */
export function greenCanvas(g: Green, theme: DrapeTheme): HTMLCanvasElement {
  let made = greens.get(g);
  if (!made) greens.set(g, (made = new Map()));
  let c = made.get(theme);
  if (c) return c;
  c = document.createElement('canvas'); c.width = c.height = g.n;
  const ctx = c.getContext('2d')!, img = ctx.createImageData(g.n, g.n), rgb = (hex: string, alpha: number) => [...[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)), alpha];
  const colors: Record<number, number[]> = { [HIGH]: rgb(theme.forest, 255), [LOW]: rgb(theme.green, 255), [FIELD]: rgb(theme.green, 110) };
  g.data.forEach((v, i) => { const q = colors[v]; if (q) img.data.set(q, i * 4); });
  ctx.putImageData(img, 0, 0);
  made.set(theme, c);
  return c;
}

export interface DrapeInput {
  frame: Frame; hf: Heightfield; theme: DrapeTheme; osm: OsmData | null; showOsm: boolean; contours: Contour[] | null;
  overlays: { title: string; canvas: HTMLCanvasElement; opacity: number; smooth: boolean }[];
  /** Historische kaart of luchtfoto, boven het thema van vandaag en onder de kaartlagen. */
  period?: { title: string; canvas: HTMLCanvasElement; opacity: number };
  layers: { config: LayerConfig; raster?: HTMLCanvasElement; features?: Feature[] }[];
}
export interface DrapePart { title: string; draw: (ctx: CanvasRenderingContext2D) => void }

/** Stapelt grondkleur, OSM-thema's, analyses, kaartlagen en hoogtelijnen op één canvas (noord boven). */
export class Drape {
  readonly canvas = document.createElement('canvas');
  constructor(readonly size: number) { this.canvas.width = this.canvas.height = size; }

  paint(parts: DrapePart[]): void { const ctx = this.canvas.getContext('2d')!; for (const p of parts) p.draw(ctx); }

  /** Elke laag apart, zodat ze ook als losse platen getoond kunnen worden. */
  parts(o: DrapeInput): DrapePart[] {
    const { frame, theme } = o;
    const scale = (ctx: CanvasRenderingContext2D) => ctx.canvas.width / frame.size;
    const path = (ctx: CanvasRenderingContext2D, r: Ring, close: boolean) => {
      const k = scale(ctx);
      r.forEach(([x, z], i) => (i ? ctx.lineTo((x + frame.half) * k, (z + frame.half) * k) : ctx.moveTo((x + frame.half) * k, (z + frame.half) * k)));
      if (close) ctx.closePath();
    };
    const parts: DrapePart[] = [{ title: 'Terrein', draw: (ctx) => this.ground(ctx, o.hf, theme) }];
    for (const v of o.overlays) parts.push({
      title: v.title,
      draw: (ctx) => { ctx.globalAlpha = v.opacity; ctx.imageSmoothingEnabled = v.smooth; ctx.imageSmoothingQuality = 'high'; ctx.drawImage(v.canvas, 0, 0, ctx.canvas.width, ctx.canvas.height); ctx.imageSmoothingEnabled = true; ctx.globalAlpha = 1; },
    });
    const osm = o.osm;
    if (osm && o.showOsm) parts.push({
      title: 'Wegen, water en groen',
      draw: (ctx) => {
        const k = scale(ctx);
        ctx.lineCap = ctx.lineJoin = 'round';
        if (osm.green && !o.overlays.length) { ctx.imageSmoothingQuality = 'high'; ctx.drawImage(greenCanvas(osm.green, theme), 0, 0, ctx.canvas.width, ctx.canvas.height); }
        for (const kind of ['green', 'forest', 'water', 'road'] as const) {
          // Groenvlakken blijven doorschijnend als er een analyse onder ligt.
          ctx.globalAlpha = !o.overlays.length || kind === 'water' ? 1 : kind === 'road' ? 0.6 : 0;
          ctx.fillStyle = theme[kind];
          for (const a of osm.areas) if (a.kind === kind) for (const rings of a.polygons) { ctx.beginPath(); rings.forEach((r) => path(ctx, r, true)); ctx.fill('evenodd'); }
        }
        ctx.globalAlpha = o.overlays.length ? 0.6 : 1;
        for (const kind of ['water', 'path', 'rail', 'road'] as const) {
          ctx.strokeStyle = theme[kind];
          for (const w of osm.ways) if (w.kind === kind) { ctx.lineWidth = Math.max(1, w.width * k); ctx.beginPath(); path(ctx, w.points, false); ctx.stroke(); }
        }
        ctx.globalAlpha = 1;
      },
    });
    const period = o.period;
    if (period) parts.push({ title: period.title, draw: (ctx) => { ctx.globalAlpha = period.opacity; ctx.imageSmoothingQuality = 'high'; ctx.drawImage(period.canvas, 0, 0, ctx.canvas.width, ctx.canvas.height); ctx.globalAlpha = 1; } });
    for (const l of o.layers) {
      if (!l.config.visible || (!l.raster && !l.features)) continue;
      parts.push({
        title: l.config.title,
        draw: (ctx) => {
          ctx.globalAlpha = l.config.opacity;
          if (l.raster) ctx.drawImage(l.raster, 0, 0, ctx.canvas.width, ctx.canvas.height);
          if (l.features && l.config.vector) {
            const k = scale(ctx);
            ctx.lineCap = ctx.lineJoin = 'round';
            const p = (c: Position): [number, number] => { const [x, z] = frame.toScene(c[0], c[1]); return [(x + frame.half) * k, (z + frame.half) * k]; };
            for (const f of l.features) if (f.geometry) this.feature(ctx, f.geometry, l.config, p, k);
          }
          ctx.globalAlpha = 1;
        },
      });
    }
    const contours = o.contours;
    if (contours?.length) parts.push({
      title: 'Hoogtelijnen',
      draw: (ctx) => {
        ctx.strokeStyle = theme.contour;
        for (const c of contours) {
          ctx.lineWidth = Math.max(1, (c.major ? 0.0014 : 0.0007) * ctx.canvas.width);
          ctx.globalAlpha = c.major ? 0.95 : 0.7;
          for (const r of c.lines) { ctx.beginPath(); path(ctx, r, false); ctx.stroke(); }
        }
        ctx.globalAlpha = 1;
      },
    });
    return parts;
  }

  private readonly grounds = new WeakMap<Heightfield, { key: string; canvas: HTMLCanvasElement }>();
  private ground(ctx: CanvasRenderingContext2D, hf: Heightfield, theme: DrapeTheme): void {
    const key = theme.low + theme.high, kept = this.grounds.get(hf), canvas = kept?.key === key ? kept.canvas : this.tinted(hf, theme);
    this.grounds.set(hf, { key, canvas });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(canvas, 0, 0, ctx.canvas.width, ctx.canvas.height);
  }
  /** Hoogte als kleur, een beeldpunt per hoogtepunt. */
  private tinted(hf: Heightfield, theme: DrapeTheme): HTMLCanvasElement {
    const { n } = hf;
    const c = document.createElement('canvas');
    c.width = c.height = n;
    const g = c.getContext('2d')!;
    const img = g.createImageData(n, n);
    const range = Math.max(hf.max - hf.min, 2), [r0, g0, b0] = mix(theme.low, theme.high, 0), [r1, g1, b1] = mix(theme.low, theme.high, 1), px = img.data;
    for (let k = 0, q = 0; k < n * n; k++, q += 4) {
      const t = Math.min(1, (hf.data[k] - hf.min) / range);
      px[q] = r0 + (r1 - r0) * t; px[q + 1] = g0 + (g1 - g0) * t; px[q + 2] = b0 + (b1 - b0) * t; px[q + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    return c;
  }

  private feature(ctx: CanvasRenderingContext2D, g: Geometry, config: LayerConfig, p: (c: Position) => [number, number], k: number): void {
    const style = config.vector!;
    const alpha = config.opacity;
    ctx.strokeStyle = ctx.fillStyle = style.color;
    ctx.lineWidth = Math.max(1.2, style.width * k);
    const path = (r: Position[], close: boolean) => { r.forEach((c, i) => (i ? ctx.lineTo(...p(c)) : ctx.moveTo(...p(c)))); if (close) ctx.closePath(); };
    const polygon = (rings: Position[][]) => {
      ctx.beginPath(); rings.forEach((r) => path(r, true));
      if (style.fill) { ctx.globalAlpha = alpha * 0.3; ctx.fill('evenodd'); ctx.globalAlpha = alpha; }
      ctx.stroke();
    };
    const point = (c: Position) => { ctx.beginPath(); ctx.arc(...p(c), Math.max(4, style.width * 1.8 * k), 0, 7); ctx.fill(); };
    switch (g.type) {
      case 'Point': point(g.coordinates); break;
      case 'MultiPoint': g.coordinates.forEach(point); break;
      case 'LineString': ctx.beginPath(); path(g.coordinates, false); ctx.stroke(); break;
      case 'MultiLineString': for (const l of g.coordinates) { ctx.beginPath(); path(l, false); ctx.stroke(); } break;
      case 'Polygon': polygon(g.coordinates); break;
      case 'MultiPolygon': g.coordinates.forEach(polygon); break;
      case 'GeometryCollection': g.geometries.forEach((x) => this.feature(ctx, x, config, p, k)); break;
    }
  }
}
