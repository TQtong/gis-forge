import { geodeticToECEF, type Vec3d } from '../../core/src/geo/ellipsoid.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import type { RenderResourceServices } from '../../runtime/src/index.ts';
import { isGlobePointOccluded, WGS84_ELLIPSOID, type GlobeCamera } from './globe-tile-mesh.ts';
import { globePointPipeline, POINT_FLOATS, POINT_FRAME_FLOATS, POINT_VERTICES } from './globe-entity-pipeline.ts';

/** WGS84 位置的屏幕圆点，颜色为 #RGB、#RGBA、#RRGGBB 或 #RRGGBBAA。 @stability experimental */
export interface GlobePointStyle {
  /** 填充直径，正数，CSS 像素，默认 12。 */
  readonly pixelSize?: number;
  /** 填充颜色，默认 #1479ff。 */
  readonly color?: string;
  /** 描边颜色，默认 #fff。 */
  readonly outlineColor?: string;
  /** 向外延伸的描边宽度，非负 CSS 像素，默认 2，0 禁用。 */
  readonly outlineWidth?: number;
}

/** 点集合借用 L1 缓冲，不能直接销毁池资源。 */
type BufferHandle = ReturnType<RenderResourceServices['bufferPool']['acquire']>;

/** 无须在帧循环内重新计算经纬度或解析样式。 */
interface PointRecord {
  /** 相对 WGS84 地心的米制坐标。 */
  readonly ecef: Vec3d;
  /** 仅负高程需要使用不同的椭球面脚点判断遮挡。 */
  readonly occlusion: Vec3d;
  /** 一个已拆分的点实例，布局与 POINT_FLOATS 对齐。 */
  readonly instance: Float32Array;
  /** 当前实例数组的槽号，-1 表示不可见。 */
  slot: number;
}

/** 只在异步预热成功后发布当前设备代，避免交叉绑定。 */
interface PointGPU {
  /** 本代 WebGPU 设备，所有权属于地球。 */
  readonly device: GPUDevice;
  /** 同代的池、上传器和着色器服务。 */
  readonly services: RenderResourceServices;
  /** 与本次画布颜色格式匹配的显示管线。 */
  readonly pipeline: GPURenderPipeline;
}

/** 角度到弧度。 */
const DEG_TO_RAD = Math.PI / 180;
/** f32 超过 2^23 后连半像素边界都无法精确表示。 */
const MAX_OUTER_RADIUS = 2 ** 23;
/** 初始化时直接写入拆分的 ECEF、半径和描边宽度。 */
const DEFAULT_DIAMETER = 12;
const DEFAULT_OUTLINE = 2;

/**
 * 严格解析带可选尾部 alpha 的十六进制颜色，不静默替换无效值。
 * @param out 点实例。
 * @param offset 颜色起始浮点分量。
 * @param color CSS 十六进制颜色。
 * @example writeColor(instance, 8, '#1479ff')
 */
function writeColor(out: Float32Array, offset: number, color: string): void {
  if (typeof color !== 'string' || !/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(color)) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_LAYER_SPEC, 'Entity point color must be #RGB, #RGBA, #RRGGBB or #RRGGBBAA.', { color });
  }
  const digits = color.length <= 5 ? 1 : 2;
  const maxChannel = digits === 1 ? 15 : 255;
  for (let channel = 0; channel < 4; channel++) {
    const start = 1 + channel * digits;
    out[offset + channel] = start < color.length ? Number.parseInt(color.slice(start, start + digits), 16) / maxChannel : 1;
  }
}

/**
 * 验证全部输入后建立不可被外部对象修改的 CPU 快照。
 * @param position 经度和纬度（度）、WGS84 椭球高（米）。
 * @param style 圆点外观。
 * @returns 带精确遮挡端点和 GPU 实例的记录。
 * @example createPoint([116.39, 39.91, 0], { pixelSize: 16 })
 */
