import type { LayerCandidate } from '../services/types';

type Props = Record<string, unknown>;
export interface Theme {
  id: string; group: string; title: string;
  source: { kind: 'wfs' | 'arcgis'; url: string; name: string; owner: string };
  label: (p: Props) => string;
  /** Fase van een plan. Ook plannen in opmaak zitten in deze lagen, dus dit moet altijd zichtbaar zijn. */
  phase?: (p: Props) => string;
  date?: (p: Props) => unknown; link?: (p: Props) => unknown;
  /** Boven deze oppervlakte (ha) wordt de laag overgeslagen, omdat er te veel objecten zijn. */
  maxHa?: number;
  /** Objecten zijn geen kaartvlakken met een legende: niet als kaartlaag aanbieden. */
  hidden?: boolean;
  note?: string;
}

export const MERCATOR = 'https://www.mercator.vlaanderen.be/raadpleegdienstenmercatorpubliek/ows';
const DOV = 'https://www.dov.vlaanderen.be/geoserver';
const WATER = 'https://inspirepub.waterinfo.be/arcgis/rest/services/informatieplicht/overstromingsgevoelige_gebieden_';
const GRB = 'https://geo.api.vlaanderen.be/GRB/wfs';

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());
const first = (p: Props, ...keys: string[]) => keys.map((k) => str(p[k])).find(Boolean) ?? 'Zonder naam';
const mercator = (name: string, owner: string): Theme['source'] => ({ kind: 'wfs', url: MERCATOR, name, owner });

/** Fasecodes van DSI, Departement Omgeving. */
const PHASES: Record<string, string> = {
  BG: 'goedgekeurd', DV: 'definitief vastgesteld', VV: 'in opmaak, voorlopig vastgesteld', PV: 'in opmaak, voorontwerp voor plenaire vergadering', SP: 'in opmaak, scopingnota', ST: 'in opmaak, startnota',
  NA: 'natraject, bijvoorbeeld een schorsing of vernietiging: raadpleeg de fiche',
};
export function phaseOf(p: Props): string {
  if (/^opgeheven/i.test(str(p.naam))) return 'opgeheven volgens de bron';
  const code = str(p.fase).toUpperCase();
  return code ? PHASES[code] ?? `fase ${code}` : '';
}

const PLAN = 'Departement Omgeving, DSI';
const contour = (id: string, title: string, note?: string): Theme => ({
  id, group: 'Plannen en voorschriften', title, note, source: mercator(`lu:${id}`, PLAN), label: (p) => first(p, 'naam', 'algplanid'), phase: phaseOf, date: (p) => p.fasedatum, link: (p) => p.fichelink,
});
const zoning = (id: string, title: string, note?: string): Theme => ({
  id, group: 'Plannen en voorschriften', title, note, source: mercator(`lu:${id}`, PLAN),
  label: (p) => (id.startsWith('lu_gwp') ? first(p, 'svnaam', 'legende') : `${first(p, 'naam', 'algplanid')}: ${first(p, 'svnaam', 'legende', 'svid')}`), phase: phaseOf, date: (p) => p.fasedatum, link: (p) => p.svidlink ?? p.fichelink,
});
const heritage = (id: string, title: string): Theme => ({
  id, group: 'Onroerend erfgoed', title, source: mercator(`ps:${id}`, 'Agentschap Onroerend Erfgoed'), label: (p) => first(p, 'naam', 'aanduid_id'), date: (p) => p.geld_start, link: (p) => p.url,
});
const nature = (id: string, title: string, label: Theme['label'], extra: Partial<Theme> = {}): Theme => ({ id, group: 'Natuur en open ruimte', title, source: mercator(`ps:${id}`, 'Agentschap voor Natuur en Bos'), label, ...extra });

export const FLOOD: Record<string, string> = { 1: 'B - Kleine kans op overstromingen onder klimaatverandering', 2: 'C - Kleine kans op overstromingen', 3: 'D - Middelgrote kans op overstromingen' };
const flood = (id: string, title: string): Theme => ({
  id: `water_${id}`, group: 'Water', title, source: { kind: 'arcgis', url: `${WATER}${id}/MapServer`, name: '0', owner: 'Vlaamse Milieumaatschappij, 2023' }, label: (p) => FLOOD[str(p.gridcode)] ?? '', maxHa: 1000,
});

