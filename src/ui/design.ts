import { isTree } from '../scene/trees';
import type { App } from '../app';
import type { Measure, Variant, ViewPoint, Zone } from '../design/data';
import { Design, type ToolKind } from '../design/design';
import { ROOFS, type Hold, type Roof, type Volume } from '../design/volume';
import { dialog, h, nl, numberField, select, textField, toggle } from './dom';

type Part = Node | false;
const button = (label: string, onclick: () => void, cls = '', disabled = false) => h('button', { class: cls, onclick, disabled }, label);
const icon = (sign: string, label: string, onclick: () => void, disabled = false) => h('button', { class: 'icon', title: label, 'aria-label': label, onclick, disabled }, sign);
const tool = (app: App, kind: ToolKind, label: string) => h('button', { 'aria-pressed': String(app.design.tool?.kind === kind), onclick: () => app.design.start(kind) }, label);
const colour = (label: string, value: string, change: (v: string) => void) => h('label', { class: 'row' }, h('span', {}, label), h('input', { type: 'color', value, onchange: (e: Event) => change((e.target as HTMLInputElement).value) }));

const HINTS: Record<ToolKind, string> = {
  polygon: 'Klik de hoekpunten van het grondvlak aan. Klik op het eerste punt om te sluiten.', rectangle: 'Klik twee punten voor een gevel en een derde punt voor de diepte.',
  distance: 'Klik de punten van de lijn aan. Klik nogmaals op het laatste punt om te stoppen.', area: 'Klik de hoekpunten van het vlak aan. Klik op het eerste punt om te sluiten.', note: 'Klik op de plek van de notitie.',
  'zone-point': 'Klik op het punt waarrond de zone ligt.', 'zone-line': 'Klik de punten van de lijn aan. Klik nogmaals op het laatste punt om te stoppen.', 'zone-area': 'Klik de hoekpunten van het vlak aan. Klik op het eerste punt om te sluiten.', 'zone-feature': 'Klik op een gebouw of op een object uit een zichtbare vectorlaag.',
  cut: 'Klik het begin (A) en het einde (B) van de snede aan. A komt links in beeld.',
  copy: 'Klik waar de kopie moet komen. Klik opnieuw voor nog een kopie.',
};

/** Vraagt tekst in een dialoog; null als de gebruiker sluit zonder te bewaren. */
export function askText(title: string, value: string): Promise<string | null> {
  return new Promise((resolve) => {
    let result: string | null = null;
    const input = h('textarea', { rows: 3, maxlength: 300, 'aria-label': title }); input.value = value;
    const form = h('form', { class: 'ask', onsubmit: (e: Event) => { e.preventDefault(); result = input.value; d.close(); } }, input, h('div', { class: 'buttons' }, h('button', { type: 'submit', class: 'primary' }, 'Bewaren')));
    const d = dialog(title, form);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); } });
    d.addEventListener('close', () => resolve(result));
    input.focus();
  });
}

/** Verwijderen met verlies van werk vraagt een tweede klik. */
let doomed: unknown = null;
const remove = (app: App, item: unknown, label: string, action: () => void) => button(doomed === item ? 'Zeker? Klik nog eens' : label, () => { if (doomed === item) { doomed = null; action(); } else { doomed = item; app.refresh(); } }, 'danger');

// Varianten en volumes ---------------------------------------------------------

