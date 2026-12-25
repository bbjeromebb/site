import { isTree } from '../scene/trees';
import { BufferAttribute, BufferGeometry, DoubleSide, Group, LineBasicMaterial, LineSegments, Mesh, MeshStandardMaterial, Vector3, type Intersection } from 'three';
import type { App, LayerState } from '../app';
import { pointInRing, type Building, type Ring } from '../data/osm';
import type { DrapePart } from '../scene/drape';
import { sectionOf } from '../scene/section';
import { selfIntersects } from '../screening/area';
import type { Geometry } from '../services/types';
import { emptyDesign, loadDesign, storeDesign, type DesignData, type LonLat, type Measure, type Variant, type ViewPoint, type Zone } from './data';
import { distances, fromGeometry, shapeOf, type Shape } from './distance';
import { Overlay, type Label, type P3, type Path } from './overlay';
import { boundingRectangle, buildVolume, centroid, eaves, facade, facadePoint, keepTurn, rectangle, signedArea, stretch, totalHeight, type Hold, type Volume } from './volume';

export type ToolKind = 'polygon' | 'rectangle' | 'distance' | 'area' | 'note' | 'zone-point' | 'zone-line' | 'zone-area' | 'zone-feature' | 'copy' | 'cut';
interface Spot { x: number; z: number; /** Hoogte boven het maaiveld. */ up: number }
export interface Tool { kind: ToolKind; points: Spot[]; hover: Spot | null; /** Volume waarvan kopieën geplaatst worden. */ source?: Volume }
export interface ZoneCount { title: string; inside: number; total: number; footprint?: number }
export interface VolumeFigures { footprint: number; floor: number; height: number; length: number; width: number; /** Breedte langs de voorgevel en diepte haaks erop. */ front: number; depth: number }

/** Punten nodig om af te ronden, en of de vorm gesloten is. Bij `exact` rondt het laatste punt zelf af. */
const RULES: Record<ToolKind, { min: number; closed?: boolean; exact?: boolean }> = {
  polygon: { min: 3, closed: true }, rectangle: { min: 3, exact: true }, distance: { min: 2 }, area: { min: 3, closed: true }, note: { min: 1, exact: true },
  'zone-point': { min: 1, exact: true }, 'zone-line': { min: 2 }, 'zone-area': { min: 3, closed: true }, 'zone-feature': { min: 1, exact: true }, copy: { min: 1, exact: true }, cut: { min: 2, exact: true },
};
const INK = '#f2b84b', MEASURE = '#1f9e8f', CUT = '#d9480f', FRONT = '#1d5fd0';
const ZONE_COLORS = ['#7b5cd6', '#d1495b', '#1b8a5a', '#c9731b', '#2f78c4'];
const VARIANT_COLORS = ['#e0a458', '#6a9fb5', '#9bb868', '#c98bb9', '#b7a27d'];
const uid = (p: string) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

/** Eigen ontwerp op het terrein: volumes per variant, metingen, notities, afstandszones en standpunten. */
export class Design {
  data: DesignData = loadDesign();
  selected: Volume | null = null;
  tool: Tool | null = null;
  /** Telt wijzigingen, zodat het paneel weet wanneer het opnieuw moet rekenen. */
  version = 0;
  readonly group = new Group();
  readonly overlay = new Overlay();
  readonly draft = new Overlay();
  /** Breedte en diepte van het gekozen volume. */
  readonly sizes = new Overlay();
  /** Zijde die blijft liggen als de breedte wijzigt. */
  hold: Hold = 'centre';
  /** Vraagt de gebruiker om tekst; null bij annuleren. */
  ask: (title: string, value: string) => Promise<string | null> = async () => null;
  onDraft: (() => void) | null = null;
  private readonly meshes = new Map<string, Mesh<BufferGeometry, MeshStandardMaterial>>();
  private shapes = new WeakMap<object, Shape[]>();
  private flags = new WeakMap<object, Map<string, boolean[]>>();
  private warned = false;
  private sunTimer = 0;

  constructor(private readonly app: App) { this.group.name = 'bouwvolumes'; }

  // Varianten ---------------------------------------------------------------

  variant(id: string): Variant | undefined { return this.data.variants.find((v) => v.id === id); }
  get active(): Variant | undefined { return this.variant(this.data.active); }
  get comparing(): boolean { return this.data.compare; }
  title(id: string): string { const v = this.variant(id); return v ? `${v.name} (schets)` : 'Bestaande toestand'; }
  /** Variant aan een kant van de schuiflijn. */
  at(side: 'left' | 'right' | null): string { return side === 'right' && this.comparing ? this.data.other : this.data.active; }

