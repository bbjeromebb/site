import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { firstAnswer, covers } from '../src/data/osm';
import { cleanDesign, hasView, readGeometry, readSettings, readView, readViewLink, unknownHosts } from '../src/services/share';
import { pack } from '../src/services/sets';
import { aci, dxfName, fileName, imageDxf, legendColumns, paperScale, vectorDxf, worldFile } from '../src/export/layers';
import { localLegend } from '../src/services/legend';
import { Sheet, toPdf, wrap } from '../src/export/pdf';
import { crc32, zip } from '../src/export/zip';
import { Frame } from '../src/geo/frame';
import type { Feature, LayerConfig } from '../src/services/types';

const frame = new Frame(3.2649, 50.828, 1000);
const pose = { kind: 'persp', position: [3.26, 400, 50.82], target: [3.2649, 20, 50.828], zoom: 1, span: 1000, aspect: 1.6 };
const wms = { kind: 'wms', url: 'https://geo.api.vlaanderen.be/x/wms', name: 'a', title: 'Laag' };

describe('gedeeld beeld', () => {
  it('leest camerastand, lagen en verborgen gebouwen terug uit de link', async () => {
    const code = await pack({ v: 1, title: 'Zicht', pose, section: 12, settings: { lat: 50.828, lon: 3.2649, size: 1000, theme: 'nacht', time: 9.5, date: '2026-06-21' }, layers: [wms], hidden: ['way/12', '@0/5', 'x/1'], edits: { 'grb/GBG.1': 14, 'way/2': 'hoog' }, design: {}, grb: true });
    const hash = `#50.82800,3.26490,1000&zicht=${code}`, v = await readViewLink(hash);
    expect(hasView(hash)).toBe(true);
    expect(v).toMatchObject({ title: 'Zicht', section: 12, hidden: ['way/12', '@0/5'], edits: { 'grb/GBG.1': 14 }, grb: true, pose });
    expect(v.settings).toMatchObject({ theme: 'nacht', time: 9.5, size: 1000 }); expect(v.layers[0].config.url).toBe(wms.url); expect(unknownHosts(v)).toEqual([]);
    await expect(readViewLink(hash.slice(0, -30))).rejects.toThrow('beschadigd');
  });
  it('laat enkel geldige waarden door', () => {
    const s = readSettings({ size: 1e9, detail: 99999, theme: '__proto__', date: 'gisteren', exaggeration: 'x', elevation: 'wcs', wcs: { url: 'javascript:1', coverage: 'a', crs: 'EPSG:31370' } });
    expect(s).toMatchObject({ size: 6000, detail: 513, theme: 'maquette', exaggeration: 1, elevation: 'auto' }); expect(s.date).toMatch(/^\d{4}-06-21$/);
    const ring = [[3.26, 50.82], [3.27, 50.82], [3.27, 50.83]];
    const d = cleanDesign({ active: 'v', variants: [{ id: 'v', name: 'A', color: 'rood', volumes: [{ ring, floors: 1e9, roof: 'koepel' }, { ring: [[1, 2]] }], removed: ['way/1', 5, '<b>'] }], zones: [{ geometry: { type: 'Polygon', coordinates: 'x' }, radius: 5 }], measures: [{ kind: 'note', points: [[3.2, 50.8, 0], ['a']], text: 'Hier' }] });
    expect(d.active).toBe('v'); expect(d.variants[0].volumes).toHaveLength(1); expect(d.variants[0].volumes[0]).toMatchObject({ floors: 60, roof: 'flat' });
    expect(d.variants[0].removed).toEqual(['way/1']); expect(d.zones).toEqual([]); expect(d.measures[0].points).toEqual([[3.2, 50.8, 0]]);
    expect(readGeometry({ type: 'LineString', coordinates: [[3, 50], [NaN, 1]] })).toBeNull();
  });
  it('houdt de nummering van lagen juist als er een wegvalt', () => {
    const v = readView({ pose, layers: [{ kind: 'wms', url: 'fout' }, { ...wms, url: 'https://vreemd.test/wms' }], hidden: ['@0/1', '@1/2'] })!;
    expect(v.layers).toHaveLength(1); expect(v.hidden).toEqual(['@0/2']); expect(unknownHosts(v)).toEqual(['vreemd.test']);
    expect(readView({ layers: [] })).toBeNull();
  });
});

describe('servers van OpenStreetMap', () => {
  it('schakelt meteen door bij een fout en na de voorsprong bij stilte', async () => {
    vi.useFakeTimers();
    const asked: string[] = [], ask = (x: string, signal: AbortSignal) => { asked.push(x); return x === 'fout' ? Promise.reject(new Error('druk')) : new Promise<string>((r, no) => { signal.addEventListener('abort', () => no(signal.reason)); if (x === 'goed') setTimeout(() => r(x), 100); }); };
    const a = firstAnswer(['fout', 'goed'], ask, 6000); await vi.advanceTimersByTimeAsync(150); expect(await a).toBe('goed');
    const b = firstAnswer(['stil', 'goed'], ask, 6000); await vi.advanceTimersByTimeAsync(5900); expect(asked).toEqual(['fout', 'goed', 'stil']); await vi.advanceTimersByTimeAsync(300); expect(await b).toBe('goed');
    await expect(firstAnswer(['fout', 'fout'], ask, 6000)).rejects.toThrow(/^druk$/);
    vi.useRealTimers();
  });
  it('hergebruikt een groter gebied', () => {
    const big = { s: 50, w: 3, n: 51, e: 4 };
    expect(covers(big, { s: 50.2, w: 3.2, n: 50.4, e: 3.4 })).toBe(true); expect(covers(big, { s: 49.9, w: 3.2, n: 50.4, e: 3.4 })).toBe(false);
  });
});

