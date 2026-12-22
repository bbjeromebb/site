import { LoadingManager, Material, Mesh, MeshStandardMaterial, Object3D, type BufferGeometry } from 'three';
import type { Piece, RawModel, UpAxis } from './types';

export const MODEL_EXTENSIONS = ['glb', 'gltf', 'obj', 'stl', 'ply', 'dae', 'fbx', '3ds', '3mf', 'ifc', 'cityjson', 'json', 'gml', 'xml'];
const SIDECARS = ['mtl', 'bin', 'png', 'jpg', 'jpeg', 'webp', 'tga', 'bmp'];
export const extensionOf = (name: string) => name.toLowerCase().split('.').pop() ?? '';
export const isSidecar = (name: string) => SIDECARS.includes(extensionOf(name));

function piecesFrom(root: Object3D): Piece[] {
  root.updateMatrixWorld(true);
  const pieces: Piece[] = [];
  root.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    const g = mesh.geometry as BufferGeometry;
    const pos = g.getAttribute('position');
    if (!pos) return;
    const e = mesh.matrixWorld.elements;
    const positions = new Float64Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      positions[i * 3] = e[0] * x + e[4] * y + e[8] * z + e[12];
      positions[i * 3 + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
      positions[i * 3 + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
    }
    let normals: Float32Array | undefined;
    const nor = g.getAttribute('normal');
    if (nor) {
      const copy = nor.clone();
      normals = new Float32Array(nor.count * 3);
      copy.applyNormalMatrix(mesh.normalMatrix.getNormalMatrix(mesh.matrixWorld));
      for (let i = 0; i < nor.count; i++) { normals[i * 3] = copy.getX(i); normals[i * 3 + 1] = copy.getY(i); normals[i * 3 + 2] = copy.getZ(i); }
    }
    const flat = (name: string, size: number) => {
      const a = g.getAttribute(name);
      if (!a) return undefined;
      const out = new Float32Array(a.count * size);
      for (let i = 0; i < a.count; i++) for (let k = 0; k < size; k++) out[i * size + k] = a.getComponent(i, k);
      return out;
    };
    let indices = g.index ? Array.from(g.index.array) : undefined;
    if (mesh.matrixWorld.determinant() < 0) {
      indices ??= Array.from({ length: pos.count }, (_, i) => i);
      for (let i = 0; i + 2 < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
    }
    pieces.push({ positions, normals, uvs: flat('uv', 2), colors: flat('color', 3), indices, material: mesh.material, groups: g.groups.length ? g.groups : undefined });
  });
  return pieces;
}

