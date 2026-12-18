import { terrainBindings, terrainPipeline, TILE_UNIFORM_FLOATS } from './terrain-pipeline.ts';
import type { TerrainLight } from './terrain-light.ts';
import { NO_ANCESTOR, type TerrainImage } from './terrain-imagery.ts';
import type { CameraState } from '../../core/src/types/viewport.ts';
import type { TileCoord } from '../../core/src/types/tile.ts';
import type { TerrainSurfaceSource } from '../../scene/src/terrain-surface.ts';
import { wrapTileColumn } from '../../core/src/geo/perspective-tile-cover.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import { createLayerBufferResources, createLayerShaderServices, type LayerBufferResources, type RenderResourceServices } from '../../runtime/src/index.ts';
import { MESH_BUDGET } from './terrain-mesh-budget.ts';
import { BLEND_CELLS, childHeight, GRID_SIZE as N, parentHeight, PROFILE_FLOATS, TerrainEdges, type TerrainPatch } from './terrain-edge-profiles.ts';

/** 与影像覆盖预算一致，统一地表不绘制子格拼合。 */
export const MAX_SURFACE_TILES = 200;
/** 与栅格默认缓存一样容纳两个满视口及其过渡块。按 65² 个顶点计算最多约 33 MiB 有效顶点数据。 */
const MAX_CACHED_MESHES = 512;
/** 同级和跨级均使用唯一的地表三角网。 */
const SURFACE_INDICES = N * N * 6;
/** 不含裙边的高程样本数。 */
const SAMPLE_COUNT = (N + 1) ** 2;
/** 位置 UV、起始和目标高程各占一个浮点分量。 */
const VERTEX_FLOATS = 4;
/** WebGPU 默认动态 Uniform 起点对齐字节数。 */
const DEFAULT_ALIGNMENT = 256;
/** 已显示几何向新高程过渡的时长，毫秒。 */
const TRANSITION_MS = 250;
/** IEEE 754 单精度尾数显式存储 23 位，比较不同采样路径的分辨率。 */
const F32_EPSILON = 2 ** -23;
/** WGS84 赤道周长，米。墨卡托当地格距还要乘纬度余弦。 */
const EQUATOR_METRES = 2 * Math.PI * 6378137;
/** 默认地表光照方向。 */
const DEFAULT_LIGHT = [-0.5, -0.7, 1] as const;

/** 一个父位置只画一次。四份高程缓冲的所有权仍在网格缓存。 */
interface ChildGrids {
  /** 西北、东北、西南、东南四个子网格。 */
  readonly grids: readonly Mesh[];
  /** 绑定组内的缓冲由本帧借用集合保护。 */
  readonly group: GPUBindGroup;
}

export interface SurfaceTile {
  /** 实际绘制的影像组合，省略时由调用者直接提供兼容的组 2。 */
  terrainImage?: TerrainImage;
  /** 含世界副本偏移的墨卡托显示坐标。 */
  targetCoord: TileCoord;
  /** 由纹理缓存持有的绑定和渐变状态。 */
  entry: {
    /** 尚未加载完成时为 null。 */
    bindGroup: GPUBindGroup | null;
    /** 渐变完成度，范围 [0, 1]。 */
    fadeProgress: number;
  };
  /** 祖先纹理中的 UV 起点。 */
  uvOffset: readonly [number, number];
  /** 祖先纹理中的 UV 跨度。 */
  uvScale: readonly [number, number];
}

/** L1 分配的缓冲区句柄，由借用或独立池统一释放。 */
type SurfaceBuffer = ReturnType<RenderResourceServices['bufferPool']['acquire']>;

interface Mesh {
  /** 原始显示网格的墨卡托层级，供更细瓦片映射采样位置。 */
  readonly level: number;
  /** 缓存的规范化范围，用于判断父网格的过渡目标是否已经失效。 */
  readonly footprint: TileCoord;
  /** 首次被子块借用时创建，生命周期跟随该顶点缓冲。 */
  parentGroup?: GPUBindGroup;
  /** 顶点版本。其他瓦片的数据变化不需要重算共边。 */
  version: number;
  /** 整块没有可用样本时使用同一帧的相机目标面。 */
  empty: boolean;
  /** 上传的网格坐标及两组高程。 */
  vertex: SurfaceBuffer;
  /** 当前目标高程，单位米。 */
  heights: Float32Array;
  /** 动画开始时的可见高程，单位米。 */
  previousHeights: Float32Array;
  /** 最近一次有效的未夸张源高程，米。未命中为 NaN，绝不写入临时插值。 */
  observed: Float32Array;
  /** 缓存目标高程所用的垂直夸张倍数。 */
  exaggeration: number;
  /** 最后采样的数据版本。 */
  revision: number;
  /** 动画开始时间，performance.now 毫秒。 */
  updatedAt: number;
  /** 当前过渡时长，毫秒。子网格接续同一目标时只用父网格的剩余时间。 */
  duration: number;
  /** 最近一次绘制所用的 f32 插值系数，范围 [0, 1]。 */
  drawnProgress: number;
}

/**
 * 按行或列连接已有显示样本。两端缺失时延长最近的有效端点。
 * @param data 复用的米制样本，NaN 标记暂缺。
 * @param start 首样本下标。
 * @param step 行内为 1，列内为网格行宽。
 * @returns 整行或整列无样本时保留 NaN，交由另一方向处理。
 * @example bridgeLine(samples, 0, 1)
 */
function bridgeLine(data: Float32Array, start: number, step: number): void {
  let last = -1;
  for (let i = 0; i <= N; i++) {
    const right = data[start + i * step];
    if (!Number.isFinite(right)) { continue; }
    if (last + 1 < i) {
      // 缺值区间只写一次。已知点（包括零和负高程）永不参与覆盖写。
      const left = last < 0 ? right : data[start + last * step];
      const slope = (right - left) / (i - last);
      for (let k = last + 1; k < i; k++) { data[start + k * step] = left + (k - last) * slope; }
    }
    last = i;
  }
  if (last < 0) { return; }
  for (let k = last + 1; k <= N; k++) { data[start + k * step] = data[start + last * step]; }
}

/**
 * 对缺测点的历史修正量做双向距离变换。每跨一格最多恢复一格水平距离的高差。
 * @param delta 历史高度与本次插值的差，真实命中、无历史的位置均为零。
 * @param step 正向扫描为 1，反向为 -1。
 * @param metres 网格间隔的地面长度，米。
 * @returns 原地限制修正量，保持原有符号，不改变实测高程。
 * @example limitHistory(delta, 1, 58.6)
 */
