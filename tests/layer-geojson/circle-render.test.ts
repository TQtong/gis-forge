import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { createCamera25D } from '../../src/packages/camera-25d/src/index.ts';
import { constrainCameraToTerrain, projectTerrainPoint } from '../../src/packages/camera-25d/src/terrain-camera.ts';
import { createGeoJSONLayer, matchesGeoJSONFilter, type GeoJSONLayerOptions } from '../../src/packages/layer-geojson/src/index.ts';
import { createShaderAssembler } from '../../src/packages/gpu/src/l2/shader-assembler.ts';
import { createPipelineCache } from '../../src/packages/gpu/src/l2/pipeline-cache.ts';
import { createUniformLayoutBuilder } from '../../src/packages/gpu/src/l2/uniform-layout.ts';
import type { CameraState, Viewport } from '../../src/packages/core/src/types/viewport.ts';
import type { LayerContext, RenderResourceServices } from '../../src/packages/scene/src/index.ts';
import type { Feature } from '../../src/packages/core/src/types/feature.ts';

const viewport: Viewport = { width: 1200, height: 800, physicalWidth: 2400, physicalHeight: 1600, pixelRatio: 2 };
const center: [number, number] = [116.3974, 39.9093];
const place: Feature = { type: 'Feature', id: 1, properties: { kind: 'park', size: 8 }, geometry: { type: 'Point', coordinates: center } };
const multi: Feature = { ...place, id: 2, properties: { kind: 'lake', size: 12 },
  geometry: { type: 'MultiPoint', coordinates: [center, [center[0] + 0.05, center[1]]] } };

/** 构造以 CSS 像素为单位的平面正交相机，与真实倾斜相机分别验证。 */
function flat(zoom = 10, origin: [number, number] = center): CameraState {
  const vpMatrix = new Float32Array(16);
  vpMatrix[0] = 2 / viewport.width;
  vpMatrix[5] = -2 / viewport.height;
  vpMatrix[10] = vpMatrix[14] = 0.5;
  vpMatrix[15] = 1;
  return { zoom, center: origin, vpMatrix, projectionMatrix: vpMatrix, pitch: 0, bearing: 0 } as CameraState;
}

/** 保留真实模块拼装和管线缓存，记录浏览器边界的 GPU 交互。 */
function fixture(options: Partial<GeoJSONLayerOptions> = {}, sampleTerrain?: (lng: number, lat: number) => number | null) {
  const layer = createGeoJSONLayer({ id: 'places', source: 'parks', renderType: 'circle', data: place, ...options });
  const source: string[] = [];
  const pipeline = { getBindGroupLayout: vi.fn(() => ({})) } as unknown as GPURenderPipeline;
  const compile = vi.fn(async (_descriptor: GPURenderPipelineDescriptor) => pipeline);
  const bind = vi.fn(() => ({}));
  const device = { createShaderModule: ({ code }: GPUShaderModuleDescriptor) => { source.push(code); return {}; },
    createPipelineLayout: vi.fn(() => ({})), createBindGroupLayout: vi.fn(() => ({})), createBindGroup: bind,
    createRenderPipelineAsync: compile } as unknown as GPUDevice;
  const shaderAssembler = createShaderAssembler(createUniformLayoutBuilder());
  const pipelineCache = createPipelineCache(device, shaderAssembler);
  const acquire = vi.fn((size: number) => ({ size, buffer: {} }));
  const release = vi.fn(), writeUniform = vi.fn(), updateBuffer = vi.fn();
  const reportError = vi.fn(), requestRender = vi.fn();
  const renderServices = { shaderAssembler, pipelineCache, bufferPool: { acquire, release },
    uploader: { writeUniform, updateBuffer } } as unknown as RenderResourceServices;
  const context: LayerContext = { gpuDevice: device, renderServices, services: { format: 'bgra8unorm',
    depthFormat: 'depth32float', reportError, requestRender, getViewport: () => viewport, sampleTerrain } };
  const draw = vi.fn();
  const pass = { setPipeline: vi.fn(), setBindGroup: vi.fn(), setVertexBuffer: vi.fn(), draw } as unknown as GPURenderPassEncoder;
  return { layer, context, pipeline, compile, source, bind, acquire, release, updateBuffer, writeUniform, reportError, requestRender, draw,
    async start() { layer.onAdd(context); await layer.whenReady(); },
    render(camera = flat()) { layer.onUpdate(0, camera); layer.encode(pass, camera); } };
}

