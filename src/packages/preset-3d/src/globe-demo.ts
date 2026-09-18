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
  // The documented building-shadow camera looks 30° below the horizon at a
  // 30° bearing.  At 1.5 km altitude its central ground intersection is
  // roughly 2.6 km ahead, so the casters are deliberately placed around that
  // ENU footprint instead of around the camera's nadir point.
  Object.freeze({ east: 950, north: 2600, width: 360, depth: 340, height: 700 }),
  Object.freeze({ east: 1500, north: 3300, width: 400, depth: 380, height: 1000 }),
  Object.freeze({ east: 2200, north: 3450, width: 460, depth: 340, height: 600 }),
  Object.freeze({ east: 1300, north: 4300, width: 340, depth: 440, height: 800 }),
]);
const TERRAIN_GRID = 17;
const TERRAIN_SPAN = 14_000;
const TERRAIN_WAVE_AMPLITUDE = 160;
const TERRAIN_WAVE_EAST_PERIOD = 1_700;
const TERRAIN_WAVE_NORTH_PERIOD = 2_100;
const TERRAIN_RIPPLE_AMPLITUDE = 80;
const TERRAIN_RIPPLE_PERIOD = 900;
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

function terrainHeight(east: number, north: number): number {
  return TERRAIN_WAVE_AMPLITUDE * Math.sin(east / TERRAIN_WAVE_EAST_PERIOD) * Math.cos(north / TERRAIN_WAVE_NORTH_PERIOD)
    + TERRAIN_RIPPLE_AMPLITUDE * Math.sin((east + north) / TERRAIN_RIPPLE_PERIOD);
}

function terrainNormal(east: number, north: number, out: Float64Array): void {
  const dx = TERRAIN_WAVE_AMPLITUDE / TERRAIN_WAVE_EAST_PERIOD * Math.cos(east / TERRAIN_WAVE_EAST_PERIOD) * Math.cos(north / TERRAIN_WAVE_NORTH_PERIOD)
    + TERRAIN_RIPPLE_AMPLITUDE / TERRAIN_RIPPLE_PERIOD * Math.cos((east + north) / TERRAIN_RIPPLE_PERIOD);
  const dy = -TERRAIN_WAVE_AMPLITUDE / TERRAIN_WAVE_NORTH_PERIOD * Math.sin(east / TERRAIN_WAVE_EAST_PERIOD) * Math.sin(north / TERRAIN_WAVE_NORTH_PERIOD)
    + TERRAIN_RIPPLE_AMPLITUDE / TERRAIN_RIPPLE_PERIOD * Math.cos((east + north) / TERRAIN_RIPPLE_PERIOD);
  const length = Math.hypot(dx, dy, 1);
  // Keep the analytic derivative in ENU; pushVertex performs the one required ECEF rotation.
  out[0] = -dx / length;
  out[1] = -dy / length;
  out[2] = 1 / length;
}

/** Build deterministic analytic ENU terrain plus four textured cuboids on the Beijing ellipsoid surface.
 * @returns Combined mesh with finite ECEF positions and outward normals.
 * @stability internal
 * @example const mesh = createGlobeDemoMesh();
 */
