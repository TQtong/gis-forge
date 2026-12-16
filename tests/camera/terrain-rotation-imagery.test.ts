import { afterEach, expect, it, vi } from 'vitest';
import { constrainCameraToTerrain, createCamera25D } from '../../src/packages/camera-25d/src/index.ts';
import { tileQuadkey } from '../../src/packages/core/src/index.ts';
import { tileToBBox } from '../../src/packages/core/src/geo/mercator.ts';
import type { TileCoord } from '../../src/packages/core/src/types/tile.ts';
import type { CameraState } from '../../src/packages/core/src/types/viewport.ts';
import { computeRasterCoveringTiles, createRasterTileLayer } from '../../src/packages/layer-tile-raster/src/RasterTileLayer.ts';
import type { LayerContext } from '../../src/packages/scene/src/layer-manager.ts';
import type { TerrainSurfaceSource } from '../../src/packages/scene/src/terrain-surface.ts';

/** 高倾角复现视口，CSS 像素与物理像素一一对应。 */
const viewport = { width: 1903, height: 741, physicalWidth: 1903, physicalHeight: 741, pixelRatio: 1 };
/** 旋转后合并四张上一帧可见子图的显示块。 */
const parent: TileCoord = { z: 14, x: 12933, y: 6611 };
/** 透视调度的绘制上限，包含替代影像。 */
const drawLimit = 200;
/** 影像原生层级与默认最大过缩放层数。 */
const nativeZoom = 21, overzoom = 6;
/** 相机世界宽度以 z0 的 512 个逻辑像素为单位，与 256 像素的影像分辨率无关。 */
const worldSize = 512;
const terrain = {
  revision: 0, exaggeration: 1.8, elevationRange: [-12000, 9000], hillshade: 0,
  lightDirection: [0, 0, 1], sampleElevation: () => 1000,
} satisfies TerrainSurfaceSource;

afterEach(() => { vi.unstubAllGlobals(); });

it('仅西北图就绪且没有祖先时，旋转合并不能使空白象限参与地形拾取', async () => {
  const { device } = imageryDevice();
  const nw = 'q' + tileQuadkey(parent.z, parent.x, parent.y) + '0';
  vi.stubGlobal('fetch', async (url: string) => ({
    ok: url === nw, status: url === nw ? 200 : 404, blob: async () => ({ url, size: 1 }),
  }));
  const layer = createRasterTileLayer({ id: 'base', source: 'imagery', tiles: ['q{quadkey}'], tileSize: 256, maxzoom: nativeZoom });
  layer.setTerrainSource(() => terrain);
  layer.onAdd({ gpuDevice: device, canvasSize: [viewport.width, viewport.height] } as unknown as LayerContext);
  try {
    await layer.whenReady();
    const before = view(336.5);
    layer.onUpdate(0, before);
    await new Promise(resolve => setTimeout(resolve, 0));
    for (const camera of [before, view(306.5)]) {
      const { pass, draws } = capture(camera);
      layer.onUpdate(0, camera);
      layer.prepareTerrainFrame?.(pass, camera, performance.now());
      layer.encode(pass, camera);
      expect(draws.size).toBe(1);
      for (let q = 0; q < 4; q++) {
        const box = tileToBBox(parent.x * 2 + q % 2, parent.y * 2 + Math.floor(q / 2), parent.z + 1);
        const height = layer.querySurfaceElevation((box.west + box.east) / 2, (box.north + box.south) / 2);
        expect(height).toBe(q === 0 ? terrain.sampleElevation() * terrain.exaggeration : null);
      }
    }
  } finally { layer.onRemove(); }
});

/**
 * 保持视野、地表和高度范围不变，只改变地图朝向。
 * @param bearing 方位角，度。
 * @returns 与地图一致的地形约束相机。
 * @example view(306.5)
 */
function view(bearing: number): CameraState {
  const radians = Math.PI / 180;
  const camera = createCamera25D({ center: [104.2026, 32.8093], zoom: 13.78, pitch: 83.4 * radians, bearing: bearing * radians });
  try {
    const state = camera.update(0, viewport);
    return constrainCameraToTerrain(state, viewport, () => terrain.sampleElevation() * terrain.exaggeration, [-21600, 16200]);
  } finally { camera.destroy(); }
}

