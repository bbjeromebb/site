import type { Geometry } from '../services/types';
import type { Pose } from '../scene/viewer';
import type { Volume } from './volume';

export type LonLat = [number, number];
/** Grondvlakken staan in lengte en breedte, zodat ze op hun plek blijven als het gebied verschuift. */
export interface Variant { id: string; name: string; color: string; volumes: Volume[]; /** Bestaande gebouwen en bomen die in deze variant verdwijnen. */ removed: string[] }
export interface Measure { id: string; kind: 'distance' | 'area' | 'note'; /** Lengte, breedte en hoogte boven het maaiveld. */ points: [number, number, number][]; text: string }
export interface Zone { id: string; name: string; source: string; geometry: Geometry; radius: number; color: string; visible: boolean }
/** Camerastand; hoogtes staan op absoluut peil. */
export interface ViewPoint { id: string; name: string; pose: Pose; date: string; time: number; section: number; variant: string; compare: string | null; split: number; /** Eigen snedelijn, enkel voor een snedezicht. */ cut?: Cut | null }
/** Snedelijn van A (links in beeld) naar B (rechts). */
export type Cut = [LonLat, LonLat];

export interface DesignData {
  variants: Variant[]; /** Variant in het model; leeg voor de bestaande toestand. */ active: string;
  /** Variant rechts van de schuiflijn. */ other: string; compare: boolean;
  measures: Measure[]; showMeasures: boolean; zones: Zone[]; views: ViewPoint[];
  /** Zelf getrokken snede; null voor een snede van west naar oost. */ cut: Cut | null;
}
export const emptyDesign = (): DesignData => ({ variants: [], active: '', other: '', compare: false, measures: [], showMeasures: true, zones: [], views: [], cut: null });

const STORE = 'terreinmodel.ontwerp.v1';
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []) as T[];
export function readCut(v: unknown): Cut | null {
  const point = (p: unknown): LonLat | null => (Array.isArray(p) && p.length >= 2 && [p[0], p[1]].every((n) => typeof n === 'number' && Number.isFinite(n)) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90 ? [p[0], p[1]] : null);
  const a = Array.isArray(v) && v.length === 2 ? point(v[0]) : null, b = a && point((v as unknown[])[1]);
  return a && b && (a[0] !== b[0] || a[1] !== b[1]) ? [a, b] : null;
}
/** Vult ontbrekende velden aan, zodat oudere bestanden bruikbaar blijven. */
export function readDesign(raw: unknown): DesignData {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<DesignData>, e = emptyDesign();
  const variants = list<Variant>(r.variants).map((v) => ({ ...v, volumes: list<Volume>(v.volumes).filter((q) => Array.isArray(q.ring) && q.ring.length > 2), removed: Array.isArray(v.removed) ? v.removed : [] }));
  const known = (id: unknown) => (variants.some((v) => v.id === id) ? (id as string) : '');
  const active = known(r.active), other = known(r.other);
  return {
    variants, active, other, compare: Boolean(r.compare) && active !== other, showMeasures: r.showMeasures ?? e.showMeasures,
    measures: list<Measure>(r.measures).filter((m) => Array.isArray(m.points) && m.points.length > 0), zones: list<Zone>(r.zones).filter((z) => z.geometry && z.radius > 0), views: list<ViewPoint>(r.views).filter((v) => v.pose).map((v) => ({ ...v, cut: readCut(v.cut) })), cut: readCut(r.cut),
  };
}
export function loadDesign(): DesignData { try { return readDesign(JSON.parse(localStorage.getItem(STORE) ?? 'null')); } catch { return emptyDesign(); } }
/** Geeft false terug als de opslag van de browser vol of geblokkeerd is. */
export function storeDesign(d: DesignData): boolean { try { localStorage.setItem(STORE, JSON.stringify(d)); return true; } catch { return false; } }
