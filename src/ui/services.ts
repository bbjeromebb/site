import type { App } from '../app';
import { message } from '../app';
import { detectKind, discover } from '../services/capabilities';
import { LIBRARY, MERCATOR } from '../screening/themes';
import type { LayerCandidate, LayerKind } from '../services/types';
import { dialog, h, toast } from './dom';

const KINDS: [LayerKind, string][] = [['wms', 'WMS'], ['wmts', 'WMTS'], ['wfs', 'WFS'], ['ogcapi', 'OGC API Features'], ['arcgis', 'ArcGIS REST'], ['xyz', 'XYZ-tegels']];

/** Diensten van Digitaal Vlaanderen. Lagen worden steeds uit de dienst zelf gelezen. */
const CATALOG: { title: string; kind: LayerKind; url: string }[] = [
  { title: 'Luchtfoto, meest recent', kind: 'wms', url: 'https://geo.api.vlaanderen.be/OMWRGBMRVL/wms' },
  { title: 'GRB-basiskaart', kind: 'wms', url: 'https://geo.api.vlaanderen.be/GRB-basiskaart/wms' },
  { title: 'GRB: gebouwen, percelen, wegen (vectoren)', kind: 'wfs', url: 'https://geo.api.vlaanderen.be/GRB/wfs' },
  { title: '3D GRB', kind: 'wms', url: 'https://geo.api.vlaanderen.be/3DGRB/wms' },
  { title: 'Digitaal Hoogtemodel Vlaanderen', kind: 'wms', url: 'https://geo.api.vlaanderen.be/DHMV/wms' },
  { title: 'Mercator: alle lagen van Omgeving', kind: 'wms', url: MERCATOR },
  { title: 'Bodemkaart, DOV', kind: 'wms', url: 'https://www.dov.vlaanderen.be/geoserver/bodemkaart/wms' },
];

export function openServices(app: App): void {
  let abort = new AbortController();
  let manual = false;
  const url = h('input', { type: 'url', placeholder: 'https://…/wms', required: true, spellcheck: 'false', 'aria-label': 'Adres van de dienst' });
  const kind = h('select', { 'aria-label': 'Type dienst' }, KINDS.map(([v, t]) => h('option', { value: v }, t)));
  const result = h('div', { class: 'result' });
  kind.addEventListener('change', () => { manual = true; });
  url.addEventListener('input', () => { const k = detectKind(url.value); if (k && !manual) kind.value = k; });

  const add = (l: LayerCandidate, label: string) => {
    const b = h('button', { onclick: () => { b.disabled = true; b.textContent = 'Toegevoegd'; void app.addLayer(l); toast(app.ready ? `${l.title} toegevoegd.` : `${l.title} verschijnt zodra het 3D-model gemaakt is.`); } }, label);
    return b;
  };
  const library = h('div', { class: 'library' }, h('h3', {}, 'Vlaamse kaartlagen per thema'), LIBRARY.map((g) => h('details', {}, h('summary', {}, g.group, h('small', {}, `${g.layers.length} lagen`)), h('ul', { class: 'candidates' }, g.layers.map((l) => h('li', {}, h('strong', {}, l.title), add(l, 'Toevoegen')))))));

  const connect = async () => {
    abort.abort(); abort = new AbortController();
    const { signal } = abort;
    result.replaceChildren(h('p', { class: 'muted' }, 'Dienst wordt gelezen…'));
    try {
      const info = await discover(url.value, kind.value as LayerKind, signal);
      if (signal.aborted) return;
      const list = h('ul', { class: 'candidates' });
      const filter = h('input', { type: 'search', placeholder: `Zoek in ${info.layers.length} lagen`, 'aria-label': 'Lagen filteren' });
      const render = () => {
        const q = filter.value.toLowerCase();
        const hits = info.layers.filter((l) => `${l.title} ${l.name}`.toLowerCase().includes(q));
        list.replaceChildren(...hits.slice(0, 200).map(item));
        if (!hits.length) list.append(h('li', { class: 'muted' }, 'Geen lagen gevonden.'));
      };
      const item = (l: LayerCandidate) => {
        return h('li', {}, h('div', {}, h('strong', {}, l.title), h('small', {}, l.name && l.name !== l.title ? l.name : '')), add(l, 'Toevoegen'));
      };
      filter.addEventListener('input', render);
      result.replaceChildren(h('h3', {}, info.title), ...info.warnings.slice(0, 3).map((w) => h('p', { class: 'muted' }, w)), ...(info.layers.length > 6 ? [filter] : []), list);
      render();
    } catch (e) { if (!signal.aborted) result.replaceChildren(h('p', { class: 'error' }, message(e))); }
  };

  const d = dialog('Geowebservice toevoegen', [
    library,
    h('h3', {}, 'Eigen adres'),
    h('form', { class: 'connect', onsubmit: (e: Event) => { e.preventDefault(); void connect(); } }, url, kind, h('button', { class: 'primary', type: 'submit' }, 'Lagen ophalen')),
    h('div', { class: 'catalog' }, h('h3', {}, 'Volledige diensten'), CATALOG.map((c) => h('button', { class: 'chip', onclick: () => { url.value = c.url; kind.value = c.kind; void connect(); } }, c.title, h('small', {}, c.kind.toUpperCase())))),
    result,
  ], true);
  d.addEventListener('close', () => abort.abort());
}