/**
 * 以显示坐标标记每个地表绘制，保留连续世界列。
 * @param tile XYZ 显示坐标。
 * @returns 可用于比较调度集合和实际绘制的键。
 * @example key(parent)
 */
function key(tile: TileCoord): string {
  return `${tile.z}/${tile.x}/${tile.y}`;
}

/** 仅追踪绑定组中实际用于绘制的资源，缓冲偏移单位为字节。 */
interface Resource {
  /** 从上传的合成影像继承请求标识。 */
  texture?: { /** 本地请求标识。 */ url: string };
  /** 模拟设备的缓冲存储。 */
  buffer?: ArrayBuffer;
  /** 绑定组的静态偏移，缺省为零。 */
  offset?: number;
}

/**
 * 在设备与网络边界记录影像标识。调度、缓存、纹理上传、动态偏移及绘制均走生产图层。
 * @returns 设备和销毁记录，方便排除淘汰造成的纹理缺失。
 * @example const { device } = imageryDevice()
 */
function imageryDevice() {
  vi.stubGlobal('navigator', { gpu: { getPreferredCanvasFormat: () => 'bgra8unorm' } });
  vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 1, COPY_DST: 2, RENDER_ATTACHMENT: 4 });
  vi.stubGlobal('GPUBufferUsage', { INDEX: 1, VERTEX: 2, UNIFORM: 4, COPY_DST: 8, STORAGE: 16 });
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
  // 每次请求在微任务内完成。旋转帧同步编码时，这一批新请求必然还没有返回。
  vi.stubGlobal('fetch', async (url: string) => ({ ok: true, status: 200, blob: async () => ({ url, size: 1 }) }));
  vi.stubGlobal('createImageBitmap', async ({ url }: { url: string }) => ({ url, width: 256, height: 256, close: vi.fn() }));
  const destroy = vi.fn();
  const mipPass = { setPipeline: vi.fn(), setBindGroup: vi.fn(), draw: vi.fn(), end: vi.fn() };
  const device = {
    createBindGroupLayout: vi.fn(() => ({})), createPipelineLayout: vi.fn(() => ({})), createSampler: vi.fn(() => ({})),
    createShaderModule: vi.fn(() => ({})), createRenderPipeline: vi.fn(() => ({})),
    createCommandEncoder: () => ({ beginRenderPass: () => mipPass, finish: vi.fn() }),
    createBuffer: ({ size }: GPUBufferDescriptor) => Object.assign(new ArrayBuffer(size), { destroy: vi.fn() }),
    createBindGroup: ({ entries }: GPUBindGroupDescriptor) => new Map(Array.from(entries, item => [item.binding, item.resource])),
    createTexture: () => {
      const texture = { url: '', destroy, createView: () => ({ texture }) };
      return texture;
    },
    queue: {
      submit: vi.fn(),
      copyExternalImageToTexture: ({ source }: { source: { url: string } }, { texture }: { texture: { url: string } }) => {
        texture.url = source.url;
      },
      // GPUUploader 提交 ArrayBuffer 的指定字节区间，调用结束后宿主可能立刻复用源数据。
      writeBuffer: (buffer: ArrayBuffer, offset: number, data: ArrayBuffer | ArrayBufferView, start = 0, size?: number) => {
        const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
          : new Uint8Array(data, start, size);
        new Uint8Array(buffer, offset).set(bytes);
      },
    },
  };
  return { device, destroy };
}

/**
 * 按实际 drawIndexed 关联地表坐标和影像，不依赖图层的内部可见列表。
 * @param camera 已完成地形约束的透视相机。
 * @returns 每个显示块按绑定序号排列的影像及记录绘制的通道。
 * @example const { pass, draws } = capture(view(306.5))
 */
