import { compass, sectionOf } from './scene/section';
import '@fontsource/ibm-plex-sans/latin-400.css';
import '@fontsource/ibm-plex-sans/latin-500.css';
import '@fontsource/ibm-plex-sans/latin-600.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import 'leaflet/dist/leaflet.css';
import './style.css';
import L from 'leaflet';
import { App, MEASURED, message, type LayerState } from './app';
import { Frame, CRS_OPTIONS } from './geo/frame';
import type { AnalysisKind } from './geo/analysis';
import { geocode } from './data/osm';
import { download } from './export/export';
import { THEMES } from './scene/drape';
import type { ViewKind } from './scene/viewer';
import { openDownload } from './ui/download';
import { swipe, timeBar, timePanel } from './ui/time';
import { askText, drawBar, measurePanel, presenting, viewsPanel, volumePanel, volumesPanel, zonesPanel } from './ui/design';
import { formatArea, studyReport } from './ui/screening';
import { openSets, openShared } from './ui/sets';
import { openShare, openSharedView, sharedBar } from './ui/share';
import { hasView, readViewLink } from './services/share';
import { hasSet, isFavourite, readArea, readLink, toggleFavourite } from './services/sets';
import { GROUPS, icon, isNarrow, loadLayout, REPORT_ICON, storeLayout, type Group, type Side } from './ui/layout';
import { openServices } from './ui/services';
import { legendRows } from './services/legend';
import type { LayerConfig } from './services/types';
import { dialog, h, nl, numberField, select, slider, toast, toggle } from './ui/dom';

const root = document.getElementById('app')!;
const mapEl = h('div', { id: 'map' }), sceneEl = h('div', { id: 'scene' });
const left = h('aside', { class: 'panel left', 'aria-label': 'Lagen en gebied' }), right = h('aside', { class: 'panel right', 'aria-label': 'Rapport en eigenschappen' });
const nav = h('nav', { class: 'nav', 'aria-label': 'Onderdelen' }), strip = h('button', { class: 'strip', 'aria-label': 'Rapport uitklappen', onclick: () => fold('right', true) }, h('span', { 'aria-hidden': 'true' }, '‹'), h('span', {}, 'Rapport'));
const rail = h('div', { class: 'rail' }), credits = h('div', { class: 'credits' }), legendEl = h('div', { class: 'legend' }), busy = h('div', { class: 'busy', role: 'status' });
const modelInput = h('input', { type: 'file', multiple: true, hidden: true, id: 'files', accept: '.glb,.gltf,.bin,.obj,.mtl,.stl,.ply,.dae,.fbx,.3ds,.3mf,.ifc,.json,.cityjson,.gml,.xml,.geojson,.zip,.tif,.tiff,.png,.jpg,.jpeg,.webp' });
const projectInput = h('input', { type: 'file', hidden: true, accept: '.json', id: 'project' });
const query = h('input', { type: 'search', placeholder: 'Adres, plaats of coördinaten', 'aria-label': 'Zoek een plek' });
const hits = h('ul', { class: 'hits', hidden: true });
const top = h('header', { class: 'top' });
const timeline = h('section', { class: 'timeline', 'aria-label': 'Tijdlijn', hidden: true });
root.append(mapEl, sceneEl, top, nav, left, right, strip, rail, timeline, legendEl, credits, busy, modelInput, projectInput);

let phase: 'map' | 'model' = 'map';
let queued = false;
/** Bundelt wijzigingen, zodat een reeks updates één keer tekent. */
const refresh = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; render(); }); } };

let app: App;
try { app = new App(sceneEl, refresh, toast); } catch (e) {
  root.replaceChildren(h('p', { class: 'fatal' }, `Deze browser kan geen 3D tonen (WebGL ontbreekt). ${message(e)}`));
  throw e;
}

// Kaart ----------------------------------------------------------------------

const map = L.map(mapEl, { zoomControl: false, attributionControl: true }).setView([app.settings.lat, app.settings.lon], 15);
L.control.zoom({ position: 'bottomright' }).addTo(map);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>-bijdragers' }).addTo(map);
const box = L.rectangle([[0, 0], [0, 0]], { color: '#f2b84b', weight: 2.5, fillOpacity: 0.12 }).addTo(map);
const handle = L.marker([0, 0], { draggable: true, icon: L.divIcon({ className: 'handle', iconSize: [22, 22] }), title: 'Versleep het gebied', keyboard: false }).addTo(map);
const drawBox = () => {
  const { lon, lat, size } = app.settings;
  const f = new Frame(lon, lat, size), [w, s] = f.toLonLat(-size / 2, size / 2), [e, n] = f.toLonLat(size / 2, -size / 2);
  box.setBounds([[s, w], [n, e]]); handle.setLatLng([lat, lon]);
};
const moveTo = (lat: number, lon: number, fit = false) => {
  Object.assign(app.settings, { lat: Math.max(-80, Math.min(80, lat)), lon: ((lon + 540) % 360) - 180 });
  drawBox(); if (fit) fitBox(); refresh();
};
const fitBox = () => map.fitBounds(box.getBounds(), { paddingTopLeft: [left.offsetWidth ? 360 : 20, 80], paddingBottomRight: [40, 40], maxZoom: 18 });
map.on('click', (e) => moveTo(e.latlng.lat, e.latlng.lng));
handle.on('drag', () => { const p = handle.getLatLng(); Object.assign(app.settings, { lat: p.lat, lon: p.lng }); drawBox(); });
handle.on('dragend', () => { const p = handle.getLatLng(); moveTo(p.lat, p.lng); });
drawBox();

const setPhase = (p: typeof phase) => { phase = p; render(); if (p === 'map') { map.invalidateSize(); drawBox(); fitBox(); } };

const search = h('form', { class: 'search', role: 'search', onsubmit: async (e: Event) => {
  e.preventDefault();
  if (!query.value.trim()) return;
  hits.hidden = false; hits.replaceChildren(h('li', { class: 'muted' }, 'Zoeken…'));
  try {
    const found = await geocode(query.value);
    if (!found.length) hits.replaceChildren(h('li', { class: 'muted' }, 'Niets gevonden. Probeer een straat met gemeente.'));
    else if (found.length === 1) { hits.hidden = true; moveTo(found[0].lat, found[0].lon, true); } else hits.replaceChildren(...found.map((p) => h('li', {}, h('button', { type: 'button', onclick: () => { hits.hidden = true; moveTo(p.lat, p.lon, true); } }, p.label))));
  } catch (err) { hits.replaceChildren(h('li', { class: 'error' }, message(err))); }
} }, query, h('button', { type: 'submit' }, 'Zoeken'), hits);
document.addEventListener('pointerdown', (e) => { if (!search.contains(e.target as Node)) hits.hidden = true; });

