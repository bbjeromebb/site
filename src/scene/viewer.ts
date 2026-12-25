import {
  AmbientLight, Color, DirectionalLight, Group, HemisphereLight, NeutralToneMapping, OrthographicCamera, PCFShadowMap, PerspectiveCamera,
  Plane, Raycaster, Scene, Spherical, Vector2, Vector3, WebGLRenderer, type Intersection, type Object3D,
} from 'three';
import { MapControls } from 'three/examples/jsm/controls/MapControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import type { Section } from './section';
import { Terrain } from './terrain';

export type ViewKind = 'persp' | 'axo' | 'plan' | 'section';

type Triple = [number, number, number];
/** Stand van de camera in de scène. */
export interface Pose { kind: ViewKind; position: Triple; target: Triple; zoom: number; span: number; /** Beeldverhouwing waarvoor de stand gekozen is; op een ander scherm blijft dat hele beeld zichtbaar. */ aspect?: number }

export class Viewer {
  readonly scene = new Scene();
  private readonly persp = new PerspectiveCamera(40, 1, 1, 50000);
  private readonly ortho = new OrthographicCamera(-1, 1, 1, -1, 1, 50000);
  camera: PerspectiveCamera | OrthographicCamera = this.persp;
  kind: ViewKind = 'persp';
  spin = 0;
  /** Wordt elke beeldstap aangeroepen; geeft true terug als er getekend moet worden. */
  onTick: ((dt: number) => boolean) | null = null;
  /** Plaats van de schuiflijn (0 tot 1), of null voor één beeld. */
  split: number | null = null;
  /** Past de scène aan voor een kant van de schuiflijn; null herstelt de gewone toestand. */
  onSide: ((side: 'left' | 'right' | null) => void) | null = null;
  /** Net voor het tekenen, om opschriften op schermgrootte te houden. */
  onFrame: (() => void) | null = null;
  onMove: ((e: PointerEvent) => void) | null = null;
  private flight: { from: Pose; to: Pose; t: number; seconds: number } | null = null;
  private span = 1000;
  /** Snede voor het zicht 'section', met het maaiveld in haar midden; null kijkt van zuid naar noord. */
  cut: { line: Section; ground: number } | null = null;
  private framed: number | null = null;
  readonly renderer: WebGLRenderer;
  readonly controls: MapControls;
  readonly gizmo: TransformControls;
  readonly terrain = new Terrain();
  /** Alles wat bij het model hoort en geëxporteerd wordt. */
  readonly content = new Group();
  readonly sun = new DirectionalLight('#fff4e0', 3);
  private readonly sky = new HemisphereLight('#dfe9f2', '#b9ad98', 1.3);
  private readonly ray = new Raycaster();
  private dirty = true;
  private shade = true;
  onClick: ((e: PointerEvent) => void) | null = null;