const elsewhere = 'Ligt buiten dit gebied';
export function volumesPanel(app: App): Part[] {
  const d = app.design, v = d.active, { variants } = d.data;
  const options = variants.map((x): [string, string] => [x.id, x.name]);
  const sum = (x: Variant) => d.volumes(x.id).map((q) => d.figures(q)).reduce((t, f) => ({ a: t.a + f.footprint, b: t.b + f.floor }), { a: 0, b: 0 });
  const total = v && sum(v);
  return [
    !variants.length && h('p', { class: 'muted' }, 'Teken een grondvlak op het terrein en kies bouwlagen en dakvorm. Elk volume hoort bij een variant, zodat je varianten naast elkaar kan zetten.'),
    variants.length > 0 && select('Toestand in het model', d.data.active, [['', 'Bestaande toestand'], ...options], (id) => d.setActive(id)),
    h('div', { class: 'buttons' }, tool(app, 'rectangle', 'Rechthoek tekenen'), tool(app, 'polygon', 'Vrije vorm tekenen')),
    Boolean(v?.volumes.length) && h('ul', { class: 'list' }, v!.volumes.map((q) => h('li', { class: d.selected === q ? 'active' : '' },
      h('button', { class: 'link', disabled: !d.inside(q), onclick: () => d.select(q) }, q.name, h('small', {}, d.inside(q) ? Design.describe(q) : elsewhere)), h('button', { class: 'icon', title: 'Kopiëren en plaatsen', 'aria-label': `${q.name} kopiëren`, 'aria-pressed': String(d.tool?.source === q), disabled: !d.inside(q), onclick: () => d.startCopy(q) }, '⧉'), icon('✕', `${q.name} verwijderen`, () => d.removeVolume(q))))),
    Boolean(total?.a) && h('p', { class: 'muted' }, `Samen ${nl(total!.a)} m² grondvlak en ${nl(total!.b)} m² vloer. Bruto, zonder zolder of kelder.`),
    ...[false, true].map((trees) => {
      const n = v?.removed.filter((id) => isTree(id) === trees).length ?? 0, [one, many] = trees ? ['gerooide boom', 'gerooide bomen'] : ['gesloopte gebouw', 'gesloopte gebouwen'];
      return n > 0 && button(`${n} ${n === 1 ? one : many} terugzetten`, () => d.restoreRemoved(trees), 'quiet');
    }),
    h('div', { class: 'buttons' }, button('Nieuwe variant', () => d.addVariant()), v ? button('Variant kopiëren', () => d.addVariant(v)) : ''),
    Boolean(v) && h('details', {}, h('summary', {}, `${v!.name} aanpassen`), h('div', { class: 'content tight' }, textField('Naam', v!.name, (t) => { v!.name = t; d.changed('list'); }), remove(app, v, 'Variant verwijderen', () => d.removeVariant(v!)))),
    variants.length > 0 && toggle('Vergelijken met een schuiflijn', d.comparing, (on) => d.setCompare(on), 'Versleep de lijn in het model'),
    d.comparing && select('Rechts van de lijn', d.data.other, ([['', 'Bestaande toestand'], ...options] as [string, string][]).filter(([id]) => id !== d.data.active), (id) => d.setOther(id)),
    variants.length > 0 && h('p', { class: 'muted' }, 'Volumes zijn een schets op basis van je eigen aannames. De app toetst ze niet aan voorschriften.'),
  ];
}

