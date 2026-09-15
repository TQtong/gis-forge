/** Deterministic ENU building sample used by the 3D effects acceptance scene. */
import { geodeticToECEF } from '../../core/src/geo/ellipsoid.ts';
import type { GlobeTileMesh, GlobeCamera } from '../../globe/src/index.ts';
import type { BufferHandle } from '../../gpu/src/index.ts';
import type { GlobeGPURefs } from './globe-types.ts';
import { meshToRTEInto } from '../../globe/src/index.ts';
import { _tileParamsData } from './globe-buffers.ts';

/** L1-owned resources for the optional demo buildings. */
export interface GlobeDemoState {
  /** Whether the sample should be encoded into the geometry pass. */
  enabled: boolean;
  /** Deterministic combined building mesh in ECEF metres. */
  mesh: GlobeTileMesh | null;
  /** Reusable RTE interleaved upload storage. */
  rte: Float32Array | null;
  /** Vertex buffer handle, released by the owner on teardown. */
  vertexHandle: BufferHandle | null;
  /** Index buffer handle, released by the owner on teardown. */
  indexHandle: BufferHandle | null;
}

interface BuildingSpec { readonly east: number; readonly north: number; readonly width: number; readonly depth: number; readonly height: number; }
const BUILDINGS: readonly BuildingSpec[] = Object.freeze([
  Object.freeze({ east: -900, north: 300, width: 420, depth: 420, height: 1100 }),
  Object.freeze({ east: -250, north: 80, width: 300, depth: 300, height: 1700 }),
  Object.freeze({ east: 350, north: -100, width: 520, depth: 360, height: 900 }),
  Object.freeze({ east: 980, north: 250, width: 360, depth: 500, height: 1350 }),
]);
const DEMO_LON = 116.3974 * Math.PI / 180;
const DEMO_LAT = 39.9093 * Math.PI / 180;
const DEMO_ECEF = new Float64Array(3);
const DEMO_UP = new Float64Array(3);
const DEMO_EAST = new Float64Array(3);
const DEMO_NORTH = new Float64Array(3);

/** Allocate an empty demo owner without GPU resources. @returns Mutable demo state. @stability internal @example createGlobeDemoState(); */
export function createGlobeDemoState(): GlobeDemoState {
  return { enabled: false, mesh: null, rte: null, vertexHandle: null, indexHandle: null };
}

function addPoint(out: Float64Array, offset: number, x: number, y: number, z: number): void {
  out[offset] = DEMO_ECEF[0]! + DEMO_EAST[0]! * x + DEMO_NORTH[0]! * y + DEMO_UP[0]! * z;
  out[offset + 1] = DEMO_ECEF[1]! + DEMO_EAST[1]! * x + DEMO_NORTH[1]! * y + DEMO_UP[1]! * z;
  out[offset + 2] = DEMO_ECEF[2]! + DEMO_EAST[2]! * x + DEMO_NORTH[2]! * y + DEMO_UP[2]! * z;
}

/** Build four textured cuboids in a local ENU frame on the Beijing ellipsoid surface.
 * @returns Combined mesh with finite ECEF positions and outward normals.
 * @stability internal
 * @example const mesh = createGlobeDemoMesh();
 */
