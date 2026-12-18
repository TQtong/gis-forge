import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCamera25D } from '../../src/packages/camera-25d/src/index.ts';
import { RasterTerrainSurface, type SurfaceTile } from '../../src/packages/layer-tile-raster/src/raster-terrain-surface.ts';
import type { TerrainSurfaceSource } from '../../src/packages/scene/src/terrain-surface.ts';
import { GeoForgeError } from '../../src/packages/core/src/infra/errors.ts';

const viewport = { width: 1200, height: 800, physicalWidth: 1200, physicalHeight: 800, pixelRatio: 1 };
const side = 65;
const samplesPerGrid = side * side;
const floatsPerVertex = 4;
const surfaceIndices = (side - 1) ** 2 * 6;
const boundaryStart = 16;
const group = {} as GPUBindGroup;
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/**
 * 构造相邻列的已就绪影像区域，独立于实际视锥的最坏情况计数。
 * @param count 显示瓦片数量。
 * @param start 起始显示列。
 * @returns 可直接交给统一地表的瓦片。
 * @example tiles(200)
 */
function tiles(count: number, start = 300): SurfaceTile[] {
  return Array.from({ length: count }, (_, i) => ({
    targetCoord: { z: 10, x: start + i, y: 512 },
    uvScale: [1, 1], uvOffset: [0, 0], entry: { bindGroup: group, fadeProgress: 1 },
  }));
}

/**
 * 运行真实 CPU 网格和 L1 池，拦截设备命令以统计逐帧成本。
 * @returns 可控制时间与版本的绘制环境和观测值。
 * @example const f = fixture(); f.frame(tiles(7));
 */
