import type { App } from '../app';
import { download } from '../export/export';
import type { Report } from '../screening/screening';
import type { Result, Row } from '../screening/run';
import { themeLayer } from '../screening/themes';
import { h, nl, toast } from './dom';

const MAX_ROWS = 25;
export const formatArea = (m2: number): string => (m2 >= 1e4 ? `${nl(m2 / 1e4, 2)} ha` : `${nl(m2)} m²`);
export const formatShare = (v: number): string => (v >= 0.9995 ? '100%' : v < 0.001 ? '< 0,1%' : `${nl(v * 100, 1)}%`);
const SCOPE = { all: 'Volledig terreinmodel', parcels: 'Kadastrale percelen', draw: 'Getekend gebied', feature: 'Vlak uit een kaartlaag' };
export const DISCLAIMER = 'Louter informatief, zonder juridische waarde. Vraag voor een vergunning of plan altijd de officiële stukken op bij de gemeente of de bevoegde overheid. Een laag zonder resultaat betekent dat de bron hier niets toont, niet dat er zeker niets geldt. Plannen in opmaak staan mee in de lijst, met hun fase.';

/** CSV voor Excel in het Nederlands. Tekst uit diensten mag nooit als formule starten. */
export function toCsv(r: Report): string {
  const cell = (v: string | number) => { const t = typeof v === 'number' ? v.toFixed(2).replace('.', ',') : /^[=+\-@\t\r]/.test(v) ? `'${v}` : v; return `"${t.replace(/"/g, '""')}"`; };
  const status = { found: 'aanwezig', none: 'niets gevonden', error: 'niet opgehaald', skipped: 'overgeslagen' };
  const lines: (string | number)[][] = [['Thema', 'Laag', 'Status', 'Zone of object', 'Fase', 'Oppervlakte (m²)', 'Aandeel (%)', 'Aantal vlakken', 'Datum', 'Koppeling', 'Bron']];
  for (const x of r.results) {
    const head = [x.theme.group, x.theme.title, status[x.status]];
    if (!x.rows.length) lines.push([...head, x.message ?? '', '', '', '', '', '', '', x.theme.source.owner]);
    for (const row of x.rows) lines.push([...head, row.label, row.phase, row.area, row.share * 100, String(row.count), row.date, row.link ?? '', x.theme.source.owner]);
  }
  return `\ufeff${lines.map((l) => l.map(cell).join(';')).join('\r\n')}\r\n`;
}

function table(x: Result, action?: HTMLElement | false): HTMLElement {
  const row = (r: Row) => h('tr', {}, h('td', {}, r.link ? h('a', { href: r.link, target: '_blank', rel: 'noopener noreferrer' }, r.label) : r.label, Boolean(r.phase) && h('small', { class: /opmaak|natraject|opgeheven|verstreken/.test(r.phase) ? 'open' : '' }, r.phase), r.count > 1 && h('small', {}, `${nl(r.count)} vlakken`)), h('td', {}, r.date), h('td', { class: 'num' }, formatArea(r.area)), h('td', { class: 'num' }, formatShare(r.share)));
  const rest = x.rows.slice(MAX_ROWS);
  return h('section', { class: 'theme' },
    h('div', { class: 'row' }, h('h4', {}, x.theme.title), action),
    h('table', {}, h('thead', {}, h('tr', {}, ['Zone of object', 'Datum', 'Oppervlakte', 'Aandeel'].map((t, i) => h('th', { class: i > 1 ? 'num' : '', scope: 'col' }, t)))), h('tbody', {}, x.rows.slice(0, MAX_ROWS).map(row))),
    rest.length > 0 && h('p', { class: 'note' }, `En nog ${nl(rest.length)} andere. De CSV bevat de volledige lijst.`),
    h('p', { class: 'note' }, `Bron: ${x.theme.source.owner}.${x.theme.note ? ` ${x.theme.note}` : ''}`));
}

export function reportBody(r: Report, action: (x: Result) => HTMLElement | false = () => false): HTMLElement {
  const groups = [...new Set(r.results.map((x) => x.theme.group))];
  const list = (status: Result['status']) => r.results.filter((x) => x.status === status);
  const facts: [string, string][] = [
    ['Gebied', SCOPE[r.scope]], ['Oppervlakte', formatArea(r.area)], ['Midden, Lambert 72', `${nl(r.centre[0])} / ${nl(r.centre[1])}`],
    ['Hoogte', `${nl(r.terrain.min, 1)} tot ${nl(r.terrain.max, 1)} m, gemiddeld ${nl(r.terrain.mean, 1)} m`], ['Gemiddelde helling', `${nl(r.terrain.slope, 1)}°`], ['Geraadpleegd op', r.date.toLocaleString('nl-BE', { dateStyle: 'long', timeStyle: 'short' })],
  ];
  if (r.scope !== 'all' && r.scope !== 'draw') facts.splice(1, 0, [r.scope === 'parcels' ? 'Percelen' : 'Vlakken', r.labels.join(', ')]);
  return h('div', { class: 'report' },
    h('p', { class: 'disclaimer' }, DISCLAIMER),
    h('dl', { class: 'facts' }, facts.flatMap(([a, b]) => [h('dt', {}, a), h('dd', {}, b)])),
    list('error').length > 0 && h('section', { class: 'failed' }, h('h3', {}, 'Niet opgehaald'), h('p', {}, 'Over deze lagen doet het rapport geen uitspraak.'), h('ul', {}, list('error').map((x) => h('li', {}, `${x.theme.title}: ${x.message ?? ''}`)))),
    groups.map((g) => {
      const found = r.results.filter((x) => x.theme.group === g && x.status === 'found');
      const none = r.results.filter((x) => x.theme.group === g && x.status === 'none');
      return (found.length > 0 || none.length > 0) && h('section', { class: 'group' }, h('h3', {}, g), found.map((x) => table(x, action(x))), none.length > 0 && h('p', { class: 'none' }, `Niets gevonden voor: ${none.map((x) => x.theme.title).join('; ')}.`));
    }),
    list('skipped').length > 0 && h('p', { class: 'none' }, `Overgeslagen: ${list('skipped').map((x) => `${x.theme.title} (${(x.message ?? '').replace(/\.$/, '').toLowerCase()})`).join('; ')}.`));
}