export const THEMES: Theme[] = [
  zoning('lu_gwp_gv', 'Gewestplan, bestemming', 'Het gewestplan geldt niet meer waar een later RUP of BPA de bestemming vervangt.'),
  zoning('lu_gwp_ov', 'Gewestplan, overdruk'),
  contour('lu_gewrup_ct', 'Gewestelijk RUP, plangebied'), zoning('lu_gewrup_gv', 'Gewestelijk RUP, bestemming'), zoning('lu_gewrup_ov', 'Gewestelijk RUP, overdruk'),
  contour('lu_prorup_ct', 'Provinciaal RUP, plangebied'), zoning('lu_prorup_gv', 'Provinciaal RUP, bestemming'), zoning('lu_prorup_ov', 'Provinciaal RUP, overdruk'),
  contour('lu_gemrup_ct', 'Gemeentelijk RUP, plangebied'), zoning('lu_gemrup_gv', 'Gemeentelijk RUP, bestemming'), zoning('lu_gemrup_ov', 'Gemeentelijk RUP, overdruk'),
  contour('lu_bpa_ct', 'BPA, plangebied', 'Niet elk BPA is met zijn bestemmingen gedigitaliseerd.'), zoning('lu_bpa_gv', 'BPA, bestemming'),
  { ...contour('lu_rvv', 'Recht van voorkoop via RUP'), phase: (p) => { const end = formatDate(p.edrvv); return end ? `${str(p.edrvv).slice(0, 10) < new Date().toISOString().slice(0, 10) ? 'verstreken op' : 'loopt tot'} ${end}` : ''; }, date: (p) => p.bdrvv },
  contour('lu_gemsvo_ct', 'Gemeentelijke stedenbouwkundige verordening', 'Enkel verordeningen die de gemeente heeft opgeladen.'), contour('lu_prosvo_ct', 'Provinciale stedenbouwkundige verordening'), contour('lu_gewsvo_ct', 'Gewestelijke stedenbouwkundige verordening'),

  flood('fluviaal', 'Overstromingsgevoelig vanuit waterlopen'), flood('pluviaal', 'Overstromingsgevoelig door intense neerslag'), flood('vanuit_de_zee', 'Overstromingsgevoelig vanuit de zee'),
  { ...contour('lu_wor_ct', 'Watergevoelig openruimtegebied'), group: 'Water' },

  { id: 'bodemtypes', group: 'Bodem', title: 'Bodemkaart, bodemtype', source: { kind: 'wfs', url: `${DOV}/bodemkaart/wfs`, name: 'bodemkaart:bodemtypes', owner: 'Databank Ondergrond Vlaanderen' }, label: (p) => `${first(p, 'Unibodemtype', 'Bodemtype')}: ${first(p, 'Beknopte_omschrijving_bodemserie', 'Gegeneraliseerde_legende')}`, note: 'De bodemkaart is opgemaakt op schaal 1:20.000.' },
  { id: 'erosie', group: 'Bodem', title: 'Potentiële bodemerosie per perceel, 2026', source: { kind: 'wfs', url: `${DOV}/erosie/wfs`, name: 'erosie:so_potbdmerosiepp_2026', owner: 'Departement Omgeving, via DOV' }, label: (p) => first(p, 'totale_erosie'), maxHa: 1000, note: 'Enkel landbouwpercelen.' },

  heritage('ps_bes_monument', 'Beschermd monument'), heritage('ps_bes_sd_gezicht', 'Beschermd stads- of dorpsgezicht'), heritage('ps_bes_land', 'Beschermd cultuurhistorisch landschap'), heritage('ps_bes_arch_site', 'Beschermde archeologische site'), heritage('ps_bes_ovgzone', 'Overgangszone bij beschermd erfgoed'),
  heritage('ps_vast_be', 'Vastgesteld bouwkundig erfgoed'), heritage('ps_vast_le', 'Vastgesteld landschappelijk erfgoed'), heritage('ps_vast_az', 'Vastgestelde archeologische zone'), heritage('ps_vast_la_rel', 'Vastgesteld landschapsatlasrelict'), heritage('ps_unesco_kern', 'Unesco-werelderfgoed, kern'), heritage('ps_unesco_buffer', 'Unesco-werelderfgoed, buffer'),

  nature('ps_ven', 'VEN- en IVON-gebied', (p) => `${first(p, 'naam')} (${str(p.categorie).toUpperCase() || '?'})`), nature('ps_hbtrl_deel', 'Habitatrichtlijngebied', (p) => first(p, 'naam', 'gebcode')), nature('ps_vglrl', 'Vogelrichtlijngebied', (p) => first(p, 'gebnaam', 'na2000code')),
  nature('ps_nbhp', 'Natuurbeheerplan', (p) => `${first(p, 'naamdossier')} (${first(p, 'natuurbeheerplantype')})`, { date: (p) => p.goedkeuringsdatum }),
  { ...nature('lu_hag', 'Herbevestigd agrarisch gebied', (p) => first(p, 'naam', 'code'), { date: (p) => p.bvr, link: (p) => p.internetli }), source: mercator('lu:lu_hag', 'Departement Omgeving') },

  { id: 'grb_gbg', group: 'Basisgegevens', title: 'Gebouwen aan de grond', source: { kind: 'wfs', url: GRB, name: 'GRB:GBG', owner: 'Digitaal Vlaanderen, GRB' }, label: (p) => first(p, 'LBLTYPE', 'TYPE'), maxHa: 400, hidden: true },
  { id: 'grb_adp', group: 'Basisgegevens', title: 'Administratieve percelen', source: { kind: 'wfs', url: GRB, name: 'GRB:ADP', owner: 'Digitaal Vlaanderen, GRB' }, label: (p) => first(p, 'CAPAKEY'), maxHa: 25, hidden: true },
];

