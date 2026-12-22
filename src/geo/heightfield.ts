/** Regelmatig hoogteraster over het gebied. Rij 0 = noordrand, kolom 0 = westrand; waarden in meter. */
export class Heightfield {
  readonly min: number;
  readonly max: number;

  constructor(readonly n: number, readonly size: number, readonly data: Float32Array, readonly source: string) {
    let min = Infinity, max = -Infinity;
    for (const v of data) { if (v < min) min = v; if (v > max) max = v; }
    this.min = min; this.max = max;
  }
  get step(): number { return this.size / (this.n - 1); }

  /** Bilineaire hoogte op scènecoördinaten; buiten het gebied geldt de randwaarde. */
  sample(x: number, z: number): number {
    const { n } = this;
    const u = Math.min(n - 1, Math.max(0, (x / this.size + 0.5) * (n - 1)));
    const v = Math.min(n - 1, Math.max(0, (z / this.size + 0.5) * (n - 1)));
    const i = Math.min(n - 2, Math.floor(u)), j = Math.min(n - 2, Math.floor(v));
    const fu = u - i, fv = v - j;
    const a = this.data[j * n + i], b = this.data[j * n + i + 1];
    const c = this.data[(j + 1) * n + i], d = this.data[(j + 1) * n + i + 1];
    return (a * (1 - fu) + b * fu) * (1 - fv) + (c * (1 - fu) + d * fu) * fv;
  }

  /** Helling in graden en richting (0 = noord, 90 = oost) waarnaar het terrein afloopt. */
  slope(x: number, z: number): { degrees: number; aspect: number } {
    const s = this.step;
    const dx = (this.sample(x + s, z) - this.sample(x - s, z)) / (2 * s);
    const dz = (this.sample(x, z + s) - this.sample(x, z - s)) / (2 * s);
    const aspect = (Math.atan2(-dx, dz) * 180) / Math.PI;
    return { degrees: (Math.atan(Math.hypot(dx, dz)) * 180) / Math.PI, aspect: (aspect + 360) % 360 };
  }

  smoothed(passes: number): Heightfield {
    const { n } = this;
    let src = this.data;
    for (let p = 0; p < passes; p++) {
      const out = new Float32Array(src.length);
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        let sum = 0, w = 0;
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          const a = i + di, b = j + dj;
          if (a < 0 || b < 0 || a >= n || b >= n) continue;
          const k = (di === 0 ? 2 : 1) * (dj === 0 ? 2 : 1);
          sum += src[b * n + a] * k; w += k;
        }
        out[j * n + i] = sum / w;
      }
      src = out;
    }
    return new Heightfield(n, this.size, src, this.source);
  }
}

export function flatHeightfield(size: number, n = 65): Heightfield {
  return new Heightfield(n, size, new Float32Array(n * n), 'Vlak terrein (geen hoogtedata)');
}

/** Vult ontbrekende cellen (NaN) met het gemiddelde van geldige buren. */
export function fillGaps(data: Float32Array, n: number): number {
  let missing = 0;
  for (const v of data) if (Number.isNaN(v)) missing++;
  if (missing === data.length) return missing;
  let left = missing;
  while (left > 0) {
    const next: [number, number][] = [];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const k = j * n + i;
      if (!Number.isNaN(data[k])) continue;
      let sum = 0, c = 0;
      if (i > 0 && !Number.isNaN(data[k - 1])) { sum += data[k - 1]; c++; }
      if (i < n - 1 && !Number.isNaN(data[k + 1])) { sum += data[k + 1]; c++; }
      if (j > 0 && !Number.isNaN(data[k - n])) { sum += data[k - n]; c++; }
      if (j < n - 1 && !Number.isNaN(data[k + n])) { sum += data[k + n]; c++; }
      if (c) next.push([k, sum / c]);
    }
    for (const [k, v] of next) data[k] = v;
    left -= next.length;
  }
  return missing;
}
