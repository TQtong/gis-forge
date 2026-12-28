// ============================================================
// @gis-forge/preset-25d — Map25D（2.5D 地图，继承 Map2D）
// 在 2D 基础上提供俯仰/方位角/光照 API；俯仰上限默认 85°。
// 俯仰与方位角的**公共 API 使用度（°）**，与 maxPitch 单位一致；
// 内部通过 jumpTo/flyTo 与 Map2D 的弧度制相机对齐。
//
// 投影矩阵由 Camera25D（camera-25d 包）计算：
// - 透视 Reversed-Z（perspectiveReversedZ）替代正交投影
// - bearing / pitch 反映到 lookAt 视图矩阵
// - 输出 vpMatrix 原生工作在相机相对坐标系（lookAt 已减去 center）
// ============================================================

import type { LightSpec } from '../../core/src/types/style-spec.ts';
import type { CameraState, Viewport } from '../../core/src/types/viewport.ts';
import type { BBox2D } from '../../core/src/math/bbox.ts';
import type { TerrainElevationLayer } from '../../layer-cesium-terrain/src/TerrainElevationLayer.ts';
import type { TerrainSurfaceSource } from '../../scene/src/terrain-surface.ts';
import {
  constrainCameraToTerrain, createCamera25D, createTerrainCameraPool, fitTerrainBounds, terrainBounds,
  isStableTerrainAnchor, projectTerrainPoint, unprojectTerrainPoint,
  type Camera25D, type TerrainCameraFrame,
} from '../../camera-25d/src/index.ts';

import { GeoForgeError, GeoForgeErrorCode, Map2D } from '../../preset-2d/src/map-2d.ts';
import type { AnimationOptions, Map2DOptions, PaddingOptions } from '../../preset-2d/src/map-2d.ts';
import type { LayerSpec } from '../../scene/src/index.ts';
import { resolveTerrainLight, TerrainMeshBudget, type RasterTileLayer, type TerrainLight } from '../../layer-tile-raster/src/index.ts';

// --- 从 L0 再导出光照类型（与 StyleSpec.light 一致） ---
export type { LightSpec } from '../../core/src/types/style-spec.ts';

// ============================================================
// 常量
// ============================================================

/** 默认最大俯仰角（度），对标常见 Web 地图可倾斜上限。 */
const DEFAULT_MAX_PITCH_DEG = 85;

/** 全圆角度（度）。 */
const FULL_CIRCLE_DEG = 360;

/** 将度转为弧度（用于调用 Map2D / FlyToOptions）。 */
const DEG2RAD = Math.PI / 180;

/** 将弧度转为度（用于对外 getter）。 */
const RAD2DEG = 180 / Math.PI;

/**
 * 中键拖拽灵敏度——垂直方向：每 CSS 像素对应的俯仰角变化（度）。
 * 值越大，鼠标拖动相同距离时 pitch 变化越快。
 * 0.3 deg/px ≈ 拖 200px 改变 60°，在 1080p 屏幕上手感适中。
 */
const PITCH_SENSITIVITY_DEG = 0.3;

/**
 * 中键拖拽灵敏度——水平方向：每 CSS 像素对应的方位角变化（度）。
 * 0.5 deg/px ≈ 拖 180px 旋转 90°。
 */
const BEARING_SENSITIVITY_DEG = 0.5;

/** 鼠标左键编号（MouseEvent.button），配合 Ctrl 键触发倾斜与旋转。 */
const LEFT_BUTTON = 0;

/** 鼠标中键编号（MouseEvent.button），触发 2.5D/3D 倾斜与旋转（对标 Cesium MIDDLE_DRAG）。 */
const MIDDLE_BUTTON = 1;

/** 鼠标右键编号（MouseEvent.button），默认拖拽缩放，配合 Ctrl 键触发倾斜与旋转（对标 Cesium RIGHT_DRAG）。 */
const RIGHT_BUTTON = 2;

/** 区分右键点击（保留上下文菜单）与右键拖拽（抑制上下文菜单）的最小总位移阈值（CSS 像素）。 */
const RIGHT_DRAG_SUPPRESS_PX = 2;

/** 右键拖拽缩放倍率（对标 CesiumJS ScreenSpaceCameraController.zoomFactor = 5.0）。 */
const RIGHT_DRAG_ZOOM_FACTOR = 5.0;

/** 右键单帧拖拽垂直位移占视口高度的最大比率，防止离屏指针跳变导致镜头剧烈突跳。 */
const RIGHT_DRAG_MAX_RATIO = 0.5;

/**
 * 中键/Ctrl 倾斜旋转单次指针事件允许的最大位移占视口尺寸比率（对标 CesiumJS `maximumMovementRatio`）。
 * 防止窗口失焦重入、指针跳变或卡顿积压导致单帧把 pitch 瞬间推至 89° 极值并冲垮瓦片调度。
 */
const TILT_DRAG_MAX_RATIO = 0.25;

/** 中键/Ctrl 单次倾斜旋转位移限幅的保底像素值，确保小视口或合成交互手势仍保持线性手感。 */
const TILT_DRAG_MIN_STEP_PX = 120;

/**
 * 与 MapLibre 风格对齐的默认全局光照（与 core/types/style-spec LightSpec 一致）。
 */
