import proj4 from 'proj4';

interface Converter { forward(p: number[]): number[]; inverse(p: number[]): number[] }

proj4.defs('EPSG:31370', '+proj=lcc +lat_0=90 +lon_0=4.36748666666667 +lat_1=51.1666672333333 +lat_2=49.8333339 +x_0=150000.013 +y_0=5400088.438 +ellps=intl +towgs84=-106.8686,52.2978,-103.7239,0.3366,-0.457,1.8422,-1.2747 +units=m +no_defs');
proj4.defs('EPSG:3812', '+proj=lcc +lat_0=50.797815 +lon_0=4.35921583333333 +lat_1=49.8333333333333 +lat_2=51.1666666666667 +x_0=649328 +y_0=665262 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs');
proj4.defs('EPSG:28992', '+proj=sterea +lat_0=52.1561605555556 +lon_0=5.38763888888889 +k=0.9999079 +x_0=155000 +y_0=463000 +ellps=bessel +towgs84=565.4171,50.3319,465.5524,1.9342,-1.6677,9.1019,4.0725 +units=m +no_defs');
proj4.defs('EPSG:2154', '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs');
for (const zone of [30, 31, 32, 33]) {
  proj4.defs(`EPSG:258${zone}`, `+proj=utm +zone=${zone} +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs`);
  proj4.defs(`EPSG:326${zone}`, `+proj=utm +zone=${zone} +datum=WGS84 +units=m +no_defs`);
}
proj4.defs('EPSG:4258', '+proj=longlat +ellps=GRS80 +no_defs');

export const CRS_OPTIONS: { code: string; label: string }[] = [
  { code: 'EPSG:31370', label: 'Lambert 72 (31370)' },
  { code: 'EPSG:3812', label: 'Lambert 2008 (3812)' },
  { code: 'EPSG:25831', label: 'ETRS89 / UTM 31N (25831)' },
  { code: 'EPSG:28992', label: 'RD New (28992)' },
  { code: 'EPSG:2154', label: 'Lambert-93 (2154)' },
  { code: 'EPSG:3857', label: 'Web Mercator (3857)' },
  { code: 'EPSG:4326', label: 'WGS 84 (4326)' },
];

/** Samengestelde stelsels (ligging + hoogte) herleid tot hun horizontale deel. */
const COMPOUND: Record<string, string> = { '6190': '31370', '8370': '3812', '7415': '28992' };

/** Herleidt "urn:ogc:def:crs:EPSG::31370", "http://.../EPSG/0/31370" enz. tot "EPSG:31370". */
export function normalizeCrs(value: string | null | undefined): string | null {
  if (!value) return null;
  if (/CRS:?84/i.test(value)) return 'OGC:CRS84';
  const m = /EPSG[^\d]*(?:[\d.]+[:/])?(\d{4,6})/i.exec(value);
  return m ? `EPSG:${COMPOUND[m[1]] ?? m[1]}` : null;
}

export function isKnownCrs(code: string): boolean {
  return code === 'OGC:CRS84' || Boolean(proj4.defs(code));
}

export function isGeographic(code: string): boolean {
  return code === 'EPSG:4326' || code === 'EPSG:4258' || code === 'OGC:CRS84';
}

const converters = new Map<string, Converter>();
function converter(code: string): Converter {
  const key = code === 'OGC:CRS84' ? 'EPSG:4326' : code;
  let c = converters.get(key);
  if (!c) {
    if (!proj4.defs(key)) throw new Error(`Coördinatenstelsel ${code} wordt niet ondersteund.`);
    c = proj4('EPSG:4326', key) as Converter;
    converters.set(key, c);
  }
  return c;
}

/** Coördinaten zijn steeds in volgorde x (oost/lengte), y (noord/breedte). */
export function fromLonLat(code: string, lon: number, lat: number): [number, number] {
  const [x, y] = converter(code).forward([lon, lat]);
  return [x, y];
}
export function toLonLat(code: string, x: number, y: number): [number, number] {
  const [lon, lat] = converter(code).inverse([x, y]);
  return [lon, lat];
}

