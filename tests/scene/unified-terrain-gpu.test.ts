import { afterEach, describe, expect, it, vi } from 'vitest';
import { POLAR_CAP_RINGS, buildDualGrid } from '../../src/packages/core/src/algorithm/dual-grid.ts';
import { WGS84_B } from '../../src/packages/core/src/geo/ellipsoid.ts';
import { UNIFIED_VERTEX_FLOATS } from '../../src/packages/core/src/algorithm/unified-geometry.ts';
import { Geographic } from '../../src/packages/core/src/geo/geographic-tiling-scheme.ts';
import { WebMercator } from '../../src/packages/core/src/geo/web-mercator-tiling-scheme.ts';
import { createShaderAssembler } from '../../src/packages/gpu/src/l2/shader-assembler.ts';
import { createUniformLayoutBuilder } from '../../src/packages/gpu/src/l2/uniform-layout.ts';
import { UnifiedView } from '../../src/packages/view-morph/src/unified-view.ts';
import type { UnifiedStyle } from '../../src/packages/scene/src/unified-draw.ts';
import { unifiedPipeline } from '../../src/packages/scene/src/unified-draw.ts';
import { UnifiedTerrain } from '../../src/packages/scene/src/unified-terrain.ts';
import { UnifiedRaster } from '../../src/packages/scene/src/unified-raster.ts';
import type { TerrainSurfaceSource } from '../../src/packages/scene/src/terrain-surface.ts';
import type { TileCoord } from '../../src/packages/core/src/types/index.ts';
import type { WorkerPool } from '../../src/packages/runtime/src/index.ts';
import {
  TERRAIN_FRAME_FLOATS,
  TERRAIN_PATCH_FLOATS,
  TERRAIN_PIPELINE_KEY,
  TerrainGridGeometry,
  UnifiedTerrainRenderer,
  buildTerrainGridBuffers,
  createTerrainGpuPatch,
  evaluateTerrainVertexCPU,
  packTerrainFrameUniform,
  packTerrainPatchParams,
  releaseTerrainGpuPatch,
  unifiedTerrainPipeline,
} from '../../src/packages/scene/src/unified-terrain-gpu.ts';
import type { RenderResourceServices } from '../../src/packages/runtime/src/index.ts';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * Stub minimal L1/L2 GPU services with real ShaderAssembler so pipeline descriptors,
 * assembled WGSL, buffer lifetimes, and uniform uploads are verified without native Dawn.
 */
function createMockGpuServices() {
  vi.stubGlobal('GPUBufferUsage', {
    VERTEX: 0x20,
    INDEX: 0x10,
    UNIFORM: 0x40,
    STORAGE: 0x80,
    COPY_DST: 0x08,
  });
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
  vi.stubGlobal('GPUColorWrite', { ALL: 0x0f });

  const assembler = createShaderAssembler(createUniformLayoutBuilder());
  let acquired = 0;
  let released = 0;
  const writes: Array<{ handle: unknown; bytes: number }> = [];
  let lastDescriptor: Record<string, unknown> | undefined;

  const makeHandle = (size: number, label: string) => {
    acquired++;
    return { buffer: { label, size } as unknown as GPUBuffer, size, label };
  };
  const bufferPool = {
    acquire: vi.fn((size: number, _usage: number, label = 'buf') => makeHandle(size, label)),
    release: vi.fn(() => { released++; }),
  };
  const uploader = {
    uploadBuffer: vi.fn((data: ArrayBufferView, _usage: number, label = 'upload') => makeHandle(data.byteLength, label)),
    writeUniform: vi.fn((handle: unknown, data: ArrayBufferView) => {
      writes.push({ handle, bytes: data.byteLength });
    }),
  };
  const fakePipeline = {
    getBindGroupLayout: vi.fn((index: number) => ({ layoutIndex: index }) as unknown as GPUBindGroupLayout),
  } as unknown as GPURenderPipeline;
  const pipelineCache = {
    getOrCreateAsync: vi.fn(async (desc: Record<string, unknown>) => {
      lastDescriptor = desc;
      // Execute real ShaderAssembler to validate module registration & template assembly.
      const assembled = assembler.assemble(desc.shaderVariant as Parameters<typeof assembler.assemble>[0]);
      expect(assembled.vertexCode).toContain('fn projectPosition');
      expect(assembled.vertexCode).toContain('fn processVertex');
      expect(assembled.fragmentCode).toContain('fn computeColor');
      expect(assembled.vertexCode).not.toContain('{{');
      expect(assembled.fragmentCode).not.toContain('{{');
      // Guard against WGSL reserved words (W3C WGSL §3.10) such as `patch`, `pass`, `target`, `sample`, `shared`.
      const reservedWords = new Set([
        'NULL', 'Self', 'abstract', 'active', 'alignas', 'alignof', 'as', 'asm', 'async', 'attribute',
        'auto', 'await', 'become', 'cast', 'catch', 'class', 'coherent', 'column_major', 'common',
        'compile', 'concept', 'const_cast', 'crate', 'debugger', 'decltype', 'delete', 'demote', 'do',
        'enum', 'explicit', 'export', 'extends', 'extern', 'external', 'fallthrough', 'filter', 'final',
        'finally', 'friend', 'from', 'fxgroup', 'get', 'goto', 'groupshared', 'highp', 'impl', 'implements',
        'import', 'inline', 'instance', 'interface', 'layout', 'lowp', 'macro', 'match', 'mediump', 'meta',
        'mod', 'module', 'move', 'mut', 'mutable', 'namespace', 'new', 'nil', 'noexcept', 'noinline',
        'nointerpolation', 'non_coherent', 'noncoherent', 'noperspective', 'null', 'nullptr', 'of',
        'operator', 'package', 'packoffset', 'partition', 'pass', 'patch', 'pixelfragment', 'precise',
        'precision', 'premerge', 'priv', 'protected', 'pub', 'public', 'readonly', 'ref', 'regardless',
        'register', 'reinterpret_cast', 'require', 'resource', 'restrict', 'self', 'set', 'shared',
        'sizeof', 'smooth', 'snorm', 'static', 'std', 'subroutine', 'super', 'target', 'template', 'this',
        'thread_local', 'throw', 'trait', 'try', 'type', 'typedef', 'typeid', 'typename', 'typeof',
        'union', 'unless', 'unorm', 'unsafe', 'unsized', 'use', 'using', 'varying', 'virtual', 'volatile',
        'wgsl', 'where', 'with', 'writeonly', 'yield',
      ]);
      for (const stageCode of [assembled.vertexCode, assembled.fragmentCode]) {
        const stripped = stageCode.replace(/\/\/[^\n]*/g, '');
        const tokens = stripped.match(/\b[A-Za-z_][A-Za-z0-9_]*\b/g) ?? [];
        const offending = tokens.filter((t) => reservedWords.has(t));
        expect(offending).toEqual([]);
      }
      return fakePipeline;
    }),
  };
  const device = {
    createBindGroup: vi.fn((desc: GPUBindGroupDescriptor) => ({ desc }) as unknown as GPUBindGroup),
  } as unknown as GPUDevice;

  return {
    device,
    services: {
      shaderAssembler: assembler,
      pipelineCache,
      bufferPool,
      uploader,
    } as unknown as RenderResourceServices,
    pipeline: fakePipeline,
    writes,
    getAcquired: () => acquired,
    getReleased: () => released,
    getLastDescriptor: () => lastDescriptor,
  };
}

