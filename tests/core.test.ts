import { describe, expect, it } from 'vitest';
import { Box3, Matrix4, Mesh, Vector3 } from 'three';
import { Frame, fromLonLat, guessCrs, normalizeCrs, toLonLat } from '../src/geo/frame';
import { Heightfield, fillGaps } from '../src/geo/heightfield';
import { buildContours } from '../src/geo/contours';
import { decodeTerrarium, DHMV_WCS, wcsUrl } from '../src/geo/elevation';
import { detectKind, parseWfs, parseWms, parseWmts } from '../src/services/capabilities';
import { bboxParam, wmtsTileUrl } from '../src/services/raster';
import { numericAttributes, parseGeoJson, parseGml, firstPosition } from '../src/services/vector';
import { stripOgcParams, withParams } from '../src/services/http';
import { buildingHeight, joinRings, measureHeight, parseOsm, readOverpass } from '../src/data/osm';
import { grbToOsm } from '../src/data/grb';
import { BuildingMesh, buildingsUnder } from '../src/scene/buildings';
import { Terrain } from '../src/scene/terrain';
import { sunPosition } from '../src/scene/sun';
import { readCityGml, readCityJson } from '../src/models/cityjson';
import { ModelItem } from '../src/models/item';
import { toDxf } from '../src/export/export';
import { hydrology } from '../src/geo/analysis';
import { slicePlates } from '../src/export/laser';
import { lengthInside } from '../src/app';
import type { LayerConfig } from '../src/services/types';

const frame = new Frame(3.2649, 50.828, 1000);
const slope = (n = 65) => new Heightfield(n, 1000, Float32Array.from({ length: n * n }, (_, k) => 20 + ((k % n) / (n - 1)) * 10), 'test');

/** Volume via de divergentiestelling: positief als alle vlakken naar buiten wijzen. */
function volume(mesh: Mesh): number {
  const p = mesh.geometry.getAttribute('position'), idx = mesh.geometry.index;
  const v = (i: number) => new Vector3().fromBufferAttribute(p, idx ? idx.getX(i) : i);
  let sum = 0;
  for (let i = 0; i < (idx?.count ?? p.count); i += 3) sum += v(i).dot(v(i + 1).cross(v(i + 2))) / 6;
  return sum;
}

describe('coördinaten', () => {
  it('projecteert het nulpunt van Lambert 72 en 2008', () => {
    const [x, y] = fromLonLat('EPSG:3812', 4.35921583333333, 50.797815);
    expect(x).toBeCloseTo(649328, 1); expect(y).toBeCloseTo(665262, 1);
  });
  it('is omkeerbaar', () => {
    for (const crs of ['EPSG:31370', 'EPSG:3812', 'EPSG:25831']) {
      const [lon, lat] = toLonLat(crs, ...fromLonLat(crs, 3.2649, 50.828));
      expect(lon).toBeCloseTo(3.2649, 7); expect(lat).toBeCloseTo(50.828, 7);
    }
  });
  it('houdt afstanden in de scène in meter', () => {
    const [x0, y0] = frame.sceneToCrs('EPSG:3812', 0, 0), [x1, y1] = frame.sceneToCrs('EPSG:3812', 400, -300);
    // Restafwijking: ellipsoïde tegenover bol plus de schaalfactor van Lambert.
    expect(Math.hypot(x1 - x0, y1 - y0)).toBeGreaterThan(498); expect(Math.hypot(x1 - x0, y1 - y0)).toBeLessThan(502);
  });
  it('berekent de rasterdraaiing in de juiste zin', () => {
    // Ten westen van de centrale meridiaan wijst rasternoorden naar het westen van het ware noorden.
    const r = frame.gridRotation('EPSG:31370');
    expect((r * 180) / Math.PI).toBeGreaterThan(0.5); expect((r * 180) / Math.PI).toBeLessThan(1.2);
    const v = new Vector3(0, 0, -100).applyMatrix4(new Matrix4().makeRotationY(r));
    const [e, n] = frame.sceneToCrs('EPSG:31370', 0, 0);
    const [x, z] = frame.crsToScene('EPSG:31370', e, n + 100);
    expect(v.x).toBeCloseTo(x, 0); expect(v.z).toBeCloseTo(z, 0);
    expect(v.x).toBeLessThan(0);
  });
  it('herkent notaties', () => {
    for (const s of ['EPSG:31370', 'urn:ogc:def:crs:EPSG::31370', 'urn:ogc:def:crs:EPSG:6.9:31370', 'http://www.opengis.net/def/crs/EPSG/0/31370', 'http://www.opengis.net/gml/srs/epsg.xml#31370']) expect(normalizeCrs(s)).toBe('EPSG:31370');
    expect(normalizeCrs('urn:ogc:def:crs:OGC:1.3:CRS84')).toBe('OGC:CRS84');
    expect(normalizeCrs('https://www.opengis.net/def/crs/EPSG/0/7415')).toBe('EPSG:28992');
    expect(guessCrs(72000, 168000)).toBe('EPSG:31370'); expect(guessCrs(5, 8)).toBeNull();
  });
});