const DEFAULT_LIGHT: LightSpec = {
  anchor: 'viewport',
  color: '#ffffff',
  intensity: 0.5,
  position: [1.15, 210, 30],
};

// ============================================================
// 模块级暂存缓冲区（避免每帧分配）
// ============================================================


// ============================================================
// 纯函数
// ============================================================

/**
 * Map25D 构造选项：在 {@link Map2DOptions} 基础上增加 2.5D 参数。
 */
export interface Map25DOptions extends Map2DOptions {
  /**
   * 初始俯仰角（度）。
   * 范围 [0, maxPitch]；默认 0（正俯视）。
   */
  readonly pitch?: number;

  /**
   * 初始方位角（度）。
   * 范围 [0, 360)；0 表示正北，顺时针为正。
   */
  readonly bearing?: number;

  /**
   * 允许的最大俯仰角（度）。
   * 默认 85。
   */
  readonly maxPitch?: number;
}

/**
 * 将角度归一化到 [0, 360) 度区间。
 *
 * @param deg - 方位角（度），可为任意有限值
 * @returns 归一化后的角度（度）
 *
 * @example
 * normalizeBearingDeg(370); // 10
 */
export function normalizeBearingDeg(deg: number): number {
  // 非有限输入：无法定义方向，返回 0 作为安全默认值
  if (!Number.isFinite(deg)) {
    return 0;
  }
  // 使用模运算将任意角度折叠到 [0, 360)
  let x = deg % FULL_CIRCLE_DEG;
  if (x < 0) {
    x += FULL_CIRCLE_DEG;
  }
  return x;
}

/**
 * 将俯仰角限制在 [0, maxPitchDeg]（度）。
 *
 * @param pitchDeg - 俯仰角（度）
 * @param maxPitchDeg - 上限（度）
 * @returns 钳制后的俯仰角（度）
 *
 * @example
 * clampPitchDeg(100, 85); // 85
 */
export function clampPitchDeg(pitchDeg: number, maxPitchDeg: number): number {
  // 输入非法时直接返回 0，避免 NaN 传播到 GPU 矩阵
  if (!Number.isFinite(pitchDeg) || !Number.isFinite(maxPitchDeg)) {
    return 0;
  }
  const hi = Math.max(0, maxPitchDeg);
  if (pitchDeg < 0) {
    return 0;
  }
  if (pitchDeg > hi) {
    return hi;
  }
  return pitchDeg;
}

/**
 * 合并两个 LightSpec，后者覆盖前者。
 *
 * @param base - 基础光照
 * @param patch - 覆盖项
 * @returns 合并后的新对象
 *
 * @example
 * mergeLight(DEFAULT_LIGHT, { intensity: 0.8 });
 */
export function mergeLight(base: LightSpec, patch: Partial<LightSpec> | undefined): LightSpec {
  const cloneTuple = (p: readonly [number, number, number]): [number, number, number] => [
    p[0],
    p[1],
    p[2],
  ];
  // patch 为空时直接浅拷贝 base，避免共享引用被外部修改
  if (patch === undefined) {
    return {
      anchor: base.anchor,
      color: base.color,
      intensity: base.intensity,
      position: base.position !== undefined ? cloneTuple(base.position) : undefined,
    };
  }
  const pos: [number, number, number] | undefined =
    patch.position !== undefined
      ? cloneTuple(patch.position)
      : base.position !== undefined
        ? cloneTuple(base.position)
        : undefined;
  return {
    anchor: patch.anchor ?? base.anchor,
    color: patch.color ?? base.color,
    intensity: patch.intensity ?? base.intensity,
    position: pos,
  };
}

/**
 * 先解析完整候选值，避免无效位置在元组复制时被截断或空值被默认值覆盖。
 * @param base 上一次成功提交的光照
 * @param patch 输入样式中的部分配置
 * @returns 已验证并可直接写入地表的光照
 * @example compileLight(DEFAULT_LIGHT, { color: 'white' })
 */
function compileLight(base: LightSpec, patch: LightSpec): TerrainLight | undefined {
  try {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return resolveTerrainLight(patch);
    // 空补丁不应把数据源的固有山影切换到全局方向光。
    if (patch.anchor === undefined && patch.position === undefined
      && patch.color === undefined && patch.intensity === undefined) return undefined;
    return resolveTerrainLight({
      anchor: patch.anchor === undefined ? base.anchor : patch.anchor,
      position: patch.position === undefined ? base.position : patch.position,
      color: patch.color === undefined ? base.color : patch.color,
      intensity: patch.intensity === undefined ? base.intensity : patch.intensity,
    });
  } catch (cause) {
    throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_VIEW,
      cause instanceof Error ? cause.message : '光照参数非法', { light: patch }, cause);
  }
}

// ============================================================
// Map25D 类
// ============================================================

/**
 * Map25D：在 {@link Map2D} 上增加俯仰、方位角与光照控制。
 *
 * 投影矩阵由 {@link Camera25D}（camera-25d 包）生成：
 * - 使用 `perspectiveReversedZ` 透视投影
 * - 视图矩阵由 `lookAt(eye, target, up)` 构建，支持 bearing/pitch
 * - 输出 vpMatrix 经过坐标适配，可直接用于相机相对顶点
 *
 * @example
 * const map = new Map25D({ container: '#map', pitch: 45, bearing: 20, maxPitch: 60 });
 */
