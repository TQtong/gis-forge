// ============================================================
// unified-custom-layer.ts — L4 统一多维自定义 WebGPU 图层契约
// 职责：允许自定义原生 WebGPU 图层（含前置 GPU Compute 通道）直接接入
//       MapFull 统一 2D / 2.5D / 3D 渲染帧，共享同一深度缓冲（有限 Reversed-Z）、
//       颜色附件、Color-ID 拾取附件与 UnifiedStyle 投影参数。
// 依赖：仅引用 L0 类型与同层 scene 契约，零跨层违例。
// ============================================================

import type { Feature } from '../../core/src/types/feature.ts';
import type { Layer } from './scene-graph.ts';
import type { UnifiedStyle } from './unified-draw.ts';

/**
 * 统一多维自定义 WebGPU 图层契约（供 `MapFull.addCustomLayer()` 挂载）。
 *
 * 与内置 `UnifiedLayer` 共用同一个 `UnifiedFrame` 渲染通道：
 * - 颜色附件：`rgba8unorm`（预乘 alpha）
 * - 拾取附件：`rgba8unorm`（RGB8 编码 1..16777215 要素 token，0 为背景）
 * - 深度附件：`depth32float`（有限远平面 Reversed-Z，`clear = 0.0`，不透明用 `greater`，透明用 `greater-equal`）
 *
 * 所有 GPU Buffer / Texture / Pipeline 仍必须经由 `onAdd(ctx)` 注入的
 * `ctx.renderServices`（L1 `BufferPool` / `TextureManager` / `GPUUploader` 与
 * L2 `ShaderAssembler` / `PipelineCache`）统一管理，禁止绕过资源体系。
 *
 * @stability experimental
 */
export interface UnifiedCustomLayer extends Layer {
  /** 图层类型固定为 `'custom'`，用于与内置矢量/栅格/地形图层区分。 */
  readonly type: 'custom';

  /**
   * 当前是否需要连续动画帧驱动（例如降雨粒子、水面波浪、泄洪水流运动中）。
   * 返回 `true` 时 `MapFull` 会持续请求下一帧重绘；返回 `false` 时恢复按需渲染以节约功耗。
   */
  readonly needsContinuousRender: boolean;

  /**
   * 本图层占用的最大局部拾取 token 数量（正整数，不含背景 0）。
   * 引擎将为其分配不冲突的 `[pickTokenBase + 1, pickTokenBase + pickTokenCount]` 区间。
   * 缺省或为 `0` 表示不参与 Color-ID 拾取。
   */
  readonly pickTokenCount?: number;

  /**
   * 可选 GPU Compute 阶段编码入口，在主场景 `world` RenderPass 之前、同一 CommandEncoder 内执行。
   * 适用于粒子物理更新（降雨、泄洪水花/水雾）、GPU 视锥剔除或高度场计算。
   *
   * @param encoder - 当前帧共享命令编码器
   * @param style - 当前帧统一多维投影与光照上下文
   * @param deltaTime - 距离上一帧的安全时间步长（秒，已钳制在 `[0, 0.1]`）
   */
  encodeCompute?(encoder: GPUCommandEncoder, style: UnifiedStyle, deltaTime: number): void;

  /**
   * 主场景 RenderPass 绘制编码入口。
   * 必须输出至与 `UnifiedFrame` 匹配的 MRT 目标（`color` + `identity`）并遵守有限 Reversed-Z。
   *
   * @param pass - 主场景 `GPURenderPassEncoder`
   * @param style - 当前帧统一多维投影、ENU 基底、曲率/透视权重与太阳光照
   * @param pickTokenBase - 本帧分配给该图层的拾取 ID 基址偏移（局部 token `k >= 1` 写入 `pickTokenBase + k`）
   */
  encodeUnified(pass: GPURenderPassEncoder, style: UnifiedStyle, pickTokenBase: number): void;

  /**
   * 可选拾取反查：当 `queryRenderedFeatures` 命中本图层 token 区间时，
   * 将局部 1-based token（`hitToken - pickTokenBase`）还原为标准 GeoJSON `Feature`。
   *
   * @param localToken - 1-based 局部拾取编号
   * @returns 对应的地理/工程要素，未匹配返回 `null`
   */
  resolvePickedFeature?(localToken: number): Feature | null;
}

/**
 * 运行时类型守卫：判断任意 `Layer` 实例是否实现了 {@link UnifiedCustomLayer} 契约。
 * 用于 `MapFull` 帧循环与拾取路径安全分流，避免类型断言掩盖缺损实现。
 *
 * @param layer - 待检测图层对象
 * @returns 若满足 `type === 'custom'` 且具备 `encodeUnified` 方法则返回 `true`
 *
 * @example
 * if (isUnifiedCustomLayer(layer)) {
 *   layer.encodeUnified(pass, style, pickOffset);
 * }
 * @stability experimental
 */
export function isUnifiedCustomLayer(layer: unknown): layer is UnifiedCustomLayer {
  if (layer === null || layer === undefined || typeof layer !== 'object') {
    return false;
  }
  const candidate = layer as Partial<UnifiedCustomLayer>;
  // 校验必需的类型标签、唯一标识与统一绘制回调，确保热路径调用安全
  return (
    candidate.type === 'custom' &&
    typeof candidate.id === 'string' &&
    candidate.id.length > 0 &&
    typeof candidate.encodeUnified === 'function' &&
    typeof candidate.onAdd === 'function' &&
    typeof candidate.onRemove === 'function' &&
    typeof candidate.onUpdate === 'function'
  );
}
