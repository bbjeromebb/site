import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import type { App } from '../app';
import { message } from '../app';
import { inFlanders } from '../geo/elevation';
import { fromLonLat, toLonLat } from '../geo/frame';
import type { DrapePart } from '../scene/drape';
import { polygonsOf } from '../services/vector';
import { contains, openRing, polygonArea, selfIntersects, StudyArea, type Point, type Polygon } from './area';
import { parcelAt, runAll, runTheme, type Result } from './run';
import { THEMES } from './themes';

export type Scope = 'all' | 'parcels' | 'draw' | 'feature';
export interface Part { label: string; rings: Polygon }
export interface Terrain { min: number; max: number; mean: number; slope: number }
export interface Report { date: Date; area: number; scope: Scope; labels: string[]; centre: Point; terrain: Terrain; results: Result[] }

const L72 = 'EPSG:31370';
const FILL = '#d6336c';

/** Onderzoeksgebied kiezen en doorlichten. Alle geometrie staat in Lambert 72. */
export class Screening {
  scope: Scope = 'all';
  parts: Part[] = [];
  draft: Point[] = [];
  picking = false;
  progress: { done: number; total: number } | null = null;
  report: Report | null = null;
  /** Grens die door de bebouwing heen zichtbaar blijft; het vlak op het terrein kan volledig bebouwd zijn. */
  readonly outline = new LineSegments2(new LineSegmentsGeometry(), new LineMaterial({ color: FILL, linewidth: 3, depthTest: false, transparent: true }));
  private abort = new AbortController();
  private pick = new AbortController();

  constructor(private readonly app: App) { this.outline.renderOrder = 10; this.outline.visible = false; this.outline.frustumCulled = false; }

  get available(): boolean { return inFlanders(this.app.frame.lon, this.app.frame.lat); }
  get area(): number { return this.scope === 'all' ? polygonArea([this.frameRing()]) : this.parts.reduce((t, p) => t + polygonArea(p.rings), 0); }

  private frameRing(): Point[] {
    const h = this.app.frame.half;
    return ([[-h, h], [h, h], [h, -h], [-h, -h]] as Point[]).map(([x, z]) => this.app.frame.sceneToCrs(L72, x, z));
  }

  /** Een ander gebied of een andere keuze maakt eerdere resultaten ongeldig. */
  private stale(): void { this.abort.abort(); this.progress = null; this.report = null; }
  reset(): void { this.stale(); this.pick.abort(); this.scope = 'all'; this.parts = []; this.draft = []; this.setPicking(false); }
  restore(scope: Scope, parts: Part[]): void { this.reset(); this.scope = scope; this.parts = parts; this.app.paint(); }
  setScope(scope: Scope): void { this.reset(); this.scope = scope; this.setPicking(scope !== 'all'); this.app.paint(); this.app.refresh(); }
  setPicking(on: boolean): void { if (on) this.app.design.cancel(); this.picking = on; this.app.mode = on ? 'study' : this.app.mode === 'study' ? 'select' : this.app.mode; }
  togglePicking(): void { this.setPicking(!this.picking); this.app.refresh(); }
  remove(p: Part): void { this.stale(); this.parts = this.parts.filter((x) => x !== p); this.app.paint(); this.app.refresh(); }

  /** Voegt een vlak toe, of verwijdert het als het er al in zit. Overlappende vlakken zouden dubbel tellen. */
  private toggle(part: Part): void {
    const same = this.parts.find((p) => p.label === part.label && Math.abs(polygonArea(p.rings) - polygonArea(part.rings)) < 0.01);
    if (same) { this.remove(same); return; }
    if (this.parts.length && new StudyArea(this.parts.map((p) => p.rings)).overlap(part.rings) > 1) { this.app.notify('Dit vlak overlapt met een vlak dat al gekozen is.', 'error'); return; }
    this.stale(); this.parts = [...this.parts, part]; this.app.paint(); this.app.refresh();
  }

  async click(x: number, z: number): Promise<void> {
    const h = this.app.frame.half;
    if (Math.abs(x) > h || Math.abs(z) > h) return;
    const [lx, ly] = this.app.frame.sceneToCrs(L72, x, z);
    if (this.scope === 'draw') { this.stale(); this.draft = [...this.draft, [lx, ly]]; this.app.paint(); this.app.refresh(); return; }
    if (this.scope === 'feature') {
      for (const l of [...this.app.layers].reverse()) if (l.config.visible) for (const f of l.features ?? []) for (const p of polygonsOf(f.geometry)) {
        const rings = p.map((r) => openRing(r.map(([lon, lat]) => fromLonLat(L72, lon, lat))));
        if (rings[0]?.length > 2 && contains(rings, lx, ly)) { this.toggle({ label: `${l.config.title}: ${String(f.properties.naam ?? f.properties.name ?? f.id ?? 'vlak')}`, rings }); return; }
      }
      this.app.notify('Hier ligt geen vlak uit een zichtbare vectorlaag.');
      return;
    }
    this.pick.abort(); this.pick = new AbortController();
    const { signal } = this.pick;
    try {
      const p = await parcelAt(lx, ly, signal);
      if (signal.aborted) return;
      if (p) this.toggle({ label: p.id, rings: p.rings }); else this.app.notify('Hier ligt geen kadastraal perceel, bijvoorbeeld omdat het openbaar domein is.');
    } catch (e) { if (!signal.aborted) this.app.notify(`Perceel opzoeken: ${message(e)}`, 'error'); }
  }
  undoPoint(): void { this.draft = this.draft.slice(0, -1); this.app.paint(); this.app.refresh(); }
  finishDraft(): void {
    if (this.draft.length < 3) { this.app.notify('Zet minstens drie punten.', 'error'); return; }
    if (selfIntersects(this.draft)) { this.app.notify('De grens kruist zichzelf. Wis een of meer punten en teken opnieuw.', 'error'); return; }
    const ring = this.draft;
    if (polygonArea([ring]) < 1) { this.app.notify('Het vlak is kleiner dan 1 m².', 'error'); return; }
    this.draft = []; this.setPicking(false);
    this.parts = []; this.toggle({ label: 'Getekend gebied', rings: [ring] });
  }

