import { normalizeCrs } from '../geo/frame';
import { gmlPositions } from '../services/vector';
import { parseXml } from '../services/capabilities';
import { SurfaceCollector, surfaceColor } from './surfaces';
import type { RawModel } from './types';

interface CjGeometry { type: string; lod?: string | number; boundaries: unknown; semantics?: { surfaces: { type: string }[]; values: unknown } }
interface CityJson {
  type: string; transform?: { scale: number[]; translate: number[] }; vertices: number[][];
  metadata?: { referenceSystem?: string }; CityObjects: Record<string, { type: string; geometry?: CjGeometry[] }>;
}

export function readCityJson(source: string, name: string): RawModel {
  const cj = JSON.parse(source) as CityJson;
  if (cj.type !== 'CityJSON') throw new Error('Dit JSON-bestand is geen CityJSON.');
  const { scale, translate } = cj.transform ?? { scale: [1, 1, 1], translate: [0, 0, 0] };
  const vertex = (i: number) => cj.vertices[i].map((v, k) => v * scale[k] + translate[k]);
  const out = new SurfaceCollector();
  const depth = (x: unknown): number => (Array.isArray(x) ? 1 + depth(x[0]) : 0);
  const walk = (b: unknown, values: unknown, g: CjGeometry) => {
    if (!Array.isArray(b)) return;
    // Een vlak heeft diepte 2: ringen met indexen.
    if (depth(b) === 2) {
      const type = typeof values === 'number' ? g.semantics?.surfaces[values]?.type : undefined;
      out.add((b as number[][]).map((ring) => ring.map(vertex)), surfaceColor(type));
    } else b.forEach((child, i) => walk(child, Array.isArray(values) ? values[i] : values, g));
  };
  for (const object of Object.values(cj.CityObjects ?? {})) {
    const geometries = (object.geometry ?? []).filter((g) => /Surface|Solid/.test(g.type));
    // Enkel het hoogste detailniveau, anders overlappen de vlakken.
    const best = geometries.sort((a, b) => Number(b.lod ?? 0) - Number(a.lod ?? 0))[0];
    if (best) walk(best.boundaries, best.semantics?.values, best);
  }
  const pieces = out.pieces();
  if (!pieces.length) throw new Error('De CityJSON bevat geen vlakken.');
  return { name, format: 'CityJSON', pieces, up: 'z', unitScale: 1, crs: normalizeCrs(cj.metadata?.referenceSystem), warnings: out.skipped ? [`${out.skipped} ongeldige vlakken overgeslagen.`] : [] };
}

export function readCityGml(source: string, name: string): RawModel {
  const doc = parseXml(source);
  const srs = normalizeCrs(doc.querySelector('[srsName]')?.getAttribute('srsName'));
  const out = new SurfaceCollector();
  const lodOf = (el: Element): number => {
    for (let p = el.parentElement; p; p = p.parentElement) { const m = /^lod(\d)/.exec(p.localName); if (m) return Number(m[1]); }
    return -1;
  };
  const typeOf = (el: Element): string | undefined => {
    for (let p = el.parentElement; p; p = p.parentElement) if (/^(Roof|Wall|Ground|OuterCeiling|OuterFloor|Closure)Surface$|^Window$|^Door$/.test(p.localName)) return p.localName;
    return undefined;
  };
  const parts = [...doc.getElementsByTagNameNS('*', 'BuildingPart')];
  const buildings = [...doc.getElementsByTagNameNS('*', 'Building')];
  const roots = [...buildings, ...parts];
  for (const root of roots.length ? roots : [doc.documentElement]) {
    const own = [...root.getElementsByTagNameNS('*', 'Polygon')].filter((p) => !parts.some((part) => part !== root && root.contains(part) && part.contains(p)));
    const best = Math.max(-1, ...own.map(lodOf));
    for (const p of own.filter((q) => lodOf(q) === best)) {
      const rings = [...p.getElementsByTagNameNS('*', 'exterior'), ...p.getElementsByTagNameNS('*', 'interior')].map((r) => gmlPositions(r, 3));
      if (rings.every((r) => r.every((q) => q.length === 3))) out.add(rings, surfaceColor(typeOf(p)));
    }
  }
  const pieces = out.pieces();
  if (!pieces.length) throw new Error('De CityGML bevat geen 3D-vlakken.');
  return { name, format: 'CityGML', pieces, up: 'z', unitScale: 1, crs: srs, warnings: out.skipped ? [`${out.skipped} ongeldige vlakken overgeslagen.`] : [] };
}