function fixture() {
  let now = 0, samples = 0, draws = 0, allocations = 0, releases = 0;
  const offsets = new Set<number>();
  const vertices = new Set<GPUBuffer>();
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
  vi.stubGlobal('GPUBufferUsage', { INDEX: 1, VERTEX: 2, UNIFORM: 4, COPY_DST: 8, STORAGE: 16 });
  vi.stubGlobal('navigator', { gpu: { getPreferredCanvasFormat: () => 'bgra8unorm' } });
  const geometry = new Map<GPUBuffer, Float32Array>();
  const drawsByTile: GPUBuffer[] = [];
  const uniforms = new Map<GPUBuffer, ArrayBuffer>();
  const bindings = new Map<GPUBindGroup, GPUBufferBinding>();
  const grids = new Map<GPUBindGroup, GPUBufferBinding>();
  const sampledGrids: GPUBufferBinding[] = [];
  const uniformsByTile: Float32Array[] = [];
  const indicesByTile: number[] = [];
  const write = vi.fn((buffer: GPUBuffer, offset: number, input: ArrayBufferView | ArrayBuffer, start = 0, size?: number) => {
    // GPUUploader.writeUniform 传底层 ArrayBuffer，源、目标偏移及长度的单位均为字节。
    if (input instanceof ArrayBuffer) {
      new Uint8Array(uniforms.get(buffer)!, offset).set(new Uint8Array(input, start, size));
      return;
    }
    // 顶点直接传 Float32Array，起点与长度按元素计。复用临时数组前先复制本次上传。
    if (!(input instanceof Float32Array)) { return; }
    const copied = input.slice(start, size === undefined ? undefined : start + size);
    if (offset === 0) { geometry.set(buffer, copied); }
    else { geometry.get(buffer)!.set(copied, offset / Float32Array.BYTES_PER_ELEMENT); }
  });
  const device = {
    limits: { minUniformBufferOffsetAlignment: 256 },
    createBindGroupLayout: vi.fn(() => ({})), createRenderPipeline: vi.fn(() => ({})), createShaderModule: vi.fn(() => ({})),
    createPipelineLayout: vi.fn(() => ({})),
    createBindGroup: ({ entries }: GPUBindGroupDescriptor) => {
      const binding = {} as GPUBindGroup;
      for (const entry of entries) {
        if (entry.binding === 0 && 'buffer' in entry.resource) bindings.set(binding, entry.resource);
        if (entry.binding === 2 && 'buffer' in entry.resource) grids.set(binding, entry.resource);
      }
      return binding;
    },
    createBuffer: ({ size, usage }: GPUBufferDescriptor) => {
      allocations++;
      const buffer = { usage, destroy: () => { releases++; } } as unknown as GPUBuffer;
      if (usage & GPUBufferUsage.UNIFORM) uniforms.set(buffer, new ArrayBuffer(size));
      return buffer;
    },
    queue: { writeBuffer: write },
  } as unknown as GPUDevice;
  const pass = {
    setPipeline: vi.fn(), setIndexBuffer: vi.fn(), drawIndexed: (count: number) => { draws++; indicesByTile.push(count); },
    setVertexBuffer: (_slot: number, vertex: GPUBuffer) => { vertices.add(vertex); drawsByTile.push(vertex); },
    setBindGroup: (slot: number, binding: GPUBindGroup, values: Uint32Array, start = 0) => {
      if (slot !== 3) return;
      sampledGrids.push(grids.get(binding)!);
      // 按实际绑定区间解读每次绘制。视图保留至该帧结束，可以发现后一次写入覆盖先前参数的错误。
      const entry = bindings.get(binding)!;
      const offset = (entry.offset ?? 0) + values[start];
      offsets.add(offset);
      uniformsByTile.push(new Float32Array(uniforms.get(entry.buffer)!, offset, entry.size! / Float32Array.BYTES_PER_ELEMENT));
    },
  } as unknown as GPURenderPassEncoder;
  const source = {
    revision: 0, elevationRange: [0, 1000] as const, exaggeration: 1, hillshade: 0, lightDirection: [0, 0, 1] as const,
    sampleElevation: () => { samples++; return 10; },
  };
  const camera = createCamera25D({ center: [0, 0], zoom: 10, pitch: Math.PI / 4 }).update(0, viewport);
  const surface = new RasterTerrainSurface(device, []);
  return {
    surface, source, write, offsets, vertices, uniformsByTile, indicesByTile, sampledGrids, drawsByTile,
    frame(visible: SurfaceTile[], dem: TerrainSurfaceSource | null = source, nextCamera = camera) {
      samples = draws = 0;
      offsets.clear(); vertices.clear(); drawsByTile.length = 0;
      uniformsByTile.length = indicesByTile.length = 0;
      sampledGrids.length = 0;
      surface.encode(pass, nextCamera, visible, dem, group, group, 1);
      return { samples, draws, allocations, releases };
    },
    height(column: number) { return surface.sampleElevation((column + 0.5) / 1024 * 360 - 180, -0.1); },
    geometry(draw: number) { return geometry.get(drawsByTile[draw])!; },
    advance(ms: number) { now += ms; },
  };
}

/**
 * 按着色器绑定契约检查第六块东边与第七块西边全部顶点，包含两个共用角点。
 * @param f 刚完成一帧绘制的设备记录。
 * @param height 此时两块网格应共用的高程，米。
 * @returns 校验所有绘制仅含主体网格，且两侧在相同位置相接。
 * @example checkBoundary(f, -50)
 */
function checkBoundary(f: ReturnType<typeof fixture>, height: number): void {
  expect(f.indicesByTile).toEqual(Array(7).fill(surfaceIndices));
  expect(f.uniformsByTile).toHaveLength(7);
  for (let draw = 0; draw < 7; draw++) {
    expect(f.geometry(draw)).toHaveLength(samplesPerGrid * floatsPerVertex);
  }
  for (const draw of [5, 6]) {
    const data = f.geometry(draw), uniform = f.uniformsByTile[draw];
    const x = draw === 5 ? side - 1 : 0;
    for (let y = 0; y < side; y++) {
      const vertex = (y * side + x) * floatsPerVertex;
      expect(data[vertex]).toBe(x / (side - 1));
      expect(data[vertex + 1]).toBe(y / (side - 1));
      // 未开启边界修正时用实际进度混合两代高程，忽略绑定区内残留的旧边界。
      const raw = data[vertex + 2] * (1 - uniform[9]) + data[vertex + 3] * uniform[9];
      const edge = draw === 5 ? 3 : 2;
      const shared = uniform[boundaryStart + y * 4 + edge];
      expect(uniform[15] === 0 ? raw : shared, `draw=${draw}, y=${y}`).toBeCloseTo(height, 4);
      // 角点在着色器优先按北/南边读取，两个分量必须一致。
      if (uniform[15] !== 0 && (y === 0 || y === side - 1)) {
        expect(uniform[boundaryStart + x * 4 + (y === 0 ? 0 : 1)]).toBeCloseTo(height, 4);
      }
    }
  }
}