  constructor(readonly container: HTMLElement) {
    this.renderer = new WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    // De schaduw volgt de zon en het model, niet de camera: ze wordt enkel hertekend als invalidate dat vraagt.
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.toneMapping = NeutralToneMapping;
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    const canvas = this.renderer.domElement;
    canvas.tabIndex = 0;
    canvas.setAttribute('aria-label', '3D-model van het gebied');
    container.append(canvas);
    this.setBackground('#e9e6df');

    this.content.name = 'model';
    this.content.add(this.terrain.group);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(4096, 4096);
    this.scene.add(this.content, this.sky, new AmbientLight('#fff', 0.25), this.sun, this.sun.target);

    this.controls = new MapControls(this.camera, canvas);
    this.controls.enableDamping = true; this.controls.dampingFactor = 0.12;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.02;
    this.controls.addEventListener('change', () => this.repaint());
    this.gizmo = new TransformControls(this.camera, canvas);
    this.gizmo.setSize(0.8);
    this.gizmo.addEventListener('change', () => this.repaint());
    this.gizmo.addEventListener('objectChange', () => this.invalidate());
    this.gizmo.addEventListener('dragging-changed', (e) => { this.controls.enabled = !e.value; });
    this.scene.add(this.gizmo.getHelper());

    let down: { x: number; y: number } | null = null;
    canvas.addEventListener('pointerdown', (e) => { down = e.button === 0 && !this.gizmo.axis ? { x: e.clientX, y: e.clientY } : null; });
    canvas.addEventListener('pointerdown', () => { this.flight = null; });
    canvas.addEventListener('wheel', () => { this.flight = null; }, { passive: true });
    canvas.addEventListener('pointermove', (e) => { if (!e.buttons) this.onMove?.(e); });
    canvas.addEventListener('pointerup', (e) => {
      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 5) this.onClick?.(e);
      down = null;
    });
    // Een nieuwe maat wist het canvas. Meteen tekenen voorkomt een lege flits als een paneel open- of dichtklapt.
    new ResizeObserver(() => { this.resize(); if (this.dirty) { this.dirty = false; this.draw(); } }).observe(container);
    this.resize();
    let last = performance.now();
    this.renderer.setAnimationLoop((now) => {
      const dt = Math.min(0.2, Math.max(0, (now - last) / 1000)); last = now;
      if (this.onTick?.(dt)) this.dirty = true;
      this.controls.autoRotate = this.spin > 0 && this.kind !== 'plan' && this.kind !== 'section';
      this.controls.autoRotateSpeed = this.spin;
      this.advance(dt);
      this.controls.update(dt);
      if (this.dirty) { this.dirty = false; this.draw(); }
    });
  }

  /** Meter per schermpixel ter hoogte van een punt. */
  metresPerPixel(p: Vector3): number {
    const h = Math.max(1, this.renderer.getSize(new Vector2()).y);
    if (this.camera === this.ortho) return (this.ortho.top - this.ortho.bottom) / this.ortho.zoom / h;
    const depth = p.clone().sub(this.camera.position).dot(this.camera.getWorldDirection(new Vector3()));
    return (2 * Math.max(0.1, depth) * Math.tan((this.persp.fov * Math.PI) / 360)) / this.persp.zoom / h;
  }

  /** Plaats op het scherm in pixels, vanaf linksboven. */
  toScreen(p: Vector3): [number, number] {
    this.camera.updateMatrixWorld();
    const { x: w, y: h } = this.renderer.getSize(new Vector2()), q = p.clone().project(this.camera);
    return [((q.x + 1) / 2) * w, ((1 - q.y) / 2) * h];
  }

  get pose(): Pose { return { kind: this.kind, position: this.camera.position.toArray(), target: this.controls.target.toArray(), zoom: this.ortho.zoom, span: this.span }; }
  /** Stand met de beeldverhouwing erbij, om elders hetzelfde beeld te tonen. */
  get framing(): Pose { return { ...this.pose, aspect: +Math.max(this.framed ?? 0, this.persp.aspect).toFixed(4) }; }
  /** Gaat naar een stand, met een vlucht als het soort zicht gelijk blijft. */
  fly(to: Pose, area: number, seconds: number): void {
    const from = this.pose;
    if (to.kind !== from.kind) { this.view(to.kind, area); seconds = 0; }
    this.flight = seconds > 0 ? { from, to, t: 0, seconds } : null;
    if (!this.flight) this.place(to);
  }
  get flying(): boolean { return this.flight !== null; }
  private place(p: Pose): void {
    this.controls.target.fromArray(p.target); this.camera.position.fromArray(p.position);
    this.span = p.span; this.ortho.zoom = p.zoom; this.framed = p.aspect ?? null;
    this.project(this.persp.aspect);
    this.controls.update(); this.repaint();
  }
  private advance(dt: number): void {
    const f = this.flight;
    if (!f) return;
    f.t = Math.min(1, f.t + dt / f.seconds);
    const k = f.t * f.t * (3 - 2 * f.t), mix = (a: number, b: number) => a + (b - a) * k;
    const target = new Vector3().fromArray(f.from.target).lerp(new Vector3().fromArray(f.to.target), k);
    // Rond het doel draaien in plaats van er rechtdoor te gaan.
    const arm = (p: Pose) => new Spherical().setFromVector3(new Vector3().fromArray(p.position).sub(new Vector3().fromArray(p.target)));
    const a = arm(f.from), b = arm(f.to);
    const turn = Math.atan2(Math.sin(b.theta - a.theta), Math.cos(b.theta - a.theta));
    const at = new Vector3().setFromSpherical(new Spherical(a.radius * (b.radius / a.radius) ** k, mix(a.phi, b.phi), a.theta + turn * k)).add(target);
    if (f.t >= 1) { this.flight = null; this.place(f.to); } else this.place({ kind: f.to.kind, position: at.toArray(), target: target.toArray(), zoom: f.from.zoom * (f.to.zoom / f.from.zoom) ** k, span: mix(f.from.span, f.to.span) });
  }

  private draw(): void {
    const r = this.renderer;
    this.onFrame?.();
    r.shadowMap.needsUpdate = this.shade || this.split !== null; this.shade = false;
    if (this.split === null) { this.onSide?.('left'); r.render(this.scene, this.camera); }
    else {
      const { x: w, y: h } = r.getSize(new Vector2()), x = Math.round(w * this.split);
      r.setScissorTest(true);
      r.setScissor(0, 0, x, h); this.onSide?.('left'); r.render(this.scene, this.camera);
      // Rechts kunnen andere gebouwen staan, dus ook een andere schaduw. Daarna klopt ze niet meer voor één beeld.
      r.shadowMap.needsUpdate = this.shade = true;
      r.setScissor(x, 0, w - x, h); this.onSide?.('right'); r.render(this.scene, this.camera);
      r.setScissorTest(false);
    }
    this.onSide?.(null);
  }
  /** Kant van de schuiflijn waar een klik valt. */
  sideOf(e: PointerEvent): 'left' | 'right' {
    const r = this.renderer.domElement.getBoundingClientRect();
    return this.split !== null && (e.clientX - r.left) / r.width > this.split ? 'right' : 'left';
  }

  /** Tekent opnieuw, met de schaduw erbij: na een wijziging aan zon, terrein, gebouwen of bomen. */
  invalidate(): void { this.dirty = this.shade = true; }
  /** Tekent opnieuw met de bestaande schaduw: na een wijziging aan camera, kleuren of lijnen. */
  repaint(): void { this.dirty = true; }
  setBackground(color: string): void { this.scene.background = new Color(color); this.invalidate(); }

  private resize(): void {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (!w || !h) return;
    this.project(w / h);
    this.renderer.setSize(w, h);
    this.repaint();
  }

  private project(aspect: number): void {
    // Een smaller scherm dan dat van de afzender toont boven en onder wat meer, zodat links en rechts niets wegvalt.
    const own = this.framed ?? aspect, widen = Math.max(1, own / aspect);
    this.persp.aspect = aspect; this.persp.zoom = 1 / widen; this.persp.updateProjectionMatrix();
    const h = (this.span / 2) * Math.max(1, 1.15 / own) * widen;
    Object.assign(this.ortho, { left: -h * aspect, right: h * aspect, top: h, bottom: -h });
    this.ortho.updateProjectionMatrix();
  }

  frameArea(size: number, height: number): void {
    this.persp.near = Math.max(0.5, size / 2000); this.persp.far = size * 12;
    this.ortho.near = 0.1; this.ortho.far = size * 12;
    this.controls.minDistance = 5; this.controls.maxDistance = size * 5;
    this.view(this.kind, size, height);
  }

  view(kind: ViewKind, area: number, height = 0): void {
    this.kind = kind; this.flight = null; this.framed = null;
    // Hoge modellen (of uiteengetrokken lagen) vragen meer afstand.
    const size = kind === 'plan' ? area : area + Math.max(0, height - area * 0.1) * 0.8;
    this.camera = kind === 'persp' ? this.persp : this.ortho;
    this.controls.object = this.camera; this.gizmo.camera = this.camera;
    const flat = kind === 'plan' || kind === 'section';
    this.controls.enableRotate = !flat;
    this.controls.minPolarAngle = 0;
    this.controls.maxPolarAngle = kind === 'section' ? Math.PI / 2 : Math.PI / 2 - 0.02;
    // In een snede moet op en neer slepen het beeld verschuiven, niet de camera naar achter of voor.
    this.controls.screenSpacePanning = kind === 'section';
    this.controls.target.set(0, height / 2, 0);
    const aspect = this.persp.aspect;
    if (kind === 'persp') {
      const d = size * 1.2 * Math.max(1, 1.3 / aspect);
      this.persp.position.set(-d * 0.62, d * 0.85, d * 0.98);
    } else {
      this.span = kind === 'axo' ? size * 1.45 : kind === 'plan' ? size * 1.12 : (size * 1.1) / Math.max(1, aspect);
      const cut = kind === 'section' ? this.cut : null;
      // Marge voor de letters A en B naast de knoppen.
      if (cut) this.span = (Math.max(cut.line.length, 20) * 1.35) / Math.max(1, aspect);
      this.ortho.zoom = 1;
      const d = size * 3;
      if (kind === 'axo') this.ortho.position.set(-d * 0.55, d * 0.65, d * 0.55);
      else if (kind === 'plan') this.ortho.position.set(0, d, 0.01);
      else if (cut) {
        // Een korte snede toont niet de hele hoogte van het model: dan telt het maaiveld ter plaatse.
        const { mid: [x, z], look: [lx, lz] } = cut.line, y = this.span > height * 1.2 ? height / 2 : cut.ground + this.span * 0.12;
        this.controls.target.set(x, y, z); this.ortho.position.set(x - lx * d, y, z - lz * d);
      } else this.ortho.position.set(0, height / 2, d);
    }
    this.project(aspect);
    this.controls.update();
    this.invalidate();
  }

  /** Verticale snede: alles tussen de kijker en de lijn wordt weggesneden. */
  setSection(s: Section | null): void {
    this.renderer.clippingPlanes = s ? [new Plane(new Vector3(s.look[0], 0, s.look[1]), -(s.mid[0] * s.look[0] + s.mid[1] * s.look[1]))] : [];
    this.repaint();
  }

  setSun(azimuth: number, altitude: number, size: number, height: number): void {
    const up = altitude > 0.01;
    const d = size * 2;
    const a = Math.max(altitude, 0.02);
    this.sun.position.set(Math.sin(azimuth) * Math.cos(a) * d, Math.sin(a) * d, -Math.cos(azimuth) * Math.cos(a) * d);
    this.sun.intensity = up ? 2.7 * Math.min(1, 0.35 + altitude * 1.6) : 0;
    this.sky.intensity = up ? 1.05 : 0.6;
    const s = this.sun.shadow.camera, r = size * 0.74 + height;
    s.left = s.bottom = -r; s.right = s.top = r; s.near = 1; s.far = d * 2 + height;
    s.updateProjectionMatrix();
    this.sun.shadow.normalBias = size / 4096;
    this.sun.shadow.bias = -0.0004;
    this.invalidate();
  }

  pick(e: PointerEvent, objects: Object3D[]): Intersection | null {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.ray.setFromCamera(new Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.camera);
    // Wat de snede wegsnijdt, is niet zichtbaar en dus ook niet aanklikbaar.
    return this.ray.intersectObjects(objects.filter((o) => o.visible), true).find((i) => this.renderer.clippingPlanes.every((p) => p.distanceToPoint(i.point) > -1e-3)) ?? null;
  }
  pickPlane(e: PointerEvent): Vector3 | null {
    this.pick(e, []);
    return this.ray.ray.intersectPlane(new Plane(new Vector3(0, 1, 0), 0), new Vector3());
  }

  snapshot(scale: number): Promise<Blob> {
    const size = this.renderer.getSize(new Vector2()), ratio = this.renderer.getPixelRatio();
    const helper = this.gizmo.getHelper(), shown = helper.visible;
    helper.visible = false;
    this.renderer.setPixelRatio(scale);
    this.renderer.setSize(size.x, size.y);
    this.draw();
    return new Promise((resolve, reject) => this.renderer.domElement.toBlob((b) => {
      helper.visible = shown;
      this.renderer.setPixelRatio(ratio); this.renderer.setSize(size.x, size.y); this.repaint();
      if (b) resolve(b); else reject(new Error('De afbeelding kan niet gemaakt worden.'));
    }, 'image/png'));
  }
}
