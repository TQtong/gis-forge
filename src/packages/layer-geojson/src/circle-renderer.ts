/** 平面地图上的 GeoJSON 圆点实例、帧快照与屏幕命中。 */
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import { groundResolution, lngLatToPixel, TILE_SIZE } from '../../core/src/geo/mercator.ts';
import type { Feature } from '../../core/src/types/feature.ts';
import type { CameraState, Viewport } from '../../core/src/types/viewport.ts';
import type { FilterExpression } from '../../core/src/types/style-spec.ts';
import type { ParsedGeoJSON } from '../../runtime/src/index.ts';
import type { LayerContext, RenderResourceServices } from '../../scene/src/index.ts';
import { circlePipeline, FRAME_FLOATS, INSTANCE_FLOATS, QUAD_VERTICES } from './circle-pipeline.ts';
import { matchesGeoJSONFilter, writeCircleStyle } from './circle-style.ts';

/** 以 CSS 像素表示单点或矩形对角。 */
export type CircleQuery = [number, number] | [[number, number], [number, number]];
type BufferHandle = ReturnType<RenderResourceServices['bufferPool']['acquire']>;
/** Worker 输出 [featureIndex, longitude, latitude]。 */
const POINT_STRIDE = 3;
/** 在经度 0 处作为世界像素原点，使日期线两侧能对称拆分。 */
const HALF_TILE = TILE_SIZE / 2;
/** WebGPU draw 的 vertexCount 是 GPUSize32；超出时不能绕回零。 */
const MAX_VERTICES = 0xffff_ffff;

/** 宿主传入当前视口、颜色与深度格式，地形高度使用米。 */
interface CircleServices extends Record<string, unknown> {
  /** 颜色附件格式。 */
  format: GPUTextureFormat;
  /** 有限反向深度附件格式。 */
  depthFormat: GPUTextureFormat;
  /** 返回实际 CSS 和物理像素尺寸。 */
  getViewport(): Viewport;
  /** 可选 DEM 高程，米。 */
  sampleTerrain?(lng: number, lat: number): number | null;
  /** 异步资源就绪时请求下一帧。 */
  requestRender(): void;
  /** GPU 异常上报地图。 */
  reportError(error: unknown): void;
}

/**
 * 验证宿主的非结构化服务入口，防止在帧循环中调用缺失的方法。
 * @param services 宿主提供的上下文服务
 * @returns 是否具备完整的圆点渲染服务
 * @example isCircleServices(context.services)
 */
function isCircleServices(services: LayerContext['services']): services is CircleServices {
  return !!services && typeof services.format === 'string' && typeof services.depthFormat === 'string'
    && typeof services.getViewport === 'function' && typeof services.requestRender === 'function'
    && typeof services.reportError === 'function'
    && (services.sampleTerrain == null || typeof services.sampleTerrain === 'function');
}

/**
 * 识别源管理器交付的 Worker 快照，避免每个图层重复解析要素。
 * @param data Worker 载荷或普通内嵌输入
 * @returns 是否同时提供已解析的要素和点三元组
 * @example isParsedGeoJSON(collection)
 * @stability internal
 */
export function isParsedGeoJSON(data: object | string): data is ParsedGeoJSON {
  return typeof data === 'object' && data !== null && 'type' in data && data.type === 'FeatureCollection'
    && 'features' in data && Array.isArray(data.features)
    && 'circlePoints' in data && data.circlePoints instanceof Float64Array && data.circlePoints.length % POINT_STRIDE === 0;
}

/**
 * 处理直接创建图层时传入的内嵌对象。经源管理器解析的数据复用 Worker 的扁平索引。
 * @param features 规范化要素
 * @param data 原始对象或已解析载荷
 * @returns 三元组点索引
 * @example pointIndex(features, collection)
 */
function pointIndex(features: readonly Feature[], data: object | string): Float64Array {
  if (isParsedGeoJSON(data)) return data.circlePoints;
  const triples: number[] = [];
  for (let i = 0; i < features.length; ++i) {
    const geometry = features[i].geometry;
    if (geometry?.type === 'Point' && Array.isArray(geometry.coordinates)) {
      triples.push(i, geometry.coordinates[0], geometry.coordinates[1]);
    } else if (geometry?.type === 'MultiPoint' && Array.isArray(geometry.coordinates)) {
      for (const point of geometry.coordinates) {
        if (Array.isArray(point)) triples.push(i, point[0], point[1]);
      }
    }
  }
  return new Float64Array(triples);
}

