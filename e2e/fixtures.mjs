import { deflateSync, crc32 } from 'node:zlib';
import proj4 from 'proj4';
proj4.defs('EPSG:31370', '+proj=lcc +lat_0=90 +lon_0=4.36748666666667 +lat_1=51.1666672333333 +lat_2=49.8333339 +x_0=150000.013 +y_0=5400088.438 +ellps=intl +towgs84=-106.8686,52.2978,-103.7239,0.3366,-0.457,1.8422,-1.2747 +units=m +no_defs');
export const LON = 3.2649, LAT = 50.828;
const ll = (e, n) => [LON + e / (111320 * Math.cos((LAT * Math.PI) / 180)), LAT + n / 111320];
export const lambert = (e, n) => proj4('EPSG:4326', 'EPSG:31370', ll(e, n));

export function png(w, h, pixel) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(pixel(x / w, y / h), y * (w * 4 + 1) + 1 + x * 4);
  const chunk = (type, data) => { const b = Buffer.concat([Buffer.from(type), data]), o = Buffer.alloc(b.length + 8); o.writeUInt32BE(data.length); b.copy(o, 4); o.writeUInt32BE(crc32(b), b.length + 4); return o; };
  const head = Buffer.alloc(13); head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** Float32-GeoTIFF met een helling van 10 m naar 30 m (west naar oost) en een heuvel. */
export function geotiff(w, h, [minX, minY, maxX, maxY], lift = 0, value = null) {
  const px = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const u = x / w - 0.4, v = y / h - 0.4; px.writeFloatLE(value ? value((x + 0.5) / w, (y + 0.5) / h) : lift + 10 + (20 * x) / w + 14 * Math.exp(-(u * u + v * v) * 40), (y * w + x) * 4); }
  const doubles = (a) => { const b = Buffer.alloc(a.length * 8); a.forEach((v, i) => b.writeDoubleLE(v, i * 8)); return b; };
  const shorts = (a) => { const b = Buffer.alloc(a.length * 2); a.forEach((v, i) => b.writeUInt16LE(v, i * 2)); return b; };
  const extra = [[33550, 12, 3, doubles([(maxX - minX) / w, (maxY - minY) / h, 0])], [33922, 12, 6, doubles([0, 0, 0, minX, maxY, 0])], [34735, 3, 16, shorts([1, 1, 0, 3, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, 3857])]];
  const n = 13, start = 8 + 2 + n * 12 + 4; let at = start;
  const entries = [[256, 4, 1, w], [257, 4, 1, h], [258, 3, 1, 32], [259, 3, 1, 1], [262, 3, 1, 1], [273, 4, 1, 0], [277, 3, 1, 1], [278, 4, 1, h], [279, 4, 1, px.length], [339, 3, 1, 3]];
  for (const [t, ty, c, b] of extra) { entries.push([t, ty, c, at]); at += b.length; }
  entries[5][3] = at;
  const head = Buffer.alloc(start); head.write('II'); head.writeUInt16LE(42, 2); head.writeUInt32LE(8, 4); head.writeUInt16LE(n, 8);
  entries.forEach(([t, ty, c, v], i) => { const o = 10 + i * 12; head.writeUInt16LE(t, o); head.writeUInt16LE(ty, o + 2); head.writeUInt32LE(c, o + 4); head.writeUInt32LE(v, o + 8); });
  return Buffer.concat([head, ...extra.map((e) => e[3]), px]);
}

const rect = (e, n, w, d) => [[e, n], [e + w, n], [e + w, n + d], [e, n + d], [e, n]];
export function overpass() {
  const elements = [];
  const geometry = (r) => r.map(([e, n]) => { const [lon, lat] = ll(e, n); return { lon, lat }; });
  let id = 1;
  for (let i = -5; i <= 4; i++) for (let j = -5; j <= 4; j++) if ((i + j) % 3) elements.push({ type: 'way', id: id++, tags: (i * j) % 2 ? { building: 'yes', height: String(6 + Math.abs(i * j) % 9) } : { building: 'house', 'addr:street': 'Teststraat', 'addr:housenumber': String(id) }, geometry: geometry(rect(i * 90 + 12, j * 90 + 12, 34 + (Math.abs(i) % 3) * 9, 22)) });
  for (let i = -5; i <= 5; i++) { elements.push({ type: 'way', id: 1000 + i, tags: { highway: 'residential' }, geometry: geometry([[i * 90, -600], [i * 90, 600]]) }, { type: 'way', id: 1100 + i, tags: { highway: 'tertiary' }, geometry: geometry([[-600, i * 90], [600, i * 90]]) }); }
  elements.push({ type: 'way', id: 2000, tags: { landuse: 'forest' }, geometry: geometry(rect(190, 200, 160, 130)) }, { type: 'way', id: 2001, tags: { natural: 'water' }, geometry: geometry(rect(-340, -330, 120, 60)) }, { type: 'node', id: 3000, tags: { natural: 'tree' }, lon: LON, lat: LAT });
  return JSON.stringify({ elements });
}

