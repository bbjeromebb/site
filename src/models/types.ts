/** Eén stuk geometrie in bronassen. Posities mogen 64-bits zijn, zodat grote coördinaten hun precisie behouden. */
export interface Piece {
  positions: ArrayLike<number>;
  normals?: ArrayLike<number>;
  uvs?: ArrayLike<number>;
  colors?: ArrayLike<number>;
  indices?: ArrayLike<number>;
  material: import('three').Material | import('three').Material[];
  groups?: { start: number; count: number; materialIndex?: number }[];
}
export type UpAxis = 'y' | 'z';

export interface GeoReference {
  crs: string;
  /** Middelpunt van het grondvlak in het bronstelsel. */
  x: number; y: number;
  /** Hoogte van het laagste punt, in meter. */
  base: number;
  /** Extra draaiing t.o.v. het rasternoorden, tegenwijzerzin in radialen. */
  rotation: number;
  guessed: boolean;
}
export interface RawModel {
  name: string; format: string; pieces: Piece[]; up: UpAxis; unitScale: number;
  crs?: string | null;
  mapConversion?: { crs: string | null; e: number; n: number; h: number; angle: number };
  warnings: string[];
}
