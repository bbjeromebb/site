import { BufferAttribute, BufferGeometry, DynamicDrawUsage, Group, Line, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, SphereGeometry } from 'three';
import type { Hydrology } from '../geo/analysis';
import type { Heightfield } from '../geo/heightfield';
import { sunPosition } from './sun';

const TRAIL = 9;

/** Regendruppels die het afvoernetwerk volgen. Toont waar water heen loopt; het is geen hydraulische berekening. */
export class RainFlow {
  readonly lines = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9, depthWrite: false }));
  running = false;
  private cell = new Int32Array(0);
  private age = new Float32Array(0);
  private history = new Float32Array(0);
  private hf!: Heightfield;
  private h!: Hydrology;
  private y!: (x: number, z: number) => number;
  private carry = 0;
  constructor() { this.lines.frustumCulled = false; this.lines.visible = false; }

  start(hf: Heightfield, h: Hydrology, y: (x: number, z: number) => number, count = 5000): void {
    this.hf = hf; this.h = h; this.y = y;
    this.cell = new Int32Array(count); this.age = new Float32Array(count); this.history = new Float32Array(count * TRAIL * 3);
    const g = new BufferGeometry();
    const col = new Float32Array(count * (TRAIL - 1) * 6);
    for (let i = 0; i < count; i++) for (let s = 0; s < TRAIL - 1; s++) for (let e = 0; e < 2; e++) {
      const f = 1 - (s + e) / TRAIL, q = (i * (TRAIL - 1) + s) * 6 + e * 3;
      col[q] = 0.12 + 0.1 * f; col[q + 1] = 0.42 + 0.3 * f; col[q + 2] = 0.72 + 0.28 * f;
    }
    g.setAttribute('position', new BufferAttribute(new Float32Array(count * (TRAIL - 1) * 6), 3).setUsage(DynamicDrawUsage));
    g.setAttribute('color', new BufferAttribute(col, 3));
    this.lines.geometry.dispose(); this.lines.geometry = g;
    for (let i = 0; i < count; i++) { this.spawn(i); this.age[i] = Math.random() * 120; }
    this.running = this.lines.visible = true;
  }
  stop(): void { this.running = this.lines.visible = false; }

  private point(k: number): [number, number, number] {
    const { n, size } = this.hf;
    const x = ((k % n) / (n - 1) - 0.5) * size, z = (Math.floor(k / n) / (n - 1) - 0.5) * size;
    return [x, this.y(x, z) + size * 0.0012, z];
  }
  private spawn(i: number): void {
    this.cell[i] = Math.floor(Math.random() * this.h.parent.length);
    this.age[i] = 0;
    const p = this.point(this.cell[i]);
    for (let s = 0; s < TRAIL; s++) this.history.set(p, (i * TRAIL + s) * 3);
  }
  /** Geeft terug of er opnieuw getekend moet worden. */
  tick(dt: number): boolean {
    if (!this.running) return false;
    this.carry += Math.min(dt, 0.1);
    const interval = Math.min(0.05, 0.05 * (257 / this.hf.n));
    if (this.carry < interval) return false;
    this.carry = 0;
    const out = this.lines.geometry.getAttribute('position') as BufferAttribute;
    const a = out.array as Float32Array, H = this.history;
    for (let i = 0; i < this.cell.length; i++) {
      const next = this.h.parent[this.cell[i]];
      if (next < 0 || (this.age[i] += 1) > 400) this.spawn(i);
      else {
        this.cell[i] = next;
        const o = i * TRAIL * 3;
        H.copyWithin(o + 3, o, o + (TRAIL - 1) * 3);
        H.set(this.point(next), o);
      }
      for (let s = 0; s < TRAIL - 1; s++) { const o = (i * TRAIL + s) * 3; a.set(H.subarray(o, o + 6), (i * (TRAIL - 1) + s) * 6); }
    }
    out.needsUpdate = true;
    return true;
  }
}

/** Zonnebanen op de zonnewendes, de equinox en de gekozen dag, rond het midden van het gebied. */
export class SunPaths {
  readonly group = new Group();
  constructor() { this.group.visible = false; this.group.name = 'zonnebanen'; }

  update(lon: number, lat: number, date: string, moment: { azimuth: number; altitude: number }, radius: number, base: number): void {
    for (const c of [...this.group.children] as Mesh[]) { c.geometry.dispose(); (c.material as MeshBasicMaterial).dispose(); this.group.remove(c); }
    const year = date.slice(0, 4);
    const at = (azimuth: number, altitude: number): [number, number, number] => [Math.sin(azimuth) * Math.cos(altitude) * radius, base + Math.sin(altitude) * radius, -Math.cos(azimuth) * Math.cos(altitude) * radius];
    const arc = (day: string, color: string, opacity: number) => {
      const pts: number[] = [];
      const start = Date.parse(`${day}T00:00:00Z`) - (lon / 15) * 3600000;
      for (let m = 0; m <= 1440; m += 5) { const p = sunPosition(new Date(start + m * 60000), lon, lat); if (p.altitude >= 0) pts.push(...at(p.azimuth, p.altitude)); }
      const g = new BufferGeometry(); g.setAttribute('position', new BufferAttribute(new Float32Array(pts), 3));
      this.group.add(new Line(g, new LineBasicMaterial({ color, transparent: true, opacity })));
    };
    arc(`${year}-06-21`, '#d9822b', 0.6); arc(`${year}-03-20`, '#8a8f6a', 0.6); arc(`${year}-12-21`, '#4f7fa8', 0.6); arc(date, '#e4572e', 1);
    const ring: number[] = [];
    for (let a = 0; a <= 360; a += 3) ring.push(...at((a * Math.PI) / 180, 0));
    const g = new BufferGeometry(); g.setAttribute('position', new BufferAttribute(new Float32Array(ring), 3));
    this.group.add(new Line(g, new LineBasicMaterial({ color: '#8f8a7d', transparent: true, opacity: 0.5 })));
    if (moment.altitude > 0) {
      const ball = new Mesh(new SphereGeometry(radius * 0.03, 20, 12), new MeshBasicMaterial({ color: '#f5a623' }));
      ball.position.set(...at(moment.azimuth, moment.altitude)); this.group.add(ball);
    }
  }
}