export interface Bounds { minX: number; minY: number; maxX: number; maxY: number }

const R = 6378137;

/**
 * Lokaal vlak in meter rond een middelpunt: x = oost, z = zuid, oorsprong in het midden.
 * Gebaseerd op Web Mercator met schaalcorrectie; de afwijking blijft rond 0,2%. Meten gebeurt met `metric`.
 */
export class Frame {
  readonly cos: number;
  private readonly mx: number;
  private readonly my: number;

  constructor(readonly lon: number, readonly lat: number, readonly size: number) {
    this.cos = Math.cos((lat * Math.PI) / 180);
    this.mx = (R * lon * Math.PI) / 180;
    this.my = R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  }
  get half(): number { return this.size / 2; }

  toScene(lon: number, lat: number): [number, number] {
    const x = (R * lon * Math.PI) / 180;
    const y = R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
    return [(x - this.mx) * this.cos, -(y - this.my) * this.cos];
  }
  toLonLat(x: number, z: number): [number, number] {
    const mx = this.mx + x / this.cos;
    const my = this.my - z / this.cos;
    return [(mx / R) * (180 / Math.PI), (Math.atan(Math.sinh(my / R)) * 180) / Math.PI];
  }
  crsToScene(code: string, x: number, y: number): [number, number] {
    const [lon, lat] = toLonLat(code, x, y);
    return this.toScene(lon, lat);
  }
  sceneToCrs(code: string, x: number, z: number): [number, number] {
    const [lon, lat] = this.toLonLat(x, z);
    return fromLonLat(code, lon, lat);
  }
  private plane: Converter | null = null;
  private get local(): Converter { return (this.plane ??= proj4('EPSG:4326', `+proj=tmerc +lat_0=${this.lat} +lon_0=${this.lon} +k=1 +x_0=0 +y_0=0 +ellps=WGS84 +units=m +no_defs`) as Converter); }
  /** Oost en noord in echte meter rond het midden. Het scènevlak zelf wijkt tot 0,2% af: goed om te tonen, niet om te meten. */
  metric(x: number, z: number): [number, number] {
    const [e, n] = this.local.forward(this.toLonLat(x, z));
    return [e, n];
  }
  /** Lengte en breedte uit oost en noord in echte meter. */
  fromMetric(e: number, n: number): [number, number] { const [lon, lat] = this.local.inverse([e, n]); return [lon, lat]; }
  /** Omhullende van het gebied in een ander stelsel (hoeken en randmiddens). */
  bounds(code: string, margin = 0): Bounds {
    const h = this.half + margin;
    const b: Bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const sx of [-h, 0, h]) for (const sz of [-h, 0, h]) {
      const [x, y] = this.sceneToCrs(code, sx, sz);
      b.minX = Math.min(b.minX, x); b.maxX = Math.max(b.maxX, x);
      b.minY = Math.min(b.minY, y); b.maxY = Math.max(b.maxY, y);
    }
    return b;
  }
  /** Hoek (radialen, tegenwijzerzin) om rasternoorden van een stelsel te draaien naar het noorden van de scène. */
  gridRotation(code: string): number {
    if (isGeographic(code)) return 0;
    const [x, y] = this.sceneToCrs(code, 0, 0);
    const [ax, az] = this.crsToScene(code, x, y);
    const [bx, bz] = this.crsToScene(code, x, y + 100);
    return Math.atan2(-(bx - ax), -(bz - az));
  }
}

/** Raadt het stelsel van ruwe modelcoördinaten op basis van hun grootteorde, binnen België. */
export function guessCrs(x: number, y: number): string | null {
  if (x > 20000 && x < 300000 && y > 20000 && y < 250000) return 'EPSG:31370';
  if (x > 520000 && x < 800000 && y > 520000 && y < 760000) return 'EPSG:3812';
  if (x > 400000 && x < 800000 && y > 5400000 && y < 5800000) return 'EPSG:25831';
  if (x > 0 && x < 280000 && y > 300000 && y < 620000) return 'EPSG:28992';
  return null;
}