const X = 'xmlns:xlink="http://www.w3.org/1999/xlink"';
export const wmsCaps = `<WMS_Capabilities version="1.3.0" xmlns="http://www.opengis.net/wms" ${X}><Service><Title>Testdienst WMS</Title></Service><Capability><Request><GetMap><Format>image/png</Format></GetMap><GetFeatureInfo><Format>text/html</Format></GetFeatureInfo></Request><Layer><Title>alles</Title><CRS>EPSG:31370</CRS><Layer queryable="1"><Name>raster72</Name><Title>Testraster Lambert 72</Title></Layer></Layer></Capability></WMS_Capabilities>`;
export const wfsCaps = `<WFS_Capabilities version="2.0.0" xmlns:ows="http://www.opengis.net/ows/1.1"><ows:ServiceIdentification><ows:Title>Testdienst WFS</ows:Title></ows:ServiceIdentification><ows:OperationsMetadata><ows:Operation name="GetFeature"><ows:Parameter name="outputFormat"><ows:AllowedValues><ows:Value>application/json</ows:Value></ows:AllowedValues></ows:Parameter></ows:Operation></ows:OperationsMetadata><FeatureTypeList><FeatureType><Name>t:geb</Name><Title>Testgebouwen 3D</Title><DefaultCRS>urn:ogc:def:crs:EPSG::31370</DefaultCRS></FeatureType></FeatureTypeList></WFS_Capabilities>`;
/** Groenkaart: een bos in het noordoosten (hoog groen), gras in het zuidwesten, akker ertussen. Met `border` ligt de westelijke helft buiten Vlaanderen. */
export const green = (w, h, bbox, border) => geotiff(w, h, bbox, 0, (x, y) => (border && x < 0.5 ? 0 : x > 0.65 && y < 0.35 ? 1 : x < 0.3 && y > 0.7 ? 2 : x < 0.3 ? 3 : 4));
const crs = { type: 'name', properties: { name: 'urn:ogc:def:crs:EPSG::31370' } };
/** Objecten uit het GRB per soort. */
export function grb(type) {
  const lines = (name, props, list) => JSON.stringify({ type: 'FeatureCollection', crs, features: list.map(([a, b], i) => ({ type: 'Feature', id: `${name}.${i}`, properties: props[i] ?? props[0], geometry: { type: 'LineString', coordinates: [lambert(...a), lambert(...b)] } })) });
  if (/Wegsegment/.test(type)) return lines('Wegsegment', [{ LBLMORF: 'weg bestaande uit één rijbaan', LBLSTATUS: 'in gebruik' }, { LBLMORF: 'wandel- of fietsweg, niet toegankelijk voor andere voertuigen', LBLSTATUS: 'in gebruik' }], [[[-400, 0], [400, 0]], [[0, -400], [0, 400]]]);
  if (/WRL/.test(type)) return lines('WRL', [{}], [[[-400, 100], [400, 100]]]);
  if (/WTZ/.test(type)) return JSON.stringify({ type: 'FeatureCollection', crs, features: [] });
  if (/Adres/.test(type)) return JSON.stringify({ type: 'FeatureCollection', crs, features: [[-50, -50], [200, 200]].map(([e, n], i) => ({ type: 'Feature', id: `Adres.${i}`, properties: { STRAATNM: 'Proefstraat', HUISNR: String(7 + i), LBLSTATUS: 'in gebruik' }, geometry: { type: 'Point', coordinates: lambert(e, n) } })) });
  return wfsData();
}
export const wfsData = () => JSON.stringify({ type: 'FeatureCollection', crs: { type: 'name', properties: { name: 'urn:ogc:def:crs:EPSG::31370' } }, features: [[-60, -60, 45], [20, -60, 25]].map(([e, n, h], i) => ({ type: 'Feature', id: `geb.${i}`, properties: { OIDN: 100 + i, HN_P99: h }, geometry: { type: 'Polygon', coordinates: [rect(e, n, 30, 30).map(([a, b]) => lambert(a, b))] } })) });