export function volumePanel(app: App): Node[] {
  const d = app.design, q = d.selected!, f = d.figures(q), set = (patch: Partial<Volume>) => d.update(q, patch);
  const whole = (v: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(v)));
  const round = (v: number) => Math.round(v * 100) / 100;
  const size = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
  return [
    h('div', { class: 'row head' }, h('h2', {}, q.name), icon('✕', 'Selectie sluiten', () => d.select(null))),
    h('p', { class: 'muted' }, `${d.owner(q)?.name} · schets`),
    h('dl', { class: 'facts' }, ([['Grondvlak', `${nl(f.footprint)} m²`], ['Omhullende', `${nl(f.length, 1)} × ${nl(f.width, 1)} m`], ['Totale hoogte', `${nl(f.height, 1)} m`], ['Bruto vloeroppervlakte', `${nl(f.floor)} m²`]] as const).flatMap(([a, b]) => [h('dt', {}, a), h('dd', {}, b)])),
    h('div', { class: 'grid2' },
      numberField('Bouwbreedte, m', round(f.front), 0.1, (v) => d.resize(q, { width: size(v, 1, 1000) }), 1), numberField('Bouwdiepte, m', round(f.depth), 0.1, (v) => d.resize(q, { depth: size(v, 1, 1000) }), 1)),
    select('Bij een andere breedte', d.hold, [['centre', 'Midden blijft liggen'], ['left', 'Linkerzijde blijft liggen'], ['right', 'Rechterzijde blijft liggen']], (v) => { d.hold = v as Hold; }),
    button('Andere voorgevel kiezen', () => set({ front: ((q.front ?? 0) + 1) % q.ring.length })),
    h('p', { class: 'muted' }, 'De voorgevel staat in het blauw en blijft op haar lijn. Links en rechts gezien vanaf de straat.'),
    h('div', { class: 'grid2' },
      numberField('Bouwlagen', q.floors, 1, (v) => set({ floors: whole(v, 1, 60) }), 1), numberField('Hoogte per laag, m', q.floorHeight, 0.1, (v) => set({ floorHeight: size(v, 2, 12) }), 2)),
    select('Dakvorm', q.roof, ROOFS, (v) => set({ roof: v as Roof })),
    q.roof !== 'flat' && numberField('Dakhoogte, m', q.roofHeight, 0.5, (v) => set({ roofHeight: size(v, 0.5, 40) }), 0.5),
    (q.roof === 'gable' || q.roof === 'shed') && button('Dak een kwartslag draaien', () => set({ turn: (q.turn + 1) % 4 })),
    numberField('Vrije hoogte eronder, m', q.base, 0.5, (v) => set({ base: size(v, 0, 60) }), 0),
    h('div', { class: 'buttons' }, button('Verschuiven', () => app.setGizmo('translate')), button('Draaien', () => app.setGizmo('rotate')), button('Kopiëren en plaatsen', () => d.startCopy(q))),
    toggle('Vervang bestaande gebouwen', q.replace, (v) => set({ replace: v }), 'Verbergt wat onder het volume staat'),
    colour('Kleur', q.color, (v) => set({ color: v })),
    textField('Naam', q.name, (v) => set({ name: v })),
    button('Verwijderen', () => d.removeVolume(q), 'danger'),
  ].filter((x): x is HTMLElement => Boolean(x));
}

// Afstandszones ----------------------------------------------------------------

export function zonesPanel(app: App): Part[] {
  const d = app.design, layers = app.layers.filter((l) => l.features?.length);
  return [
    h('p', { class: 'muted' }, 'Zone op vaste afstand rond een halte, school, weg of plangebied, met wat erin ligt.'),
    h('div', { class: 'buttons' }, tool(app, 'zone-point', 'Rond een punt'), tool(app, 'zone-feature', 'Rond een object'), tool(app, 'zone-line', 'Langs een lijn'), tool(app, 'zone-area', 'Rond een vlak')),
    layers.length > 0 && select('Rond alle objecten van een laag', '', [['', 'Kies een laag'], ...layers.map((l): [string, string] => [l.config.id, l.config.title])], (id) => { const l = layers.find((x) => x.config.id === id); if (l) d.zoneFromLayer(l); }),
    d.data.zones.length > 0 && h('ul', { class: 'layers' }, d.data.zones.map((z) => zoneCard(app, z))),
    d.data.zones.length > 0 && h('p', { class: 'muted' }, 'Afstand in vogelvlucht. Wie over straat gaat, legt meer af. Een gebouw telt mee zodra een deel ervan in de zone ligt.'),
  ];
}
function zoneCard(app: App, z: Zone): HTMLElement {
  const d = app.design, rows = app.ready ? d.counts(z) : [];
  return h('li', { class: 'layer' },
    h('div', { class: 'row' }, h('label', { class: 'name' }, h('input', { type: 'checkbox', checked: z.visible, onchange: (e: Event) => { z.visible = (e.target as HTMLInputElement).checked; d.changed(); } }), h('span', {}, z.name)),
      h('span', { class: 'actions' }, icon('✎', `${z.name} hernoemen`, () => void askText('Naam van de zone', z.name).then((t) => { if (t?.trim()) { z.name = t.trim(); d.changed(); } })), icon('✕', `${z.name} verwijderen`, () => d.removeZone(z)))),
    h('small', {}, z.source),
    h('div', { class: 'grid2' }, numberField('Afstand, m', z.radius, 50, (v) => { z.radius = Math.min(5000, Math.max(1, v)); d.changed(); }, 1), colour('Kleur', z.color, (v) => { z.color = v; d.changed(); })),
    z.visible && (rows.length ? h('dl', { class: 'facts' }, rows.flatMap((r) => [h('dt', {}, r.title), h('dd', {}, `${nl(r.inside)} van ${nl(r.total)}`), ...(r.footprint ? [h('dt', {}, 'Bebouwde oppervlakte'), h('dd', {}, `${nl(r.footprint)} m²`)] : [])])) : h('small', {}, 'Zet gebouwen aan of voeg een vectorlaag toe om te tellen.')),
    app.ready && d.spills(z) && h('small', { class: 'warn' }, 'De zone loopt buiten het model. Wat daar ligt, is niet geteld.'));
}