beforeEach(() => {
  vi.stubGlobal('GPUBufferUsage', { VERTEX: 32, UNIFORM: 64, COPY_DST: 8 });
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
});
afterEach(() => vi.unstubAllGlobals());

describe('GeoJSON circle 渲染与命中', () => {
  it('拼装真实管线和两个三角形，复用上传并释放 L1 句柄', async () => {
    const h = fixture();
    expect(h.layer.hitTest()).toEqual([]);
    await h.start();
    h.render();
    expect(h.compile).toHaveBeenCalledTimes(1);
    expect(h.compile.mock.calls[0][0].vertex.buffers).toMatchObject([{ stepMode: 'instance', arrayStride: 64 }]);
    expect(h.source.join('')).toContain('frame.vpMatrix * vec4');
    expect(h.source.join('')).toContain('smoothstep');
    expect(h.source.join('')).not.toContain('{{');
    expect(h.draw).toHaveBeenCalledWith(6, 1);
    expect(h.layer.source).toBe('parks');
    expect(h.layer.hitTest([600, 400])).toHaveLength(1);
    expect(h.layer.hitTest([606, 400])).toHaveLength(0);
    h.render(flat(10, [114, 39]));
    expect(h.layer.hitTest()).toHaveLength(0);
    expect(h.updateBuffer).toHaveBeenCalledTimes(1);
    expect(h.writeUniform).toHaveBeenCalledTimes(2);
    h.layer.onRemove(); h.layer.onRemove();
    expect(h.release).toHaveBeenCalledTimes(2);
    expect(h.layer.hitTest()).toEqual([]);
  });

  it('按 Worker 三元组渲染 MultiPoint，顶层优先、同要素去重，按属性和缩放更新', async () => {
    const data = { type: 'FeatureCollection', features: [place, multi],
      circlePoints: new Float64Array([0, ...center, 1, ...center, 1, center[0] + 0.05, center[1]]) };
    const h = fixture({ data, minzoom: 9, maxzoom: 12, paint: { 'circle-radius': ['get', 'size'] } });
    await h.start();
    h.render(flat(8)); expect(h.draw).not.toHaveBeenCalled();
    h.render(flat(9));
    expect(h.draw).toHaveBeenCalledWith(6, 3);
    expect(h.layer.visibleFeatureCount).toBe(2);
    expect(h.layer.hitTest().map(f => f.id)).toEqual([2, 1]);
    expect(h.layer.hitTest([611, 400]).map(f => f.id)).toEqual([2]);
    h.layer.setFilter(['==', ['get', 'kind'], 'park']);
    h.render();
    expect(h.layer.hitTest().map(f => f.id)).toEqual([1]);
    h.layer.setFilter(null);
    h.layer.setPaintProperty('circle-radius', ['interpolate', ['linear'], ['zoom'], 9, 3, 11, 9]);
    h.render(flat(9)); expect(h.layer.hitTest([607, 400])).toHaveLength(0);
    h.render(flat(11)); expect(h.layer.hitTest([607, 400])).toHaveLength(2);
    h.render(flat(12)); expect(h.layer.hitTest()).toHaveLength(0);
    h.layer.setLayoutProperty('visibility', 'none');
    h.render(); expect(h.layer.hitTest()).toHaveLength(0);
    h.layer.setLayoutProperty('visibility', 'visible');
    h.render(); expect(h.layer.hitTest()).toHaveLength(2);
    h.layer.setData({ type: 'FeatureCollection', features: [] });
    h.render(); expect(h.layer.hitTest()).toHaveLength(0);
    expect(h.release).toHaveBeenCalledTimes(1);
    h.layer.setData(place); h.render();
    expect(h.layer.hitTest()).toHaveLength(1);
    h.layer.onRemove();
  });

  it('归一化颜色独立透明度、空心描边、矩形相交和完全透明样式', async () => {
    const h = fixture({ paint: { 'circle-radius': 8, 'circle-color': '#fa00', 'circle-stroke-width': 4,
      'circle-stroke-color': 'rgba(30, 50, 70, .5)', 'circle-stroke-opacity': 0.5 } });
    await h.start(); h.render();
    const data: Float32Array = h.updateBuffer.mock.calls[0][1];
    expect(data[12]).toBeCloseTo(30 / 255);
    expect(data[15]).toBeCloseTo(0.25);
    expect(h.layer.hitTest([600, 400])).toEqual([]);
    expect(h.layer.hitTest([[604, 404], [596, 396]])).toEqual([]);
    expect(h.layer.hitTest([[608, 408], [596, 396]])).toHaveLength(1);
    expect(h.layer.hitTest([610, 400])).toHaveLength(1);
    expect(h.layer.hitTest([613, 400])).toHaveLength(0);
    h.layer.setPaintProperty('circle-stroke-opacity', 0);
    h.render(); expect(h.layer.hitTest()).toHaveLength(0);
    h.layer.setPaintProperty('circle-color', '#00ff0080');
    h.layer.setPaintProperty('circle-opacity', 0.5);
    h.render(); expect(h.layer.hitTest([600, 400])).toHaveLength(1);
    expect(h.updateBuffer.mock.calls.at(-1)![1][11]).toBeCloseTo(64 / 255);
    h.layer.opacity = 0;
    h.render(); expect(h.layer.hitTest()).toEqual([]);
    h.layer.onRemove();
  });

  it('地图事件命中真实子点，保留点选位置、顶层顺序和实际深度', async () => {
    const h = fixture({ data: { type: 'FeatureCollection', features: [place, multi] } });
    await h.start(); h.render();
    expect(h.layer.pickCircles([600, 400]).map(hit => hit.featureId)).toEqual([2, 1]);
    const point: [number, number] = [675, 401];
    const hits = h.layer.pickCircles(point);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ featureId: 2, layerId: 'places', sourceId: 'parks',
      coordinates: [center[0] + 0.05, center[1]], screenPosition: point, depth: 0.5,
      properties: { kind: 'lake', size: 12 } });
    expect(hits[0].properties).not.toBe(multi.properties);
    h.layer.setData({ type: 'Point', coordinates: center });
    h.render();
    expect(h.layer.pickCircles([600, 400])[0].featureId).toBeNull();
    h.layer.onRemove(); expect(h.layer.pickCircles([600, 400])).toEqual([]);
  });

  it('空几何与非点几何不会在 [0,0] 生成伪点，初始隐藏时不绘制', async () => {
    const h = fixture({ layout: { visibility: 'none' }, data: { type: 'FeatureCollection',
      features: [{ ...place, geometry: null }, { ...place, geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] } }] } });
    await h.start(); h.render(flat(0, [0, 0]));
    h.layer.setLayoutProperty('visibility', 'visible');
    h.render(flat(0, [0, 0]));
    expect(h.draw).not.toHaveBeenCalled();
    expect(h.layer.hitTest([600, 400])).toEqual([]);
    h.layer.setDataIncremental({ type: 'FeatureCollection', features: [{ ...place, geometry: { type: 'Point', coordinates: [0, 0] } }] });
    h.render(flat(0, [0, 0]));
    expect(h.layer.hitTest([600, 400])).toHaveLength(1);
    h.layer.onRemove();
  });

  it('同一 Worker 要素数组替换点索引后重新上传，旧命中立即失效', async () => {
    const features = [{ ...place }];
    const h = fixture({ data: { type: 'FeatureCollection', features, circlePoints: new Float64Array([0, ...center]) } });
    await h.start(); h.render();
    expect(h.layer.hitTest([600, 400])).toHaveLength(1);
    const moved: [number, number] = [center[0] + 0.05, center[1]];
    features[0] = { ...place, geometry: { type: 'Point', coordinates: moved } };
    h.layer.setData({ type: 'FeatureCollection', features, circlePoints: new Float64Array([0, ...moved]) });
    expect(h.layer.hitTest()).toHaveLength(0);
    h.render();
    expect(h.layer.hitTest([600, 400])).toHaveLength(0);
    expect(h.layer.pickCircles([673, 400])[0].coordinates).toEqual(moved);
    expect(h.acquire).toHaveBeenCalledTimes(2);
    h.layer.onRemove();
  });

  it('覆盖多个世界副本，日期线附近在 zoom 22 仍能精确命中', async () => {
    const h = fixture({ data: { type: 'Point', coordinates: [0, 0] } });
    await h.start(); h.render(flat(0, [0, 0]));
    expect(h.layer.hitTest([88, 400])).toHaveLength(1);
    expect(h.layer.hitTest([1112, 400])).toHaveLength(1);
    expect(h.layer.hitTest()).toHaveLength(1);
    h.layer.setData({ type: 'Point', coordinates: [-179.999998, 0] });
    h.render(flat(22, [179.999998, 0]));
    expect(h.layer.hitTest([624, 400])).toHaveLength(1);
    expect(h.layer.hitTest([600, 400])).toHaveLength(0);
    h.layer.onRemove();
  });

  it('实际 2.5D VP 同步地形、倾斜和旋转，独立于后续相机池复用', async () => {
    let elevation = 400;
    const sample = (lng: number) => lng > 116.399 ? elevation : 0;
    const point: [number, number] = [116.406, 39.92];
    const h = fixture({ data: { type: 'Point', coordinates: point } }, sample);
    await h.start();
    const base = createCamera25D({ center, zoom: 13, pitch: 1, bearing: 0.8 }).update(0, viewport);
    const camera = constrainCameraToTerrain(base, viewport, sample);
    const first = projectTerrainPoint(camera, 1200, 800, point, sample);
    h.render(camera); expect(h.layer.hitTest(first)).toHaveLength(1);
    const [hit] = h.layer.pickCircles(first);
    expect(hit.coordinates).toEqual(point);
    expect(hit.depth).toBeGreaterThan(0);
    expect(hit.depth).toBeLessThan(1);
    expect(hit.depth).not.toBe(0.5);
    elevation = 0;
    const second = projectTerrainPoint(camera, 1200, 800, point, sample);
    h.render(camera);
    camera.vpMatrix.fill(0);
    expect(h.layer.hitTest(first)).toHaveLength(0);
    expect(h.layer.hitTest(second)).toHaveLength(1);
    h.layer.onRemove();
  });

  it('资源服务缺失、编译拒绝、绑定失败及卸载先于异步完成时无资源泄漏', async () => {
    const h = fixture();
    expect(() => h.layer.onAdd({})).toThrow(/rendering services/);
    h.compile.mockRejectedValueOnce(new Error('device lost'));
    await expect(h.start()).rejects.toMatchObject({ code: 'GPU_SHADER_COMPILE' });
    expect(h.reportError).toHaveBeenCalledOnce();
    h.layer.onRemove(); expect(h.acquire).not.toHaveBeenCalled();
    const oom = fixture();
    oom.acquire.mockImplementationOnce(() => { throw new Error('allocation failure'); });
    await expect(oom.start()).rejects.toMatchObject({ code: 'GPU_RESOURCE_CREATE' });
    expect(oom.layer.isLoaded).toBe(false);
    oom.layer.onRemove();
    const bad = fixture();
    bad.bind.mockImplementationOnce(() => { throw new Error('invalid group'); });
    await expect(bad.start()).rejects.toMatchObject({ code: 'GPU_RESOURCE_CREATE' });
    expect(bad.release).toHaveBeenCalledOnce();
    bad.layer.onRemove(); expect(bad.release).toHaveBeenCalledOnce();
    const removed = fixture();
    const ready = removed.start();
    removed.layer.onRemove();
    await ready;
    expect(removed.acquire).not.toHaveBeenCalled();
    expect(removed.requestRender).not.toHaveBeenCalled();
  });

  it('上传失败清除过期命中，下一帧可重试', async () => {
    const h = fixture();
    await h.start(); h.render();
    h.layer.setPaintProperty('circle-radius', 7);
    h.updateBuffer.mockImplementationOnce(() => { throw new Error('write failed'); });
    h.render();
    expect(h.reportError.mock.calls[0][0]).toMatchObject({ code: 'GPU_SUBMISSION_FAILED' });
    expect(h.layer.hitTest()).toEqual([]);
    h.render(); expect(h.layer.hitTest()).toHaveLength(1);
    h.layer.onRemove();
  });

  it('源查询与图层过滤共享新旧两种属性语法和缩放条件', () => {
    expect(matchesGeoJSONFilter(place, ['==', 'kind', 'park'], 5)).toBe(true);
    expect(matchesGeoJSONFilter(place, ['all', ['==', ['get', 'kind'], 'park'], ['>=', ['zoom'], 6]], 5)).toBe(false);
    expect(matchesGeoJSONFilter(place, ['==', '$id', 1], 5)).toBe(true);
    expect(matchesGeoJSONFilter(multi, ['==', '$type', 'Point'], 5)).toBe(true);
  });
});
