import { BufferAttribute, BufferGeometry, CanvasTexture, DoubleSide, FrontSide, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, SRGBColorSpace, Sprite, SpriteMaterial, Vector3, type Intersection, type Object3D } from 'three';
import { chord, depth, sectionOf, slideRange, slideTo, type Section } from './scene/section';
import { catchment, colorize, derive, hydrology, legendFor, streams, sunHours, type AnalysisKind, type Hydrology, type Legend } from './geo/analysis';
import { autoInterval, buildContours, type Contour } from './geo/contours';
import { DHMV_DSM, DHMV_SOURCE, DHMV_WCS, heightfieldFromGeoTiff, inFlanders, loadTerrarium, loadWcs, type WcsConfig } from './geo/elevation';
import { Frame, fromLonLat, toLonLat } from './geo/frame';
import { flatHeightfield, type Heightfield } from './geo/heightfield';
import { cachedOsm, loadOsm, measureHeight, pointInRing, type Building, type OsmData, type Ring } from './data/osm';
import { buildingAddress, loadGrb, onBlock, scenePolygons } from './data/grb';
import { addAbroad, findTrees, GREEN_SOURCE, loadGreen, type Green } from './data/green';
import { extensionOf, isSidecar, MODEL_EXTENSIONS, readModel } from './models/load';
import { ModelItem } from './models/item';
import { BuildingMesh, buildingsUnder } from './scene/buildings';
import { Drape, THEMES, type DrapePart } from './scene/drape';
import { annotate } from './scene/annotate';
import { readDesign, type DesignData } from './design/data';
import { Design } from './design/design';
import { RainFlow, SunPaths } from './scene/live';
import { isTree, MAX as MAX_TREES, plantTrees, random, treeId, TreeMesh, treesAt, type Tree } from './scene/trees';
import { sunPosition } from './scene/sun';
import { Viewer, type ViewKind } from './scene/viewer';
import { Screening, type Part, type Scope } from './screening/screening';
import { eraDefaults, TimeTravel, type EraSettings, type Side } from './time/travel';
import { defaultExtrude, defaultVector } from './services/capabilities';
import { featureInfo, renderRaster } from './services/raster';
import { looksLikeHeight, loadVector, numericAttributes, parseGeoJson } from './services/vector';
import { layerKey, readArea } from './services/sets';
import type { SharedView } from './services/share';
import type { Feature, LayerCandidate, LayerConfig } from './services/types';

export interface Settings {
  lon: number; lat: number; size: number;
  elevation: 'auto' | 'terrarium' | 'wcs' | 'file' | 'flat'; detail: number; wcs: WcsConfig;
  exaggeration: number; smoothing: number; contours: boolean; interval: number;
  buildings: boolean; fallbackHeight: number; osm: boolean;
  /** Waar gebouwen, wegen en groen in Vlaanderen vandaan komen. Daarbuiten is het altijd OpenStreetMap. */
  source: 'vlaanderen' | 'osm';
  trees: boolean; analysis: AnalysisKind; analysisOpacity: number; streams: boolean; flood: boolean; floodLevel: number; explode: number; sunPaths: boolean;
  theme: string; date: string; time: number; shadows: boolean; block: boolean;
  /** Tijdreis: periodes en weergave. */
  era: EraSettings;
}
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export const defaults = (): Settings => ({
  lon: 3.2649, lat: 50.828, size: 1000, elevation: 'auto', detail: 513, wcs: { ...DHMV_WCS }, exaggeration: 1, smoothing: 1, contours: true, interval: 0,
  buildings: true, fallbackHeight: 7, osm: true, source: 'vlaanderen', trees: true, analysis: 'none', analysisOpacity: 0.85, streams: false, flood: false, floodLevel: 0, explode: 0, sunPaths: false, theme: 'maquette', date: `${today().slice(0, 4)}-06-21`, time: 15, shadows: true, block: true, era: eraDefaults(),
});

export interface LayerState {
  config: LayerConfig; status: 'idle' | 'loading' | 'ready' | 'error'; message?: string;
  raster?: HTMLCanvasElement; features?: Feature[]; fileFeatures?: Feature[]; attributes?: string[]; mesh?: BuildingMesh;
  /** Zelfde laag, rechts van de schuiflijn tussen varianten. */
  twin?: BuildingMesh;
}
interface StoredFile { name: string; data: string }
/** Wacht even op iets dat meestal bijna klaar is, zodat het model niet twee keer na elkaar opgebouwd wordt. Geeft true als het op tijd was. */
const soon = (p: Promise<unknown>, ms = 300): Promise<boolean> => Promise.race([p.then(() => true, () => true), new Promise<boolean>((r) => { setTimeout(() => r(false), ms); })]);
interface ProjectFile {
  app: 'terreinmodel'; version: 1; settings: Settings; hidden: string[]; edits: Record<string, number>; layers: (LayerConfig & { features?: Feature[] })[];
  study?: { scope: Scope; parts: Part[] };
  design?: DesignData;
  models: { files: StoredFile[]; scale: number; up: 'y' | 'z'; offset: number; placement: 'ground' | 'absolute'; white: boolean; replaceBelow: boolean; lon: number; lat: number; rotation: number; variant?: string }[];
}
export interface Selection { type: 'building'; building: Building; source: string }
export interface InfoResult { lon: number; lat: number; lambert: [number, number]; elevation: number; slope: number; layers: { title: string; text: string }[]; pending: boolean }