describe('hoogte', () => {
  it('decodeert Terrarium', () => expect(decodeTerrarium(128, 20, 128)).toBeCloseTo(20.5));
  it('interpoleert en berekent helling en richting', () => {
    const hf = slope();
    expect(hf.sample(0, 0)).toBeCloseTo(25); expect(hf.sample(-9999, 0)).toBeCloseTo(20);
    const s = hf.slope(0, 0);
    expect(s.degrees).toBeCloseTo((Math.atan(0.01) * 180) / Math.PI, 3); expect(s.aspect).toBeCloseTo(270);
  });
  it('vult gaten', () => { const d = Float32Array.from([1, NaN, 3, NaN, NaN, 3, 1, 2, 3]); fillGaps(d, 3); expect([...d].every(Number.isFinite)).toBe(true); });
  it('legt hoogtelijnen op de juiste plaats, zonder randlijnen', () => {
    const c = buildContours(slope(), 1);
    expect(c.map((l) => l.elevation)).toEqual([21, 22, 23, 24, 25, 26, 27, 28, 29]);
    const mid = c.find((l) => l.elevation === 25)!;
    expect(mid.major).toBe(true);
    for (const l of mid.lines) for (const [x] of l) expect(Math.abs(x)).toBeLessThan(0.01);
  });
  it('maakt een gesloten terreinblok met naar buiten gerichte vlakken', () => {
    const t = new Terrain(); t.update(slope(), 1);
    expect(volume(t.surface) + volume(t.block)).toBeCloseTo(1000 * 1000 * (t.thickness + 5), -2);
  });
  it('bouwt een WCS-oproep op ongeveer 1 m', () => {
    const u = new URL(wcsUrl(DHMV_WCS, frame));
    expect(u.searchParams.get('COVERAGE')).toBe('EL.GridCoverage.DTM'); expect(u.searchParams.get('WIDTH')).toBe('1010');
    const [a, b, c, d] = u.searchParams.get('BBOX')!.split(',').map(Number);
    expect((c - a) * frame.cos).toBeCloseTo(1010, 0); expect((d - b) * frame.cos).toBeCloseTo(1010, 0);
  });
});

