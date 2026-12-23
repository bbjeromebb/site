import type { App } from '../app';
import { message } from '../app';
import { download } from '../export/export';
import { unknownHosts, viewLink, type SharedView } from '../services/share';
import { dialog, h, toast, toggle } from './dom';

/** Venster met een link naar precies dit beeld. */
export function openShare(app: App): void {
  const { data } = app.design, state = { title: '', all: false };
  const more = data.variants.length > (data.compare ? 2 : 1) || data.views.length > 0 || data.zones.some((z) => !z.visible) || (data.variants.length > 0 && !data.active);
  const field = h('input', { type: 'text', readonly: true, 'aria-label': 'Link naar dit beeld', onfocus: () => field.select() });
  const status = h('p', { class: 'muted', role: 'status' }), notes = h('div', { class: 'result' });
  const copy = h('button', { class: 'primary', disabled: true, onclick: async () => {
    const ok = await navigator.clipboard.writeText(field.value).then(() => true, () => false);
    if (!ok) field.select();
    status.textContent = ok ? 'De link staat op je klembord.' : 'Kopieer de link hierboven met Ctrl+C.';
  } }, 'Link kopiëren');
  let turn = 0;
  const make = async () => {
    const mine = ++turn;
    try {
      const { link, missing, secret } = await viewLink(location.href, app, state.title, state.all);
      if (mine !== turn) return;
      field.value = link; copy.disabled = false; status.textContent = '';
      notes.replaceChildren(
        missing.length ? h('p', { class: 'warn' }, `Gaat niet mee: ${missing.join('; ')}. Gebruik daarvoor "Project bewaren" en stuur het bestand door.`) : '',
        secret ? h('p', { class: 'error' }, 'Let op: een kaartlaag heeft een sleutel of wachtwoord in haar adres. Wie de link heeft, kan die lezen.') : '',
        link.length > 2000 ? h('p', { class: 'muted' }, `De link telt ${link.length} tekens. Sommige programma's kappen lange adressen af: zet hem in een mail als hyperlink achter een woord.`) : '');
    } catch (e) { if (mine === turn) { field.value = ''; copy.disabled = true; status.textContent = message(e); } }
  };
  const title = h('input', { type: 'text', maxlength: 80, placeholder: 'Bijvoorbeeld: variant B vanaf het station', oninput: () => { state.title = title.value; void make(); } });
  dialog('Dit beeld delen', [
    h('p', { class: 'muted' }, 'Wie de link opent, ziet dezelfde plek vanuit dezelfde camera, met dezelfde lagen, stijl, zon, analyse, variant en metingen. De ontvanger kan daarna zelf rondkijken.'),
    h('label', { class: 'field' }, h('span', {}, 'Titel, niet verplicht'), title),
    more ? toggle('Alle varianten, zones en standpunten meegeven', state.all, (v) => { state.all = v; void make(); }, 'Anders gaat enkel mee wat nu zichtbaar is') : null,
    field, h('div', { class: 'buttons' }, copy, h('button', { onclick: async (e: Event) => { const b = e.currentTarget as HTMLButtonElement; b.disabled = true; try { download(await app.snapshot(2), 'beeld.png'); } catch (err) { toast(message(err), 'error'); } b.disabled = false; } }, 'Vast beeld als PNG')),
    status, notes,
    h('p', { class: 'muted' }, 'De gegevens zitten in de link zelf, ook namen en notities. Iedereen met de link kan ze lezen en je kan de link niet intrekken. Kaartlagen, gebouwen en groen komen bij het openen opnieuw van hun dienst: past die iets aan of antwoordt ze niet, dan wijkt het beeld af. Een vast beeld verandert niet.'),
  ]);
  void make();
}

/** Opent een gedeeld beeld. Bij onbekende kaartdiensten vraagt de app eerst toestemming. */
export function openSharedView(app: App, view: SharedView, show: () => void): void {
  const start = () => { show(); void app.openView(view); }, hosts = unknownHosts(view);
  if (!hosts.length) { start(); return; }
  const d = dialog('Gedeeld beeld', [
    view.title ? h('p', {}, h('strong', {}, view.title)) : null,
    h('p', {}, `Dit beeld haalt gegevens op bij ${hosts.join(', ')}. Open het enkel als je de afzender vertrouwt.`),
    h('div', { class: 'buttons' }, h('button', { class: 'primary', onclick: () => { d.close(); start(); } }, 'Openen'), h('button', { class: 'quiet', onclick: () => d.close() }, 'Annuleren')),
  ]);
}

/** Balk bij een gedeeld beeld, met de keuze tussen overnemen en terug naar het eigen werk. */
export function sharedBar(app: App): { el: HTMLElement; update: () => void; name: (title: string) => void } {
  const text = h('span', { class: 'grow' });
  let hidden = false;
  const keep = () => {
    const d = dialog('Beeld overnemen', [
      h('p', {}, 'Het gedeelde beeld vervangt dan de kaartlagen en het ontwerp die deze browser voor jou bewaart. Bewaar je eigen werk eerst als project als je het nog nodig hebt.'),
      h('div', { class: 'buttons' }, h('button', { class: 'primary', onclick: () => { d.close(); app.keepShared(); toast('Het beeld is nu je eigen werk in deze browser.'); } }, 'Overnemen'), h('button', { class: 'quiet', onclick: () => d.close() }, 'Annuleren')),
    ]);
  };
  const el = h('div', { class: 'guest', hidden: true, role: 'group', 'aria-label': 'Gedeeld beeld' }, text, h('div', { class: 'buttons' },
    h('button', { onclick: keep }, 'Overnemen'), h('button', { onclick: () => { history.replaceState(null, '', location.pathname + location.search); location.reload(); } }, 'Naar eigen werk'),
    h('button', { class: 'icon', 'aria-label': 'Melding sluiten', onclick: () => { hidden = true; el.hidden = true; } }, '✕')));
  el.addEventListener('pointerdown', (e) => e.stopPropagation());
  return { el, update: () => { el.hidden = !app.guest || hidden; }, name: (title) => { hidden = false; text.replaceChildren(title ? h('strong', {}, title) : 'Gedeeld beeld', h('small', {}, 'Je wijzigingen blijven enkel in dit venster.')); } };
}
