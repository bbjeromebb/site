import type { App } from '../app';
import { TODAY, type Side } from '../time/travel';
import { h, slider, toggle } from './dom';

const button = (label: string, onclick: () => void, cls = '') => h('button', { class: cls, onclick }, label);

export function timePanel(app: App): (Node | false)[] {
  const t = app.era, s = t.settings;
  if (!t.available) return [h('p', { class: 'muted' }, 'De tijdreis gebruikt Vlaamse kaarten en luchtfoto\'s en werkt enkel voor een gebied in Vlaanderen.')];
  if (!s.on) return [
    h('p', { class: 'muted' }, 'Legt historische kaarten en luchtfoto\'s op het reliëf. Vergelijk twee periodes met een schuiflijn.'),
    button('Tijdreis starten', () => void t.start(), 'primary'),
  ];
  const repaint = () => { app.paint(); app.save(); app.refresh(); };
  return [
    toggle('Twee periodes vergelijken', s.compare, (v) => t.setCompare(v), 'Versleep de lijn in het model'),
    toggle('Gebouwen en bomen van vandaag', s.buildings, (v) => { s.buildings = v; repaint(); }, 'Je eigen gebouwen blijven altijd staan'),
    toggle('Kaartlagen en hoogtelijnen erboven', s.layers, (v) => { s.layers = v; repaint(); }),
    slider({ label: 'Dekking', value: s.opacity, min: 0.1, max: 1, step: 0.05, format: (v) => `${Math.round(v * 100)}%`, commit: (v) => { s.opacity = v; repaint(); } }),
    h('p', { class: 'muted' }, 'Het reliëf is dat van vandaag. Historische kaarten zijn achteraf op de huidige kaart ingepast, dus de ligging kan merkbaar afwijken. Meet er niet op.'),
    button('Tijdreis stoppen', () => t.stop(), 'quiet'),
  ];
}

/** Tijdlijn onderaan het model, met een rij per kant. */
export function timeBar(app: App): Node[] {
  const t = app.era;
  if (!t.stops) return [h('p', { class: 'muted', role: 'status' }, 'Kaarten voor dit gebied zoeken…')];
  const { stops } = t, last = stops.length;
  const name = (i: number) => stops[i]?.title ?? TODAY;
  const row = (side: Side): HTMLElement => {
    const i = t.index(side), st = t.state(side), label = t.settings.compare ? (side === 'left' ? 'Links' : 'Rechts') : 'Periode';
    const note = st.error ? `Niet geladen: ${st.error}` : st.loading ? 'laden…' : [st.shown?.period.note, st.shown && st.shown.cover < 0.98 && `Dekt ${Math.round(st.shown.cover * 100)}% van het gebied.`].filter(Boolean).join(' ');
    const title = h('strong', {}, name(i)), small = h('small', { class: st.error ? 'error' : '', role: 'status' }, note);
    let wait = 0;
    const range: HTMLInputElement = h('input', {
      type: 'range', min: 0, max: last, step: 1, value: i, 'aria-label': `${label}, tijdlijn`, 'aria-valuetext': name(i),
      oninput: () => { const v = Number(range.value); title.textContent = name(v); small.textContent = ''; range.setAttribute('aria-valuetext', name(v)); t.pause(); clearTimeout(wait); wait = window.setTimeout(() => void t.go(side, v), 250); },
      onchange: () => { clearTimeout(wait); void t.go(side, Number(range.value)); },
    });
    const step = (d: number) => h('button', { 'aria-label': `${label}: ${d < 0 ? 'vorige' : 'volgende'} periode`, disabled: i + d < 0 || i + d > last, onclick: () => { t.pause(); void t.go(side, i + d); } }, d < 0 ? '‹' : '›');
    return h('div', { class: 'period' }, h('div', { class: 'when' }, t.settings.compare && h('span', {}, label), title, small),
      h('div', { class: 'track' }, step(-1), h('div', { class: 'grow' }, range, h('div', { class: 'ends' }, h('span', {}, stops[0]?.label), h('span', {}, 'vandaag'))), step(1),
        st.error ? h('button', { onclick: () => void t.show(side) }, 'Opnieuw') : side === 'left' && h('button', { 'aria-pressed': String(t.playing), onclick: () => t.play() }, t.playing ? 'Pauze' : 'Speel af')));
  };
  return [row('left'), ...(t.settings.compare ? [row('right')] : [])];
}

/** Schuiflijn over het model, met aan elke kant de naam van de periode of variant. */
export function swipe(app: App): { el: HTMLElement; update: () => void } {
  const left = h('span', { class: 'tag left-tag' }), right = h('span', { class: 'tag right-tag' });
  const grip = h('button', { class: 'grip', role: 'slider', 'aria-valuemin': 0, 'aria-valuemax': 100 }, '⇔');
  const line = h('div', { class: 'swipe' }, left, right, grip);
  const el = h('div', { class: 'swipes', hidden: true }, line);
  const set = (v: number) => {
    const split = Math.min(0.98, Math.max(0.02, v));
    app.settings.era.split = split; app.viewer.split = split; app.viewer.invalidate();
    line.style.left = `${split * 100}%`; grip.setAttribute('aria-valuenow', String(Math.round(split * 100)));
  };
  grip.addEventListener('pointerdown', (e) => { grip.setPointerCapture(e.pointerId); });
  grip.addEventListener('pointermove', (e) => { if (grip.hasPointerCapture(e.pointerId)) { const r = el.getBoundingClientRect(); set((e.clientX - r.left) / r.width); } });
  grip.addEventListener('pointerup', () => app.save());
  grip.addEventListener('keydown', (e) => { const d = { ArrowLeft: -0.02, ArrowRight: 0.02, PageDown: -0.1, PageUp: 0.1 }[e.key]; if (d) { e.preventDefault(); e.stopPropagation(); set(app.settings.era.split + d); app.save(); } });
  return { el, update: () => {
    left.textContent = app.caption('left'); right.textContent = app.caption('right');
    el.hidden = !left.textContent || !app.ready;
    el.classList.toggle('single', !app.comparing);
    grip.setAttribute('aria-label', `Schuiflijn tussen twee ${app.design.comparing ? 'varianten' : 'periodes'}`);
    if (app.comparing) set(app.settings.era.split); else line.style.left = '0';
  } };
}
