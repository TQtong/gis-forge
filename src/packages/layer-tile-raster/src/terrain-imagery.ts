import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';

/** 一块地形的四个影像象限，依次为西北、东北、西南、东南。 */
export const QUADRANTS = 4;
/** 低四位是已就绪子图，第五位指示未覆盖象限没有可用祖先。 */
export const NO_ANCESTOR = 1 << QUADRANTS;

/** 只借用影像缓存持有的纹理，不能通过此对象释放资源。 */
export interface TerrainImage {
  /** 当前设备对应的组 2。 */
  readonly group: GPUBindGroup;
  /** 就绪子图和无祖先标志，普通整图为零。 */
  readonly mask: number;
  /** 当前绘制实际用到的子图缓存键，由图层逐帧固定。 */
  readonly keys: readonly string[];
}

/** 用纹理身份核实旧绑定仍指向当前缓存内容。 */
interface Composite extends TerrainImage {
  /** 每个象限的实际纹理，缺测时绑定祖先或供布局校验的占位句柄。 */
  readonly textures: readonly GPUTexture[];
}

/**
 * 地形管线和影像层共享的组 2 布局。保持一块地形一次绘制，避免拆分共边。
 * @returns WebGPU 采样器与四个纹理视图的描述。
 * @example device.createBindGroupLayout({ entries: terrainImageLayout() })
 * @stability internal
 */
export function terrainImageLayout(): GPUBindGroupLayoutEntry[] {
  const entries: GPUBindGroupLayoutEntry[] = [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: {} }];
  for (let i = 1; i <= QUADRANTS; i++) entries.push({ binding: i, visibility: GPUShaderStage.FRAGMENT, texture: {} });
  return entries;
}

/** 同一设备代次中复用已有影像视图，不建立合成纹理、不复制图像。 @stability internal */
export class TerrainImages {
  private readonly device: GPUDevice;
  private readonly sampler: GPUSampler;
  private readonly layout: GPUBindGroupLayout;
  private readonly views = new WeakMap<GPUTexture, GPUTextureView>();
  private readonly singles = new WeakMap<GPUTexture, TerrainImage>();
  private previous = new Map<string, Composite>();
  private current = new Map<string, Composite>();

  /**
   * @param device 图层的设备。
   * @param sampler 与常规影像相同的双线性夹边采样器。
   * @example const images = new TerrainImages(device, sampler)
   */
  constructor(device: GPUDevice, sampler: GPUSampler) {
    this.device = device;
    this.sampler = sampler;
    this.layout = device.createBindGroupLayout({ entries: terrainImageLayout() });
  }

  /**
   * 新一帧只复用上一次可见的组合，避免旋转后长期引用离屏纹理。
   * @returns 无返回值。
   * @example images.begin()
   * @stability internal
   */
  begin(): void {
    const spare = this.previous;
    this.previous = this.current;
    this.current = spare;
    spare.clear();
  }

  /**
   * 从已存在的缓存创建绑定，缺失的象限由着色器按有效位处理。
   * @param textures 按屏幕北向瓦片顺序提供的四张纹理。
   * @returns 与地形管线兼容的绑定。
   * @example this.bind([nw, ne, sw, se])
   */
  private bind(textures: readonly GPUTexture[]): GPUBindGroup {
    try {
      const entries: GPUBindGroupEntry[] = [{ binding: 0, resource: this.sampler }];
      for (let i = 0; i < QUADRANTS; i++) {
        const texture = textures[i];
        let view = this.views.get(texture);
        if (!view) { view = texture.createView(); this.views.set(texture, view); }
        entries.push({ binding: i + 1, resource: view });
      }
      return this.device.createBindGroup({ layout: this.layout, entries });
    } catch (cause) {
      throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_CREATE_FAILED, 'Failed to bind terrain imagery.',
        { reason: String(cause) }, cause instanceof Error ? cause : undefined);
    }
  }

  /**
   * 整图和祖先图仍只采样第一个槽位，其他槽位共用同一视图。
   * @param texture 已就绪的原图或祖先影像。
   * @returns 按 GPU 纹理身份复用的绑定。
   * @example images.single(texture)
   * @stability internal
   */
  single(texture: GPUTexture): TerrainImage {
    let image = this.singles.get(texture);
    if (!image) {
      image = { group: this.bind([texture, texture, texture, texture]), mask: 0, keys: [] };
      this.singles.set(texture, image);
    }
    return image;
  }

  /**
   * 父图排队时就地组合子图和祖先图。同一坐标重新下载后不得复用旧纹理绑定。
   * @param key 父图的规范化缓存键。
   * @param mask 各子图及缺少祖先的标志。
   * @param textures 每个象限实际绑定的纹理。
   * @param keys 需要固定的子图缓存键。
   * @returns 本帧地形使用的影像绑定。
   * @example images.combine(key, mask, textures, keys)
   * @stability internal
   */
  combine(key: string, mask: number, textures: readonly GPUTexture[], keys: readonly string[]): TerrainImage {
    const old = this.current.get(key) ?? this.previous.get(key);
    const image = old && old.mask === mask && textures.every((t, i) => t === old.textures[i])
      ? old : { group: this.bind(textures), textures, mask, keys };
    this.current.set(key, image);
    return image;
  }
}