const STORE = 'terreinmodel.v1';
/** Werk van voor de keuze tussen bronnen: verwijst het naar gebouwen uit OpenStreetMap, dan blijft dat de bron. */
export const sourceFor = (ids: string[]): Settings['source'] => (ids.some((id) => /^(way|relation)\//.test(id)) ? 'osm' : 'vlaanderen');
/** Waarde van het hoogteveld als de hoogte uit het oppervlaktemodel komt. */
export const MEASURED = '__dsm';
let layerCounter = 0;

export class App {
  settings: Settings = defaults();
  layers: LayerState[] = [];
  models: ModelItem[] = [];
  osm: OsmData | null = null;
  frame: Frame;
  hf: Heightfield;
  contours: Contour[] = [];
  hidden = new Set<string>();
  edits: Record<string, number> = {};
  selection: Selection | null = null;
  /** Aangeklikte boom. */
  tree: Tree | null = null;
  activeModel: ModelItem | null = null;
  info: InfoResult | null = null;
  mode: 'select' | 'place' | 'study' | 'tool' = 'select';
  readonly screening = new Screening(this);
  readonly era = new TimeTravel(this);
  readonly design: Design;
  ready = false;
  busy = 0;
  readonly viewer: Viewer;
  private raw: Heightfield;
  /** Lidar-oppervlaktemodel, enkel in Vlaanderen. */
  surface: Heightfield | null = null;
  private readonly heights = new Map<string, number | null>();
  private elevationFile: { buffer: ArrayBuffer; name: string } | null = null;
  private readonly files = new Map<string, File[]>();
  private readonly osmMesh = new BuildingMesh('gebouwen');
  /** Gebouwen en bomen rechts van de schuiflijn tussen varianten; enkel zichtbaar tijdens het tekenen van die kant. */
  private readonly twin = new Group();
  private readonly osmTwin = new BuildingMesh('gebouwen');
  private readonly treeTwin = new TreeMesh();
  private readonly drape: Drape;
  private second: Drape | null = null;
  trees: Tree[] = [];
  private readonly treeMesh = new TreeMesh();
  readonly rain = new RainFlow();
  private readonly paths = new SunPaths();
  private readonly plates = new Group();
  private readonly cap = new Mesh(new BufferGeometry(), new MeshBasicMaterial({ color: '#b9ae9b', side: DoubleSide }));
  private readonly flood = new Mesh(new PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new MeshStandardMaterial({ color: '#3f86ad', transparent: true, opacity: 0.6, roughness: 0.25, depthWrite: false }));
  private hydro: Hydrology | null = null;
  private overlay: { canvas: HTMLCanvasElement; legend: Legend } | null = null;
  private overlayAbort = new AbortController();
  basin: { mask: Uint8Array; area: number } | null = null;
  /** Punt in lengte en breedte waarvoor het afstroomgebied bepaald is. */
  basinAt: [number, number] | null = null;
  /** Plaats van de snede van west naar oost, als er geen eigen lijn is. */
  section = 0;
  private cutMarks: '' | 'lijn' | 'letters' = '';
  playing = false;
  private abort = new AbortController();
  private infoAbort = new AbortController();
  private readonly layerAborts = new Map<string, AbortController>();

  constructor(container: HTMLElement, private readonly changed: () => void, readonly notify: (text: string, kind?: 'info' | 'error') => void) {
    this.restore();
    this.viewer = new Viewer(container);
    this.drape = new Drape(Math.min(4096, this.viewer.renderer.capabilities.maxTextureSize));
    this.frame = new Frame(this.settings.lon, this.settings.lat, this.settings.size);
    this.raw = this.hf = flatHeightfield(this.settings.size);
    this.design = new Design(this);
    if (this.unsourced) this.settings.source = sourceFor(this.design.data.variants.flatMap((v) => v.removed));
    this.twin.add(this.osmTwin.mesh, this.treeTwin.mesh); this.twin.visible = false;
    this.viewer.content.add(this.osmMesh.mesh, this.treeMesh.mesh, this.design.group);
    this.cap.visible = this.flood.visible = false;
    this.cap.name = 'snedevlak'; this.flood.name = 'waterpeil';
    this.viewer.scene.add(this.plates, this.rain.lines, this.paths.group, this.cap, this.flood, this.screening.outline, this.twin, this.design.overlay.group, this.design.draft.group, this.design.sizes.group);
    this.viewer.onSide = (side) => this.dress(side);
    this.viewer.onFrame = () => { this.design.overlay.fit(this.viewer); this.design.draft.fit(this.viewer); this.design.fitSize(); };
    this.viewer.onMove = (e) => { this.pointer = this.mode === 'tool' ? e : null; };
    this.viewer.onTick = (dt) => this.tick(dt);
    this.viewer.onClick = (e) => void this.click(e);
    this.viewer.gizmo.addEventListener('objectChange', () => { if (this.activeModel) this.settle(this.activeModel); else this.design.drag(); });
    this.viewer.gizmo.addEventListener('mouseUp', () => { if (this.activeModel) { this.rebuildBuildings(); this.changed(); } else this.design.drop(); });
  }

  // Gebied en terrein -------------------------------------------------------

  async generate(): Promise<void> {
    this.abort.abort();
    this.abort = new AbortController();
    const { signal } = this.abort;
    const s = this.settings;
    const previous = this.frame;
    this.frame = new Frame(s.lon, s.lat, s.size);
    const moved = previous.lon !== s.lon || previous.lat !== s.lat || previous.size !== s.size;
    if (moved) {
      // Opgeladen gebouwen blijven op hun geografische plek staan.
      for (const m of this.models) { const [lon, lat] = previous.toLonLat(m.object.position.x, m.object.position.z); const [x, z] = this.frame.toScene(lon, lat); m.object.position.x = x; m.object.position.z = z; }
      this.surface = null; this.sourceNote = ''; this.heights.clear(); this.design.cancel(); this.design.select(null); this.screening.reset(); this.era.reset();
      this.osm = this.grb = null; if (!this.landing) this.preferGrb = false; this.osmDate = null; this.trees = []; this.selection = this.tree = null; this.info = null; this.basin = null;
      for (const l of this.layers) { l.raster = undefined; l.features = undefined; this.dropMesh(l); }
    }
    this.save();
    this.busy++; this.changed();
    const surface = inFlanders(s.lon, s.lat) && !this.surface
      ? loadWcs(DHMV_DSM, this.frame, Math.min(1601, s.size + 1), signal).then((d) => { if (!signal.aborted) this.surface = d; }).catch((e) => { if (!signal.aborted) this.notify(`Oppervlaktemodel: ${message(e)} Gebouwhoogtes worden geschat.`); })
      : Promise.resolve();
    // Waren de gemeten hoogtes er al toen het model voor het eerst werd opgebouwd?
    let measured = false;
    const elevation = this.loadElevation(signal).then((hf) => { this.raw = hf; }).catch((e) => {
      if (signal.aborted) return;
      this.raw = flatHeightfield(s.size);
      this.notify(`Hoogtedata: ${message(e)} Het terrein is vlak weergegeven.`, 'error');
    }).then(() => soon(surface)).then(() => { if (!signal.aborted) { measured = Boolean(this.surface); this.ready = true; this.plant(); this.rebuildTerrain(); if (moved || !this.framed) { this.aim(); this.viewer.frameArea(s.size, this.height); this.framed = true; } const { landing } = this; this.landing = null; landing?.(); } });
    // Het model wacht niet op OpenStreetMap: gebouwen, wegen en groen komen erbij zodra ze er zijn.
    if (s.osm || s.buildings || s.trees) void this.surroundings(signal); else this.osmState = 'idle';
    await Promise.all([elevation, surface.then(async () => { await elevation; if (signal.aborted || (measured && !this.layers.length)) return; if (!measured) { this.heights.clear(); this.plant(); } for (const l of this.layers) this.suggestHeight(l); this.rebuildBuildings(); }), ...this.layers.map((l) => this.loadLayer(l))]);
    this.busy--;
    if (!signal.aborted) { if (s.analysis === 'sun') void this.updateAnalysis(); this.changed(); if (s.era.on) void this.era.start(); } else this.changed();
  }
  private framed = false;
  /** Eenmalige afwerking zodra het terrein er staat, vooral de camerastand van een gedeeld beeld. */
  private landing: (() => void) | null = null;
  refresh(): void { this.changed(); }

  // Omgeving ----------------------------------------------------------------

  osmState: 'idle' | 'loading' | 'ready' | 'failed' = 'idle';
  /** Tijdstip van de getoonde gegevens uit OpenStreetMap. */
  osmDate: number | null = null;
  /** De getoonde gebouwen horen uit het GRB te komen, bijvoorbeeld omdat een gedeeld beeld ze zo toont. */
  preferGrb = false;
  private grb: OsmData | null = null;
  private osmTimer = 0;

  /**
   * Laadt gebouwen, wegen en groen. Volgorde: wat de browser al heeft, dan in Vlaanderen het GRB dat meestal binnen een seconde
   * antwoordt, en op de achtergrond OpenStreetMap. Lukt dat laatste niet, dan volgen nog twee stille pogingen.
   */
  private async surroundings(signal: AbortSignal, fresh = false, attempt = 0): Promise<void> {
    const s = this.settings, { frame } = this, flemish = inFlanders(s.lon, s.lat);
    clearTimeout(this.osmTimer);
    this.osmState = 'loading'; this.changed();
    if (flemish && s.source === 'vlaanderen' && ((await this.flemish(signal, attempt)) || signal.aborted)) return;
    const kept = fresh ? null : await cachedOsm(frame, s.fallbackHeight);
    if (signal.aborted) return;
    if (flemish && !this.grb && (!kept || this.preferGrb || this.grbIds().length)) {
      void loadGrb(frame, s.fallbackHeight, signal).then((d) => { if (!signal.aborted && d.buildings.length + d.areas.reduce((n, a) => n + a.polygons.length, 0)) { this.grb = d; this.adopt(this.osm ?? d); } }).catch((e) => { if (!signal.aborted) console.warn('GRB', message(e)); });
    }
    try {
      const { data, date } = kept ?? (await loadOsm(frame, s.fallbackHeight, signal));
      if (signal.aborted) return;
      this.osmState = 'ready'; this.osmDate = date;
      this.adopt(data);
    } catch (e) {
      if (signal.aborted) return;
      console.warn('OpenStreetMap', message(e));
      this.osmState = 'failed';
      const old = this.osm && this.osm.source !== 'grb' ? null : await cachedOsm(frame, s.fallbackHeight, Infinity);
      if (signal.aborted) return;
      if (old) { this.osmDate = old.date; this.adopt(old.data); }
      if (!attempt) {
        if (flemish || old) this.notify(old ? 'OpenStreetMap antwoordt niet. De app toont de gegevens die deze browser eerder bewaarde.' : 'OpenStreetMap antwoordt niet. Gebouwen, wegen en water komen uit het GRB; bomen en groen volgen als een nieuwe poging lukt.');
        else this.notify(`De gebouwen, bomen en wegen uit OpenStreetMap zijn niet geladen. De app probeert het straks opnieuw. ${message(e)}`, 'error');
      }
      if (attempt < 2) this.osmTimer = window.setTimeout(() => { if (!signal.aborted) void this.surroundings(signal, true, attempt + 1); }, attempt ? 60000 : 20000);
      this.changed();
    }
  }
  /** Waarom de Vlaamse bronnen niet volledig zijn. */
  sourceNote = '';
  /**
   * Bouwt de omgeving op uit het GRB, het Wegenregister en de Groenkaart. Geeft false als het gebied buiten Vlaanderen ligt
   * of als het GRB niet antwoordt; dan neemt OpenStreetMap over.
   */
  private async flemish(signal: AbortSignal, attempt: number): Promise<boolean> {
    const s = this.settings, { frame } = this;
    this.sourceNote = '';
    const early = this.osm?.source === 'grb' && !this.osm.abroad ? this.osm : null;
    const grbs = early ? Promise.resolve(early) : loadGrb(frame, s.fallbackHeight, signal);
    const greens = loadGreen(frame, signal).catch((e) => { if (!signal.aborted) console.warn('Groenkaart', message(e)); return null; });
    // Gebouwen en wegen staan er al terwijl het groen nog komt.
    void grbs.then(async (d) => { if (await soon(greens)) return; if (!signal.aborted && d.buildings.length) this.adopt(d); }, () => {});
    let d: OsmData;
    try { d = await grbs; } catch (e) { if (!signal.aborted) console.warn('GRB', message(e)); return false; }
    const green = await greens;
    if (signal.aborted) return true;
    const empty = !d.buildings.length && !d.areas.some((a) => a.polygons.length);
    if (green ? green.outside > 0.995 : empty) return false;
    this.osmDate = null;
    if (green) d = { ...d, green };
    this.adopt(d);
    if (!green) {
      this.osmState = 'failed'; this.sourceNote = 'De Groenkaart antwoordt niet. Bomen en groen ontbreken nog.';
      if (!attempt) this.notify('De Groenkaart antwoordt niet. Bomen en groen volgen als een nieuwe poging lukt.');
      if (attempt < 2) this.osmTimer = window.setTimeout(() => { if (!signal.aborted) void this.surroundings(signal, true, attempt + 1); }, attempt ? 60000 : 20000);
      this.changed(); return true;
    }
    // Aan de grens vult OpenStreetMap het deel buiten Vlaanderen aan. Op zee levert dat niets op, maar het stoort ook niet.
    if (green.outside > 0.005) {
      try {
        const { data, date } = (await cachedOsm(frame, s.fallbackHeight)) ?? (await loadOsm(frame, s.fallbackHeight, signal));
        if (signal.aborted) return true;
        this.osmDate = date; this.adopt(addAbroad(d, data));
      } catch (e) {
        if (signal.aborted) return true;
        console.warn('OpenStreetMap', message(e));
        this.osmState = 'failed'; this.sourceNote = 'Een deel van het gebied ligt buiten Vlaanderen of op zee. OpenStreetMap antwoordt niet, dus gebouwen en wegen buiten Vlaanderen ontbreken.';
        if (!attempt) this.notify('OpenStreetMap antwoordt niet. Gebouwen en wegen buiten Vlaanderen ontbreken nog.');
        if (attempt < 2) this.osmTimer = window.setTimeout(() => { if (!signal.aborted) void this.surroundings(signal, true, attempt + 1); }, attempt ? 60000 : 20000);
        this.changed(); return true;
      }
    }
    this.osmState = 'ready'; this.changed();
    return true;
  }
  /** Wisselt tussen de Vlaamse bronnen en OpenStreetMap. */
  async setSource(source: Settings['source']): Promise<void> {
    this.settings.source = source; this.save();
    this.osm = null; this.preferGrb = false;
    if (this.ready) await this.surroundings(this.abort.signal); else this.changed();
  }
  get flanders(): boolean { return inFlanders(this.settings.lon, this.settings.lat); }
  /** Bomen uit de Groenkaart met de hoogte uit de lidar, en uit OpenStreetMap waar die de bron is. */
  private plant(): void {
    const d = this.osm;
    this.tree = null;
    if (!d) { this.trees = []; return; }
    const rest = plantTrees(d, this.frame.half), { surface } = this;
    const height = surface && this.canMeasure ? (x: number, z: number) => surface.sample(x, z) - this.raw.sample(x, z) : null;
    this.trees = d.green ? [...findTrees(d.green, height, d.buildings, random(11), MAX_TREES - Math.min(rest.length, MAX_TREES / 2)), ...rest] : rest;
  }
  /** Gebouwen uit het GRB die verborgen, gesloopt of aangepast zijn. */
  private grbIds(): string[] { return [...this.hidden, ...Object.keys(this.edits), ...this.design.data.variants.flatMap((v) => v.removed)].filter((id) => id.startsWith('grb/')); }
  /** Zet nieuwe omgevingsgegevens in het model. Zijn er al GRB-gebouwen bewerkt, dan blijven die staan en komt enkel de rest uit OpenStreetMap. */
  private adopt(d: OsmData): void {
    const { grb } = this;
    if (grb && d !== grb && !d.source) {
      const ids = new Set(this.grbIds());
      if (this.preferGrb || grb.buildings.some((b) => ids.has(b.id))) d = { ...d, buildings: grb.buildings, source: 'mixed' };
    }
    if (d === this.osm) return;
    this.osm = d; if (this.ready) this.plant();
    if (this.selection && /^(grb|way|relation)\//.test(this.selection.building.id) && !d.buildings.some((b) => b.id === this.selection!.building.id)) this.selection = null;
    if (this.ready) { this.rebuildBuildings(); this.paint(); if (this.settings.analysis === 'sun') void this.updateAnalysis(); }
    this.changed();
  }
  async retryOsm(): Promise<void> { await this.surroundings(this.abort.signal, true); }
  sourceOf(b: Building): string { return b.id.startsWith('grb/') ? 'GRB' : 'OpenStreetMap'; }
  get height(): number { return (this.hf.max - this.hf.min) * this.settings.exaggeration; }

  private loadElevation(signal: AbortSignal): Promise<Heightfield> {
    const s = this.settings;
    if (s.elevation === 'auto') {
      if (!inFlanders(s.lon, s.lat)) return loadTerrarium(this.frame, s.detail, signal);
      // De omhullende van Vlaanderen dekt ook een stuk buurland: val daar terug op de wereldwijde bron.
      return loadWcs({ ...DHMV_WCS }, this.frame, s.detail, signal).catch((e) => {
        if (signal.aborted) throw e;
        this.notify(`Hoogtemodel Vlaanderen: ${message(e)} De app gebruikt de grovere wereldwijde hoogtedata.`);
        return loadTerrarium(this.frame, s.detail, signal);
      });
    }
    if (s.elevation === 'flat') return Promise.resolve(flatHeightfield(s.size));
    if (s.elevation === 'wcs') return loadWcs(s.wcs, this.frame, this.settings.detail, signal);
    if (s.elevation === 'file') {
      if (!this.elevationFile) return Promise.reject(new Error('Laad eerst een GeoTIFF op.'));
      return heightfieldFromGeoTiff(this.elevationFile.buffer.slice(0), this.frame, this.settings.detail, this.elevationFile.name, 'EPSG:31370');
    }
    return loadTerrarium(this.frame, this.settings.detail, signal);
  }

  async setElevation(source: Settings['elevation']): Promise<void> {
    this.settings.elevation = source; this.save();
    if (!this.ready) { this.changed(); return; }
    this.busy++; this.changed();
    const { signal } = this.abort;
    try { this.raw = await this.loadElevation(signal); if (!signal.aborted) { this.heights.clear(); this.plant(); this.rebuildTerrain(); } }
    catch (e) { if (!signal.aborted) this.notify(`Hoogtedata: ${message(e)}`, 'error'); }
    finally { this.busy--; this.changed(); }
  }

  get interval(): number { return this.settings.interval || autoInterval(this.hf.max - this.hf.min); }

  rebuildTerrain(): void {
    const s = this.settings;
    this.hf = s.smoothing ? this.raw.smoothed(s.smoothing) : this.raw;
    this.contours = buildContours(this.hf, this.interval);
    this.viewer.terrain.update(this.hf, s.exaggeration);
    this.hydro = null; this.basin = null;
    if (this.rain.running) this.rain.start(this.hf, this.hydrology, this.groundY);
    if (!s.floodLevel || s.floodLevel < this.hf.min || s.floodLevel > this.hf.max) s.floodLevel = +(this.hf.min + (this.hf.max - this.hf.min) * 0.15).toFixed(1);
    this.updateFlood();
    void this.updateAnalysis();
    for (const m of this.models) this.settle(m);
    this.rebuildBuildings();
    for (const l of this.layers) this.rebuildExtrusion(l);
    this.paint();
    this.updateSun();
  }
  updateContours(): void { this.contours = buildContours(this.hf, this.interval); this.paint(); this.save(); }

  // Gebouwen ----------------------------------------------------------------

  readonly groundY = (x: number, z: number) => this.viewer.terrain.y(x, z);
  private absoluteY = (e: number) => (e - this.hf.min) * this.settings.exaggeration;

  visibleBuildings(variant = this.design.data.active): Building[] {
    if (!this.osm || !this.settings.buildings) return [];
    const replaced = this.replaced(this.osm.buildings, variant);
    return this.osm.buildings.filter((b) => !this.hidden.has(b.id) && !replaced.has(b.id)).map((b) => {
      if (this.edits[b.id]) return { ...b, height: this.edits[b.id], estimated: false };
      const h = b.estimated ? this.measure(b.id, b.polygons) : null;
      return h && h > b.minHeight ? { ...b, height: h, estimated: false, measured: true } : b;
    });
  }
  /** Meten kan enkel als maaiveld en oppervlak uit dezelfde bron komen. */
  get canMeasure(): boolean { return Boolean(this.surface) && this.raw.source.startsWith(DHMV_SOURCE); }
  private measure(id: string, polygons: Building['polygons']): number | null {
    if (!this.canMeasure) return null;
    let h = this.heights.get(id);
    if (h === undefined) this.heights.set(id, (h = measureHeight(polygons, this.surface!, this.raw)));
    return h;
  }
  /** Kiest een hoogtebron voor een nieuwe vlakkenlaag: eerst een hoogteveld, anders de lidarmeting. */
  private suggestHeight(l: LayerState): void {
    const x = l.config.extrude;
    if (!x || x.attribute || !l.features?.some((f) => /Polygon/.test(f.geometry?.type ?? ''))) return;
    const field = l.attributes?.find(looksLikeHeight);
    if (field) { x.attribute = field; x.enabled = true; }
    else if (this.canMeasure) { x.attribute = MEASURED; x.enabled = /gebouw|building|\bGB[GA]\b/i.test(`${l.config.title} ${l.config.name}`); }
    if (x.enabled && this.settings.buildings && this.osm?.buildings.length) { this.settings.buildings = false; this.notify(`De gebouwen uit ${this.osm.source ? 'het GRB' : 'OpenStreetMap'} staan nu uit, omdat ${l.config.title} ze vervangt. Zet ze terug aan onder "Omgeving uit OpenStreetMap".`); }
  }
  /** Hoort het model bij deze toestand? */
  inVariant(m: ModelItem, variant: string): boolean { return m.shown && (!m.variant || m.variant === variant); }
  /** Grondvlakken waaronder bestaande gebouwen en bomen verdwijnen. */
  private prints(variant: string): Ring[] {
    return [...this.models.filter((m) => m.replaceBelow && this.inVariant(m, variant)).map((m) => m.footprint()), ...this.design.volumes(variant).filter((q) => q.replace).map((q) => this.design.ring(q))];
  }
  private replaced(list: Building[], variant: string): Set<string> {
    const out = new Set<string>(this.design.variant(variant)?.removed);
    for (const r of this.prints(variant)) for (const id of buildingsUnder(list, r)) out.add(id);
    return out;
  }
  /** Bestaande gebouwen die nu in het model staan. */
  shownBuildings(): Building[] { return this.osmMesh.ranges.map((r) => r.building); }
  /** Toont wat gekozen is. Enkel de kleuren wijzigen, dus de netten hoeven niet opnieuw opgebouwd. */
  highlight(): void {
    const id = this.selection?.building.id ?? null;
    for (const m of [this.osmMesh, this.osmTwin, ...this.layers.flatMap((l) => [l.mesh, l.twin])]) m?.select(id);
    this.treeMesh.select(this.tree); this.treeTwin.select(this.tree);
    this.viewer.repaint();
  }
  rebuildBuildings(): void {
    if (!this.ready) return;
    const color = THEMES[this.settings.theme].building;
    const { data, comparing } = this.design, tints = this.design.tints();
    for (const m of this.models) m.object.visible = this.inVariant(m, data.active);
    const fill = (mesh: BuildingMesh, trees: TreeMesh, variant: string) => {
      mesh.update(this.visibleBuildings(variant), this.groundY, this.absoluteY, color, this.selection?.building.id ?? null, tints);
      const prints = this.prints(variant), gone = treesAt(this.trees, [...this.hidden, ...(this.design.variant(variant)?.removed ?? [])], (lon, lat) => this.frame.toScene(lon, lat));
      trees.update(this.settings.trees ? this.trees.filter((t) => !gone.has(t) && !prints.some((f) => pointInRing(t.x, t.z, f))) : [], this.groundY, THEMES[this.settings.theme].tree, this.tree);
    };
    fill(this.osmMesh, this.treeMesh, data.active);
    if (comparing) fill(this.osmTwin, this.treeTwin, data.other);
    for (const l of this.layers) if (l.mesh) this.rebuildExtrusion(l, tints);
    this.design.rebuildVolumes();
    this.lift();
    this.viewer.invalidate();
  }
  hideSelected(): void { if (this.selection) { this.hidden.add(this.selection.building.id); this.selection = null; this.rebuildBuildings(); this.changed(); } }
  /** Zet verborgen gebouwen of verborgen bomen terug. */
  restoreHidden(trees = false): void { for (const id of [...this.hidden]) if (isTree(id) === trees) this.hidden.delete(id); this.rebuildBuildings(); this.changed(); }
  hiddenCount(trees: boolean): number { let n = 0; for (const id of this.hidden) if (isTree(id) === trees) n++; return n; }
  /** Verbergt de aangeklikte boom, overal of enkel in de actieve variant. */
  removeTree(inVariant: boolean): void {
    if (!this.tree) return;
    const id = treeId(...this.frame.toLonLat(this.tree.x, this.tree.z));
    this.tree = null;
    if (inVariant) { this.design.removeBuilding(id); return; }
    this.hidden.add(id); this.rebuildBuildings(); this.changed();
  }
  setHeight(value: number): void { if (this.selection && value > 0) { this.edits[this.selection.building.id] = value; this.selection.building = { ...this.selection.building, height: value, estimated: false }; this.rebuildBuildings(); } }

  // Opgeladen bestanden ------------------------------------------------------

  async addFiles(input: File[]): Promise<void> {
    if (!this.ready) { this.notify('Maak eerst een 3D-model van een gebied; daarna kan je bestanden toevoegen.', 'error'); return; }
    const sidecars = input.filter((f) => isSidecar(f.name));
    const mains = input.filter((f) => !isSidecar(f.name));
    if (!mains.length) { this.notify('Kies ook het modelbestand zelf, samen met de texturen of het mtl-bestand.', 'error'); return; }
    this.busy++; this.changed();
    for (const f of mains) {
      const ext = extensionOf(f.name);
      try {
        if (f.size > 400e6) throw new Error('bestand is groter dan 400 MB.');
        if (ext === 'tif' || ext === 'tiff') { this.elevationFile = { buffer: await f.arrayBuffer(), name: f.name }; await this.setElevation('file'); }
        else if (ext === 'geojson' || ext === 'zip') await this.addVectorFile(f);
        else if (ext === 'json' && !(await f.slice(0, 4000).text()).includes('CityJSON')) await this.addVectorFile(f);
        else if (MODEL_EXTENSIONS.includes(ext)) await this.addModel(f, sidecars);
        else throw new Error(ext === 'skp' || ext === 'dwg' || ext === 'rvt' ? `.${ext} kan niet in de browser gelezen worden. Exporteer naar GLB, IFC, DAE of OBJ.` : `het formaat .${ext} wordt niet ondersteund.`);
      } catch (e) { console.error(e); this.notify(`${f.name}: ${message(e)}`, 'error'); }
    }
    this.busy--; this.changed();
  }

  private async addModel(file: File, sidecars: File[]): Promise<ModelItem> {
    const item = new ModelItem(await readModel(file, sidecars));
    this.files.set(item.id, [file, ...sidecars]);
    this.models.push(item);
    this.viewer.content.add(item.object);
    if (!this.placeByReference(item)) {
      const t = this.viewer.controls.target, h = this.frame.half * 0.95;
      item.object.position.set(Math.max(-h, Math.min(h, t.x)), 0, Math.max(-h, Math.min(h, t.z)));
    }
    for (const w of item.warnings) this.notify(`${item.name}: ${w}`);
    this.settle(item);
    this.activate(item);
    this.rebuildBuildings();
    return item;
  }

  /** Zet een gegeorefereerd model op zijn plek; geeft false terug als het buiten het gebied ligt. */
  placeByReference(item: ModelItem): boolean {
    const g = item.georef;
    if (!g) return false;
    const [x, z] = this.frame.crsToScene(g.crs, g.x, g.y);
    if (Math.abs(x) > this.frame.half || Math.abs(z) > this.frame.half) {
      this.notify(`${item.name} heeft coördinaten buiten dit gebied. Gebruik "Ga naar locatie" om het gebied te verplaatsen.`);
      return false;
    }
    item.object.position.x = x; item.object.position.z = z;
    item.object.rotation.y = this.frame.gridRotation(g.crs) + g.rotation;
    this.settle(item);
    return true;
  }
  async goToModel(item: ModelItem): Promise<void> {
    if (!item.georef) return;
    const [lon, lat] = toLonLat(item.georef.crs, item.georef.x, item.georef.y);
    Object.assign(this.settings, { lon, lat });
    await this.generate();
    this.placeByReference(item); this.rebuildBuildings(); this.changed();
  }
  /** Zet het model op het maaiveld (laagste punt onder het grondvlak) of op zijn absolute hoogte. */
  settle(item: ModelItem): void {
    const p = item.object.position;
    let y: number;
    if (item.placement === 'absolute' && item.georef) y = this.absoluteY(item.georef.base);
    else y = Math.min(this.groundY(p.x, p.z), ...item.footprint().map(([x, z]) => this.groundY(x, z)));
    p.y = y + item.offset + this.builtLift;
    item.object.updateMatrixWorld(true);
    this.viewer.invalidate();
  }
  activate(item: ModelItem | null): void {
    this.activeModel = item;
    this.selection = this.tree = null;
    if (item) { this.design.select(null); this.viewer.gizmo.attach(item.object); this.setGizmo('translate'); } else { if (!this.design.selected) this.viewer.gizmo.detach(); if (this.mode === 'place') this.mode = 'select'; }
    this.viewer.invalidate(); this.changed();
  }
  setGizmo(mode: 'translate' | 'rotate'): void {
    const g = this.viewer.gizmo;
    g.setMode(mode);
    g.showX = g.showZ = mode === 'translate'; g.showY = mode === 'rotate';
    this.viewer.invalidate();
  }
  removeModel(item: ModelItem): void {
    if (this.activeModel === item) this.activate(null);
    this.viewer.content.remove(item.object);
    item.dispose(); this.files.delete(item.id);
    this.models = this.models.filter((m) => m !== item);
    this.rebuildBuildings(); this.changed();
  }

  private async addVectorFile(file: File): Promise<void> {
    let features: Feature[];
    if (extensionOf(file.name) === 'zip') {
      const { default: shp } = await import('shpjs');
      const result = await shp(await file.arrayBuffer());
      features = ([] as unknown[]).concat(result).flatMap((c) => parseGeoJson(c as Parameters<typeof parseGeoJson>[0], this.frame, 'EPSG:31370'));
    } else features = parseGeoJson(JSON.parse(await file.text()), this.frame);
    if (!features.length) throw new Error('geen objecten gevonden.');
    const l = this.push({ id: '', kind: 'file', title: file.name, url: '', name: file.name, visible: true, opacity: 1, vector: defaultVector(), extrude: defaultExtrude() });
    l.fileFeatures = features;
    await this.loadLayer(l);
  }

  // Kaartlagen --------------------------------------------------------------

  private push(config: LayerConfig): LayerState {
    config.id = `l${Date.now().toString(36)}${++layerCounter}`;
    this.layers.push({ config, status: 'idle' });
    // Via de lijst teruggeven, zodat iedereen met hetzelfde object werkt.
    return this.layers[this.layers.length - 1];
  }
  async addLayer(c: LayerCandidate): Promise<void> {
    const l = this.push({ ...structuredClone(c.config), id: '', visible: true, opacity: 1 });
    this.save();
    if (this.ready) await this.loadLayer(l); else this.changed();
  }
  /** Legt een bewaarde of gedeelde laagset op het terrein. Opgeladen bestanden blijven staan. */
  async useLayers(configs: LayerConfig[], replace: boolean, later = false): Promise<void> {
    if (replace) for (const l of this.layers.filter((x) => x.config.kind !== 'file')) this.removeLayer(l);
    const present = new Set(this.layers.map((l) => layerKey(l.config)));
    const added = configs.filter((c) => !present.has(layerKey(c))).map((c) => this.push(structuredClone(c)));
    this.save();
    if (this.ready && !later) await Promise.all(added.map((l) => this.loadLayer(l))); else this.changed();
  }
  async loadLayer(l: LayerState): Promise<void> {
    this.layerAborts.get(l.config.id)?.abort();
    const abort = new AbortController();
    this.layerAborts.set(l.config.id, abort);
    const frame = this.frame;
    l.status = 'loading'; l.message = undefined; this.changed();
    try {
      if (l.config.vector) {
        const result = l.fileFeatures ? { features: clip(l.fileFeatures, frame), truncated: false } : await loadVector(l.config, frame, abort.signal);
        if (abort.signal.aborted || frame !== this.frame) return;
        l.features = result.features;
        l.attributes = numericAttributes(result.features);
        this.suggestHeight(l);
        l.message = `${result.features.length} objecten${result.truncated ? ' (maximum bereikt, neem een kleiner gebied)' : ''}`;
        this.rebuildBuildings(); this.rebuildExtrusion(l);
      } else {
        const raster = await renderRaster(l.config, frame, Math.min(this.drape.size, 2048), abort.signal);
        if (abort.signal.aborted || frame !== this.frame) return;
        l.raster = raster;
      }
      l.status = 'ready';
    } catch (e) {
      if (abort.signal.aborted) return;
      l.status = 'error'; l.message = message(e);
    }
    this.paint(); this.changed();
  }
  removeLayer(l: LayerState): void {
    this.layerAborts.get(l.config.id)?.abort();
    this.dropMesh(l);
    this.layers = this.layers.filter((x) => x !== l);
    this.paint(); this.save(); this.changed();
  }
  moveLayer(l: LayerState, delta: number): void {
    const i = this.layers.indexOf(l), j = i + delta;
    if (j < 0 || j >= this.layers.length) return;
    this.layers.splice(i, 1); this.layers.splice(j, 0, l);
    this.paint(); this.save(); this.changed();
  }
  private dropMesh(l: LayerState): void {
    if (l.mesh) { this.viewer.content.remove(l.mesh.mesh); l.mesh.dispose(); l.mesh = undefined; }
    if (l.twin) { this.twin.remove(l.twin.mesh); l.twin.dispose(); l.twin = undefined; }
  }

  rebuildExtrusion(l: LayerState, tints = this.design.tints()): void {
    // Een laag kan sneller binnen zijn dan het terrein; rebuildTerrain trekt ze dan alsnog op.
    if (!this.ready) return;
    const x = l.config.extrude;
    if (!x?.enabled || !l.config.visible || !l.features) { this.dropMesh(l); this.viewer.invalidate(); return; }
    const buildings: Building[] = [];
    l.features.forEach((f, i) => {
      const polygons = scenePolygons(f.geometry, this.frame).filter((p) => onBlock(p, this.frame));
      if (!polygons.length) return;
      const id = `${l.config.id}/${f.id ?? i}`;
      const lidar = x.attribute === MEASURED;
      const value = lidar ? this.measure(id, polygons) ?? NaN : x.attribute ? Number(f.properties[x.attribute] ?? NaN) : NaN;
      const valid = Number.isFinite(value) && value > 0;
      buildings.push({
        id, name: String(f.properties.name ?? f.properties.naam ?? f.id ?? `Object ${i + 1}`), polygons, minHeight: 0, properties: f.properties,
        height: this.edits[id] ?? (valid && (lidar || x.mode === 'relative') ? value : x.fallback), estimated: !valid && !this.edits[id], measured: lidar && valid && !this.edits[id],
        absoluteTop: valid && !lidar && x.mode === 'absolute' && !this.edits[id] ? value : undefined,
      });
    });
    if (!l.mesh) { l.mesh = new BuildingMesh(l.config.title); this.viewer.content.add(l.mesh.mesh); }
    const fill = (mesh: BuildingMesh, variant: string) => {
      const replaced = this.replaced(buildings, variant);
      mesh.update(buildings.filter((b) => !this.hidden.has(b.id) && !replaced.has(b.id)), this.groundY, this.absoluteY, THEMES[this.settings.theme].building, this.selection?.building.id ?? null, tints);
    };
    fill(l.mesh, this.design.data.active);
    if (this.design.comparing) {
      if (!l.twin) { l.twin = new BuildingMesh(l.config.title); l.twin.mesh.material.side = l.mesh.mesh.material.side; this.twin.add(l.twin.mesh); }
      fill(l.twin, this.design.data.other);
    }
    this.viewer.invalidate();
  }

  // Beeld -------------------------------------------------------------------

  /** Zet de scène klaar voor een kant van de schuiflijn: juiste kaart, en gebouwen enkel waar ze thuishoren. */
  private dress(side: Side | null): void {
    const { design, era } = this;
    this.viewer.terrain.useTexture(side === 'right' && era.comparing ? 1 : 0);
    for (const [m, visible] of this.undressed ?? []) m.visible = visible;
    this.twin.visible = false;
    if (!side) { this.undressed = null; return; }
    this.undressed ??= [...this.present, ...design.all, ...this.models.map((m) => m.object)].map((m) => [m, m.visible]);
    const right = design.comparing && side === 'right', bare = era.hidesBuildings(design.comparing ? 'left' : side);
    if (bare || right) for (const m of this.present) m.visible = false;
    if (!right) return;
    this.twin.visible = !bare;
    for (const m of design.all) m.visible = !m.userData.on;
    for (const m of this.models) m.object.visible = this.inVariant(m, design.data.other);
  }
  private undressed: [Object3D, boolean][] | null = null;
  /** Bebouwing en bomen van vandaag, zonder de eigen modellen. */
  private get present(): Object3D[] { return [this.osmMesh.mesh, this.treeMesh.mesh, ...this.layers.flatMap((l) => (l.mesh ? [l.mesh.mesh] : []))]; }

  /** Opschrift bij een kant van het beeld: de periode, de variant of beide. */
  caption(side: Side): string {
    const { design, era } = this, id = design.at(side);
    return [era.active && era.title(design.comparing ? 'left' : side), (design.comparing || id) && design.title(id)].filter(Boolean).join(' · ');
  }
  get comparing(): boolean { return this.era.comparing || this.design.comparing; }

  private parts(side: Side = 'left'): DrapePart[] {
    const s = this.settings;
    const shown = this.era.shown(side), above = !shown || s.era.layers;
    const period = shown ? { title: shown.period.title, canvas: shown.canvas, opacity: s.era.opacity } : undefined;
    const overlays = [];
    if (this.overlay) overlays.push({ title: this.overlay.legend.title, canvas: this.overlay.canvas, opacity: s.analysisOpacity, smooth: s.analysis !== 'aspect' });
    if (this.basin) overlays.push({ title: 'Afstroomgebied', canvas: maskCanvas(this.basin.mask, this.hf.n), opacity: 0.55, smooth: true });
    const parts = this.drape.parts({ frame: this.frame, hf: this.hf, theme: THEMES[s.theme], osm: this.osm, showOsm: s.osm, contours: s.contours && above ? this.contours : null, layers: above ? this.layers : [], overlays, period });
    if (s.streams && above) {
      const lines = this.streamLines();
      parts.push({ title: 'Afstroomlijnen', draw: (ctx) => {
        const k = ctx.canvas.width / this.frame.size;
        ctx.strokeStyle = '#2f7fae'; ctx.lineCap = ctx.lineJoin = 'round';
        for (const l of lines) {
          ctx.lineWidth = Math.min(0.006, 0.0008 + 0.0012 * Math.log10(l.area / this.streamThreshold + 1)) * ctx.canvas.width;
          ctx.beginPath(); l.points.forEach(([x, z], i) => (i ? ctx.lineTo((x + this.frame.half) * k, (z + this.frame.half) * k) : ctx.moveTo((x + this.frame.half) * k, (z + this.frame.half) * k))); ctx.stroke();
        }
      } });
    }
    const study = this.screening.drape();
    if (study) parts.push(study);
    parts.push(...this.design.drape());
    return parts;
  }
  paint(): void {
    if (!this.ready) return;
    const theme = THEMES[this.settings.theme];
    const parts = this.parts();
    const exploded = this.settings.explode > 0 && !this.era.active;
    this.drape.paint(exploded ? parts.slice(0, 1) : parts);
    this.viewer.terrain.setTexture(this.drape.canvas, this.viewer.renderer.capabilities.getMaxAnisotropy());
    if (this.era.comparing) {
      this.second ??= new Drape(this.drape.size);
      this.second.paint(this.parts('right'));
      this.viewer.terrain.setTexture(this.second.canvas, this.viewer.renderer.capabilities.getMaxAnisotropy(), 1);
    }
    this.viewer.split = this.comparing ? this.settings.era.split : null;
    this.viewer.terrain.block.material.color.set(theme.block);
    this.viewer.terrain.block.visible = this.settings.block;
    this.viewer.setBackground(theme.background);
    this.buildPlates(exploded ? parts.slice(1) : []);
    this.screening.updateOutline((x, z) => this.groundY(x, z) + this.builtLift);
    this.design.redraw();
    this.viewer.invalidate();
  }

  /** Lagen uit elkaar: elke laag op een eigen plaat, met de bebouwing bovenaan. */
  private buildPlates(parts: DrapePart[]): void {
    for (const c of [...this.plates.children] as (Mesh | Sprite)[]) { const m = c.material as MeshBasicMaterial; m.map?.dispose(); m.dispose(); this.plates.remove(c); }
    const gap = this.plateGap;
    const label = (title: string, y: number) => {
      const sprite = textSprite(title, this.settings.theme === 'nacht' ? '#e8ecec' : '#2b2f2c', this.settings.size * 0.035);
      sprite.position.set(-this.frame.half * 1.04, y, this.frame.half * 1.04);
      this.plates.add(sprite);
    };
    parts.forEach((p, i) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1536;
      p.draw(canvas.getContext('2d')!);
      const map = new CanvasTexture(canvas); map.colorSpace = SRGBColorSpace; map.anisotropy = 8;
      const mesh = new Mesh(this.viewer.terrain.surface.geometry, new MeshBasicMaterial({ map, transparent: true, side: DoubleSide, depthWrite: false }));
      mesh.position.y = (i + 1) * gap; mesh.renderOrder = i + 1;
      this.plates.add(mesh);
      label(p.title, (i + 1) * gap);
    });
    if (parts.length) { label('Terrein', 0); if (this.osmMesh.ranges.length || this.models.length) label('Bebouwing en bomen', (parts.length + 1) * gap); }
    this.builtLift = parts.length ? (parts.length + 1) * gap : 0;
    this.lift();
    for (const m of this.models) this.settle(m);
  }
  builtLift = 0;
  private get plateGap(): number { return this.settings.explode * this.settings.size * 0.12 + (this.settings.explode ? this.height * 0.5 : 0); }
  /** Beeld van het huidige zicht; een periode of variant krijgt opschrift en bron mee. */
  async snapshot(scale: number): Promise<Blob> {
    const blob = await this.viewer.snapshot(scale), left = this.caption('left');
    return left ? annotate(blob, { left, right: this.caption('right'), split: this.comparing ? this.settings.era.split : null, credits: this.attributions.join(' · ') }) : blob;
  }
  private lift(): void { for (const m of this.present) m.position.y = this.builtLift; this.twin.position.y = this.builtLift; this.design.settle(); }

  // Analyse -----------------------------------------------------------------

  get hydrology(): Hydrology { return (this.hydro ??= hydrology(this.hf)); }
  get legend(): Legend | null { return this.overlay?.legend ?? null; }
  get streamThreshold(): number { return Math.max(2000, (this.settings.size ** 2) / 250); }
  streamLines(): ReturnType<typeof streams> { return streams(this.hf, this.hydrology, this.streamThreshold); }

  async updateAnalysis(): Promise<void> {
    this.overlayAbort.abort();
    this.overlayAbort = new AbortController();
    const { signal } = this.overlayAbort;
    const kind = this.settings.analysis;
    if (!this.ready || kind === 'none') { if (this.overlay) { this.overlay = null; this.paint(); } this.changed(); return; }
    let n = this.hf.n, values: Float32Array;
    if (kind === 'sun') {
      this.busy++; this.changed();
      try { ({ n, values } = await this.computeSun(signal)); } catch (e) { if (!signal.aborted) this.notify(message(e), 'error'); return; } finally { this.busy--; this.changed(); }
      if (signal.aborted) return;
    } else values = derive(this.hf, kind, this.hydrology);
    const legend = legendFor(kind, values);
    this.overlay = { legend, canvas: colorize(values, n, legend, kind) };
    this.paint(); this.changed();
  }

  /** Bovenkant van terrein, gebouwen en eigen modellen op een raster, in echte hoogtes. */
  private computeSun(signal: AbortSignal): Promise<{ n: number; values: Float32Array }> {
    const n = Math.min(257, this.hf.n), size = this.settings.size, step = size / (n - 1);
    const eye = new Float32Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) eye[j * n + i] = this.hf.sample(i * step - size / 2, j * step - size / 2);
    const surface = eye.slice();
    const v = new Vector3();
    for (const mesh of [this.osmMesh.mesh, ...this.layers.flatMap((l) => (l.mesh ? [l.mesh.mesh] : [])), ...this.models.filter((m) => m.object.visible).flatMap((m) => m.meshes), ...this.design.all.filter((m) => m.visible)]) {
      mesh.updateWorldMatrix(true, false);
      const pos = mesh.geometry.getAttribute('position'), idx = mesh.geometry.index;
      const count = idx?.count ?? pos.count;
      const P = new Float64Array(9);
      for (let t = 0; t + 2 < count; t += 3) {
        for (let c = 0; c < 3; c++) { v.fromBufferAttribute(pos, idx ? idx.getX(t + c) : t + c).applyMatrix4(mesh.matrixWorld); P[c * 3] = (v.x + size / 2) / step; P[c * 3 + 1] = v.y - this.builtLift; P[c * 3 + 2] = (v.z + size / 2) / step; }
        const den = (P[5] - P[8]) * (P[0] - P[6]) + (P[6] - P[3]) * (P[2] - P[8]);
        if (Math.abs(den) < 1e-9) continue;
        const i0 = Math.max(0, Math.ceil(Math.min(P[0], P[3], P[6]))), i1 = Math.min(n - 1, Math.floor(Math.max(P[0], P[3], P[6])));
        const j0 = Math.max(0, Math.ceil(Math.min(P[2], P[5], P[8]))), j1 = Math.min(n - 1, Math.floor(Math.max(P[2], P[5], P[8])));
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
          const a = ((P[5] - P[8]) * (i - P[6]) + (P[6] - P[3]) * (j - P[8])) / den, b = ((P[8] - P[2]) * (i - P[6]) + (P[0] - P[6]) * (j - P[8])) / den, c = 1 - a - b;
          if (a < -1e-6 || b < -1e-6 || c < -1e-6) continue;
          const k = j * n + i, h = a * P[1] + b * P[4] + c * P[7] - (eye[k] - this.hf.min) * this.settings.exaggeration + eye[k];
          if (h > surface[k]) surface[k] = h;
        }
      }
    }
    const [y, m, d] = this.settings.date.split('-').map(Number);
    const positions = Array.from({ length: 48 }, (_, i) => ({ ...sunPosition(new Date(Date.UTC(y, m - 1, d, 0, i * 30 + 15) - (this.frame.lon / 15) * 3600000), this.frame.lon, this.frame.lat), hours: 0.5 }));
    return sunHours(n, size, surface, eye, positions, signal).then((values) => ({ n, values }));
  }

  showBasin(at: [number, number] | null = this.info && [this.info.lon, this.info.lat]): void {
    if (!at) return;
    this.basinAt = at;
    const [x, z] = this.frame.toScene(...at);
    this.basin = catchment(this.hf, this.hydrology, x, z);
    this.paint(); this.changed();
  }
  clearBasin(): void { this.basin = null; this.paint(); this.changed(); }

  updateFlood(): void {
    const s = this.settings;
    this.flood.visible = s.flood && this.ready;
    this.flood.scale.set(s.size, 1, s.size);
    this.flood.position.y = this.absoluteY(s.floodLevel);
    this.viewer.invalidate();
  }
  /** Eenvoudige peilvergelijking: alles onder het peil telt als overstroomd, ook zonder verbinding met water. */
  floodStats(): { share: number; buildings: number } {
    const level = this.settings.floodLevel;
    let wet = 0;
    for (const v of this.hf.data) if (v < level) wet++;
    return { share: wet / this.hf.data.length, buildings: this.buildingBases().filter((b) => b.base < level).length };
  }

  /** Helling en berging hangen enkel van het terrein af; ze blijven bewaard zolang dat niet wijzigt. */
  private readonly relief = new WeakMap<Heightfield, { slope: number; steep: number; ponding: number }>();
  private reliefOf(hf: Heightfield): { slope: number; steep: number; ponding: number } {
    let r = this.relief.get(hf);
    if (r) return r;
    const slope = derive(hf, 'slope', this.hydrology), cell = hf.step ** 2;
    let sum = 0, steep = 0, ponding = 0;
    for (const v of slope) { sum += v; if (v > 10) steep++; }
    for (const d of this.hydrology.depth) if (d > 0.05) ponding += d * cell;
    this.relief.set(hf, (r = { slope: sum / slope.length, steep: steep / slope.length, ponding }));
    return r;
  }
  report(): { min: number; max: number; slope: number; steep: number; buildings: number; footprint: number; volume: number; estimated: number; roads: number; trees: number; green: Green | null; ponding: number; sunrise: string; sunset: string } {
    const { slope, steep, ponding } = this.reliefOf(this.hf);
    let footprint = 0, volume = 0, estimated = 0;
    const list = [...this.osmMesh.ranges, ...this.layers.flatMap((l) => l.mesh?.ranges ?? [])].map((r) => r.building);
    for (const b of list) { const a = b.polygons.reduce((t, rings) => t + rings.reduce((q, ring, i) => q + (i ? -1 : 1) * ringArea(ring), 0), 0); footprint += a; volume += a * (b.height - b.minHeight); if (b.estimated) estimated++; }
    const h = this.frame.half;
    const roads = (this.osm?.ways ?? []).filter((w) => w.kind === 'road').reduce((t, w) => t + w.points.reduce((q, p, i) => q + (i ? lengthInside(w.points[i - 1], p, h) : 0), 0), 0);
    const [y, m, d] = this.settings.date.split('-').map(Number);
    const up: Date[] = [];
    for (let t = 0; t < 1440; t += 2) { const at = new Date(y, m - 1, d, 0, t); if (sunPosition(at, this.frame.lon, this.frame.lat).altitude > -0.0145) up.push(at); }
    const clock = (x?: Date) => (x ? x.toLocaleTimeString('nl-BE', { hour: '2-digit', minute: '2-digit' }) : '-');
    return { min: this.hf.min, max: this.hf.max, slope, steep, buildings: list.length, footprint, volume, estimated, roads, trees: this.trees.length, green: this.osm?.green ?? null, ponding, sunrise: clock(up[0]), sunset: clock(up[up.length - 1]) };
  }

  // Zicht -------------------------------------------------------------------

  setView(kind: ViewKind): void {
    if (kind === 'section' && this.design.tool?.kind === 'cut') this.design.cancel();
    this.aim();
    this.viewer.view(kind, this.settings.size, this.height + this.builtLift);
    this.updateSection(); this.updateSun(); this.changed();
  }
  /** Zelf getrokken snede; null als er geen is of als haar midden buiten dit gebied ligt. */
  get cutLine(): Section | null {
    const c = this.design.data.cut, { half } = this.frame;
    if (!c) return null;
    const s = sectionOf(this.frame.toScene(...c[0]), this.frame.toScene(...c[1]));
    return Math.abs(s.mid[0]) < half && Math.abs(s.mid[1]) < half ? s : null;
  }
  /** De snede in gebruik; zonder eigen lijn een van west naar oost door het hele gebied. */
  get sectionLine(): Section { const h = this.frame.half, z = (this.section / 100) * h; return this.cutLine ?? sectionOf([-h, z], [h, z]); }
  private aim(): void { const s = this.cutLine; this.viewer.cut = s && { line: s, ground: this.groundY(...s.mid) }; }
  /** Bewaart een snedelijn. De camera kijkt er meteen recht op als het zicht op snede staat. */
  setCut(s: Section | null, view = true): void {
    this.design.data.cut = s && [this.frame.toLonLat(...s.a), this.frame.toLonLat(...s.b)];
    this.design.store();
    if (view) this.setView('section'); else this.updateSection();
  }
  /** Grenzen en plaats van de schuif, in procent van de halve gebiedszijde. */
  get slide(): { min: number; max: number; value: number } {
    const s = this.sectionLine, { half } = this.frame, [lo, hi] = slideRange(s, half * 0.98), k = 100 / half;
    return { min: Math.ceil(lo * k), max: Math.floor(hi * k), value: Math.round(depth(s) * k) };
  }
  slideSection(v: number): void {
    const s = this.cutLine;
    if (s) this.setCut(slideTo(s, (v / 100) * this.frame.half), false); else { this.section = -v; this.updateSection(); }
  }
  /** Trekt een nieuwe snedelijn in het plan; daarna opent de snede vanzelf. */
  drawCut(): void {
    if (this.design.tool?.kind === 'cut') { this.design.cancel(); return; }
    this.setView('plan'); this.design.start('cut');
  }
  updateSection(): void {
    const on = this.viewer.kind === 'section', s = this.sectionLine, { half } = this.frame;
    this.viewer.setSection(on ? s : null);
    this.cap.visible = on;
    // De snedelijn staat in het plan als lijn A-B en in de snede als twee letters.
    const marks = this.cutLine ? (on ? 'letters' : 'lijn') : '';
    if (marks || this.cutMarks) { this.cutMarks = marks; this.design.redraw(); }
    for (const m of [this.osmMesh, this.osmTwin, ...this.layers.flatMap((l) => [l.mesh, l.twin].filter((x) => x !== undefined))]) { m.mesh.material.side = on ? DoubleSide : FrontSide; m.mesh.material.needsUpdate = true; }
    if (!on) return;
    const pos: number[] = [], bottom = -this.viewer.terrain.thickness, ends = chord(s, half);
    if (ends) {
      const [p, q] = ends, n = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / this.hf.step));
      const at = (i: number): [number, number, number] => { const x = p[0] + ((q[0] - p[0]) * i) / n, z = p[1] + ((q[1] - p[1]) * i) / n; return [x, this.groundY(x, z), z]; };
      for (let i = 0; i < n; i++) { const [a, ya, za] = at(i), [b, yb, zb] = at(i + 1); pos.push(a, bottom, za, b, bottom, zb, b, yb, zb, a, bottom, za, b, yb, zb, a, ya, za); }
    }
    const g = new BufferGeometry(); g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
    this.cap.geometry.dispose(); this.cap.geometry = g;
    this.cap.position.set(s.look[0], 0, s.look[1]).multiplyScalar(this.settings.size * 0.0002);
    (this.cap.material as MeshBasicMaterial).color.set(THEMES[this.settings.theme].block).multiplyScalar(0.8);
    this.viewer.invalidate();
  }
  toggleRain(): void { if (this.rain.running) this.rain.stop(); else this.rain.start(this.hf, this.hydrology, this.groundY); this.viewer.invalidate(); this.changed(); }
  onTime: (() => void) | null = null;
  private tick(dt: number): boolean {
    let dirty = this.rain.tick(dt);
    if (this.pointer) { const e = this.pointer; this.pointer = null; if (this.mode === 'tool') this.design.hover(this.hit(e)); }
    if (this.playing) { this.settings.time = (this.settings.time + dt * 1.2) % 24; this.updateSun(); this.onTime?.(); dirty = true; }
    return dirty;
  }
  get sun(): { azimuth: number; altitude: number } {
    const [y, m, d] = this.settings.date.split('-').map(Number);
    return sunPosition(new Date(y, m - 1, d, 0, Math.round(this.settings.time * 60)), this.frame.lon, this.frame.lat);
  }
  updateSun(): void {
    const { azimuth, altitude } = this.sun;
    this.viewer.sun.castShadow = this.settings.shadows;
    this.viewer.setSun(azimuth, altitude, this.settings.size, this.height + this.builtLift + 80);
    this.paths.group.visible = this.settings.sunPaths && this.ready && this.viewer.kind !== 'section';
    if (this.paths.group.visible) this.paths.update(this.frame.lon, this.frame.lat, this.settings.date, { azimuth, altitude }, this.settings.size * 0.45, this.groundY(0, 0));
  }

  private pointer: PointerEvent | null = null;
  /** Wat er onder de muis ligt, zoals die kant van het beeld getoond wordt. */
  private hit(e: PointerEvent, trees = false): Intersection | null {
    const side = this.viewer.sideOf(e);
    this.dress(side);
    const twins = this.twin.visible ? this.twin.children.filter((m) => trees || m !== this.treeTwin.mesh) : [];
    const hit = this.viewer.pick(e, [this.osmMesh.mesh, ...(trees ? [this.treeMesh.mesh] : []), ...this.layers.flatMap((l) => (l.mesh ? [l.mesh.mesh] : [])), ...twins, ...this.models.map((m) => m.object), ...this.design.all, this.viewer.terrain.surface]);
    this.dress(null);
    return hit;
  }
  private async click(e: PointerEvent): Promise<void> {
    if (!this.ready) return;
    if (this.mode === 'place' && this.activeModel) {
      const hit = this.viewer.pick(e, [this.viewer.terrain.surface]);
      const p = hit?.point ?? this.viewer.pickPlane(e);
      if (!p) return;
      const h = this.frame.half;
      this.activeModel.object.position.set(Math.max(-h, Math.min(h, p.x)), 0, Math.max(-h, Math.min(h, p.z)));
      this.settle(this.activeModel);
      this.mode = 'select'; this.rebuildBuildings(); this.changed();
      return;
    }
    // Bij meten, tekenen en doorlichten telt de plek onder de bomen; enkel bij het aanwijzen telt de boom zelf.
    const hit = this.hit(e, this.mode === 'select');
    if (this.mode === 'tool') { if (hit) await this.design.click(hit); return; }
    if (this.mode === 'study') { if (hit) await this.screening.click(hit.point.x, hit.point.z); return; }
    this.tree = null;
    if (!hit) { this.design.select(null); this.selection = null; this.info = null; if (this.activeModel) this.activate(null); this.highlight(); this.changed(); return; }
    const mesh = hit.object as Mesh;
    const model = this.models.find((m) => m.id === mesh.userData.modelId);
    if (model) { this.info = null; this.activate(model); this.highlight(); return; }
    if (this.activeModel) this.activate(null);
    const volume = this.design.volumeOf(mesh);
    if (volume) { this.design.select(volume); this.highlight(); return; }
    this.design.select(null);
    const wood = [this.treeMesh, this.treeTwin].find((t) => t.mesh === mesh);
    if (wood) {
      this.selection = null; this.tree = wood.find(hit.faceIndex ?? -1);
      this.highlight();
      await this.inspect(this.tree ? new Vector3(this.tree.x, hit.point.y, this.tree.z) : hit.point);
      return;
    }
    const owner = mesh === this.osmTwin.mesh ? { mesh: this.osmTwin, source: '' } : mesh === this.osmMesh.mesh ? { mesh: this.osmMesh, source: '' } : this.layers.flatMap((l) => [{ mesh: l.mesh, source: l.config.title }, { mesh: l.twin, source: l.config.title }]).find((l) => l.mesh?.mesh === mesh);
    const range = owner?.mesh?.find(hit.faceIndex ?? -1);
    this.selection = range ? { type: 'building', building: range.building, source: owner!.source || this.sourceOf(range.building) } : null;
    void this.address();
    this.highlight();
    await this.inspect(hit.point);
  }

  private readonly addresses = new Map<string, string>();
  /** Zoekt het adres van een aangeklikt GRB-gebouw op; het GRB zelf kent enkel de omtrek. */
  private async address(): Promise<void> {
    const b = this.selection?.building;
    if (!b?.id.startsWith('grb/')) return;
    try {
      const found = this.addresses.get(b.id) ?? (await buildingAddress(b, this.frame));
      this.addresses.set(b.id, found);
      if (found && this.selection?.building.id === b.id) { this.selection.building = { ...this.selection.building, name: found }; this.changed(); }
    } catch (e) { console.warn('Adres', message(e)); }
  }
  private async inspect(p: Vector3): Promise<void> {
    this.infoAbort.abort();
    this.infoAbort = new AbortController();
    const { signal } = this.infoAbort;
    const [lon, lat] = this.frame.toLonLat(p.x, p.z);
    const queryable = this.layers.filter((l) => l.config.kind === 'wms' && l.config.queryable && l.config.visible && l.status === 'ready');
    const info: InfoResult = { lon, lat, lambert: fromLonLat('EPSG:31370', lon, lat), elevation: this.hf.sample(p.x, p.z), slope: this.hf.slope(p.x, p.z).degrees, layers: [], pending: queryable.length > 0 };
    this.info = info; this.changed();
    await Promise.all(queryable.map(async (l) => {
      let text: string;
      try { text = (await featureInfo(l.config, this.frame, p.x, p.z, signal)) || 'Geen gegevens op dit punt.'; } catch (e) { text = message(e); }
      if (!signal.aborted) info.layers.push({ title: l.config.title, text });
    }));
    if (!signal.aborted) { info.pending = false; this.changed(); }
  }

  get attributions(): string[] {
    const out = new Set<string>();
    for (const side of this.era.comparing ? (['left', 'right'] as const) : (['left'] as const)) { const p = this.era.shown(side)?.period; if (p) out.add(p.config.attribution || p.title); }
    if (this.osm?.source) out.add('Grootschalig Referentiebestand, Digitaal Vlaanderen');
    if (this.osm?.green) out.add(GREEN_SOURCE);
    if (this.osm && (this.osm.source !== 'grb' || this.osm.abroad)) out.add('© OpenStreetMap-bijdragers');
    if (this.ready) out.add(this.raw.source);
    for (const l of this.layers) if (l.config.visible && l.status === 'ready') out.add(l.config.attribution || l.config.title);
    return [...out];
  }

  // Bewaren -----------------------------------------------------------------

  /** Een gedeeld beeld bekijken laat het eigen werk in deze browser ongemoeid. */
  guest = false;
  /** Maakt van het gedeelde beeld het eigen werk in deze browser. */
  keepShared(): void { this.guest = false; this.save(); this.design.store(); this.changed(); }
  save(): void {
    if (this.guest) return;
    const s = this.settings;
    try { localStorage.setItem(STORE, JSON.stringify({ settings: { ...s, elevation: s.elevation === 'file' ? 'auto' : s.elevation, flood: false, explode: 0, era: { ...s.era, on: false } }, layers: this.layers.filter((l) => l.config.kind !== 'file').map((l) => l.config) })); } catch { /* opslag vol of geblokkeerd */ }
    history.replaceState(null, '', `#${s.lat.toFixed(5)},${s.lon.toFixed(5)},${s.size}`);
  }
  /** De bewaarde instellingen kennen de keuze tussen bronnen nog niet. */
  private unsourced = false;
  private restore(): void {
    try {
      const stored = JSON.parse(localStorage.getItem(STORE) ?? 'null');
      if (stored) {
        this.settings = { ...defaults(), ...stored.settings, era: { ...eraDefaults(), ...stored.settings.era } };
        this.unsourced = !stored.settings.source;
        if (!THEMES[this.settings.theme]) this.settings.theme = 'maquette';
        this.layers = (stored.layers as LayerConfig[]).map((config) => ({ config, status: 'idle' }));
      }
    } catch { this.settings = defaults(); this.layers = []; }
    Object.assign(this.settings, readArea(location.hash));
  }

  async projectBlob(): Promise<Blob> {
    const models: ProjectFile['models'] = [];
    for (const m of this.models) {
      const files: StoredFile[] = [];
      for (const f of this.files.get(m.id) ?? []) files.push({ name: f.name, data: await toBase64(f) });
      const [lon, lat] = this.frame.toLonLat(m.object.position.x, m.object.position.z);
      models.push({ files, scale: m.scale, up: m.up, offset: m.offset, placement: m.placement, white: m.white, replaceBelow: m.replaceBelow, lon, lat, rotation: m.object.rotation.y, variant: m.variant || undefined });
    }
    const project: ProjectFile = {
      app: 'terreinmodel', version: 1, settings: this.settings, hidden: [...this.hidden], edits: this.edits,
      study: { scope: this.screening.scope, parts: this.screening.parts }, design: this.design.data,
      layers: this.layers.map((l) => ({ ...l.config, features: l.fileFeatures })), models,
    };
    return new Blob([JSON.stringify(project)], { type: 'application/json' });
  }
  /** Vervangt verwijzingen naar kaartlagen in verborgen, aangepaste en gesloopte gebouwen: elke laag krijgt bij het openen een nieuw nummer. */
  private relabel(d: DesignData, hidden: string[], edits: Record<string, number>, names: Map<string, string>): void {
    const fix = (id: string) => { const i = id.indexOf('/'), to = names.get(id.slice(0, i)); return to ? to + id.slice(i) : id; };
    this.hidden = new Set(hidden.map(fix)); this.edits = Object.fromEntries(Object.entries(edits).map(([k, v]) => [fix(k), v]));
    for (const v of d.variants) v.removed = v.removed.map(fix);
  }
  /** Bouwt een beeld uit een link op. Eigen lagen, modellen en ontwerp verdwijnen uit het venster, niet uit de browser. */
  async openView(v: SharedView): Promise<void> {
    this.guest = true;
    for (const m of [...this.models]) this.removeModel(m);
    for (const l of [...this.layers]) this.removeLayer(l);
    this.era.stop(); this.era.reset(); this.screening.reset(); this.clearBasin();
    this.settings = structuredClone(v.settings); this.section = v.section; this.playing = false; this.viewer.spin = 0; this.preferGrb = v.grb;
    if (this.rain.running) this.rain.stop();
    const names = new Map(v.layers.map(({ config, features }, i) => { const l = this.push(structuredClone(config)); l.fileFeatures = features; return [`@${i}`, l.config.id]; }));
    const design = structuredClone(v.design);
    this.relabel(design, v.hidden, v.edits, names);
    this.landing = () => {
      if (v.study) this.screening.restore(v.study.scope, v.study.parts);
      if (v.basin) this.showBasin(v.basin);
      if (v.rain && !this.rain.running) this.toggleRain();
      this.design.land(v.pose);
      this.updateSection(); this.updateSun(); this.changed();
    };
    this.design.load(design);
    await this.generate();
  }
  async openProject(file: File): Promise<void> {
    const p = JSON.parse(await file.text()) as ProjectFile;
    if (p.app !== 'terreinmodel') throw new Error('Dit is geen projectbestand van deze app.');
    for (const m of [...this.models]) this.removeModel(m);
    for (const l of [...this.layers]) this.removeLayer(l);
    this.settings = { ...defaults(), ...p.settings, era: { ...eraDefaults(), ...p.settings.era } };
    this.era.reset();
    if (this.settings.elevation === 'file') { this.settings.elevation = 'auto'; this.notify('De eigen GeoTIFF zit niet in het projectbestand. Laad die opnieuw op.'); }
    const design = readDesign(p.design), names = new Map<string, string>();
    for (const { features, ...config } of p.layers) { const { id } = config, l = this.push(config); l.fileFeatures = features; if (id) names.set(id, l.config.id); }
    this.relabel(design, p.hidden, p.edits ?? {}, names);
    if (design.compare) this.settings.era.compare = false;
    if (!p.settings.source) this.settings.source = sourceFor([...this.hidden, ...Object.keys(this.edits), ...design.variants.flatMap((v) => v.removed)]);
    this.design.load(design);
    await this.generate();
    if (p.study) this.screening.restore(p.study.scope, p.study.parts); else this.screening.reset();
    for (const m of p.models) {
      const files = m.files.map((f) => new File([Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0))], f.name));
      try {
        const item = await this.addModel(files[0], files.slice(1));
        Object.assign(item, { scale: m.scale, up: m.up, offset: m.offset, placement: m.placement, white: m.white, replaceBelow: m.replaceBelow, variant: m.variant ?? '' });
        item.refresh();
        const [x, z] = this.frame.toScene(m.lon, m.lat);
        item.object.position.x = x; item.object.position.z = z; item.object.rotation.y = m.rotation;
        this.settle(item);
      } catch (e) { this.notify(`${files[0]?.name}: ${message(e)}`, 'error'); }
    }
    this.activate(null); this.rebuildBuildings(); this.changed();
  }
  modelBase(m: ModelItem): number { return (m.object.position.y - this.builtLift) / this.settings.exaggeration + this.hf.min; }
  buildingBases(): { building: Building; base: number }[] {
    const all = [...this.osmMesh.ranges, ...this.layers.flatMap((l) => l.mesh?.ranges ?? [])];
    return all.map((r) => ({ building: r.building, base: r.base / this.settings.exaggeration + this.hf.min }));
  }
}