describe('geowebservices', () => {
  const wms = `<WMS_Capabilities version="1.3.0" xmlns="http://www.opengis.net/wms" xmlns:xlink="http://www.w3.org/1999/xlink"><Service><Title>Dienst</Title><MaxWidth>2048</MaxWidth></Service><Capability><Request><GetMap><Format>image/jpeg</Format><Format>image/png</Format><DCPType><HTTP><Get><OnlineResource xlink:href="http://x.be/wms?"/></Get></HTTP></DCPType></GetMap><GetFeatureInfo><Format>text/html</Format></GetFeatureInfo></Request><Layer><Title>Root</Title><CRS>EPSG:31370</CRS><CRS>EPSG:3857</CRS><Layer queryable="1"><Name>a</Name><Title>Laag A</Title></Layer><Layer><Title>Groep</Title><Layer><Name>b</Name></Layer></Layer></Layer></Capability></WMS_Capabilities>`;
  it('leest WMS met overerving', () => {
    const s = parseWms(wms, 'https://x.be/wms');
    expect(s.layers.map((l) => [l.name, l.title])).toEqual([['a', 'Laag A'], ['b', 'b']]);
    expect(s.layers[0].config).toMatchObject({ crs: 'EPSG:3857', format: 'image/png', queryable: true, maxSize: 2048, url: 'https://x.be/wms?' });
    expect(s.layers[1].config.queryable).toBe(false);
  });
  it('meldt fouten van de dienst', () => expect(() => parseWms('<ServiceExceptionReport><ServiceException>Kapot</ServiceException></ServiceExceptionReport>', 'https://x.be')).toThrow('Kapot'));
  it('leest WMTS en bouwt tegeladressen', () => {
    const xml = `<Capabilities xmlns="http://www.opengis.net/wmts/1.0" xmlns:ows="http://www.opengis.net/ows/1.1" version="1.0.0"><Contents><Layer><ows:Identifier>orto</ows:Identifier><Style isDefault="true"><ows:Identifier>def</ows:Identifier></Style><Format>image/png</Format><TileMatrixSetLink><TileMatrixSet>BE</TileMatrixSet></TileMatrixSetLink><TileMatrixSetLink><TileMatrixSet>WM</TileMatrixSet></TileMatrixSetLink><ResourceURL format="image/png" resourceType="tile" template="https://x.be/{TileMatrixSet}/{TileMatrix}/{TileRow}/{TileCol}.png"/></Layer>
      ${[['BE', '31370', '9000 250000'], ['WM', '3857', '-20037508.34 20037508.34']].map(([id, c, o]) => `<TileMatrixSet><ows:Identifier>${id}</ows:Identifier><ows:SupportedCRS>urn:ogc:def:crs:EPSG::${c}</ows:SupportedCRS><TileMatrix><ows:Identifier>0</ows:Identifier><ScaleDenominator>559082264.029</ScaleDenominator><TopLeftCorner>${o}</TopLeftCorner><TileWidth>256</TileWidth><TileHeight>256</TileHeight><MatrixWidth>1</MatrixWidth><MatrixHeight>1</MatrixHeight></TileMatrix></TileMatrixSet>`).join('')}</Contents></Capabilities>`;
    const c = parseWmts(xml, 'https://x.be/wmts').layers[0].config;
    expect(c.wmts!.matrixSet).toBe('WM'); expect(c.wmts!.matrices[0].metersPerUnitPixel).toBeCloseTo(156543.03, 1);
    expect(wmtsTileUrl(c as LayerConfig, c.wmts!, '3', 2, 1)).toBe('https://x.be/WM/3/2/1.png');
    expect(wmtsTileUrl(c as LayerConfig, { ...c.wmts!, template: undefined }, '3', 2, 1)).toContain('TILEROW=2&TILECOL=1');
  });
  it('leest WFS en kiest GeoJSON', () => {
    const s = parseWfs(`<WFS_Capabilities version="2.0.0" xmlns:ows="http://www.opengis.net/ows/1.1"><ows:OperationsMetadata><ows:Operation name="GetFeature"><ows:Parameter name="outputFormat"><ows:AllowedValues><ows:Value>text/javascript</ows:Value><ows:Value>application/json</ows:Value></ows:AllowedValues></ows:Parameter></ows:Operation></ows:OperationsMetadata><FeatureTypeList><FeatureType><Name>GRB:GBG</Name><Title>Gebouw</Title><DefaultCRS>urn:ogc:def:crs:EPSG::31370</DefaultCRS></FeatureType></FeatureTypeList></WFS_Capabilities>`, 'https://x.be/wfs');
    expect(s.layers[0].config).toMatchObject({ name: 'GRB:GBG', crs: 'EPSG:31370', format: 'application/json' });
  });
  it('herkent het type en ruimt parameters op', () => {
    expect(detectKind('https://geo.api.vlaanderen.be/GRB/wfs')).toBe('wfs'); expect(detectKind('https://t.org/{z}/{x}/{y}.png')).toBe('xyz');
    expect(detectKind('https://geo.api.vlaanderen.be/GRB/ogc/features')).toBe('ogcapi'); expect(detectKind('https://x.be/arcgis/rest/services/A/MapServer/3')).toBe('arcgis');
    expect(stripOgcParams('https://x.be/ows?map=a&SERVICE=WMS&request=GetCapabilities')).toBe('https://x.be/ows?map=a');
    expect(withParams('https://x.be/?service=wms', { SERVICE: 'WFS' })).toBe('https://x.be/?SERVICE=WFS');
  });
  it('draait assen om bij WMS 1.3.0 in graden', () => {
    const b = { minX: 3, minY: 50, maxX: 4, maxY: 51 };
    expect(bboxParam('1.3.0', 'EPSG:4326', b)).toBe('50,3,51,4'); expect(bboxParam('1.1.1', 'EPSG:4326', b)).toBe('3,50,4,51'); expect(bboxParam('1.3.0', 'OGC:CRS84', b)).toBe('3,50,4,51');
  });
  it('zet GeoJSON in Lambert 72 en GML met omgekeerde assen om', () => {
    const [x, y] = fromLonLat('EPSG:31370', 3.2649, 50.828);
    const g = parseGeoJson({ type: 'FeatureCollection', crs: { properties: { name: 'urn:ogc:def:crs:EPSG::31370' } }, features: [{ type: 'Feature', properties: { HN_P99: 8.2, naam: 'x' }, geometry: { type: 'Point', coordinates: [x, y] } }] }, frame);
    expect(firstPosition(g[0].geometry)![0]).toBeCloseTo(3.2649, 6); expect(numericAttributes(g)).toEqual(['HN_P99']);
    const gml = parseGml(`<wfs:FeatureCollection xmlns:wfs="w" xmlns:gml="g"><wfs:member><a><naam>q</naam><g><gml:Polygon srsName="urn:ogc:def:crs:EPSG::4326"><gml:exterior><gml:LinearRing><gml:posList>50.82 3.26 50.83 3.26 50.83 3.27 50.82 3.26</gml:posList></gml:LinearRing></gml:exterior></gml:Polygon></g></a></wfs:member></wfs:FeatureCollection>`, frame, 'EPSG:4326');
    expect(firstPosition(gml[0].geometry)).toEqual([3.26, 50.82]); expect(gml[0].properties.naam).toBe('q');
  });
});