  addVariant(copy?: Variant): Variant {
    const used = new Set(this.data.variants.map((v) => v.name));
    let i = 0; while (used.has(`Variant ${String.fromCharCode(65 + i)}`) && i < 25) i++;
    const v: Variant = {
      id: uid('v'), name: `Variant ${String.fromCharCode(65 + i)}`, color: VARIANT_COLORS[i % VARIANT_COLORS.length],
      volumes: (copy?.volumes ?? []).map((q) => ({ ...structuredClone(q), id: uid('b') })), removed: [...(copy?.removed ?? [])],
    };
    if (copy) for (const q of v.volumes) if (q.color === copy.color) q.color = v.color;
    this.data.variants.push(v);
    this.setActive(v.id);
    return v;
  }
  removeVariant(v: Variant): void {
    this.data.variants = this.data.variants.filter((x) => x !== v);
    for (const m of this.app.models) if (m.variant === v.id) m.variant = '';
    if (this.data.other === v.id) this.data.other = '';
    if (this.data.active === v.id) this.data.active = '';
    if (this.data.active === this.data.other) this.data.compare = false;
    this.select(null); this.changed();
  }
  setActive(id: string): void {
    // Links en rechts moeten verschillen: bij een botsing wisselen ze van plaats.
    if (this.comparing && id === this.data.other) this.data.other = this.data.active;
    this.data.active = id;
    if (this.tool?.source) this.cancel();
    this.select(null); this.app.activate(null); this.changed('built');
  }
  setOther(id: string): void { if (id === this.data.active) this.data.active = this.data.other; this.data.other = id; this.select(null); this.app.activate(null); this.changed('built'); }
  setCompare(on: boolean): void {
    if (on) {
      if (this.data.other === this.data.active) this.data.other = this.data.active ? '' : this.data.variants[0]?.id ?? '';
      // De schuiflijn kan maar één vergelijking tegelijk tonen.
      this.app.settings.era.compare = false;
    }
    this.data.compare = on && this.data.other !== this.data.active;
    this.changed();
  }
  removeBuilding(id: string): void { const v = this.active; if (v && !v.removed.includes(id)) { v.removed.push(id); this.changed('built'); } }
  restoreRemoved(trees: boolean): void { if (this.active) { this.active.removed = this.active.removed.filter((id) => isTree(id) !== trees); this.changed('built'); } }

  // Volumes -----------------------------------------------------------------

  owner(q: Volume): Variant | undefined { return this.data.variants.find((v) => v.volumes.includes(q)); }
  ring(q: Volume): Ring { return q.ring.map(([lon, lat]) => this.app.frame.toScene(lon, lat)); }
  inside(q: Volume): boolean { const h = this.app.frame.half; return this.ring(q).every(([x, z]) => Math.abs(x) <= h && Math.abs(z) <= h); }
  /** Volumes van een variant die binnen het gebied vallen. */
  volumes(id: string): Volume[] { return (this.variant(id)?.volumes ?? []).filter((q) => this.inside(q)); }
  figures(q: Volume): VolumeFigures {
    const r = this.ring(q).map(([x, z]) => this.app.frame.metric(x, z)), a = Math.abs(signedArea(r)), box = boundingRectangle(r), f = facade(r, q.front);
    return { footprint: a, floor: a * q.floors, height: totalHeight(q), length: box.length, width: box.width, front: f.width, depth: f.depth };
  }
  private ground(r: Ring): number { return Math.min(...r.map(([x, z]) => this.app.groundY(x, z))); }
  /** Onderkant op absoluut peil. */
  base(q: Volume): number { return this.ground(this.ring(q)) / this.app.settings.exaggeration + this.app.hf.min; }

  private addVolume(r: Ring): void {
    const v = this.active ?? this.addVariant();
    const q: Volume = { id: uid('b'), name: `Volume ${v.volumes.length + 1}`, ring: r.map(([x, z]) => this.app.frame.toLonLat(x, z)), floors: 3, floorHeight: 3, base: 0, roof: 'flat', roofHeight: 3, turn: 0, color: v.color, replace: true };
    v.volumes.push(q);
    this.changed('built'); this.select(q);
  }
  /** Kiest een volume om te kopiëren; elke klik daarna zet een kopie in dezelfde variant. */
  startCopy(q: Volume): void {
    if (this.tool?.source === q) { this.cancel(); return; }
    this.cancel(); this.start('copy', q);
  }
  /** Grondvlak van de kopie, met het midden op de aangewezen plek. */
  private copyRing(q: Volume, at: { x: number; z: number }): Ring { const r = this.ring(q), [cx, cz] = centroid(r); return r.map(([x, z]) => [x - cx + at.x, z - cz + at.z]); }
  private placeCopy(q: Volume, at: Spot): void {
    const v = this.owner(q), h = this.app.frame.half, r = this.copyRing(q, at);
    if (!v) { this.cancel(); return; }
    if (r.some(([x, z]) => Math.abs(x) > h || Math.abs(z) > h)) { this.app.notify('De kopie valt deels buiten het gebied. Kies een plek verder van de rand.', 'error'); return; }
    const stem = q.name.replace(/ kopie( \d+)?$/, ''), used = new Set(v.volumes.map((x) => x.name));
    let name = `${stem} kopie`; for (let i = 2; used.has(name); i++) name = `${stem} kopie ${i}`;
    v.volumes.push({ ...structuredClone(q), id: uid('b'), name, ring: r.map(([x, z]) => this.app.frame.toLonLat(x, z)) });
    this.changed('built');
  }
  removeVolume(q: Volume): void { const v = this.owner(q); if (v) v.volumes = v.volumes.filter((x) => x !== q); if (this.selected === q) this.select(null); if (this.tool?.source === q) this.cancel(); this.changed('built'); }
  /** Past bouwbreedte of bouwdiepte aan, in meter. De voorgevel blijft op haar lijn liggen. */
  resize(q: Volume, to: { width?: number; depth?: number }): void {
    const now = this.figures(q), before = this.ring(q), h = this.app.frame.half;
    // Rekken gebeurt in echte meters, met de tweede as naar het zuiden zoals in de scène.
    const real = before.map(([x, z]): [number, number] => { const [e, n] = this.app.frame.metric(x, z); return [e, -n]; });
    const ring = stretch(real, q.front, (to.width ?? now.front) / now.front, (to.depth ?? now.depth) / now.depth, this.hold).map(([e, s]) => this.app.frame.fromMetric(e, -s));
    const after: Ring = ring.map(([lon, lat]) => this.app.frame.toScene(lon, lat));
    if (after.some(([x, z]) => Math.abs(x) > h || Math.abs(z) > h)) { this.app.notify('Met deze maat valt het volume deels buiten het gebied.', 'error'); this.app.refresh(); return; }
    this.update(q, { ring, turn: keepTurn(before, q.turn, after) });
  }
  /** Maatlijnen langs de voorgevel en de zijkant van het gekozen volume. */
  private drawSize(): void {
    const q = this.selected, m = q && this.meshes.get(q.id);
    if (!q || !m) { this.sizes.set([], []); return; }
    const f = facade(this.placed(m), q.front), n = this.figures(q), at = (s: number, t: number): P3 => { const [x, z] = facadePoint(f, s, t); return this.lifted({ x, z, up: 0 }); };
    this.sizes.set([{ points: [at(f.left, 0), at(f.right, 0)], color: FRONT }, { points: [at(f.right, f.near), at(f.right, f.far)], color: INK }],
      [{ at: at((f.left + f.right) / 2, 0), text: `breedte ${dec(n.front)} m`, color: FRONT }, { at: at(f.right, (f.near + f.far) / 2), text: `diepte ${dec(n.depth)} m`, color: INK }]);
  }
  /** Van ver af zouden de opschriften het gebouw bedekken; dan blijven enkel de lijnen staan. */
  fitSize(): void {
    const q = this.selected, m = q && this.meshes.get(q.id);
    if (!m) return;
    const f = facade(m.userData.local as Ring, q.front);
    this.sizes.labelled = Math.max(f.width, f.depth) / this.app.viewer.metresPerPixel(m.position) > 160; this.sizes.fit(this.app.viewer);
  }
  update(q: Volume, patch: Partial<Volume>): void { Object.assign(q, patch); this.changed('built'); }

