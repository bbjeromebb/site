import type { App } from '../app';
import { greenCanvas, THEMES } from '../scene/drape';
import { ROOFS, totalHeight } from '../design/volume';

/** Leesbare tekening op schaal 1 eenheid = 1 meter, met een groep per laag. */
export function toSvg(app: App): string {
  const h = app.frame.half, size = app.settings.size;
  const d = (r: [number, number][], close: boolean) => `M${r.map(([x, z]) => `${(x + h).toFixed(2)},${(z + h).toFixed(2)}`).join('L')}${close ? 'Z' : ''}`;
  const group = (id: string, attrs: string, items: string[]) => (items.length ? `<g id="${id}" ${attrs}>\n${items.join('\n')}\n</g>` : '');
  const osm = app.osm;
  const areas = (kind: string) => (osm?.areas ?? []).filter((a) => a.kind === kind).flatMap((a) => a.polygons).map((p) => `<path d="${p.map((r) => d(r, true)).join('')}"/>`);
  const ways = (kind: string) => (osm?.ways ?? []).filter((w) => w.kind === kind).map((w) => `<path d="${d(w.points, false)}" stroke-width="${w.width}"/>`);
  const line = (major: boolean) => app.contours.filter((c) => c.major === major).flatMap((c) => c.lines.map((l) => `<path data-hoogte="${c.elevation}" d="${d(l, false)}"/>`));
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
<defs><clipPath id="kader"><rect width="${size}" height="${size}"/></clipPath></defs>
<g clip-path="url(#kader)">
${[
    group('groenkaart', '', osm?.green ? [`<image width="${size}" height="${size}" href="${greenCanvas(osm.green, THEMES.maquette).toDataURL('image/png')}"/>`] : []), group('groen', 'fill="#dde2cb"', areas('green')), group('bos', 'fill="#c9d2b4"', areas('forest')), group('water', 'fill="#b8ccd2"', areas('water')),
    group('wegbaan', 'fill="#d0cabd"', areas('road')), group('waterlopen', 'fill="none" stroke="#b8ccd2"', ways('water')), group('paden', 'fill="none" stroke="#e2dccf"', ways('path')), group('wegen', 'fill="none" stroke="#d0cabd"', ways('road')), group('spoor', 'fill="none" stroke="#8d877a"', ways('rail')),
    group('hoogtelijnen', 'fill="none" stroke="#9b8f7a" stroke-width="0.4"', line(false)), group('hoogtelijnen-hoofd', 'fill="none" stroke="#6f6553" stroke-width="0.9"', line(true)),
    group('afstroomlijnen', 'fill="none" stroke="#2f7fae" stroke-width="1"', app.settings.streams ? app.streamLines().map((s) => `<path d="${d(s.points, false)}"/>`) : []),
    group('gebouwen', 'fill="#3a3f3d" fill-rule="evenodd"', app.buildingBases().map(({ building }) => `<path d="${building.polygons.flat().map((r) => d(r, true)).join('')}"/>`)),
    group('eigen-gebouwen', 'fill="#c2562f"', app.models.filter((m) => m.object.visible).map((m) => `<path d="${d(m.footprint(), true)}"/>`)),
    group('bouwvolumes-schets', 'fill="#e0a458"', app.design.volumes(app.design.data.active).map((q) => `<path d="${d(app.design.ring(q), true)}"/>`)),
  ].filter(Boolean).join('\n')}
</g></svg>
`;
}

export function toGeoJson(app: App): string {
  const ll = ([x, z]: [number, number]) => app.frame.toLonLat(x, z).map((v) => +v.toFixed(7));
  const { design } = app;
  const sketches = design.volumes(design.data.active).map((q) => {
    const ring = design.ring(q).map(ll);
    // GeoJSON verwacht een buitenring tegenwijzerzin.
    if (ring.reduce((s, [x, y], i) => { const [u, v] = ring[(i + 1) % ring.length]; return s + x * v - u * y; }, 0) < 0) ring.reverse();
    return {
      type: 'Feature', id: q.id,
      properties: { naam: q.name, hoogte: +totalHeight(q).toFixed(2), maaiveld: +design.base(q).toFixed(2), hoogte_geschat: false, status: 'schets', variant: design.active?.name, bouwlagen: q.floors, dakvorm: ROOFS.find(([k]) => k === q.roof)?.[1] },
      geometry: { type: 'MultiPolygon', coordinates: [[[...ring, ring[0]]]] },
    };
  });
  const features = app.buildingBases().map(({ building: b, base }) => ({
    type: 'Feature', id: b.id,
    properties: { naam: b.name, hoogte: +b.height.toFixed(2), maaiveld: +base.toFixed(2), hoogte_geschat: b.estimated },
    geometry: {
      type: 'MultiPolygon',
      // GeoJSON verwacht buitenringen tegenwijzerzin en gaten met de klok mee.
      coordinates: b.polygons.map((rings) => rings.map((r, i) => { const area = r.reduce((s, [x, z], k) => { const [u, v] = r[(k + 1) % r.length]; return s + x * -v - u * -z; }, 0); const o = area > 0 === (i === 0) ? r : [...r].reverse(); return [...o, o[0]].map(ll); })),
    },
  }));
  return JSON.stringify({ type: 'FeatureCollection', features: [...features, ...sketches] });
}

/** Hoogteraster als GeoTIFF (32-bits, EPSG:3857, waarden in meter). */
export async function toGeoTiff(app: App): Promise<Blob> {
  const { writeArrayBuffer } = await import('geotiff');
  const { n, data } = app.hf;
  const b = app.frame.bounds('EPSG:3857');
  // Rasterpunten liggen op de rand: het beeld is dus een halve cel ruimer.
  const px = (b.maxX - b.minX) / (n - 1), py = (b.maxY - b.minY) / (n - 1);
  const buffer = writeArrayBuffer(Float32Array.from(data) as never, {
    width: n, height: n, BitsPerSample: [32], SampleFormat: [3], SamplesPerPixel: 1, ModelPixelScale: [px, py, 0],
    ModelTiepoint: [0, 0, 0, b.minX - px / 2, b.maxY + py / 2, 0], GTModelTypeGeoKey: 1, GTRasterTypeGeoKey: 1, ProjectedCSTypeGeoKey: 3857,
  } as never);
  return new Blob([buffer as ArrayBuffer], { type: 'image/tiff' });
}