  private terrain(study: StudyArea): Terrain {
    const { frame, hf } = this.app;
    const heights: number[] = [], slopes: number[] = [];
    const add = (x: number, z: number) => { heights.push(hf.sample(x, z)); slopes.push(hf.slope(x, z).degrees); };
    // Raster binnen de omhullende, met een stap die ook voor kleine percelen genoeg punten geeft.
    const { minX, minY, maxX, maxY } = study.box;
    const step = Math.max(0.5, Math.sqrt(((maxX - minX) * (maxY - minY)) / 10000));
    for (let x = minX + step / 2; x < maxX; x += step) for (let y = minY + step / 2; y < maxY; y += step) {
      if (this.scope !== 'all' && !study.contains(x, y)) continue;
      const [sx, sz] = frame.crsToScene(L72, x, y);
      if (Math.abs(sx) <= frame.half && Math.abs(sz) <= frame.half) add(sx, sz);
    }
    if (!heights.length) add(...frame.crsToScene(L72, ...this.parts[0].rings[0][0]));
    const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
    return { min: heights.reduce((a, b) => Math.min(a, b)), max: heights.reduce((a, b) => Math.max(a, b)), mean: mean(heights), slope: mean(slopes) };
  }
  private study(): StudyArea { return new StudyArea(this.scope === 'all' ? [[this.frameRing()]] : this.parts.map((p) => p.rings)); }

  async run(): Promise<boolean> {
    this.stale();
    this.abort = new AbortController();
    const { signal } = this.abort;
    this.setPicking(false);
    const study = this.study();
    this.progress = { done: 0, total: THEMES.length }; this.app.refresh();
    try {
      const results = await runAll(study, THEMES, (done, total) => { if (!signal.aborted) { this.progress = { done, total }; this.app.refresh(); } }, signal);
      if (signal.aborted) return false;
      const { box } = study;
      this.report = { date: new Date(), area: study.area, scope: this.scope, labels: this.parts.map((p) => p.label), centre: [(box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2], terrain: this.terrain(study), results };
      this.progress = null; this.app.refresh();
      return true;
    } catch (e) {
      if (!signal.aborted) { this.progress = null; this.app.notify(`Doorlichting: ${message(e)}`, 'error'); this.app.refresh(); }
      return false;
    }
  }
  cancel(): void { this.stale(); this.app.refresh(); }
  /** Bevraagt enkel de lagen die eerder mislukten. */
  async retry(): Promise<void> {
    const report = this.report;
    if (!report) return;
    const study = this.study();
    const results = await Promise.all(report.results.map((r) => (r.status === 'error' ? runTheme(r.theme, study, this.abort.signal) : r)));
    if (this.report === report) { this.report = { ...report, results }; this.app.refresh(); }
  }

  updateOutline(y: (x: number, z: number) => number): void {
    const { frame } = this.app;
    const out: number[] = [];
    const edge = (a: Point, b: Point) => {
      const [ax, az] = frame.crsToScene(L72, ...a), [bx, bz] = frame.crsToScene(L72, ...b);
      const n = Math.min(400, Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / (frame.size / 250))));
      for (let i = 0; i < n; i++) for (const k of [i / n, (i + 1) / n]) { const x = ax + k * (bx - ax), z = az + k * (bz - az); out.push(x, y(x, z), z); }
    };
    if (this.scope !== 'all') {
      for (const p of this.parts) for (const r of p.rings) r.forEach((q, i) => edge(q, r[(i + 1) % r.length]));
      this.draft.forEach((q, i) => { if (i) edge(this.draft[i - 1], q); });
    }
    this.outline.visible = out.length > 0;
    this.outline.geometry.dispose();
    this.outline.geometry = new LineSegmentsGeometry();
    if (out.length) this.outline.geometry.setPositions(out);
  }

  /** Gekozen vlak op het terrein. */
  drape(): DrapePart | null {
    if (this.scope === 'all' || (!this.parts.length && !this.draft.length)) return null;
    const { frame } = this.app;
    return { title: 'Onderzoeksgebied', draw: (ctx) => {
      const k = ctx.canvas.width / frame.size;
      const at = ([x, y]: Point): Point => { const [sx, sz] = frame.crsToScene(L72, x, y); return [(sx + frame.half) * k, (sz + frame.half) * k]; };
      const trace = (r: Point[], close: boolean) => { r.map(at).forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); if (close) ctx.closePath(); };
      ctx.lineWidth = Math.max(3, ctx.canvas.width * 0.0022); ctx.lineJoin = 'round'; ctx.strokeStyle = FILL; ctx.fillStyle = FILL;
      for (const p of this.parts) { ctx.beginPath(); for (const r of p.rings) trace(r, true); ctx.globalAlpha = 0.22; ctx.fill('evenodd'); ctx.globalAlpha = 1; ctx.stroke(); }
      if (this.draft.length) {
        ctx.beginPath(); trace(this.draft, false); ctx.stroke();
        for (const p of this.draft) { ctx.beginPath(); ctx.arc(...at(p), ctx.lineWidth * 1.8, 0, 7); ctx.fill(); }
      }
    } };
  }
  get centreLonLat(): [number, number] | null { return this.report && toLonLat(L72, ...this.report.centre); }
}
