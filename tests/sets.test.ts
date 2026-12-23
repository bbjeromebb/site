import { describe, expect, it } from 'vitest';
import { parseWfs } from '../src/services/capabilities';
import { catalogQuery, matchLayers, readHit } from '../src/services/catalog';
import { hasSecret, hasSet, readArea, readLayer, readLink, setLink } from '../src/services/sets';
import type { LayerCandidate, LayerConfig } from '../src/services/types';

const wms = (extra: Partial<LayerConfig> = {}): LayerConfig => ({ id: 'x', kind: 'wms', url: 'https://dienst.test/wms', name: 'laag', title: 'Één laag', visible: false, opacity: 0.4, crs: 'EPSG:31370', ...extra });
const candidate = (name: string) => ({ name, title: name, config: wms({ name }) }) as LayerCandidate;
const packed = async (json: string) => {
  const bytes = new Uint8Array(await new Response(new Response(json).body!.pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
  return `#lagen=${btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
};

describe('laagsets delen', () => {
  it('geeft lagen, volgorde, dekking en gebied ongewijzigd door', async () => {
    const wfs = wms({ kind: 'wfs', name: 't:geb', vector: { color: '#112233', fill: false, width: 2 }, extrude: { enabled: true, attribute: 'H', mode: 'absolute', fallback: 9 } });
    const link = await setLink('https://app.test/?a=1#oud', { name: 'Waterset', layers: [wms(), wfs] }, { lat: 50.828, lon: 3.2649, size: 1000 });
    expect(link).toMatch(/^https:\/\/app\.test\/\?a=1#50\.82800,3\.26490,1000&lagen=[\w-]+$/);
    const hash = new URL(link).hash, set = await readLink(hash);
    expect(set.name).toBe('Waterset');
    expect(set.layers).toEqual([wms({ id: '' }), { ...wfs, id: '' }]);
    expect(hasSet(hash)).toBe(true);
    expect(readArea(hash)).toEqual({ lat: 50.828, lon: 3.2649, size: 1000 });
  });
  it('leest een gewoon gebied en weigert onzin', () => {
    expect(readArea('#50.8,3.2,99999')).toEqual({ lat: 50.8, lon: 3.2, size: 6000 });
    expect(readArea('#95,3.2,500')).toBeNull(); expect(readArea('#lagen=abc')).toBeNull(); expect(hasSet('#50.8,3.2,500')).toBe(false);
  });
  it('meldt een afgekapte of vervalste link', async () => {
    const link = await setLink('https://app.test/', { name: 'A', layers: [wms()] });
    await expect(readLink(new URL(link).hash.slice(0, -20))).rejects.toThrow('onvolledig');
    await expect(readLink('#lagen=')).rejects.toThrow('onvolledig');
    await expect(readLink(await packed(JSON.stringify({ name: 'B', layers: [{ kind: 'file', url: 'https://a.test' }, { kind: 'wms', url: 'javascript:alert(1)' }] })))).rejects.toThrow('geen bruikbare');
    await expect(readLink(await packed(`"${'a'.repeat(3_000_000)}"`))).rejects.toThrow('onvolledig');
  });
  it('houdt enkel veilige velden over', () => {
    const l = readLayer({ ...wms(), legend: 'javascript:alert(1)', opacity: 900, vreemd: 1, kind: 'wfs', vector: { color: 'red;x', width: 'a' } })!;
    expect(l).toMatchObject({ opacity: 1, vector: { color: '#e4572e', fill: true, width: 1.5 }, extrude: { enabled: false } });
    expect(l).not.toHaveProperty('legend'); expect(l).not.toHaveProperty('vreemd');
    expect(readLayer({ ...wms(), kind: 'wmts', wmts: { crs: 'EPSG:3857', matrixSet: 'a', matrices: [{ id: '0' }] } })).toBeNull();
    expect(readLayer({ ...wms(), kind: 'xyz', url: 'https://tegels.test/{z}/{x}/{y}.png' })?.url).toBe('https://tegels.test/{z}/{x}/{y}.png');
  });
  it('herkent een sleutel in een adres', () => {
    expect(hasSecret([wms({ url: 'https://a.test/wms?apikey=123' })])).toBe(true);
    expect(hasSecret([wms({ url: 'https://ik:geheim@a.test/wms' })])).toBe(true);
    expect(hasSecret([wms()])).toBe(false);
  });
});

describe('formaat van een WFS', () => {
  it('verkiest application/json boven geo+json', () => {
    const caps = (f: string[]) => `<WFS_Capabilities version="2.0.0"><OperationsMetadata><Operation name="GetFeature"><Parameter name="outputFormat"><AllowedValues>${f.map((x) => `<Value>${x}</Value>`).join('')}</AllowedValues></Parameter></Operation></OperationsMetadata><FeatureTypeList><FeatureType><Name>a</Name></FeatureType></FeatureTypeList></WFS_Capabilities>`;
    expect(parseWfs(caps(['application/geo+json', 'application/json']), 'https://a.test').layers[0].config.format).toBe('application/json');
    expect(parseWfs(caps(['text/xml', 'application/geo+json']), 'https://a.test').layers[0].config.format).toBe('application/geo+json');
  });
});

describe('catalogus', () => {
  it('zoekt op elk woord en negeert leestekens', () => {
    expect(JSON.stringify(catalogQuery('natura-2000 "x*'))).toContain('(natura | natura*) (2000 | 2000*) (x | x*)');
    expect(catalogQuery(' -* ')).toBeNull();
  });
  it('leest diensten en laagnamen uit een fiche', () => {
    const item = readHit({ _id: 'abc', _source: { resourceTitleObject: { default: 'Geluid' }, OrgObject: [{ default: 'VMM' }, { default: 'VMM' }], link: [
      { protocol: 'WWW:DOWNLOAD', urlObject: { default: 'https://a.test/zip' } },
      { protocol: 'OGC:WMS-1.3.0-http-get-map', urlObject: { default: 'http://a.test/wms?request=GetMap&layers=a,b' }, nameObject: { default: 'a' } },
      { protocol: 'OGC:OGC-API-Features', urlObject: { default: 'https://a.test/ogc/features/v1/collections/hh%3Ageluid' } },
      { protocol: 'OGC:WFS', urlObject: { default: 'geen adres' } },
    ] } });
    expect(item).toMatchObject({ organisation: 'VMM', image: { kind: 'wms', url: 'https://a.test/wms?request=GetMap&layers=a,b', names: ['a', 'b'] }, vector: { kind: 'ogcapi', names: ['hh:geluid'] } });
  });
  it('vindt een laag met of zonder voorvoegsel', () => {
    const layers = ['ns:een', 'ns:twee', 'drie'].map(candidate);
    expect(matchLayers(layers, ['ns:een']).map((l) => l.name)).toEqual(['ns:een']);
    expect(matchLayers(layers, ['Twee', 'x:drie']).map((l) => l.name)).toEqual(['ns:twee', 'drie']);
    expect(matchLayers(layers, ['WMS'])).toEqual([]);
  });
});