/** Lengte van het deel van een lijnstuk binnen het vierkant met halve zijde h (Liang-Barsky). */
export function lengthInside(a: [number, number], b: [number, number], h: number): number {
  let t0 = 0, t1 = 1;
  for (const k of [0, 1] as const) {
    const d = b[k] - a[k];
    if (Math.abs(d) < 1e-9) { if (Math.abs(a[k]) > h) return 0; continue; }
    const p = (-h - a[k]) / d, q = (h - a[k]) / d;
    t0 = Math.max(t0, Math.min(p, q)); t1 = Math.min(t1, Math.max(p, q));
  }
  return t1 > t0 ? (t1 - t0) * Math.hypot(b[0] - a[0], b[1] - a[1]) : 0;
}
const ringArea = (r: [number, number][]) => Math.abs(r.reduce((s, [x, z], i) => { const [a, b] = r[(i + 1) % r.length]; return s + x * b - a * z; }, 0) / 2);

function maskCanvas(mask: Uint8Array, n: number): HTMLCanvasElement {
  const c = document.createElement('canvas'); c.width = c.height = n;
  const ctx = c.getContext('2d')!, img = ctx.createImageData(n, n);
  for (let k = 0; k < n * n; k++) if (mask[k]) img.data.set([47, 127, 174, 255], k * 4);
  ctx.putImageData(img, 0, 0);
  return c;
}
function textSprite(text: string, color: string, height: number): Sprite {
  const c = document.createElement('canvas'), ctx = c.getContext('2d')!;
  const font = '500 44px "IBM Plex Sans", sans-serif';
  ctx.font = font; c.width = Math.ceil(ctx.measureText(text).width) + 8; c.height = 60;
  ctx.font = font; ctx.fillStyle = color; ctx.textBaseline = 'middle'; ctx.fillText(text, 4, 32);
  const map = new CanvasTexture(c); map.colorSpace = SRGBColorSpace;
  const s = new Sprite(new SpriteMaterial({ map, transparent: true, depthTest: false }));
  s.scale.set((height * c.width) / c.height, height, 1); s.center.set(1, 0.5); s.renderOrder = 999;
  return s;
}

export const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function clip(features: Feature[], frame: Frame): Feature[] {
  const b = frame.bounds('EPSG:4326');
  return features.filter((f) => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const visit = (c: unknown): void => {
      if (!Array.isArray(c)) return;
      if (typeof c[0] === 'number') { minX = Math.min(minX, c[0]); maxX = Math.max(maxX, c[0]); minY = Math.min(minY, c[1]); maxY = Math.max(maxY, c[1]); } else c.forEach(visit);
    };
    if (f.geometry?.type === 'GeometryCollection') f.geometry.geometries.forEach((g) => 'coordinates' in g && visit(g.coordinates)); else if (f.geometry) visit(f.geometry.coordinates);
    return maxX >= b.minX && minX <= b.maxX && maxY >= b.minY && minY <= b.maxY;
  });
}
function toBase64(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve((r.result as string).split(',')[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(f);
  });
}
