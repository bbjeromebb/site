import { describe, expect, it, vi } from 'vitest';
import { fetchChecked } from '../src/services/http';
import { contains, openRing, polygonArea, selfIntersects, StudyArea, type Point } from '../src/screening/area';
import { requestUrl, summarize } from '../src/screening/run';
import { formatDate, LIBRARY, phaseOf, repairText, safeLink, THEMES } from '../src/screening/themes';
import { reportHtml, toCsv } from '../src/ui/screening';
import type { Report } from '../src/screening/screening';
import type { Feature } from '../src/services/types';

const rect = (x: number, y: number, w: number, h: number): Point[] => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const X = 72000, Y = 169000;
// L-vorm van 100 bij 100 m zonder het kwadrant rechtsboven: 7500 m².
const L: Point[] = [[0, 0], [100, 0], [100, 50], [50, 50], [50, 100], [0, 100]].map(([a, b]) => [X + a, Y + b]);

describe('oppervlakte in een onderzoeksgebied', () => {
  it('rekent met holle gebieden, gaten en draairichting', () => {
    const s = new StudyArea([[L]]);
    expect(s.area).toBeCloseTo(7500, 6);
    expect(s.overlap([rect(X + 25, Y + 25, 50, 50)])).toBeCloseTo(1875, 6);
    expect(s.overlap([rect(X + 25, Y + 25, 50, 50).reverse()])).toBeCloseTo(1875, 6);
    expect(s.overlap([rect(X + 60, Y + 60, 30, 30)])).toBeCloseTo(0, 6);
    expect(s.overlap([rect(X - 500, Y - 500, 2000, 2000)])).toBeCloseTo(7500, 5);
    expect(s.overlap([rect(X - 10, Y - 10, 200, 200), rect(X + 10, Y + 10, 20, 20)])).toBeCloseTo(7100, 5);
    expect(s.overlap([[...L].reverse()])).toBeCloseTo(7500, 5);
    const ring = new StudyArea([[rect(X, Y, 100, 100), rect(X + 40, Y + 40, 20, 20)]]);
    expect(ring.area).toBeCloseTo(9600, 6);
    expect(ring.overlap([rect(X, Y, 100, 50)])).toBeCloseTo(4800, 5);
    expect(ring.contains(X + 50, Y + 50)).toBe(false);
  });
  it('knipt een hol kaartvlak dat in stukken uiteenvalt', () => {
    // Kam met drie tanden van 10 m breed; het gebied snijdt enkel de tanden.
    const comb: Point[] = [[0, 0], [50, 0], [50, 100], [40, 100], [40, 10], [30, 10], [30, 100], [20, 100], [20, 10], [10, 10], [10, 100], [0, 100]].map(([a, b]) => [X + a, Y + b]);
    expect(new StudyArea([[rect(X - 20, Y + 50, 200, 20)]]).overlap([comb])).toBeCloseTo(600, 6);
  });
  it('herkent gekruiste grenzen en punten binnen een vlak', () => {
    expect(selfIntersects(L)).toBe(false);
    expect(selfIntersects([[0, 0], [10, 10], [10, 0], [0, 10]])).toBe(true);
    expect(contains([L], X + 75, Y + 75)).toBe(false);
    expect(polygonArea([openRing([...L, L[0]])])).toBeCloseTo(7500, 6);
  });
});

const theme = (id: string) => THEMES.find((t) => t.id === id)!;
const feature = (properties: Record<string, unknown>, ring: Point[]): Feature => ({ type: 'Feature', properties, geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]]] } });

describe('ophalen', () => {
  it('probeert opnieuw bij een tijdelijke serverfout, niet bij een echte fout', async () => {
    vi.useFakeTimers();
    const answers = [503, 400, 200];
    const mock = vi.fn(async () => new Response('x', { status: answers.shift() ?? 404 }));
    vi.stubGlobal('fetch', mock);
    const ok = fetchChecked('https://voorbeeld.be/wms?REQUEST=GetMap');
    await vi.runAllTimersAsync();
    expect((await ok).status).toBe(200);
    await expect(fetchChecked('https://voorbeeld.be/wms?REQUEST=GetMap')).rejects.toThrow('fout 404');
    expect(mock).toHaveBeenCalledTimes(4);
    vi.unstubAllGlobals(); vi.useRealTimers();
  });
});