export function createGlobeDemoMesh(): GlobeTileMesh {
  geodeticToECEF(DEMO_ECEF, DEMO_LON, DEMO_LAT, 0);
  DEMO_UP[0] = Math.cos(DEMO_LAT) * Math.cos(DEMO_LON); DEMO_UP[1] = Math.cos(DEMO_LAT) * Math.sin(DEMO_LON); DEMO_UP[2] = Math.sin(DEMO_LAT);
  DEMO_EAST[0] = -Math.sin(DEMO_LON); DEMO_EAST[1] = Math.cos(DEMO_LON); DEMO_EAST[2] = 0;
  DEMO_NORTH[0] = -Math.sin(DEMO_LAT) * Math.cos(DEMO_LON); DEMO_NORTH[1] = -Math.sin(DEMO_LAT) * Math.sin(DEMO_LON); DEMO_NORTH[2] = Math.cos(DEMO_LAT);
  const positionValues: number[] = []; const normalValues: number[] = []; const uvValues: number[] = []; const indexValues: number[] = [];
  const localNormal = new Float64Array(3);
  const pushVertex = (east: number, north: number, up: number, normalEast: number, normalNorth: number, normalUp: number, u: number, v: number): number => {
    const vertex = normalValues.length / 3;
    positionValues.push(DEMO_ECEF[0]! + DEMO_EAST[0]! * east + DEMO_NORTH[0]! * north + DEMO_UP[0]! * up,
      DEMO_ECEF[1]! + DEMO_EAST[1]! * east + DEMO_NORTH[1]! * north + DEMO_UP[1]! * up,
      DEMO_ECEF[2]! + DEMO_EAST[2]! * east + DEMO_NORTH[2]! * north + DEMO_UP[2]! * up);
    const normalLength = Math.hypot(normalEast, normalNorth, normalUp);
    const e = normalEast / normalLength; const n = normalNorth / normalLength; const z = normalUp / normalLength;
    normalValues.push(DEMO_EAST[0]! * e + DEMO_NORTH[0]! * n + DEMO_UP[0]! * z,
      DEMO_EAST[1]! * e + DEMO_NORTH[1]! * n + DEMO_UP[1]! * z,
      DEMO_EAST[2]! * e + DEMO_NORTH[2]! * n + DEMO_UP[2]! * z);
    uvValues.push(u, v); return vertex;
  };
  // A fixed analytic height field gives the effects scene real occlusion without a DEM dependency.
  for (let row = 0; row < TERRAIN_GRID; row++) for (let column = 0; column < TERRAIN_GRID; column++) {
    const east = (column / (TERRAIN_GRID - 1) - 0.5) * TERRAIN_SPAN;
    const north = (row / (TERRAIN_GRID - 1) - 0.5) * TERRAIN_SPAN;
    terrainNormal(east, north, localNormal);
    pushVertex(east, north, terrainHeight(east, north), localNormal[0]!, localNormal[1]!, localNormal[2]!, column / (TERRAIN_GRID - 1), row / (TERRAIN_GRID - 1));
  }
  for (let row = 0; row < TERRAIN_GRID - 1; row++) for (let column = 0; column < TERRAIN_GRID - 1; column++) {
    const a = row * TERRAIN_GRID + column; const b = a + 1; const c = a + TERRAIN_GRID; const d = c + 1;
    indexValues.push(a, b, d, a, d, c);
  }
  const faces: readonly [number, number, number][] = [
    [-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1],
  ];
  for (const building of BUILDINGS) {
    const hx = building.width * 0.5; const hy = building.depth * 0.5; const z0 = terrainHeight(building.east, building.north); const z1 = z0 + building.height;
    const corners: readonly [number, number, number][] = [[-hx, -hy, z0], [hx, -hy, z0], [hx, hy, z0], [-hx, hy, z0], [-hx, -hy, z1], [hx, -hy, z1], [hx, hy, z1], [-hx, hy, z1]];
    const faceCorners: readonly (readonly [number, number, number, number])[] = [[0, 4, 7, 3], [1, 2, 6, 5], [0, 1, 5, 4], [3, 7, 6, 2], [0, 3, 2, 1], [4, 5, 6, 7]];
    for (let face = 0; face < 6; face++) {
      const n = faces[face]!; const base = normalValues.length / 3;
      for (let corner = 0; corner < 4; corner++) {
        const c = corners[faceCorners[face]![corner]!]!;
        // UV.x >= 2 is outside the sampled imagery domain and therefore provides a stable
        // per-vertex material marker without changing the shared 32-byte surface ABI.
        pushVertex(c[0] + building.east, c[1] + building.north, c[2], n[0], n[1], n[2], 2 + (corner === 1 || corner === 2 ? 1 : 0), corner >= 2 ? 1 : 0);
      }
      indexValues.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  const positions = Float64Array.from(positionValues); const normals = Float32Array.from(normalValues); const uvs = Float32Array.from(uvValues); const indices = Uint32Array.from(indexValues);
  const vertexCount = normals.length / 3; const radius = Math.hypot(TERRAIN_SPAN * 0.5, TERRAIN_SPAN * 0.5, 1800); return { positions, normals, uvs, indices, vertexCount, indexCount: indices.length,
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

/** Upload the deterministic mesh in the current camera-relative coordinate system exactly once per frame.
 * @param camera Current RTE camera origin.
 * @param refs Globe GPU services.
 * @param state Demo mesh owner.
 * @returns No value.
 * @stability internal
 * @example prepareGlobeDemoFrame(camera, refs, state);
 */
export function prepareGlobeDemoFrame(camera: GlobeCamera, refs: GlobeGPURefs, state: GlobeDemoState): void {
  if (!state.enabled || !state.mesh || !state.rte || !state.vertexHandle || !refs.resources) return;
  meshToRTEInto(state.rte, state.mesh, camera.cameraECEF);
  refs.resources.uploader.updateBuffer(state.vertexHandle, state.rte);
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
  // A dedicated material flag keeps the deterministic sample legible while preserving the
  // shared surface pipeline and its depth/normal outputs. The albedo shader maps it to terrain
  // and building colors; ordinary imagery continues to use the sampled texture path.
  _tileParamsData[0] = 0; _tileParamsData[1] = 0; _tileParamsData[2] = 1; _tileParamsData[3] = 1;
  _tileParamsData[4] = 2; _tileParamsData[5] = 0; _tileParamsData[6] = 0; _tileParamsData[7] = 0;
  refs.resources.uploader.writeUniform(refs.tileParamsHandle!, _tileParamsData);
  pass.setPipeline(refs.globePipeline); pass.setBindGroup(0, refs.cameraBindGroup); pass.setBindGroup(2, refs.tileParamsBindGroup); pass.setBindGroup(3, refs.fallbackBindGroup);
  pass.setVertexBuffer(0, state.vertexHandle.buffer); pass.setIndexBuffer(state.indexHandle.buffer, 'uint32'); pass.drawIndexed(state.mesh.indexCount);
}

/** Encode the prepared deterministic scene into one CSM cascade.
 * @param pass Active depth-only cascade pass.
 * @param cascadeVP Column-major light-space matrix for this cascade.
 * @param refs Managed shadow pipeline and uniform resources.
 * @param state Prepared demo scene.
 * @returns No value.
 * @stability internal
 * @example renderGlobeDemoShadow(pass, cascadeVP, refs, state);
 */
export function renderGlobeDemoShadow(pass: GPURenderPassEncoder, cascadeVP: Float32Array,
  refs: GlobeGPURefs, state: GlobeDemoState): void {
  if (!state.enabled || !state.mesh || !state.vertexHandle || !state.indexHandle || !refs.shadowPipeline
    || !refs.shadowBindGroup || !refs.shadowUniformHandle || !refs.resources) return;
  refs.resources.uploader.writeUniform(refs.shadowUniformHandle, cascadeVP);
  pass.setPipeline(refs.shadowPipeline); pass.setBindGroup(0, refs.shadowBindGroup);
  pass.setVertexBuffer(0, state.vertexHandle.buffer); pass.setIndexBuffer(state.indexHandle.buffer, 'uint32');
  pass.drawIndexed(state.mesh.indexCount);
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
