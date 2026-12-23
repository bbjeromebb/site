import type { App } from '../app';
import { message } from '../app';
import { inFlanders } from '../geo/elevation';
import { renderRaster } from '../services/raster';
import { coverage, PERIODS, type Period } from './periods';

/** '' staat voor het gewone model van vandaag. */
export interface EraSettings { on: boolean; left: string; right: string; compare: boolean; split: number; opacity: number; buildings: boolean; layers: boolean }
export const eraDefaults = (): EraSettings => ({ on: false, left: 'ferraris', right: '', compare: false, split: 0.5, opacity: 1, buildings: false, layers: false });
export type Side = 'left' | 'right';
export interface Shown { period: Period; canvas: HTMLCanvasElement; cover: number }
interface SideState { shown: Shown | null; loading: boolean; error: string; abort: AbortController }

export const TODAY = 'Model van vandaag';
/** Een beeld van 2048 px weegt 16 MB in het geheugen. */
const CACHE = 8;
const PAUSE = 2200;

function coverOf(canvas: HTMLCanvasElement): number {
  const c = document.createElement('canvas');
  c.width = c.height = 48;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(canvas, 0, 0, 48, 48);
  return coverage(ctx.getImageData(0, 0, 48, 48).data);
}

export class TimeTravel {
  /** Periodes met een kaart of foto voor dit gebied; null zolang dat niet nagegaan is. */
  stops: Period[] | null = null;
  playing = false;
  private readonly sides: Record<Side, SideState> = { left: this.blank(), right: this.blank() };
  private readonly cache = new Map<string, Shown>();
  private probe = new AbortController();
  private timer = 0;

  constructor(private readonly app: App) {}

  private blank(): SideState { return { shown: null, loading: false, error: '', abort: new AbortController() }; }
  get settings(): EraSettings { return this.app.settings.era; }
  get available(): boolean { return inFlanders(this.app.frame.lon, this.app.frame.lat); }
  get active(): boolean { return this.settings.on && this.available; }
  get comparing(): boolean { return this.active && this.settings.compare; }
  state(side: Side): Readonly<SideState> { return this.sides[side]; }
  /** Wat er echt op het model ligt. Tijdens het laden is dat nog de vorige periode. */
  shown(side: Side): Shown | null { return this.active ? this.sides[side].shown : null; }
  title(side: Side): string { return this.shown(side)?.period.title ?? TODAY; }
  hidesBuildings(side: Side): boolean { return !this.settings.buildings && Boolean(this.shown(side)); }

  /** Nieuw gebied: alle beelden vervallen. */
  reset(): void {
    this.pause(); this.probe.abort(); this.stops = null; this.cache.clear();
    for (const s of ['left', 'right'] as const) { this.sides[s].abort.abort(); this.sides[s] = this.blank(); }
  }

  async start(): Promise<void> {
    this.settings.on = true;
    if (this.app.design.comparing) this.settings.compare = false;
    this.app.save();
    this.app.paint(); this.app.refresh();
    if (!this.available) return;
    if (!this.stops) await this.findStops();
    if (this.stops && this.active) await this.load();
  }
  stop(): void { this.pause(); this.settings.on = false; this.app.save(); this.app.paint(); this.app.refresh(); }
  setCompare(on: boolean): void {
    this.settings.compare = on; this.app.save();
    // De schuiflijn kan maar één vergelijking tegelijk tonen.
    if (on && this.app.design.comparing) this.app.design.setCompare(false);
    this.app.paint(); this.app.refresh();
    void this.load();
  }

  private async findStops(): Promise<void> {
    this.probe.abort(); this.probe = new AbortController();
    const { signal } = this.probe, { frame } = this.app;
    const empty = new Set<string>();
    const queue = PERIODS.filter((p) => p.partial);
    // Een kleine proefopname volstaat. Lukt die niet, dan blijft de periode op de tijdlijn staan.
    const work = async () => { for (let p = queue.shift(); p; p = queue.shift()) try { if (coverOf(await renderRaster(p.config, frame, 96, signal)) < 0.01) empty.add(p.id); } catch { if (signal.aborted) return; } };
    await Promise.all([work(), work(), work()]);
    if (signal.aborted) return;
    this.stops = PERIODS.filter((p) => !empty.has(p.id));
    const { settings } = this;
    if (settings.left && !this.find(settings.left)) settings.left = (this.stops.find((p) => p.id === 'vandermaelen') ?? this.stops[0]).id;
    if (settings.right && !this.find(settings.right)) settings.right = '';
    this.app.refresh();
  }
  private find(id: string): Period | undefined { return this.stops?.find((p) => p.id === id); }
  index(side: Side): number { const i = this.stops?.findIndex((p) => p.id === this.settings[side]) ?? -1; return i < 0 ? this.stops?.length ?? 0 : i; }

  private load(): Promise<unknown> { return Promise.all([this.show('left'), this.comparing && this.show('right')]); }
  async go(side: Side, index: number): Promise<void> {
    if (!this.stops) return;
    this.settings[side] = this.stops[index]?.id ?? '';
    this.app.save(); this.app.refresh();
    await this.show(side);
  }

  async show(side: Side): Promise<void> {
    const s = this.sides[side];
    s.abort.abort(); s.abort = new AbortController(); s.error = '';
    const { signal } = s.abort, { frame } = this.app;
    const period = this.find(this.settings[side]);
    if (!period) s.shown = null;
    else {
      let item = this.cache.get(period.id);
      if (!item) {
        s.loading = true; this.app.refresh();
        try {
          const canvas = await renderRaster(period.config, frame, 2048, signal);
          if (signal.aborted) return;
          item = { period, canvas, cover: coverOf(canvas) };
        } catch (e) {
          if (signal.aborted) return;
          s.loading = false; s.error = message(e); this.pause(); this.app.refresh();
          return;
        }
      }
      // Laatst gebruikte achteraan; de oudste valt weg.
      this.cache.delete(period.id); this.cache.set(period.id, item);
      while (this.cache.size > CACHE) this.cache.delete(this.cache.keys().next().value!);
      s.shown = item;
    }
    s.loading = false;
    this.app.paint(); this.app.refresh();
  }

  play(): void {
    if (this.playing) { this.pause(); this.app.refresh(); return; }
    if (!this.stops) return;
    this.playing = true;
    const step = async () => {
      const i = this.index('left');
      if (!this.playing || !this.stops) return;
      if (i >= this.stops.length) { this.pause(); this.app.refresh(); return; }
      await this.go('left', i + 1);
      if (this.playing) this.timer = window.setTimeout(() => void step(), PAUSE);
    };
    // Op het einde begint het afspelen opnieuw bij de oudste periode.
    if (this.index('left') >= this.stops.length) void this.go('left', 0).then(() => { if (this.playing) this.timer = window.setTimeout(() => void step(), PAUSE); });
    else void step();
    this.app.refresh();
  }
  pause(): void { this.playing = false; clearTimeout(this.timer); }
}