describe('gebouwen', () => {
  it('herkent foutpagina\'s van Overpass', () => {
    const page = '<?xml version="1.0" encoding="UTF-8"?><html><body><p><strong style="color:#FF0000">Error</strong>: runtime error: open64: 0 Success /osm3s_osm_base Dispatcher_Client::request_read_and_idx::timeout. The server is probably too busy to handle your request. </p></body></html>';
    expect(() => readOverpass(page, 'a.test')).toThrow('a.test is overbelast.');
    expect(() => readOverpass('<?xml version="1.0"?><osm/>', 'a.test')).toThrow('a.test stuurde geen kaartgegevens.');
    expect(() => readOverpass('{"elements":[],"remark":"runtime error: Query timed out"}', 'a.test')).toThrow('brak de zoekopdracht af');
    expect(() => readOverpass('<p><strong style="color:#FF0000">Error</strong>: runtime error: open64: 2 No such file or directory /opt/osm/db//osm3s_osm_base Unix_Socket::7 </p>', 'a.test')).toThrow('a.test heeft een storing.');
    expect(readOverpass('{"elements":[]}', 'a.test')).toEqual([]);
  });
  it('zet GRB-objecten om als vervanging van OpenStreetMap', () => {
    const f = new Frame(3.26, 50.82, 400);
    const square = (x: number, z: number, r: number) => ({ type: 'Feature' as const, properties: {}, geometry: { type: 'Polygon' as const, coordinates: [[[x - r, z - r], [x + r, z - r], [x + r, z + r], [x - r, z + r], [x - r, z - r]].map(([a, b]) => f.toLonLat(a, b))] } });
    const d = grbToOsm({ buildings: [square(0, 0, 5), square(300, 0, 5)], roads: [square(0, 50, 5)], water: [] }, f, 7);
    expect(d.buildings).toHaveLength(1);
    expect(d.buildings[0]).toMatchObject({ height: 7, estimated: true });
    expect(d.areas.find((a) => a.kind === 'road')!.polygons).toHaveLength(1);
  });
  const square = (s: number, x = 0): [number, number][] => [[x, 0], [x + s, 0], [x + s, s], [x, s]];
  it('leidt hoogtes af', () => {
    expect(buildingHeight({ height: '12,5 m' }, 7)).toMatchObject({ height: 12.5, estimated: false });
    expect(buildingHeight({ 'building:levels': '3' }, 7)).toMatchObject({ height: 9, estimated: true });
    expect(buildingHeight({ building: 'yes' }, 7).height).toBe(7);
  });
  it('meet hoogte uit oppervlak min maaiveld', () => {
    const n = 101, ground = new Heightfield(n, 100, new Float32Array(n * n).fill(20), 'g');
    const top = new Heightfield(n, 100, Float32Array.from({ length: n * n }, (_, k) => { const x = (k % n) - 50, z = Math.floor(k / n) - 50; return x >= 0 && x <= 10 && z >= 0 && z <= 10 ? 28.5 : 20; }), 's');
    expect(measureHeight([[square(10)]], top, ground)).toBe(8.5); expect(measureHeight([[square(10, 30)]], top, ground)).toBeNull();
  });
  it('voegt open ringen samen', () => expect(joinRings([[[0, 0], [1, 0]], [[1, 1], [1, 0]], [[1, 1], [0, 0]]])).toHaveLength(1));
  it('extrudeert met gat, juiste zin en selectie, los van de tekenrichting', () => {
    for (const flip of [false, true]) {
      const outer = square(10), hole: [number, number][] = [[2, 2], [4, 2], [4, 4], [2, 4]];
      if (flip) { outer.reverse(); hole.reverse(); }
      const m = new BuildingMesh('t');
      m.update([{ id: 'a', name: '', polygons: [[outer, hole]], height: 6, minHeight: 2, estimated: false }, { id: 'b', name: '', polygons: [[square(5, 50)]], height: 3, minHeight: 0, estimated: false }], () => 10, () => 0, '#fff', null);
      const p = m.mesh.geometry.getAttribute('position');
      const box = new Box3().setFromBufferAttribute(p as never);
      expect([box.min.y, box.max.y]).toEqual([9.5, 16]);
      const a = m.ranges[0];
      const only = new Mesh(m.mesh.geometry.clone()); only.geometry.setAttribute('position', (p.clone() as never)); (only.geometry.getAttribute('position') as unknown as { count: number }).count = a.count;
      expect(volume(only)).toBeCloseTo(96 * 4, 3);
      expect(m.find(a.count / 3 - 1)!.building.id).toBe('a'); expect(m.find(a.count / 3)!.building.id).toBe('b');
    }
  });
  it('vindt gebouwen onder een eigen model', () => expect([...buildingsUnder([{ id: 'a', name: '', polygons: [[square(10)]], height: 1, minHeight: 0, estimated: false }, { id: 'b', name: '', polygons: [[square(10, 100)]], height: 1, minHeight: 0, estimated: false }], square(20))]).toEqual(['a']));
  it('leest Overpass-elementen', () => {
    const pt = (x: number, z: number) => { const [lon, lat] = frame.toLonLat(x, z); return { lon, lat }; };
    const d = parseOsm([{ type: 'way', id: 1, tags: { building: 'yes', height: '9' }, geometry: [pt(0, 0), pt(10, 0), pt(10, 10), pt(0, 10), pt(0, 0)] }, { type: 'way', id: 2, tags: { highway: 'residential' }, geometry: [pt(0, 0), pt(50, 0)] }], frame, 7);
    expect(d.buildings[0]).toMatchObject({ id: 'way/1', height: 9 }); expect(d.ways[0].width).toBe(5.5);
  });
});