function capture(camera: CameraState) {
  const world = worldSize * 2 ** camera.zoom;
  const cx = (camera.center[0] + 180) / 360 * world;
  const cy = (1 - Math.asinh(Math.tan(camera.center[1] * Math.PI / 180)) / Math.PI) * world / 2;
  const draws = new Map<string, string[]>();
  let images: string[] = [], target = '';
  const pass = {
    setPipeline: vi.fn(), setVertexBuffer: vi.fn(), setIndexBuffer: vi.fn(),
    setBindGroup: (index: number, resources: ReadonlyMap<number, Resource>, offsets?: Uint32Array) => {
      if (index === 2) {
        images = [1, 2, 3, 4].map(slot => resources.get(slot)?.texture?.url).filter(url => url !== undefined);
      }
      if (index !== 3) return;
      const uniform = resources.get(0)!;
      // 地表前三个参数是相机相对原点与边长。解出本次提交实际覆盖的位置，使用动态偏移区分不同 draw。
      const [dx, dy, size] = new Float32Array(uniform.buffer!, (uniform.offset ?? 0) + (offsets?.[0] ?? 0), 3);
      target = key({ z: Math.round(Math.log2(world / size)), x: Math.round((cx + dx) / size), y: Math.round((cy + dy) / size) });
    },
    drawIndexed: () => {
      expect(draws.has(target), `地表重复绘制 ${target}`).toBe(false);
      draws.set(target, images);
    },
  } as unknown as GPURenderPassEncoder;
  return { pass, draws };
}

it('高倾角只旋转时，合并的地表块先使用四张缓存子图，原图到达后原位切换', async () => {
  const { device, destroy } = imageryDevice();
  const layer = createRasterTileLayer({ id: 'base', source: 'imagery', tiles: ['q{quadkey}'], tileSize: 256, maxzoom: nativeZoom });
  const before = view(336.5), after = view(306.5);
  layer.setTerrainSource(() => terrain);
  layer.onAdd({ gpuDevice: device, canvasSize: [viewport.width, viewport.height] } as unknown as LayerContext);
  try {
    await layer.whenReady();
    const previous = computeRasterCoveringTiles(before, viewport.width, viewport.height, 1, nativeZoom + overzoom);
    const current = computeRasterCoveringTiles(after, viewport.width, viewport.height, 1, nativeZoom + overzoom, previous);
    const original = `q${tileQuadkey(parent.z, parent.x, parent.y)}`;
    const children = [0, 1, 2, 3].map(quadrant => original + quadrant);

    /**
     * 对照生产调度返回的无重叠叶集，检查图像尚未加载时是否漏块或额外展开了子几何。
     * @param camera 当前朝向。
     * @param expected 该朝向应当绘制的完整叶集。
     * @returns 绘制的影像绑定快照。
     * @example render(after, current)
     */
    function render(camera: CameraState, expected: readonly TileCoord[]): Map<string, string[]> {
      const { pass, draws } = capture(camera);
      layer.onUpdate(0, camera);
      layer.prepareTerrainFrame?.(pass, camera, performance.now());
      layer.encode(pass, camera);
      expect(draws.size).toBeLessThanOrEqual(drawLimit);
      expect([...draws.keys()].sort()).toEqual(expected.map(key).sort());
      return draws;
    }

    // 等待本地影像微任务排空，地形动画无需等待。原图在旋转前不在请求集。
    layer.onUpdate(0, before);
    await new Promise(resolve => setTimeout(resolve, 0));
    const warm = render(before, previous);
    expect(layer.getTextureForTile(parent.z, parent.x, parent.y)).toBeNull();
    const rotating = render(after, current);
    for (const [i, image] of children.entries()) {
      const child = { z: parent.z + 1, x: parent.x * 2 + i % 2, y: parent.y * 2 + Math.floor(i / 2) };
      expect(warm.get(key(child))?.[0]).toBe(image);
      expect(layer.getTextureForTile(child.z, child.x, child.y)).not.toBeNull();
    }
    expect(destroy).not.toHaveBeenCalled();
    expect.soft(rotating.get(key(parent))).toEqual(children);

    // 目标原图返回后不应继续拼合子图，也不应在旧地表上叠画一份新地表。
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(render(after, current).get(key(parent))?.[0]).toBe(original);
  } finally { layer.onRemove(); }
});