function createPoint(position: readonly [number, number, number], style: GlobePointStyle): PointRecord {
  if (!Array.isArray(position) || position.length !== 3 || !Number.isFinite(position[0]) ||
      !Number.isFinite(position[1]) || Math.abs(position[1]) > 90 ||
      !Number.isFinite(position[2]) || position[2] <= -WGS84_ELLIPSOID.b || !Number.isFinite(Math.fround(position[2]))) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_LAYER_SPEC, 'Expected [longitude, latitude in [-90, 90], ellipsoid height in metres].', { position });
  }
  if (Object.prototype.toString.call(style) !== '[object Object]' || Object.keys(style).some(
    key => key !== 'pixelSize' && key !== 'outlineWidth' && key !== 'color' && key !== 'outlineColor')) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_LAYER_SPEC, 'Invalid or unsupported entity point style.', { style });
  }

  // 解构默认值只接纳 undefined，显式传入 null 仍需报错。
  const { pixelSize = DEFAULT_DIAMETER, outlineWidth = DEFAULT_OUTLINE, color = '#1479ff', outlineColor = '#fff' } = style;
  const radius = typeof pixelSize === 'number' ? pixelSize / 2 : NaN;
  if (!Number.isFinite(radius) || Math.fround(radius) <= 0 || !Number.isFinite(outlineWidth) ||
      outlineWidth < 0 || radius + outlineWidth >= MAX_OUTER_RADIUS) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_LAYER_SPEC, 'Expected a positive diameter and nonnegative outline with outer radius below 2^23 CSS pixels.',
      { pixelSize, outlineWidth });
  }

  // 经度可跨日期线。先取模，避免超大角度的弧度转换损失。
  const lon = (position[0] % 360) * DEG_TO_RAD, lat = position[1] * DEG_TO_RAD, height = position[2];
  const ecef = geodeticToECEF(new Float64Array(3), lon, lat, height);
  const occlusion = height < 0 ? geodeticToECEF(new Float64Array(3), lon, lat, 0) : ecef;
  const instance = new Float32Array(POINT_FLOATS);

  // 两个 f32 保存一个地心坐标，低位用舍入后的高位作差。
  for (let axis = 0; axis < 3; axis++) {
    instance[axis] = ecef[axis];
    instance[axis + 4] = ecef[axis] - instance[axis];
  }
  instance[3] = radius;
  instance[7] = outlineWidth;
  writeColor(instance, 8, color);
  writeColor(instance, 12, outlineColor);
  return { ecef, occlusion, instance, slot: -1 };
}

/**
 * 以未抖动相机判断地球遮挡和齐次裁剪。圆心在屏幕外时保留可能相交的圆边。
 * @param point WGS84 实体。
 * @param camera 当前显示帧。
 * @returns true 表示需提交 GPU 裁剪与覆盖率计算。
 * @example intersectsView(point, camera)
 */
function intersectsView(point: PointRecord, camera: GlobeCamera): boolean {
  const { cameraECEF: eye, vpMatrix: m } = camera;
  if (isGlobePointOccluded(eye, point.occlusion, WGS84_ELLIPSOID)) return false;
  const x = point.ecef[0] - eye[0], y = point.ecef[1] - eye[1], z = point.ecef[2] - eye[2];

  // 深度保持有限 Reversed-Z 的 [0,w]，显示层没有场景深度附件。
  const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
  const cz = m[2] * x + m[6] * y + m[10] * z + m[14];
  if (!(cw > 0 && Number.isFinite(cw) && cz >= 0 && cz <= cw)) return false;
  const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
  const cy = m[1] * x + m[5] * y + m[9] * z + m[13];

  // 与顶点着色器相同的半径、描边和一像素抗锯齿边距。
  const diameter = 2 * (point.instance[3] + point.instance[7] + 1);
  return Math.abs(cx) <= cw * (1 + diameter / camera.viewportWidth) &&
    Math.abs(cy) <= cw * (1 + diameter / camera.viewportHeight);
}

/**
 * 地球专用显示层。点在应用移除前持续存在，GPU 状态则严格归属当前设备。
 * @example const points = new GlobeEntityPoints()
 * @stability internal
 */
export class GlobeEntityPoints {
  private readonly points = new Map<string, PointRecord>();
  private readonly frame = new Float32Array(POINT_FRAME_FLOATS);
  private packed = new Float32Array(0);
  private dirty = false;
  private generation = 0;
  private gpu?: PointGPU;
  private uniform?: BufferHandle;
  private group?: GPUBindGroup;
  private vertices?: BufferHandle;

  /**
   * 查询调用方指定的 ID 是否已被占用。
   * @param id 实体 ID。
   * @returns 当前集合是否包含该 ID。
   * @example points.has('location')
   * @stability internal
   */
  public has(id: string): boolean { return this.points.has(id); }

  /**
   * 加入一个点，不依赖设备是否已经完成初始化。
   * @param id 非空唯一业务 ID。
   * @param position 经纬度（度）与椭球高（米）。
   * @param style 屏幕样式，默认蓝点白边。
   * @example points.add('location', [116.39, 39.91, 0])
   * @stability internal
   */
  public add(id: string, position: readonly [number, number, number], style: GlobePointStyle = {}): void {
    if (typeof id !== 'string' || !id.trim() || this.points.has(id)) {
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_LAYER_SPEC, 'Expected a unique, non-empty entity ID.', { id });
    }
    const point = createPoint(position, style);