describe('export per laag', () => {
  const square: Feature = { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[3.264, 50.828], [3.265, 50.828], [3.265, 50.829], [3.264, 50.828]]] } };
  it('schrijft vlakken en punten in Lambert 72 op een eigen laag', () => {
    const dxf = vectorDxf([square, { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [3.2649, 50.828] } }], 'Kadaster: percelen & één', '#e4572e', 'EPSG:31370');
    expect(dxf).toContain('KADASTER_PERCELEN_EEN'); expect(dxf.match(/VERTEX/g)).toHaveLength(3); expect(dxf.match(/\r\nPOINT\r\n/g)).toHaveLength(1);
    const x = Number(/\r\nPOINT\r\n8\r\n\w+\r\n10\r\n([\d.]+)/.exec(dxf)![1]); expect(Math.abs(x - frame.sceneToCrs('EPSG:31370', 0, 0)[0])).toBeLessThan(0.01);
  });
  it('kiest veilige namen, kleuren en schalen', () => {
    expect(fileName('Gewestplan / één (2002)')).toBe('gewestplan-een-2002'); expect(dxfName('!!')).toBe('KAARTLAAG'); expect(dxfName('x'.repeat(50))).toHaveLength(31);
    expect(aci('#ff0000')).toBe(1); expect(aci('#0000f0')).toBe(5); expect(paperScale(1000, 'A4')).toBe(6000); expect(paperScale(1000, 'A3')).toBe(4000); expect(paperScale(200, 'A4')).toBe(1250);
  });
  it('plaatst een beeld op zijn hoeken', async () => {
    const dxf = await imageDxf(frame, 'EPSG:31370', 2048, 2048, 'Luchtfoto', 'luchtfoto.png'), [x, y] = frame.sceneToCrs('EPSG:31370', -500, 500);
    expect(dxf).not.toMatch(/__/); expect(dxf).toContain(x.toFixed(4)); expect(dxf).toContain(y.toFixed(4)); expect(dxf).toContain('luchtfoto.png');
    const w = worldFile(frame, 'EPSG:31370', 1000, 1000).trim().split('\r\n').map(Number), [ex, ey] = frame.sceneToCrs('EPSG:31370', 499.5, 499.5);
    expect(Math.hypot(w[0] * 999 + w[2] * 999 + w[4] - ex, w[1] * 999 + w[3] * 999 + w[5] - ey)).toBeLessThan(0.05);
  });
  it('vraagt een legende voor het gebied en verdeelt een lange over kolommen', () => {
    const c = { kind: 'wms', crs: 'EPSG:31370', legend: 'https://a.test/ows?REQUEST=GetLegendGraphic&LAYER=x&legend_options=dpi:90' } as LayerConfig, u = new URL(localLegend(c, frame)!);
    expect(u.searchParams.get('LEGEND_OPTIONS')).toBe('dpi:90;hideEmptyRules:true'); expect(u.searchParams.get('BBOX')!.split(',').map(Number)[0]).toBeCloseTo(frame.bounds('EPSG:31370').minX, 1);
    expect(localLegend({ ...c, legend: 'https://a.test/legende.png' }, frame)).toBeNull();
    const pages = legendColumns(191, 26460, 1000, 1400), parts = pages.flatMap((p) => p.columns);
    expect(parts.reduce((n, p) => n + p.height, 0)).toBe(26460); expect(parts.every((p, i) => p.from === i * 1400)).toBe(true); expect(pages.every((p) => p.width <= 1000 && !p.cut)).toBe(true);
    expect(legendColumns(900, 50000, 1000, 1400).at(-1)!.cut).toBe(true);
  });
  it('maakt een geldige zip en pdf', async () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    const z = new Uint8Array(await zip([{ name: 'a.txt', data: new TextEncoder().encode('hallo') }]).arrayBuffer()); expect([...z.slice(0, 4)]).toEqual([0x50, 0x4b, 3, 4]);
    const s = new Sheet(210, 297); s.text(10, 10, 4, 'Één € (test)'); s.path([[[0, 0], [10, 0], [10, 10]]], true, { fill: '#ff0000', alpha: 0.5 });
    const t = new TextDecoder('latin1').decode(await (await toPdf([s, s], 'Titel')).arrayBuffer());
    expect(t).toContain('/Count 2'); const at = Number(/startxref\n(\d+)/.exec(t)![1]); expect(t.slice(at, at + 4)).toBe('xref');
    expect(wrap('een twee drie vier vijf', 3, 15).length).toBeGreaterThan(1);
  });
  it('laat geen ontwerpgegevens van buiten in het sjabloon achter', () => { expect(readFileSync('src/export/image.dxf', 'utf8')).not.toMatch(/ezdxf|20\d\d-\d\d-\d\dT/); });
});