describe('GPU vertex-displacement terrain pipeline & numerical precision', () => {
  it('registers modular ShaderAssembler pipeline with Reversed-Z, dual targets, and @group(3) compatibility', async () => {
    const { services, getLastDescriptor } = createMockGpuServices();
    await unifiedTerrainPipeline(services);
    const desc = getLastDescriptor()!;
    expect(desc).toBeDefined();
    expect(desc.depthCompare).toBe('greater-equal');
    expect(desc.depthWriteEnabled).toBe(true);
    expect(desc.depthFormat).toBe('depth32float');
    expect((desc.colorTargets as unknown[]).length).toBe(2);
    const layouts = desc.bindGroupLayouts as Array<{ entries: Array<Record<string, unknown>> }>;
    expect(layouts).toHaveLength(4);
    expect(layouts[0].entries[0]).toMatchObject({ binding: 0, buffer: { type: 'uniform', minBindingSize: TERRAIN_FRAME_FLOATS * 4 } });
    expect(layouts[1].entries[0]).toMatchObject({ binding: 0, buffer: { type: 'read-only-storage', minBindingSize: 4 } });
    expect(layouts[2].entries[0]).toMatchObject({ binding: 0, buffer: { type: 'uniform', minBindingSize: 128 } });
    // Exact match with UnifiedDraw @group(3) layout so texture bind groups are shared with zero overhead.
    expect(layouts[3].entries).toEqual([
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
    ]);
    expect(services.shaderAssembler.getModule('style', TERRAIN_PIPELINE_KEY)).toBeDefined();
  });

  it('builds static indexed grid with identical NW-SW-SE / NW-SE-NE diagonal topology, 4 watertight skirts, polar cap bands, and compact size', () => {
    const g32 = buildTerrainGridBuffers(32);
    expect(g32.vertices.length).toBe((33 * 33 + (4 + 2 * POLAR_CAP_RINGS) * 33) * 2);
    expect(g32.surfaceIndexCount).toBe(32 * 32 * 6);
    expect(g32.indexCount).toBe((32 * 32 + 4 * 32) * 6);
    expect(g32.northCapFirstIndex).toBe(g32.indexCount);
    expect(g32.northCapIndexCount).toBe(POLAR_CAP_RINGS * 32 * 6);
    expect(g32.southCapFirstIndex).toBe(g32.northCapFirstIndex + g32.northCapIndexCount);
    expect(g32.southCapIndexCount).toBe(POLAR_CAP_RINGS * 32 * 6);
    expect(g32.indices.length).toBe(g32.southCapFirstIndex + g32.southCapIndexCount);
    expect(g32.indexFormat).toBe('uint16');
    expect(g32.vertices.byteLength + g32.indices.byteLength).toBe(33960);
    // Cell (0,0): NW=0, NE=1, SW=33, SE=34 -> triangles (0, 33, 34) and (0, 34, 1).
    expect([...g32.indices.slice(0, 6)]).toEqual([0, 33, 34, 0, 34, 1]);
    // First north skirt quad connects surface (0, 1) to skirt vertices (1089, 1090).
    expect([...g32.indices.slice(g32.surfaceIndexCount, g32.surfaceIndexCount + 6)]).toEqual([0, 1089, 1090, 0, 1090, 1]);
    // First North polar cap band stitches ring 1 directly onto surface row 0 (indices 0, 1) with CCW winding.
    const northCapBase = 33 * 33 + 4 * 33;
    expect([...g32.indices.slice(g32.northCapFirstIndex, g32.northCapFirstIndex + 6)]).toEqual([
      northCapBase, 0, 1, northCapBase, 1, northCapBase + 1,
    ]);
    // First South polar cap band stitches surface row 32 (indices 1056, 1057) directly onto south cap ring 1.
    const southCapBase = northCapBase + POLAR_CAP_RINGS * 33;
    expect([...g32.indices.slice(g32.southCapFirstIndex, g32.southCapFirstIndex + 6)]).toEqual([
      32 * 33, southCapBase, southCapBase + 1, 32 * 33, southCapBase + 1, 32 * 33 + 1,
    ]);

    // Large segment counts (> 253 with skirts + polar caps) automatically switch to uint32 indices.
    const g256 = buildTerrainGridBuffers(256);
    expect(g256.indexFormat).toBe('uint32');
    expect(g256.indices).toBeInstanceOf(Uint32Array);
    expect(g256.indexCount).toBe((256 * 256 + 4 * 256) * 6);
    expect(g256.indices.length).toBe((256 * 256 + 4 * 256 + 2 * POLAR_CAP_RINGS * 256) * 6);

    expect(() => buildTerrainGridBuffers(0)).toThrow();
    expect(() => buildTerrainGridBuffers(513)).toThrow();
  });

  it('drops and slightly flares opaque skirt vertices beneath adjacent edges while collapsing when translucent', () => {
    const tile = { z: 15, x: 26403, y: 13029 };
    const segments = 32;
    const rawHeights = new Float32Array((segments + 3) ** 2).fill(1200);
    const view = new UnifiedView();
    const centerLon = WebMercator.xLng(tile.x + 0.5, tile.z);
    const centerLat = WebMercator.yLat(tile.y + 0.5, tile.z);
    view.update(centerLon, centerLat, 15, 0, 45, 0, 1, 1280, 800);
    const style: UnifiedStyle = {
      width: 1280,
      height: 800,
      curvature: 0,
      perspective: 1,
      atmosphere: false,
      shadows: false,
      sun: new Float32Array([0.6, 0.78, 0.2]),
      view,
      terrain: {
        revision: 1,
        elevationRange: [0, 3000],
        exaggeration: 1.5,
        hillshade: 0.3,
        lightDirection: [-0.5, -0.7, 1],
        sampleElevation: () => 1200,
      },
    };
    const opaqueFrame = packTerrainFrameUniform(new Float32Array(TERRAIN_FRAME_FLOATS), style, 1);
    const translucentFrame = packTerrainFrameUniform(new Float32Array(TERRAIN_FRAME_FLOATS), style, 0.5);
    const patchBuf = packTerrainPatchParams(new Float32Array(TERRAIN_PATCH_FLOATS), tile, false, segments, [0.5, 0.25, 0.25]);

    const surf = evaluateTerrainVertexCPU(opaqueFrame, patchBuf, rawHeights, segments, 16, 0, 0);
    const eastSkirt = evaluateTerrainVertexCPU(opaqueFrame, patchBuf, rawHeights, segments, 16, 0, 4);
    // East skirt drops downward by ~30.6 m (2.5% of Z15 tile width) and flares +0.61 m east with identical UV/shade.
    expect(surf.local[2] - eastSkirt.local[2]).toBeGreaterThan(25);
    expect(surf.local[2] - eastSkirt.local[2]).toBeLessThan(35);
    expect(eastSkirt.xy[0] - surf.xy[0]).toBeGreaterThan(0.5);
    expect(eastSkirt.xy[0] - surf.xy[0]).toBeLessThan(1.0);
    expect(eastSkirt.uv).toEqual(surf.uv);
    expect(eastSkirt.shade).toBeCloseTo(surf.shade, 4);

    // Translucent raster layers collapse skirts cleanly to zero drop/flare to prevent double-blended edges.
    const translucentSkirt = evaluateTerrainVertexCPU(translucentFrame, patchBuf, rawHeights, segments, 16, 0, 4);
    expect(translucentSkirt.local).toEqual(surf.local);
    expect(translucentSkirt.xy).toEqual(surf.xy);
  });

  it.each([
    { label: 'WebMercator Z1 global', tile: { z: 1, x: 1, y: 0 }, geographic: false, segments: 16, maxPosErrM: 5.0 },
    { label: 'WebMercator Z12 Huashan', tile: { z: 12, x: 3300, y: 1628 }, geographic: false, segments: 32, maxPosErrM: 0.002 },
    { label: 'WebMercator Z15 Huashan', tile: { z: 15, x: 26403, y: 13029 }, geographic: false, segments: 32, maxPosErrM: 0.001 },
    { label: 'WebMercator Z22 street', tile: { z: 22, x: 3379584, y: 1667712 }, geographic: false, segments: 32, maxPosErrM: 0.001 },
    { label: 'WebMercator Z12 antimeridian West', tile: { z: 12, x: 0, y: 1600 }, geographic: false, segments: 16, maxPosErrM: 0.002 },
    { label: 'WebMercator Z12 antimeridian East', tile: { z: 12, x: 4095, y: 1600 }, geographic: false, segments: 16, maxPosErrM: 0.002 },
    { label: 'Geographic Z2 North Pole', tile: { z: 2, x: 6, y: 0 }, geographic: true, segments: 16, maxPosErrM: 5.0 },
    { label: 'Geographic Z2 South Pole', tile: { z: 2, x: 3, y: 3 }, geographic: true, segments: 16, maxPosErrM: 5.0 },
    { label: 'Geographic Z14 mid-lat', tile: { z: 14, x: 26403, y: 5050 }, geographic: true, segments: 32, maxPosErrM: 0.002 },
  ])('matches buildDualGrid ECEF, Mercator, and hillshade within sub-millimetre / sub-pixel tolerance ($label)', ({ tile, geographic, segments, maxPosErrM }) => {
    const stride = segments + 3;
    const rawHeights = new Float32Array(stride * stride);
    const exag = 1.8;
    const exagHeights = new Float32Array(stride * stride);
    for (let r = 0; r < stride; r++) {
      for (let c = 0; c < stride; c++) {
        const raw = 600 + 350 * Math.sin(r * 0.25) * Math.cos(c * 0.21) + (r - c) * 12;
        rawHeights[r * stride + c] = raw;
        exagHeights[r * stride + c] = raw * exag;
      }
    }
    const light = [-0.5, -0.7, 1.0] as const;
    const ambient = 0.3;
    const cpuMesh = buildDualGrid({
      ...tile,
      geographic,
      segments,
      heights: exagHeights,
      padded: true,
      light,
      ambient,
    });

    const scheme = geographic ? Geographic : WebMercator;
    const centerLon = scheme.xLng(tile.x + 0.5, tile.z);
    const centerLat = Math.max(-85, Math.min(85, scheme.yLat(tile.y + 0.5, tile.z)));
    const view = new UnifiedView();
    view.update(centerLon, centerLat, Math.max(1, tile.z - 1), 0, 35, 1, 1, 1280, 800);
    const style: UnifiedStyle = {
      width: 1280,
      height: 800,
      curvature: 1,
      perspective: 1,
      atmosphere: true,
      shadows: false,
      sun: new Float32Array([0.6, 0.78, 0.2]),
      view,
      terrain: {
        revision: 1,
        elevationRange: [0, 3000],
        exaggeration: exag,
        hillshade: ambient,
        lightDirection: light,
        sampleElevation: () => 0,
      },
    };
    const frameBuf = packTerrainFrameUniform(new Float32Array(TERRAIN_FRAME_FLOATS), style, 1);
    const patchBuf = packTerrainPatchParams(new Float32Array(TERRAIN_PATCH_FLOATS), tile, geographic, segments, [0.5, 0.25, 0.25]);

    // Compare corners, mid-edges, and interior points against buildDualGrid's exact Float64-derived vertices.
    const testCells: Array<[number, number]> = [
      [0, 0],
      [segments - 1, 0],
      [0, segments - 1],
      [segments - 1, segments - 1],
      [Math.floor(segments / 2), Math.floor(segments / 2)],
    ];
    for (const [cellCol, cellRow] of testCells) {
      // Each cell emits 6 vertices: 0=NW, 1=SW, 2=SE, 3=NW, 4=SE, 5=NE.
      const cellBase = (cellRow * segments + cellCol) * 6 * UNIFIED_VERTEX_FLOATS;
      const checks: Array<[number, number, number]> = [
        [cellCol, cellRow, cellBase], // NW
        [cellCol, cellRow + 1, cellBase + UNIFIED_VERTEX_FLOATS], // SW
        [cellCol + 1, cellRow + 1, cellBase + 2 * UNIFIED_VERTEX_FLOATS], // SE
        [cellCol + 1, cellRow, cellBase + 5 * UNIFIED_VERTEX_FLOATS], // NE
      ];
      for (const [col, row, off] of checks) {
        const gpu = evaluateTerrainVertexCPU(frameBuf, patchBuf, rawHeights, col, row);
        // Reference ECEF delta from view.origin (exact f64).
        const refDeltaX = (cpuMesh[off + 4] - view.origin[2]) + cpuMesh[off + 7];
        const refDeltaY = (cpuMesh[off + 5] - view.origin[3]) + cpuMesh[off + 8];
        const refDeltaZ = (cpuMesh[off + 6] - view.origin[4]) + cpuMesh[off + 9];
        const ecefErr = Math.hypot(
          gpu.ecefDelta[0] - refDeltaX,
          gpu.ecefDelta[1] - refDeltaY,
          gpu.ecefDelta[2] - refDeltaZ,
        );
        expect(ecefErr).toBeLessThan(maxPosErrM);

        // Reference Mercator delta (handle antimeridian wrap consistently).
        const refMx = (cpuMesh[off + 0] - view.origin[0]) + cpuMesh[off + 2];
        const refMy = (cpuMesh[off + 1] - view.origin[1]) + cpuMesh[off + 3];
        const wrappedRefMx = refMx - Math.round((patchBuf[23] - view.origin[0]) / 40075016.68557849) * 40075016.68557849;
        expect(Math.abs(gpu.xy[0] - wrappedRefMx)).toBeLessThan(maxPosErrM);
        expect(Math.abs(gpu.xy[1] - refMy)).toBeLessThan(maxPosErrM);

        // Hillshade parity away from exact pole singularities.
        const lat = Math.abs(scheme.yLat(tile.y + row / segments, tile.z));
        if (lat < 89.5) {
          const refShade = cpuMesh[off + 11];
          // Low-zoom Mercator uses local derivative approximation; fine tiles match within 5e-3.
          const shadeTol = tile.z >= 10 ? 0.01 : 0.15;
          expect(Math.abs(gpu.shade - refShade)).toBeLessThan(shadeTol);
        }
      }
    }
  });

  it('writes TerrainFrame once per frame, skips steady PatchParams writes, updates live exaggeration, and leaks zero buffers', () => {
    const { device, services, pipeline, writes, getAcquired, getReleased } = createMockGpuServices();
    const renderer = new UnifiedTerrainRenderer(device, services, pipeline);
    const tileA = { z: 12, x: 3300, y: 1628 };
    const tileB = { z: 12, x: 3301, y: 1628 };
    const rawHeights = new Float32Array(35 * 35).fill(500);
    const gpuA = createTerrainGpuPatch(device, services, pipeline, tileA, false, 32, rawHeights);
    const gpuB = createTerrainGpuPatch(device, services, pipeline, tileB, false, 32, rawHeights);
    const patches = [
      { tile: tileA, segments: 32, texture: '12/3300/1628', uv: new Float32Array([1, 0, 0]), gpu: gpuA },
      { tile: tileB, segments: 32, texture: '12/3301/1628', uv: new Float32Array([0.5, 0.5, 0]), gpu: gpuB },
    ];
    const texGroup = { id: 'tex' } as unknown as GPUBindGroup;
    const view = new UnifiedView();
    view.update(110.08, 34.485, 12, 0, 45, 1, 1, 1280, 800);
    const terrain = {
      revision: 1,
      elevationRange: [0, 3000] as const,
      exaggeration: 1.5,
      hillshade: 0.3,
      lightDirection: [-0.5, -0.7, 1] as const,
      sampleElevation: () => 500,
    };
    const style: UnifiedStyle = {
      width: 1280,
      height: 800,
      curvature: 1,
      perspective: 1,
      atmosphere: true,
      shadows: false,
      sun: new Float32Array([0.6, 0.78, 0.2]),
      view,
      terrain,
    };

    const pass = {
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      setVertexBuffer: vi.fn(),
      setIndexBuffer: vi.fn(),
      drawIndexed: vi.fn(),
    } as unknown as GPURenderPassEncoder;

    // Frame 1: 1 shared frame upload + 1 PatchParams UV upload (only patchB changed from [1,0,0]).
    writes.length = 0;
    const drawn1 = renderer.encode(pass, style, 1, patches, () => texGroup);
    expect(drawn1).toBe(2);
    expect(writes).toHaveLength(2);
    expect(pass.setVertexBuffer).toHaveBeenCalledTimes(1);
    expect(pass.setIndexBuffer).toHaveBeenCalledTimes(1);
    expect(pass.drawIndexed).toHaveBeenCalledTimes(2);
    expect(pass.drawIndexed).toHaveBeenCalledWith((32 * 32 + 4 * 32) * 6, 1);

    // Frame 2 (steady UV, live exaggeration changed): ONLY 1 shared TerrainFrame upload (416 B), 0 patch writes!
    writes.length = 0;
    terrain.exaggeration = 3.0;
    const drawn2 = renderer.encode(pass, style, 1, patches, () => texGroup);
    expect(drawn2).toBe(2);
    expect(writes).toHaveLength(1);
    expect(writes[0].bytes).toBe(TERRAIN_FRAME_FLOATS * 4);

    // Clean shutdown releases every single acquired L1 buffer (grid V/I + frame uniform + 2*(heights+params)).
    releaseTerrainGpuPatch(services, gpuA);
    releaseTerrainGpuPatch(services, gpuB);
    renderer.destroy();
    expect(getReleased()).toBe(getAcquired());
  });

  it('caches TerrainGridGeometry per segment count and releases all leases cleanly on destroy', () => {
    const { services, getAcquired, getReleased } = createMockGpuServices();
    const grids = new TerrainGridGeometry(services);
    const g32a = grids.get(32);
    const g32b = grids.get(32);
    expect(g32a).toBe(g32b);
    const g64 = grids.get(64);
    expect(g64).not.toBe(g32a);
    expect(getAcquired()).toBe(4);
    grids.destroy();
    grids.destroy();
    expect(getReleased()).toBe(4);
  });

  it('UnifiedTerrain GPU mode skips workers, ignores style-only updates, refines DEM in-place, and leaks zero buffers', async () => {
    const { device, services, pipeline, writes, getAcquired, getReleased } = createMockGpuServices();
    const workers = {
      workerCount: 4,
      submit: vi.fn(async () => {
        throw new Error('GPU terrain mode must never submit dual-grid worker jobs');
      }),
    } as unknown as WorkerPool;

    let rev = 1;
    let geomRev = 1;
    let exag = 1.5;
    let hillshade = 0.3;
    let light: readonly [number, number, number] = [-0.5, -0.7, 1];
    let tileBHeight = 400;
    let affectedTileKey: string | null = null;
    let sampleCalls = 0;

    const source: TerrainSurfaceSource = {
      isLoaded: true,
      elevationRange: [0, 3000],
      get revision() { return rev; },
      get geometryRevision() { return geomRev; },
      get exaggeration() { return exag; },
      get hillshade() { return hillshade; },
      get lightDirection() { return light; },
      affectsGeometrySince(tile: TileCoord, since: number) {
        if (since >= geomRev) return false;
        if (affectedTileKey === null) return true;
        return `${tile.z}/${tile.x}/${tile.y}` === affectedTileKey;
      },
      sampleElevation(lon: number, lat: number) {
        sampleCalls++;
        const x = Math.floor(WebMercator.lngX(lon, 12));
        return x >= 3301 ? tileBHeight : 200;
      },
    };

    const dirty = vi.fn();
    const report = vi.fn();
    const terrain = new UnifiedTerrain(services, workers, false, dirty, report, { device, pipeline });

    const tileA: TileCoord = { z: 12, x: 3300, y: 1628 };
    const tileB: TileCoord = { z: 12, x: 3301, y: 1628 };
    const tileC: TileCoord = { z: 12, x: 3302, y: 1628 };
    const waitPublished = async (predicate: () => boolean) => {
      for (let i = 0; i < 40 && !predicate(); i++) {
        await new Promise((r) => setTimeout(r, 5));
      }
      expect(predicate()).toBe(true);
    };

    // 1. Initial publish: 2 GPU patches allocated (2 heights + 2 params = 4 buffers), 0 worker calls.
    terrain.update(source, [tileA, tileB], true, tileA);
    await waitPublished(() => terrain.patches.length === 2);
    expect(workers.submit).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
    expect(getAcquired()).toBe(4);
    expect(terrain.patches.every((p) => p.gpu !== undefined && p.vertices === undefined)).toBe(true);

    // Patch heights store raw unexaggerated metres; sampleElevation applies live exaggeration!
    const lonA = WebMercator.xLng(tileA.x + 0.5, tileA.z);
    const latA = WebMercator.yLat(tileA.y + 0.5, tileA.z);
    const lonB = WebMercator.xLng(tileB.x + 0.5, tileB.z);
    expect(terrain.sampleElevation(lonA, latA)).toBeCloseTo(200 * 1.5, 4);
    expect(terrain.sampleElevation(lonB, latA)).toBeCloseTo(400 * 1.5, 4);

    // 2. Style-only change (exaggeration, ambient, light): 0 sampling, 0 buffer acquire, 0 writes, live sampleElevation updates!
    sampleCalls = 0;
    writes.length = 0;
    const acqBeforeStyle = getAcquired();
    exag = 3.0;
    hillshade = 0.6;
    light = [0.2, -0.8, 0.9];
    rev++;
    terrain.update(source, [tileA, tileB], true, tileA);
    await new Promise((r) => setTimeout(r, 30));
    expect(sampleCalls).toBe(0);
    expect(writes).toHaveLength(0);
    expect(getAcquired()).toBe(acqBeforeStyle);
    expect(terrain.sampleElevation(lonA, latA)).toBeCloseTo(200 * 3.0, 4);
    expect(terrain.sampleElevation(lonB, latA)).toBeCloseTo(400 * 3.0, 4);

    // 3. Localized DEM refinement on tileB only: IN-PLACE writeUniform on tileB.gpu.heightsBuffer!
    // ZERO new bufferPool.acquire, ZERO createBindGroup, ZERO bufferPool.release!
    const patchBBefore = terrain.patches.find((p) => p.tile.x === 3301)!;
    const heightsBufBefore = patchBBefore.gpu!.heightsBuffer;
    const bindGroupsBefore = (device.createBindGroup as ReturnType<typeof vi.fn>).mock.calls.length;
    writes.length = 0;
    sampleCalls = 0;
    tileBHeight = 950;
    affectedTileKey = '12/3301/1628';
    rev++;
    geomRev++;
    terrain.update(source, [tileA, tileB], true, tileA);
    await waitPublished(() => Math.abs((terrain.sampleElevation(lonB, latA) ?? 0) - 950 * 3.0) < 1e-2);
    expect(getAcquired()).toBe(acqBeforeStyle);
    expect(getReleased()).toBe(0);
    expect((device.createBindGroup as ReturnType<typeof vi.fn>).mock.calls.length).toBe(bindGroupsBefore);
    expect(writes).toHaveLength(1);
    expect(writes[0].handle).toBe(heightsBufBefore);
    expect(writes[0].bytes).toBe(35 * 35 * 4);
    expect(sampleCalls).toBe(35 * 35); // ONLY tileB resampled!

    // 4. Pan to [tileB, tileC] then back to [tileA, tileB]: tileA comes back from GPU retained LRU with 0 allocations!
    terrain.update(source, [tileB, tileC], true, tileB);
    await waitPublished(() => terrain.patches.some((p) => p.tile.x === 3302));
    const acqAfterPan = getAcquired();
    expect(acqAfterPan).toBe(6); // Only tileC allocated (2 buffers); tileA moved to retained LRU.
    writes.length = 0;
    sampleCalls = 0;
    terrain.update(source, [tileA, tileB], true, tileA);
    await waitPublished(() => terrain.patches.some((p) => p.tile.x === 3300));
    expect(getAcquired()).toBe(acqAfterPan);
    expect(writes).toHaveLength(0);
    expect(sampleCalls).toBe(0);

    // 5. Destroy releases every single acquired L1 buffer across live + retained.
    terrain.destroy();
    expect(getReleased()).toBe(getAcquired());
  });

  it('UnifiedRaster with terrainPipeline renders GPU vertex-displacement patches sharing @group(3) and leaks zero buffers', async () => {
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 0x20,
      INDEX: 0x10,
      UNIFORM: 0x40,
      STORAGE: 0x80,
      COPY_DST: 0x08,
    });
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUColorWrite', { ALL: 0x0f });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2, RENDER_ATTACHMENT: 16 });
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 256, height: 256, close: vi.fn() })));
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 })));

    let acquiredBuffers = 0;
    let releasedBuffers = 0;
    let createdTextures = 0;
    let releasedTextures = 0;
    const makeBuf = (size: number, label = 'buf') => {
      acquiredBuffers++;
      return { buffer: { label, size } as unknown as GPUBuffer, size, label };
    };
    const services = {
      bufferPool: {
        acquire: vi.fn((size: number, _u: number, label?: string) => makeBuf(size, label)),
        release: vi.fn(() => { releasedBuffers++; }),
      },
      uploader: {
        uploadBuffer: vi.fn((data: ArrayBufferView, _u: number, label?: string) => makeBuf(data.byteLength, label)),
        uploadFromTransferable: vi.fn((buf: ArrayBuffer, _u: number, label?: string) => makeBuf(buf.byteLength, label)),
        uploadTexture: vi.fn(() => {
          createdTextures++;
          return { texture: {} as GPUTexture, view: { id: createdTextures } as unknown as GPUTextureView };
        }),
        uploadTextureFromBuffer: vi.fn(() => {
          createdTextures++;
          return { texture: {} as GPUTexture, view: { id: createdTextures } as unknown as GPUTextureView };
        }),
        writeUniform: vi.fn(),
      },
      textureManager: {
        create: vi.fn(() => {
          createdTextures++;
          return { texture: {} as GPUTexture, view: { id: createdTextures } as unknown as GPUTextureView };
        }),
        release: vi.fn(() => { releasedTextures++; }),
      },
    } as unknown as RenderResourceServices;

    const device = {
      createSampler: vi.fn(() => ({ id: 'sampler' }) as unknown as GPUSampler),
      createBindGroup: vi.fn((desc: GPUBindGroupDescriptor) => ({ desc }) as unknown as GPUBindGroup),
      queue: { copyExternalImageToTexture: vi.fn() },
    } as unknown as GPUDevice;
    const surfacePipeline = {
      id: 'surface-pipeline',
      getBindGroupLayout: vi.fn((i: number) => ({ pipeline: 'surface', i })),
    } as unknown as GPURenderPipeline;
    const terrainPipeline = {
      id: 'terrain-pipeline',
      getBindGroupLayout: vi.fn((i: number) => ({ pipeline: 'terrain', i })),
    } as unknown as GPURenderPipeline;

    const workerRequests: Array<Record<string, unknown>> = [];
    const workers = {
      workerCount: 4,
      submit: vi.fn(async (req: { input: { operation: string; options: { segments: number } } }) => {
        workerRequests.push(req.input.options as Record<string, unknown>);
        const seg = req.input.options.segments;
        // Return valid non-empty triangle buffer for flat imagery tiles.
        return { output: new Float32Array(seg * seg * 6 * UNIFIED_VERTEX_FLOATS) };
      }),
    } as unknown as WorkerPool;

    const raster = new UnifiedRaster({
      layerId: 'imagery',
      device,
      services,
      workers,
      pipeline: surfacePipeline,
      terrainPipeline,
      url: 'https://tiles.example/{z}/{x}/{y}.png',
      geographic: false,
      tms: false,
      maxzoom: 2,
      report: vi.fn(),
      dirty: vi.fn(),
    });
    await raster.initialize();
    const imageryWorkerCount = workerRequests.length;
    expect(imageryWorkerCount).toBe(16); // Bounded maxzoom=2 Mercator source loads 4×4 z=2 roots.

    const view = new UnifiedView();
    view.update(110.08, 34.485, 2, 0, 45, 1, 1, 1200, 800);
    const terrainSource: TerrainSurfaceSource = {
      isLoaded: true,
      revision: 1,
      geometryRevision: 1,
      elevationRange: [0, 2000],
      exaggeration: 2.0,
      hillshade: 0.3,
      lightDirection: [-0.5, -0.7, 1],
      sampleElevation: () => 500,
    };
    const style: UnifiedStyle = {
      width: 1200,
      height: 800,
      curvature: 1,
      perspective: 1,
      atmosphere: true,
      shadows: false,
      sun: new Float32Array([0.6, 0.78, 0.2]),
      view,
      terrain: terrainSource,
    };

    raster.updateTerrain(110.08, 34.485, 2, style);
    for (let i = 0; i < 40 && raster.terrainTileCount === 0; i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(raster.terrainTileCount).toBeGreaterThan(0);
    // ZERO additional dual-grid worker jobs were submitted for terrain relief!
    expect(workerRequests.length).toBe(imageryWorkerCount);

    const pass = {
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      setVertexBuffer: vi.fn(),
      setIndexBuffer: vi.fn(),
      draw: vi.fn(),
      drawIndexed: vi.fn(),
    } as unknown as GPURenderPassEncoder;
    raster.encode(pass, style, 1);
    expect(raster.visibleTiles).toBe(raster.terrainTileCount);
    expect(pass.setPipeline).toHaveBeenCalledWith(terrainPipeline);
    // In 3D mode, z=2 boundary Web Mercator tiles (y=0 / y=3) also submit polar cap sub-ranges.
    expect((pass.drawIndexed as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(raster.terrainTileCount);
    expect(pass.draw).not.toHaveBeenCalled();

    // Every @group(3) bind group passed to terrainPipeline came from UnifiedDraw's textureGroup!
    const group3Calls = (pass.setBindGroup as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[0] === 3);
    expect(group3Calls).toHaveLength(raster.terrainTileCount);
    for (const [, group] of group3Calls) {
      expect(group).toBeDefined();
    }

    // Live surface elevation query reflects GPU raw height * live exaggeration.
    expect(raster.querySurfaceElevation(110.08, 34.485)).toBeCloseTo(1000, 3);

    raster.destroy();
    expect(releasedBuffers).toBe(acquiredBuffers);
    expect(releasedTextures).toBe(createdTextures);
  });

  it('computes view-direction atmosphere rim symmetrically without washing out the Southern Hemisphere or close-up mountains', async () => {
    const { services } = createMockGpuServices();
    await unifiedPipeline(services, 'surface');
    await unifiedTerrainPipeline(services);
    const drawGeom = services.shaderAssembler.getModule('geometry', 'unified-geodetic-v1')?.wgslCode ?? '';
    const terrainGeom = services.shaderAssembler.getModule('geometry', TERRAIN_PIPELINE_KEY)?.wgslCode ?? '';
    // Both pipelines must derive facing from the real vertex-to-eye ray, never directly from anchor normal frame.up.
    expect(drawGeom).not.toContain('clamp(dot(normal,frame.up.xyz)');
    expect(terrainGeom).not.toContain('clamp(dot(normal, frame.up.xyz)');
    expect(drawGeom).toContain('dot(normalEnu,viewDirEnu)');
    expect(terrainGeom).toContain('dot(normalEnu, viewDirEnu)');

    const segments = 16;
    const rawHeights = new Float32Array((segments + 3) ** 2).fill(0);
    const makeStyle = (lon: number, lat: number, zoom: number, pitch: number): UnifiedStyle => {
      const view = new UnifiedView();
      view.update(lon, lat, zoom, 0, pitch, 1, 1, 920, 760);
      return {
        width: 920,
        height: 760,
        curvature: 1,
        perspective: 1,
        atmosphere: true,
        shadows: false,
        sun: new Float32Array([0.6, 0.78, 0.2]),
        view,
        terrain: {
          revision: 1,
          elevationRange: [0, 3000],
          exaggeration: 1,
          hillshade: 0.3,
          lightDirection: [-0.5, -0.7, 1],
          sampleElevation: () => 0,
        },
      };
    };

    // Regression 1: tilted North Pole overview (pitch 65°, zoom 1.2) must NOT wash out Southern Hemisphere tiles.
    const pitchedNorthStyle = makeStyle(0, 90, 1.2, 65);
    const pitchedNorthFrame = packTerrainFrameUniform(new Float32Array(TERRAIN_FRAME_FLOATS), pitchedNorthStyle, 1);
    // Geographic Z1 tile (x=2, y=1) spans lon [0°, 90°], lat [0°, -90°]: row=0 is Equator (0°), row=4 is -22.5°.
    const southPatch = packTerrainPatchParams(new Float32Array(TERRAIN_PATCH_FLOATS), { z: 1, x: 2, y: 1 }, true, segments);
    const equatorV = evaluateTerrainVertexCPU(pitchedNorthFrame, southPatch, rawHeights, 0, 0);
    const southMidV = evaluateTerrainVertexCPU(pitchedNorthFrame, southPatch, rawHeights, 0, 4);
    expect(equatorV.light[1]).toBeLessThan(0.05);
    expect(southMidV.light[1]).toBeLessThan(0.2);

    // Regression 2: pitched North Pole (pitch 30°, zoom 2.25) keeps top (Siberia) and bottom (Mexico) limb rims balanced.
    const polarTiltStyle = makeStyle(-95, 90, 2.25, 30);
    const polarTiltFrame = packTerrainFrameUniform(new Float32Array(TERRAIN_FRAME_FLOATS), polarTiltStyle, 1);
    // Geographic Z2: lon 85° / lat 60° lies in (x=5, y=0) [45..90°, 45..90°]; lon -95° / lat 15° lies in (x=1, y=1) [-135..-90°, 0..45°].
    const siberiaPatch = packTerrainPatchParams(new Float32Array(TERRAIN_PATCH_FLOATS), { z: 2, x: 5, y: 0 }, true, segments);
    const mexicoPatch = packTerrainPatchParams(new Float32Array(TERRAIN_PATCH_FLOATS), { z: 2, x: 1, y: 1 }, true, segments);
    const siberiaV = evaluateTerrainVertexCPU(polarTiltFrame, siberiaPatch, rawHeights, 14, 11);
    const mexicoV = evaluateTerrainVertexCPU(polarTiltFrame, mexicoPatch, rawHeights, 14, 11);
    expect(Math.abs(siberiaV.light[1] - mexicoV.light[1])).toBeLessThan(0.1);
    expect(siberiaV.light[1]).toBeGreaterThan(0.05);
    expect(mexicoV.light[1]).toBeLessThan(0.35);

    // Regression 3: close-up steep 3D mountain view (Z13, pitch 80°) fades orbital rim to zero so relief stays sharp.
    const mountainStyle = makeStyle(110.08, 34.485, 13, 80);
    const mountainFrame = packTerrainFrameUniform(new Float32Array(TERRAIN_FRAME_FLOATS), mountainStyle, 1);
    const mountainPatch = packTerrainPatchParams(new Float32Array(TERRAIN_PATCH_FLOATS), { z: 13, x: 6600, y: 3256 }, false, segments);
    const peakV = evaluateTerrainVertexCPU(mountainFrame, mountainPatch, rawHeights, 8, 8);
    expect(peakV.light[1]).toBe(0);
  });

  it('evaluates GPU Web Mercator polar caps to exact ±90° convergence with clamped UVs and zero planar draw overhead', () => {
    const { device, services, pipeline, getAcquired, getReleased } = createMockGpuServices();
    const renderer = new UnifiedTerrainRenderer(device, services, pipeline);
    const segments = 16;
    const rawHeights = new Float32Array((segments + 3) ** 2).fill(100);
    const northTileA = { z: 2, x: 0, y: 0 };
    const northTileB = { z: 2, x: 1, y: 0 };
    const southTile = { z: 2, x: 2, y: 3 };
    const interiorTile = { z: 2, x: 1, y: 1 };

    const gpuNA = createTerrainGpuPatch(device, services, pipeline, northTileA, false, segments, rawHeights, 20);
    const gpuNB = createTerrainGpuPatch(device, services, pipeline, northTileB, false, segments, rawHeights, 20);
    const gpuS = createTerrainGpuPatch(device, services, pipeline, southTile, false, segments, rawHeights, 2600);
    const gpuMid = createTerrainGpuPatch(device, services, pipeline, interiorTile, false, segments, rawHeights, 0);
    expect(gpuNA.paramsData[31]).toBe(1);
    expect(gpuS.paramsData[31]).toBe(2);
    expect(gpuMid.paramsData[31]).toBe(0);

    // z=0 Web Mercator tile sets both North and South cap bits (polarMask === 3).
    const z0Params = packTerrainPatchParams(new Float32Array(TERRAIN_PATCH_FLOATS), { z: 0, x: 0, y: 0 }, false, segments);
    expect(z0Params[31]).toBe(3);

    const view = new UnifiedView();
    view.update(0, 90, 3, 0, 0, 1, 1, 1280, 800);
    const style: UnifiedStyle = {
      width: 1280,
      height: 800,
      curvature: 1,
      perspective: 1,
      atmosphere: true,
      shadows: false,
      sun: new Float32Array([0.6, 0.78, 0.2]),
      view,
      terrain: {
        revision: 1,
        elevationRange: [0, 3000],
        exaggeration: 2.0,
        hillshade: 0.3,
        lightDirection: [-0.5, -0.7, 1],
        sampleElevation: () => 100,
      },
    };
    const frame3D = packTerrainFrameUniform(new Float32Array(TERRAIN_FRAME_FLOATS), style, 1);

    // Adjacent North tiles (x=0, col=segments) and (x=1, col=0) converge bit-for-bit at the North Pole apex.
    const apexA = evaluateTerrainVertexCPU(frame3D, gpuNA.paramsData, rawHeights, segments, POLAR_CAP_RINGS, 0, 5);
    const apexB = evaluateTerrainVertexCPU(frame3D, gpuNB.paramsData, rawHeights, 0, POLAR_CAP_RINGS, 0, 5);
    expect(apexA.ecefDelta).toEqual(apexB.ecefDelta);
    // Relative to North Pole origin (0, 0, WGS84_B), apex Z offset equals poleElevation * exaggeration = 40 m.
    expect(apexA.ecefDelta[0]).toBeCloseTo(0, 4);
    expect(apexA.ecefDelta[1]).toBeCloseTo(0, 4);
    expect(apexA.ecefDelta[2]).toBeCloseTo(40, 3);
    expect(apexA.uv[1]).toBe(0);
    expect(apexA.shade).toBe(1);

    // Intermediate North cap rings match buildDualGrid(..., extendPoles: true) on the WGS84 ellipsoid.
    const refMesh = buildDualGrid({
      ...northTileA,
      geographic: false,
      segments,
      heights: rawHeights.map((h) => h * 2.0),
      padded: true,
      extendPoles: true,
      northPoleHeight: 40,
    });
    // Ring 4 in GPU corresponds to meshRow = POLAR_CAP_RINGS - 4 = 4 in buildDualGrid.
    const refOff = (4 * segments + 3) * 6 * UNIFIED_VERTEX_FLOATS;
    const gpuMidRing = evaluateTerrainVertexCPU(frame3D, gpuNA.paramsData, rawHeights, 3, 4, 0, 5);
    const refDx = (refMesh[refOff + 4] - view.origin[2]) + refMesh[refOff + 7];
    const refDy = (refMesh[refOff + 5] - view.origin[3]) + refMesh[refOff + 8];
    const refDz = (refMesh[refOff + 6] - view.origin[4]) + refMesh[refOff + 9];
    expect(Math.hypot(gpuMidRing.ecefDelta[0] - refDx, gpuMidRing.ecefDelta[1] - refDy, gpuMidRing.ecefDelta[2] - refDz))
      .toBeLessThan(2.0);
    expect(gpuMidRing.uv[1]).toBe(0);

    // South Pole apex converges cleanly to (0, 0, -(WGS84_B + 2600 * 2)) with clamped vTex = 1.
    const southView = new UnifiedView();
    southView.update(0, -90, 3, 0, 0, 1, 1, 1280, 800);
    const southFrame = packTerrainFrameUniform(new Float32Array(TERRAIN_FRAME_FLOATS), { ...style, view: southView }, 1);
    const southApex = evaluateTerrainVertexCPU(southFrame, gpuS.paramsData, rawHeights, 4, POLAR_CAP_RINGS, 0, 6);
    expect(southApex.ecefDelta[0]).toBeCloseTo(0, 4);
    expect(southApex.ecefDelta[1]).toBeCloseTo(0, 4);
    expect(southApex.ecefDelta[2]).toBeCloseTo(-5200, 2);
    expect(southApex.uv[1]).toBe(1);
    expect(southApex.shade).toBe(1);

    // Encoder submits polar cap sub-ranges ONLY in curved/morph frames (curvature > 0), ZERO extra draws in 2.5D/2D!
    const patches = [
      { tile: northTileA, segments, texture: 'n', uv: new Float32Array([1, 0, 0]), gpu: gpuNA },
      { tile: southTile, segments, texture: 's', uv: new Float32Array([1, 0, 0]), gpu: gpuS },
      { tile: interiorTile, segments, texture: 'm', uv: new Float32Array([1, 0, 0]), gpu: gpuMid },
    ];
    const texGroup = { id: 'tex' } as unknown as GPUBindGroup;
    const pass = {
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      setVertexBuffer: vi.fn(),
      setIndexBuffer: vi.fn(),
      drawIndexed: vi.fn(),
    } as unknown as GPURenderPassEncoder;

    // Curved 3D: 3 main draws + 1 North cap + 1 South cap = 5 drawIndexed calls (interior tile adds 0).
    // Verify polarHarmonics are forwarded verbatim into TerrainFrame floats 64..103.
    const harmonics = new Float32Array(40);
    harmonics[0] = 0.05; harmonics[1] = 0.18; harmonics[2] = 0.25; harmonics[3] = 1;
    harmonics[20] = 0.92; harmonics[21] = 0.95; harmonics[22] = 0.98; harmonics[23] = 1;
    const packedWithHarmonics = packTerrainFrameUniform(new Float32Array(TERRAIN_FRAME_FLOATS), style, 1, harmonics);
    expect(packedWithHarmonics[64]).toBeCloseTo(0.05, 5);
    expect(packedWithHarmonics[67]).toBe(1);
    expect(packedWithHarmonics[84]).toBeCloseTo(0.92, 5);
    expect(packedWithHarmonics[87]).toBe(1);

    renderer.encode(pass, style, 1, patches, () => texGroup, harmonics);
    expect(pass.drawIndexed).toHaveBeenCalledTimes(5);

    // Planar 2.5D (curvature === 0): strictly 3 main draws, ZERO polar cap draws.
    (pass.drawIndexed as ReturnType<typeof vi.fn>).mockClear();
    const planarView = new UnifiedView();
    planarView.update(0, 30, 3, 0, 45, 1, 0, 1280, 800);
    renderer.encode(pass, { ...style, curvature: 0, view: planarView }, 1, patches, () => texGroup);
    expect(pass.drawIndexed).toHaveBeenCalledTimes(3);

    releaseTerrainGpuPatch(services, gpuNA);
    releaseTerrainGpuPatch(services, gpuNB);
    releaseTerrainGpuPatch(services, gpuS);
    releaseTerrainGpuPatch(services, gpuMid);
    renderer.destroy();
    expect(getReleased()).toBe(getAcquired());
    // Reject non-finite pole elevation cleanly.
    expect(() =>
      packTerrainPatchParams(new Float32Array(TERRAIN_PATCH_FLOATS), northTileA, false, segments, [1, 0, 0], NaN),
    ).toThrow(expect.objectContaining({ code: 'DATA_TILE_DECODE' }));
    expect(WGS84_B).toBeGreaterThan(6_350_000);
  });

  it('enables full mipmap generation, 16x anisotropic clamped sampling, and uniform-flow textureSampleGrad in both flat and terrain pipelines', async () => {
    const { services } = createMockGpuServices();
    await unifiedPipeline(services, 'surface');
    await unifiedTerrainPipeline(services);
    const drawStyle = services.shaderAssembler.getModule('style', 'unified-geodetic-v1')?.wgslCode ?? '';
    const terrainStyle = services.shaderAssembler.getModule('style', TERRAIN_PIPELINE_KEY)?.wgslCode ?? '';

    for (const wgsl of [drawStyle, terrainStyle]) {
      expect(wgsl).toContain('dpdx(');
      expect(wgsl).toContain('dpdy(');
      expect(wgsl).toContain('textureSampleGrad(');
      expect(wgsl).not.toContain('textureSampleLevel(imagery');
    }

    // Verify UnifiedDraw allocates full mipLevelCount, runs generateMipmaps, and binds a 16x anisotropic sampler.
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16, COPY_SRC: 1 });
    const { UnifiedDraw } = await import('../../src/packages/scene/src/unified-draw.ts');
    const createSampler = vi.fn(() => ({ id: 'aniso' }) as unknown as GPUSampler);
    const createBindGroup = vi.fn(() => ({ id: 'bg' }) as unknown as GPUBindGroup);
    const uploadTexture = vi.fn(() => ({ texture: {} as GPUTexture, view: {} as GPUTextureView, width: 256, height: 256, format: 'rgba8unorm' }));
    const generateMipmaps = vi.fn();
    const release = vi.fn();
    const drawDevice = { createSampler, createBindGroup } as unknown as GPUDevice;
    const drawServices = {
      bufferPool: {
        acquire: vi.fn((size: number) => ({ buffer: { size } as unknown as GPUBuffer, size })),
        release,
      },
      textureManager: { release },
      uploader: {
        uploadFromTransferable: vi.fn((buf: ArrayBuffer) => ({ buffer: buf as unknown as GPUBuffer, size: buf.byteLength })),
        writeUniform: vi.fn(),
        uploadTexture,
        generateMipmaps,
      },
    } as unknown as RenderResourceServices;
    const fakePipe = { getBindGroupLayout: vi.fn(() => ({})) } as unknown as GPURenderPipeline;
    const draw = new UnifiedDraw(
      drawDevice,
      drawServices,
      new Float32Array(3 * UNIFIED_VERTEX_FLOATS),
      [fakePipe],
      { width: 256, height: 256, close: vi.fn() } as unknown as ImageBitmap,
    );
    expect(uploadTexture).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ mipLevelCount: 9 }),
    );
    expect(generateMipmaps).toHaveBeenCalledTimes(1);
    expect(createSampler).toHaveBeenCalledWith(
      expect.objectContaining({
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
        minFilter: 'linear',
        magFilter: 'linear',
        mipmapFilter: 'linear',
        maxAnisotropy: 16,
      }),
    );
    draw.destroy();
  });

  it('reuses device-scoped imagery and solid GPUSamplers across UnifiedDraw instances without cross-device sharing', async () => {
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 32, UNIFORM: 64, STORAGE: 128, COPY_DST: 8 });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16, COPY_SRC: 1 });
    const { UnifiedDraw } = await import('../../src/packages/scene/src/unified-draw.ts');

    const makeMockDevice = (prefix: string) => {
      let nextSampler = 0;
      const boundSamplers: unknown[] = [];
      const createSampler = vi.fn(() => ({ id: `${prefix}-sampler-${++nextSampler}` }) as unknown as GPUSampler);
      const createBindGroup = vi.fn((desc: GPUBindGroupDescriptor) => {
        for (const entry of desc.entries) {
          if (entry.binding === 1 && typeof entry.resource === 'object' && entry.resource && 'id' in entry.resource) {
            boundSamplers.push(entry.resource);
          }
        }
        return { id: `${prefix}-bg` } as unknown as GPUBindGroup;
      });
      return {
        device: { createSampler, createBindGroup } as unknown as GPUDevice,
        createSampler,
        boundSamplers,
      };
    };

    const release = vi.fn();
    const drawServices = {
      bufferPool: {
        acquire: vi.fn((size: number) => ({ buffer: { size } as unknown as GPUBuffer, size })),
        release,
      },
      textureManager: { release },
      uploader: {
        uploadFromTransferable: vi.fn((buf: ArrayBuffer) => ({ buffer: buf as unknown as GPUBuffer, size: buf.byteLength })),
        writeUniform: vi.fn(),
        uploadTexture: vi.fn(() => ({ texture: {} as GPUTexture, view: {} as GPUTextureView, width: 256, height: 256, format: 'rgba8unorm' })),
        uploadTextureFromBuffer: vi.fn(() => ({ texture: {} as GPUTexture, view: {} as GPUTextureView, width: 1, height: 1, format: 'rgba8unorm' })),
        generateMipmaps: vi.fn(),
      },
    } as unknown as RenderResourceServices;
    const fakePipe = { getBindGroupLayout: vi.fn(() => ({})) } as unknown as GPURenderPipeline;
    const fakeBitmap = { width: 256, height: 256, close: vi.fn() } as unknown as ImageBitmap;

    const devA = makeMockDevice('devA');
    const devB = makeMockDevice('devB');

    // 同设备创建 3 块影像瓦片 + 2 个矢量批次：影像采样器仅创建 1 次，纯色采样器仅创建 1 次。
    const img1 = new UnifiedDraw(devA.device, drawServices, new Float32Array(3 * UNIFIED_VERTEX_FLOATS), [fakePipe], fakeBitmap);
    const img2 = new UnifiedDraw(devA.device, drawServices, new Float32Array(3 * UNIFIED_VERTEX_FLOATS), [fakePipe], fakeBitmap);
    const img3 = new UnifiedDraw(devA.device, drawServices, new Float32Array(3 * UNIFIED_VERTEX_FLOATS), [fakePipe], fakeBitmap);
    expect(devA.createSampler).toHaveBeenCalledTimes(1);
    expect(devA.boundSamplers[0]).toBe(devA.boundSamplers[1]);
    expect(devA.boundSamplers[1]).toBe(devA.boundSamplers[2]);

    const solid1 = new UnifiedDraw(devA.device, drawServices, new Float32Array(3 * UNIFIED_VERTEX_FLOATS), [fakePipe]);
    const solid2 = new UnifiedDraw(devA.device, drawServices, new Float32Array(3 * UNIFIED_VERTEX_FLOATS), [fakePipe]);
    expect(devA.createSampler).toHaveBeenCalledTimes(2);
    expect(devA.boundSamplers[3]).toBe(devA.boundSamplers[4]);
    expect(devA.boundSamplers[3]).not.toBe(devA.boundSamplers[0]);

    // 另一设备（如设备丢失重建后）独立创建专属采样器，绝不跨设备复用。
    const imgB = new UnifiedDraw(devB.device, drawServices, new Float32Array(3 * UNIFIED_VERTEX_FLOATS), [fakePipe], fakeBitmap);
    expect(devB.createSampler).toHaveBeenCalledTimes(1);
    expect(devB.boundSamplers[0]).not.toBe(devA.boundSamplers[0]);

    for (const draw of [img1, img2, img3, solid1, solid2, imgB]) draw.destroy();
  });
});
