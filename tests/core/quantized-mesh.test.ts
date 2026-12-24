import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildQuantizedMeshSpatialIndex,
  collectQuantizedMeshTransferables,
  decodeQuantizedMesh,
  decodeQuantizedMeshWithIndex,
  QM_BIN_COUNT,
  QM_COORD_RANGE,
} from '../../src/packages/core/src/algorithm/quantized-mesh.ts';
import { createWorkerPool, handleWorkerMessage } from '../../src/packages/runtime/src/index.ts';
import { CesiumTerrainProvider } from '../../src/packages/layer-cesium-terrain/src/cesium-terrain-provider.ts';
import { QuantizedMeshSampler } from '../../src/packages/layer-cesium-terrain/src/quantized-mesh-sampler.ts';
import { createTerrainElevationLayer } from '../../src/packages/layer-cesium-terrain/src/TerrainElevationLayer.ts';
import { createCamera25D, constrainCameraToTerrain } from '../../src/packages/camera-25d/src/index.ts';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * ZigZag 编码辅助，构造标准 Cesium quantized-mesh 1.0 测试二进制载荷。
 * @param n 带符号差分整数。
 * @returns 16 位无符号 ZigZag 编码值。
 */
function zigzagEncode(n: number): number {
  return ((n << 1) ^ (n >> 31)) & 0xffff;
}

/**
 * 构造一个包含倾斜坡面的标准 quantized-mesh 1.0 二进制瓦片缓冲。
 * @param minH 最小高程（米）。
 * @param maxH 最大高程（米）。
 * @param inset 是否将四边向内缩 1 个量化单位，验证声明边补采样逻辑。
 * @returns 符合 Cesium 规范的 ArrayBuffer。
 */
function buildSyntheticQuantizedMeshBuffer(minH = 100, maxH = 1100, inset = false): ArrayBuffer {
  const lo = inset ? 1 : 0;
  const hi = inset ? QM_COORD_RANGE - 1 : QM_COORD_RANGE;
  // 4 顶点：(lo,lo)->0, (hi,lo)->16384, (lo,hi)->16384, (hi,hi)->32767
  const u = [lo, hi, lo, hi];
  const v = [lo, lo, hi, hi];
  const h = [0, 16384, 16384, QM_COORD_RANGE];
  const tris = [0, 1, 2, 1, 3, 2];
  const west = [0, 2];
  const south = [0, 1];
  const east = [1, 3];
  const north = [2, 3];

  // 计算总字节长度：88 header + 4 vertexCount + 4*3*2 uvh + 4 triCount + 6*2 hwm + 4*(4 + 2*2) edges
  const totalBytes = 88 + 4 + u.length * 6 + 4 + tris.length * 2 + 4 * (4 + 2 * 2);
  const buffer = new ArrayBuffer(totalBytes);
  const view = new DataView(buffer);
  let off = 0;

  // 88 字节头部
  view.setFloat64(off, 1, true); off += 8;
  view.setFloat64(off, 2, true); off += 8;
  view.setFloat64(off, 3, true); off += 8;
  view.setFloat32(off, minH, true); off += 4;
  view.setFloat32(off, maxH, true); off += 4;
  view.setFloat64(off, 1, true); off += 8;
  view.setFloat64(off, 2, true); off += 8;
  view.setFloat64(off, 3, true); off += 8;
  view.setFloat64(off, 5000, true); off += 8;
  view.setFloat64(off, 0.1, true); off += 8;
  view.setFloat64(off, 0.2, true); off += 8;
  view.setFloat64(off, 0.3, true); off += 8;

  // vertexCount + delta-ZigZag (u, v, h)
  view.setUint32(off, u.length, true); off += 4;
  for (const arr of [u, v, h]) {
    let prev = 0;
    for (const val of arr) {
      view.setUint16(off, zigzagEncode(val - prev), true);
      off += 2;
      prev = val;
    }
  }

  // triangleCount + High-Water-Mark 索引
  view.setUint32(off, tris.length / 3, true); off += 4;
  let highest = 0;
  for (const idx of tris) {
    const code = highest - idx;
    view.setUint16(off, code, true);
    off += 2;
    if (code === 0) { highest++; }
  }

  // 四条声明边
  for (const edge of [west, south, east, north]) {
    view.setUint32(off, edge.length, true); off += 4;
    for (const idx of edge) {
      view.setUint16(off, idx, true);
      off += 2;
    }
  }
  return buffer;
}

