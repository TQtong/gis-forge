/**
 * @packageDocumentation
 * @module @gis-forge/preset-3d
 * @description
 * **preset-3d**（L6）对外桶：导出 {@link Globe3D} 主类、构造选项、渲染统计类型，
 * 场景使用有限 Reversed-Z；旧对数深度工具仅保留为废弃兼容入口，
 * 新图层直接使用相同的反向投影矩阵，不再额外变换裁剪深度。
 *
 * 实现拆分为 `globe-*.ts` 子模块（常量、缓冲、GPU、相机、瓦片、交互等），主类见 {@link file://./globe-3d.ts}。
 *
 * @example
 * ```ts
 * import { Globe3D, computeLogDepthBufFC } from '@gis-forge/preset-3d';
 * ```
 */

// ============================================================
// @gis-forge/preset-3d — 包公共入口（桶导出）
// 聚合 Globe3D 核心类、对数深度辅助与相关类型。
// ============================================================

export {
    /** 3D 数字地球主类（WebGPU + Camera3D + 瓦片） */
    Globe3D,
    /** @deprecated 仅保留旧数学调用；当前 Globe 不使用对数系数。 */
    computeLogDepthBufFC,
    /** @deprecated 保留签名的恒等兼容钩子，不修改反向裁剪坐标。 */
    LOG_DEPTH_WGSL,
} from './globe-3d.ts';

export type {
    /** 构造 {@link Globe3D} 时的选项（容器、影像、交互、初始相机） */
    Globe3DOptions,
    /** WGS84 点实体描述。模型、标牌和标签仍显式拒绝。 */
    EntitySpec,
    /** 上一帧瓦片数、缓存量、draw call、帧时间 */
    GlobeRendererStats,
} from './globe-3d.ts';

export type { GlobeEffectsFrameContext, GlobeEffectsFrameInput, GlobeHistoryInvalidation, GlobeAtmosphereLUTDebugViews } from '../../core/src/index.ts';
export type { CloudDensityProfileOptions, CloudLayerOptions, GlobeAtmosphereLUTDebugName, GlobeEffectsQuality, GlobeEffectsStatus, GlobeEffectsOptions, GlobeEffectsUpdate,
  GlobeEffectsPassStats, GlobeEffectsStats } from '../../core/src/index.ts';
export type { DeviceRecoveryStatus } from '../../core/src/index.ts';
export type { GlobeImageryTileEvent, GlobeImageryTileErrorEvent } from './globe-types.ts';
export type { GlobePointStyle } from '../../globe/src/index.ts';
export type { PerformanceBudget, PerformanceDowngrade, GlobeEffectsPassState, GlobeEffectsAssetStats } from '../../core/src/index.ts';
export type { GlobePerformanceControls } from '../../runtime/src/index.ts';
export { UnifiedEffects } from './unified-effects.ts';
export type { UnifiedEffectsOptions } from './unified-effects.ts';