/** OBJ met Z omhoog op Lambertcoördinaten: 20 × 12 × 15 m. */
export function obj() {
  const [x, y] = lambert(-150, 120);
  const v = [[0, 0, 0], [20, 0, 0], [20, 12, 0], [0, 12, 0], [0, 0, 15], [20, 0, 15], [20, 12, 15], [0, 12, 15]].map(([a, b, c]) => `v ${(x + a).toFixed(3)} ${(y + b).toFixed(3)} ${12 + c}`);
  return `${v.join('\n')}\nf 1 4 3 2\nf 5 6 7 8\nf 1 2 6 5\nf 2 3 7 6\nf 3 4 8 7\nf 4 1 5 8\n`;
}
/** Minimale IFC4 met een blok van 12 × 8 × 10 m en IfcMapConversion. */
export function ifc() {
  const [x, y] = lambert(60, 150);
  return `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,(#5),#2);
#2=IFCUNITASSIGNMENT((#3,#4));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);
#6=IFCAXIS2PLACEMENT3D(#7,$,$);
#7=IFCCARTESIANPOINT((0.,0.,0.));
#8=IFCPROJECTEDCRS('EPSG:31370',$,$,$,$,$,$);
#9=IFCMAPCONVERSION(#5,#8,${x.toFixed(3)},${y.toFixed(3)},14.5,1.,0.,1.);
#10=IFCLOCALPLACEMENT($,#6);
#11=IFCSITE('1YvctVUKr0kugbFTf53O9L',$,'S',$,$,#10,$,$,.ELEMENT.,$,$,$,$,$);
#12=IFCBUILDING('2YvctVUKr0kugbFTf53O9L',$,'B',$,$,#10,$,$,.ELEMENT.,$,$,$);
#13=IFCBUILDINGSTOREY('3YvctVUKr0kugbFTf53O9L',$,'V',$,$,#10,$,$,.ELEMENT.,0.);
#14=IFCRELAGGREGATES('0ZvctVUKr0kugbFTf53O9L',$,$,$,#1,(#11));
#15=IFCRELAGGREGATES('1ZvctVUKr0kugbFTf53O9L',$,$,$,#11,(#12));
#16=IFCRELAGGREGATES('2ZvctVUKr0kugbFTf53O9L',$,$,$,#12,(#13));
#17=IFCCARTESIANPOINT((6.,4.));
#18=IFCAXIS2PLACEMENT2D(#17,$);
#19=IFCRECTANGLEPROFILEDEF(.AREA.,$,#18,12.,8.);
#20=IFCDIRECTION((0.,0.,1.));
#21=IFCEXTRUDEDAREASOLID(#19,#6,#20,10.);
#22=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#21));
#23=IFCPRODUCTDEFINITIONSHAPE($,$,(#22));
#24=IFCBUILDINGELEMENTPROXY('3ZvctVUKr0kugbFTf53O9L',$,'Blok',$,$,#10,#23,$,$);
#25=IFCRELCONTAINEDINSPATIALSTRUCTURE('0avctVUKr0kugbFTf53O9L',$,$,$,(#24),#13);
ENDSEC;
END-ISO-10303-21;
`;
}

/** Kaartvlakken voor de doorlichting: twee helften van het gebied, of een perceel in het midden. */
export function zones(name) {
  const make = (list) => JSON.stringify({ type: 'FeatureCollection', features: list.map(([props, r], i) => ({ type: 'Feature', id: `z.${i}`, properties: props, geometry: { type: 'Polygon', coordinates: [[...r, r[0]]] } })) });
  const box = (e, n, w, h) => { const [x, y] = lambert(0, 0); return [[x + e, y + n], [x + e + w, y + n], [x + e + w, y + n + h], [x + e, y + n + h]]; };
  if (/ADP/.test(name)) return make([[{ CAPAKEY: '34022A0001/00_000' }, box(-30, -20, 40, 40)]]);
  if (/lu_gwp_gv/.test(name)) return make([[{ svnaam: 'woongebieden', fasedatum: '1977-11-04Z' }, box(-2000, -2000, 2010, 4000)], [{ svnaam: 'parkgebieden', fasedatum: '1977-11-04Z' }, box(10, -2000, 1990, 4000)]]);
  if (/pluviaal/.test(name)) return make([[{ gridcode: 3 }, box(-100, -100, 50, 50)]]);
  if (/ps_bes_monument/.test(name)) return make([[{ naam: '<b>Testhoeve</b>', geld_start: '2003-10-15Z', url: 'https://inventaris.onroerenderfgoed.be/1' }, box(20, 20, 30, 30)]]);
  return make([]);
}

/** Effen kleur per periode; kaarten die het gebied niet dekken zijn doorzichtig. */
export function period(name) {
  const colour = /ferraris/.test(name) ? [40, 170, 70, 255] : /popp|vandermaelen|abw/.test(name) ? [190, 60, 50, 255] : /71VL/.test(name) ? [50, 80, 200, 255] : /OMW|OKZ/.test(name) ? [120, 120, 60, 255] : [0, 0, 0, 0];
  return png(64, 64, () => colour);
}

/** Catalogusantwoord: een fiche met een bekende laag, een met een foute laagnaam. */
export function catalog(query) {
  const text = (v) => ({ default: v });
  const hit = (id, title, link) => ({ _id: id, _source: { resourceTitleObject: text(title), resourceAbstractObject: text('Beschrijving van de dataset'), OrgObject: text('Testdienst'), link } });
  const hits = query.includes('testraster') ? [
    hit('een', 'Testraster', [{ protocol: 'OGC:WMS', urlObject: text('https://dienst.test/ows?service=WMS&request=GetCapabilities'), nameObject: text('raster72') }, { protocol: 'OGC:WFS', urlObject: text('https://dienst.test/ows?service=WFS'), nameObject: text('geb') }]),
    hit('twee', 'Fiche met foute naam', [{ protocol: 'OGC:WMS', urlObject: text('https://dienst.test/ows?service=WMS'), nameObject: text('bestaat niet') }]),
  ] : [];
  return JSON.stringify({ hits: { total: { value: hits.length }, hits } });
}
