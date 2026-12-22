import { Color, Matrix4, MeshStandardMaterial, Vector3 } from 'three';
import wasmUrl from 'web-ifc/web-ifc.wasm?url';
import { normalizeCrs } from '../geo/frame';
import type { Piece, RawModel } from './types';

export async function readIfc(buffer: ArrayBuffer, name: string): Promise<RawModel> {
  const WebIFC = await import('web-ifc');
  const api = new WebIFC.IfcAPI();
  await api.Init(() => wasmUrl, true);
  const model = api.OpenModel(new Uint8Array(buffer), { COORDINATE_TO_ORIGIN: false });
  if (model < 0) throw new Error('Het IFC-bestand kan niet gelezen worden.');
  try {
    const buckets = new Map<string, { positions: number[]; normals: number[]; indices: number[]; color: { x: number; y: number; z: number; w: number } }>();
    const p = new Vector3();
    api.StreamAllMeshes(model, (mesh) => {
      for (let i = 0; i < mesh.geometries.size(); i++) {
        const placed = mesh.geometries.get(i);
        const geometry = api.GetGeometry(model, placed.geometryExpressID);
        const v = api.GetVertexArray(geometry.GetVertexData(), geometry.GetVertexDataSize());
        const idx = api.GetIndexArray(geometry.GetIndexData(), geometry.GetIndexDataSize());
        const c = placed.color;
        const key = [c.x, c.y, c.z, c.w].map((n) => n.toFixed(3)).join();
        let b = buckets.get(key);
        if (!b) buckets.set(key, (b = { positions: [], normals: [], indices: [], color: { x: c.x, y: c.y, z: c.z, w: c.w } }));
        const m = new Matrix4().fromArray(placed.flatTransformation);
        const start = b.positions.length / 3;
        for (let k = 0; k < v.length; k += 6) {
          p.set(v[k], v[k + 1], v[k + 2]).applyMatrix4(m); b.positions.push(p.x, p.y, p.z);
          p.set(v[k + 3], v[k + 4], v[k + 5]).transformDirection(m); b.normals.push(p.x, p.y, p.z);
        }
        for (const k of idx) b.indices.push(start + k);
        geometry.delete();
      }
    });
    const pieces: Piece[] = [...buckets.values()].map(({ positions, normals, indices, color }) => ({
      positions, normals, indices,
      material: new MeshStandardMaterial({ color: new Color(color.x, color.y, color.z), roughness: 0.85, side: 2, transparent: color.w < 0.99, opacity: Math.max(0.15, color.w) }),
    }));
    if (!pieces.length) throw new Error('Het IFC-bestand bevat geen zichtbare geometrie.');

    let mapConversion: RawModel['mapConversion'];
    const ids = api.GetLineIDsWithType(model, WebIFC.IFCMAPCONVERSION);
    if (ids.size()) {
      const line = api.GetLine(model, ids.get(0));
      const crsIds = api.GetLineIDsWithType(model, WebIFC.IFCPROJECTEDCRS);
      const crsName = crsIds.size() ? (api.GetLine(model, crsIds.get(0)).Name?.value as string | undefined) : undefined;
      mapConversion = {
        crs: normalizeCrs(crsName), e: Number(line.Eastings?.value ?? 0), n: Number(line.Northings?.value ?? 0), h: Number(line.OrthogonalHeight?.value ?? 0),
        angle: Math.atan2(Number(line.XAxisOrdinate?.value ?? 0), Number(line.XAxisAbscissa?.value ?? 1)),
      };
    }
    return { name, format: 'IFC', pieces, up: 'y', unitScale: 1, mapConversion, warnings: [] };
  } finally {
    api.CloseModel(model);
  }
}
