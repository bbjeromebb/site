import { Frame, isKnownCrs, normalizeCrs } from './frame';
import { Heightfield, fillGaps } from './heightfield';
import { fetchChecked, withParams } from '../services/http';

const TILE = 256;
const TERRARIUM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

export function decodeTerrarium(r: number, g: number, b: number): number {
  return r * 256 + g + b / 256 - 32768;
}

/** Wereldwijde hoogte (Terrain Tiles op AWS). In België is de onderliggende resolutie ongeveer 25 tot 30 m. */
export async function loadTerrarium(frame: Frame, n: number, signal?: AbortSignal): Promise<Heightfield> {
  const metersPerPixel = (z: number) => (40075016.686 * frame.cos) / (TILE * 2 ** z);
  let z = 14;
  while (z > 5 && frame.size / metersPerPixel(z) > 1400) z--;
  const world = TILE * 2 ** z;
  const toPixel = (lon: number, lat: number): [number, number] => {
    const s = Math.sin((lat * Math.PI) / 180);
    return [((lon + 180) / 360) * world, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * world];
  };
  const [px0, py0] = toPixel(...frame.toLonLat(-frame.half, -frame.half));
  const [px1, py1] = toPixel(...frame.toLonLat(frame.half, frame.half));
  const tx0 = Math.floor((px0 - 1) / TILE), ty0 = Math.floor((py0 - 1) / TILE);
  const tx1 = Math.floor((px1 + 1) / TILE), ty1 = Math.floor((py1 + 1) / TILE);
  const canvas = document.createElement('canvas');
  canvas.width = (tx1 - tx0 + 1) * TILE; canvas.height = (ty1 - ty0 + 1) * TILE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const jobs: Promise<void>[] = [];
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
    const url = TERRARIUM.replace('{z}', String(z)).replace('{x}', String(((tx % 2 ** z) + 2 ** z) % 2 ** z)).replace('{y}', String(ty));
    jobs.push(fetchChecked(url, { signal }).then((r) => r.blob())
      .then((b) => createImageBitmap(b, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }))
      .then((img) => ctx.drawImage(img, (tx - tx0) * TILE, (ty - ty0) * TILE)));
  }
  await Promise.all(jobs);
  const { data: px, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const at = (x: number, y: number) => {
    const k = (Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))) * 4;
    return decodeTerrarium(px[k], px[k + 1], px[k + 2]);
  };
  const out = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const gx = px0 + ((px1 - px0) * i) / (n - 1) - tx0 * TILE - 0.5;
    const gy = py0 + ((py1 - py0) * j) / (n - 1) - ty0 * TILE - 0.5;
    const x = Math.floor(gx), y = Math.floor(gy), fx = gx - x, fy = gy - y;
    out[j * n + i] = (at(x, y) * (1 - fx) + at(x + 1, y) * fx) * (1 - fy) + (at(x, y + 1) * (1 - fx) + at(x + 1, y + 1) * fx) * fy;
  }
  return new Heightfield(n, frame.size, out, 'Terrain Tiles (AWS)');
}