describe('terrain mesh budget', () => {
  it('跨两级放大时按子区域读取父级 GPU 顶点，并且换源后不再引用旧缓冲', () => {
    const f = fixture();
    const parent = tiles(1, 1023);
    f.frame(parent);
    const cached = f.drawsByTile[0];
    expect(cached.usage & GPUBufferUsage.STORAGE).toBeTruthy();
    // 前六块用完采样额度。第七块为日期线西侧连续负列，落在祖先的第 3 列和第 2 行。
    const pending = tiles(7);
    pending[6].targetCoord = { x: -1, y: 2050, z: 12 };
    expect(f.frame(pending).samples).toBe(6 * samplesPerGrid);
    expect(f.sampledGrids[6].buffer).toBe(cached);
    expect(f.sampledGrids[6].size).toBe(samplesPerGrid * floatsPerVertex * 4);
    const seam = boundaryStart + 2 * side * 4;
    expect(f.uniformsByTile[6][15]).toBe(1);
    expect(Array.from(f.uniformsByTile[6].subarray(seam, seam + 4))).toEqual([0, 48, 32, 0.25]);
    f.frame(pending, null);
    expect(f.uniformsByTile[6][15]).toBe(0);
    expect(f.sampledGrids[6].buffer).not.toBe(cached);
    f.surface.destroy();
  });

  it('相机移动后影像先到而 DEM 未到时继续绑定上一帧真实地形', () => {
    const f = fixture();
    let demReady = true;
    f.source.sampleElevation = () => demReady ? 1200 : null;
    const west = tiles(1, 300);
    const east = tiles(1, 700);
    f.frame(west);
    f.advance(300);
    f.frame(west);
    const previousTerrain = f.drawsByTile[0];
    expect(previousTerrain).toBeDefined();

    demReady = false;
    const moved = createCamera25D({ center: [100, 0], zoom: 10, pitch: Math.PI / 4 }).update(0, viewport);
    f.frame(east, f.source, moved);
    expect(f.drawsByTile).toHaveLength(1);
    expect(f.drawsByTile[0]).toBe(previousTerrain);

    demReady = true;
    f.source.revision++;
    f.advance(16);
    f.frame(east, f.source, moved);
    expect(f.drawsByTile).toHaveLength(1);
    expect(f.drawsByTile[0]).not.toBe(previousTerrain);
    f.surface.destroy();
  });

  it('冷启动 DEM 未就绪时不把影像绘制到共享平面', () => {
    const f = fixture();
    const source = { ...f.source, sampleElevation: () => null };
    const visible = tiles(1);
    expect(f.frame(visible, source).draws).toBe(0);
    expect(f.drawsByTile).toHaveLength(0);

    source.sampleElevation = () => 240;
    source.revision++;
    expect(f.frame(visible, source).draws).toBe(1);
    expect(f.drawsByTile).toHaveLength(1);
    f.surface.destroy();
  });

  it('同一相机覆盖变更时也保留上一完整地形', () => {
    const f = fixture();
    let demReady = true;
    f.source.sampleElevation = () => demReady ? 360 : null;
    const west = tiles(1, 300);
    const east = tiles(1, 700);
    f.frame(west);
    f.advance(300);
    f.frame(west);
    const previousTerrain = f.drawsByTile[0];

    demReady = false;
    f.frame(east, f.source);
    expect(f.drawsByTile).toHaveLength(1);
    expect(f.drawsByTile[0]).toBe(previousTerrain);
    f.surface.destroy();
  });

  it('joins the complete negative DEM boundary during loading, animation and source removal without skirts', () => {
    const f = fixture();
    const visible = tiles(7);
    const source = { ...f.source, elevationRange: [-100, 0] as const, sampleElevation: () => -100 };
    // DEM 未准备的第七块不能先绑定影像到共享平面，只提交前六块真实网格。
    expect(f.frame(visible, source).draws).toBe(6);
    expect(f.drawsByTile).toHaveLength(6);
    f.advance(16);
    f.frame(visible, source);
    expect(f.drawsByTile).toHaveLength(7);
    expect(f.geometry(6)[2]).toBe(-100);
    expect(f.geometry(6)[3]).toBe(-100);
    checkBoundary(f, -100);
    f.frame(visible, null);
    checkBoundary(f, 0);
    expect(f.height(306)).toBe(0);
    f.surface.destroy();
  });

  it('draws all 200 images every frame, completes 200 full meshes in 34 frames and settles', () => {
    const f = fixture();
    const visible = tiles(200);
    const first = f.frame(visible);
    expect(first).toMatchObject({ samples: 25350, draws: 6, allocations: 9 });
    expect(f.vertices.size).toBe(6); // 首帧只提交六块真实网格，不提交共享平地。
    expect(f.offsets.size).toBe(6);
    expect([...f.offsets].every(v => v % 256 === 0)).toBe(true);
    expect(f.height(300)).toBe(10);
    expect(f.height(499)).toBeNull();
    let total = first.samples;
    for (let i = 2; i <= 34; i++) {
      f.advance(16);
      const frame = f.frame(visible);
      total += frame.samples;
      expect(frame.samples).toBeLessThanOrEqual(25350);
      expect(frame.draws).toBe(Math.min(i * 6, 200));
    }
    expect(total).toBe(845000);
    expect(f.surface.needsRedraw).toBe(false);
    f.advance(125);
    expect(f.height(499)).toBe(10);
    expect(f.frame(visible).samples).toBe(0);
    expect(f.height(499)).toBeCloseTo(10);
    f.advance(125);
    expect(f.frame(visible).samples).toBe(0);
    expect(f.height(499)).toBe(10);
    expect(f.surface.needsRedraw).toBe(false);
    f.surface.destroy();
    f.surface.destroy();
    const end = f.frame(visible);
    expect(end.draws).toBe(0);
    expect(end.releases).toBe(end.allocations);
  });

  it('shares one budget between new and stale meshes without starving the last tile', () => {
    const f = fixture();
    const visible = tiles(13);
    for (let frame = 0; frame < 3; frame++) {
      f.source.revision++;
      expect(f.frame(visible).samples).toBe(6 * samplesPerGrid);
      f.advance(260);
    }
    f.frame(visible);
    expect(f.height(312)).toBe(10);
    f.frame(visible);
    expect(f.frame(visible).samples).toBe(0);
    expect(f.surface.needsRedraw).toBe(false);
    f.surface.destroy();
  });

  it('drops offscreen work, shares world copies and clears the queue when the source is removed', () => {
    const f = fixture();
    f.frame(tiles(7));
    const copies = [...tiles(1, 700), ...tiles(1, 700 + 1024)];
    expect(f.frame(copies)).toMatchObject({ samples: samplesPerGrid, draws: 2 });
    expect(f.height(306)).toBeNull();
    expect(f.vertices.size).toBe(1);
    expect(f.offsets.size).toBe(2);
    f.frame(tiles(20));
    expect(f.frame(tiles(20), null)).toMatchObject({ samples: 0, draws: 20 });
    expect(f.surface.needsRedraw).toBe(false);
    expect(f.height(300)).toBe(0);
    expect(f.frame([]).draws).toBe(0);
    expect(f.height(300)).toBeNull();
    f.surface.destroy();
  });

  it('keeps failed uploads queued for retry without leaking buffers', () => {
    const f = fixture();
    f.write.mockImplementationOnce(() => { throw new TypeError('injected write failure'); });
    expect(() => f.frame(tiles(1))).toThrow(GeoForgeError);
    expect(f.surface.needsRedraw).toBe(true);
    expect(f.frame(tiles(1))).toMatchObject({ samples: samplesPerGrid, draws: 1 });
    expect(f.surface.needsRedraw).toBe(false);
    f.surface.destroy();
    const end = f.frame([]);
    expect(end.releases).toBe(end.allocations);
  });
});