function limitHistory(delta: Float32Array, step: 1 | -1, metres: number): void {
  const side = N + 1;
  for (let k = 0; k < SAMPLE_COUNT; k++) {
    const i = step === 1 ? k : SAMPLE_COUNT - 1 - k;
    if (delta[i] === 0) { continue; }
    // 异号修正之间也需要过渡。两侧各只允许占半格，避免正负相加形成双倍落差。
    const sign = Math.sign(delta[i]);
    let limit = Infinity;
    if (k % side !== 0) { limit = sign * delta[i - step]; }
    if (k >= side) { limit = Math.min(limit, sign * delta[i - side * step]); }
    const bound = limit < 0 ? metres / 2 : metres + limit;
    delta[i] = sign * Math.min(Math.abs(delta[i]), bound);
  }
}

/**
 * 同一地理位置的多个世界副本共享几何，绘制参数由独立动态偏移指定。
 * @param c 墨卡托显示瓦片。
 * @returns 规范化的网格缓存键。
 * @example meshKey({ z: 4, x: -1, y: 8 }) // '4/15/8'
 */
function meshKey(c: TileCoord): string {
  return `${c.z}/${wrapTileColumn(c.x, 2 ** c.z)}/${c.y}`;
}

/** 统一地表。每个显示位置只有一次绘制，等待高程时复用已有几何或受控祖先回退。 */
export class RasterTerrainSurface {
  private pipeline: GPURenderPipeline | null = null;
  private readonly localShaders: ReturnType<typeof createLayerShaderServices> | null;
  private readonly ready: Promise<void>;
  private readonly sun = new Float32Array(4);
  private uploadedLight?: TerrainLight;
  private readonly tileLayout: GPUBindGroupLayout;
  private readonly index: SurfaceBuffer;
  private readonly tileUniform: SurfaceBuffer;
  private readonly tileGroup: GPUBindGroup;
  private readonly tileStride: number;
  private readonly local: LayerBufferResources | null;
  private readonly services: Pick<LayerBufferResources, 'bufferPool' | 'uploader'>;
  private readonly flat: SurfaceBuffer;
  private readonly vertexData = new Float32Array(SAMPLE_COUNT * VERTEX_FLOATS);
  /** 显示网格的临时高程、原始采样和缺测修正量。上传成功后才发布缓存。 */
  private readonly samples = new Float32Array(SAMPLE_COUNT);
  private readonly observations = new Float32Array(SAMPLE_COUNT);
  private readonly corrections = new Float32Array(SAMPLE_COUNT);
  private readonly uniformData = new Float32Array(TILE_UNIFORM_FLOATS);
  private readonly dynamicOffset = new Uint32Array(1);
  private readonly meshes = new Map<string, Mesh>();
  /** 当前帧临时借用的祖先，按子块规范化键查找，不复制几何。 */
  private readonly inherited = new Map<string, Mesh>();
  /** 前后帧复用四个子网格的只读绑定，离屏后不再持有。 */
  private combined = new Map<string, ChildGrids>();
  private lastCombined = new Map<string, ChildGrids>();
  /** 没有祖先影像的稀疏位置，CPU 查询与片元丢弃共用相同的子图有效位。 */
  private readonly sparseImages = new Map<string, number>();
  /** 借用期间阻止 LRU 归还仍在当前帧绘制和拾取的网格。 */
  private readonly borrowed = new Set<Mesh>();
  /** 统计仍在排队且共同依赖同一父面的不同区域，用后清空。 */
  private readonly parentDemand = new Map<Mesh, number>();
  /** Map 保留入队次序。版本持续变化也不会反复优先更新同一批近景。 */
  private readonly pending = new Map<string, TileCoord>();
  private readonly pinned = new Set<string>();
  /** 本实例已经提交过真实高程网格。移动视口时禁止回退到共享平地。 */
  private committedTerrain = false;
  /** prepareFrame 选出的可绘制影像集合，避免无高程瓦片触发平地绘制。 */
  private readonly preparedTiles: SurfaceTile[] = [];
  /** 上一帧已经使用真实高程的影像集合，目标 DEM 未就绪时继续绘制它。 */
  private readonly lastRenderableTiles: SurfaceTile[] = [];
  /** 上一帧收到的影像覆盖，用于区分同视口缺测与相机移动。 */
  private readonly lastCoverageTiles: SurfaceTile[] = [];
  /** 当前帧已有真实网格的影像子集，用于更新移动期间的旧地形快照。 */
  private readonly frameRenderableTiles: SurfaceTile[] = [];
  /** 当前帧由 TerrainFillMesh 语义覆盖的瓦片键，编码仍与地表一起提交。 */
  private readonly fillTiles = new Set<string>();
  /** 仅中心或缩放变化才算视口移动，旋转允许立即合并影像覆盖。 */
  private lastPositionKey = '';
  /** 相机移动后目标 DEM 未就绪时，持续锁定上一帧真实地形。 */
  private holdingPreviousCoverage = false;
  private source: TerrainSurfaceSource | null = null;
  /** 同一套边界约束供顶点着色、拾取及相机使用。 */
  private readonly edges = new TerrainEdges(MAX_SURFACE_TILES);
  private maxVisibleZoom = 0;
  /** 当帧地表已定格的绘制通道，在首次编码或换源时失效。 */
  private preparedPass: GPURenderPassEncoder | null = null;
  private animating = false;
  private destroyed = false;

