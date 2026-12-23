import type { LayerConfig } from '../services/types';

export interface Period {
  id: string; label: string; title: string; kind: 'kaart' | 'luchtfoto'; config: LayerConfig;
  /** Kaart die maar een deel van Vlaanderen dekt: eerst nagaan of er hier iets te zien is. */
  partial: boolean;
  note?: string;
}

const API = 'https://geo.api.vlaanderen.be';
const make = (service: string, name: string, label: string, title: string, kind: Period['kind'], note?: string): Period => ({
  id: name, label, title, kind, note, partial: kind === 'kaart',
  config: { id: name, kind: 'wms', title, name, url: `${API}/${service}/wms`, version: '1.3.0', crs: 'EPSG:31370', format: 'image/png', style: '', maxSize: 2048, visible: true, opacity: 1, attribution: `${title}, Digitaal Vlaanderen` } as LayerConfig,
});
const map = (name: string, label: string, title: string, note?: string) => make('histcart', name, label, `${title}, ${label}`, 'kaart', note);
const winter = (code: string, label: string) => make('OMW', `OMWRGB${code}VL`, label, `Luchtfoto winter ${label}`, 'luchtfoto');

/** Chronologisch, zoals ze op de tijdlijn staan. */
export const PERIODS: Period[] = [
  map('pourbus', '1571', 'Pourbuskaart'), map('claeissens', '1601', 'Claeissenskaart'),
  map('frickx', '1712', 'Frickx-kaart', 'Overzichtskaart: op dit detail zie je vooral lijnen en letters.'),
  map('Masse', '1729-1730', 'Masse-kaart'), map('Villaret', '1745-1748', 'Villaret-kaart'), map('ferraris', '1771-1778', 'Ferrariskaart'),
  map('abw', 'ca. 1840', 'Atlas der Buurtwegen'), map('popp', '1842-1879', 'Popp-kaart', 'Stadskernen kunnen op dit blad blanco zijn.'),
  map('grenskaart1843', '1843', 'Grenskaart'), map('vandermaelen', '1846-1854', 'Topografische kaart Vandermaelen'),
  make('OKZ', 'OKZPAN71VL', '1971', 'Luchtfoto zomer 1971, zwart-wit', 'luchtfoto'), make('OKZ', 'OKZRGB79_90VL', '1979-1990', 'Luchtfoto zomer 1979-1990', 'luchtfoto'),
  winter('00_03', '2000-2003'), winter('05_07', '2005-2007'), winter('08_11', '2008-2011'),
  ...Array.from({ length: 15 }, (_, i) => winter(String(12 + i), String(2012 + i))),
];

/** Aandeel van het beeld dat getekend is. De dienst laat doorzichtig wat buiten de kaart valt. */
export function coverage(rgba: ArrayLike<number>): number {
  let n = 0;
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] > 8) n++;
  return n / (rgba.length / 4);
}
