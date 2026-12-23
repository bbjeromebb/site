import type { App } from '../app';
import { message, type LayerState } from '../app';
import { download, toDxf, toGlb, toObj, toStl } from '../export/export';
import { laserSvg, slicePlates } from '../export/laser';
import { exportable, fileName, isImage, layersDxf, layersPdf, type Paper } from '../export/layers';
import { toGeoJson, toGeoTiff, toSvg } from '../export/drawing';
import { dialog, h, nl, select, toast, toggle } from './dom';

/** Met een kaartlaag erbij springt het venster naar de lagen. */
export function openDownload(app: App, focus?: LayerState): void {
  const file = `terreinmodel-${app.frame.lat.toFixed(4)}-${app.frame.lon.toFixed(4)}`;
  const state = { ratio: '1000', thickness: '3', crs: 'EPSG:31370', paper: 'A4' as Paper, context: false };
  const status = h('p', { class: 'muted', role: 'status' });
  type Made = Blob | { blob: Blob; ext: string };
  const run = (label: string, make: () => Promise<Made> | Made, ext: string, name = file) => async (e: Event) => {
    const button = e.currentTarget as HTMLButtonElement;
    button.disabled = true; status.className = 'muted'; status.textContent = `${label} wordt gemaakt…`;
    await new Promise((r) => setTimeout(r, 30));
    try { const made = await make(), { blob, ext: kind } = made instanceof Blob ? { blob: made, ext } : made; download(blob, `${name}.${kind}`); status.textContent = `${label} gedownload (${nl(blob.size / 1e6, 1)} MB).`; } catch (err) { status.className = 'error'; status.textContent = message(err); }
    button.disabled = false;
  };
  /** Export gebeurt altijd vanuit het gesloten model, niet vanuit losse platen. */
  const closed = <T>(make: () => Promise<T>) => async () => {
    const explode = app.settings.explode;
    if (explode) { app.settings.explode = 0; app.paint(); }
    try { return await make(); } finally { if (explode) { app.settings.explode = explode; app.paint(); } }
  };
  const content = app.viewer.content;
  const footprints = () => [...app.models.filter((m) => m.object.visible).map((m) => ({ name: m.name, ring: m.footprint(), base: app.modelBase(m) })), ...app.design.volumes(app.design.data.active).map((q) => ({ name: q.name, ring: app.design.ring(q), base: app.design.base(q) }))];
  const card = (title: string, text: string, ...buttons: HTMLElement[]) => h('section', { class: 'card' }, h('h3', {}, title), h('p', {}, text), h('div', { class: 'buttons' }, buttons));
  const button = (t: string, f: (e: Event) => void) => h('button', { onclick: f }, t);
  const ratio = () => Number(state.ratio);
  const note = h('p', { class: 'muted' });
  const updateNote = () => {
    const mm = (app.settings.size * 1000) / ratio();
    const step = (Number(state.thickness) * ratio()) / 1000 / app.settings.exaggeration;
    note.textContent = `Model van ${nl(mm / 10, 1)} bij ${nl(mm / 10, 1)} cm. Laserplaten: stap van ${nl(step, 2)} m, ${Math.max(1, Math.ceil((app.hf.max - app.hf.min) / step))} platen.`;
  };
  updateNote();
  const layers = exportable(app), missing = app.layers.length - layers.length;
  const both = (list: LayerState[], label: string, name: string, small = false) => [
    h('button', { 'aria-label': small ? `${label} als DXF` : null, onclick: run(`${label}, DXF`, () => layersDxf(app, list, state.crs), 'dxf', name) }, 'DXF'),
    h('button', { 'aria-label': small ? `${label} als pdf` : null, onclick: run(`${label}, pdf`, () => layersPdf(app, list, state), 'pdf', name) }, 'PDF')];
  const layerPart = h('section', { class: 'perlayer', tabindex: -1 }, h('h3', {}, 'Kaartlagen apart'),
    ...(layers.length ? [
      h('ul', { class: 'candidates' }, layers.map((l) => h('li', { class: l === focus ? 'active' : '' }, h('div', {}, h('strong', {}, l.config.title), h('small', {}, isImage(l) ? 'Kaartbeeld' : `Lijnen en vlakken, ${l.features!.length} objecten`)), h('div', { class: 'buttons' }, both([l], l.config.title, fileName(l.config.title), true))))),
      layers.length > 1 ? h('div', { class: 'row' }, h('span', {}, `Alle ${layers.length} lagen: DXF per laag in een zip, pdf met een blad per laag`), h('div', { class: 'buttons' }, both(layers, 'Alle lagen', `${file}-lagen`, true))) : '',
      h('div', { class: 'grid3' }, select('Papier pdf', state.paper, [['A4', 'A4'], ['A3', 'A3']], (v) => { state.paper = v as Paper; })),
      toggle('Gebouwen en wegen als ondergrond in de pdf', state.context, (v) => { state.context = v; }),
      h('p', { class: 'muted' }, 'Een kaartbeeld (WMS, WMTS, XYZ) bevat geen lijnen. De DXF verwijst dan naar het beeld ernaast in de zip: pak beide uit in dezelfde map. Voor echte lijnen voeg je dezelfde dataset toe als WFS of OGC API.'),
    ] : [h('p', { class: 'muted' }, 'Voeg onder Context een dienst of kaartbestand toe. Elke laag is hier dan apart te downloaden als DXF of pdf.')]),
    missing > 0 ? h('p', { class: 'muted' }, `${missing === 1 ? 'Eén laag is' : `${missing} lagen zijn`} nog niet geladen en ${missing === 1 ? 'staat' : 'staan'} hier niet bij.`) : '');
  dialog('Downloaden', [
    h('div', { class: 'cards' },
      card('3D-model', 'Terrein met kaartbeeld, gebouwen, bomen, eigen modellen en de volumes van de getoonde variant.',
        button('GLB', run('GLB', closed(() => toGlb(content)), 'glb')), button('OBJ', run('OBJ', closed(async () => toObj(content)), 'obj'))),
      card('Tekening', 'Hoogtelijnen, gebouwen en wegen in benoemde lagen, op echte coördinaten.',
        button('DXF', run('DXF', () => new Blob([toDxf({ frame: app.frame, crs: state.crs, contours: app.contours, buildings: app.buildingBases(), footprints: footprints() })], { type: 'application/dxf' }), 'dxf')),
        button('SVG', run('SVG', () => new Blob([toSvg(app)], { type: 'image/svg+xml' }), 'svg'))),
      card('GIS', 'Hoogteraster in Web Mercator en gebouwen met hoogte.',
        button('GeoTIFF', run('GeoTIFF', () => toGeoTiff(app), 'tif')), button('GeoJSON', run('GeoJSON', () => new Blob([toGeoJson(app)], { type: 'application/geo+json' }), 'geojson'))),
      card('Beeld', 'Het huidige zicht, op dubbele schermresolutie.', button('PNG', run('PNG', () => app.snapshot(2), 'png'))),
      card('Maquette', 'Voor 3D-printen of lasersnijden, op de schaal hieronder.',
        button('STL', run('STL', closed(() => toStl(content, ratio())), 'stl')),
        button('Laser-SVG', run('Laser-SVG', () => { const r = slicePlates(app.hf, ratio(), Number(state.thickness), app.settings.exaggeration); if (r.plates.length < 2) toast('Het reliëf is kleiner dan één plaatdikte. Verhoog de overdrijving of kies dunner materiaal.'); return new Blob([laserSvg(r)], { type: 'image/svg+xml' }); }, 'laser.svg')))),
    h('div', { class: 'grid3' },
      select('Schaal maquette', state.ratio, ['250', '500', '1000', '2000', '2500', '5000', '10000'].map((v) => [v, `1:${nl(Number(v))}`]), (v) => { state.ratio = v; updateNote(); }),
      select('Plaatdikte', state.thickness, ['1', '2', '3', '4', '5', '6', '10'].map((v) => [v, `${v} mm`]), (v) => { state.thickness = v; updateNote(); }),
      select('Coördinaten DXF', state.crs, [['EPSG:31370', 'Lambert 72'], ['EPSG:3812', 'Lambert 2008']], (v) => { state.crs = v; })),
    note, layerPart, status,
  ], true);
  if (focus) { layerPart.scrollIntoView({ block: 'start' }); layerPart.focus({ preventScroll: true }); }
}