// Panelen --------------------------------------------------------------------

const layout = loadLayout();
const arrange = () => { if (!app.guest) storeLayout(layout); refresh(); };
/** Klapt het linkerpaneel of het rapport in of uit. Op een smal scherm is er plaats voor een van beide. */
function fold(which: 'left' | 'right', on: boolean): void {
  layout[which] = on; opened = false;
  if (on && isNarrow()) layout[which === 'left' ? 'right' : 'left'] = false;
  arrange();
}
const openGroup = (g: Group) => { const same = layout.group === g && layout.left; layout.group = g; left.scrollTop = 0; fold('left', !same); };
const openSide = (side: Side) => { layout.side = side; right.scrollTop = 0; fold('right', true); };

const open = new Map<string, boolean>();
function section(title: string, initial: boolean, ...content: (Node | false | null | undefined)[]): HTMLElement {
  // De stand meteen bij de klik vastleggen: het toggle-event komt pas na een mogelijke hertekening.
  const d: HTMLDetailsElement = h('details', {}, h('summary', { onclick: () => open.set(title, !d.open) }, title), h('div', { class: 'content' }, content));
  d.open = open.get(title) ?? initial;
  return d;
}
const s = () => app.settings;
const button = (text: string, onclick: (e: Event) => void, cls = '', disabled = false) => h('button', { class: cls, onclick, disabled }, text);