/** Sommige bronnen leveren tekst die twee keer als UTF-8 gecodeerd is ("industrieÃ«n"). */
export function repairText(s: string): string {
  if (!/[\u00c2-\u00c3][\u0080-\u00bf]/.test(s) || /[^\u0000-\u00ff]/.test(s)) return s;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(s, (c) => c.charCodeAt(0))); } catch { return s; }
}

export function formatDate(v: unknown): string {
  const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(str(v));
  return m && m[1] !== '9999' ? `${m[3]}/${m[2]}/${m[1]}` : '';
}
/** Adressen uit diensten worden enkel als koppeling getoond als het gewone webadressen zijn. */
export const safeLink = (v: unknown): string | undefined => (/^https:\/\/[^\s"'<>]+$/.test(str(v)) ? str(v) : undefined);

const wms = (title: string, url: string, name: string, attribution: string, crs = 'EPSG:31370'): LayerCandidate => ({
  name, title, config: {
    kind: 'wms', title, name, url, version: '1.3.0', crs, format: 'image/png', style: '', queryable: true, infoFormats: ['application/json', 'text/plain'], attribution,
    legend: `${url}?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetLegendGraphic&FORMAT=image/png&LAYER=${encodeURIComponent(name)}`,
  },
});

/** Dezelfde laag als kaartbeeld, met de officiële legende van de bron. */
export function themeLayer(t: Theme): LayerCandidate | null {
  if (t.hidden) return null;
  const { kind, url, name, owner } = t.source;
  if (kind === 'arcgis') return { name, title: t.title, config: { kind: 'arcgis', title: t.title, name, url, attribution: owner } };
  return wms(t.title, url.replace(/wfs$/, 'wms'), name, owner);
}

const HISTORIC: [string, string][] = [['ferraris', 'Ferrariskaart, 1777'], ['vandermaelen', 'Vandermaelen, 1846-1854'], ['popp', 'Popp-kaart, 1842-1879'], ['abw', 'Atlas der Buurtwegen, ca. 1840'], ['frickx', 'Frickx-kaart, 1712'], ['Villaret', 'Villaret-kaart, 1745-1748']];
const PHOTOS: [string, string][] = [['OMWRGB26VL', '2026'], ['OMWRGB20VL', '2020'], ['OMWRGB15VL', '2015'], ['OMWRGB08_11VL', '2008-2011'], ['OMWRGB00_03VL', '2000-2003']];
const plain = (c: LayerCandidate): LayerCandidate => ({ ...c, config: { ...c.config, queryable: false, legend: undefined } });

/** Lagen die met één klik op het model komen, per thema. */
export const LIBRARY: { group: string; layers: LayerCandidate[] }[] = [
  ...[...new Set(THEMES.filter((t) => !t.hidden).map((t) => t.group))].map((group) => ({ group, layers: THEMES.filter((t) => t.group === group).map(themeLayer).filter((l): l is LayerCandidate => Boolean(l)) })),
  { group: 'Historische kaarten', layers: HISTORIC.map(([name, title]) => plain(wms(title, 'https://geo.api.vlaanderen.be/histcart/wms', name, `${title}, Digitaal Vlaanderen`))) },
  { group: "Luchtfoto's", layers: PHOTOS.map(([name, year]) => plain(wms(`Luchtfoto winter ${year}`, 'https://geo.api.vlaanderen.be/OMW/wms', name, `Orthofoto ${year}, Digitaal Vlaanderen`))) },
];