/**
 * 将零级墨卡托像素拆分为两组 f32，在 WGSL 减去中心后再合并。
 * @param out 参数或实例数组
 * @param index 首分量偏移
 * @param pixel 复用的双精度工作区
 * @param lng 经度，度
 * @param lat 纬度，度
 * @returns 原输出数组
 * @example writePosition(frame, 16, scratch, 116.4, 39.9)
 */
function writePosition(out: Float32Array, index: number, pixel: Float64Array, lng: number, lat: number): Float32Array {
  lngLatToPixel(pixel, lng, lat, 0);
  const x = pixel[0] - HALF_TILE, y = pixel[1] - HALF_TILE;
  out[index] = x; out[index + 1] = y;
  out[index + 2] = x - out[index]; out[index + 3] = y - out[index + 1];
  return out;
}

/**
 * 判断表达式是否须随连续缩放更新。
 * @param value 样式表达式或常量
 * @returns 是否读取 zoom
 * @example usesZoom(['zoom'])
 */
function usesZoom(value: unknown): boolean {
  return Array.isArray(value) && (value[0] === 'zoom' || value.some(usesZoom));
}

/**
 * 估算视锥与可见标记外缘在世界 X 方向上的上界。
 * @param camera 实际地图相机
 * @param width 视口宽，CSS 像素
 * @param height 视口高，CSS 像素
 * @param radius 最大外半径，CSS 像素
 * @returns 最近副本外每侧需要的世界数
 * @example copiesFor(camera, 1200, 800, 8)
 */
function copiesFor(camera: CameraState, width: number, height: number, radius: number): number {
  const m = camera.projectionMatrix;
  let extent = width / 2 + radius;
  if (m[11] !== 0 && m[10] > 0) {
    // 反向深度远平面 d = m[14]/m[10]。相机到中心及到视锥角点的距离之和是保守上界。
    const far = m[14] / m[10];
    extent = far * (1 + Math.hypot(1, (1 + 2 * radius / width) / m[0], (1 + 2 * radius / height) / m[5]));
  }
  return Math.floor(0.5 + extent / (TILE_SIZE * 2 ** camera.zoom));
}

/** 每个实例批次只属于一个图层和一个 GPU 作用域。 */
export class CircleRenderer {
  private readonly services: CircleServices;
  private readonly resources: RenderResourceServices;
  private readonly frame = new Float32Array(FRAME_FLOATS);
  private readonly scratch = new Float64Array(2);
  private readonly id: string;
  private uniform?: BufferHandle;
  private vertices?: BufferHandle;
  private pipeline?: GPURenderPipeline;
  private group?: GPUBindGroup;
  private dead = false;
  private dirty = true;
  private pointsDirty = true;
  private zoomDriven = false;
  private zoom = NaN;
  private points: Float64Array = new Float64Array(0);
  private instances = new Float32Array(0);
  private offsets = new Uint32Array(0);
  private features: readonly Feature[] = [];
  private count = 0;
  private featureCount = 0;
  private drawn = 0;
  private copies = 0;
  private maxRadius = 0;

  /** 管线与帧绑定组均已就绪。 */
  readonly ready: Promise<void>;