function areaPanel(): Node[] {
  return [
    h('h1', {}, 'Kies je gebied'),
    h('p', { class: 'muted' }, 'Klik op de kaart of versleep het bolletje om het kader te plaatsen.'),
    slider({ label: 'Zijde', value: s().size, min: 200, max: 6000, step: 50, id: 'size', format: (v) => `${nl(v)} m`, input: (v) => { s().size = v; drawBox(); }, commit: () => { fitBox(); refresh(); } }),
    h('dl', { class: 'facts' }, h('dt', {}, 'Oppervlakte'), h('dd', {}, `${nl(s().size ** 2 / 1e4)} ha`), h('dt', {}, 'Midden'), h('dd', {}, `${s().lat.toFixed(5)}, ${s().lon.toFixed(5)}`)),
    elevationSelect(),
    button(app.busy ? 'Bezig…' : 'Maak 3D-model', () => { setPhase('model'); void app.generate(); }, 'primary big'),
    ...(app.ready ? [button('Terug naar het model', () => { Object.assign(s(), { lat: app.frame.lat, lon: app.frame.lon, size: app.frame.size }); setPhase('model'); }, 'quiet')] : []),
  ];
}
const elevationSelect = () => select('Hoogtedata', s().elevation, [['auto', 'Automatisch: DHMV II, anders wereldwijd'], ['terrarium', 'Wereldwijd (ca. 30 m)'], ['wcs', 'Eigen WCS-dienst'], ['file', 'Eigen GeoTIFF'], ['flat', 'Vlak terrein']], (v) => {
  if (v === 'wcs') { openWcs(); refresh(); } else if (v === 'file') { if (app.ready) { toast('Kies een GeoTIFF met hoogtes.'); modelInput.click(); } else toast('Maak eerst het 3D-model en laad daarna je GeoTIFF op.'); refresh(); } else void app.setElevation(v as 'auto');
});
function openWcs(): void {
  const w = { ...s().wcs };
  const field = (label: string, key: 'url' | 'coverage') => h('label', { class: 'field' }, h('span', {}, label), h('input', { value: w[key], oninput: (e: Event) => { w[key] = (e.target as HTMLInputElement).value.trim(); } }));
  const d = dialog('Hoogtedata via WCS', [
    h('p', { class: 'muted' }, 'De app gebruikt WCS 1.0.0 en verwacht een GeoTIFF met hoogtes in meter.'),
    field('Adres', 'url'), field('Coverage', 'coverage'), select('Coördinatenstelsel', w.crs, CRS_OPTIONS.map((c) => [c.code, c.label]), (v) => { w.crs = v; }),
    button('Hoogte ophalen', () => { if (!/^https?:\/\//.test(w.url) || !w.coverage) { toast('Vul een volledig adres en een coverage in.', 'error'); return; } s().wcs = w; d.close(); void app.setElevation('wcs'); }, 'primary'),
  ]);
}

/** Waar de omgeving nu vandaan komt en wat er nog onderweg is. */
function osmStatus(): (Node | false)[] {
  const { osm, osmState, osmDate, sourceNote } = app, note = (t: string) => h('p', { class: 'muted', role: 'status' }, t), local = app.flanders && s().source === 'vlaanderen';
  const day = osmDate ? new Date(osmDate).toLocaleDateString('nl-BE') : '', mixed = osm?.source === 'mixed' && 'Je hebt gebouwen uit het GRB aangepast; die blijven staan.';
  const pick = app.flanders && select('Bron', s().source, [['vlaanderen', 'GRB en Groenkaart'], ['osm', 'OpenStreetMap']], (v) => void app.setSource(v as 'vlaanderen' | 'osm'));
  const again = button('Opnieuw laden', () => void app.retryOsm());
  if (local && sourceNote) return [pick, note(sourceNote), again];
  if (osmState === 'loading') return [pick, note(local ? 'Gebouwen, wegen en groen laden…' : osm?.source === 'grb' ? 'Je ziet nu gebouwen, wegen en water uit het GRB. OpenStreetMap laadt op de achtergrond.' : 'OpenStreetMap laadt…')];
  if (osmState === 'failed') return [pick,
    note(osm?.source === 'grb' ? 'OpenStreetMap antwoordde niet; gebouwen, wegen en water komen nu uit het GRB.' : osm ? `OpenStreetMap antwoordde niet; je ziet de gegevens van ${day} uit deze browser.` : 'De publieke servers van OpenStreetMap gaven geen gegevens.'), again];
  if (osm?.green) {
    const n = app.trees.filter((t) => t.mapped), measured = n.filter((t) => t.measured).length;
    return [pick, note(`Gebouwen, wegen (Wegenregister) en water uit het GRB, groen uit de Groenkaart 2024.${osm.abroad ? ` Buiten Vlaanderen: OpenStreetMap, ${day}.` : ''}`),
      n.length > 0 && note(`${nl(n.length)} bomen, waarvan ${nl(measured)} met een hoogte uit lidar (2013-2015) en ${nl(n.length - measured)} geschat. De plaats is afgeleid uit hoog groen, niet ingemeten.`)];
  }
  return [pick, local && note('Dit gebied ligt buiten de Vlaamse gegevens. Gebouwen, wegen en groen komen uit OpenStreetMap.'), osmDate ? h('p', { class: 'muted' }, `Gegevens van ${day}. `, mixed || '', h('button', { class: 'link inline', onclick: () => void app.retryOsm() }, 'Vernieuwen')) : false];
}

const ANALYSES: [AnalysisKind, string][] = [['none', 'Geen'], ['slope', 'Helling'], ['aspect', 'Oriëntatie'], ['curvature', 'Kromming'], ['roughness', 'Ruwheid'], ['position', 'Relatieve ligging'], ['wetness', 'Natheidsindex'], ['ponding', 'Laagtes'], ['sun', 'Zonuren op gekozen datum']];

/** Welke legendes openstaan; het paneel wordt vaak opnieuw opgebouwd. */
const legendsOpen = new Set<string>();
function serviceLegend(c: LayerConfig): HTMLElement {
  const opened = legendsOpen.has(c.id), rows = opened ? legendRows(c, app.frame, refresh) : null;
  const d: HTMLDetailsElement = h('details', { class: 'service-legend' }, h('summary', { onclick: () => { if (d.open) legendsOpen.delete(c.id); else { legendsOpen.add(c.id); refresh(); } } }, 'Legende'),
    rows ? h('ul', {}, rows.map((r) => h('li', {}, h('img', { src: r.icon.toDataURL(), alt: '' }), r.label))) : h('img', { src: c.legend, alt: `Legende van ${c.title}`, loading: 'lazy' }));
  d.open = opened;
  return d;
}
function layerCard(l: LayerState, i: number): HTMLElement {
  const c = l.config;
  const x = c.extrude;
  const polygons = Boolean(l.features?.some((f) => /Polygon/.test(f.geometry?.type ?? '')));
  return h('li', { class: `layer ${l.status}` },
    h('div', { class: 'row' },
      h('label', { class: 'name' }, h('input', { type: 'checkbox', checked: c.visible, onchange: (e: Event) => { c.visible = (e.target as HTMLInputElement).checked; app.rebuildExtrusion(l); app.paint(); app.save(); refresh(); } }), h('span', {}, c.title)),
      h('span', { class: 'actions' },
        c.kind !== 'file' && h('button', { class: 'icon', title: 'Mijn lijst', 'aria-label': `${c.title} in mijn lijst`, 'aria-pressed': String(isFavourite(c)), onclick: () => { try { toast(toggleFavourite(c) ? `${c.title} staat in je lijst, onder "Dienst toevoegen".` : `${c.title} uit je lijst gehaald.`); } catch (e) { toast(message(e), 'error'); } refresh(); } }, isFavourite(c) ? '★' : '☆'),
        h('button', { class: 'icon', title: 'Laag downloaden als DXF of pdf', 'aria-label': `${c.title} opslaan als DXF of pdf`, disabled: l.status !== 'ready', onclick: () => openDownload(app, l) }, '⤓'),
        h('button', { class: 'icon', title: 'Hoger', 'aria-label': `${c.title} hoger leggen`, disabled: i === app.layers.length - 1, onclick: () => app.moveLayer(l, 1) }, '↑'),
        h('button', { class: 'icon', title: 'Lager', 'aria-label': `${c.title} lager leggen`, disabled: i === 0, onclick: () => app.moveLayer(l, -1) }, '↓'),
        h('button', { class: 'icon', title: 'Verwijderen', 'aria-label': `${c.title} verwijderen`, onclick: () => app.removeLayer(l) }, '✕'))),
    h('small', {}, c.kind === 'file' ? 'Bestand' : { wms: 'WMS', wmts: 'WMTS', wfs: 'WFS', ogcapi: 'OGC API', arcgis: 'ArcGIS', xyz: 'XYZ' }[c.kind], l.status === 'loading' ? ' · laden…' : '', l.message ? ` · ${l.message}` : ''),
    l.status === 'error' && button('Opnieuw proberen', () => void app.loadLayer(l), 'quiet'),
    slider({ label: 'Dekking', value: c.opacity, min: 0.05, max: 1, step: 0.05, format: (v) => `${Math.round(v * 100)}%`, commit: (v) => { c.opacity = v; app.paint(); app.save(); } }),
    c.vector && h('div', { class: 'row' }, h('label', { class: 'row' }, h('span', {}, 'Kleur'), h('input', { type: 'color', value: c.vector.color, onchange: (e: Event) => { c.vector!.color = (e.target as HTMLInputElement).value; app.paint(); app.save(); } }))),
    x && polygons && h('div', { class: 'sub' },
      toggle('Optrekken in 3D', x.enabled, (v) => { x.enabled = v; app.rebuildExtrusion(l); app.save(); refresh(); }),
      x.enabled && select('Hoogteveld', x.attribute, [['', `Vaste hoogte (${x.fallback} m)`], ...(app.canMeasure ? [[MEASURED, 'Gemeten uit DHMV II (lidar)'] as [string, string]] : []), ...(l.attributes ?? []).map((a): [string, string] => [a, a])], (v) => { x.attribute = v; app.rebuildExtrusion(l); app.save(); refresh(); }),
      x.enabled && x.attribute && x.attribute !== MEASURED && select('Waarde is', x.mode, [['relative', 'Hoogte boven maaiveld'], ['absolute', 'Absoluut peil (mTAW)']], (v) => { x.mode = v as 'relative'; app.rebuildExtrusion(l); app.save(); }),
      x.enabled && numberField(x.attribute ? 'Hoogte zonder waarde, m' : 'Hoogte, m', x.fallback, 0.5, (v) => { x.fallback = Math.max(0.5, v); app.rebuildExtrusion(l); app.save(); refresh(); }, 0.5)),
    c.legend && serviceLegend(c));
}

function studyPanel(): (Node | false)[] {
  const x = app.screening;
  if (!x.available) return [h('p', { class: 'muted' }, 'De doorlichting gebruikt Vlaamse bronnen en werkt enkel voor een gebied in Vlaanderen.')];
  const hint = { all: '', parcels: 'Klik op percelen in het model. Klik opnieuw om een perceel te verwijderen.', draw: 'Klik de hoekpunten van je gebied aan op het terrein.', feature: 'Klik op een vlak uit een zichtbare vectorlaag, bijvoorbeeld een opgeladen plangrens.' }[x.scope];
  const usable = x.scope === 'all' || x.parts.length > 0;
  return [
    h('p', { class: 'muted' }, 'Toetst een gebied aan plannen, water, bodem, erfgoed en natuur, met de oppervlakte per zone.'),
    select('Gebied', x.scope, [['all', 'Volledig terreinmodel'], ['parcels', 'Percelen aanklikken'], ['draw', 'Zelf tekenen'], ['feature', 'Vlak uit een kaartlaag']], (v) => x.setScope(v as 'all')),
    Boolean(hint) && h('p', { class: 'muted' }, hint),
    x.scope === 'draw' && x.draft.length > 0 && h('div', { class: 'buttons' }, button('Grens sluiten', () => x.finishDraft(), 'primary', x.draft.length < 3), button('Laatste punt wissen', () => x.undoPoint())),
    x.parts.length > 0 && h('ul', { class: 'list' }, x.parts.map((p) => h('li', {}, h('span', { class: 'grow' }, p.label), h('button', { class: 'icon', 'aria-label': `${p.label} verwijderen`, onclick: () => x.remove(p) }, '✕')))),
    x.scope !== 'all' && !x.draft.length && button(x.picking ? 'Aanklikken stoppen' : x.scope === 'draw' ? 'Nieuwe grens tekenen' : 'Verder aanklikken', () => x.togglePicking(), x.picking ? 'on' : ''),
    usable && h('p', {}, `Oppervlakte: ${formatArea(x.area)}`),
    x.progress ? h('div', { class: 'sub' }, h('p', { role: 'status' }, `${x.progress.done} van ${x.progress.total} lagen bevraagd`), h('progress', { value: x.progress.done, max: x.progress.total, 'aria-label': 'Voortgang' }), button('Stoppen', () => x.cancel(), 'quiet'))
      : button(x.report ? 'Opnieuw doorlichten' : 'Doorlichting starten', async () => { if (await x.run()) openSide('study'); }, x.report ? '' : 'primary', !usable || !app.ready),
    Boolean(x.report) && button('Rapport tonen', () => openSide('study'), 'primary'),
  ];
}

function contextPanel(): Node[] {
  const hiddenCount = app.hiddenCount(false), hiddenTrees = app.hiddenCount(true);
  return [
    section('Eigen 3D-gebouwen', true,
      app.models.length ? h('ul', { class: 'list' }, app.models.map((m) => h('li', { class: app.activeModel === m ? 'active' : '' },
        h('input', { type: 'checkbox', checked: m.shown, 'aria-label': `${m.name} tonen`, onchange: (e: Event) => { m.shown = (e.target as HTMLInputElement).checked; app.rebuildBuildings(); refresh(); } }),
        h('button', { class: 'link', onclick: () => app.activate(m) }, m.name, h('small', {}, m.format))))) : h('p', { class: 'muted' }, 'IFC, GLB, OBJ, DAE, FBX, STL, PLY, 3DS, 3MF, CityJSON of CityGML. Je bestanden blijven in je browser.'),
      button('Gebouw opladen', () => modelInput.click(), 'add')),
    section('Terrein', false,
      elevationSelect(),
      select('Rasterdetail', String(s().detail), [['257', 'Grof'], ['513', 'Normaal'], ['1025', 'Fijn (trager)']].map(([v, t]) => [v, `${t}, ${nl(s().size / (Number(v) - 1), 1)} m`]), (v) => { s().detail = Number(v); void app.setElevation(s().elevation); }),
      slider({ label: 'Afvlakking', value: s().smoothing, min: 0, max: 6, step: 1, format: (v) => (v ? String(v) : 'uit'), commit: (v) => { s().smoothing = v; app.rebuildTerrain(); app.save(); } }),
      toggle('Hoogtelijnen', s().contours, (v) => { s().contours = v; app.paint(); app.save(); }),
      select('Interval', String(s().interval), [['0', `Automatisch (${nl(app.interval, app.interval < 1 ? 2 : 0)} m)`], ...['0.25', '0.5', '1', '2', '5', '10', '20', '50'].map((v): [string, string] => [v, `${v.replace('.', ',')} m`])], (v) => { s().interval = Number(v); app.updateContours(); refresh(); }),
      toggle('Sokkel', s().block, (v) => { s().block = v; app.paint(); app.save(); })),
    section('Gebouwen, wegen en groen', false,
      ...osmStatus(),
      toggle('Gebouwen', s().buildings, (v) => { s().buildings = v; app.rebuildBuildings(); app.save(); }),
      toggle('Bomen', s().trees, (v) => { s().trees = v; app.rebuildBuildings(); app.save(); }, app.osm?.green ? 'Uit hoog groen en lidar' : 'In bossen willekeurig geplaatst'),
      toggle('Wegen, water en groen', s().osm, (v) => { s().osm = v; app.paint(); app.save(); }),
      hiddenCount > 0 && button(`${hiddenCount} verborgen ${hiddenCount === 1 ? 'gebouw' : 'gebouwen'} terugzetten`, () => app.restoreHidden(), 'quiet'),
      hiddenTrees > 0 && button(`${hiddenTrees} verborgen ${hiddenTrees === 1 ? 'boom' : 'bomen'} terugzetten`, () => app.restoreHidden(true), 'quiet')),
    section('Geowebservices en kaartlagen', true,
      app.layers.length > 0 && h('ul', { class: 'layers' }, app.layers.map((l, i) => layerCard(l, i)).reverse()),
      !app.layers.length && h('p', { class: 'muted' }, 'Leg een WMS, WMTS, WFS, OGC API, ArcGIS-dienst of XYZ-kaart over het terrein.'),
      button('Dienst toevoegen', () => openServices(app), 'add'),
      button('Laagsets', () => openSets(app))),
  ];
}

function groupPanel(): Node[] {
  const g = GROUPS.find((x) => x.id === layout.group)!;
  const content = (...nodes: (Node | false)[]) => [h('div', { class: 'content' }, nodes)];
  const body = {
    context: contextPanel, look: lookPanel, analysis: analysisPanel, design: () => content(...volumesPanel(app)), era: () => content(...timePanel(app)),
    measure: () => [section('Afstandszones', true, ...zonesPanel(app)), section('Meten en notities', true, ...measurePanel(app))],
  }[g.id];
  return [h('div', { class: 'paneltop' }, h('h2', {}, g.title), h('button', { class: 'icon', title: 'Inklappen', 'aria-label': 'Paneel inklappen', onclick: () => fold('left', false) }, '‹')), ...body()];
}
function navContent(): Node[] {
  const item = (label: string, path: string, on: boolean, onclick: () => void, cls = '') => h('button', { class: cls, 'aria-expanded': String(on), onclick }, icon(path), h('span', {}, label));
  return [...GROUPS.map((g) => item(g.label, g.icon, layout.left && layout.group === g.id, () => openGroup(g.id))), item('Rapport', REPORT_ICON, layout.right, () => fold('right', !layout.right), 'narrow')];
}

function modelPanel(): Node[] {
  const m = app.activeModel!;
  const p = m.object.position;
  const [e, n] = app.frame.sceneToCrs('EPSG:31370', p.x, p.z);
  const settle = () => { app.settle(m); app.rebuildBuildings(); refresh(); };
  const move = (x: number, y: number) => { const [sx, sz] = app.frame.crsToScene('EPSG:31370', x, y); p.x = sx; p.z = sz; settle(); };
  const units: [string, string][] = [['1', 'Meter'], ['0.01', 'Centimeter'], ['0.001', 'Millimeter'], ['0.0254', 'Inch'], ['0.3048', 'Voet']];
  const known = units.some(([v]) => Number(v) === m.scale);
  return [
    h('div', { class: 'row head' }, h('h2', {}, m.name), h('button', { class: 'icon', 'aria-label': 'Selectie sluiten', onclick: () => app.activate(null) }, '✕')),
    h('p', { class: 'muted' }, `${m.format} · ${nl(m.triangles)} driehoeken · ${nl(m.size.x, 1)} × ${nl(m.size.z, 1)} m, ${nl(m.size.y, 1)} m hoog`),
    h('div', { class: 'buttons' }, button(app.mode === 'place' ? 'Klik op het terrein…' : 'Plaats met een klik', () => { app.mode = app.mode === 'place' ? 'select' : 'place'; refresh(); }, app.mode === 'place' ? 'on' : ''), button('Verschuiven', () => app.setGizmo('translate')), button('Draaien', () => app.setGizmo('rotate'))),
    m.georef && h('div', { class: 'sub' }, h('p', {}, `Coördinaten in het bestand: ${CRS_OPTIONS.find((c) => c.code === m.georef!.crs)?.label ?? m.georef.crs}${m.georef.guessed ? ' (afgeleid)' : ''}.`), h('div', { class: 'buttons' }, button('Zet op coördinaten', () => { app.placeByReference(m); app.rebuildBuildings(); refresh(); }), button('Ga naar locatie', () => void app.goToModel(m)))),
    h('div', { class: 'grid2' },
      numberField('X, Lambert 72', e, 0.5, (v) => move(v, n)), numberField('Y, Lambert 72', n, 0.5, (v) => move(e, v)),
      numberField('Draaiing, °', (m.object.rotation.y * 180) / Math.PI, 1, (v) => { m.object.rotation.y = (v * Math.PI) / 180; settle(); }), numberField('Hoogteverschil, m', m.offset, 0.1, (v) => { m.offset = v; settle(); })),
    h('div', { class: 'grid2' },
      select('Eenheid bestand', known ? String(m.scale) : 'x', [...units, ...(known ? [] : [['x', `Schaal ${m.scale}`] as [string, string]])], (v) => { if (v !== 'x') { m.scale = Number(v); m.refresh(); settle(); } }),
      select('Bovenkant is', m.up, [['y', 'Y-as'], ['z', 'Z-as']], (v) => { m.up = v as 'y'; m.refresh(); settle(); })),
    numberField('Schaalfactor', m.scale, 0.001, (v) => { if (v > 0) { m.scale = v; m.refresh(); settle(); } }, 0.0001),
    m.georef && toggle('Hoogte uit het bestand', m.placement === 'absolute', (v) => { m.placement = v ? 'absolute' : 'ground'; settle(); }, `Onderkant op ${nl(m.georef.base, 1)} m`),
    app.design.data.variants.length > 0 && select('Hoort bij', m.variant, [['', 'Elke toestand'], ...app.design.data.variants.map((v): [string, string] => [v.id, v.name])], (v) => { m.variant = v; settle(); }),
    toggle('Vervang bestaande gebouwen', m.replaceBelow, (v) => { m.replaceBelow = v; settle(); }, 'Verbergt wat onder het model staat'),
    toggle('Wit als maquette', m.white, (v) => { m.white = v; m.refresh(); settle(); }),
    button('Verwijderen', () => app.removeModel(m), 'danger'),
  ].filter((x): x is HTMLElement => Boolean(x));
}

let reportKey: unknown[] = [];
let reportValue: ReturnType<App['report']>;
function report(): typeof reportValue {
  const key = [app.hf, app.osm, app.surface, Object.values(app.edits).join(), app.busy, app.hidden.size, app.models.length, app.design.version, app.layers.map((l) => `${l.status}${l.config.visible}${l.config.extrude?.enabled}${l.config.extrude?.attribute}${l.config.extrude?.mode}${l.config.extrude?.fallback}`).join(), s().date, s().buildings];
  if (key.some((k, i) => k !== reportKey[i])) { reportKey = key; reportValue = app.report(); }
  return reportValue;
}
const facts = (rows: [string, string][]) => h('dl', { class: 'facts' }, rows.flatMap(([a, b]) => [h('dt', {}, a), h('dd', {}, b)]));

const deselect = () => { app.selection = app.tree = null; app.info = null; app.rebuildBuildings(); refresh(); };
function selectionPanel(): Node[] {
  if (app.activeModel) return modelPanel();
  if (app.design.selected) return volumePanel(app);
  const out: (Node | false)[] = [];
  const b = app.selection?.building, i = app.info;
  const close = () => h('button', { class: 'icon', 'aria-label': 'Selectie sluiten', onclick: deselect }, '✕');
  if (b) out.push(h('div', { class: 'row head' }, h('h2', {}, b.name), close()),
    h('p', { class: 'muted' }, `${app.selection!.source}${b.estimated ? ' · hoogte geschat' : b.measured ? ' · hoogte gemeten uit lidar (DHMV II)' : ''}`),
    numberField('Hoogte, m', b.height, 0.5, (v) => { app.setHeight(v); refresh(); }, 0.5),
    b.properties !== undefined && h('details', {}, h('summary', {}, 'Attributen'), facts(Object.entries(b.properties).filter(([, v]) => v !== null && v !== '').map(([k, v]) => [k, String(v)]))),
    h('div', { class: 'buttons' }, button('Verberg gebouw', () => app.hideSelected()), app.design.active ? button(`Slopen in ${app.design.active.name}`, () => { const { id } = b; app.selection = null; app.design.removeBuilding(id); }) : ''));
  const t = app.tree;
  if (t) out.push(h('div', { class: 'row head' }, h('h2', {}, 'Boom'), close()),
    h('p', { class: 'muted' }, t.measured === undefined ? (t.mapped ? 'OpenStreetMap · hoogte geschat' : 'Willekeurig geplaatst in een bos uit OpenStreetMap') : `Groenkaart 2024 · ${t.measured ? 'hoogte gemeten uit lidar (DHMV II, 2013-2015)' : 'hoogte geschat'}`),
    facts([['Boomhoogte', `${nl(t.height, 1)} m`], ['Kruin in het model', `${nl((t.crown ?? t.height * 0.27) * 2, 1)} m breed`]]),
    h('div', { class: 'buttons' }, button('Verberg boom', () => app.removeTree(false)), app.design.active ? button(`Rooien in ${app.design.active.name}`, () => app.removeTree(true)) : ''));
  if (i) out.push(h('div', { class: 'row head' }, h('h2', {}, 'Punt'), !b && !t && close()), facts([['Hoogte', `${nl(i.elevation, 2)} m`], ['Helling', `${nl(i.slope, 1)}°`], ['Lambert 72', `${nl(i.lambert[0])} / ${nl(i.lambert[1])}`], ['Lat, lon', `${i.lat.toFixed(5)}, ${i.lon.toFixed(5)}`]]),
    app.basin ? h('div', {}, h('p', { class: 'muted' }, `Afstroomgebied binnen het kader: ${nl(app.basin.area / 1e4, 2)} ha.`), button('Afstroomgebied wissen', () => app.clearBasin(), 'quiet')) : button('Toon afstroomgebied', () => app.showBasin(), 'quiet'),
    ...i.layers.map((l) => h('div', { class: 'feature' }, h('strong', {}, l.title), h('pre', {}, l.text.slice(0, 4000)))), i.pending && h('p', { class: 'muted' }, 'Kaartlagen worden bevraagd…'));
  if (!out.length) out.push(h('p', { class: 'muted' }, 'Klik op het model om een punt, gebouw, boom of volume te bekijken.'));
  return out.filter((x) => x !== false);
}
function areaReport(): Node[] {
  if (!app.ready) return [h('p', { class: 'muted' }, 'Het rapport verschijnt zodra het model klaar is.')];
  const r = report();
  return [facts([
    ['Hoogte', `${nl(r.min, 1)} tot ${nl(r.max, 1)} m`], ['Reliëf', `${nl(r.max - r.min, 1)} m`], ['Gemiddelde helling', `${nl(r.slope, 1)}°`], ['Steiler dan 10°', `${nl(r.steep * 100, 1)}%`], ['Berging in laagtes', `${nl(r.ponding)} m³`],
    ['Gebouwen', nl(r.buildings)], ['Bebouwd', `${nl((r.footprint / s().size ** 2) * 100, 1)}%`], ['Bouwvolume', `${nl(r.volume / 1000)} × 1000 m³`], ['Hoogte geschat', r.buildings ? `${nl((r.estimated / r.buildings) * 100)}%` : '-'],
    ['Wegen', r.roads ? `${nl(r.roads / 1000, 1)} km` : '-'], ...(r.green ? [['Hoog groen', `${nl(r.green.high * 100, 1)}%`], ['Laag groen', `${nl(r.green.low * 100, 1)}%`]] as [string, string][] : []), ['Zon op / onder', `${r.sunrise} / ${r.sunset}`]])];
}
function studySide(): Node[] {
  const x = app.screening;
  if (x.report) return studyReport(app);
  if (x.progress) return [h('p', { class: 'muted' }, 'De doorlichting loopt. Het rapport verschijnt hier.')];
  return [h('p', { class: 'muted' }, 'Nog geen doorlichting voor dit gebied.'), ...(x.available ? [button('Doorlichting instellen', () => { layout.group = 'analysis'; fold('left', true); })] : [])];
}
const SIDES: [Side, string][] = [['selection', 'Selectie'], ['area', 'Gebied'], ['study', 'Doorlichting']];
function sidePanel(): Node[] {
  return [h('div', { class: 'paneltop' },
    h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Rapport' }, SIDES.map(([k, t]) => h('button', { role: 'tab', 'aria-selected': String(layout.side === k), onclick: () => { layout.side = k; right.scrollTop = 0; arrange(); } }, t))),
    h('button', { class: 'icon', title: 'Inklappen', 'aria-label': 'Rapport inklappen', onclick: () => fold('right', false) }, '›')),
  ...{ selection: selectionPanel, area: areaReport, study: studySide }[layout.side]()];
}
let picked: unknown = null;
/** Door een klik in het model geopend, en dus weer dicht zodra de selectie vervalt. */
let opened = false;
let before: Side = 'area';
/** Een nieuwe selectie komt meteen in beeld; vervalt ze, dan keert het vorige tabblad terug. */
function followSelection(): void {
  const now = app.activeModel ?? app.design.selected ?? app.info ?? app.selection;
  if (now === picked) return;
  if (now) {
    if (layout.side !== 'selection') { before = layout.side; layout.side = 'selection'; right.scrollTop = 0; }
    if (!layout.right) { layout.right = true; opened = true; }
  } else {
    if (layout.side === 'selection') layout.side = before;
    if (opened) { layout.right = false; opened = false; }
  }
  picked = now;
}

const press = (text: string, on: boolean, onclick: () => void) => h('button', { 'aria-pressed': String(on), onclick }, text);
const analyse = (v: string) => { s().analysis = v as AnalysisKind; app.save(); void app.updateAnalysis(); };

function lookPanel(): Node[] {
  return [
    section('Stijl en model', true,
      h('div', { class: 'seg', role: 'group', 'aria-label': 'Stijl' }, Object.entries(THEMES).map(([k, t]) => press(t.name, s().theme === k, () => { s().theme = k; app.rebuildBuildings(); app.paint(); app.updateSection(); app.save(); refresh(); }))),
      slider({ label: 'Verticaal', value: s().exaggeration, min: 1, max: 5, step: 0.25, format: (v) => `× ${nl(v, 2)}`, commit: (v) => { s().exaggeration = v; app.rebuildTerrain(); app.updateSection(); app.save(); } }),
      slider({ label: 'Lagen uiteen', value: s().explode, min: 0, max: 3, step: 0.25, id: 'explode', format: (v) => (v ? `× ${nl(v, 2)}` : 'uit'), commit: (v) => { s().explode = v; app.paint(); app.setView(app.viewer.kind); } }),
      press('Draai rond', app.viewer.spin > 0, () => { app.viewer.spin = app.viewer.spin ? 0 : 1.2; refresh(); })),
    section('Standpunten en presentatie', true, ...viewsPanel(app)),
  ];
}

function analysisPanel(): Node[] {
  const sun = () => { const p = app.sun; return p.altitude > 0 ? `${nl((p.altitude * 180) / Math.PI)}° hoog` : 'onder'; };
  const clock = (t: number) => `${String(Math.floor(t)).padStart(2, '0')}:${String(Math.floor((t % 1) * 60)).padStart(2, '0')} · ${sun()}`;
  const time = slider({ label: 'Uur', value: s().time, min: 0, max: 23.9, step: 0.1, format: clock, input: (v) => { s().time = v; app.updateSun(); }, commit: () => app.save() });
  app.onTime = () => { time.querySelector('input')!.value = String(s().time); time.querySelector('output')!.textContent = clock(s().time); };
  const f = s().flood ? app.floodStats() : null;
  return [
    section('Terreinanalyse', true,
      select('Kaart op het terrein', s().analysis, ANALYSES, analyse),
      s().analysis !== 'none' && slider({ label: 'Dekking', value: s().analysisOpacity, min: 0.2, max: 1, step: 0.05, format: (v) => `${Math.round(v * 100)}%`, commit: (v) => { s().analysisOpacity = v; app.paint(); app.save(); } }),
      toggle('Afstroomlijnen', s().streams, (v) => { s().streams = v; app.paint(); app.save(); refresh(); }),
      toggle('Bewegende afstroming', app.rain.running, () => app.toggleRain()),
      toggle('Waterpeil', s().flood, (v) => { s().flood = v; app.updateFlood(); refresh(); }),
      f && h('div', { class: 'sub' }, slider({ label: 'Peil', value: s().floodLevel, min: +app.hf.min.toFixed(1), max: +Math.max(app.hf.max, app.hf.min + 0.5).toFixed(1), step: 0.1, format: (v) => `${nl(v, 1)} m`, input: (v) => { s().floodLevel = v; app.updateFlood(); }, commit: () => refresh() }),
        h('p', { class: 'muted' }, `${nl(f.share * 100, 1)}% van het gebied en ${nl(f.buildings)} gebouwen liggen onder dit peil. Dijken, duikers en stroming zijn niet meegerekend.`))),
    section('Zon en schaduw', true,
      h('label', { class: 'field' }, h('span', {}, 'Datum'), h('input', { type: 'date', value: s().date, onchange: (e: Event) => { const v = (e.target as HTMLInputElement).value; if (v) { s().date = v; app.updateSun(); app.save(); if (s().analysis === 'sun') void app.updateAnalysis(); refresh(); } } })),
      time,
      press(app.playing ? 'Pauze' : 'Speel dag', app.playing, () => { app.playing = !app.playing; app.save(); refresh(); }),
      toggle('Zonnebanen', s().sunPaths, (v) => { s().sunPaths = v; app.updateSun(); app.save(); refresh(); }),
      toggle('Zonurenkaart', s().analysis === 'sun', (v) => analyse(v ? 'sun' : 'none'))),
    section('Ruimtelijke doorlichting', true, ...studyPanel()),
  ];
}

/** Legende van de analysekaart. */
function legendContent(): Node[] {
  const l = app.legend, out: Node[] = [];
  if (l) {
    out.push(h('strong', {}, l.title, l.unit && h('small', {}, l.unit)), h('div', { class: l.categorical ? 'swatches' : 'ramp', style: l.categorical ? '' : `--ramp:linear-gradient(90deg,${l.stops.map((x) => x.color).join(',')})` }, l.stops.map((x) => h('span', { style: `--c:${x.color}` }, x.label))));
    if (l.note) out.push(h('small', {}, l.note));
  }
  return out;
}

/** Snede verschuiven, zelf een lijn trekken, van de andere kant bekijken. */
function cutControls(): Node[] {
  const own = app.cutLine, { min, max, value } = app.slide;
  const length = own && app.frame.metric(...own.a).reduce((t, v, i) => t + (v - app.frame.metric(...own.b)[i]) ** 2, 0) ** 0.5;
  return [
    h('label', { class: 'cut' }, h('span', {}, compass(app.sectionLine)), h('input', { type: 'range', min, max, step: 1, value, 'aria-label': 'Plaats van de snede', oninput: (e: Event) => app.slideSection(Number((e.target as HTMLInputElement).value)) }), length !== null && h('span', {}, 'A-B', h('br'), `${nl(length, 0)} m`)),
    h('button', { title: 'Trek zelf een snedelijn in het plan', onclick: () => app.drawCut() }, own ? 'Nieuwe lijn' : 'Trek lijn'),
    h('button', { title: 'Bekijk de snede van de andere kant', onclick: () => { const s = app.sectionLine; app.setCut(sectionOf(s.b, s.a)); } }, 'Keer om'),
    ...(own ? [h('button', { title: 'Terug naar de snede van west naar oost', onclick: () => app.setCut(null) }, 'Wis lijn')] : []),
  ];
}
function railContent(): Node[] {
  const views: [ViewKind, string][] = [['persp', 'Persp'], ['axo', 'Axo'], ['plan', 'Plan'], ['section', 'Snede']];
  return [...views.map(([k, t]) => h('button', { 'aria-pressed': String(app.viewer.kind === k), onclick: () => app.setView(k) }, t)),
    h('button', { onclick: () => app.setView(app.viewer.kind) }, 'Centreer'),
    ...(app.viewer.kind === 'section' ? [h('div', { class: 'cuts' }, cutControls())] : [])];
}

const divider = swipe(app), hint = drawBar(app), guest = sharedBar(app);
app.design.ask = askText;

/** Vervangt inhoud zonder de scrollstand of de focus te verliezen. */
function swap(el: HTMLElement, nodes: Node[]): void {
  const active = document.activeElement;
  // Een schuif die nog versleept wordt, mag niet vervangen worden.
  if (active && el.contains(active) && active.matches('input[type=range]:active')) return;
  const scroll = el.scrollTop;
  const focusables = () => [...el.querySelectorAll<HTMLElement>('button,input,select,summary')];
  const index = active && el.contains(active) ? focusables().indexOf(active as HTMLElement) : -1;
  el.replaceChildren(...nodes);
  el.scrollTop = scroll;
  if (index >= 0) focusables()[index]?.focus({ preventScroll: true });
}

function render(): void {
  const model = phase === 'model';
  document.body.dataset.phase = phase;
  if (!top.childElementCount || top.dataset.phase !== phase) {
    top.dataset.phase = phase;
    top.replaceChildren(h('strong', { class: 'brand' }, 'Terreinmodel'), ...(model
      ? [h('span', { class: 'grow' }), button('Nieuw gebied', () => setPhase('map')), button('Importeren', () => modelInput.click(), 'wide'), button('Project bewaren', async () => { try { download(await app.projectBlob(), 'terreinmodel-project.json'); } catch (e) { toast(message(e), 'error'); } }), button('Delen', () => { if (app.ready) openShare(app); }), button('Downloaden', () => { if (app.ready) openDownload(app); }, 'primary')]
      : [search, h('span', { class: 'grow' }), button('Project openen', () => projectInput.click())]));
  }
  if (model) followSelection();
  const { classList } = document.body;
  classList.toggle('left-closed', !layout.left); classList.toggle('right-closed', !layout.right); classList.toggle('wide-report', layout.side === 'study' && Boolean(app.screening.report));
  swap(left, model ? groupPanel() : areaPanel());
  if (model) {
    swap(nav, navContent()); swap(right, sidePanel());
    swap(rail, railContent());
    const era = app.era.active && app.ready;
    timeline.hidden = !era;
    document.body.classList.toggle('travel', era);
    if (era) swap(timeline, timeBar(app));
    document.body.style.setProperty('--timeline', `${era ? timeline.offsetHeight : 0}px`);
    divider.update(); hint.update(); guest.update();
    const lines = legendContent();
    legendEl.hidden = !lines.length;
    if (lines.length) swap(legendEl, lines);
    credits.textContent = app.attributions.join(' · ');
  }
  // Pas zonder enige bebouwing is wachten op OpenStreetMap het melden waard; in Vlaanderen staat het GRB er al.
  const waiting = app.osmState === 'loading' && !app.osm;
  busy.hidden = !app.busy && !waiting; busy.textContent = app.busy ? 'Gegevens laden…' : 'Gebouwen en wegen laden…';
  document.body.dataset.osm = app.osmState;
  sceneEl.classList.toggle('placing', app.mode !== 'select');
}

// Bestanden ------------------------------------------------------------------

modelInput.addEventListener('change', () => { const f = [...(modelInput.files ?? [])]; modelInput.value = ''; if (f.length) void importFiles(f); });
projectInput.addEventListener('change', () => { const f = projectInput.files?.[0]; projectInput.value = ''; if (f) void openProject(f); });
async function openProject(f: File): Promise<void> {
  setPhase('model');
  try { await app.openProject(f); } catch (e) { toast(`Project openen: ${message(e)}`, 'error'); if (!app.ready) setPhase('map'); }
}
async function importFiles(files: File[]): Promise<void> {
  if (files.length === 1 && /\.json$/i.test(files[0].name) && (await files[0].slice(0, 60).text()).includes('"app":"terreinmodel"')) return openProject(files[0]);
  await app.addFiles(files);
}
let depth = 0;
const isFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files');
addEventListener('dragenter', (e) => { if (isFiles(e)) { depth++; document.body.classList.add('dropping'); } });
addEventListener('dragleave', (e) => { if (isFiles(e) && --depth <= 0) { depth = 0; document.body.classList.remove('dropping'); } });
addEventListener('dragover', (e) => { if (isFiles(e)) e.preventDefault(); });
addEventListener('drop', (e) => { if (!isFiles(e)) return; e.preventDefault(); depth = 0; document.body.classList.remove('dropping'); void importFiles([...e.dataTransfer!.files]); });
addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement).matches('input,select,textarea') || document.querySelector('dialog[open]') || presenting()) return;
  const { design } = app;
  if (design.tool) {
    if (e.key === 'Escape') design.cancel(); else if (e.key === 'Enter' && design.canFinish && !(e.target as HTMLElement).matches('button')) void design.finish(); else if (e.key === 'Backspace') { e.preventDefault(); design.undo(); }
    return;
  }
  if (e.key === 'Escape' && app.screening.picking) { app.screening.togglePicking(); return; }
  if (e.key === 'Escape' && (app.activeModel || app.selection || app.info || design.selected)) { design.select(null); app.activate(null); app.info = null; app.rebuildBuildings(); refresh(); }
  if (e.key === 'Delete') { if (app.activeModel) app.removeModel(app.activeModel); else if (design.selected) design.removeVolume(design.selected); else app.hideSelected(); }
});

// Een gedeelde laagset staat achter # in het adres.
async function readShared(): Promise<void> {
  const { hash } = location;
  if (hasView(hash)) {
    // Het adres blijft staan, zodat vernieuwen hetzelfde beeld toont. De panelen gaan dicht: het beeld komt eerst.
    try { const view = await readViewLink(hash); openSharedView(app, view, () => { layout.left = layout.right = false; guest.name(view.title); setPhase('model'); }); }
    catch (e) { history.replaceState(null, '', location.pathname + location.search); toast(message(e), 'error'); }
    return;
  }
  if (!hasSet(hash)) return;
  const area = readArea(hash);
  history.replaceState(null, '', area ? hash.split('&')[0] : location.pathname + location.search);
  try { openShared(app, await readLink(hash), area, () => { setPhase('model'); void app.generate(); }); } catch (e) { toast(message(e), 'error'); }
}
addEventListener('hashchange', () => void readShared());

sceneEl.append(divider.el, hint.el, guest.el);
render();
fitBox();
void readShared();