describe('eigen modellen', () => {
  const [e, n] = fromLonLat('EPSG:31370', 3.2649, 50.828).map(Math.round);
  const cube = [[0, 0, 0], [10, 0, 0], [10, 20, 0], [0, 20, 0], [0, 0, 8], [10, 0, 8], [10, 20, 8], [0, 20, 8]];
  const faces = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  const check = (item: ModelItem) => {
    expect(item.size.x).toBeCloseTo(10, 3); expect(item.size.y).toBeCloseTo(8, 3); expect(item.size.z).toBeCloseTo(20, 3);
    expect(item.georef).toMatchObject({ crs: 'EPSG:31370', x: e + 5, y: n + 10 }); expect(item.georef!.base).toBeCloseTo(15, 3);
    const box = new Box3().setFromObject(item.object);
    expect(box.min.y).toBeCloseTo(0, 4); expect(box.min.x).toBeCloseTo(-5, 3);
    expect(item.meshes.reduce((s, m) => s + volume(m), 0)).toBeCloseTo(1600, 1);
  };
  it('leest CityJSON met behoud van precisie', () => {
    const cj = { type: 'CityJSON', transform: { scale: [0.001, 0.001, 0.001], translate: [e, n, 15] }, metadata: { referenceSystem: 'https://www.opengis.net/def/crs/EPSG/0/31370' }, vertices: cube.map((v) => v.map((c) => c * 1000)), CityObjects: { a: { type: 'Building', geometry: [{ type: 'Solid', lod: '2', boundaries: [faces.map((f) => [f])] }] } } };
    check(new ModelItem(readCityJson(JSON.stringify(cj), 'a')));
  });
  it('leest CityGML', () => {
    const polys = faces.map((f) => `<gml:Polygon><gml:exterior><gml:LinearRing><gml:posList>${[...f, f[0]].map((i) => `${cube[i][0] + e} ${cube[i][1] + n} ${cube[i][2] + 15}`).join(' ')}</gml:posList></gml:LinearRing></gml:exterior></gml:Polygon>`).join('');
    check(new ModelItem(readCityGml(`<c:CityModel xmlns:c="c" xmlns:b="b" xmlns:gml="g"><gml:Envelope srsName="EPSG:31370"/><b:Building><b:lod1Solid>${polys}</b:lod1Solid></b:Building></c:CityModel>`, 'a')));
  });
  it('schat millimeters', () => {
    const item = new ModelItem({ name: 'x', format: 'OBJ', up: 'y', unitScale: 1, warnings: [], pieces: [{ positions: [0, 0, 0, 12000, 0, 0, 0, 6000, 0], material: new Mesh().material as never }] });
    expect(item.size.x).toBeCloseTo(12); expect(item.georef).toBeNull();
  });
});