  private readonly device: GPUDevice;
  /**
   * 创建共享索引、平地几何和按绘制位置分区的 Uniform。
   * @param device 当前设备。
   * @param _layouts 保留独立构造签名，缓存现在按同构描述创建显式绑定布局。
   * @param services 若宿主提供共享服务则借用，独立使用时创建私有 L1 池。
   * @param format 当前颜色附件格式
   * @example new RasterTerrainSurface(device, layouts, context.renderServices)
   * @stability internal
   */
  constructor(device: GPUDevice, _layouts: GPUBindGroupLayout[], services?: RenderResourceServices,
    format = navigator.gpu.getPreferredCanvasFormat()) {
    this.device = device;
    this.tileLayout = device.createBindGroupLayout({ entries: terrainBindings() });
    this.localShaders = services ? null : createLayerShaderServices(device);
    const indices: number[] = [];
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const a = y * (N + 1) + x, b = a + 1, c = a + N + 1, d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
    const data = new Uint16Array(indices);
    // 只写一次全覆盖的零高程网格。等待分批采样的所有瓦片直接借用该缓冲。
    for (let y = 0; y <= N; y++) for (let x = 0; x <= N; x++) {
      const offset = (y * (N + 1) + x) * VERTEX_FLOATS;
      this.vertexData[offset] = x / N;
      this.vertexData[offset + 1] = y / N;
    }
    if (services) {
      this.services = services;
      this.local = null;
    } else {
      this.local = createLayerBufferResources(device);
      this.services = this.local;
    }
    const { bufferPool } = this.services;
    const alignment = device.limits?.minUniformBufferOffsetAlignment ?? DEFAULT_ALIGNMENT;
    const bindingSize = this.uniformData.byteLength + PROFILE_FLOATS * Float32Array.BYTES_PER_ELEMENT;
    this.tileStride = Math.ceil(bindingSize / alignment) * alignment;

    // 创建中途失败也须归还已借用的句柄，不销毁宿主的池。
    const acquired: SurfaceBuffer[] = [];
    try {
      this.index = bufferPool.acquire(data.byteLength, GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST, 'terrain:indices');
      acquired.push(this.index);
      device.queue.writeBuffer(this.index.buffer, 0, data);
      this.flat = bufferPool.acquire(this.vertexData.byteLength,
        GPUBufferUsage.VERTEX | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, 'terrain:flat');
      acquired.push(this.flat);
      device.queue.writeBuffer(this.flat.buffer, 0, this.vertexData);
      // 独立尾段共享同一缓冲句柄和对齐规则，更新颜色不重建瓦片、绑定组或几何。
      const sunOffset = this.tileStride * MAX_SURFACE_TILES;
      this.tileUniform = bufferPool.acquire(sunOffset + this.sun.byteLength, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'terrain:tiles');
      acquired.push(this.tileUniform);
      this.tileGroup = this.bindGrid(this.flat);
      // 资源完整后才启动编译，防止构造失败时留下未被监听的任务。
      const result = terrainPipeline(services ?? this.localShaders!, device, format);
      if (result instanceof Promise) {
        this.ready = result.then(pipeline => {
          if (!this.destroyed) this.pipeline = pipeline;
        }, (cause: unknown) => {
          if (this.destroyed) return;
          this.destroy();
          throw cause;
        });
      } else {
        this.pipeline = result;
        this.ready = Promise.resolve();
      }
    } catch (cause) {
      for (const handle of acquired) { bufferPool.release(handle); }
      this.localShaders?.pipelineCache.clear();
      this.local?.dispose();
      throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_CREATE_FAILED, 'Failed to initialize terrain buffers.',
        { reason: String(cause) }, cause instanceof Error ? cause : undefined);
    }
  }

  /**
   * 共用动态参数和光照，子块直接从已上传的祖先顶点读取两组高度。
   * @param grid L1 管理的网格，普通绘制使用共享平地满足静态绑定布局。
   * @param children 合并时使用四个已上传的子缓冲，首个复用祖先槽位。
   * @returns 可由所有借用此网格的子块共享的绑定组。
   * @example this.bindGrid(mesh.vertex)
   */
  private bindGrid(grid: SurfaceBuffer, children?: readonly Mesh[]): GPUBindGroup {
    const size = this.uniformData.byteLength + PROFILE_FLOATS * Float32Array.BYTES_PER_ELEMENT;
    try {
      return this.device.createBindGroup({ layout: this.tileLayout, entries: [
        { binding: 0, resource: { buffer: this.tileUniform.buffer, size } },
        { binding: 1, resource: { buffer: this.tileUniform.buffer, offset: this.tileStride * MAX_SURFACE_TILES, size: this.sun.byteLength } },
        { binding: 2, resource: { buffer: grid.buffer, size: this.vertexData.byteLength } },
        { binding: 3, resource: { buffer: (children?.[1].vertex ?? grid).buffer, size: this.vertexData.byteLength } },
        { binding: 4, resource: { buffer: (children?.[2].vertex ?? grid).buffer, size: this.vertexData.byteLength } },
        { binding: 5, resource: { buffer: (children?.[3].vertex ?? grid).buffer, size: this.vertexData.byteLength } },
      ] });
    } catch (cause) {
      throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_CREATE_FAILED, 'Failed to bind cached terrain grid.',
        { reason: String(cause) }, cause instanceof Error ? cause : undefined);
    }
  }

  /**
   * 查找完整的下一级几何，校验对象身份以排除同名键已被释放并重新下载的情况。
   * @param c 允许跨日期线的显示坐标。
   * @param old 上一帧的组合，命中时复用数组。
   * @returns 可覆盖完整父格的缓存，缺任一子网格时继续查找完整祖先。
   * @example this.cachedChildren(c)
   */
  private cachedChildren(c: TileCoord, old?: ChildGrids): readonly Mesh[] | undefined {
    if (this.meshes.size < 4) return undefined;
    const z = c.z + 1, x = wrapTileColumn(c.x * 2, 2 ** z), y = c.y * 2;
    const nw = this.meshes.get(`${z}/${x}/${y}`);
    if (!nw || nw.empty) return undefined;
    const ne = this.meshes.get(`${z}/${x + 1}/${y}`);
    const sw = this.meshes.get(`${z}/${x}/${y + 1}`);
    const se = this.meshes.get(`${z}/${x + 1}/${y + 1}`);
    if (!ne || !sw || !se || ne.empty || sw.empty || se.empty) return undefined;

    const grids = old?.grids;
    return grids && grids[0] === nw && grids[1] === ne && grids[2] === sw && grids[3] === se ? grids : [nw, ne, sw, se];
  }

  /**
   * 合并时直接引用四张细网格，不另行采样或上传，不占新建额度，不增加绘制次数。
   * @param key 规范化的父位置键。
   * @param c 允许跨日期线的显示坐标。
   * @param source 本帧的高程源。
   * @param now 帧时间，毫秒。
   * @returns 本帧可用的组合，没有完整覆盖则返回 undefined。
   * @example this.borrowChildren(key, c, source, now)
   */
  private borrowChildren(key: string, c: TileCoord, source: TerrainSurfaceSource, now: number): ChildGrids | undefined {
    const existing = this.combined.get(key);
    if (existing) return existing;
    const old = this.lastCombined.get(key);
    const grids = this.cachedChildren(c, old);
    if (!grids) return undefined;
    const entry = old?.grids === grids ? old : { grids, group: this.bindGrid(grids[0].vertex, grids) };
    for (const child of entry.grids) {
      if (this.advanceParent(child, source, now)) this.animating = true;
      this.borrowed.add(child);
    }
    this.combined.set(key, entry);
    return entry;
  }

  /**
   * 只有相同版本且原始观测完整时才允许降采样。保留未夸张的原始观测，
   * 避免将缺测补值当作真实 DEM。失败时调用者会完整重写两张暂存表。
   * @param children 覆盖当前位置的四个细网格。
   * @param source 本帧高程源。
   * @param now 帧时间，毫秒。
   * @returns 命中时返回原过渡的剩余毫秒数，未命中返回 undefined。
   * @example this.copyChildSamples(children, source, now)
   */
  private copyChildSamples(children: readonly Mesh[], source: TerrainSurfaceSource, now: number): number | undefined {
    let remaining = 0;
    for (const child of children) {
      this.advanceParent(child, source, now);
      if (child.revision !== source.revision || child.exaggeration !== source.exaggeration) return undefined;
      remaining = Math.max(remaining, child.duration * (1 - child.drawnProgress));
    }
    // 瓦片在墨卡托空间中精确二分，父格每一点都与细格偶数顶点重合，无投影近似。
    for (let y = 0; y <= N; y++) {
      const south = Number(y * 2 >= N), row = (y * 2 - south * N) * (N + 1);
      for (let x = 0; x <= N; x++) {
        const east = Number(x * 2 >= N), index = row + x * 2 - east * N;
        const child = children[south * 2 + east];
        if (!Number.isFinite(child.observed[index])) return undefined;
        const target = y * (N + 1) + x;
        this.observations[target] = child.observed[index];
        this.samples[target] = child.heights[index];
      }
    }
    return remaining;
  }

  /**
   * 向上查找同一数据源中分辨率最高的非空网格，不触发高程请求。
   * @param c 需要覆盖的连续世界坐标。
   * @param displayed 只查找上一帧相同世界副本真正绘制过的祖先，避免从其他副本引入动画。
   * @returns 借用的几何。冷启动、换源或缓存未命中时返回 undefined。
   * @example this.ancestorOf(coord)
   */
  private ancestorOf(c: TileCoord, displayed = false): Mesh | undefined {
    let x = c.x, y = c.y;
    for (let z = c.z - 1; z >= 0; z--) {
      x = Math.floor(x / 2);
      y = Math.floor(y / 2);
      if (displayed && !this.edges.visible.has(`${z}/${x}/${y}`)) { continue; }
      const key = `${z}/${wrapTileColumn(x, 2 ** z)}/${y}`;
      const ancestor = this.meshes.get(key);
      if (ancestor && !ancestor.empty) { return ancestor; }
      if (displayed) { return this.inherited.get(key); }
    }
    return undefined;
  }

  /**
   * 子块取得自有几何之前，按父网格原来的时钟推进。当地数据已更新时，
   * 暂留在最后显示的高度，避免在排队期间往已失效的目标移动。
   * @param mesh 可用的父网格。
   * @param source 当前高程源。
   * @param now 共用的帧时间，毫秒。
   * @returns 目标仍有效且可接续原时钟时为真。
   * @example this.advanceParent(parent, source, now)
   */
  private advanceParent(mesh: Mesh, source: TerrainSurfaceSource, now: number): boolean {
    if (mesh.drawnProgress === 1) { return false; }
    if (mesh.revision !== source.revision) {
      if (source.affectsTileSince?.(mesh.footprint, mesh.revision) !== false) {
        // 仅扣除确实停留在旧面上的时间。若下一次采样确认目标未变，仍能推进下一帧。
        mesh.updatedAt = now - mesh.duration * mesh.drawnProgress;
        return false;
      }
      mesh.revision = source.revision;
    }
    mesh.drawnProgress = Math.fround(Math.max(0, Math.min(1, (now - mesh.updatedAt) / mesh.duration)));
    return mesh.drawnProgress < 1;
  }

  /**
   * 在预算内为一个位置生成完整的 64 × 64 网格，未变化时沿用原版本动画。
   * @param coord 连续世界显示坐标。
   * @param source 当前高程源。
   * @param mesh 该地理位置的已有网格。
   * @param fromFlat 正在显示的临时基准高度，米。没有旧网格时为 undefined。
   * @param now 本帧单调时间，毫秒。
   * @param ancestor 跨级放大时，细节从已缓存的父级三角网接续。
   * @param children 合并排队时上一帧真正显示的四个子网格。
   * @returns 新建或复用的网格。
   * @example this.updateMesh(coord, source, mesh, undefined, performance.now())
   */
  private updateMesh(coord: TileCoord, source: TerrainSurfaceSource, mesh: Mesh | undefined,
    fromFlat: number | undefined, now: number, ancestor?: Mesh, children?: readonly Mesh[]): Mesh {
    const count = 2 ** coord.z;
    const sourceX = wrapTileColumn(coord.x, count);
    const data = this.vertexData;
    const transition = mesh?.drawnProgress ?? 1;
    const scale = mesh && mesh.exaggeration > 0 ? source.exaggeration / mesh.exaggeration : 1;
    const remaining = children ? this.copyChildSamples(children, source, now) : undefined;
    let valid = remaining === undefined ? 0 : SAMPLE_COUNT;
    for (let y = 0; remaining === undefined && y <= N; y++) {
      // 同一行纬度相同，避免 64 次重复的反墨卡托换算。
      const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (coord.y + y / N) / count))) * 180 / Math.PI;
      for (let x = 0; x <= N; x++) {
        const i = y * (N + 1) + x;
        const lng = sourceX === count - 1 && x === N ? -180 : (sourceX + x / N) / count * 360 - 180;
        const value = source.sampleElevation(lng, lat, 'surface');
        const sample = value == null ? NaN : Math.fround(value * source.exaggeration);
        // 先只用当前源重建。历史值不能充当本次命中，否则一个空洞会留下永久的断面。
        const hit = Number.isFinite(sample);
        this.samples[i] = hit ? sample : NaN;
        this.observations[i] = hit ? value! : mesh?.observed[i] ?? NaN;
        if (hit) { valid++; }
      }
    }
    const empty = valid === 0 && (!mesh || mesh.empty);
    if (valid === 0) {
      // 整块丢失时没有任何新证据，保持最后一张无裂缝的目标面，允许改变夸张倍数。
      if (!mesh || empty) { this.samples.fill(0); }
      else for (let i = 0; i < SAMPLE_COUNT; i++) { this.samples[i] = mesh.heights[i] * scale; }
    } else if (valid < SAMPLE_COUNT) {
      const delta = this.corrections;
      for (let i = 0; i < SAMPLE_COUNT; i++) {
        delta[i] = Number.isNaN(this.samples[i]) ? this.observations[i] * source.exaggeration : NaN;
      }
      // 只补显示网格，不向原始量化三角网写回。整行缺失时纵向连接有数据的行。
      for (let i = 0; i <= N; i++) { bridgeLine(this.samples, i * (N + 1), 1); }
      for (let i = 0; i <= N; i++) { bridgeLine(this.samples, i, N + 1); }
      if (mesh && !mesh.empty) {
        // 只有在现有过渡带内能接回的历史细节才可用。差异超过带宽时退回当次空间插值。
        const metres = EQUATOR_METRES / (count * N * Math.cosh(Math.PI * (1 - 2 * (coord.y + 0.5) / count)));
        const span = metres * BLEND_CELLS;
        for (let i = 0; i < SAMPLE_COUNT; i++) {
          const difference = Number.isFinite(delta[i]) ? delta[i] - this.samples[i] : 0;
          delta[i] = Math.sign(difference) * Math.max(0, Math.min(Math.abs(difference), span - Math.abs(difference)));
        }
        limitHistory(delta, 1, metres);
        limitHistory(delta, -1, metres);
        for (let i = 0; i < SAMPLE_COUNT; i++) { this.samples[i] += delta[i]; }
      }
    }
    let changed = !mesh;
    const factor = ancestor ? 2 ** (coord.z - ancestor.level) : 1;
    const x0 = (sourceX % factor) * N, y0 = (coord.y % factor) * N;
    let sameTarget = ancestor ? this.advanceParent(ancestor, source, now) : false;
    let morph = false;
    for (let i = 0; i < SAMPLE_COUNT; i++) {
      const elevation = this.samples[i];
      changed ||= elevation !== mesh?.heights[i];
      // 过渡中收到新版本，从屏幕上的插值高度接续。待采样区也沿用最后显示的基准面。
      let previous: number;
      if (children) {
        previous = childHeight(children, i);
      } else if (ancestor) {
        const x = (x0 + i % (N + 1)) / factor, y = (y0 + Math.floor(i / (N + 1))) / factor;
        const target = parentHeight(ancestor.heights, x, y), t = ancestor.drawnProgress;
        previous = t === 1 ? target : Math.fround(parentHeight(ancestor.previousHeights, x, y) * (1 - t) + target * t);
        // 平面在不同子格上独立取样可能相差一个 f32 舍入单位。真实细节变化保留完整过渡时间。
        sameTarget &&= Math.abs(target - elevation) <= Math.max(1, Math.abs(elevation)) * F32_EPSILON;
      } else {
        previous = fromFlat ?? (mesh ? mesh.previousHeights[i] * (1 - transition) + mesh.heights[i] * transition : elevation);
      }
      morph ||= previous !== elevation;
      data[i * VERTEX_FLOATS + 2] = previous;
      data[i * VERTEX_FLOATS + 3] = elevation;
    }
    if (mesh && !changed && mesh.empty === empty) {
      mesh.observed.set(this.observations);
      mesh.exaggeration = source.exaggeration;
      mesh.revision = source.revision;
      return mesh;
    }
    // 顶点写入完成才发布新版本，失败时旧几何与查询样本保持一致。
    const { bufferPool } = this.services;
    const vertex = mesh?.vertex ?? bufferPool.acquire(data.byteLength,
      GPUBufferUsage.VERTEX | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, 'terrain:mesh');
    try {
      this.device.queue.writeBuffer(vertex.buffer, 0, data);
    } catch (cause) {
      if (!mesh) { bufferPool.release(vertex); }
      throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_CREATE_FAILED, 'Failed to upload terrain grid.',
        { coord, reason: String(cause) }, cause instanceof Error ? cause : undefined);
    }
    // 上一显示面、目标面和源观测各自独立，后续更新原地复用。
    mesh ??= {
      vertex, level: coord.z, footprint: { x: sourceX, y: coord.y, z: coord.z },
      version: 0, empty: false, heights: new Float32Array(SAMPLE_COUNT), previousHeights: new Float32Array(SAMPLE_COUNT),
      observed: new Float32Array(SAMPLE_COUNT), exaggeration: source.exaggeration,
      revision: source.revision, updatedAt: now, duration: TRANSITION_MS, drawnProgress: 0,
    };
    mesh.observed.set(this.observations);
    mesh.version++;
    mesh.empty = empty;
    mesh.exaggeration = source.exaggeration;
    for (let i = 0; i < SAMPLE_COUNT; i++) {
      mesh.previousHeights[i] = data[i * VERTEX_FLOATS + 2];
      mesh.heights[i] = data[i * VERTEX_FLOATS + 3];
    }
    mesh.revision = source.revision;
    mesh.duration = sameTarget && ancestor ? ancestor.duration * (1 - ancestor.drawnProgress) : TRANSITION_MS;
    if (remaining !== undefined && remaining > 0) mesh.duration = remaining;
    mesh.updatedAt = morph ? now : now - TRANSITION_MS;
    mesh.drawnProgress = morph ? 0 : 1;
    return mesh;
  }

  /**
   * 转回旧层级时，只在上一帧有完整、更新的显示面时淘汰过期离屏网格。
   * 同级仍在显示的网格和借用中的缓冲必须保留，待其自身的过渡逻辑处理。
   * @param key 当前请求位置的规范键。
   * @param c 显示坐标。
   * @param mesh 版本落后的缓存。
   * @returns 是否可以让父面或四子面安全接管这个位置。
   * @example this.superseded(key, c, mesh)
   */
  private superseded(key: string, c: TileCoord, mesh: Mesh): boolean {
    if (this.edges.canonical.has(key) || this.borrowed.has(mesh)) return false;
    const parent = this.ancestorOf(c, true);
    if (parent) return parent.revision > mesh.revision;
    // 只看缓存中的版本会误判离屏或只加载一半的子网格，须逐块核对实际显示面。
    const grids = this.cachedChildren(c);
    if (!grids) return false;
    for (const child of grids) {
      if (child.revision <= mesh.revision || this.edges.canonical.get(meshKey(child.footprint))?.mesh !== child) return false;
    }
    return true;
  }

  /**
   * 按当前可见集合更新队列，多图层地图先统一上报再分配。
   * @param tiles 已解析影像纹理的可见集合。
   * @param source 当前高程源，null 表示全局平地。
   * @returns 去除重复世界副本后的网格需求量。
   * @example const count = surface.prepare(tiles, source)
   * @stability internal
   */
  prepare(tiles: readonly SurfaceTile[], source: TerrainSurfaceSource | null): number {
    if (this.destroyed) { return 0; }
    if (this.source !== source) {
      this.clearMeshes();
      this.source = source;
    }
    this.pinned.clear();
    for (const tile of tiles) {
      if (!tile.entry.bindGroup) { continue; }
      const c = tile.targetCoord, key = meshKey(c);
      if (this.pinned.has(key)) { continue; }
      this.pinned.add(key);
      if (!source) { continue; }
      const mesh = this.meshes.get(key);
      // 局部更新只让相交网格消耗预算。未命中变化的网格保留 GPU 句柄和当前动画进度。
      if (mesh && mesh.revision !== source.revision && source.affectsTileSince?.(c, mesh.revision) === false) {
        mesh.revision = source.revision;
      }
      if (!mesh || mesh.revision !== source.revision) {
        // 在分配预算前处理，保证本帧能接管和仍需排队两条路径都使用更新的面。
        if (mesh && this.superseded(key, c, mesh)) {
          this.meshes.delete(key);
          this.services.bufferPool.release(mesh.vertex);
        }
        this.pending.set(key, c);
      } else { this.pending.delete(key); }
    }
    // 移动后丢弃已离屏的请求，避免旧视口占用新视口的计算额度。
    for (const key of this.pending.keys()) {
      if (!this.pinned.has(key)) { this.pending.delete(key); }
    }
    return this.pending.size;
  }

  /**
   * 判断当前影像覆盖是否与上一帧相同。
   * @param tiles 当前影像覆盖。
   * @returns 坐标集合和顺序均未改变时为 true。
   * @example surface.sameCoverage(tiles)
   * @stability internal
   */
  private sameCoverage(tiles: readonly SurfaceTile[]): boolean {
    if (tiles.length !== this.lastCoverageTiles.length) { return false; }
    for (let i = 0; i < tiles.length; i++) {
      const a = tiles[i].targetCoord, b = this.lastCoverageTiles[i].targetCoord;
      if (a.z !== b.z || a.x !== b.x || a.y !== b.y) { return false; }
    }
    return this.lastCoverageTiles.length > 0;
  }

  /**
   * 同一片近景连续细分时，新键可能反复排到队尾。优先修正仍在被多个排队子块
   * 共同使用的过期父网格，不挤占只剩一个额度时的正常队列。
   * @param source 与当前影像层关联的高程源。
   * @param now 共用的帧时间，毫秒。
   * @returns 实际消耗的网格额度，零或一。
   * @example budget -= this.refreshSharedParent(source, now)
   */
  private refreshSharedParent(source: TerrainSurfaceSource, now: number): number {
    let selected: Mesh | undefined, most = 1;
    try {
      for (const [key, parent] of this.inherited) {
        if (!this.pending.has(key) || parent.revision === source.revision) { continue; }
        const count = (this.parentDemand.get(parent) ?? 0) + 1;
        this.parentDemand.set(parent, count);
        if (count <= most) { continue; }
        // 只重新采样受变化影响的区域。独立世界副本使用同一键，不能重复计票。
        if (source.affectsTileSince?.(parent.footprint, parent.revision) === false) {
          parent.revision = source.revision;
          continue;
        }
        selected = parent;
        most = count;
      }
    } finally {
      this.parentDemand.clear();
    }
    if (!selected) { return 0; }
    // 原地写回，所有借用者继续指向同一个缓冲。重采样目标未变时沿用原有时钟。
    this.updateMesh(selected.footprint, source, selected, undefined, now);
    return 1;
  }

  /**
   * 共享父面至多用一个额度，其余按先入先出处理，超出额度的工作保留至后续帧。
   * @param budget 分配给本层的本帧网格数。
   * @param now 单调时间，毫秒。
   * @param base 本帧所有尚未命中高程的区域共享的相机目标面，米。
   * @returns 更新已生成的网格缓存。
   * @example this.refresh(3, performance.now(), 0)
   */
  private refresh(budget: number, now: number, base: number): void {
    const source = this.source;
    if (!source) { return; }
    if (budget > 1 && this.pending.size > budget && this.inherited.size > 1) {
      budget -= this.refreshSharedParent(source, now);
    }
    for (const [key, coord] of this.pending) {
      if (!(budget > 0)) { break; }
      const previous = this.edges.canonical.get(key);
      const cached = this.meshes.get(key);
      // 相机目标点首次收到 DEM 时，先前整块缺测和仍排队的影像同时跟随目标面。
      // 从旧的海平面单独抬升已采样的六块，会在高 zoom 下再次形成近乎垂直的坡。
      const start = cached?.empty || (previous && !previous.mesh) ? base : undefined;
      // 只在屏幕上已有粗网格时从它接续。首帧直接绘制已就绪的最高精度。
      const ancestor = !cached || cached.empty ? this.inherited.get(key) ?? this.ancestorOf(coord, true) : undefined;
      // 直接获得额度和上一帧排队的父格均能复用子格。可见祖先的过渡优先于离屏子格。
      const children = this.combined.get(key)?.grids ?? (!cached && !ancestor ? this.cachedChildren(coord) : undefined);
      const mesh = this.updateMesh(coord, source, cached, start, now, ancestor, children);
      this.meshes.set(key, mesh);
      this.pending.delete(key);
      budget--;
    }
  }

  /** 当前视口是否仍有几何排队或高度过渡。 @stability internal */
  get needsRedraw(): boolean { return !this.destroyed && (!this.pipeline || this.pending.size > 0 || this.animating); }

  /**
   * 等待当前设备上的地形管线可用。
   * @returns 编译出错时拒绝，已卸载的旧代次不会复活
   * @example await surface.whenReady()
   * @stability internal
   */
  whenReady(): Promise<void> { return this.ready; }

  /**
   * 按同一帧时刻推进网格并求解边界。预设可在计算最终相机之前调用，后续编码不再推进。
   * @param pass 当前帧绘制通道。
   * @param camera 用于安排覆盖范围的相机。
   * @param tiles 已有影像绑定的显示集合。
   * @param source 当前高程源。
   * @param grant 多图层地图分配的额度。
   * @param now 帧时刻，毫秒。
   * @returns 已准备可查询地表时返回 true。
   * @example surface.prepareFrame(pass, camera, tiles, source, grant, now)
   * @stability internal
   */
  prepareFrame(pass: GPURenderPassEncoder, camera: CameraState, tiles: readonly SurfaceTile[],
    source: TerrainSurfaceSource | null, grant: number | undefined, now: number): boolean {
    if (this.destroyed || !this.pipeline) { return false; }
    if (tiles.length > MAX_SURFACE_TILES) {
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_LAYER_SPEC, 'Terrain draw count exceeds the cover budget.', { count: tiles.length });
    }
    // 共享模式已在 UPDATE 阶段登记完整需求，独立调用仍支持直接编码。
    if (grant === undefined || this.source !== source) { this.prepare(tiles, source); }
    const base = source && Number.isFinite(camera.targetElevation) ? Math.fround(camera.targetElevation!) : 0;
    this.refresh(Math.min(MESH_BUDGET, Math.floor(grant ?? MESH_BUDGET)), now, base);
    this.maxVisibleZoom = 0;
    this.animating = false;
    this.inherited.clear();
    this.borrowed.clear();
    this.sparseImages.clear();
    const coverageChanged = !this.sameCoverage(tiles);
    const positionKey = `${camera.center[0]},${camera.center[1]},${camera.zoom}`;
    const positionChanged = this.lastPositionKey !== '' && this.lastPositionKey !== positionKey;
    this.preparedTiles.length = 0;
    this.frameRenderableTiles.length = 0;
    this.fillTiles.clear();
    let hasRealMesh = false;
    let hasMissingMesh = false;
    const spare = this.lastCombined;
    this.lastCombined = this.combined;
    this.combined = spare;
    spare.clear();
    // 保留子块自己的影像与 UV，只借用祖先的高度。高程源存在时不把影像降级到平面。
    for (const tile of tiles) {
      if (!tile.entry.bindGroup) { continue; }
      const c = tile.targetCoord, key = `${c.z}/${c.x}/${c.y}`;
      const canonical = meshKey(c);
      this.fillTiles.delete(canonical);
      const mask = tile.terrainImage?.mask ?? 0;
      if (mask & NO_ANCESTOR) this.sparseImages.set(canonical, mask);
      const mesh = this.meshes.get(canonical);
      this.maxVisibleZoom = Math.max(this.maxVisibleZoom, c.z);
      if (mesh && !mesh.empty) {
        hasRealMesh = true;
        mesh.drawnProgress = Math.fround(Math.max(0, Math.min(1, (now - mesh.updatedAt) / mesh.duration)));
        this.animating ||= mesh.drawnProgress < 1;
        this.edges.add(key, c, mesh, mesh.version, 0);
        this.preparedTiles.push(tile);
        this.frameRenderableTiles.push(tile);
      } else {
        const children = source && this.borrowChildren(canonical, c, source, now);
        if (children) {
          hasRealMesh = true;
          this.edges.add(key, c, undefined, 0, 0, children.grids);
          this.preparedTiles.push(tile);
          this.frameRenderableTiles.push(tile);
          continue;
        }
        const parent = source ? this.ancestorOf(c) : undefined;
        if (parent && source) {
          hasRealMesh = true;
          // 借用仍在过渡的祖先也需要后续帧。已失效的父目标由排队子块接替。
          if (this.advanceParent(parent, source, now)) { this.animating = true; }
          this.inherited.set(canonical, parent);
          this.borrowed.add(parent);
          this.edges.add(key, c, parent, parent.version, 0);
          this.preparedTiles.push(tile);
          this.frameRenderableTiles.push(tile);
        } else if (source === null) {
          // 无高程源时这是普通栅格图层的合法平面路径。
          this.edges.add(key, c, undefined, 0, base);
          this.preparedTiles.push(tile);
        } else if (!this.committedTerrain || (!positionChanged && !this.holdingPreviousCoverage)) {
          // 冷启动按 Cesium TerrainFillMesh 语义生成受控填充面。它与影像
          // 绑定在同一个地表 draw 中，边界由 TerrainEdges 继续求解，不能
          // 走独立 raster pass，也不能让缺测瓦片产生渲染空洞。
          this.fillTiles.add(canonical);
          this.edges.add(key, c, undefined, 0, base);
          this.preparedTiles.push(tile);
          this.frameRenderableTiles.push(tile);
        } else {
          // 已有完整真实地形后，移动目标等待自身或祖先网格，
          // 由上一覆盖原子接管，避免新影像先绘制到填充面。
          hasMissingMesh = true;
        }
      }
    }
    if (source && !hasRealMesh && !this.committedTerrain) {
      // 首帧没有任何真实 DEM 时没有可供 TerrainFillMesh 传播的高度，保持
      // 影像不可见，避免共享零高程网格再次形成“先平后立体”。
      this.preparedTiles.length = 0;
      this.frameRenderableTiles.length = 0;
      this.inherited.clear();
      this.borrowed.clear();
      this.fillTiles.clear();
      hasMissingMesh = true;
    }
    // 目标影像可能已经到达，而目标 DEM 仍在队列中。此时保留上一帧完整地形，
    // 让新覆盖继续留在 pending 队列，避免 surface 退回共享零高程网格。
    this.holdingPreviousCoverage ||= positionChanged && coverageChanged && this.committedTerrain;
    if (this.holdingPreviousCoverage && !hasMissingMesh) {
      this.holdingPreviousCoverage = false;
    }
    if (this.holdingPreviousCoverage && hasMissingMesh && this.lastRenderableTiles.length > 0) {
      this.preparedTiles.length = 0;
      this.edges.clear();
      this.inherited.clear();
      this.borrowed.clear();
      this.sparseImages.clear();
      this.maxVisibleZoom = 0;
      for (const tile of this.lastRenderableTiles) {
        if (!tile.entry.bindGroup) { continue; }
        const c = tile.targetCoord, key = `${c.z}/${c.x}/${c.y}`;
        const canonical = meshKey(c);
        const mesh = this.meshes.get(canonical);
        if (!mesh || mesh.empty) { continue; }
        this.maxVisibleZoom = Math.max(this.maxVisibleZoom, c.z);
        mesh.drawnProgress = Math.fround(Math.max(0, Math.min(1, (now - mesh.updatedAt) / mesh.duration)));
        this.animating ||= mesh.drawnProgress < 1;
        this.edges.add(key, c, mesh, mesh.version, 0);
        this.preparedTiles.push(tile);
        this.pinned.add(canonical);
      }
    } else if (!this.holdingPreviousCoverage && hasRealMesh && !hasMissingMesh) {
      this.lastRenderableTiles.length = 0;
      this.lastRenderableTiles.push(...this.frameRenderableTiles);
    }
    this.lastCoverageTiles.length = 0;
    this.lastCoverageTiles.push(...tiles);
    this.lastPositionKey = positionKey;
    this.committedTerrain ||= hasRealMesh;
    this.lastCombined.clear();
    this.edges.solve();
    this.preparedPass = pass;
    return true;
  }

  /**
   * 将本帧地表编码到现有场景通道。
   * @param pass 场景绘制通道。
   * @param camera 相机快照。
   * @param tiles 当前可见的影像瓦片。
   * @param source 可选的高程源。
   * @param cameraGroup 相机绑定。
   * @param styleGroup 栅格样式绑定。
   * @param opacity 图层不透明度，范围 [0, 1]。
   * @param grant 宿主已登记需求时的配额，未指定时单独管理。
   * @param globalLight 已校验的地图光照，未指定时保留源山影。
   * @returns 无返回值，更新当前可见网格的查询索引。
   * @example surface.encode(pass, camera, tiles, source, cameraGroup, styleGroup, 1)
   * @stability internal
   */
  encode(pass: GPURenderPassEncoder, camera: CameraState, tiles: readonly SurfaceTile[], source: TerrainSurfaceSource | null,
    cameraGroup: GPUBindGroup, styleGroup: GPUBindGroup, opacity: number, grant?: number, globalLight?: TerrainLight): void {
    if (this.destroyed || !this.pipeline) { return; }
    // 独立图层未经过预设的准备阶段，仍可直接编码。通道只消费一次，避免多帧复用旧进度。
    if (this.preparedPass !== pass || this.source !== source) {
      this.prepareFrame(pass, camera, tiles, source, grant, performance.now());
    }
    this.preparedPass = null;
    const world = 512 * 2 ** camera.zoom;
    const cx = (camera.center[0] + 180) / 360 * world;
    const cy = (1 - Math.asinh(Math.tan(camera.center[1] * Math.PI / 180)) / Math.PI) / 2 * world;
    const ppm = world / (EQUATOR_METRES * Math.cos(camera.center[1] * Math.PI / 180));
    const parameters = this.uniformData;
    parameters[11] = globalLight ? 1 : 0;
    if (globalLight) {
      // 世界坐标为东、南、上。屏幕正北随相机方位顺时针旋转。
      const angle = globalLight.azimuth + (globalLight.viewport ? camera.bearing : 0);
      parameters[12] = Math.sin(angle) * globalLight.horizontal;
      parameters[13] = -Math.cos(angle) * globalLight.horizontal;
      parameters[14] = globalLight.up;
      if (globalLight !== this.uploadedLight) {
        this.sun.set(globalLight.colorIntensity);
        try {
          this.services.uploader.writeUniform(this.tileUniform, this.sun, this.tileStride * MAX_SURFACE_TILES);
          this.uploadedLight = globalLight;
        } catch (cause) {
          // 在写入成功前保留旧标记，下一帧仍会重试这份光照。
          throw new GeoForgeError(GeoForgeErrorCode.SUBMISSION_FAILED, 'Failed to upload terrain light.',
            { reason: String(cause) }, cause instanceof Error ? cause : undefined);
        }
      }
    } else {
      const direction = source?.lightDirection ?? DEFAULT_LIGHT;
      const norm = Math.hypot(...direction);
      parameters.set(norm > 0 && Number.isFinite(norm) ? direction : DEFAULT_LIGHT, 12);
    }
    pass.setPipeline(this.pipeline); pass.setBindGroup(0, cameraGroup); pass.setBindGroup(1, styleGroup); pass.setIndexBuffer(this.index.buffer, 'uint16');
    let offset = 0;
    const renderTiles = this.preparedTiles;
    for (const tile of renderTiles) {
      if (!tile.entry.bindGroup) { continue; }
      const c = tile.targetCoord, key = meshKey(c);
      const mesh = this.meshes.get(key);
      const parent = this.inherited.get(key);
      const combined = this.combined.get(key);
      const fill = this.fillTiles.has(key);
      // TerrainSurface 的可见集合必须与几何资源成对提交。缺测瓦片只能
      // 使用本帧登记的受控填充面，不能绕过 prepareFrame 直接绘制影像。
      if (source !== null && (!mesh || mesh.empty) && !parent && !combined && !fill) { continue; }
      if (mesh) { this.meshes.delete(key); this.meshes.set(key, mesh); }
      const patch = this.edges.visible.get(`${c.z}/${c.x}/${c.y}`);
      if (!patch) {
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_LAYER_SPEC, 'Terrain tile was not prepared.', { key });
      }
      const size = world / 2 ** c.z;

      // 同帧每个绘制必须使用不同偏移。CPU 侧数据可在队列写入完成后立即复用。
      const uniform = this.uniformData;
      uniform[0] = c.x * size - cx; uniform[1] = c.y * size - cy; uniform[2] = size; uniform[3] = ppm;
      uniform.set(tile.uvScale, 4); uniform.set(tile.uvOffset, 6);
      uniform[8] = opacity; uniform[9] = patch.progress; uniform[10] = source?.hillshade ?? 0;
      // 共边占最低位，按象限选择的影像信息占其余位，均可由 f32 精确表示。
      uniform[15] = ((tile.terrainImage?.mask ?? 0) << 1) | (patch.adjusted ? 1 : 0);
      this.services.uploader.writeUniform(this.tileUniform, uniform, offset);
      if (patch.adjusted) {
        this.services.uploader.writeUniform(this.tileUniform, patch.profile, offset + uniform.byteLength);
      }
      this.dynamicOffset[0] = offset;
      pass.setBindGroup(2, tile.terrainImage?.group ?? tile.entry.bindGroup);
      const group = parent ? parent.parentGroup ??= this.bindGrid(parent.vertex)
        : combined?.group ?? this.tileGroup;
      pass.setBindGroup(3, group, this.dynamicOffset, 0, 1);
      pass.setVertexBuffer(0, (mesh && !mesh.empty ? mesh.vertex : this.flat).buffer);
      pass.drawIndexed(SURFACE_INDICES);
      offset += this.tileStride;
    }
    // 只释放非可见几何，Uniform 与平地网格在整个图层生命周期内复用。
    for (const [key, mesh] of this.meshes) {
      if (this.meshes.size <= MAX_CACHED_MESHES) { break; }
      if (this.pinned.has(key) || this.borrowed.has(mesh)) { continue; }
      this.services.bufferPool.release(mesh.vertex);
      this.meshes.delete(key);
    }
  }

  /**
   * 清空源关联的网格、待处理工作与查询索引。
   * @returns 所有网格句柄都归还原分配池。
   * @example this.clearMeshes()
   */
  private clearMeshes(): void {
    for (const mesh of this.meshes.values()) { this.services.bufferPool.release(mesh.vertex); }
    this.meshes.clear(); this.edges.clear(); this.pinned.clear(); this.pending.clear();
    this.preparedPass = null;
    this.inherited.clear(); this.borrowed.clear(); this.sparseImages.clear();
    this.combined.clear(); this.lastCombined.clear();
    this.preparedTiles.length = 0;
    this.lastRenderableTiles.length = 0;
    this.lastCoverageTiles.length = 0;
    this.frameRenderableTiles.length = 0;
    this.fillTiles.clear();
    this.lastPositionKey = '';
    this.holdingPreviousCoverage = false;
    this.committedTerrain = false;
    this.animating = false;
  }

  /**
   * 只释放本地所有的资源，多次调用安全。
   * @returns 销毁后查询返回 null。
   * @example surface.destroy()
   * @stability internal
   */
  destroy(): void {
    if (this.destroyed) { return; }
    this.destroyed = true;
    this.pipeline = null;
    this.localShaders?.pipelineCache.clear();
    this.clearMeshes();
    this.source = null;
    const { bufferPool } = this.services;
    bufferPool.release(this.flat);
    bufferPool.release(this.tileUniform);
    bufferPool.release(this.index);
    this.local?.dispose();
  }

  /**
   * 对当前正在绘制的三角形插值，包括暂用的零高程和动画进度。
   * @param lng 经度，度。
   * @param lat 纬度，度。
   * @returns 可见高程，单位米。无覆盖或输入无效时返回 null。
   * @example surface.sampleElevation(120, 30)
   * @stability internal
   */
  sampleElevation(lng: number, lat: number): number | null {
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) { return null; }
    const worldX = (lng + 180) / 360;
    const fy = (1 - Math.asinh(Math.tan(Math.max(-85.0511287798066, Math.min(85.0511287798066, lat)) * Math.PI / 180)) / Math.PI) / 2;
    let best: TerrainPatch | undefined, u = 0, v = 0;
    // 优先匹配屏幕上的实际副本，即使另一世界恰好有相同经纬度的更细网格。
    for (let pass = 0; pass < 2 && !best; pass++) {
      const fx = pass === 0 ? worldX : worldX - Math.floor(worldX);
      const lookup = pass === 0 ? this.edges.visible : this.edges.canonical;
      for (let z = this.maxVisibleZoom; z >= 0; z--) {
        const n = 2 ** z, x = Math.floor(fx * n), y = Math.max(0, Math.min(n - 1, Math.floor(fy * n)));
        best = lookup.get(`${z}/${x}/${y}`);
        if (best) { u = fx * n - x; v = Math.max(0, Math.min(1, fy * n - y)); break; }
      }
    }
    if (!best) { return null; }
    if (this.sparseImages.size) {
      // 和 WGSL 一样，象限边界归东侧或南侧。空白处允许后面的图层接管查询。
      const mask = this.sparseImages.get(meshKey(best));
      const quadrant = Number(u >= 0.5) + 2 * Number(v >= 0.5);
      if (mask !== undefined && !(mask & (1 << quadrant))) return null;
    }
    return best.sample(u * N, v * N);
  }
}