// Metingen ---------------------------------------------------------------------

export function measurePanel(app: App): Part[] {
  const d = app.design, { measures } = d.data;
  const name = (m: Measure) => m.text || (m.kind === 'distance' ? 'Afstand' : 'Oppervlakte');
  return [
    h('div', { class: 'buttons' }, tool(app, 'distance', 'Afstand'), tool(app, 'area', 'Oppervlakte'), tool(app, 'note', 'Notitie')),
    !measures.length && h('p', { class: 'muted' }, 'Klik op het terrein of op een gebouw. Van voet tot dakrand geeft de hoogte van een gebouw.'),
    measures.length > 0 && h('ul', { class: 'list' }, measures.map((m) => h('li', {}, h('button', { class: 'link', title: 'Tekst aanpassen', onclick: () => void d.editMeasure(m) }, name(m), h('small', {}, d.measured(m) ? d.result(m).join(' · ') : elsewhere)), icon('✕', `${name(m)} verwijderen`, () => d.removeMeasure(m))))),
    measures.length > 0 && toggle('Tonen in het model', d.data.showMeasures, (v) => { d.data.showMeasures = v; d.changed(); }),
    measures.length > 0 && h('p', { class: 'muted' }, 'Indicatief: de nauwkeurigheid volgt die van de kaartlaag en van je klik.'),
  ];
}

// Standpunten ------------------------------------------------------------------

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
export function viewsPanel(app: App): Part[] {
  const d = app.design, { views } = d.data;
  const reachable = views.filter((v) => d.reachable(v));
  return [
    !views.length && h('p', { class: 'muted' }, 'Bewaart de camerastand met datum, uur, snede en variant. Speel de reeks af als presentatie.'),
    button('Huidig zicht bewaren', () => d.addView(), 'add', !app.ready),
    views.length > 0 && h('ul', { class: 'list' }, views.map((v, i) => h('li', {},
      h('button', { class: 'link', disabled: !d.reachable(v), onclick: () => d.show(v, calm() ? 0 : 1.4) }, v.name, h('small', {}, d.reachable(v) ? when(app, v) : elsewhere)),
      icon('✎', `${v.name} hernoemen`, () => void askText('Naam van het standpunt', v.name).then((t) => { if (t?.trim()) { v.name = t.trim(); d.changed('list'); } })),
      icon('↑', `${v.name} eerder`, () => d.moveView(v, -1), i === 0), icon('↓', `${v.name} later`, () => d.moveView(v, 1), i === views.length - 1), icon('✕', `${v.name} verwijderen`, () => d.removeView(v))))),
    reachable.length > 0 && button('Presentatie starten', () => present(app), 'primary'),
  ];
}
const when = (app: App, v: ViewPoint) => {
  const m = Math.floor(v.time * 60), [, mm, dd] = v.date.split('-');
  return [`${dd}/${mm}, ${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`, v.compare === null ? v.variant && app.design.variant(v.variant)?.name : [v.variant, v.compare].map((id) => app.design.variant(id)?.name ?? 'Bestaande toestand').join(' naast ')].filter(Boolean).join(' · ');
};

