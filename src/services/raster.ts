import { Frame, isGeographic, type Bounds } from '../geo/frame';
import { fetchChecked, withParams } from './http';
import type { LayerConfig, WmtsConfig } from './types';

/** Tekent een beeld met een gekend kader in willekeurig stelsel op het vierkant van het gebied. */
function drawBounds(ctx: CanvasRenderingContext2D, img: CanvasImageSource, w: number, h: number, crs: string, b: Bounds, frame: Frame): void {
  const px = ctx.canvas.width / frame.size;
  const p = (x: number, y: number) => {
    const [sx, sz] = frame.crsToScene(crs, x, y);
    return [(sx + frame.half) * px, (sz + frame.half) * px];
  };
  const [ox, oy] = p(b.minX, b.maxY);
  const [ax, ay] = p(b.maxX, b.maxY);
  const [cx, cy] = p(b.minX, b.minY);
  ctx.setTransform((ax - ox) / w, (ay - oy) / w, (cx - ox) / h, (cy - oy) / h, ox, oy);
  ctx.drawImage(img, 0, 0);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

async function loadImage(url: string, signal?: AbortSignal): Promise<ImageBitmap> {
  const res = await fetchChecked(url, { signal });
  const type = res.headers.get('content-type') ?? '';
  if (/xml|html|json|text/.test(type)) {
    const message = (await res.text()).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
    throw new Error(`De dienst gaf geen beeld terug: ${message || type}`);
  }
  return createImageBitmap(await res.blob());
}

/** WMS 1.3.0 gebruikt voor EPSG:4326 en 4258 de volgorde breedte, lengte. */
export function bboxParam(version: string, crs: string, b: Bounds): string {
  const flip = version.startsWith('1.3') && (crs === 'EPSG:4326' || crs === 'EPSG:4258');
  return (flip ? [b.minY, b.minX, b.maxY, b.maxX] : [b.minX, b.minY, b.maxX, b.maxY]).join(',');
}

export function wmsParams(layer: LayerConfig, frame: Frame, size: number): { params: Record<string, string>; bounds: Bounds; crs: string; w: number; h: number } {
  const crs = layer.crs ?? 'EPSG:3857';
  const version = layer.version ?? '1.3.0';
  const bounds = frame.bounds(crs);
  const s = Math.min(size, layer.maxSize ?? 4096);
  // Bij graden is een vierkant op het terrein geen vierkant in kaarteenheden: hou het beeld zelf vierkant.
  const ratio = isGeographic(crs) ? 1 : (bounds.maxX - bounds.minX) / (bounds.maxY - bounds.minY);
  const w = Math.round(ratio >= 1 ? s : s * ratio), h = Math.round(ratio >= 1 ? s / ratio : s);
  return {
    bounds, crs, w, h,
    params: {
      SERVICE: 'WMS', VERSION: version, LAYERS: layer.name, STYLES: layer.style ?? '',
      [version.startsWith('1.3') ? 'CRS' : 'SRS']: crs === 'OGC:CRS84' ? 'CRS:84' : crs,
      BBOX: bboxParam(version, crs, bounds), WIDTH: String(w), HEIGHT: String(h),
    },
  };
}

export function wmtsTileUrl(layer: LayerConfig, cfg: WmtsConfig, matrix: string, row: number, col: number): string {
  if (cfg.template) {
    const values: Record<string, string> = { layer: layer.name, style: cfg.style, tilematrixset: cfg.matrixSet, tilematrix: matrix, tilerow: String(row), tilecol: String(col) };
    for (const [k, v] of Object.entries(cfg.dimensions)) values[k.toLowerCase()] = v;
    return cfg.template.replace(/\{([^}]+)\}/g, (all, k: string) => values[k.toLowerCase()] ?? all);
  }
  return withParams(cfg.kvpUrl ?? layer.url, {
    SERVICE: 'WMTS', REQUEST: 'GetTile', VERSION: '1.0.0', LAYER: layer.name, STYLE: cfg.style, FORMAT: cfg.format,
    TILEMATRIXSET: cfg.matrixSet, TILEMATRIX: matrix, TILEROW: String(row), TILECOL: String(col), ...cfg.dimensions,
  });
}

export const WEB_MERCATOR_MATRICES = Array.from({ length: 20 }, (_, z) => ({
  id: String(z), metersPerUnitPixel: 156543.03392804097 / 2 ** z, originX: -20037508.342789244, originY: 20037508.342789244,
  tileWidth: 256, tileHeight: 256, cols: 2 ** z, rows: 2 ** z,
}));

const MAX_TILES = 100;

async function drawTiles(ctx: CanvasRenderingContext2D, frame: Frame, cfg: Pick<WmtsConfig, 'crs' | 'matrices'>, url: (m: string, row: number, col: number) => string, signal?: AbortSignal): Promise<void> {
  const b = frame.bounds(cfg.crs);
  const range = (m: (typeof cfg.matrices)[number]) => {
    const tw = m.metersPerUnitPixel * m.tileWidth, th = m.metersPerUnitPixel * m.tileHeight;
    return {
      tw, th,
      c0: Math.max(0, Math.floor((b.minX - m.originX) / tw)), c1: Math.min(m.cols - 1, Math.floor((b.maxX - m.originX) / tw)),
      r0: Math.max(0, Math.floor((m.originY - b.maxY) / th)), r1: Math.min(m.rows - 1, Math.floor((m.originY - b.minY) / th)),
    };
  };
  const target = (b.maxX - b.minX) / ctx.canvas.width;
  // Kies het fijnste niveau dat nodig is, zonder meer dan MAX_TILES tegels op te vragen.
  let chosen = cfg.matrices[0];
  for (const m of cfg.matrices) {
    const r = range(m);
    if ((r.c1 - r.c0 + 1) * (r.r1 - r.r0 + 1) > MAX_TILES) break;
    chosen = m;
    if (m.metersPerUnitPixel <= target * 1.3) break;
  }
  const r = range(chosen);
  if (r.c1 < r.c0 || r.r1 < r.r0) throw new Error('De laag dekt dit gebied niet.');
  let failed = 0, total = 0;
  let lastError: unknown;
  const jobs: Promise<void>[] = [];
  for (let row = r.r0; row <= r.r1; row++) for (let col = r.c0; col <= r.c1; col++) {
    total++;
    jobs.push(loadImage(url(chosen.id, row, col), signal).then((img) => {
      const minX = chosen.originX + col * r.tw, maxY = chosen.originY - row * r.th;
      drawBounds(ctx, img, img.width, img.height, cfg.crs, { minX, maxY, maxX: minX + r.tw, minY: maxY - r.th }, frame);
    }).catch((e) => { failed++; lastError = e; }));
  }
  await Promise.all(jobs);
  if (signal?.aborted) throw signal.reason;
  if (failed === total) throw lastError;
}

