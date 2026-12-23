type Child = Node | string | number | null | undefined | false | Child[];
type Props = Record<string, unknown>;

/** Bouwt een element. Tekst gaat altijd via tekstknopen, zodat inhoud van diensten nooit als HTML wordt uitgevoerd. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (k === 'value') (el as HTMLInputElement).value = String(v);
    else if (k === 'checked') (el as HTMLInputElement).checked = Boolean(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  const add = (c: Child): void => { if (Array.isArray(c)) c.forEach(add); else if (c !== null && c !== undefined && c !== false) el.append(typeof c === 'number' ? String(c) : c); };
  add(children);
  // Een select kent zijn waarde pas nadat de opties bestaan.
  if (tag === 'select' && props.value !== undefined) (el as HTMLSelectElement).value = String(props.value);
  return el;
}

export const nl = (v: number, digits = 0): string => v.toLocaleString('nl-BE', { maximumFractionDigits: digits, minimumFractionDigits: digits });

export function toggle(label: string, checked: boolean, change: (v: boolean) => void, hint?: string): HTMLElement {
  return h('label', { class: 'row toggle' }, h('span', {}, label, hint && h('small', {}, hint)),
    h('input', { type: 'checkbox', role: 'switch', checked, onchange: (e: Event) => change((e.target as HTMLInputElement).checked) }));
}

/** Schuif: `input` tijdens het slepen, `commit` bij loslaten. */
export function slider(o: { label: string; value: number; min: number; max: number; step: number; format: (v: number) => string; input?: (v: number) => void; commit?: (v: number) => void; id?: string }): HTMLElement {
  const out = h('output', {}, o.format(o.value));
  const el = h('input', {
    type: 'range', min: o.min, max: o.max, step: o.step, value: o.value, id: o.id, 'aria-label': o.label,
    oninput: (e: Event) => { const v = Number((e.target as HTMLInputElement).value); out.textContent = o.format(v); o.input?.(v); },
    onchange: (e: Event) => o.commit?.(Number((e.target as HTMLInputElement).value)),
  });
  return h('div', { class: 'slider' }, h('div', { class: 'row' }, h('span', {}, o.label), out), el);
}

export function select(label: string, value: string, options: [string, string][], change: (v: string) => void): HTMLElement {
  return h('label', { class: 'field' }, h('span', {}, label), h('select', { value, onchange: (e: Event) => change((e.target as HTMLSelectElement).value) }, options.map(([v, t]) => h('option', { value: v }, t))));
}

export function numberField(label: string, value: number, step: number, change: (v: number) => void, min?: number): HTMLElement {
  return h('label', { class: 'field' }, h('span', {}, label), h('input', {
    type: 'number', step, min, value: +value.toFixed(3),
    onchange: (e: Event) => { const v = Number((e.target as HTMLInputElement).value); if (Number.isFinite(v)) change(v); },
  }));
}

export function textField(label: string, value: string, change: (v: string) => void): HTMLElement {
  return h('label', { class: 'field' }, h('span', {}, label), h('input', { type: 'text', maxlength: 80, value, onchange: (e: Event) => { const v = (e.target as HTMLInputElement).value.trim(); if (v) change(v); } }));
}

export function dialog(title: string, body: Child, wide = false): HTMLDialogElement {
  const d = h('dialog', { class: wide ? 'wide' : '', 'aria-label': title },
    h('header', {}, h('h2', {}, title), h('button', { class: 'icon', 'aria-label': 'Sluiten', onclick: () => d.close() }, '✕')), h('div', { class: 'body' }, body));
  d.addEventListener('close', () => d.remove());
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
  document.body.append(d);
  d.showModal();
  return d;
}

export function toast(text: string, kind: 'info' | 'error' = 'info'): void {
  let box = document.querySelector('.toasts');
  if (!box) { box = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }); document.body.append(box); }
  const t = h('div', { class: `toast ${kind}` }, h('span', {}, text), h('button', { class: 'icon', 'aria-label': 'Melding sluiten', onclick: () => t.remove() }, '✕'));
  // Een open dialoog ligt boven de pagina: toon de melding dan binnen de dialoog.
  (document.querySelector('dialog[open]') ?? document.body).append(box);
  box.append(t);
  setTimeout(() => t.remove(), kind === 'error' ? 12000 : 7000);
}