export function createGlobeDemoMesh(): GlobeTileMesh {
  geodeticToECEF(DEMO_ECEF, DEMO_LON, DEMO_LAT, 0);
  DEMO_UP[0] = Math.cos(DEMO_LAT) * Math.cos(DEMO_LON); DEMO_UP[1] = Math.cos(DEMO_LAT) * Math.sin(DEMO_LON); DEMO_UP[2] = Math.sin(DEMO_LAT);
  DEMO_EAST[0] = -Math.sin(DEMO_LON); DEMO_EAST[1] = Math.cos(DEMO_LON); DEMO_EAST[2] = 0;
  DEMO_NORTH[0] = -Math.sin(DEMO_LAT) * Math.cos(DEMO_LON); DEMO_NORTH[1] = -Math.sin(DEMO_LAT) * Math.sin(DEMO_LON); DEMO_NORTH[2] = Math.cos(DEMO_LAT);
  const vertexCount = BUILDINGS.length * 24; const positions = new Float64Array(vertexCount * 3); const normals = new Float32Array(vertexCount * 3); const uvs = new Float32Array(vertexCount * 2);
  const indices = new Uint32Array(BUILDINGS.length * 36); let vertex = 0; let index = 0;
  const faces: readonly [number, number, number][] = [
    [-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1],
  ];
  for (const building of BUILDINGS) {
    const hx = building.width * 0.5; const hy = building.depth * 0.5; const z0 = 0; const z1 = building.height;
    const corners: readonly [number, number, number][] = [[-hx, -hy, z0], [hx, -hy, z0], [hx, hy, z0], [-hx, hy, z0], [-hx, -hy, z1], [hx, -hy, z1], [hx, hy, z1], [-hx, hy, z1]];
    const faceCorners: readonly (readonly [number, number, number, number])[] = [[0, 3, 7, 4], [1, 5, 6, 2], [0, 4, 5, 1], [3, 2, 6, 7], [0, 1, 2, 3], [4, 7, 6, 5]];
    for (let face = 0; face < 6; face++) {
      const n = faces[face]!; const base = vertex;
      for (let corner = 0; corner < 4; corner++) {
        const c = corners[faceCorners[face]![corner]!]!; const p = vertex * 3; addPoint(positions, p, c[0] + building.east, c[1] + building.north, c[2]);
        normals[p] = n[0]; normals[p + 1] = n[1]; normals[p + 2] = n[2]; const uv = vertex * 2; uvs[uv] = corner === 1 || corner === 2 ? 1 : 0; uvs[uv + 1] = corner >= 2 ? 1 : 0; vertex++;
      }
      indices[index++] = base; indices[index++] = base + 1; indices[index++] = base + 2; indices[index++] = base; indices[index++] = base + 2; indices[index++] = base + 3;
    }
  }
  const radius = Math.hypot(2200, 2200, 1800); return { positions, normals, uvs, indices, vertexCount, indexCount: indices.length,
    boundingSphere: { center: [DEMO_ECEF[0]!, DEMO_ECEF[1]!, DEMO_ECEF[2]!], radius } };
}

/** Create L1 buffers for the deterministic mesh when the device is ready.
 * @param refs Globe GPU services and layouts.
 * @param state Demo owner to fill.
 * @returns No value.
 * @stability internal
 * @example ensureGlobeDemoResources(refs, state);
 */
export function ensureGlobeDemoResources(refs: GlobeGPURefs, state: GlobeDemoState): void {
  if (state.mesh || !refs.resources || !refs.tileParamsBindGroup) return;
  state.mesh = createGlobeDemoMesh(); state.rte = new Float32Array(state.mesh.vertexCount * 8);
  state.indexHandle = refs.resources.uploader.uploadBuffer(state.mesh.indices, GPUBufferUsage.INDEX, 'Globe3D:demo:index');
  state.vertexHandle = refs.resources.bufferPool.acquire(state.rte.byteLength, GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST, 'Globe3D:demo:vertex');
}

/** Encode the demo buildings into the existing depth-tested G-buffer pass.
 * @param pass Active geometry render pass.
 * @param camera Current RTE globe camera.
 * @param refs Globe GPU services.
 * @param state Demo owner.
 * @returns No value.
 * @stability internal
 * @example renderGlobeDemo(pass, camera, refs, state);
 */
export function renderGlobeDemo(pass: GPURenderPassEncoder, camera: GlobeCamera, refs: GlobeGPURefs, state: GlobeDemoState): void {
  if (!state.enabled || !state.mesh || !state.rte || !state.vertexHandle || !state.indexHandle || !refs.globePipeline || !refs.cameraBindGroup || !refs.tileParamsBindGroup || !refs.fallbackBindGroup || !refs.resources) return;
  meshToRTEInto(state.rte, state.mesh, camera.cameraECEF); refs.resources.uploader.updateBuffer(state.vertexHandle, state.rte);
  _tileParamsData[0] = 0; _tileParamsData[1] = 0; _tileParamsData[2] = 1; _tileParamsData[3] = 1; _tileParamsData[4] = 1;
  refs.resources.uploader.writeUniform(refs.tileParamsHandle!, _tileParamsData);
  pass.setPipeline(refs.globePipeline); pass.setBindGroup(0, refs.cameraBindGroup); pass.setBindGroup(2, refs.tileParamsBindGroup); pass.setBindGroup(3, refs.fallbackBindGroup);
  pass.setVertexBuffer(0, state.vertexHandle.buffer); pass.setIndexBuffer(state.indexHandle.buffer, 'uint32'); pass.drawIndexed(state.mesh.indexCount);
}

/** Release all demo buffers and CPU storage through their owning L1 services.
 * @param refs GPU services, possibly already detached.
 * @param state Demo owner.
 * @returns No value.
 * @stability internal
 * @example destroyGlobeDemo(refs, state);
 */
export function destroyGlobeDemo(refs: GlobeGPURefs, state: GlobeDemoState): void {
  if (refs.resources) { if (state.vertexHandle) refs.resources.bufferPool.release(state.vertexHandle); if (state.indexHandle) refs.resources.bufferPool.release(state.indexHandle); }
  state.mesh = null; state.rte = null; state.vertexHandle = null; state.indexHandle = null;
}