describe('L0 quantized-mesh decode, CSR spatial index, and worker offloading', () => {
  it('decodes binary quantized-mesh, builds flat CSR spatial index, and matches exact bilinear slope', () => {
    const buf = buildSyntheticQuantizedMeshBuffer(200, 1200, false);
    const raw = decodeQuantizedMeshWithIndex(buf);

    expect(raw.vertexCount).toBe(4);
    expect(raw.header.minimumHeight).toBe(200);
    expect(raw.header.maximumHeight).toBe(1200);
    expect(raw.spatialIndex).toBeDefined();
    expect(raw.spatialIndex!.binOffsets.length).toBe(QM_BIN_COUNT * QM_BIN_COUNT + 1);
    expect(raw.spatialIndex!.binTriangles.length).toBeGreaterThan(0);

    const transferables = collectQuantizedMeshTransferables(raw);
    expect(transferables.length).toBeGreaterThanOrEqual(8);

    // 复用预构建 CSR 索引与现场构建的采样结果必须完全一致。
    const prebuiltSampler = new QuantizedMeshSampler(raw);
    const freshSampler = new QuantizedMeshSampler(decodeQuantizedMesh(buf));
    for (const [u, v, expected] of [
      [0, 0, 200],
      [1, 1, 1200],
      [0.5, 0.5, 700],
      [1, 0, 700],
      [0, 1, 700],
    ] as const) {
      expect(prebuiltSampler.sample(u, v)).toBeCloseTo(expected, 0);
      expect(prebuiltSampler.sample(u, v)).toBeCloseTo(freshSampler.sample(u, v)!, 6);
    }
    expect(prebuiltSampler.sample(-0.1, 0.5)).toBeNull();
    expect(prebuiltSampler.sample(Number.NaN, 0.5)).toBeNull();
  });

  it('preserves inset declared edge sampling and rejects truncated buffers with GeoForgeError', () => {
    const insetBuf = buildSyntheticQuantizedMeshBuffer(500, 900, true);
    const sampler = new QuantizedMeshSampler(decodeQuantizedMeshWithIndex(insetBuf));
    expect(sampler.sample(0, 0.5)).toBeCloseTo(600, 0);
    expect(sampler.sample(1, 0.5)).toBeCloseTo(800, 0);
    expect(sampler.sample(0.5, 0)).toBeCloseTo(600, 0);
    expect(sampler.sample(0.5, 1)).toBeCloseTo(800, 0);

    expect(() => decodeQuantizedMesh(new ArrayBuffer(16))).toThrow(/TERRAIN_DECODE_FAILED/);
    const emptyRaw = decodeQuantizedMesh(buildSyntheticQuantizedMeshBuffer(0, 0));
    const idx = buildQuantizedMeshSpatialIndex({ ...emptyRaw, triangleIndices: new Uint16Array(0) });
    expect(idx.binTriangles.length).toBe(0);
    expect(new QuantizedMeshSampler({ ...emptyRaw, triangleIndices: new Uint16Array(0), spatialIndex: idx }).sample(0.5, 0.5)).toBeNull();
  });

  it('handles quantized-mesh-decode custom worker message and returns zero-copy transferables', () => {
    const buf = buildSyntheticQuantizedMeshBuffer(100, 500);
    const msg = handleWorkerMessage({
      id: 'qm-worker-1',
      type: 'custom',
      payload: { operation: 'quantized-mesh-decode', buffer: buf },
    });
    expect(msg.ok).toBe(true);
    if (!msg.ok) { return; }
    const out = msg.result as ReturnType<typeof decodeQuantizedMeshWithIndex>;
    expect(out.spatialIndex?.binOffsets.length).toBe(QM_BIN_COUNT * QM_BIN_COUNT + 1);
    expect(msg.transferables?.length).toBeGreaterThanOrEqual(8);
  });

  it('offloads decoding via WorkerPool and honors configurable maxConcurrentRequests on CesiumTerrainProvider', async () => {
    const pool = createWorkerPool();
    await pool.initialize({ workerCount: 4, maxQueueSize: 64, taskTimeout: 10000 });
    const submitSpy = vi.spyOn(pool, 'submit');

    let inFlight = 0;
    let maxInFlight = 0;
    const resolvers: Array<() => void> = [];
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url.endsWith('layer.json')) {
        return Promise.resolve(Response.json({ maxzoom: 14, scheme: 'tms' }));
      }
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise<Response>((resolve) => {
        resolvers.push(() => {
          inFlight--;
          resolve(new Response(buildSyntheticQuantizedMeshBuffer(300, 700)));
        });
      });
    }));

    const provider = new CesiumTerrainProvider('https://terrain.invalid/', {
      maxConcurrentRequests: 12,
      workers: pool,
    });
    await provider.initialize();

    const pending = Array.from({ length: 16 }, (_, x) => provider.loadTile(4, x, 5));
    await new Promise((r) => setTimeout(r, 0));
    expect(maxInFlight).toBe(12);

    while (resolvers.length > 0) {
      resolvers.shift()!();
      await new Promise((r) => setTimeout(r, 0));
    }
    const decoded = await Promise.all(pending);
    expect(decoded).toHaveLength(16);
    expect(decoded[0].spatialIndex).toBeDefined();
    expect(submitSpy).toHaveBeenCalledTimes(16);
    pool.terminate();
  });

  it('tracks geometryRevision separately from exaggeration/light paint properties and samples via numeric zoom index', async () => {
    const buf = buildSyntheticQuantizedMeshBuffer(400, 400);
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url.endsWith('layer.json')) {
        return Promise.resolve(Response.json({ maxzoom: 6, scheme: 'tms' }));
      }
      return Promise.resolve(new Response(buf.slice(0)));
    }));

    const layer = createTerrainElevationLayer({
      id: 'dem',
      source: 'dem',
      url: 'https://terrain.invalid/',
      maxConcurrentRequests: 10,
      exaggeration: 1.5,
    });
    const viewport = { width: 800, height: 600, physicalWidth: 800, physicalHeight: 600, pixelRatio: 1 };
    layer.onAdd({ canvasSize: [800, 600], services: { requestRender: () => {} } });
    await layer.provider.initialize();

    const camera = constrainCameraToTerrain(
      createCamera25D({ center: [110.08, 34.485], zoom: 5, pitch: Math.PI / 3, bearing: 0 }).update(0, viewport),
      viewport,
      () => 0,
      [-1000, 10000],
    );
    layer.onUpdate(0, camera);
    await new Promise((r) => setTimeout(r, 10));

    expect(layer.sampleElevation(110.08, 34.485)).toBeCloseTo(400, 1);
    const revBeforePaint = layer.revision;
    const geomBeforePaint = layer.geometryRevision!;
    expect(geomBeforePaint).toBeGreaterThan(0);

    // 实时夸张、光照方向与阴影环境光属于 GPU 实时 Uniform 参数，不得触发原始高程 geometryRevision 递增。
    layer.setPaintProperty('terrain-exaggeration', 2.4);
    layer.setPaintProperty('terrain-ambient', 0.45);
    layer.setPaintProperty('terrain-light-direction', [0.3, -0.6, 0.74]);
    expect(layer.revision).toBeGreaterThan(revBeforePaint);
    expect(layer.geometryRevision).toBe(geomBeforePaint);
    expect(layer.affectsGeometrySince!({ z: 5, x: 25, y: 12 }, geomBeforePaint)).toBe(false);

    // captureSurface 快照携带相同 geometryRevision 且可正常采样。
    const snap = layer.captureSurface!();
    expect(snap.geometryRevision).toBe(geomBeforePaint);
    expect(snap.sampleElevation(110.08, 34.485)).toBeCloseTo(400, 1);

    layer.onRemove();
    expect(layer.geometryRevision).toBeGreaterThan(geomBeforePaint);
  });
});
