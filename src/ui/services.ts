import type { App } from '../app';
import { message } from '../app';
import { detectKind, discover } from '../services/capabilities';
import { LIBRARY, MERCATOR } from '../screening/themes';
import { matchLayers, PAGE, searchCatalog, type CatalogItem, type CatalogService } from '../services/catalog';
import { stripOgcParams } from '../services/http';
import { loadLibrary, toggleFavourite } from '../services/sets';
import type { LayerCandidate, LayerKind, ServiceInfo } from '../services/types';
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

  /** Lijst van lagen uit een dienst, met een filter bij lange lijsten. */
  const layerList = (layers: LayerCandidate[]): HTMLElement[] => {
    const list = h('ul', { class: 'candidates' });
    const filter = h('input', { type: 'search', placeholder: `Zoek in ${layers.length} lagen`, 'aria-label': 'Lagen filteren' });
    const render = () => {
      const q = filter.value.toLowerCase();
      const hits = layers.filter((l) => `${l.title} ${l.name}`.toLowerCase().includes(q));
      list.replaceChildren(...hits.slice(0, 200).map((l) => h('li', {}, h('div', {}, h('strong', {}, l.title), h('small', {}, l.name && l.name !== l.title ? l.name : '')), add(l, 'Toevoegen'))));
      if (!hits.length) list.append(h('li', { class: 'muted' }, 'Geen lagen gevonden.'));
    };
    filter.addEventListener('input', render);
    render();
    return layers.length > 6 ? [filter, list] : [list];
  };
  const connect = async () => {
    abort.abort(); abort = new AbortController();
    const { signal } = abort;
    result.replaceChildren(h('p', { class: 'muted' }, 'Dienst wordt gelezen…'));
    try {
      const info = await discover(url.value, kind.value as LayerKind, signal);
      if (signal.aborted) return;
      result.replaceChildren(h('h3', {}, info.title), ...info.warnings.slice(0, 3).map((w) => h('p', { class: 'muted' }, w)), ...layerList(info.layers));
    } catch (e) { if (!signal.aborted) result.replaceChildren(h('p', { class: 'error' }, message(e))); }
  };

  // Zoeken in de catalogus ------------------------------------------------------

  let searching = new AbortController();
  const closed = new AbortController();
  const services = new Map<string, Promise<ServiceInfo>>();
  /** Meerdere fiches verwijzen vaak naar dezelfde dienst: die maar één keer lezen. */
  const read = (s: CatalogService) => {
    const key = `${s.kind}|${stripOgcParams(s.url)}`;
    let info = services.get(key);
    if (!info) { info = discover(s.url, s.kind, closed.signal); services.set(key, info); info.catch(() => services.delete(key)); }
    return info;
  };
  const words = h('input', { type: 'search', placeholder: 'bv. geluid, overstroming, fiets', required: true, 'aria-label': 'Trefwoord' });
  const found = h('div', { class: 'result', 'aria-live': 'polite' });
  const entry = (item: CatalogItem) => {
    const slot = h('div', { class: 'result' });
    const pick = (service: CatalogService, label: string) => {
      const b = h('button', { onclick: async () => {
        b.disabled = true; slot.replaceChildren(h('p', { class: 'muted' }, 'Dienst wordt gelezen…'));
        try {
          const info = await read(service), hits = matchLayers(info.layers, service.names);
          if (hits.length === 1) { slot.replaceChildren(); add(hits[0], label).click(); b.textContent = 'Toegevoegd'; return; }
          slot.replaceChildren(h('p', { class: 'muted' }, hits.length ? `Deze dataset telt ${hits.length} lagen.` : 'De fiche noemt geen laag die de dienst kent. Kies zelf uit de lagen van de dienst.'), ...layerList(hits.length ? hits : info.layers));
        } catch (e) { if (!closed.signal.aborted) slot.replaceChildren(h('p', { class: 'error' }, message(e))); }
        b.disabled = false;
      } }, label);
      return b;
    };
    return h('li', { class: 'entry' },
      h('div', { class: 'row' }, h('div', {}, h('strong', {}, item.title), h('small', {}, item.organisation, item.organisation && ' · ', h('a', { href: item.page, target: '_blank', rel: 'noopener' }, 'Fiche'))),
        h('div', { class: 'buttons' }, item.image && pick(item.image, 'Toevoegen'), item.vector && pick(item.vector, item.image ? 'Als vector' : 'Toevoegen'))),
      item.abstract && h('p', { class: 'muted abstract' }, item.abstract.length > 180 ? `${item.abstract.slice(0, 180).trimEnd()}…` : item.abstract), slot);
  };
  const search = async () => {
    searching.abort(); searching = new AbortController();
    const { signal } = searching, text = words.value;
    found.replaceChildren(h('p', { class: 'muted' }, 'Zoeken…'));
    const list = h('ul', { class: 'candidates' });
    const more = h('button', { onclick: () => void next() }, 'Meer resultaten');
    let from = 0;
    const next = async () => {
      more.disabled = true;
      try {
        const { total, items } = await searchCatalog(text, from, signal);
        if (signal.aborted) return;
        from += PAGE;
        list.append(...items.map(entry));
        if (!total) found.replaceChildren(h('p', { class: 'muted' }, 'Niets gevonden. Probeer een korter of ander woord.'));
        else found.replaceChildren(h('p', { class: 'muted' }, `${total} ${total === 1 ? 'dataset' : 'datasets'} met een kaartdienst`), list, from < total ? more : '');
      } catch (e) { if (!signal.aborted) found.replaceChildren(h('p', { class: 'error' }, message(e)), ...(from ? [list, more] : [])); }
      more.disabled = false;
    };
    await next();
  };

  const { favourites } = loadLibrary();
  const mine = favourites.length > 0 && h('div', {}, h('h3', {}, 'Mijn lijst'), h('ul', { class: 'candidates' }, favourites.map((f) => {
    const li: HTMLElement = h('li', {}, h('strong', {}, f.title), h('div', { class: 'buttons' }, add({ name: f.name, title: f.title, config: f }, 'Toevoegen'),
      h('button', { class: 'icon', title: 'Uit mijn lijst', 'aria-label': `${f.title} uit mijn lijst`, onclick: () => { try { toggleFavourite(f); li.remove(); app.refresh(); } catch (e) { toast(message(e), 'error'); } } }, '✕')));
    return li;
  })));

  const d = dialog('Geowebservice toevoegen', [
    h('div', { class: 'result' }, h('h3', {}, 'Zoeken in de Vlaamse datavindplaats'),
      h('form', { class: 'connect search-catalog', role: 'search', onsubmit: (e: Event) => { e.preventDefault(); void search(); } }, words, h('button', { class: 'primary', type: 'submit' }, 'Zoeken')), found),
    mine,
    library,
    h('h3', {}, 'Eigen adres'),
    h('form', { class: 'connect', onsubmit: (e: Event) => { e.preventDefault(); void connect(); } }, url, kind, h('button', { class: 'primary', type: 'submit' }, 'Lagen ophalen')),
    h('div', { class: 'catalog' }, h('h3', {}, 'Volledige diensten'), CATALOG.map((c) => h('button', { class: 'chip', onclick: () => { url.value = c.url; kind.value = c.kind; void connect(); } }, c.title, h('small', {}, c.kind.toUpperCase())))),
    result,
  ], true);
  d.addEventListener('close', () => { abort.abort(); searching.abort(); closed.abort(); });
}