const STYLE = 'body{font:14px/1.5 system-ui,sans-serif;color:#1c2321;max-width:860px;margin:32px auto;padding:0 20px}h1{font-size:26px;margin:0 0 12px}h3{font-size:18px;margin:28px 0 6px;border-bottom:1px solid #c9cec9;padding-bottom:4px}h4{font-size:14px;margin:16px 0 4px}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:4px 8px 4px 0;border-bottom:1px solid #e2e5e1;vertical-align:top;overflow-wrap:anywhere}th{font-weight:600;color:#56605c}td:first-child{width:56%}.num{text-align:right;white-space:nowrap}small{display:block;color:#56605c}small.open{color:#8a5300;font-weight:600}.note,.none{color:#56605c;font-size:12.5px;margin:4px 0}.disclaimer,.failed{border:1px solid #b9862a;padding:8px 12px}.failed{border-color:#b3412a}.failed h3{border:0;margin:0}dl{display:grid;grid-template-columns:max-content 1fr;gap:3px 18px}dt{color:#56605c}dd{margin:0}img{width:100%;margin:12px 0}a{color:#17588a}tr,h4{break-inside:avoid;break-after:auto}h3,h4{break-after:avoid}';

/** Zelfstandig document. De inhoud komt uit elementen met tekstknopen, dus tekst uit diensten blijft tekst. */
export function reportHtml(r: Report, image?: string): string {
  const body = h('div', {}, h('h1', {}, 'Ruimtelijke doorlichting'), image && h('img', { src: image, alt: 'Zicht op het terreinmodel' }), reportBody(r));
  return `<!doctype html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Ruimtelijke doorlichting</title><style>${STYLE}</style></head><body>${body.innerHTML}</body></html>`;
}

const dataUrl = (b: Blob) => new Promise<string>((resolve, reject) => { const f = new FileReader(); f.onload = () => resolve(f.result as string); f.onerror = () => reject(f.error); f.readAsDataURL(b); });

let cached: { key: unknown[]; nodes: Node[] } | null = null;
/** Rapport voor het paneel. Een lange tabel wordt enkel opnieuw opgebouwd als het rapport of de lagen wijzigen. */
export function studyReport(app: App): Node[] {
  const r = app.screening.report;
  if (!r) return [];
  const key = [r, ...app.layers.map((l) => `${l.config.url}|${l.config.name}`)];
  if (cached && cached.key.length === key.length && cached.key.every((k, i) => k === key[i])) return cached.nodes;
  const file = `doorlichting-${app.frame.lat.toFixed(4)}-${app.frame.lon.toFixed(4)}`;
  const html = async () => reportHtml(r, await app.snapshot(1).then(dataUrl).catch(() => undefined));
  const add = (x: Result) => {
    const layer = themeLayer(x.theme);
    if (!layer) return false;
    const present = app.layers.some((l) => l.config.url === layer.config.url && l.config.name === layer.config.name);
    return h('button', { class: 'quiet', disabled: present, onclick: () => void app.addLayer(layer) }, present ? 'Staat op het model' : 'Toon op het model');
  };
  const print = async () => {
    const frame = h('iframe', { class: 'print', title: 'Afdruk', 'aria-hidden': 'true' });
    frame.addEventListener('load', () => { frame.contentWindow!.addEventListener('afterprint', () => frame.remove()); frame.contentWindow!.print(); }, { once: true });
    frame.srcdoc = await html();
    document.body.append(frame);
  };
  const again = h('button', { onclick: () => { again.disabled = true; again.textContent = 'Bezig…'; void app.screening.retry(); } }, 'Mislukte lagen opnieuw proberen');
  const nodes = [
    h('div', { class: 'buttons' },
      h('button', { class: 'primary', onclick: () => void print() }, 'Afdrukken of PDF'),
      h('button', { onclick: async () => { download(new Blob([await html()], { type: 'text/html' }), `${file}.html`); toast('Rapport gedownload.'); } }, 'Rapport (HTML)'),
      h('button', { onclick: () => download(new Blob([toCsv(r)], { type: 'text/csv' }), `${file}.csv`) }, 'Tabel (CSV)'), r.results.some((x) => x.status === 'error') && again),
    reportBody(r, add)];
  cached = { key, nodes };
  return nodes;
}