    // 仅在集合变大时扩容，保持既有可见点的槽位和已打包数据。
    if (this.packed.length < (this.points.size + 1) * POINT_FLOATS) {
      const data = new Float32Array(Math.max(POINT_FLOATS, this.packed.length * 2));
      data.set(this.packed);
      this.packed = data;
    }
    this.points.set(id, point);
  }

  /**
   * 删除指定点，清空集合时及时归还池资源。
   * @param id 实体 ID。
   * @returns 是否确实移除了点。
   * @example points.remove('location')
   * @stability internal
   */
  public remove(id: string): boolean {
    if (!this.points.delete(id)) return false;
    if (this.points.size === 0) {
      this.packed = new Float32Array(0);
      this.releaseBuffers();
    }
    return true;
  }

  /**
   * 按设备预热异步管线，缓冲延迟到第一次确有可见点时分配。
   * @param device 当前设备。
   * @param services 所属设备的共享资源。
   * @param format 画布格式。
   * @param signal 设备初始化取消信号。
   * @returns 当前预热任务，失败交给设备恢复状态机处理。
   * @example await points.prepare(device, services, format, signal)
   * @stability internal
   */
  public async prepare(device: GPUDevice, services: RenderResourceServices, format: GPUTextureFormat, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    this.releaseGPU();
    const generation = this.generation;
    const pipeline = await globePointPipeline(services, format);

    // 后发初始化完成或实例退出时，迟到的旧管线不能覆盖当前状态。
    signal.throwIfAborted();
    if (generation === this.generation) this.gpu = { device, services, pipeline };
  }

  /**
   * 依插入顺序收集可见点，只有槽位变化才重新上传实例缓冲。
   * @param pass 已完成颜色转换的画布 Pass。
   * @param camera 本帧地球相机。
   * @example points.encode(pass, camera)
   * @stability internal
   */
  public encode(pass: GPURenderPassEncoder, camera: GlobeCamera): void {
    const gpu = this.gpu;
    if (!gpu || !this.points.size || !Number.isFinite(camera.viewportWidth) || !Number.isFinite(camera.viewportHeight) ||
        camera.viewportWidth <= 0 || camera.viewportHeight <= 0) return;
    let count = 0;
    for (const point of this.points.values()) {
      if (!intersectsView(point, camera)) {
        point.slot = -1;
        continue;
      }

      // 后一个点会覆盖先前刚被剔除的槽位，不能按 ID 缓存旧的 GPU 偏移。
      if (point.slot !== count) {
        point.slot = count;
        this.packed.set(point.instance, count * POINT_FLOATS);
        this.dirty = true;
      }
      count++;
    }
    if (!count) return;

    // 一套相机常量、一套实例缓冲，不按点创建 bind group 或单独提交命令。
    const { bufferPool, uploader } = gpu.services;
    if (!this.uniform) {
      this.uniform = bufferPool.acquire(this.frame.byteLength, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'globe-point-frame');
    }
    this.group ??= gpu.device.createBindGroup({ layout: gpu.pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.uniform.buffer, size: this.frame.byteLength } }] });

    // 增容时先取得新句柄。申请失败时旧句柄仍归当前实例所有，销毁时可安全回收。
    if (!this.vertices || this.vertices.size < this.packed.byteLength) {
      const old = this.vertices;
      this.vertices = bufferPool.acquire(this.packed.byteLength, GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST, 'globe-point-instances');
      this.dirty = true;
      if (old) bufferPool.release(old);
    }
    if (this.dirty) {
      uploader.updateBuffer(this.vertices, this.packed);
      this.dirty = false;
    }

    // VP 使用未抖动矩阵。尺寸按 CSS 视口换算，DPR 由最终画布光栅化处理。
    this.frame.set(camera.vpMatrix);
    for (let axis = 0; axis < 3; axis++) {
      this.frame[16 + axis] = camera.cameraECEF[axis];
      this.frame[20 + axis] = camera.cameraECEF[axis] - this.frame[16 + axis];
    }
    this.frame[19] = 2 / camera.viewportWidth;
    this.frame[23] = 2 / camera.viewportHeight;
    uploader.writeUniform(this.uniform, this.frame);

    pass.setPipeline(gpu.pipeline);
    pass.setBindGroup(0, this.group);
    pass.setVertexBuffer(0, this.vertices.buffer);
    pass.draw(POINT_VERTICES, count);
  }

  /**
   * 释放本代绑定与缓冲。预先断开引用，避免异常退出后重复归还。
   * @example this.releaseBuffers()
   */
  private releaseBuffers(): void {
    const pool = this.gpu?.services.bufferPool;
    const vertices = this.vertices, uniform = this.uniform;
    this.group = undefined;
    this.vertices = undefined;
    this.uniform = undefined;
    try { if (vertices) pool?.release(vertices); }
    finally { if (uniform) pool?.release(uniform); }
  }

  /**
   * 设备丢失或替换时立即废弃异步任务，保留应用注册的位置和样式。
   * @example points.releaseGPU()
   * @stability internal
   */
  public releaseGPU(): void {
    this.generation++;
    try { this.releaseBuffers(); }
    finally { this.gpu = undefined; }
  }

  /**
   * 地球退出时清除 CPU 快照和本代资源，可重复调用。
   * @example points.destroy()
   * @stability internal
   */
  public destroy(): void {
    this.points.clear();
    this.packed = new Float32Array(0);
    this.releaseGPU();
  }
}
