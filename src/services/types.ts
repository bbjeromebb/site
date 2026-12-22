export type LayerKind = 'wms' | 'wmts' | 'xyz' | 'arcgis' | 'wfs' | 'ogcapi' | 'file';

export interface TileMatrix {
  id: string; metersPerUnitPixel: number; originX: number; originY: number;
  tileWidth: number; tileHeight: number; cols: number; rows: number;
}
export interface WmtsConfig {
  crs: string; matrixSet: string; matrices: TileMatrix[]; style: string; format: string;
  template?: string; kvpUrl?: string; dimensions: Record<string, string>;
}
export interface VectorStyle { color: string; fill: boolean; width: number }
export interface ExtrudeConfig { enabled: boolean; attribute: string; mode: 'relative' | 'absolute'; fallback: number }

/** Alles wat nodig is om een laag opnieuw op te vragen; blijft bewaard tussen sessies. */
export interface LayerConfig {
  id: string; kind: LayerKind; title: string; url: string; name: string;
  visible: boolean; opacity: number; attribution?: string;
  version?: string; crs?: string; format?: string; style?: string; queryable?: boolean; legend?: string; maxSize?: number;
  infoFormats?: string[]; wmts?: WmtsConfig; vector?: VectorStyle; extrude?: ExtrudeConfig; axisYX?: boolean;
}

export interface LayerCandidate { name: string; title: string; abstract?: string; config: Omit<LayerConfig, 'id' | 'visible' | 'opacity'> }
export interface ServiceInfo { kind: LayerKind; title: string; layers: LayerCandidate[]; warnings: string[] }

export type Position = number[];
export interface Feature { type: 'Feature'; id?: string | number; properties: Record<string, unknown>; geometry: Geometry | null }
export type Geometry =
  | { type: 'Point'; coordinates: Position }
  | { type: 'MultiPoint' | 'LineString'; coordinates: Position[] }
  | { type: 'MultiLineString' | 'Polygon'; coordinates: Position[][] }
  | { type: 'MultiPolygon'; coordinates: Position[][][] }
  | { type: 'GeometryCollection'; geometries: Geometry[] };
