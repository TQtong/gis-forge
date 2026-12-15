// ============================================================
// runtime/index.ts — L3 调度层统一导出（Barrel Export）
// 导出 10 个模块的接口类型和工厂函数：
//   1.  ErrorRecovery      — 错误恢复
//   2.  RequestScheduler   — 网络请求调度
//   3.  WorkerPool         — Worker 任务池
//   4.  ResourceManager    — 资源管理
//   5.  MemoryBudget       — 内存预算
//   6.  TileScheduler      — 瓦片调度
//   7.  FrameScheduler     — 帧循环
//   8.  CameraController   — 相机控制器（含 Camera2D）
//   9.  Camera3D           — 3D 相机
//   10. ViewMorph          — 视图过渡
// ============================================================

export type { ErrorCategory, ErrorEvent, RetryPolicy, ErrorRecovery } from './error-recovery.ts';
export { createErrorRecovery } from './error-recovery.ts';
export { DeviceRecovery, type DeviceRecoveryHooks } from './device-recovery.ts';
export type { LayerBufferResources, RenderResourceServices, RenderResourceScope } from './render-resources.ts';
export { createLayerBufferResources, createLayerShaderServices, createRenderResourceScope } from './render-resources.ts';
export { createPerformanceManager, PerformanceManagerError, PerformanceManagerErrorCode } from './performance-manager.ts';
export type { PerformanceManager } from './performance-manager.ts';
export { GlobePerformanceController } from './globe-performance.ts';
export type { GlobePerformanceControls, GlobePerformanceHost } from './globe-performance.ts';
export type { SimulationClock } from './simulation-clock.ts';
export { createSimulationClock, readSimulationDate } from './simulation-clock.ts';
export { GlobeMoonTexture } from './globe-moon-texture.ts';
export { GlobeStarCatalog } from './globe-star-catalog.ts';
export { GlobeAtmosphere } from './globe-atmosphere.ts';

export type { RequestConfig, RequestPriority, ScheduledRequest, RequestScheduler } from './request-scheduler.ts';
export { createRequestScheduler } from './request-scheduler.ts';

export type { WorkerTaskType, WorkerTask, WorkerTaskResult, WorkerPoolConfig, WorkerPool } from './worker-pool.ts';
export type { ParsedGeoJSON } from './geojson-parser.ts';
export { createWorkerPool } from './worker-pool.ts';

export type {
  WorkerInboundMessage,
  WorkerOutboundSuccess,
  WorkerOutboundFailure,
  WorkerOutboundMessage,
} from './worker-entry.ts';
export { handleWorkerMessage, installWorkerOnMessageHandler } from './worker-entry.ts';

export type { ResourceType, ResourceState, Resource, ResourceManager } from './resource-manager.ts';
export { createResourceManager } from './resource-manager.ts';

export type {
  MemoryBudgetConfig,
  MemorySnapshot,
  EvictionResult,
  MemoryBudget,
  MemoryBudgetCheckOptions,
  CameraHistoryEntry,
  CameraDirectionEstimate,
  PredictiveEvictionStats,
} from './memory-budget.ts';
export { createMemoryBudget } from './memory-budget.ts';

export type {
  TileState,
  TilePriority,
  TileLodConfig,
  TileSchedulerConfig,
  TileSourceOptions,
  TileScheduleResult,
  TileScheduler,
} from './tile-scheduler.ts';
export { createTileScheduler, computeTilePriority, computeTileZoomAtDistance } from './tile-scheduler.ts';

export type { FramePhase, FrameCallback, FrameScheduler } from './frame-scheduler.ts';
export { createFrameScheduler } from './frame-scheduler.ts';

export type { CameraType, CameraConstraints, CameraAnimation, CameraController } from './camera-controller.ts';
export { createCamera2D } from './camera-controller.ts';

// Camera3D 的唯一公共入口是 @gis-forge/camera-3d；runtime 中的旧轨道实现
// 保留为迁移参考，但不再从 barrel 暴露，避免两套同名 API 产生不同姿态语义。

export type { ViewMode, ViewMorphOptions, ViewMorphAnimation, ViewMorph } from './view-morph.ts';
export { createViewMorph } from './view-morph.ts';

// ============================================================
// L3 全局初始化便捷函数
// ============================================================

import { createErrorRecovery } from './error-recovery.ts';
import { createRequestScheduler } from './request-scheduler.ts';
import { createWorkerPool } from './worker-pool.ts';
import { createResourceManager } from './resource-manager.ts';
import { createMemoryBudget } from './memory-budget.ts';
import { createTileScheduler } from './tile-scheduler.ts';
import { createFrameScheduler } from './frame-scheduler.ts';
import { createCamera2D } from './camera-controller.ts';
import { createViewMorph } from './view-morph.ts';

import type { ErrorRecovery } from './error-recovery.ts';
import type { RequestScheduler } from './request-scheduler.ts';
import type { WorkerPool } from './worker-pool.ts';
import type { ResourceManager } from './resource-manager.ts';
import type { MemoryBudget } from './memory-budget.ts';
import type { TileScheduler } from './tile-scheduler.ts';
import type { FrameScheduler } from './frame-scheduler.ts';
import type { CameraController } from './camera-controller.ts';
import type { ViewMorph } from './view-morph.ts';

/**
 * L3 全局初始化结果。
 */
export interface L3Context {
  readonly errorRecovery: ErrorRecovery;
  readonly requestScheduler: RequestScheduler;
  readonly workerPool: WorkerPool;
  readonly resourceManager: ResourceManager;
  readonly memoryBudget: MemoryBudget;
  readonly tileScheduler: TileScheduler;
  readonly frameScheduler: FrameScheduler;
  readonly camera: CameraController;
  readonly viewMorph: ViewMorph;
}

/**
 * 初始化 L3 调度层的所有模块。
 *
 * @returns L3Context
 *
 * @example
 * const l3 = await initializeL3();
 * l3.frameScheduler.start();
 */
export async function initializeL3(): Promise<L3Context> {
  // 1. ErrorRecovery — 最先，其他模块的错误汇报给它
  const errorRecovery = createErrorRecovery();

  // 2. RequestScheduler — 依赖 ErrorRecovery
  const requestScheduler = createRequestScheduler({}, errorRecovery);

  // 3. WorkerPool — 独立（MVP 模拟版）
  const workerPool = createWorkerPool();
  await workerPool.initialize({ workerCount: 2, maxQueueSize: 100, taskTimeout: 30000 });

  // 4. ResourceManager — 独立
  const resourceManager = createResourceManager();

  // 5. MemoryBudget — 独立
  const memoryBudget = createMemoryBudget();

  // 6. TileScheduler — 独立
  const tileScheduler = createTileScheduler();

  // 7. FrameScheduler — 独立
  const frameScheduler = createFrameScheduler();

  // 8. CameraController（默认 2D）
  const camera = createCamera2D();

  // 9. ViewMorph
  const viewMorph = createViewMorph();

  return {
    errorRecovery,
    requestScheduler,
    workerPool,
    resourceManager,
    memoryBudget,
    tileScheduler,
    frameScheduler,
    camera,
    viewMorph,
  };
}