export class Map25D extends Map2D {
  /**
   * 最大俯仰角（度），由构造选项确定。
   */
  private readonly _maxPitch: number;

  /**
   * 当前全局光照参数（影响建筑拉伸等图层）。
   */
  private _light: LightSpec;
  /** 未显式设置全局光照时保留数据源的原有山影风格。 */
  private _terrainLight?: TerrainLight;

  /**
   * 仅用于矩阵计算的 Camera25D 实例。
   * 状态由 Map2D 管理（center/zoom/bearing/pitch），每帧通过 jumpTo 同步。
   * Camera25D 不参与事件、交互或动画——只负责 Reversed-Z 透视 VP 矩阵的生成。
   */
  private readonly _cam25d: Camera25D;

  /** 渲染与同步查询共用分配器，查询不能覆盖仍在使用的渲染矩阵。 */
  private readonly _cameraPool = createTerrainCameraPool();
  /** 所有贴地影像共享同一张地图的帧预算，避免叠加图层放大采样开销。 */
  private readonly _terrainBudget = new TerrainMeshBudget();

  /** 持有到下一次渲染或 remove。 */
  private _terrainFrame: TerrainCameraFrame | null = null;

  // ── 2.5D/3D 姿态与缩放拖拽状态（对标 CesiumJS ScreenSpaceCameraController）──

  /** 是否允许通过中键或 Ctrl+拖拽旋转/倾斜视角。 */
  private readonly _dragRotateEnabled: boolean;

  /** 是否允许通过滚轮或右键拖拽缩放视角。 */
  private readonly _scrollZoomEnabled: boolean;

  /** 倾斜/旋转或右键缩放拖拽是否激活。 */
  private _pitchDragActive = false;

  /** 拖拽上一帧的屏幕坐标 [clientX, clientY]。 */
  private _pitchDragLastPt: [number, number] | null = null;

  /** 2.5D/3D 交互事件监听器清理函数（remove 时调用）。 */
  private _pitchDragCleanup: (() => void) | null = null;

  /**
   * @param options - 2D + 2.5D 选项
   *
   * @example
   * new Map25D({ container: '#map', pitch: 30, bearing: 90 });
   */
  public constructor(options: Map25DOptions) {
    // 在挂载 DOM 或启动设备请求前先校验专属参数。
    const maxPitchDeg = options?.maxPitch ?? DEFAULT_MAX_PITCH_DEG;
    if (!options || !Number.isFinite(maxPitchDeg) || maxPitchDeg <= 0) {
      throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_VIEW, 'maxPitch 必须为正有限数', {
        maxPitch: maxPitchDeg,
      });
    }
    // 与相机参数一同预校验，避免无效样式在设备请求后留下未释放的画布。
    const styleLight = typeof options.style === 'object' ? options.style?.light : undefined;
    const terrainLight = styleLight === undefined ? undefined : compileLight(DEFAULT_LIGHT, styleLight);
    // 基类构造期间透视相机还不存在，初始范围延后至俯仰和方位确定后求解。
    super({ ...options, bounds: undefined });
    this._maxPitch = maxPitchDeg;
    this._dragRotateEnabled = options.dragRotate !== false;
    this._scrollZoomEnabled = options.scrollZoom !== false;
    this._light = mergeLight(DEFAULT_LIGHT, styleLight);
    this._terrainLight = terrainLight;

    // 创建 Camera25D（仅用于 VP 矩阵，不管理状态）
    const pDeg = clampPitchDeg(options.pitch ?? 0, maxPitchDeg);
    const bDeg = normalizeBearingDeg(options.bearing ?? 0);
    this._cam25d = createCamera25D({
      center: options.center ?? [0, 0],
      zoom: options.zoom ?? 1,
      bearing: bDeg * DEG2RAD,
      pitch: pDeg * DEG2RAD,
      maxPitch: maxPitchDeg * DEG2RAD,
      minZoom: this._minZoom,
      maxZoom: this._maxZoom,
    });

    // 应用初始俯仰/方位到 Map2D（度 → 弧度）
    try {
      this.jumpTo({
        pitch: pDeg * DEG2RAD,
        bearing: bDeg * DEG2RAD,
      });
      if (options.bounds !== undefined) this.fitBounds(options.bounds);
    } catch (err) {
      // 派生类 MapFull 尚未建好自己的 DOM，不可虚调用其 remove。
      super.remove();
      this._cameraPool.clear();
      this._cam25d.destroy();
      throw new GeoForgeError(
        GeoForgeErrorCode.CONFIG_INVALID_VIEW,
        'Map25D 初始相机状态非法',
        { pitch: options.pitch, bearing: options.bearing, bounds: options.bounds },
        err,
      );
    }