  select(q: Volume | null): void {
    if (q && this.app.activeModel) this.app.activate(null);
    const { gizmo } = this.app.viewer;
    this.selected = q;
    const mesh = q && this.meshes.get(q.id);
    if (mesh) { this.app.selection = null; this.app.info = null; gizmo.attach(mesh); this.app.setGizmo('translate'); } else if (!this.app.activeModel) gizmo.detach();
    this.tone(); this.app.viewer.invalidate(); this.app.refresh();
  }
  private tone(): void {
    for (const [id, m] of this.meshes) {
      const on = this.selected?.id === id, line = (m.children[0] as LineSegments).material as LineBasicMaterial;
      line.color.set(on ? '#c22f0b' : '#1c211f'); line.opacity = on ? 1 : 0.35;
    }
    this.drawSize();
  }

  meshOf(id: string): Mesh | undefined { return this.meshes.get(id); }
  get all(): Mesh[] { return [...this.meshes.values()]; }
  volumeOf(o: { userData: Record<string, unknown> }): Volume | undefined { return this.data.variants.flatMap((v) => v.volumes).find((q) => q.id === o.userData.volumeId); }

  /** Bouwt de volumes van de getoonde varianten; enkel de linkse staat zichtbaar in de scène. */
  rebuildVolumes(): void {
    const shown = new Set([this.data.active, ...(this.comparing ? [this.data.other] : [])]);
    const wanted = new Map<string, { q: Volume; on: boolean }>();
    for (const id of shown) for (const q of this.volumes(id)) wanted.set(q.id, { q, on: id === this.data.active });
    for (const [id, m] of this.meshes) if (!wanted.has(id)) { this.free(m); this.meshes.delete(id); }
    for (const [id, { q, on }] of wanted) {
      let m = this.meshes.get(id);
      if (!m) {
        m = new Mesh(new BufferGeometry(), new MeshStandardMaterial({ roughness: 0.9, side: DoubleSide }));
        m.castShadow = m.receiveShadow = true; m.userData.volumeId = id;
        m.add(new LineSegments(new BufferGeometry(), new LineBasicMaterial({ transparent: true })));
        this.meshes.set(id, m); this.group.add(m);
      }
      const r = this.ring(q), [cx, cz] = centroid(r), local: Ring = r.map(([x, z]) => [x - cx, z - cz]);
      const s = buildVolume(local, q), lines = m.children[0] as LineSegments;
      m.geometry.dispose(); lines.geometry.dispose();
      m.geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(s.positions, 3)); m.geometry.computeVertexNormals();
      lines.geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(s.lines, 3));
      m.name = q.name; m.material.color.set(q.color); m.userData.local = local; m.userData.on = on; m.visible = on;
      m.position.set(cx, this.ground(r) + this.app.builtLift, cz); m.rotation.set(0, 0, 0); m.updateMatrixWorld(true);
    }
    if (this.selected && !this.meshes.has(this.selected.id)) this.select(null);
    this.tone();
  }
  settle(): void { for (const m of this.meshes.values()) m.position.y = this.ground(this.placed(m)) + this.app.builtLift; this.drawSize(); }
  private free(m: Mesh): void { const l = m.children[0] as LineSegments; m.geometry.dispose(); (m.material as MeshStandardMaterial).dispose(); l.geometry.dispose(); (l.material as LineBasicMaterial).dispose(); this.group.remove(m); }
  private placed(m: Mesh): Ring { m.updateMatrix(); return (m.userData.local as Ring).map(([x, z]) => { const p = new Vector3(x, 0, z).applyMatrix4(m.matrix); return [p.x, p.z]; }); }
  /** Tijdens het slepen volgt het volume het maaiveld; bij loslaten ligt de nieuwe plek vast. */
  drag(): void { const m = this.selected && this.meshes.get(this.selected.id); if (m) { m.position.y = this.ground(this.placed(m)) + this.app.builtLift; this.drawSize(); } }
  drop(): void {
    const q = this.selected, m = q && this.meshes.get(q.id);
    if (!q || !m) return;
    const r = this.placed(m), h = this.app.frame.half;
    if (r.some(([x, z]) => Math.abs(x) > h || Math.abs(z) > h)) this.app.notify('Het volume moet binnen het gebied blijven.', 'error');
    else q.ring = r.map(([x, z]) => this.app.frame.toLonLat(x, z));
    this.changed('built');
  }

  // Tekenen -----------------------------------------------------------------

  start(kind: ToolKind, source?: Volume): void {
    if (this.tool?.kind === kind && !source) { this.cancel(); return; }
    if (this.app.screening.picking) this.app.screening.setPicking(false);
    this.select(null); this.app.activate(null);
    this.tool = { kind, points: [], hover: null, source };
    this.app.mode = 'tool';
    this.drawDraft(); this.app.refresh();
  }
  cancel(): void {
    const t = this.tool;
    if (!t) return;
    this.tool = null; if (this.app.mode === 'tool') this.app.mode = 'select';
    this.drawDraft(); this.app.refresh();
    // Wie het trekken van een snede afbreekt, komt terug in de snede waar hij vertrok.
    if (t.kind === 'cut' && this.app.ready && this.app.viewer.kind === 'plan') this.app.setView('section');
  }
  undo(): void { this.tool?.points.pop(); this.drawDraft(); this.app.refresh(); }
  get canFinish(): boolean { const t = this.tool; return Boolean(t) && !RULES[t!.kind].exact && t!.points.length >= RULES[t!.kind].min; }

  private spot(hit: Intersection): Spot {
    const { x, y, z } = hit.point, up = hit.object === this.app.viewer.terrain.surface ? 0 : y - this.app.groundY(x, z) - this.app.builtLift;
    return { x, z, up: up > 0.05 ? up : 0 };
  }
  async click(hit: Intersection): Promise<void> {
    const t = this.tool, h = this.app.frame.half;
    if (!t || Math.abs(hit.point.x) > h || Math.abs(hit.point.z) > h) return;
    const p = this.spot(hit), rule = RULES[t.kind], px = this.app.viewer.metresPerPixel(hit.point);
    const near = (q: Spot | undefined, n: number) => Boolean(q) && Math.hypot(q!.x - p.x, q!.z - p.z) < px * n;
    if (this.canFinish && (near(t.points[t.points.length - 1], 6) || (rule.closed && near(t.points[0], 12)))) { await this.finish(); return; }
    if (near(t.points[t.points.length - 1], 4)) return;
    t.points.push(p); t.hover = null;
    if (rule.exact && t.points.length >= rule.min) await this.finish(); else { this.drawDraft(); this.app.refresh(); }
  }
  hover(hit: Intersection | null): void { if (!this.tool) return; this.tool.hover = hit && this.spot(hit); this.drawDraft(); this.app.viewer.invalidate(); this.onDraft?.(); }

  private shape(t: Tool, live: boolean): Ring {
    const p = [...t.points, ...(live && t.hover ? [t.hover] : [])].map((q): [number, number] => [q.x, q.z]);
    return t.kind === 'rectangle' && p.length === 3 ? rectangle(p[0], p[1], p[2]) : p;
  }
  async finish(): Promise<void> {
    const t = this.tool;
    if (!t || t.points.length < RULES[t.kind].min) return;
    const r = this.shape(t, false), h = this.app.frame.half;
    if (RULES[t.kind].closed || t.kind === 'rectangle') {
      const fail = r.some(([x, z]) => Math.abs(x) > h || Math.abs(z) > h) ? 'De vorm valt deels buiten het gebied.' : selfIntersects(r) ? 'De omtrek kruist zichzelf. Neem een stap terug en teken opnieuw.' : Math.abs(signedArea(r)) < 1 ? 'Het vlak is kleiner dan 1 m².' : '';
      if (fail) { if (t.kind === 'rectangle') t.points.pop(); this.app.notify(fail, 'error'); this.drawDraft(); this.app.refresh(); return; }
    }
    // Kopiëren gaat door tot de gebruiker stopt, zodat een reeks gebouwen vlot geplaatst is.
    if (t.kind === 'copy') { const [at] = t.points; t.points = []; this.placeCopy(t.source!, at); return; }
    if (t.kind === 'cut') { this.tool = null; this.app.mode = 'select'; this.drawDraft(); this.app.setCut(sectionOf(r[0], r[1])); return; }
    const lonLat = r.map(([x, z]): LonLat => this.app.frame.toLonLat(x, z));
    this.cancel();
    if (t.kind === 'polygon' || t.kind === 'rectangle') { this.addVolume(r); return; }
    if (t.kind === 'distance' || t.kind === 'area') { this.addMeasure({ id: uid('m'), kind: t.kind, points: lonLat.map(([a, b], i) => [a, b, t.kind === 'area' ? 0 : t.points[i].up]), text: '' }); return; }
    if (t.kind === 'note') {
      const text = (await this.ask('Notitie', ''))?.trim();
      if (text) this.addMeasure({ id: uid('m'), kind: 'note', points: [[...lonLat[0], t.points[0].up]], text });
      return;
    }
    if (t.kind === 'zone-feature') { this.zoneFromFeature(t.points[0]); return; }
    const geometry: Geometry = t.kind === 'zone-point' ? { type: 'Point', coordinates: lonLat[0] } : t.kind === 'zone-line' ? { type: 'LineString', coordinates: lonLat } : { type: 'Polygon', coordinates: [[...lonLat, lonLat[0]]] };
    this.addZone(geometry, { Point: 'Punt', LineString: 'Lijn', Polygon: 'Vlak' }[geometry.type as 'Point']!, 'Zelf getekend');
  }

  /** Maten van wat getekend wordt, met het punt onder de muis erbij. */
  get draftText(): string {
    const t = this.tool;
    if (!t || !t.points.length) return '';
    const r = this.shape(t, true).map(([x, z]) => this.app.frame.metric(x, z));
    if (r.length < 2) return '';
    const l = r.reduce((s, p, i) => s + (i ? Math.hypot(p[0] - r[i - 1][0], p[1] - r[i - 1][1]) : 0), 0), last = r[r.length - 1], before = r[r.length - 2];
    if (t.kind === 'rectangle' && r.length === 4) return `${dec(Math.hypot(r[1][0] - r[0][0], r[1][1] - r[0][1]))} × ${dec(Math.hypot(r[2][0] - r[1][0], r[2][1] - r[1][1]))} m`;
    return [`${t.kind === 'cut' ? 'lengte' : 'zijde'} ${dec(Math.hypot(last[0] - before[0], last[1] - before[1]))} m`, r.length > 2 && (RULES[t.kind].closed ? `oppervlakte ${dec(Math.abs(signedArea(r)))} m²` : `samen ${dec(l)} m`)].filter(Boolean).join(' · ');
  }
  private lifted(p: Spot): P3 { return [p.x, this.app.groundY(p.x, p.z) + p.up + this.app.builtLift + 0.05, p.z]; }
  /** Draadmodel van de kopie onder de muis: grondvlak, dakrand en ribben. */
  private ghost(q: Volume, at: Spot): Path[] {
    const r = this.copyRing(q, at), h = this.app.frame.half, y = this.ground(r) + this.app.builtLift, color = r.some(([x, z]) => Math.abs(x) > h || Math.abs(z) > h) ? '#e5484d' : INK;
    const level = (up: number): Path => ({ points: [...r, r[0]].map(([x, z]): P3 => [x, y + up, z]), color });
    return [level(q.base + 0.1), level(eaves(q)), ...r.map(([x, z]): Path => ({ points: [[x, y + q.base, z], [x, y + eaves(q), z]], color }))];
  }
  private drawDraft(): void {
    const t = this.tool;
    if (!t) { this.draft.set([], []); this.app.viewer.invalidate(); return; }
    if (t.source) { this.draft.set(t.hover ? this.ghost(t.source, t.hover) : [], []); this.app.viewer.invalidate(); return; }
    const live = [...t.points, ...(t.hover ? [t.hover] : [])];
    let pts = live;
    if (t.kind === 'rectangle' && live.length === 3) pts = this.shape(t, true).map(([x, z]) => ({ x, z, up: 0 }));
    const closed = (RULES[t.kind].closed && pts.length > 2) || (t.kind === 'rectangle' && pts.length === 4);
    const path: Path = { points: pts.map((p) => this.lifted(p)), color: INK };
    if (closed) path.points.push(path.points[0]);
    // Een kruisje per vast punt, op vaste schermgrootte.
    const marks = t.points.flatMap((p): Path[] => { const [x, y, z] = this.lifted(p), k = this.app.viewer.metresPerPixel(new Vector3(x, y, z)) * 6; return [{ points: [[x - k, y, z - k], [x + k, y, z + k]], color: '#ffffff' }, { points: [[x - k, y, z + k], [x + k, y, z - k]], color: '#ffffff' }]; });
    this.draft.set([path, ...marks], []);
    this.app.viewer.invalidate();
  }

  // Metingen en notities ----------------------------------------------------

  private addMeasure(m: Measure): void { this.data.measures.push(m); const hidden = !this.data.showMeasures; this.data.showMeasures = true; this.changed(m.kind === 'area' || hidden ? 'all' : 'built'); }
  removeMeasure(m: Measure): void { this.data.measures = this.data.measures.filter((x) => x !== m); this.changed(m.kind === 'area' ? 'all' : 'built'); }
  async editMeasure(m: Measure): Promise<void> {
    const text = await this.ask(m.kind === 'note' ? 'Notitie' : 'Naam van de meting', m.text);
    if (text === null || (m.kind === 'note' && !text.trim())) return;
    m.text = text.trim(); this.changed('built');
  }
  private spots(m: Measure): Spot[] { return m.points.map(([lon, lat, up]) => { const [x, z] = this.app.frame.toScene(lon, lat); return { x, z, up }; }); }
  private within(p: { x: number; z: number }): boolean { const h = this.app.frame.half; return Math.abs(p.x) <= h && Math.abs(p.z) <= h; }
  measured(m: Measure): boolean { return this.spots(m).every((p) => this.within(p)); }
  /** Uitkomst in tekst; de eerste regel staat ook in het model. */
  result(m: Measure): string[] {
    if (m.kind === 'note') return [];
    const p = this.spots(m), { frame, hf } = this.app, flat = p.map((q) => frame.metric(q.x, q.z));
    const run = (closed: boolean) => flat.reduce((s, q, i) => { const o = flat[(i + flat.length - 1) % flat.length]; return i || closed ? s + Math.hypot(q[0] - o[0], q[1] - o[1]) : s; }, 0);
    if (m.kind === 'area') { const a = Math.abs(signedArea(flat)); return [a >= 10000 ? `${dec(a / 10000, 2)} ha` : `${dec(a, a < 100 ? 1 : 0)} m²`, `omtrek ${dec(run(true))} m`]; }
    let walk = 0;
    for (let i = 1; i < p.length; i++) {
      const a = p[i - 1], b = p[i], l = Math.hypot(flat[i][0] - flat[i - 1][0], flat[i][1] - flat[i - 1][1]), n = Math.min(500, Math.max(1, Math.ceil(l / hf.step)));
      let y = hf.sample(a.x, a.z);
      for (let k = 1; k <= n; k++) { const next = hf.sample(a.x + ((b.x - a.x) * k) / n, a.z + ((b.z - a.z) * k) / n); walk += Math.hypot(l / n, next - y); y = next; }
    }
    const top = (q: Spot) => hf.sample(q.x, q.z) + q.up, dh = top(p[p.length - 1]) - top(p[0]);
    return [`${dec(run(false))} m`, `langs het maaiveld ${dec(walk)} m`, `hoogteverschil ${dh > 0 ? '+' : ''}${dec(dh)} m`];
  }
  private rebuildOverlay(): void {
    const paths: Path[] = [], labels: Label[] = [], { app } = this;
    if (this.data.showMeasures) for (const m of this.data.measures) {
      if (!this.measured(m)) continue;
      const p = this.spots(m);
      if (m.kind === 'note') { labels.push({ at: this.lifted(p[0]), text: m.text, color: INK }); continue; }
      const loop = m.kind === 'area' ? [...p, p[0]] : p, points: P3[] = [];
      loop.forEach((b, i) => {
        const a = loop[i - 1];
        // Op het maaiveld volgt de lijn het reliëf; tussen hogere punten is ze recht.
        const n = a && !a.up && !b.up ? Math.min(200, Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / (app.frame.size / 250)))) : 1;
        for (let k = 1; a && k < n; k++) points.push(this.lifted({ x: a.x + ((b.x - a.x) * k) / n, z: a.z + ((b.z - a.z) * k) / n, up: 0 }));
        points.push(this.lifted(b));
      });
      paths.push({ points, color: MEASURE });
      const text = [m.text, this.result(m)[0]].filter(Boolean).join('\n');
      const c = m.kind === 'area' ? centroid(p.map((q) => [q.x, q.z])) : null, last = p[p.length - 1], mid = p.length === 2 ? { x: (p[0].x + last.x) / 2, z: (p[0].z + last.z) / 2, up: (p[0].up + last.up) / 2 } : last;
      labels.push({ at: this.lifted(c ? { x: c[0], z: c[1], up: 0 } : mid), text, color: MEASURE });
    }
    for (const z of this.data.zones) if (z.visible && z.geometry.type === 'Point') {
      const [x, y] = app.frame.toScene(z.geometry.coordinates[0], z.geometry.coordinates[1]);
      if (this.within({ x, z: y })) labels.push({ at: this.lifted({ x, z: y, up: 0 }), text: `${z.name}\n${dec(z.radius, 0)} m vogelvlucht`, color: z.color });
    }
    this.cutMarks(paths, labels);
    this.overlay.set(paths, labels);
  }
  /** Eigen snedelijn: in het plan een lijn met de kijkrichting aan beide einden, in de snede enkel de letters. */
  private cutMarks(paths: Path[], labels: Label[]): void {
    const s = this.app.cutLine, h = this.app.frame.half;
    if (!s) return;
    const inside = ([x, z]: [number, number]) => Math.abs(x) <= h && Math.abs(z) <= h, front = this.app.viewer.kind === 'section', tick = Math.min(h * 0.06, s.length * 0.12);
    const at = ([x, z]: [number, number], ahead: number): P3 => this.lifted({ x: x + s.look[0] * ahead, z: z + s.look[1] * ahead, up: 0 });
    // Net achter het snijvlak, anders valt de letter zelf weg.
    for (const [p, text] of [[s.a, 'A'], [s.b, 'B']] as const) if (inside(p)) labels.push({ at: at(p, front ? h * 0.002 : 0), text, color: CUT });
    if (front) return;
    const n = Math.min(200, Math.max(1, Math.ceil(s.length / (h / 125)))), line: P3[] = [];
    for (let i = 0; i <= n; i++) { const p: [number, number] = [s.a[0] + ((s.b[0] - s.a[0]) * i) / n, s.a[1] + ((s.b[1] - s.a[1]) * i) / n]; if (inside(p)) line.push(at(p, 0)); }
    paths.push({ points: line, color: CUT });
    for (const p of [s.a, s.b]) if (inside(p)) paths.push({ points: [at(p, 0), at(p, tick)], color: CUT });
  }

  // Afstandszones -----------------------------------------------------------

  private addZone(geometry: Geometry, name: string, source: string): void {
    const n = this.data.zones.filter((z) => z.name.startsWith(name)).length;
    this.data.zones.push({ id: uid('z'), name: n ? `${name} ${n + 1}` : name, source, geometry, radius: 400, color: ZONE_COLORS[this.data.zones.length % ZONE_COLORS.length], visible: true });
    this.changed();
  }
  removeZone(z: Zone): void { this.data.zones = this.data.zones.filter((x) => x !== z); this.changed(); }
  /** Zone rond alle objecten van een laag. De ligging wordt overgenomen en volgt latere wijzigingen in de laag niet. */
  zoneFromLayer(l: LayerState): void {
    const geometries = (l.features ?? []).flatMap((f) => (f.geometry ? [f.geometry] : []));
    if (geometries.length) this.addZone(structuredClone({ type: 'GeometryCollection', geometries }), l.config.title, `${geometries.length} objecten uit ${l.config.title}`);
  }
  private zoneFromFeature(p: Spot): void {
    const { frame, viewer, osm, layers } = this.app, at = [shapeOf({ points: [frame.metric(p.x, p.z)] })];
    const reach = viewer.metresPerPixel(new Vector3(p.x, 0, p.z)) * 14;
    let best: { d: number; geometry: Geometry; name: string; source: string } | null = null;
    for (const l of [...layers].reverse()) {
      if (!l.config.visible || !l.features) continue;
      distances(at, this.shapesOf(l.features), reach).forEach((d, i) => { const f = l.features![i]; if (d < (best?.d ?? Infinity)) best = { d, geometry: f.geometry!, name: String(f.properties.naam ?? f.properties.name ?? f.id ?? l.config.title), source: `Object uit ${l.config.title}` }; });
    }
    if (!best && this.app.settings.buildings) {
      const b = osm?.buildings.find((q) => q.polygons.some((r) => pointInRing(p.x, p.z, r[0])));
      if (b) best = { d: 0, name: b.name, source: 'Gebouw', geometry: { type: 'MultiPolygon', coordinates: b.polygons.map((r) => r.map((q) => [...q, q[0]].map(([x, z]) => frame.toLonLat(x, z)))) } };
    }
    if (best) this.addZone(structuredClone(best.geometry), best.name, best.source); else this.app.notify('Hier ligt geen gebouw of object uit een zichtbare vectorlaag.');
  }
  private metricOf = (lon: number, lat: number): [number, number] => { const { frame } = this.app; return frame.metric(...frame.toScene(lon, lat)); };
  /** Vormen van een lijst gebouwen of objecten, een keer berekend per geladen lijst. */
  private shapesOf(source: readonly (Building | { geometry: Geometry | null })[]): Shape[] {
    let s = this.shapes.get(source);
    if (!s) this.shapes.set(source, (s = source.map((q) => ('polygons' in q ? shapeOf({ polygons: q.polygons.map((r) => r.map((w) => w.map(([x, z]) => this.app.frame.metric(x, z)))) }) : q.geometry ? fromGeometry(q.geometry, this.metricOf) : shapeOf({})))));
    return s;
  }
  private near(z: Zone, source: readonly (Building | { geometry: Geometry | null })[]): boolean[] {
    let m = this.flags.get(source);
    if (!m) this.flags.set(source, (m = new Map()));
    const key = `${z.id}|${z.radius}`;
    let f = m.get(key);
    if (!f) { if (m.size > 60) m.clear(); m.set(key, (f = distances([fromGeometry(z.geometry, this.metricOf)], this.shapesOf(source), z.radius).map(Number.isFinite))); }
    return f;
  }
  /** Kleur per gebouw dat geheel of gedeeltelijk in een zichtbare zone ligt. */
  tints(): Map<string, string> {
    const out = new Map<string, string>(), { osm, layers } = this.app;
    for (const z of this.data.zones) if (z.visible) {
      if (osm) this.near(z, osm.buildings).forEach((on, i) => { if (on) out.set(osm.buildings[i].id, z.color); });
      for (const l of layers) if (l.features && l.config.extrude?.enabled) this.near(z, l.features).forEach((on, i) => { if (on) out.set(`${l.config.id}/${l.features![i].id ?? i}`, z.color); });
    }
    return out;
  }
  counts(z: Zone): ZoneCount[] {
    const { osm, layers, settings, frame } = this.app, out: ZoneCount[] = [];
    if (osm && settings.buildings) {
      const f = this.near(z, osm.buildings), on = new Set(osm.buildings.filter((_, i) => f[i]).map((b) => b.id)), shown = this.app.shownBuildings(), hit = shown.filter((b) => on.has(b.id));
      const area = (r: Ring) => Math.abs(signedArea(r.map(([x, q]) => frame.metric(x, q))));
      out.push({ title: 'Gebouwen', inside: hit.length, total: shown.length, footprint: hit.reduce((t, b) => t + b.polygons.reduce((s, r) => s + r.reduce((k, w, i) => k + (i ? -1 : 1) * area(w), 0), 0), 0) });
    }
    for (const l of layers) if (l.config.visible && l.features?.length) out.push({ title: l.config.title, inside: this.near(z, l.features).filter(Boolean).length, total: l.features.length });
    return out;
  }
  /** Loopt de zone buiten het model, dan is daar niets geteld. */
  spills(z: Zone): boolean { const b = fromGeometry(z.geometry, this.metricOf).box, h = this.app.frame.half; return b[0] - z.radius < -h || b[1] - z.radius < -h || b[2] + z.radius > h || b[3] + z.radius > h; }

  drape(): DrapePart[] {
    const { frame } = this.app, zones = this.data.zones.filter((z) => z.visible), areas = this.data.showMeasures ? this.data.measures.filter((m) => m.kind === 'area' && this.measured(m)) : [];
    const out: DrapePart[] = [];
    if (zones.length) out.push({ title: 'Afstandszones', draw: (ctx) => {
      const n = Math.min(2048, ctx.canvas.width), [ex] = frame.metric(frame.half, 0), [, nz] = frame.metric(0, -frame.half), sx = n / 2 / ex, sy = n / 2 / nz;
      const canvas = () => { const c = document.createElement('canvas'); c.width = c.height = n; return c; };
      const full = canvas(), core = canvas();
      for (const z of zones) {
        const s = fromGeometry(z.geometry, this.metricOf), edge = Math.max(1.5, frame.size / 400);
        // Een dikke lijn met ronde hoeken is precies de zone op gelijke afstand.
        const stamp = (c: HTMLCanvasElement, r: number) => {
          const g = c.getContext('2d')!;
          g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1; g.clearRect(0, 0, n, n);
          g.setTransform(sx, 0, 0, -sy, n / 2, n / 2);
          g.fillStyle = g.strokeStyle = z.color; g.lineWidth = Math.max(0.01, 2 * r); g.lineCap = g.lineJoin = 'round';
          const trace = (q: Ring, close: boolean) => { q.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); if (close) g.closePath(); };
          for (const [x, y] of s.points) { g.beginPath(); g.arc(x, y, Math.max(0.01, r), 0, 7); g.fill(); }
          for (const l of s.lines) { g.beginPath(); trace(l, false); g.stroke(); }
          for (const p of s.polygons) { g.beginPath(); for (const q of p) trace(q, true); g.fill('evenodd'); g.stroke(); }
          return g;
        };
        const g = stamp(full, z.radius); stamp(core, Math.max(0, z.radius - edge));
        ctx.globalAlpha = 0.2; ctx.drawImage(full, 0, 0, ctx.canvas.width, ctx.canvas.height);
        g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'destination-out'; g.drawImage(core, 0, 0);
        ctx.globalAlpha = 1; ctx.drawImage(full, 0, 0, ctx.canvas.width, ctx.canvas.height);
        stamp(core, edge / 2); ctx.drawImage(core, 0, 0, ctx.canvas.width, ctx.canvas.height);
      }
    } });
    if (areas.length) out.push({ title: 'Gemeten vlakken', draw: (ctx) => {
      const k = ctx.canvas.width / frame.size;
      ctx.fillStyle = MEASURE; ctx.globalAlpha = 0.28;
      for (const m of areas) { ctx.beginPath(); this.spots(m).forEach((p, i) => (i ? ctx.lineTo((p.x + frame.half) * k, (p.z + frame.half) * k) : ctx.moveTo((p.x + frame.half) * k, (p.z + frame.half) * k))); ctx.closePath(); ctx.fill(); }
      ctx.globalAlpha = 1;
    } });
    return out;
  }

  // Standpunten -------------------------------------------------------------

  /** Hoogte gaat mee op absoluut peil, ligging in lengte en breedte. */
  private pose(p: ViewPoint['pose'], save: boolean): ViewPoint['pose'] {
    const { frame, hf } = this.app;
    const move = ([x, y, z]: P3): P3 => { if (save) { const [lon, lat] = frame.toLonLat(x, z); return [lon, y + hf.min, lat]; } const [a, b] = frame.toScene(x, z); return [a, y - hf.min, b]; };
    return { ...p, position: move(p.position), target: move(p.target) };
  }
  framing(): ViewPoint['pose'] { return this.pose(this.app.viewer.framing, true); }
  /** Zet de camera op een bewaarde stand, zonder vlucht. */
  land(p: ViewPoint['pose']): void { this.app.viewer.fly(this.pose(p, false), this.app.settings.size, 0); }
  addView(): ViewPoint {
    const { settings: s, viewer, section } = this.app;
    const v: ViewPoint = { id: uid('s'), name: `Standpunt ${this.data.views.length + 1}`, pose: this.pose(viewer.pose, true), date: s.date, time: s.time, section, variant: this.data.active, compare: this.comparing ? this.data.other : null, split: s.era.split, cut: viewer.kind === 'section' ? this.data.cut : null };
    this.data.views.push(v); this.changed('list');
    return v;
  }
  removeView(v: ViewPoint): void { this.data.views = this.data.views.filter((x) => x !== v); this.changed('list'); }
  moveView(v: ViewPoint, d: number): void { const l = this.data.views, i = l.indexOf(v), j = i + d; if (j < 0 || j >= l.length) return; l.splice(i, 1); l.splice(j, 0, v); this.changed('list'); }
  /** Een standpunt hoort bij een gebied; elders heeft het geen zin. */
  reachable(v: ViewPoint): boolean { const [x, , z] = this.pose(v.pose, false).target; return this.app.ready && Math.hypot(x, z) < this.app.frame.size; }
  show(v: ViewPoint, seconds: number): void {
    const { app, data } = this, known = (id: string) => !id || Boolean(this.variant(id));
    app.settings.date = v.date; app.settings.time = v.time; app.section = v.section; app.playing = false; app.viewer.spin = 0;
    const active = known(v.variant) ? v.variant : '', other = v.compare !== null && known(v.compare) && v.compare !== active ? v.compare : null;
    if (active !== data.active || other !== (this.comparing ? data.other : null)) {
      data.active = active; data.compare = other !== null;
      if (other !== null) { data.other = other; app.settings.era.compare = false; }
      this.select(null); this.changed();
    }
    if (other !== null) app.settings.era.split = v.split;
    // Enkel een snedezicht brengt zijn lijn mee; andere standpunten laten de huidige lijn staan.
    if (v.pose.kind === 'section') { data.cut = v.cut ?? null; this.store(); }
    app.viewer.fly(this.pose(v.pose, false), app.settings.size, seconds);
    app.updateSection(); app.updateSun(); app.save(); app.refresh();
  }

  // Bewaren -----------------------------------------------------------------

  /**
   * Werkt het model bij na een wijziging en bewaart alles. De terreinkaart hertekenen is het traagst:
   * 'built' slaat dat over als enkel volumes of gebouwen wijzigen, 'list' raakt het model niet aan.
   */
  changed(scope: 'all' | 'built' | 'list' = 'all'): void {
    this.version++;
    this.store();
    if (this.app.ready && scope !== 'list') { this.app.rebuildBuildings(); if (scope === 'all') this.app.paint(); else this.redraw(); this.app.updateSection(); this.sun(); }
    this.app.refresh();
  }
  /** De zonurenkaart hangt af van de volumes; ze wordt pas herrekend als het even stil is. */
  private sun(): void { if (this.app.settings.analysis !== 'sun') return; clearTimeout(this.sunTimer); this.sunTimer = window.setTimeout(() => void this.app.updateAnalysis(), 900); }
  store(): void {
    if (this.app.guest) return;
    if (storeDesign(this.data)) { this.warned = false; return; }
    if (!this.warned) { this.warned = true; this.app.notify('Het ontwerp past niet in de opslag van deze browser. Bewaar het project als bestand, anders gaat het verloren bij het sluiten.', 'error'); }
  }
  load(d: DesignData | null): void { this.cancel(); this.select(null); this.data = d ?? emptyDesign(); this.changed(); }
  redraw(): void { this.rebuildOverlay(); this.drawDraft(); }
  /** Bovenkant van een volume, voor een beschrijving in tekst. */
  static describe(q: Volume): string { return `${q.floors} ${q.floors === 1 ? 'bouwlaag' : 'bouwlagen'}, gevel ${dec(eaves(q))} m`; }
}

const dec = (v: number, d = 1): string => v.toLocaleString('nl-BE', { maximumFractionDigits: d, minimumFractionDigits: d });