/** Haalt een rasterlaag op en geeft een canvas terug dat exact het gebied dekt (noord boven). */
export async function renderRaster(layer: LayerConfig, frame: Frame, size: number, signal?: AbortSignal): Promise<HTMLCanvasElement> {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  if (layer.kind === 'wms') {
    const { params, bounds, crs, w, h } = wmsParams(layer, frame, size);
    const format = layer.format ?? 'image/png';
    const url = withParams(layer.url, { ...params, REQUEST: 'GetMap', FORMAT: format, ...(format.startsWith('image/png') ? { TRANSPARENT: 'TRUE' } : {}) });
    const img = await loadImage(url, signal);
    drawBounds(ctx, img, img.width || w, img.height || h, crs, bounds, frame);
  } else if (layer.kind === 'arcgis') {
    const b = frame.bounds('EPSG:3857');
    const s = Math.min(size, layer.maxSize ?? 4096);
    const image = /ImageServer$/i.test(layer.url);
    const url = withParams(`${layer.url}/${image ? 'exportImage' : 'export'}`, {
      bbox: [b.minX, b.minY, b.maxX, b.maxY].join(','), bboxSR: '3857', imageSR: '3857', size: `${s},${s}`, format: 'png32', transparent: 'true', f: 'image',
      ...(layer.name && !image ? { layers: `show:${layer.name}` } : {}),
    });
    const img = await loadImage(url, signal);
    drawBounds(ctx, img, img.width, img.height, 'EPSG:3857', b, frame);
  } else if (layer.kind === 'wmts' && layer.wmts) {
    const cfg = layer.wmts;
    await drawTiles(ctx, frame, cfg, (m, row, col) => wmtsTileUrl(layer, cfg, m, row, col), signal);
  } else if (layer.kind === 'xyz') {
    await drawTiles(ctx, frame, { crs: 'EPSG:3857', matrices: WEB_MERCATOR_MATRICES }, (m, row, col) => {
      const z = Number(m);
      return layer.url.replace(/\{z\}/gi, m).replace(/\{x\}/gi, String(col)).replace(/\{y\}/gi, String(row)).replace(/\{-y\}/gi, String(2 ** z - 1 - row)).replace(/\{s\}/gi, 'abc'[(row + col) % 3]);
    }, signal);
  } else throw new Error('Dit is geen rasterlaag.');
  return canvas;
}

/** Vraagt attributen op een punt van een WMS-laag; HTML wordt herleid tot platte tekst. */
export async function featureInfo(layer: LayerConfig, frame: Frame, x: number, z: number, signal?: AbortSignal): Promise<string> {
  const size = 1024;
  const { params, bounds, crs, w, h } = wmsParams(layer, frame, size);
  const [cx, cy] = frame.sceneToCrs(crs, x, z);
  const i = Math.round(((cx - bounds.minX) / (bounds.maxX - bounds.minX)) * (w - 1));
  const j = Math.round(((bounds.maxY - cy) / (bounds.maxY - bounds.minY)) * (h - 1));
  const available = layer.infoFormats ?? [];
  const format = ['application/json', 'application/geo+json', 'application/geojson', 'text/plain', 'text/html'].find((f) => available.includes(f)) ?? available[0] ?? 'text/plain';
  const v13 = (layer.version ?? '1.3.0').startsWith('1.3');
  const res = await fetchChecked(withParams(layer.url, {
    ...params, REQUEST: 'GetFeatureInfo', QUERY_LAYERS: layer.name, INFO_FORMAT: format, FEATURE_COUNT: '5', FORMAT: layer.format ?? 'image/png',
    [v13 ? 'I' : 'X']: String(i), [v13 ? 'J' : 'Y']: String(j),
  }), { signal, timeout: 20000 });
  const body = await res.text();
  if (/json/.test(format)) {
    try {
      const features = (JSON.parse(body).features ?? []) as { properties?: Record<string, unknown> }[];
      return features.map((f) => Object.entries(f.properties ?? {}).filter(([, v]) => v !== null && v !== '').map(([k, v]) => `${k}: ${String(v)}`).join('\n')).join('\n\n');
    } catch { /* val terug op platte tekst */ }
  }
  if (/html/.test(format)) {
    const doc = new DOMParser().parseFromString(body, 'text/html');
    doc.querySelectorAll('script,style,head').forEach((e) => e.remove());
    const rows = [...doc.querySelectorAll('tr')].map((r) => [...r.children].map((c) => c.textContent?.trim()).join(': '));
    return (rows.length ? rows.join('\n') : doc.body.textContent ?? '').replace(/\n\s*\n+/g, '\n').trim();
  }
  return body.trim();
}
