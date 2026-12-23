import type { App } from '../app';
import { message } from '../app';
import { deleteSet, hasSecret, loadLibrary, saveSet, setLink, type Area, type LayerSet } from '../services/sets';
import type { LayerConfig } from '../services/types';
import { dialog, h, toast } from './dom';

const count = (n: number) => `${n} ${n === 1 ? 'laag' : 'lagen'}`;
const hosts = (layers: LayerConfig[]) => [...new Set(layers.map((l) => new URL(l.url.replace(/[{}]/g, '')).host))].join(', ');

export function openSets(app: App): void {
  let withArea = true;
  const current = () => app.layers.filter((l) => l.config.kind !== 'file').map((l) => l.config);
  const files = app.layers.length - current().length;
  const list = h('ul', { class: 'candidates sets' });
  const shared = h('div', { class: 'result' });
  const name = h('input', { type: 'text', maxlength: 80, required: true, placeholder: 'Naam van de set', 'aria-label': 'Naam van de set' });
  const save = h('button', { class: 'primary', type: 'submit' }, 'Bewaren');
  const label = () => { save.textContent = loadLibrary().sets.some((s) => s.name.toLowerCase() === name.value.trim().toLowerCase()) ? 'Overschrijven' : 'Bewaren'; };
  name.addEventListener('input', label);

  const share = async (set: LayerSet) => {
    try {
      const area: Area | undefined = withArea ? (app.ready ? app.frame : app.settings) : undefined;
      const link = await setLink(location.href, set, area);
      const field = h('input', { type: 'text', readonly: true, value: link, 'aria-label': 'Link naar de laagset', onfocus: () => field.select() });
      const copied = await navigator.clipboard.writeText(link).then(() => true, () => false);
      shared.replaceChildren(h('h3', {}, `Link naar ${set.name}`), field,
        h('p', { class: 'muted', role: 'status' }, copied ? 'De link staat op je klembord.' : 'Kopieer de link hierboven.'),
        hasSecret(set.layers) ? h('p', { class: 'error' }, 'Let op: een adres in deze set lijkt een sleutel of wachtwoord te bevatten. Wie de link heeft, kan die lezen.') : '',
        link.length > 2000 ? h('p', { class: 'muted' }, `De link telt ${link.length} tekens. Sommige mailprogramma's kappen lange links af.`) : '');
      shared.scrollIntoView({ block: 'nearest' });
    } catch (e) { toast(message(e), 'error'); }
  };
  const render = () => {
    const { sets } = loadLibrary();
    list.replaceChildren(...sets.map((s) => {
      let sure = false;
      const remove = h('button', { 'aria-label': `${s.name} verwijderen`, onclick: () => {
        if (!sure) { sure = true; remove.textContent = 'Zeker?'; return; }
        try { deleteSet(s.name); render(); label(); } catch (e) { toast(message(e), 'error'); }
      } }, 'Verwijderen');
      return h('li', {}, h('div', {}, h('strong', {}, s.name), h('small', {}, `${count(s.layers.length)}: ${s.layers.map((l) => l.title).join(', ')}`)),
        h('div', { class: 'buttons' },
          h('button', { class: 'primary', onclick: () => { d.close(); void app.useLayers(s.layers, true); told(app, s, true); } }, 'Openen'),
          h('button', { onclick: () => { d.close(); void app.useLayers(s.layers, false); told(app, s, false); } }, 'Toevoegen'),
          h('button', { onclick: () => void share(s) }, 'Link kopiëren'), remove));
    }));
    if (!sets.length) list.append(h('li', { class: 'muted' }, 'Je hebt nog geen laagsets bewaard.'));
  };
  const now = current();
  const d = dialog('Laagsets', [
    h('p', { class: 'muted' }, 'Een laagset onthoudt welke kaartlagen je gebruikt, met hun volgorde, dekking en stijl. "Openen" vervangt de huidige kaartlagen, "Toevoegen" legt de set erbovenop.'),
    list,
    h('h3', {}, 'Huidige kaartlagen'),
    now.length
      ? h('form', { class: 'connect', onsubmit: (e: Event) => {
        e.preventDefault();
        try { if (!name.value.trim()) return; saveSet({ name: name.value.trim(), layers: current() }); toast(`${name.value.trim()} bewaard.`); render(); label(); } catch (err) { toast(message(err), 'error'); }
      } }, name, save, h('button', { type: 'button', onclick: () => void share({ name: name.value.trim() || 'Gedeelde kaartlagen', layers: current() }) }, 'Link kopiëren'))
      : h('p', { class: 'muted' }, 'Voeg eerst een kaartlaag toe. Daarna kun je de combinatie hier bewaren of delen.'),
    files > 0 && h('p', { class: 'muted' }, `${files === 1 ? 'Eén opgeladen bestand gaat' : `${files} opgeladen bestanden gaan`} niet mee. Gebruik daarvoor "Project bewaren".`),
    h('label', { class: 'row toggle' }, h('span', {}, 'Gebied meegeven in de link', h('small', {}, 'De ontvanger ziet dan meteen dezelfde plek')), h('input', { type: 'checkbox', checked: withArea, onchange: (e: Event) => { withArea = (e.target as HTMLInputElement).checked; shared.replaceChildren(); } })),
    shared,
    h('p', { class: 'muted' }, 'Sets en je eigen lijst staan enkel in deze browser. Een link werkt ook als reservekopie.'),
  ], true);
  render();
}

function told(app: App, set: LayerSet, replaced: boolean): void {
  toast(`${set.name} ${replaced ? 'geopend' : 'toegevoegd'}, ${count(set.layers.length)}.${app.ready ? '' : ' De kaart verschijnt zodra het 3D-model gemaakt is.'}`);
}

/** Toont eerst wat er in de link zit; pas na een klik vraagt de app iets aan de diensten. */
export function openShared(app: App, set: LayerSet, area: Area | null, show: () => void): void {
  const existing = app.layers.some((l) => l.config.kind !== 'file');
  const use = (replace: boolean) => {
    d.close();
    if (area) Object.assign(app.settings, { lat: area.lat, lon: area.lon, size: area.size });
    void app.useLayers(set.layers, replace, Boolean(area));
    if (area) show(); else told(app, set, replace);
  };
  const keep = h('input', { type: 'checkbox' });
  const d = dialog('Gedeelde laagset', [
    h('p', {}, h('strong', {}, set.name)),
    h('ul', { class: 'candidates' }, set.layers.map((l) => h('li', {}, h('div', {}, h('strong', {}, l.title), h('small', {}, l.kind.toUpperCase()))))),
    h('p', { class: 'muted' }, `De app haalt deze lagen op bij: ${hosts(set.layers)}. Open de set enkel als je de afzender vertrouwt.`),
    h('label', { class: 'row toggle' }, h('span', {}, 'Bewaar deze set ook in mijn laagsets'), keep),
    h('div', { class: 'buttons' },
      h('button', { class: 'primary', onclick: () => { store(); use(true); } }, existing ? 'Openen en mijn lagen vervangen' : 'Openen'),
      existing && h('button', { onclick: () => { store(); use(false); } }, 'Toevoegen aan mijn lagen'),
      h('button', { class: 'quiet', onclick: () => d.close() }, 'Annuleren')),
  ]);
  const store = () => {
    if (!keep.checked) return;
    // Een gelijknamige eigen set niet ongevraagd overschrijven.
    const taken = new Set(loadLibrary().sets.map((s) => s.name.toLowerCase()));
    let name = set.name;
    for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${set.name} (${i})`;
    try { saveSet({ ...set, name }); } catch (e) { toast(message(e), 'error'); }
  };
}
