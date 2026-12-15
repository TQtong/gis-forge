import { expect, vi } from 'vitest';
import { Map25D, type Map25DOptions } from '../../src/packages/preset-25d/src/index.ts';
import type { CameraState } from '../../src/packages/core/src/types/viewport.ts';
import { createTerrainElevationLayer } from '../../src/packages/layer-cesium-terrain/src/TerrainElevationLayer.ts';

/** 公开帧循环中实际使用的相机快照，避免 Node 用例需要提交 GPU 命令。 */
class TestMap extends Map25D {
  /**
   * 注入同步地形采样，不挂接远程提供者，保留真实图层的高程夸张和生命周期。
   * @param sample 已加载的测试高程，米
   * @example map.useTerrain(() => 1200)
   */
  useTerrain(sample: (lng: number, lat: number) => number): void {
    const layer = createTerrainElevationLayer({
      id: 'mountain', source: 'elevation', url: 'https://fixture.invalid/', exaggeration: 1,
    });
    layer.sampleElevation = sample;
    this._layerInstances.set(layer.id, layer);
  }

  /**
   * 使用与父类帧循环相同的计算与存储顺序。
   * @returns 存入的相机快照
   * @example const frame = map.captureFrame();
   */
  captureFrame(): CameraState {
    this._cameraState = this._computeCameraState();
    return this._cameraState;
  }
}

/** 模拟 1200 × 800 的布局与 WebGPU 初始化，不执行帧回调。 */
class MapElement extends EventTarget {
  readonly style = {};
  readonly setAttribute = vi.fn();
  readonly appendChild = vi.fn();
  readonly remove = vi.fn();
  readonly getContext = vi.fn(() => ({ configure: vi.fn(), unconfigure: vi.fn() }));
  readonly clientWidth = 1200;
  readonly clientHeight = 800;
  readonly getBoundingClientRect = () => ({
    left: 0, top: 0, width: this.clientWidth, height: this.clientHeight,
  });
}

/**
 * 构造真实 2.5D 预设，在 Node 中只替换 DOM、设备和时钟边界。
 * @param options 用例的视角和交互开关
 * @returns 已完成初始化的预设及画布事件目标
 * @example const { map } = await createMap({ pitch: 60 });
 */
export async function createMap(options: Omit<Map25DOptions, 'container'>) {
  const canvas = new MapElement();
  const device = Object.assign(new EventTarget(), { lost: Promise.resolve({ reason: 'destroyed' }), destroy: vi.fn() });
  const adapter = { requestDevice: vi.fn().mockResolvedValue(device) };
  const gpu = { requestAdapter: vi.fn().mockResolvedValue(adapter), getPreferredCanvasFormat: () => 'bgra8unorm' };
  vi.stubGlobal('navigator', { gpu });
  vi.stubGlobal('HTMLElement', MapElement);
  vi.stubGlobal('document', { createElement: vi.fn((tag: string) => tag === 'canvas' ? canvas : new MapElement()) });
  vi.stubGlobal('window', Object.assign(new EventTarget(), { devicePixelRatio: 1 }));
  vi.stubGlobal('requestAnimationFrame', vi.fn().mockReturnValue(1));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());

  const map = new TestMap({
    container: new MapElement() as unknown as HTMLElement,
    center: [116.3974, 39.9093], zoom: 10, pitch: 30, ...options,
  });
  await map.ready();
  // 断言模拟环境确实经过设备初始化和帧调度，防止静默回退导致假阳性。
  expect(map.scheduler.isRunning).toBe(true);
  return { map, canvas };
}