/** Zet een GeoTIFF met hoogtes om naar het raster van het gebied. */
export async function heightfieldFromGeoTiff(buffer: ArrayBuffer, frame: Frame, n: number, label: string, forcedCrs?: string): Promise<Heightfield> {
  const { fromArrayBuffer } = await import('geotiff');
  const tiff = await fromArrayBuffer(buffer);
  const image = await tiff.getImage();
  const keys = (image.getGeoKeys() ?? {}) as Record<string, number>;
  const epsg = keys.ProjectedCSTypeGeoKey ?? keys.GeographicTypeGeoKey;
  const fromFile = epsg && epsg !== 32767 ? normalizeCrs(`EPSG:${epsg}`) : null;
  const crs = fromFile && isKnownCrs(fromFile) ? fromFile : forcedCrs;
  if (!crs) throw new Error('De GeoTIFF bevat geen ondersteund coördinatenstelsel.');
  const [minX, minY, maxX, maxY] = image.getBoundingBox();
  const w = image.getWidth(), h = image.getHeight();
  const b = frame.bounds(crs);
  const resX = (maxX - minX) / w, resY = (maxY - minY) / h;
  // Lees enkel het venster dat het gebied overlapt.
  const x0 = Math.max(0, Math.floor((b.minX - minX) / resX) - 1), x1 = Math.min(w, Math.ceil((b.maxX - minX) / resX) + 2);
  const y0 = Math.max(0, Math.floor((maxY - b.maxY) / resY) - 1), y1 = Math.min(h, Math.ceil((maxY - b.minY) / resY) + 2);
  if (x1 <= x0 || y1 <= y0) throw new Error('De GeoTIFF overlapt niet met het gekozen gebied.');
  const scale = Math.min(1, 2048 / Math.max(x1 - x0, y1 - y0));
  const rw = Math.max(2, Math.round((x1 - x0) * scale)), rh = Math.max(2, Math.round((y1 - y0) * scale));
  const raster = (await image.readRasters({ window: [x0, y0, x1, y1], width: rw, height: rh, samples: [0], interleave: true })) as unknown as ArrayLike<number>;
  const nodata = image.getGDALNoData();
  const value = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= rw || y >= rh) return NaN;
    const v = raster[y * rw + x];
    return v === nodata || !Number.isFinite(v) || v < -1000 || v > 9500 ? NaN : v;
  };
  const out = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const [cx, cy] = frame.sceneToCrs(crs, (i / (n - 1) - 0.5) * frame.size, (j / (n - 1) - 0.5) * frame.size);
    const gx = ((cx - minX) / resX - x0) * (rw / (x1 - x0)) - 0.5;
    const gy = ((maxY - cy) / resY - y0) * (rh / (y1 - y0)) - 0.5;
    const x = Math.floor(gx), y = Math.floor(gy), fx = gx - x, fy = gy - y;
    let sum = 0, wt = 0;
    for (const [dx, dy, k] of [[0, 0, (1 - fx) * (1 - fy)], [1, 0, fx * (1 - fy)], [0, 1, (1 - fx) * fy], [1, 1, fx * fy]]) {
      const v = value(x + dx, y + dy);
      if (!Number.isNaN(v)) { sum += v * k; wt += k; }
    }
    out[j * n + i] = wt > 1e-6 ? sum / wt : NaN;
  }
  const missing = fillGaps(out, n);
  if (missing === out.length) throw new Error('De GeoTIFF bevat geen geldige hoogtes binnen het gebied.');
  const share = Math.round((missing / out.length) * 100);
  return new Heightfield(n, frame.size, out, share > 0 ? `${label} (${share}% aangevuld)` : label);
}

export interface WcsConfig { url: string; coverage: string; crs: string }

/** Standaard: Digitaal Hoogtemodel Vlaanderen II, terreinmodel (lidar, 1 m). */
export const DHMV_WCS: WcsConfig = {
  url: 'https://geo.api.vlaanderen.be/el-dtm/wcs', coverage: 'EL.GridCoverage.DTM', crs: 'EPSG:3857',
};

/** Oppervlaktemodel uit dezelfde lidarvlucht: maaiveld inclusief gebouwen en bomen. */
export const DHMV_DSM: WcsConfig = {
  url: 'https://geo.api.vlaanderen.be/el-dsm/wcs', coverage: 'EL.GridCoverage.DSM', crs: 'EPSG:3857',
};
export const DHMV_SOURCE = 'Digitaal Hoogtemodel Vlaanderen II';

export const inFlanders = (lon: number, lat: number) => lon > 2.5 && lon < 5.95 && lat > 50.67 && lat < 51.51;

export function wcsUrl(cfg: WcsConfig, frame: Frame, maxPixels = 2000): string {
  const b = frame.bounds(cfg.crs, 5);
  // Web Mercator rekt afstanden uit: reken in echte meters, tot maximaal 1 m per pixel.
  const pixels = String(Math.min(maxPixels, Math.ceil(frame.size + 10)));
  return withParams(cfg.url, {
    SERVICE: 'WCS', VERSION: '1.0.0', REQUEST: 'GetCoverage', COVERAGE: cfg.coverage, CRS: cfg.crs, RESPONSE_CRS: cfg.crs,
    BBOX: [b.minX, b.minY, b.maxX, b.maxY].map((v) => v.toFixed(3)).join(','), WIDTH: pixels, HEIGHT: pixels, FORMAT: 'GeoTIFF',
  });
}

export async function loadWcs(cfg: WcsConfig, frame: Frame, n: number, signal?: AbortSignal): Promise<Heightfield> {
  const res = await fetchChecked(wcsUrl(cfg, frame), { signal, timeout: 90000 });
  const buffer = await res.arrayBuffer();
  const head = new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength));
  if (!(head[0] === 0x49 && head[1] === 0x49) && !(head[0] === 0x4d && head[1] === 0x4d)) {
    throw new Error(`De WCS gaf geen GeoTIFF terug: ${new TextDecoder().decode(buffer.slice(0, 300)).replace(/<[^>]+>/g, ' ').trim()}`);
  }
  return heightfieldFromGeoTiff(buffer, frame, n, cfg.coverage === DHMV_WCS.coverage || cfg.coverage === DHMV_DSM.coverage ? DHMV_SOURCE : `WCS ${cfg.coverage}`, cfg.crs);
}
