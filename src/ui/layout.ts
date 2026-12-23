/** Indeling van het scherm: welke groep links open staat en wat het rapport rechts toont. */
export type Group = 'context' | 'look' | 'design' | 'measure' | 'analysis' | 'era';
export type Side = 'selection' | 'area' | 'study';
export interface Layout { group: Group; left: boolean; right: boolean; side: Side }

/** Lijntekeningen op een raster van 24, zonder extra pictogrammenbibliotheek. */
export const GROUPS: { id: Group; label: string; title: string; icon: string }[] = [
  { id: 'context', label: 'Context', title: 'Context', icon: 'M12 3 3 8l9 5 9-5zM3 12.5l9 5 9-5M3 17l9 5 9-5' },
  { id: 'look', label: 'Weergave', title: 'Weergave', icon: 'M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8zM12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4' },
  { id: 'design', label: 'Ontwerp', title: 'Bouwvolumes en varianten', icon: 'M12 3 4 7.5v9L12 21l8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9' },
  { id: 'measure', label: 'Meten', title: 'Meten en presenteren', icon: 'M3 16 16 3l5 5L8 21zM7 12l2 2M10 9l3 3M13 6l2 2' },
  { id: 'analysis', label: 'Analyse', title: 'Analyse', icon: 'M10.5 4a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13zM15.5 15.5 21 21M8 9h5M8 12h3.5' },
  { id: 'era', label: 'Tijdreis', title: 'Tijdreis', icon: 'M12 7v5l3.5 2M4 5v4h4M4.3 9A8.5 8.5 0 1 1 3.5 13' },
];
export const REPORT_ICON = 'M6 3h9l4 4v14H6zM9 11h7M9 14.5h7M9 18h4';

export function icon(path: string): SVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: '22', height: '22', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  p.setAttribute('d', path); svg.append(p);
  return svg;
}

const STORE = 'terreinmodel.indeling.v1';
const narrow = typeof matchMedia === 'function' ? matchMedia('(max-width:900px)') : { matches: false };
export const isNarrow = (): boolean => narrow.matches;
/** Op een smal scherm delen het linkerpaneel en het rapport dezelfde plek. */
export const defaultLayout = (small = isNarrow()): Layout => ({ group: 'context', left: true, right: !small, side: 'area' });

export function readLayout(raw: unknown, small = isNarrow()): Layout {
  const d = defaultLayout(small), r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Layout>;
  const one = <T,>(v: unknown, list: readonly T[], other: T): T => (list.includes(v as T) ? (v as T) : other);
  return {
    group: one(r.group, GROUPS.map((g) => g.id), d.group), left: typeof r.left === 'boolean' ? r.left : d.left, right: small ? false : typeof r.right === 'boolean' ? r.right : d.right,
    // Een selectie of rapport overleeft een herlaadbeurt niet.
    side: 'area',
  };
}
export function loadLayout(): Layout { try { return readLayout(JSON.parse(localStorage.getItem(STORE) ?? 'null')); } catch { return defaultLayout(); } }
export function storeLayout(l: Layout): void { try { localStorage.setItem(STORE, JSON.stringify(l)); } catch { /* opslag vol of geblokkeerd */ } }