  /**
   * 接收宿主所属的 GPU 服务，初始化失败由 ready 和地图错误通道共同传播。
   * @param id 图层 ID
   * @param context 宿主上下文
   * @example new CircleRenderer('places', context)
   * @stability internal
   */
  constructor(id: string, context: LayerContext) {
    const { gpuDevice, renderServices, services } = context;
    if (!gpuDevice || !renderServices || !isCircleServices(services)) {
      throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_CREATE_FAILED, 'Circle layer requires map rendering services.', { id });
    }
    this.id = id;
    this.resources = renderServices;
    this.services = services;
    this.ready = this.initialize(gpuDevice);
    // 运行时新增图层的调用者可以不订阅 ready，仍然必须让地图接收失败。
    void this.ready.catch((error: unknown) => {
      if (!this.dead) this.services.reportError(error);
    });
  }

  /**
   * 只在异步编译后租用帧缓冲，避免卸载期间复活资源。
   * @param device 当前地图设备
   * @returns 初始化完成
   * @example await this.initialize(device)
   */
  private async initialize(device: GPUDevice): Promise<void> {
    let compiled = false;
    try {
      const pipeline = await circlePipeline(this.resources, this.services.format, this.services.depthFormat);
      if (this.dead) return;
      compiled = true;
      this.uniform = this.resources.bufferPool.acquire(this.frame.byteLength, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, this.id + '-frame');
      this.group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: this.uniform.buffer } }] });
      this.pipeline = pipeline;
      this.services.requestRender();
    } catch (cause) {
      if (this.dead) return;
      const code = compiled ? GeoForgeErrorCode.RESOURCE_CREATE_FAILED : GeoForgeErrorCode.SHADER_COMPILE_FAILED;
      if (this.uniform) this.resources.bufferPool.release(this.uniform);
      this.uniform = undefined;
      this.pipeline = undefined;
      throw new GeoForgeError(code, 'Circle GPU initialization failed.', { id: this.id, reason: String(cause) },
        cause instanceof Error ? cause : undefined);
    }
  }

  /**
   * 检查是否仍拥有可提交的帧绑定。
   * @returns 管线已编译并且尚未卸载
   * @example renderer.isReady
   * @stability internal
   */
  get isReady(): boolean {
    return !this.dead && !!this.pipeline;
  }

  /**
   * 释放图层独占的两个租用句柄，保留宿主拥有的管线与设备。
   * @returns 无
   * @example renderer.dispose()
   * @stability internal
   */
  dispose(): void {
    if (this.dead) return;
    this.dead = true;
    this.drawn = 0;
    try {
      if (this.vertices) this.resources.bufferPool.release(this.vertices);
    } finally {
      if (this.uniform) this.resources.bufferPool.release(this.uniform);
    }
  }

  /**
   * 标记数据或样式已替换，原帧立即停止参与查询。
   * @param dataChanged 是否需要重新读取源点索引
   * @returns 无
   * @example renderer.invalidate()
   * @stability internal
   */
  invalidate(dataChanged = false): void {
    this.dirty = true;
    this.pointsDirty ||= dataChanged;
    this.drawn = 0;
    if (!this.dead) this.services.requestRender();
  }

  /**
   * 仅数据、样式或依赖 zoom 的表达式变化时重建实例。相机平移只更新 Uniform。
   * @param features 源要素
   * @param data 原始数据或 Worker 载荷
   * @param paint 当前绘制属性
   * @param filter 当前过滤
   * @param zoom 相机缩放
   * @returns 无
   * @example this.rebuild(features, data, paint, filter, 10)
   */
  private rebuild(features: readonly Feature[], data: object | string, paint: ReadonlyMap<string, unknown>,
    filter: FilterExpression | null | undefined, zoom: number): void {
    if (this.pointsDirty || features !== this.features) {
      const points = pointIndex(features, data);
      const capacity = Math.floor(points.length / POINT_STRIDE);
      // 数据更新后点数未变时复用 CPU 侧工作区。分配失败时保留可重试标记。
      if (this.offsets.length !== capacity) {
        this.instances = new Float32Array(capacity * INSTANCE_FLOATS);
        this.offsets = new Uint32Array(capacity);
      }
      this.points = points;
      this.features = features;
      this.pointsDirty = false;
    }
    this.zoomDriven = usesZoom(filter);
    for (const value of paint.values()) this.zoomDriven ||= usesZoom(value);
    this.zoom = zoom;
    this.count = this.featureCount = this.maxRadius = 0;
    let last = -1;
    const points = this.points, out = this.instances;
    for (let i = 0; i + 2 < points.length; i += POINT_STRIDE) {
      const index = points[i], feature = features[index];
      const lng = points[i + 1], lat = points[i + 2];
      if (!feature || !Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lat) > 90
        || !matchesGeoJSONFilter(feature, filter, zoom)) continue;

      const offset = this.count * INSTANCE_FLOATS;
      writeCircleStyle(out, offset, paint, feature, zoom);
      const r = out[offset + 4], stroke = out[offset + 5];
      // 空心圆只保留描边。完全透明的点不进入编码或查询。
      if (!(r > 0 && out[offset + 11] > 0) && !(stroke > 0 && out[offset + 15] > 0)) continue;
      const x = Math.abs(lng) <= 180 ? lng : ((lng % 360 + 540) % 360) - 180;
      writePosition(out, offset, this.scratch, x, lat);
      this.maxRadius = Math.max(this.maxRadius, r + stroke);
      this.offsets[this.count++] = i;
      if (last !== index) this.featureCount++;
      last = index;
    }
  }

  /**
   * 将地形采样变化与样式变化合并成一次实例上传，失败时保持可重试状态。
   * @param changed 是否重建过样式或坐标
   * @returns 无
   * @example this.upload(true)
   */
  private upload(changed: boolean): void {
    const { bufferPool, uploader } = this.resources;
    const { sampleTerrain } = this.services;
    if (sampleTerrain) {
      for (let i = 0; i < this.count; i++) {
        const p = this.offsets[i], offset = i * INSTANCE_FLOATS + 6;
        const sample = sampleTerrain(this.points[p + 1], this.points[p + 2]) ?? 0;
        const elevation = Number.isFinite(sample) ? Math.fround(sample) : 0;
        changed ||= this.instances[offset] !== elevation;
        this.instances[offset] = elevation;
      }
    }
    if (!changed) return;
    const length = this.count * INSTANCE_FLOATS;
    const size = length * Float32Array.BYTES_PER_ELEMENT;
    if (this.vertices && (size === 0 || this.vertices.size < size)) {
      bufferPool.release(this.vertices);
      this.vertices = undefined;
    }
    if (size > 0) {
      this.vertices ??= bufferPool.acquire(size, GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST, this.id + '-instances');
      uploader.updateBuffer(this.vertices, length === this.instances.length ? this.instances : this.instances.subarray(0, length));
    }
    this.dirty = false;
  }

  /**
   * 仅成功提交 draw 后发布当前命中快照，编码失败清除旧帧并通知宿主。
   * @param pass 场景通道
   * @param camera 当前相机
   * @param features 源要素
   * @param data 原始数据或 Worker 载荷
   * @param paint 绘制属性
   * @param filter 图层过滤
   * @param opacity 已合并可见性与缩放范围的图层不透明度
   * @returns 提交绘制的独立要素数量
   * @example renderer.encode(pass, camera, features, data, paint, filter, 1)
   * @stability internal
   */
  encode(pass: GPURenderPassEncoder, camera: CameraState, features: readonly Feature[], data: object | string,
    paint: ReadonlyMap<string, unknown>, filter: FilterExpression | null | undefined, opacity: number): number {
    this.drawn = 0;
    if (this.dead || !this.pipeline || !this.group || !this.uniform || !(opacity > 0)) return 0;
    try {
      const { width, height } = this.services.getViewport();
      if (!(width > 0 && height > 0) || !Number.isFinite(width + height + camera.zoom)) return 0;
      const rebuild = this.dirty || this.features !== features || (this.zoomDriven && this.zoom !== camera.zoom);
      if (rebuild) this.rebuild(features, data, paint, filter, camera.zoom);
      this.upload(rebuild);
      if (!this.vertices || this.count === 0) return 0;

      // 借用的 CameraState 会在下一帧回池，命中测试只读本层已上传的副本。
      const frame = this.frame;
      frame.set(camera.vpMatrix);
      writePosition(frame, 16, this.scratch, camera.center[0], camera.center[1]);
      frame[20] = width; frame[21] = height; frame[22] = 2 ** camera.zoom;
      frame[23] = 1 / groundResolution(camera.center[1], camera.zoom);
      frame[24] = Math.min(1, opacity); frame[25] = TILE_SIZE;
      this.copies = copiesFor(camera, width, height, this.maxRadius);
      const vertices = QUAD_VERTICES * (1 + 2 * this.copies);
      if (!Number.isSafeInteger(vertices) || vertices > MAX_VERTICES) {
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_LAYER_SPEC, 'Circle extent exceeds the draw limit.', { id: this.id });
      }
      this.resources.uploader.writeUniform(this.uniform, frame);

      pass.setPipeline(this.pipeline);
      pass.setBindGroup(0, this.group);
      pass.setVertexBuffer(0, this.vertices.buffer);
      pass.draw(vertices, this.count);
      this.drawn = this.count;
      return this.featureCount;
    } catch (cause) {
      this.dirty = true;
      this.services.reportError(cause instanceof GeoForgeError ? cause : new GeoForgeError(
        GeoForgeErrorCode.SUBMISSION_FAILED, 'Circle encoding failed.', { id: this.id, reason: String(cause) },
        cause instanceof Error ? cause : undefined));
      return 0;
    }
  }

  /**
   * 按绘制次序逆向检查同一帧实例，检查矩形最近和最远距离以排除空心区域。
   * @param query 点、任意方向的对角矩形或整个画布
   * @param record 地图事件所需的命中子点经纬度和归一化深度
   * @returns 顶层优先，每个原要素至多一次
   * @example renderer.hitTest([600, 400])
   * @stability internal
   */
  hitTest(query?: CircleQuery, record?: (feature: Feature, lng: number, lat: number, depth: number) => void): Feature[] {
    if (!this.drawn) return [];
    const m = this.frame, width = m[20], height = m[21];
    let left = 0, right = width, top = 0, bottom = height;
    if (query) {
      if (typeof query[0] === 'number' && typeof query[1] === 'number') {
        left = right = query[0]; top = bottom = query[1];
      } else if (Array.isArray(query[0]) && Array.isArray(query[1])) {
        left = Math.max(0, Math.min(query[0][0], query[1][0]));
        right = Math.min(width, Math.max(query[0][0], query[1][0]));
        top = Math.max(0, Math.min(query[0][1], query[1][1]));
        bottom = Math.min(height, Math.max(query[0][1], query[1][1]));
      } else return [];
      if (!(0 <= left && left <= right && right <= width && 0 <= top && top <= bottom && bottom <= height)) return [];
    }
    const hits = new Set<Feature>();
    const data = this.instances;
    for (let i = this.drawn - 1; i >= 0; --i) {
      const feature = this.features[this.points[this.offsets[i]]];
      if (hits.has(feature)) continue;
      const k = i * INSTANCE_FLOATS;
      const dx = (data[k] - m[16]) + (data[k + 2] - m[18]);
      const dy = (data[k + 1] - m[17]) + (data[k + 3] - m[19]);
      const wrapped = dx - TILE_SIZE * Math.floor(dx / TILE_SIZE + 0.5);
      const y = Math.fround(dy * m[22]), z = Math.fround(data[k + 6] * m[23]);
      const r = data[k + 4], stroke = data[k + 5];
      const fillVisible = r > 0 && data[k + 11] > 0;
      const strokeVisible = stroke > 0 && data[k + 15] > 0;

      for (let copy = -this.copies; copy <= this.copies; ++copy) {
        const x = Math.fround((wrapped + copy * TILE_SIZE) * m[22]);
        const w = m[3] * x + m[7] * y + m[11] * z + m[15];
        const depth = m[2] * x + m[6] * y + m[10] * z + m[14];
        if (!(w > 0 && depth >= 0 && depth <= w)) continue;
        const sx = (1 + (m[0] * x + m[4] * y + m[8] * z + m[12]) / w) * width / 2;
        const sy = (1 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w) * height / 2;
        const near = Math.hypot(Math.max(0, left - sx, sx - right), Math.max(0, top - sy, sy - bottom));
        if (near > r + stroke) continue;
        const far = Math.hypot(Math.max(sx - left, right - sx), Math.max(sy - top, bottom - sy));
        if ((fillVisible && near <= r) || (strokeVisible && far >= r)) {
          hits.add(feature);
          const point = this.offsets[i];
          record?.(feature, this.points[point + 1], this.points[point + 2], depth / w);
          break;
        }
      }
    }
    return [...hits];
  }
}