    // 与基类共享交互总开关：单独关闭 dragRotate 时保留右键缩放，单独关闭 scrollZoom 时保留中键/Ctrl 倾斜旋转。
    // load 只在初始化成功时安装监听，提前 remove 会清空订阅，也不派生额外的拒绝 Promise。
    if (options.interactive !== false && (this._dragRotateEnabled || this._scrollZoomEnabled)) {
      this.once('load', () => this._install25DInteractions());
    }
  }

  // ==================== 2.5D 交互 ====================

  /**
   * 当按下 `Ctrl + 左键` 且当前视图允许倾斜旋转时抑制基类左键平移，
   * 对齐 CesiumJS `CTRL + LEFT_DRAG → tilt` 的组合键分工。
   *
   * @param event - 画布上按下的鼠标事件
   * @returns 返回 `true` 时基类不启动左键平移
   * @example map._shouldSuppressLeftDragPan(mouseEvent)
   * @stability internal
   */
  protected override _shouldSuppressLeftDragPan(event: MouseEvent): boolean {
    if (!event.ctrlKey || !this._dragRotateEnabled) { return false; }
    const maxPitchDeg = this._maxPitchRadians * RAD2DEG;
    return Number.isFinite(maxPitchDeg) && maxPitchDeg > 0;
  }

  /**
   * 安装对标 CesiumJS `ScreenSpaceCameraController` 的 2.5D/3D 鼠标手势分工：
   * - **右键拖拽（无 Ctrl）→ 缩放（Zoom）**：向下拖放大（`dy > 0`），向上拖缩小（`dy < 0`），
   *   以按下位置为地表缩放锚点，在 2D / 2.5D / 3D 模式下均可生效，受 `scrollZoom` 控制。
   * - **中键拖拽、`Ctrl + 左键拖拽`、`Ctrl + 右键拖拽` → 倾斜与旋转（Tilt / Orbit）**：
   *   垂直拖拽控制 `pitch`，水平拖拽控制 `bearing`，受 `dragRotate` 与 `_maxPitchRadians > 0` 约束
   *   （正交 2D 模式下 `_maxPitchRadians === 0`，自动禁止倾斜旋转）。
   * - **右键菜单兼容**：仅在右键发生位移拖拽（`>= 2 px`）或拖拽按住期间阻止 `contextmenu`，
   *   普通右键单击保留浏览器默认上下文菜单。
   *
   * @stability experimental
   */
  private _install25DInteractions(): void {
    const canvas = this._canvas;
    let dragMode: 'none' | 'tilt' | 'zoom' = 'none';
    let dragButton = -1;
    let dragDistancePx = 0;
    let suppressNextContextMenu = false;
    let zoomAnchorPt: [number, number] | null = null;

    const endDrag = (): void => {
      this._pitchDragActive = false;
      this._pitchDragLastPt = null;
      dragMode = 'none';
      dragButton = -1;
      zoomAnchorPt = null;
      window.removeEventListener('mousemove', onDragMove);
      window.removeEventListener('mouseup', onDragEnd);
      window.removeEventListener('blur', endDrag);
    };

    const startDrag = (mode: 'tilt' | 'zoom', e: MouseEvent): void => {
      this._pitchDragActive = true;
      this._pitchDragLastPt = [e.clientX, e.clientY];
      dragMode = mode;
      dragButton = e.button;
      // 在 window 上监听，确保拖出 canvas 外或窗口失焦时仍能正确跟踪与收尾
      window.addEventListener('mousemove', onDragMove);
      window.addEventListener('mouseup', onDragEnd);
      window.addEventListener('blur', endDrag);
    };

    // 按下路由：区分中键/Ctrl 倾斜旋转与右键缩放
    const onMouseDown = (e: MouseEvent): void => {
      const isMiddle = e.button === MIDDLE_BUTTON;
      const isCtrlTilt = Boolean(e.ctrlKey) && (e.button === LEFT_BUTTON || e.button === RIGHT_BUTTON);

      if ((isMiddle || isCtrlTilt) && this._dragRotateEnabled) {
        // 与当前模式的实际俯仰上限对齐（例如 MapFull 2D 模式返回 0，禁止旋转/倾斜）
        const maxPitchDeg = this._maxPitchRadians * RAD2DEG;
        if (!Number.isFinite(maxPitchDeg) || maxPitchDeg <= 0) { return; }

        if (isMiddle) {
          // 阻止浏览器中键点击触发自动滚动
          e.preventDefault();
        } else if (e.button === RIGHT_BUTTON) {
          // 新一次 Ctrl+右键按下时清零旧抑制标志，避免拖出画布释放后误吞后续普通右键点击
          dragDistancePx = 0;
          suppressNextContextMenu = false;
        }
        startDrag('tilt', e);
        return;
      }

      if (e.button === RIGHT_BUTTON && !e.ctrlKey && this._scrollZoomEnabled) {
        // 右键拖拽缩放（对标 Cesium RIGHT_DRAG → zoom），2D / 2.5D / 3D 均支持
        dragDistancePx = 0;
        suppressNextContextMenu = false;
        const rect = canvas.getBoundingClientRect();
        zoomAnchorPt = [e.clientX - rect.left, e.clientY - rect.top];
        startDrag('zoom', e);
      }
    };

    // 拖拽中 → 按手势模式更新 zoom 或 pitch / bearing
    const onDragMove = (e: MouseEvent): void => {
      if (!this._pitchDragActive || this._pitchDragLastPt === null || dragMode === 'none') { return; }

      const dx = e.clientX - this._pitchDragLastPt[0];
      const dy = e.clientY - this._pitchDragLastPt[1];
      this._pitchDragLastPt = [e.clientX, e.clientY];

      // 无有效增量时跳过（避免触发无意义的 move/zoom 事件）
      if (dx === 0 && dy === 0) { return; }

      dragDistancePx += Math.hypot(dx, dy);
      if (dragButton === RIGHT_BUTTON && dragDistancePx >= RIGHT_DRAG_SUPPRESS_PX) {
        suppressNextContextMenu = true;
      }

      if (dragMode === 'zoom') {
        if (dy === 0 || zoomAnchorPt === null) { return; }
        const rect = canvas.getBoundingClientRect();
        const viewportHeight = Math.max(1, rect.height > 0 ? rect.height : canvas.clientHeight || 1);
        // 对标 Cesium handleZoom 符号约定：diff = endY - startY；向下拖（dy > 0）放大，向上拖（dy < 0）缩小
        const ratio = Math.max(-RIGHT_DRAG_MAX_RATIO, Math.min(RIGHT_DRAG_MAX_RATIO, dy / viewportHeight));
        const zoomDelta = ratio * RIGHT_DRAG_ZOOM_FACTOR;
        if (zoomDelta !== 0) {
          this._applyGesture(zoomAnchorPt, zoomAnchorPt, this.getZoom() + zoomDelta);
        }
        return;
      }

      const maxPitchDeg = this._maxPitchRadians * RAD2DEG;
      if (!Number.isFinite(maxPitchDeg) || maxPitchDeg <= 0) {
        endDrag();
        return;
      }

      // 按视口比例限制单次事件最大位移，防止离屏指针跳变一步将倾角推至地平线极值。
      const rect = canvas.getBoundingClientRect();
      const viewportWidth = Math.max(1, rect.width > 0 ? rect.width : canvas.clientWidth || 1);
      const viewportHeight = Math.max(1, rect.height > 0 ? rect.height : canvas.clientHeight || 1);
      const maxStepX = Math.max(TILT_DRAG_MIN_STEP_PX, viewportWidth * TILT_DRAG_MAX_RATIO);
      const maxStepY = Math.max(TILT_DRAG_MIN_STEP_PX, viewportHeight * TILT_DRAG_MAX_RATIO);
      const clampedDx = Math.max(-maxStepX, Math.min(maxStepX, dx));
      const clampedDy = Math.max(-maxStepY, Math.min(maxStepY, dy));

      // dy > 0 (drag down) → pitch 增大（趋向地平线）；dy < 0 (drag up) → pitch 减小
      const newPitchDeg = clampPitchDeg(
        this.getPitch() + clampedDy * PITCH_SENSITIVITY_DEG,
        maxPitchDeg,
      );

      // dx > 0 (drag right) → bearing 增大（顺时针）；dx < 0 → bearing 减小
      const newBearingDeg = normalizeBearingDeg(
        this.getBearing() + clampedDx * BEARING_SENSITIVITY_DEG,
      );

      // 使用公共 API 更新权威状态（jumpTo 接受弧度制）
      this.jumpTo({
        pitch: newPitchDeg * DEG2RAD,
        bearing: newBearingDeg * DEG2RAD,
      });
    };

    // 对应按键释放 → 结束拖拽
    const onDragEnd = (e: MouseEvent): void => {
      if (e.button !== dragButton) { return; }
      endDrag();
    };

    // 右键拖拽期间或刚完成右键拖拽时阻止浏览器上下文菜单，普通右键单击不阻止
    const onContextMenu = (e: Event): void => {
      const rightDragging = this._pitchDragActive && dragButton === RIGHT_BUTTON;
      if (suppressNextContextMenu || rightDragging) {
        e.preventDefault();
        suppressNextContextMenu = false;
      }
    };

    canvas.addEventListener('mousedown', onMouseDown);
    canvas.addEventListener('contextmenu', onContextMenu);

    // 存储清理函数，供 remove() 销毁时调用
    this._pitchDragCleanup = (): void => {
      canvas.removeEventListener('mousedown', onMouseDown);
      canvas.removeEventListener('contextmenu', onContextMenu);
      suppressNextContextMenu = false;
      // 若拖拽中被销毁，也需移除 window 监听
      endDrag();
    };
  }

  /**
   * 销毁 Map25D 并释放 2.5D 专属资源（中键拖拽监听器）。
   * 调用后地图不可再用。
   *
   * @stability stable
   *
   * @example
   * map.remove();
   */
  // ==================== 屏幕反投影（考虑 pitch/bearing） ====================
  //
  // Map2D 的 unproject 是纯正交反投影，无法处理 pitch 与 bearing。2.5D
  // 场景下必须用 inverseVPMatrix 做真正的屏幕射线与地面平面的相交，
  // 否则拖拽时屏幕 Y 方向像素变化对应的 lat 变化会被严重低估，造成
  // "只能左右拖不能上下拖"的假象。

  /**
   * 为基类的 jumpTo 和动画统一提供透视视角约束。
   * @returns 配置的最大俯仰角，弧度
   * @example this._maxPitchRadians
   * @stability internal
   */
  protected override get _maxPitchRadians(): number {
    return this._maxPitch * DEG2RAD;
  }

  protected override _usesUnifiedTerrain(): boolean { return true; }

  private _terrainSource = (): TerrainSurfaceSource | null => {
    for (const layer of this._layerInstances.values()) {
      if (layer.type === 'cesium-terrain' && layer.visible && layer.opacity > 0) { return layer as TerrainElevationLayer; }
    }
    return null;
  };

  private _sourceElevation = (lng: number, lat: number): number | null => {
    const source = this._terrainSource();
    const elevation = source?.sampleElevation(lng, lat);
    return elevation == null ? null : elevation * source!.exaggeration;
  };

  private _sampleTerrain = (lng: number, lat: number): number | null => {
    for (const layer of this._layerInstances.values()) {
      if (layer.type !== 'raster' || !layer.visible || !('querySurfaceElevation' in layer)) { continue; }
      const rendered = (layer as RasterTileLayer).querySurfaceElevation(lng, lat);
      if (rendered !== null) { return rendered; }
    }
    return this._sourceElevation(lng, lat);
  };

  /**
   * 让业务标记与屏幕查询使用同一份地表过渡。
   * @returns 按经纬度采样的已绘制高程，单位米
   * @example this._layerElevation()
   * @stability internal
   */
  protected override _layerElevation(): (lng: number, lat: number) => number | null {
    return this._sampleTerrain;
  }

  /**
   * 以当前透视视图投影地表，包括第一帧之前或两次渲染之间的视图修改。
   * @param lngLat 经纬度，度
   * @returns 画布 CSS 像素
   * @example map.project([116.4, 39.9])
   * @stability stable
   */
  public override project(lngLat: [number, number]): [number, number] {
    if (!lngLat || !Number.isFinite(lngLat[0]) || !Number.isFinite(lngLat[1]) || Math.abs(lngLat[1]) > 90) {
      throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_VIEW, '投影经纬度非法', { lngLat });
    }
    return this._withCurrentCamera((camera, viewport) =>
      projectTerrainPoint(camera, viewport.width, viewport.height, lngLat, this._sampleTerrain));
  }

  /**
   * 反投影屏幕坐标，保留历史元组接口在天空方向返回中心的约定。
   * @param point - 画布 CSS 像素
   * @returns 经纬度（度）
   * @example map.unproject([600, 400])
   * @stability stable
   */
  public override unproject(point: [number, number]): [number, number] {
    return this._terrainHit(point, false) ?? this.getCenter();
  }

  /**
   * 为拖动、滚轮、双击提供局部位移增益受限的地面锚点。
   * @param point - 画布 CSS 像素
   * @returns 经纬度（度），未命中或临近地平线导致交点不稳定时返回 null
   * @example this._unprojectGround([600, 295])
   * @stability internal
   */
  protected override _unprojectGround(point: [number, number]): [number, number] | null {
    return this._terrainHit(point, true);
  }

  /**
   * 在同一相机快照上求交，仅手势校验交点的稳定性。
   * @param point - 画布 CSS 像素
   * @param gesture - 是否用于调整相机中心
   * @returns 命中坐标（度）或无可用交点
   * @example this._terrainHit([600, 296], false)
   */
  private _terrainHit(point: [number, number], gesture: boolean): [number, number] | null {
    // 滚轮和拖动可发生在同一渲染帧中，必须按最新中心和缩放重建相机。
    if (!point || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) {
      throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_VIEW, '反投影屏幕坐标非法', { point });
    }
    return this._withCurrentCamera((camera, viewport) => {
      const hit = unprojectTerrainPoint(camera, viewport.width, viewport.height, point, this._sampleTerrain);
      if (!gesture || !hit) return hit;
      return isStableTerrainAnchor(camera, viewport, point, hit, this._sampleTerrain) ? hit : null;
    });
  }

  // ==================== 地形接管底图渲染 ====================
  //
  // 2.5D 的 raster 始终只绘制统一地表；cesium-terrain 只提供高程。
  // 没有高程数据时，同一地表网格的高度为零。

  protected override _createLayerInstance(spec: LayerSpec): void {
    super._createLayerInstance(spec);
    this._syncRasterRenderState();
  }

  public override removeLayer(id: string): this {
    super.removeLayer(id);
    this._syncRasterRenderState();
    return this;
  }

  /** Every raster is draped over one surface; the terrain layer only supplies heights. */
  private _syncRasterRenderState(): void {
    for (const layer of this._layerInstances.values()) {
      if (layer.type === 'raster' && 'setTerrainSource' in layer) {
        (layer as RasterTileLayer).setTerrainSource(this._terrainSource, this._terrainBudget, this._terrainLight);
      }
    }
  }

  public override remove(): void {
    // 清理 2.5D 专属交互监听器
    if (this._pitchDragCleanup !== null) {
      this._pitchDragCleanup();
      this._pitchDragCleanup = null;
    }
    this._pitchDragActive = false;
    this._pitchDragLastPt = null;
    // 调用父类销毁（GPU 资源 / 图层 / Map2D 交互 / 事件）
    super.remove();
    if (this._terrainFrame) {
      this._cameraPool.release(this._terrainFrame);
      this._terrainFrame = null;
    }
    this._cameraState = null;
    this._cameraPool.clear();
    this._cam25d.destroy();
  }

  // ==================== 透视投影覆盖 ====================

  /**
   * 覆盖 Map2D 的正交 CameraState，改为使用 Camera25D 的透视 Reversed-Z 投影。
   *
   * 流程：
   * 1. 从 Map2D 公共 API 读取当前 center/zoom/bearing/pitch
   * 2. 通过 Camera25D.jumpTo 同步状态
   * 3. Camera25D.update 生成相机相对世界像素空间的透视 VP 矩阵
   * 4. 将该矩阵直接交给使用相机相对顶点坐标的图层
   *
   * @param forCoverage 首轮调度使用源高度，定格地表后按实际渲染面求最终相机。
   * @returns CameraState 快照（vpMatrix 为相机相对透视投影）
   * @example this._computeCameraState()
   * @stability internal
   */
  protected override _computeCameraState(forCoverage = false): CameraState {
    const frame = this._cameraPool.acquire();
    try {
      const camera = this._cameraForView(frame, this._viewport25D(), this.getCenter(), this.getZoom(), forCoverage);
      if (this._terrainFrame) this._cameraPool.release(this._terrainFrame);
      this._terrainFrame = frame;
      return camera;
    } catch (error) {
      this._cameraPool.release(frame);
      throw error;
    }
  }

  /**
   * 使用实际画布缓冲区计算受 maxPixelRatio 限制的尺寸。
   * @returns 与本次屏幕计算共享的视口
   * @example this._viewport25D()
   */
  private _viewport25D(): Viewport {
    const rect = this._canvas.getBoundingClientRect();
    const width = Math.max(1, rect.width), height = Math.max(1, rect.height);
    const physicalWidth = this._canvas.width, physicalHeight = this._canvas.height;
    return { width, height, physicalWidth, physicalHeight, pixelRatio: physicalWidth / width };
  }

  /**
   * 同步计算查询结果，独立于上一帧的渲染快照。
   * @param read 在本次调用内使用相机和视口，禁止保留引用
   * @returns 查询结果
   * @example this._withCurrentCamera(camera => camera.pitch)
   */
  private _withCurrentCamera<T>(read: (camera: CameraState, viewport: Viewport) => T): T {
    const frame = this._cameraPool.acquire();
    try {
      const viewport = this._viewport25D();
      return read(this._cameraForView(frame, viewport, this.getCenter(), this.getZoom()), viewport);
    } finally {
      this._cameraPool.release(frame);
    }
  }

  /**
   * 用同一地形采样、碰撞规则和透视投影计算渲染与交互相机。
   * @param frame 独占快照存储
   * @param viewport 当前视口
   * @param center 注视点经纬度，度
   * @param zoom 连续缩放级别
   * @param forCoverage 只在网格准备前使用原始高程安排覆盖。
   * @returns 已考虑碰撞与高程的相机
   * @example this._cameraForView(frame, viewport, [116, 40], 12)
   */
  private _cameraForView(frame: TerrainCameraFrame, viewport: Viewport, center: [number, number], zoom: number,
    forCoverage = false): CameraState {
    // 使用未约束的用户目标。退出山脊后仍可恢复原俯仰，不把碰撞结果再写回目标。
    const view = super.camera;
    this._cam25d.jumpTo({ center, zoom, bearing: view.getBearing(), pitch: view.getPitch() });
    const source = this._terrainSource();
    const elevationRange: readonly [number, number] = source
      ? [source.elevationRange[0] * source.exaggeration, source.elevationRange[1] * source.exaggeration] : [0, 0];
    // 初步覆盖不跟随正在过渡的网格，防止 LOD 反馈。绘制和交互对准实际表面，
    // 眼点和近裁剪面也使用同一份高度。超出网格的点由 _sampleTerrain 回退到数据源。
    const sample = forCoverage ? this._sourceElevation : this._sampleTerrain;
    return constrainCameraToTerrain(this._cam25d.update(0, viewport), viewport, sample, elevationRange, sample, frame);
  }

  // ==================== 2.5D 公共 API ====================

  /**
   * 获取当前透视视锥覆盖的墨卡托地表范围，日期线附近使用连续经度。
   * @returns 可见地表包围盒，度
   * @example map.getBounds()
   * @stability stable
   */
  public override getBounds(): BBox2D {
    return this._withCurrentCamera((camera, viewport) =>
      terrainBounds(camera, viewport, this._terrainSource() ? this._sampleTerrain : undefined));
  }

  /**
   * 为 fitBounds 和 setBounds 计算保留俯仰及方位的目标视图。
   * @param bounds 经纬度范围，度
   * @param padding 四边留白，CSS 像素
   * @param maxZoom 此次适配的缩放上限
   * @returns 可直接应用或用作动画终点的中心和缩放
   * @example this._fitView(bounds, { left: 120 })
   * @stability internal
   */
  protected override _fitView(bounds: BBox2D, padding?: PaddingOptions, maxZoom = this._maxZoom):
    { center: [number, number]; zoom: number } {
    if (!Number.isFinite(maxZoom)) {
      throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_VIEW, '缩放上限必须为有限数', { maxZoom });
    }

    // 候选中心可重复试算，直到父类一次性应用结果才向用户发布移动事件。
    const viewport = this._viewport25D();
    const frame = this._cameraPool.acquire();
    try {
      const view = fitTerrainBounds(bounds, viewport,
        [padding?.top ?? 0, padding?.right ?? 0, padding?.bottom ?? 0, padding?.left ?? 0],
        this._minZoom, Math.max(this._minZoom, Math.min(maxZoom, this._maxZoom)),
        (center, zoom) => this._cameraForView(frame, viewport, center, zoom),
        this._terrainSource() ? this._sampleTerrain : undefined);
      if (!view) {
        throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_VIEW, '目标范围或可用视口无效', { bounds, padding });
      }
      return view;
    } finally {
      this._cameraPool.release(frame);
    }
  }

  /**
   * 同步暴露当前地形约束后的实际俯仰角。
   * @returns 相机访问器，方向角使用弧度
   * @example map.camera.getPitch()
   * @stability stable
   */
  public override get camera(): Map2D['camera'] {
    return { ...super.camera, getPitch: () => this._withCurrentCamera(camera => camera.pitch) };
  }

  /**
   * 返回当前俯仰角（度）。
   *
   * @returns 俯仰角 [0, maxPitch]
   *
   * @example
   * const p = map.getPitch();
   */
  public getPitch(): number {
    // Map2D 内部为弧度；对外转换为度
    return this.camera.getPitch() * RAD2DEG;
  }

  /**
   * 设置俯仰角（度），可选动画。
   *
   * @param pitch - 目标俯仰角（度）
   * @param options - 动画选项
   * @returns this
   *
   * @example
   * map.setPitch(60, { duration: 500 });
   */
  public setPitch(pitch: number, options?: AnimationOptions): this {
    const pDeg = clampPitchDeg(pitch, this._maxPitch);
    const rad = pDeg * DEG2RAD;
    const duration = options?.duration ?? 0;
    if (!Number.isFinite(duration) || duration < 0) {
      throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_VIEW, '动画 duration 非法', { duration });
    }
    if (duration === 0) {
      this.jumpTo({ pitch: rad });
      return this;
    }
    // 使用 flyTo 保持与 Map2D 相机动画一致
    this.flyTo({
      pitch: rad,
      duration,
      easing: options?.easing,
    });
    return this;
  }

  /**
   * 返回当前方位角（度），范围 [0, 360)。
   *
   * @returns 方位角（度）
   *
   * @example
   * map.getBearing();
   */
  public getBearing(): number {
    return normalizeBearingDeg(this.camera.getBearing() * RAD2DEG);
  }

  /**
   * 设置方位角（度），可选动画。
   *
   * @param bearing - 目标方位角（度）
   * @param options - 动画选项
   * @returns this
   *
   * @example
   * map.setBearing(90, { duration: 400 });
   */
  public setBearing(bearing: number, options?: AnimationOptions): this {
    const bDeg = normalizeBearingDeg(bearing);
    const rad = bDeg * DEG2RAD;
    const duration = options?.duration ?? 0;
    if (!Number.isFinite(duration) || duration < 0) {
      throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_VIEW, '动画 duration 非法', { duration });
    }
    if (duration === 0) {
      this.jumpTo({ bearing: rad });
      return this;
    }
    this.flyTo({
      bearing: rad,
      duration,
      easing: options?.easing,
    });
    return this;
  }

  /**
   * 旋转到指定方位角（度）。
   * 语义与 setBearing 相同，仅命名对标 MapLibre。
   *
   * @param bearing - 目标方位角（度）
   * @param options - 动画选项
   * @returns this
   *
   * @example
   * map.rotateTo(180, { duration: 800 });
   */
  public rotateTo(bearing: number, options?: AnimationOptions): this {
    return this.setBearing(bearing, options);
  }

  /**
   * 将方位角重置为 0°（正北）。
   *
   * @param options - 动画选项
   * @returns this
   *
   * @example
   * map.resetNorth({ duration: 300 });
   */
  public resetNorth(options?: AnimationOptions): this {
    return this.setBearing(0, options);
  }

  /**
   * 重置方位角为 0° 且俯仰为 0°。
   *
   * @param options - 动画选项
   * @returns this
   *
   * @example
   * map.resetNorthPitch({ duration: 400 });
   */
  public resetNorthPitch(options?: AnimationOptions): this {
    const duration = options?.duration ?? 0;
    if (!Number.isFinite(duration) || duration < 0) {
      throw new GeoForgeError(GeoForgeErrorCode.CONFIG_INVALID_VIEW, '动画 duration 非法', { duration });
    }
    if (duration === 0) {
      this.jumpTo({ bearing: 0, pitch: 0 });
      return this;
    }
    this.flyTo({
      bearing: 0,
      pitch: 0,
      duration,
      easing: options?.easing,
    });
    return this;
  }

  /**
   * 快速指北（与 resetNorth 相同，保留别名以兼容文档）。
   *
   * @param options - 动画选项
   * @returns this
   *
   * @example
   * map.snapToNorth();
   */
  public snapToNorth(options?: AnimationOptions): this {
    return this.resetNorth(options);
  }

  /**
   * 设置全局光照（合并到当前样式光照）。
   *
   * @param light - 部分或完整光照参数
   * @returns this
   *
   * @example
   * map.setLight({ anchor: 'map', intensity: 0.7 });
   * @stability experimental
   */
  public setLight(light: LightSpec): this {
    const next = compileLight(this._light, light);
    if (!next) return this;
    this._light = mergeLight(this._light, light);
    this._terrainLight = next;
    this._syncRasterRenderState();
    this.triggerRepaint();
    return this;
  }

  /**
   * 返回当前光照参数的浅拷贝。
   *
   * @returns 光照规格
   *
   * @example
   * const L = map.getLight();
   * @stability experimental
   */
  public getLight(): LightSpec {
    return mergeLight(this._light, {});
  }
}
