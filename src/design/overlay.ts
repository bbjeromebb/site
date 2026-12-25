import { CanvasTexture, Color, Group, Sprite, SpriteMaterial, SRGBColorSpace } from 'three';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import type { Viewer } from '../scene/viewer';

export type P3 = [number, number, number];
export interface Path { points: P3[]; color: string }
export interface Label { at: P3; text: string; color: string }

const PX = 13;
function plate(text: string, color: string): Sprite {
  const c = document.createElement('canvas'), ctx = c.getContext('2d')!, k = 3;
  const font = `600 ${PX * k}px "IBM Plex Sans", sans-serif`;
  const rows = text.split('\n').slice(0, 6).map((r) => (r.length > 60 ? `${r.slice(0, 59)}…` : r));
  ctx.font = font;
  const line = PX * 1.35 * k, pad = 6 * k, stem = 9 * k;
  c.width = Math.ceil(Math.max(...rows.map((r) => ctx.measureText(r).width)) + pad * 2.4); c.height = Math.ceil(rows.length * line + pad + stem);
  ctx.font = font; ctx.fillStyle = '#14191be6';
  ctx.beginPath(); ctx.roundRect(0, 0, c.width, c.height - stem, 5 * k); ctx.fill();
  ctx.fillStyle = color; ctx.fillRect(c.width / 2 - k, c.height - stem, 2 * k, stem);
  ctx.fillStyle = '#ffffff'; ctx.textBaseline = 'middle';
  rows.forEach((r, i) => ctx.fillText(r, pad * 1.2, pad / 2 + line * (i + 0.5)));
  const map = new CanvasTexture(c); map.colorSpace = SRGBColorSpace;
  const s = new Sprite(new SpriteMaterial({ map, transparent: true, depthTest: false, toneMapped: false }));
  s.center.set(0.5, 0); s.renderOrder = 1001;
  s.userData.size = [c.width / k, c.height / k];
  return s;
}

/** Lijnen en opschriften die door de bebouwing heen zichtbaar blijven. Hoort niet bij het model en gaat niet mee in een export. */
export class Overlay {
  readonly group = new Group();
  private readonly lines = new LineSegments2(new LineSegmentsGeometry(), new LineMaterial({ vertexColors: true, linewidth: 3, depthTest: false, transparent: true, toneMapped: false }));
  private readonly labels = new Group();
  constructor() { this.lines.renderOrder = 1000; this.lines.frustumCulled = false; this.lines.visible = false; this.group.add(this.lines, this.labels); }

  set(paths: Path[], labels: Label[]): void {
    const pos: number[] = [], col: number[] = [], c = new Color();
    for (const p of paths) for (let i = 1; i < p.points.length; i++) { c.set(p.color); pos.push(...p.points[i - 1], ...p.points[i]); col.push(c.r, c.g, c.b, c.r, c.g, c.b); }
    this.lines.visible = pos.length > 0;
    this.lines.geometry.dispose(); this.lines.geometry = new LineSegmentsGeometry();
    if (pos.length) this.lines.geometry.setPositions(pos).setColors(col);
    for (const s of [...this.labels.children] as Sprite[]) { s.material.map?.dispose(); s.material.dispose(); this.labels.remove(s); }
    for (const l of labels) { const s = plate(l.text, l.color); s.position.set(...l.at); this.labels.add(s); }
  }
  set labelled(on: boolean) { this.labels.visible = on; }
  /** Houdt opschriften op schermgrootte en schuift ze omhoog waar ze elkaar zouden bedekken. */
  fit(viewer: Viewer): void {
    const taken: [number, number, number, number][] = [];
    for (const s of this.labels.children as Sprite[]) {
      const k = viewer.metresPerPixel(s.position), [w, h] = s.userData.size as [number, number], [x, y] = viewer.toScreen(s.position);
      let up = 0;
      for (let i = 0; i < taken.length; i++) { const [l, t, r, b] = taken[i]; if (x - w / 2 < r && x + w / 2 > l && y - up > t && y - up - h < b) { up = y - t + 2; i = -1; } }
      taken.push([x - w / 2, y - up - h, x + w / 2, y - up]);
      s.center.set(0.5, -up / h); s.scale.set(w * k, h * k, 1);
    }
  }
}