/** Leest een model met bijbestanden (mtl, bin, texturen) die samen zijn opgeladen. */
export async function readModel(file: File, siblings: File[] = []): Promise<RawModel> {
  const ext = extensionOf(file.name);
  const name = file.name.replace(/\.[^.]+$/, '');
  const text = async () => new TextDecoder().decode(await file.arrayBuffer());
  if (ext === 'ifc') return (await import('./ifc')).readIfc(await file.arrayBuffer(), name);
  if (ext === 'json' || ext === 'cityjson') return (await import('./cityjson')).readCityJson(await text(), name);
  if (ext === 'gml' || ext === 'xml') return (await import('./cityjson')).readCityGml(await text(), name);

  const urls = new Map<string, string>();
  for (const f of siblings) urls.set(f.name.toLowerCase(), URL.createObjectURL(f));
  const missing = new Set<string>();
  const manager = new LoadingManager();
  manager.setURLModifier((url) => {
    if (/^(blob|data):/.test(url)) return url;
    const base = decodeURIComponent(url).split(/[\\/]/).pop()!.toLowerCase();
    const found = urls.get(base);
    if (found) return found;
    // Nooit bestanden van buitenaf ophalen: enkel wat de gebruiker zelf heeft opgeladen.
    missing.add(base);
    return 'data:,';
  });
  const settled = new Promise<void>((resolve) => { manager.onLoad = () => resolve(); });
  let pending = false;
  manager.onStart = () => { pending = true; };

  const buffer = await file.arrayBuffer();
  let root: Object3D;
  let up: UpAxis = 'y';
  let unitScale = 1;
  const plain = () => new MeshStandardMaterial({ color: '#ded8cc', roughness: 0.9, side: 2 });
  switch (ext) {
    case 'glb': case 'gltf': {
      const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
      const { MeshoptDecoder } = await import('three/examples/jsm/libs/meshopt_decoder.module.js');
      const loader = new GLTFLoader(manager);
      loader.setMeshoptDecoder(MeshoptDecoder);
      root = (await loader.parseAsync(ext === 'gltf' ? new TextDecoder().decode(buffer) : buffer, '')).scene;
      break;
    }
    case 'obj': {
      const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js');
      const loader = new OBJLoader(manager);
      const source = new TextDecoder().decode(buffer);
      const wanted = /^mtllib\s+(.+)$/m.exec(source)?.[1].trim().split(/[\\/]/).pop()?.toLowerCase();
      const mtl = siblings.find((f) => f.name.toLowerCase() === wanted) ?? siblings.find((f) => extensionOf(f.name) === 'mtl');
      if (mtl) {
        const { MTLLoader } = await import('three/examples/jsm/loaders/MTLLoader.js');
        const materials = new MTLLoader(manager).parse(await mtl.text(), '');
        materials.preload();
        loader.setMaterials(materials);
      } else if (wanted) missing.add(wanted);
      root = loader.parse(source);
      break;
    }
    case 'stl': {
      const { STLLoader } = await import('three/examples/jsm/loaders/STLLoader.js');
      root = new Mesh(new STLLoader().parse(buffer), plain()); up = 'z';
      break;
    }
    case 'ply': {
      const { PLYLoader } = await import('three/examples/jsm/loaders/PLYLoader.js');
      const g = new PLYLoader().parse(buffer);
      const m = plain(); if (g.getAttribute('color')) { m.vertexColors = true; m.color.set('#fff'); }
      root = new Mesh(g, m); up = 'z';
      break;
    }
    case 'dae': {
      const { ColladaLoader } = await import('three/examples/jsm/loaders/ColladaLoader.js');
      const result = new ColladaLoader(manager).parse(new TextDecoder().decode(buffer), '');
      if (!result) throw new Error('Het Collada-bestand kan niet gelezen worden.');
      root = result.scene;
      break;
    }
    case 'fbx': {
      const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js');
      root = new FBXLoader(manager).parse(buffer, '');
      unitScale = 0.01 * Number(root.userData.unitScaleFactor ?? 1);
      break;
    }
    case '3ds': {
      const { TDSLoader } = await import('three/examples/jsm/loaders/TDSLoader.js');
      root = new TDSLoader(manager).parse(buffer, ''); up = 'z';
      break;
    }
    case '3mf': {
      const { ThreeMFLoader } = await import('three/examples/jsm/loaders/3MFLoader.js');
      root = new ThreeMFLoader(manager).parse(buffer); up = 'z'; unitScale = 0.001;
      break;
    }
    default: throw new Error(`Het formaat .${ext} wordt niet ondersteund.`);
  }
  // Wacht op texturen voor de tijdelijke adressen worden vrijgegeven.
  if (pending) await Promise.race([settled, new Promise((r) => setTimeout(r, 15000))]);
  for (const u of urls.values()) URL.revokeObjectURL(u);
  const pieces = piecesFrom(root);
  if (!pieces.length) throw new Error('Het bestand bevat geen vlakken (enkel lijnen of leeg).');
  for (const p of pieces) for (const m of ([] as Material[]).concat(p.material)) m.side = 2;
  return { name, format: ext.toUpperCase(), pieces, up, unitScale, warnings: missing.size ? [`Ontbrekende bijbestanden: ${[...missing].join(', ')}.`] : [] };
}