describe('doorlichting', () => {
  const study = new StudyArea([[rect(X, Y, 100, 100)]]);
  it('telt zones samen en laat randcontact weg', () => {
    const rows = summarize(theme('lu_gwp_gv'), [
      feature({ svnaam: 'woongebieden', fasedatum: '1977-11-04Z' }, rect(X, Y, 50, 50)), feature({ svnaam: 'woongebieden', fasedatum: '1977-11-04Z' }, rect(X + 50, Y, 50, 50)),
      feature({ svnaam: 'parkgebieden' }, rect(X - 50, Y + 50, 100, 50)), feature({ svnaam: 'industrie' }, rect(X + 100, Y, 50, 50)),
    ], study);
    expect(rows.map((r) => [r.label, Math.round(r.area), +r.share.toFixed(3), r.count, r.date])).toEqual([['woongebieden', 5000, 0.5, 2, '04/11/1977'], ['parkgebieden', 2500, 0.25, 1, '']]);
  });
  it('negeert overstromingsklasse A', () => {
    expect(summarize(theme('water_pluviaal'), [feature({ gridcode: 0 }, rect(X, Y, 50, 50)), feature({ gridcode: 3 }, rect(X, Y, 10, 10))], study).map((r) => r.label)).toEqual(['D - Middelgrote kans op overstromingen']);
  });
  it('vraagt enkel het kader op, in Lambert 72', () => {
    const wfs = new URL(requestUrl(theme('ps_bes_monument'), study.box, 1));
    expect(wfs.searchParams.get('BBOX')).toBe('72000.00,169000.00,72100.00,169100.00,urn:ogc:def:crs:EPSG::31370');
    expect(wfs.searchParams.get('STARTINDEX')).toBe('5000');
    expect(new URL(requestUrl(theme('water_fluviaal'), study.box, 2)).searchParams.get('resultOffset')).toBe('2000');
  });
  it('houdt vreemde tekst en koppelingen onschadelijk', () => {
    expect(safeLink('javascript:alert(1)')).toBeUndefined();
    expect(safeLink('https://inventaris.onroerenderfgoed.be/1')).toBe('https://inventaris.onroerenderfgoed.be/1');
    expect(formatDate('9999-01-01Z')).toBe('');
    const evil = '=HYPERLINK("x")<img src=x onerror=alert(1)>';
    const report: Report = {
      date: new Date(2026, 0, 2), area: 1e4, scope: 'parcels', labels: ['34022A0001/00_000'], centre: [X, Y], terrain: { min: 1, max: 2, mean: 1.5, slope: 0.4 },
      results: [{ theme: theme('ps_bes_monument'), status: 'found', rows: [{ label: evil, area: 1250.5, share: 0.125, count: 1, phase: 'in opmaak, startnota', date: '' }] }, { theme: theme('ps_ven'), status: 'error', rows: [], message: 'server gaf fout 500.' }, { theme: theme('ps_vglrl'), status: 'none', rows: [] }],
    };
    const html = reportHtml(report);
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('Niet opgehaald');
    expect(html).toContain('Niets gevonden voor: Vogelrichtlijngebied');
    const csv = toCsv(report);
    expect(csv).toContain(`"'=HYPERLINK(""x"")`);
    expect(csv).toContain('"1250,50";"12,50"');
    expect(csv).toContain('niet opgehaald');
  });
  it('onderscheidt plannen in opmaak en herstelt dubbel gecodeerde tekst', () => {
    const rows = summarize(theme('lu_gemrup_ct'), [feature({ naam: 'RUP A', fase: 'BG' }, rect(X, Y, 50, 50)), feature({ naam: 'RUP A', fase: 'VV' }, rect(X, Y, 50, 40))], study);
    expect(rows.map((r) => r.phase)).toEqual(['goedgekeurd', 'in opmaak, voorlopig vastgesteld']);
    expect(phaseOf({ fase: 'XX' })).toBe('fase XX');
    expect(phaseOf({ naam: 'OPGEHEVEN: verordening', fase: 'BG' })).toContain('opgeheven');
    expect(theme('lu_rvv').phase!({ edrvv: '2012-01-01Z' })).toBe('verstreken op 01/01/2012');
    expect(repairText('milieubelastende industrieÃ«n')).toBe('milieubelastende industrieën');
    expect(repairText('industriële zone')).toBe('industriële zone');
  });
  it('heeft unieke lagen', () => {
    expect(new Set(THEMES.map((t) => t.id)).size).toBe(THEMES.length);
    expect(LIBRARY.flatMap((g) => g.layers).length).toBeGreaterThan(40);
  });
});