it('knipt lijnen op het kader', () => {
  expect(lengthInside([-600, 0], [600, 0], 500)).toBeCloseTo(1000); expect(lengthInside([-600, 600], [600, 600], 500)).toBe(0); expect(lengthInside([0, 0], [30, 40], 500)).toBeCloseTo(50);
});
it('plaatst water in laagtes en laat het naar de rand lopen', () => {
  const n = 33, hf = new Heightfield(n, 320, Float32Array.from({ length: n * n }, (_, k) => 10 + (k % n) * 0.1 - (Math.hypot((k % n) - 16, Math.floor(k / n) - 16) < 4 ? 2 : 0)), 't');
  const w = hydrology(hf);
  expect(Math.max(...w.depth)).toBeGreaterThan(1.5);
  for (let k = 0; k < n * n; k++) { let c = k, s = 0; while (w.parent[c] >= 0 && s++ < n * n) c = w.parent[c]; expect(w.parent[c]).toBe(-1); }
  const edge = w.parent.reduce((t, p, k) => t + (p < 0 ? w.area[k] : 0), 0);
  expect(edge).toBeCloseTo(n * n * 100, 0);
});
it('snijdt laserplaten met kloppend aantal en contour', () => {
  const r = slicePlates(slope(), 1000, 2);
  expect(r.plates).toHaveLength(5); expect(r.sizeMm).toBe(1000); expect(r.plates[2].elevation).toBeCloseTo(24);
  const xs = r.plates[2].outline[0].map((p) => p[0]); expect(Math.min(...xs)).toBeCloseTo(400, 0); expect(Math.max(...xs)).toBeCloseTo(1000, 0);
});
it('berekent de zonnestand in Kortrijk op 21 juni, zonnemiddag', () => {
  const s = sunPosition(new Date('2026-06-21T11:49:00Z'), 3.2649, 50.828);
  expect((s.altitude * 180) / Math.PI).toBeCloseTo(90 - 50.828 + 23.44, 0); expect((s.azimuth * 180) / Math.PI).toBeCloseTo(180, -0.5);
});
it('schrijft DXF op Lambertcoördinaten', () => {
  const dxf = toDxf({ frame, crs: 'EPSG:31370', contours: buildContours(slope(), 5), buildings: [], footprints: [] });
  expect(dxf).toContain('HOOGTELIJN'); expect(dxf.trimEnd().endsWith('EOF')).toBe(true);
});