const DWELL = 6000;
let stop: (() => void) | null = null;
export const presenting = () => stop !== null;
export const stopPresenting = () => stop?.();
/** Toont de standpunten schermvullend na elkaar. */
export function present(app: App): void {
  stop?.();
  const d = app.design, views = d.data.views.filter((v) => d.reachable(v));
  if (!views.length) return;
  d.cancel(); d.select(null); app.activate(null); app.selection = null; app.info = null; app.rebuildBuildings();
  let i = 0, playing = !calm(), timer = 0;
  const title = h('strong', { role: 'status' }), count = h('small', {}), play = button('', () => { playing = !playing; label(); schedule(); });
  const label = () => { play.textContent = playing ? 'Pauze' : 'Afspelen'; play.setAttribute('aria-pressed', String(playing)); };
  const schedule = () => { clearTimeout(timer); if (playing) timer = window.setTimeout(() => { if (i < views.length - 1) go(i + 1); else { playing = false; label(); } }, DWELL + 2200); };
  const go = (n: number) => { i = (n + views.length) % views.length; title.textContent = views[i].name; count.textContent = `${i + 1} van ${views.length}`; d.show(views[i], calm() ? 0 : 2.2); schedule(); };
  const bar = h('div', { class: 'show', role: 'group', 'aria-label': 'Presentatie' }, icon('‹', 'Vorig standpunt', () => go(i - 1)), h('span', { class: 'what' }, title, count), icon('›', 'Volgend standpunt', () => go(i + 1)), play, button('Sluiten', () => stop?.()));
  const keys = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).matches('.grip')) return;
    if (e.key === 'Escape') { e.stopImmediatePropagation(); stop?.(); } else if (e.key === 'ArrowRight' || e.key === 'PageDown') go(i + 1); else if (e.key === 'ArrowLeft' || e.key === 'PageUp') go(i - 1);
  };
  stop = () => { clearTimeout(timer); bar.remove(); removeEventListener('keydown', keys, true); document.body.classList.remove('presenting'); stop = null; app.refresh(); };
  addEventListener('keydown', keys, true);
  document.body.classList.add('presenting'); document.body.append(bar);
  label(); go(0); play.focus();
}

// Tekenhulp --------------------------------------------------------------------

/** Balk boven het model met uitleg, tussenmaten en knoppen tijdens het tekenen. */
export function drawBar(app: App): { el: HTMLElement; update: () => void } {
  const d = app.design, text = h('span'), live = h('output'), done = button('Klaar', () => void d.finish(), 'primary'), back = button('Stap terug', () => d.undo()), quit = button('Annuleren', () => d.cancel(), 'quiet');
  const el = h('div', { class: 'hint', hidden: true }, h('div', { class: 'grow' }, text, live), h('div', { class: 'buttons' }, done, back, quit));
  // Klikken op de balk mag geen punt in het model zetten.
  el.addEventListener('pointerdown', (e) => e.stopPropagation());
  d.onDraft = () => { live.textContent = d.draftText; };
  return { el, update: () => {
    const t = d.tool;
    el.hidden = !t;
    if (!t) return;
    text.textContent = t.source ? `${t.source.name}. ${HINTS[t.kind]}` : HINTS[t.kind]; live.textContent = d.draftText;
    done.hidden = !d.canFinish; back.hidden = !t.points.length; quit.textContent = t.source ? 'Stoppen' : 'Annuleren';
  } };
}
