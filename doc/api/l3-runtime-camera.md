# GIS-Forge API 参考 — L3 调度、相机与视图变形

> 帧调度器、瓦片/请求调度、WorkerPool、内存预算、2D/2.5D/3D 相机与连续 ViewMorph。

> 本文档由 `npm run docs:api`（`scripts/generate-api-docs.ts`）直接基于 TypeScript 源码 AST 自动生成，禁止手动篡改。

## 包索引

| 包名 | 架构层 | 公共符号数 | 职责说明 |
| --- | --- | ---: | --- |
| [`@gis-forge/runtime`](#gis-forgeruntime) | `L3` | 84 | 帧循环、瓦片/请求调度、Worker 任务池、内存预算、性能降级与设备恢复 |
| [`@gis-forge/camera-2d`](#gis-forgecamera-2d) | `L3` | 4 | 2D 平面正交投影相机与视口坐标逆变换 |
| [`@gis-forge/camera-25d`](#gis-forgecamera-25d) | `L3` | 11 | 2.5D 透视倾斜相机（Pitch 0–85° / Bearing 旋转 / 视锥计算） |
| [`@gis-forge/camera-3d`](#gis-forgecamera-3d) | `L3` | 8 | 3D 椭球轨道与飞行相机（有限 Reversed-Z 与近地面碰撞保护） |
| [`@gis-forge/view-morph`](#gis-forgeview-morph) | `L3` | 15 | 2D ↔ 2.5D ↔ 3D 连续无跳变视图变形相机与锚点拖拽求解器 |

---

## `@gis-forge/runtime`

- **架构层**: `L3`（分组 `L3`）
- **入口文件**: [`src/packages/runtime/src/index.ts`](../../src/packages/runtime/src/index.ts)
- **职责**: 帧循环、瓦片/请求调度、Worker 任务池、内存预算、性能降级与设备恢复

### `DeviceRecovery` `class` `@experimental`

Own serialized rebuilds, bounded retries, cancellation and truthful readiness.

```ts
class DeviceRecovery
```

源码定位: [`src/packages/runtime/src/device-recovery.ts#L42`](../../src/packages/runtime/src/device-recovery.ts#L42)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(hooks: DeviceRecoveryHooks, bus: InternalBus, policy?: Partial<RetryPolicy>)` |  |
| `status` | `getter` | `get status(): DeviceRecoveryStatus` | Independent immutable state; no GPU readiness inferred from configuration. |
| `isReady` | `getter` | `get isReady(): boolean` | Allocation-free submission gate for the host RAF. |
| `start` | `method` | `start(): Promise<void>` | Start initialization, await an existing recovery, or explicitly retry a terminal error. |
| `lost` | `method` | `lost(message: string): void` | Stop the lost generation immediately and rebuild without changing CPU targets. |
| `destroy` | `method` | `destroy(): void` | Cancel timers/builds and release all generation resources exactly once. |

**示例**:

```ts
const recovery = new DeviceRecovery(hooks, bus); await recovery.start();
```

### `GlobeAtmosphere` `class` `@internal`

Own complete LUT candidates and retain the last valid set during parameter changes.

```ts
class GlobeAtmosphere
```

源码定位: [`src/packages/runtime/src/globe-atmosphere.ts#L12`](../../src/packages/runtime/src/globe-atmosphere.ts#L12)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(device: GPUDevice, makeScope: ()=>RenderResourceScope, changed: ()=>void, failed: (error:GeoForgeError)=>void)` |  |
| `renderer` | `getter` | `get renderer(): GlobePhysicalAtmosphere\|null` | Complete renderer or null, never a partially generated set. |
| `effectiveQuality` | `getter` | `get effectiveQuality(): GlobeEffectsQuality\|null` | Actual active finite-segment sampling quality. |
| `canDisable` | `getter` | `get canDisable(): boolean` | Whether budget can suspend currently active work. |
| `status` | `getter` | `get status(): GlobeEffectsPassState` | Independent snapshot whose node id matches actual RenderGraph measurements. |
| `configure` | `method` | `configure(options: GlobeEffectsOptions): void` | Apply the current target; camera, time, resize and query controls never regenerate physical tables. |
| `setBudgetEnabled` | `method` | `setBudgetEnabled(enabled: boolean): void` | Suspend/rebuild real resources without overwriting the saved target. |
| `retry` | `method` | `retry(): void` | Explicit bounded retry; unchanged frame inputs never retry a failed generation. |
| `destroy` | `method` | `destroy(): void` | Cancel and release this complete device generation. |

**示例**:

```ts
new GlobeAtmosphere(device,makeScope,changed,failed);
```

### `GlobeMoonTexture` `class` `@experimental`

Load the lunar map independently of base Globe readiness and fence asynchronous publication.

```ts
class GlobeMoonTexture
```

源码定位: [`src/packages/runtime/src/globe-moon-texture.ts#L18`](../../src/packages/runtime/src/globe-moon-texture.ts#L18)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(device: GPUDevice, makeScope: () => RenderResourceScope, url: string, changed: () => void, failed: (error: GeoForgeError) => void)` |  |
| `view` | `getter` | `get view(): GPUTextureView \| null` | Current borrowed view; pending and disabled assets expose no texture. |
| `status` | `getter` | `get status(): GlobeEffectsAssetStats` | Independent query snapshot; frame updates do not allocate snapshots. |
| `setEnabled` | `method` | `setEnabled(enabled: boolean): void` | Apply visibility once; unchanged targets do no work. |
| `retry` | `method` | `retry(): void` | Retry an explicitly requested failed asset, never an unbounded frame retry. |
| `destroy` | `method` | `destroy(): void` | Cancel fetch/decode and release all owners. |

**示例**:

```ts
const moon = new GlobeMoonTexture(device, makeScope, url, changed, failed);
```

### `GlobePerformanceController` `class` `@internal`

Register only capabilities wired into the current production renderer.
Unsupported MSAA, label and shadow switches do not produce pretend downgrade records.

```ts
class GlobePerformanceController implements GlobePerformanceControls
```

源码定位: [`src/packages/runtime/src/globe-performance.ts#L23`](../../src/packages/runtime/src/globe-performance.ts#L23)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(host: GlobePerformanceHost, budget?: Partial<PerformanceBudget>)` |  |
| `budget` | `getter` | `get budget(): PerformanceBudget` | Resolved independent measurement limits. |
| `renderScale` | `getter` | `get renderScale(): number` | Current output scale. |
| `isAdaptiveEnabled` | `getter` | `get isAdaptiveEnabled(): boolean` | Whether new measurements can change execution. |
| `activeDowngrades` | `getter` | `get activeDowngrades(): PerformanceManager['activeDowngrades']` | Actual successfully applied capabilities. |
| `setAdaptiveEnabled` | `method` | `setAdaptiveEnabled(enabled: boolean): void` | Disable restores requested output and pass targets. |
| `evaluate` | `method` | `evaluate(sample: PerformanceSample): void` | Consume one settled submission. |
| `reset` | `method` | `reset(): void` | Restore before destroying the old device owners. |

**示例**:

```ts
const control = new GlobePerformanceController(host, budget);
```

### `GlobeStarCatalog` `class` `@experimental`

Version-fenced star asset owner.

```ts
class GlobeStarCatalog
```

源码定位: [`src/packages/runtime/src/globe-star-catalog.ts#L32`](../../src/packages/runtime/src/globe-star-catalog.ts#L32)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(device: GPUDevice, makeScope: () => RenderResourceScope, url: string, sky: BufferHandle, changed: () => void, failed: (error: GeoForgeError) => void)` |  |
| `renderer` | `getter` | `get renderer(): GlobeStarRenderer \| null` | Borrowed ready renderer, null when pending/disabled/failed. |
| `status` | `getter` | `get status(): GlobeEffectsAssetStats` | Independent lifecycle snapshot. |
| `setEnabled` | `method` | `setEnabled(enabled: boolean): void` | Apply visibility without unchanged-frame work. |
| `retry` | `method` | `retry(): void` | Explicit bounded retry of a failed asset. |
| `destroy` | `method` | `destroy(): void` | Cancel all work and dispose this device generation. |

**示例**:

```ts
new GlobeStarCatalog(device,makeScope,url,sky,changed,failed);
```

### `PerformanceManagerError` `class`

Compatibility class; all failures now also satisfy the canonical GeoForgeError contract.

```ts
class PerformanceManagerError extends GeoForgeError
```

源码定位: [`src/packages/runtime/src/performance-manager.ts#L14`](../../src/packages/runtime/src/performance-manager.ts#L14)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(code: PerformanceManagerErrorCode, message: string, context: Record<string, unknown> = {}, cause?: unknown)` |  |

### `computeTilePriority` `function`

计算瓦片的多因子综合优先级（越大越应优先加载）。
SSE 项为 `sse / maxSSE`（钳制到 [0,1]）再乘 `priorityWeights.sse`；
可见性：与视锥相交为 1 否则 0，乘 `priorityWeights.visibility`；
缓存：已 resident（loaded/cached）为 1 否则 0，乘 `priorityWeights.cache`。

```ts
function computeTilePriority(tile: TileCoord, camera: CameraState, config: TileSchedulerConfig, metrics: { readonly sse: number; readonly intersectsFrustum: boolean; readonly inCache: boolean; }): number
```

源码定位: [`src/packages/runtime/src/tile-scheduler.ts#L571`](../../src/packages/runtime/src/tile-scheduler.ts#L571)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `tile` | `TileCoord` | 必填 | 瓦片坐标（保留用于未来扩展） |
| `camera` | `CameraState` | 必填 | 相机状态（保留用于未来真视锥测试；2D MVP 由调用方传入 metrics） |
| `config` | `TileSchedulerConfig` | 必填 | 含 `maxSSE` 与 `priorityWeights` |
| `metrics` | `{ readonly sse: number; readonly intersectsFrustum: boolean; readonly inCache: boolean; }` | 必填 | 当前瓦片的 SSE、与视锥相交、是否已缓存 |

**返回值**: `number` — 加权和

### `computeTileZoomAtDistance` `function`

按与中心的距离计算该位置应采样的整数 zoom（越远越低）。
公式：`clamp(centerZoom - floor(log2(distanceFromCenter / centerDistance)), centerZoom - maxLevels + 1, centerZoom)`。

```ts
function computeTileZoomAtDistance(centerZoom: number, distanceFromCenter: number, centerDistance: number, maxLevels: number): number
```

源码定位: [`src/packages/runtime/src/tile-scheduler.ts#L69`](../../src/packages/runtime/src/tile-scheduler.ts#L69)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `centerZoom` | `number` | 必填 | 视口中心处目标整数 zoom（与瓦片 z 一致） |
| `distanceFromCenter` | `number` | 必填 | 与中心 tile 的平面距离（与中心同 z 的 tile 单位，如欧氏距离） |
| `centerDistance` | `number` | 必填 | 参考距离；超过该距离后开始按 log2 降 zoom |
| `maxLevels` | `number` | 必填 | 允许的最大 zoom 跨度档位数（对应 `TileLodConfig.maxZoomLevelsOnScreen`） |

**返回值**: `number` — 建议的整数 zoom（已钳制）

**示例**:

```ts
computeTileZoomAtDistance(10, 4, 1, 4); // 较远 → 低于 10
```

### `createCamera2D` `function`

工厂：创建 2D 正交相机控制器（bearing/pitch 固定为 0）。

```ts
function createCamera2D(options?: { center?: [number, number]; zoom?: number; minZoom?: number; maxZoom?: number; maxBounds?: BBox2D; inertia?: boolean; inertiaDecay?: number; }): CameraController
```

源码定位: [`src/packages/runtime/src/camera-controller.ts#L1057`](../../src/packages/runtime/src/camera-controller.ts#L1057)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `{ center?: [number, number]; zoom?: number; minZoom?: number; maxZoom?: number; maxBounds?: BBox2D; inertia?: boolean; inertiaDecay?: number; }` | 可选 | 初始中心、缩放级别、约束与惯性参数 |

**返回值**: `CameraController` — 实现 `CameraController` 的实例

**示例**:

```ts
const cam = createCamera2D({ center: [116.4, 39.9], zoom: 10, maxBounds: { west: 70, south: 10, east: 140, north: 55 } });
```

### `createErrorRecovery` `function`

创建全局 `ErrorRecovery` 实例。

```ts
function createErrorRecovery(policy?: Partial<RetryPolicy>): ErrorRecovery
```

源码定位: [`src/packages/runtime/src/error-recovery.ts#L273`](../../src/packages/runtime/src/error-recovery.ts#L273)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `policy` | `Partial<RetryPolicy>` | 可选 | 可选部分重试策略，与默认合并 |

**返回值**: `ErrorRecovery` — 完整实现的 `ErrorRecovery`

**示例**:

```ts
const recovery = createErrorRecovery({ maxRetries: 5, jitter: true });
recovery.report({ category: 'network', message: 'timeout', retryable: true, timestamp: Date.now() });
```

### `createFrameScheduler` `function`

创建 FrameScheduler。

```ts
function createFrameScheduler(options?: { readonly targetFrameRate?: number; readonly requestRenderMode?: boolean; readonly backgroundThrottleMs?: number; }): FrameScheduler
```

源码定位: [`src/packages/runtime/src/frame-scheduler.ts#L174`](../../src/packages/runtime/src/frame-scheduler.ts#L174)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `{ readonly targetFrameRate?: number; readonly requestRenderMode?: boolean; readonly backgroundThrottleMs?: number; }` | 可选 | 可选配置 |

**返回值**: `FrameScheduler` — FrameScheduler 实例

**示例**:

```ts
const fs = createFrameScheduler({ targetFrameRate: 60, requestRenderMode: true });
fs.register({ id:'u1', phase:'update', priority:0, execute(){ } });
fs.start();
```

### `createLayerBufferResources` `function` `@internal`

为没有宿主资源服务的独立图层提供 L1 计量和缓冲分配。

```ts
function createLayerBufferResources(device: GPUDevice): LayerBufferResources
```

源码定位: [`src/packages/runtime/src/render-resources.ts#L47`](../../src/packages/runtime/src/render-resources.ts#L47)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `device` | `GPUDevice` | 必填 | 宿主借给图层的设备。 |

**返回值**: `LayerBufferResources` — 图层独占的缓冲池和上传器，仅用于直接写入的缓冲区。

**示例**:

```ts
const local = createLayerBufferResources(device); local.dispose();
```

### `createLayerShaderServices` `function` `@internal`

为未提供共享渲染作用域的独立图层提供同一套着色器拼装及管线缓存。

```ts
function createLayerShaderServices(device: GPUDevice): Pick<RenderResourceServices, 'shaderAssembler' | 'pipelineCache'>
```

源码定位: [`src/packages/runtime/src/render-resources.ts#L25`](../../src/packages/runtime/src/render-resources.ts#L25)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `device` | `GPUDevice` | 必填 | 图层借用的设备 |

**返回值**: `Pick<RenderResourceServices, 'shaderAssembler' | 'pipelineCache'>` — 调用方独占的拼装器和缓存，销毁时调用 pipelineCache.clear()

**示例**:

```ts
const pipelines = createLayerShaderServices(device)
```

### `createMemoryBudget` `function`

创建 MemoryBudget 实例。

```ts
function createMemoryBudget(config?: Partial<MemoryBudgetConfig>): MemoryBudget
```

源码定位: [`src/packages/runtime/src/memory-budget.ts#L776`](../../src/packages/runtime/src/memory-budget.ts#L776)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `config` | `Partial<MemoryBudgetConfig>` | 可选 | 可选部分配置 |

**返回值**: `MemoryBudget` — MemoryBudget 句柄

**示例**:

```ts
const mb = createMemoryBudget({ gpuBudget: 64 * 1024 * 1024 });
mb.onWarning((s) => console.warn('mem', s.gpuUtilization));
```

### `createPerformanceManager` `function` `@experimental`

Create adaptive control; supplying steps (including an empty array) enables actual host application.

```ts
function createPerformanceManager(budget?: Partial<PerformanceBudget>, capabilities?: readonly PerformanceStep[]): PerformanceManager
```

源码定位: [`src/packages/runtime/src/performance-manager.ts#L134`](../../src/packages/runtime/src/performance-manager.ts#L134)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `budget` | `Partial<PerformanceBudget>` | 可选 | Optional budget overrides. |
| `capabilities` | `readonly PerformanceStep[]` | 可选 | Real supported actions; omitted preserves the historical action-planning API. |

**返回值**: `PerformanceManager` — Controller with 30-sample downgrade and 60-sample reverse recovery hysteresis.

**示例**:

```ts
const manager = createPerformanceManager(undefined, [postprocessStep]);
```

### `createRenderResourceScope` `function` `@experimental`

Create isolated L1 allocation owners with shared accounting and shader compilation.

```ts
function createRenderResourceScope(device: GPUDevice, tracker: GPUMemoryTracker, shaderAssembler: ShaderAssembler, pipelineCache: PipelineCache): RenderResourceScope
```

源码定位: [`src/packages/runtime/src/render-resources.ts#L107`](../../src/packages/runtime/src/render-resources.ts#L107)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `device` | `GPUDevice` | 必填 | Borrowed device. |
| `tracker` | `GPUMemoryTracker` | 必填 | Shared memory accounting. |
| `shaderAssembler` | `ShaderAssembler` | 必填 | Borrowed assembler. |
| `pipelineCache` | `PipelineCache` | 必填 | Borrowed cache. |

**返回值**: `RenderResourceScope` — Disposable services; no GPU allocation is performed until requested.

**示例**:

```ts
const scope = createRenderResourceScope(device, tracker, assembler, cache);
```

### `createRequestScheduler` `function`

创建请求调度器实例。

```ts
function createRequestScheduler(config: Partial<RequestConfig>, errorRecovery: ErrorRecovery): RequestScheduler
```

源码定位: [`src/packages/runtime/src/request-scheduler.ts#L463`](../../src/packages/runtime/src/request-scheduler.ts#L463)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `config` | `Partial<RequestConfig>` | 必填 | 部分请求配置 |
| `errorRecovery` | `ErrorRecovery` | 必填 | 全局错误恢复（上报/重试策略） |

**返回值**: `RequestScheduler` — `RequestScheduler` 实现

**示例**:

```ts
const scheduler = createRequestScheduler({ maxConcurrent: 4 }, errorRecovery);
await scheduler.schedule({ id: 'a', url, priority: 'normal', responseType: 'json', abortController: new AbortController() });
```

### `createResourceManager` `function`

创建资源管理器实例（内存 Map + 事件订阅）。

```ts
function createResourceManager(): ResourceManager
```

源码定位: [`src/packages/runtime/src/resource-manager.ts#L343`](../../src/packages/runtime/src/resource-manager.ts#L343)

**返回值**: `ResourceManager` — ResourceManager 实现

**示例**:

```ts
const rm = createResourceManager();
const off = rm.onResourceReady((r) => console.log(r.id));
rm.load('tile:1', 'tile-raster', async () => new Uint8Array([1, 2, 3])).finally(off);
```

### `createSimulationClock` `function` `@experimental`

Create a per-scene timestamp clock with compensated fractional accumulation.

```ts
function createSimulationClock(initialTimeMs: number = Date.now(), initialMultiplier: number = 1): SimulationClock
```

源码定位: [`src/packages/runtime/src/simulation-clock.ts#L87`](../../src/packages/runtime/src/simulation-clock.ts#L87)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `initialTimeMs` | `number` | 可选 | Initial UTC milliseconds; defaults to the current system time. |
| `initialMultiplier` | `number` | 可选 | Initial nonnegative rate; defaults to real time. |

**返回值**: `SimulationClock` — A reusable clock with no per-frame object allocation.

**示例**:

```ts
const clock = createSimulationClock(Date.UTC(2026, 5, 21, 4), 0);
```

### `createTileScheduler` `function`

创建 TileScheduler。

```ts
function createTileScheduler(config?: Partial<TileSchedulerConfig>): TileScheduler
```

源码定位: [`src/packages/runtime/src/tile-scheduler.ts#L724`](../../src/packages/runtime/src/tile-scheduler.ts#L724)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `config` | `Partial<TileSchedulerConfig>` | 可选 | 可选部分配置 |

**返回值**: `TileScheduler` — TileScheduler 实例

**示例**:

```ts
const ts = createTileScheduler({ maxConcurrentLoads: 8 });
ts.registerSource('osm', { minZoom:0,maxZoom:19,tileSize:256,overzoomEnabled:true });
```

### `createViewMorph` `function`

创建 ViewMorph 实例。

```ts
function createViewMorph(initialMode?: ViewMode): ViewMorph
```

源码定位: [`src/packages/runtime/src/view-morph.ts#L148`](../../src/packages/runtime/src/view-morph.ts#L148)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `initialMode` | `ViewMode` | 可选 | 初始 currentMode |

**返回值**: `ViewMorph` — ViewMorph

**示例**:

```ts
const vm = createViewMorph('2d');
```

### `createWorkerPool` `function`

创建按优先级调度的计算池。每个实例单独持有其工作线程。

```ts
function createWorkerPool(): WorkerPool
```

源码定位: [`src/packages/runtime/src/worker-pool.ts#L344`](../../src/packages/runtime/src/worker-pool.ts#L344)

**返回值**: `WorkerPool` — WorkerPool 实现

**示例**:

```ts
const pool = createWorkerPool();
await pool.initialize({ workerCount: 2, maxQueueSize: 64, taskTimeout: 5000 });
const out = await pool.submit({
  id: 't1',
  type: 'split-double',
  priority: 10,
  input: { value: 6378137.1 },
});
console.log(out.durationMs);
```

### `handleWorkerMessage` `function`

处理单条 Worker 任务：调用 L0 算法并返回成功/失败结构。
供单元测试与主线程模拟池直接调用；真实 Worker 可将返回值 `postMessage`。

```ts
function handleWorkerMessage(raw: unknown): WorkerOutboundMessage
```

源码定位: [`src/packages/runtime/src/worker-entry.ts#L616`](../../src/packages/runtime/src/worker-entry.ts#L616)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `raw` | `unknown` | 必填 | 任意入站对象（需含 `id` 与 `type`） |

**返回值**: `WorkerOutboundMessage` — 成功或失败消息（绝不抛异常到调用方）

**示例**:

```ts
const out = handleWorkerMessage({ id: '1', type: 'earcut', payload: { data: [0,0, 1,0, 0,1] } });
if (out.ok) console.log(out.result);
```

### `initializeL3` `function`

初始化 L3 调度层的所有模块。

```ts
async function initializeL3(): Promise<L3Context>
```

源码定位: [`src/packages/runtime/src/index.ts#L132`](../../src/packages/runtime/src/index.ts#L132)

**返回值**: `Promise<L3Context>` — L3Context

**示例**:

```ts
const l3 = await initializeL3();
l3.frameScheduler.start();
```

### `installWorkerOnMessageHandler` `function`

在真实 `DedicatedWorkerGlobalScope` 上安装 `onmessage`，将事件转发给 {@link handleWorkerMessage}
并将结果 `postMessage` 回主线程。
若当前上下文不是 Worker，则静默跳过（不抛错）。

```ts
function installWorkerOnMessageHandler(): void
```

源码定位: [`src/packages/runtime/src/worker-entry.ts#L685`](../../src/packages/runtime/src/worker-entry.ts#L685)

**返回值**: `void`

### `readSimulationDate` `function` `@experimental`

Read a Date's internal value without borrowing its mutable object or overridable methods.

```ts
function readSimulationDate(date: Date): number
```

源码定位: [`src/packages/runtime/src/simulation-clock.ts#L58`](../../src/packages/runtime/src/simulation-clock.ts#L58)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `date` | `Date` | 必填 | A valid Date, including Dates from another browser realm. |

**返回值**: `number` — UTC milliseconds; invalid inputs throw before changing a clock.

**示例**:

```ts
readSimulationDate(new Date('2026-06-21T04:00:00Z'));
```

### `PerformanceManagerErrorCode` `const`

Historical error names retain their values through the canonical L0 table.

```ts
const PerformanceManagerErrorCode: { CONFIG_INVALID_BUDGET, CONFIG_INVALID_QUALITY, CONFIG_INVALID_STATS }
```

源码定位: [`src/packages/runtime/src/performance-manager.ts#L7`](../../src/packages/runtime/src/performance-manager.ts#L7)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `CONFIG_INVALID_BUDGET` | `property` | `CONFIG_INVALID_BUDGET: "CONFIG_INVALID_BUDGET"` |  |
| `CONFIG_INVALID_QUALITY` | `property` | `CONFIG_INVALID_QUALITY: "CONFIG_INVALID_QUALITY"` |  |
| `CONFIG_INVALID_STATS` | `property` | `CONFIG_INVALID_STATS: "CONFIG_INVALID_STATS"` |  |

### `CameraAnimation` `interface`

相机动画句柄：可取消、可 await 完成态。

```ts
interface CameraAnimation
```

源码定位: [`src/packages/runtime/src/camera-controller.ts#L259`](../../src/packages/runtime/src/camera-controller.ts#L259)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 动画唯一 ID |
| `state` | `property` | `readonly state: 'running' \| 'finished' \| 'cancelled'` | 当前状态 |
| `cancel` | `method` | `cancel(): void` | 立即取消动画并进入 cancelled 态 |
| `finished` | `property` | `readonly finished: Promise<void>` | 动画结束（完成或取消后 resolve）的 Promise |

### `CameraConstraints` `interface`

相机数值约束：缩放、俯仰范围与可选地理范围。

```ts
interface CameraConstraints
```

源码定位: [`src/packages/runtime/src/camera-controller.ts#L243`](../../src/packages/runtime/src/camera-controller.ts#L243)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `minZoom` | `property` | `readonly minZoom: number` | 最小缩放级别（含） |
| `maxZoom` | `property` | `readonly maxZoom: number` | 最大缩放级别（含） |
| `minPitch` | `property` | `readonly minPitch: number` | 最小俯仰角（弧度） |
| `maxPitch` | `property` | `readonly maxPitch: number` | 最大俯仰角（弧度） |
| `maxBounds` | `property` | `readonly maxBounds?: BBox2D` | 可选经纬度边界（west/south/east/north，单位度） |

### `CameraController` `interface`

抽象相机控制器：每帧 `update` 产出 `CameraState`，并处理交互与动画。

```ts
interface CameraController
```

源码定位: [`src/packages/runtime/src/camera-controller.ts#L273`](../../src/packages/runtime/src/camera-controller.ts#L273)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: CameraType` | 相机类型标识 |
| `state` | `property` | `readonly state: CameraState` | 最近一次 `update` 计算的快照（只读语义由实现保证） |
| `setCenter` | `method` | `setCenter(center: [number, number]): void` | 设置地图中心 [lon, lat]（度） |
| `setZoom` | `method` | `setZoom(zoom: number): void` | 设置缩放级别（连续值） |
| `setBearing` | `method` | `setBearing(bearing: number): void` | 设置方位角 bearing（弧度，0=正北） |
| `setPitch` | `method` | `setPitch(pitch: number): void` | 设置俯仰 pitch（弧度） |
| `jumpTo` | `method` | `jumpTo(options: { center?: [number, number]; zoom?: number; bearing?: number; pitch?: number }): void` | 瞬时跳转（无动画） |
| `flyTo` | `method` | `flyTo(options: { center?: [number, number]; zoom?: number; bearing?: number; pitch?: number; duration?: number; easing?: (t: number) => number; }): CameraAnimation` | 飞行动画（可自定义时长与缓动） |
| `easeTo` | `method` | `easeTo(options: { center?: [number, number]; zoom?: number; bearing?: number; pitch?: number; duration?: number; }): CameraAnimation` | 缓动动画（默认平滑缓动曲线） |
| `stop` | `method` | `stop(): void` | 停止所有主动画 |
| `isAnimating` | `property` | `readonly isAnimating: boolean` | 是否存在未完成的飞行动画 |
| `constraints` | `property` | `readonly constraints: CameraConstraints` | 当前约束（只读） |
| `setConstraints` | `method` | `setConstraints(constraints: Partial<CameraConstraints>): void` | 合并更新约束 |
| `update` | `method` | `update(deltaTime: number, viewport: Viewport): CameraState` | 每帧更新：惯性衰减、动画推进、矩阵重算。 |
| `handlePanStart` | `method` | `handlePanStart(screenX: number, screenY: number): void` | 平移开始（记录触点） |
| `handlePanMove` | `method` | `handlePanMove(screenX: number, screenY: number): void` | 平移移动（累积位移并可选更新惯性速度） |
| `handlePanEnd` | `method` | `handlePanEnd(): void` | 平移结束（开启惯性衰减） |
| `handleZoom` | `method` | `handleZoom(delta: number, screenX: number, screenY: number): void` | 缩放（delta 为滚轮累积；sx/sy 为锚点屏幕坐标） |
| `handleRotate` | `method` | `handleRotate(bearingDelta: number, pitchDelta: number): void` | 旋转（bearing/pitch 增量，弧度） |
| `inertiaEnabled` | `property` | `readonly inertiaEnabled: boolean` | 是否启用平移惯性 |
| `setInertiaEnabled` | `method` | `setInertiaEnabled(enabled: boolean): void` | 开关惯性 |
| `onMoveStart` | `method` | `onMoveStart(callback: () => void): () => void` | 注册移动开始回调，返回取消订阅函数 |
| `onMove` | `method` | `onMove(callback: (state: CameraState) => void): () => void` | 注册移动中回调 |
| `onMoveEnd` | `method` | `onMoveEnd(callback: () => void): () => void` | 注册移动结束回调 |
| `destroy` | `method` | `destroy(): void` | 释放资源、取消动画与事件 |

### `CameraDirectionEstimate` `interface`

相机速度估计（度/秒、zoom/秒）。

```ts
interface CameraDirectionEstimate
```

源码定位: [`src/packages/runtime/src/memory-budget.ts#L193`](../../src/packages/runtime/src/memory-budget.ts#L193)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `dLng` | `property` | `readonly dLng: number` | 经度方向速度（度/秒） |
| `dLat` | `property` | `readonly dLat: number` | 纬度方向速度（度/秒） |
| `dZoom` | `property` | `readonly dZoom: number` | 缩放级别变化速度（1/秒） |

### `CameraHistoryEntry` `interface`

单次相机采样（内部与 {@link MemoryBudget.recordCameraSample} 对齐）。

```ts
interface CameraHistoryEntry
```

源码定位: [`src/packages/runtime/src/memory-budget.ts#L181`](../../src/packages/runtime/src/memory-budget.ts#L181)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `center` | `property` | `readonly center: [number, number]` | 相机中心 [lng, lat]，度 |
| `zoom` | `property` | `readonly zoom: number` | 缩放级别 |
| `timestamp` | `property` | `readonly timestamp: number` | 单调时间戳（毫秒，`performance.now` 优先） |

### `DeviceRecoveryHooks` `interface`

Composition callbacks; build must check its signal after every asynchronous boundary.

```ts
interface DeviceRecoveryHooks
```

源码定位: [`src/packages/runtime/src/device-recovery.ts#L8`](../../src/packages/runtime/src/device-recovery.ts#L8)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `build` | `method` | `build(signal: AbortSignal): Promise<void>` | Create device, surface and required pipelines; obsolete acquired devices must be destroyed. |
| `release` | `method` | `release(): void` | Stop submissions and release the current generation, including partial initialization. |
| `ready` | `method` | `ready(): void` | Resume rendering after required resources are ready. |
| `error` | `method` | `error(error: GeoForgeError, fatal: boolean): void` | Report an actual build/cleanup failure; fatal means automatic retries ended. |

### `ErrorEvent` `interface`

统一错误事件结构，便于日志聚合与重试决策。

```ts
interface ErrorEvent
```

源码定位: [`src/packages/runtime/src/error-recovery.ts#L12`](../../src/packages/runtime/src/error-recovery.ts#L12)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `category` | `property` | `readonly category: ErrorCategory` | 错误类别，决定恢复路径。 |
| `message` | `property` | `readonly message: string` | 可读描述（面向日志与调试）。 |
| `source` | `property` | `readonly source?: string` | 可选：报告模块名（如 `TileScheduler`）。 |
| `resourceId` | `property` | `readonly resourceId?: string` | 可选：资源标识（瓦片 id、请求 id 等），用于 per-resource 重试计数。 |
| `retryable` | `property` | `readonly retryable: boolean` | 是否适合自动重试（用户取消、校验失败等应标为 false）。 |
| `timestamp` | `property` | `readonly timestamp: number` | 事件发生时间戳（毫秒，`Date.now()`）。 |

### `ErrorRecovery` `interface`

全局错误恢复门面：上报、重试判定、永久失败、Worker/GPU 恢复钩子与订阅。

```ts
interface ErrorRecovery
```

源码定位: [`src/packages/runtime/src/error-recovery.ts#L46`](../../src/packages/runtime/src/error-recovery.ts#L46)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `report` | `method` | `report(error: ErrorEvent): void` | 上报错误：更新统计、通知监听者，并对可重试错误累加 per-resource 失败计数。 |
| `shouldRetry` | `method` | `shouldRetry(resourceId: string): { retry: boolean; delayMs: number }` | 根据当前策略与资源失败次数，判断是否继续重试以及等待多久。 |
| `markSuccess` | `method` | `markSuccess(resourceId: string): void` | 标记资源已成功，清零该资源的失败计数并通知恢复监听者。 |
| `markPermanentFailure` | `method` | `markPermanentFailure(resourceId: string): void` | 标记永久失败：后续 `shouldRetry` 对该 id 恒为 false，直到外部再次清理（若需要可扩展）。 |
| `handleWorkerCrash` | `method` | `handleWorkerCrash(workerIndex: number): Promise<void>` | Worker 崩溃时调用：记录日志、递增统计；真实重启由 WorkerPool 完成。 |
| `handleDeviceLost` | `method` | `handleDeviceLost(reason: string): Promise<void>` | GPU 设备丢失时调用：记录日志、递增统计；重新 adapter/device 由 L1 完成。 |
| `retryPolicy` | `property` | `readonly retryPolicy: RetryPolicy` | 当前生效的重试策略（只读快照）。 |
| `updateRetryPolicy` | `method` | `updateRetryPolicy(policy: Partial<RetryPolicy>): void` | 合并更新重试策略；未提供的字段保留原值。 |
| `stats` | `property` | `readonly stats: { readonly totalErrors: number; readonly retriedSuccess: number; readonly permanentFailures: number; readonly workerRestarts: number; readonly deviceRecoveries: number; }` | 聚合统计（只读）。 |
| `onError` | `method` | `onError(callback: (error: ErrorEvent) => void): () => void` | 订阅错误事件；返回取消订阅函数。 |
| `onRecovery` | `method` | `onRecovery(callback: (resourceId: string) => void): () => void` | 订阅恢复事件（`markSuccess` 或系统级恢复占位 id）；返回取消订阅函数。 |

### `EvictionResult` `interface`

`check()` 的淘汰结果摘要。

```ts
interface EvictionResult
```

源码定位: [`src/packages/runtime/src/memory-budget.ts#L157`](../../src/packages/runtime/src/memory-budget.ts#L157)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `evicted` | `property` | `readonly evicted: string[]` | 本轮合并去重后的被淘汰资源 id |
| `freedGpuBytes` | `property` | `readonly freedGpuBytes: number` | 估算释放的 GPU 字节（基于淘汰前记录的 tracker 差分或条目 byteSize） |
| `freedCpuBytes` | `property` | `readonly freedCpuBytes: number` | 估算释放的 CPU 字节（基于被淘汰条目的 byteSize 求和） |
| `wasOverBudget` | `property` | `readonly wasOverBudget: boolean` | 检查开始时是否已处于超预算状态（用于上层策略分流） |

### `FrameCallback` `interface`

帧回调描述。

```ts
interface FrameCallback
```

源码定位: [`src/packages/runtime/src/frame-scheduler.ts#L29`](../../src/packages/runtime/src/frame-scheduler.ts#L29)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 回调唯一 id（用于 unregister） |
| `phase` | `property` | `readonly phase: FramePhase` | 所属阶段（用于分组与排序） |
| `priority` | `property` | `readonly priority: number` | 优先级（同阶段内升序执行：数值越小越早）。 用于稳定排序，避免注册顺序引入不确定性。 |
| `execute` | `method` | `execute(deltaTime: number, frameIndex: number): void` | 执行回调。 |

### `FrameScheduler` `interface`

FrameScheduler 实例接口。

```ts
interface FrameScheduler
```

源码定位: [`src/packages/runtime/src/frame-scheduler.ts#L51`](../../src/packages/runtime/src/frame-scheduler.ts#L51)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `start` | `method` | `start(): void` | 启动循环（重复调用应为幂等） |
| `stop` | `method` | `stop(): void` | 停止循环并取消挂起的调度 |
| `isRunning` | `property` | `readonly isRunning: boolean` | 是否正在运行 |
| `register` | `method` | `register(callback: FrameCallback): () => void` | 注册回调。 |
| `unregister` | `method` | `unregister(id: string): void` | 按 id 取消注册。 |
| `targetFrameTimeMs` | `property` | `readonly targetFrameTimeMs: number` | 目标帧时间（毫秒）= 1000 / targetFrameRate |
| `frameBudgetMs` | `property` | `readonly frameBudgetMs: number` | 当前帧剩余预算（毫秒），随时间递减；为 0 表示耗尽 |
| `hasBudget` | `method` | `hasBudget(): boolean` | 是否仍有剩余预算 |
| `requestRender` | `method` | `requestRender(): void` | 请求渲染一帧（在 requestRenderMode 下用于触发 render/post） |
| `needsRender` | `property` | `readonly needsRender: boolean` | 是否需要渲染（requestRenderMode 语义） |
| `isPageVisible` | `property` | `readonly isPageVisible: boolean` | Page Visibility：页面是否可见 |
| `frameIndex` | `property` | `readonly frameIndex: number` | 单调递增帧序号 |
| `deltaTime` | `property` | `readonly deltaTime: number` | 当前帧与上一帧时间差（毫秒） |
| `elapsedTime` | `property` | `readonly elapsedTime: number` | 累计时间（毫秒） |
| `currentFPS` | `property` | `readonly currentFPS: number` | 基于最近 60 帧平均帧时估算的 FPS |
| `stepOneFrame` | `method` | `stepOneFrame(): void` | 手动推进一帧（用于测试/无 rAF 环境） |

### `GlobePerformanceControls` `interface` `@experimental`

Public adaptive controls; effect sampling quality remains owned by the scene configuration.

```ts
interface GlobePerformanceControls extends Pick<PerformanceManager, 'budget' | 'isAdaptiveEnabled' | 'setAdaptiveEnabled' | 'activeDowngrades'>
```

源码定位: [`src/packages/runtime/src/globe-performance.ts#L13`](../../src/packages/runtime/src/globe-performance.ts#L13)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `renderScale` | `property` | `readonly renderScale: number` | Actual edge scale relative to requested pixel ratio. |

### `GlobePerformanceHost` `interface`

Host callbacks operate on the current device generation, including after recovery.

```ts
interface GlobePerformanceHost
```

源码定位: [`src/packages/runtime/src/globe-performance.ts#L6`](../../src/packages/runtime/src/globe-performance.ts#L6)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `canDisablePostprocess` | `method` | `canDisablePostprocess(): boolean` | Whether a ready requested EP5 pass exists. |
| `setPostprocessBudgetEnabled` | `method` | `setPostprocessBudgetEnabled(enabled: boolean): void` | Set the group's budget permission without changing user controls. |
| `canDisableAtmosphere` | `method` | `canDisableAtmosphere?(): boolean` | Whether a complete physical atmosphere is currently active. |
| `setAtmosphereBudgetEnabled` | `method` | `setAtmosphereBudgetEnabled?(enabled: boolean): void` | Independently suspend/rebuild physical atmosphere resources. |

### `L3Context` `interface`

L3 全局初始化结果。

```ts
interface L3Context
```

源码定位: [`src/packages/runtime/src/index.ts#L111`](../../src/packages/runtime/src/index.ts#L111)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `errorRecovery` | `property` | `readonly errorRecovery: ErrorRecovery` |  |
| `requestScheduler` | `property` | `readonly requestScheduler: RequestScheduler` |  |
| `workerPool` | `property` | `readonly workerPool: WorkerPool` |  |
| `resourceManager` | `property` | `readonly resourceManager: ResourceManager` |  |
| `memoryBudget` | `property` | `readonly memoryBudget: MemoryBudget` |  |
| `tileScheduler` | `property` | `readonly tileScheduler: TileScheduler` |  |
| `frameScheduler` | `property` | `readonly frameScheduler: FrameScheduler` |  |
| `camera` | `property` | `readonly camera: CameraController` |  |
| `viewMorph` | `property` | `readonly viewMorph: ViewMorph` |  |

### `LayerBufferResources` `interface`

只使用队列写入的独立图层资源，随图层销毁。

```ts
interface LayerBufferResources
```

源码定位: [`src/packages/runtime/src/render-resources.ts#L31`](../../src/packages/runtime/src/render-resources.ts#L31)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `bufferPool` | `property` | `readonly bufferPool: Pick<BufferPool, 'acquire' \| 'release'>` | 独立池没有 staging 提交点，仅提供普通缓冲租借。 |
| `uploader` | `property` | `readonly uploader: Pick<GPUUploader, 'writeUniform'>` | 逐瓦片写入直接使用队列，禁止在独立图层启动 staging 上传。 |
| `dispose` | `method` | `dispose(): void` | 回收自有池中包括空闲项在内的所有资源。 |

### `MemoryBudget` `interface`

MemoryBudget 实例接口：配置、检查、快照与事件订阅。

```ts
interface MemoryBudget
```

源码定位: [`src/packages/runtime/src/memory-budget.ts#L218`](../../src/packages/runtime/src/memory-budget.ts#L218)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `config` | `property` | `readonly config: MemoryBudgetConfig` | 当前生效配置（只读视图） |
| `updateConfig` | `method` | `updateConfig(config: Partial<MemoryBudgetConfig>): void` | 合并更新配置；未提供字段保持原值。 |
| `check` | `method` | `check(gpuTracker: GPUMemoryTrackerLike, resourceManager: ResourceManagerLike, currentFrame: number, options?: MemoryBudgetCheckOptions): EvictionResult` | 执行一次预算检查：必要时触发 GPU enforceBudget 与 CPU LRU 淘汰。 |
| `snapshot` | `method` | `snapshot(gpuTracker: GPUMemoryTrackerLike, resourceManager: ResourceManagerLike): MemorySnapshot` | 生成当前内存快照（不做淘汰）。 |
| `onWarning` | `method` | `onWarning(callback: (snapshot: MemorySnapshot) => void): () => void` | 订阅告警回调（利用率超过 warningThreshold）。 |
| `onEviction` | `method` | `onEviction(callback: (evictedIds: string[]) => void): () => void` | 订阅淘汰回调（只要本轮 evicted 非空就会触发）。 |
| `onBudgetExceeded` | `method` | `onBudgetExceeded(callback: (snapshot: MemorySnapshot) => void): () => void` | 订阅超预算回调（检查开始时 gpu/cpu 任一已超预算）。 |
| `recordCameraSample` | `method` | `recordCameraSample(center: [number, number], zoom: number): void` | 记录一帧相机状态，用于预测性淘汰（建议每帧调用）。 |
| `predictCameraDirection` | `method` | `predictCameraDirection(): CameraDirectionEstimate` | 根据最近相机历史估计平均速度。 |
| `predictTilesLeavingViewport` | `method` | `predictTilesLeavingViewport(direction: CameraDirectionEstimate, currentVisibleTiles: readonly string[]): string[]` | 估计在相机运动反方向一侧、最可能先离开视口的瓦片 id。 |
| `predictiveStats` | `property` | `readonly predictiveStats: PredictiveEvictionStats` | 预测性淘汰累计统计（只读） |

### `MemoryBudgetCheckOptions` `interface`

`check()` 可选参数：传入当前可见瓦片 id 以启用预测性淘汰。

```ts
interface MemoryBudgetCheckOptions
```

源码定位: [`src/packages/runtime/src/memory-budget.ts#L171`](../../src/packages/runtime/src/memory-budget.ts#L171)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `visibleTileIds` | `property` | `readonly visibleTileIds?: readonly string[]` | 当前视口内可见瓦片 id 列表（与 ResourceManager 中 tile 条目 id 一致，如 `z/x/y`）。 |

### `MemoryBudgetConfig` `interface`

MemoryBudget 的运行时配置。
所有字段只读，修改通过 `updateConfig` 合并更新，避免半初始化状态外泄。

```ts
interface MemoryBudgetConfig
```

源码定位: [`src/packages/runtime/src/memory-budget.ts#L108`](../../src/packages/runtime/src/memory-budget.ts#L108)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `gpuBudget` | `property` | `readonly gpuBudget: number` | GPU 最大允许占用（字节） |
| `cpuBudget` | `property` | `readonly cpuBudget: number` | CPU 最大允许占用（字节） |
| `warningThreshold` | `property` | `readonly warningThreshold: number` | 告警阈值：gpu/cpu 利用率达到该比例时触发 onWarning（0~1） |
| `evictionThreshold` | `property` | `readonly evictionThreshold: number` | 淘汰阈值：gpu/cpu 利用率达到该比例时允许触发主动淘汰（0~1） |
| `evictionBatchSize` | `property` | `readonly evictionBatchSize: number` | 单轮淘汰的最大批大小（防止单帧停顿过久） |
| `checkIntervalFrames` | `property` | `readonly checkIntervalFrames: number` | 至少每隔多少帧执行一次完整检查（1 表示每帧） |
| `predictiveEvictionEnabled` | `property` | `readonly predictiveEvictionEnabled: boolean` | 是否启用预测性淘汰（相机方向） |
| `predictiveEvictionThreshold` | `property` | `readonly predictiveEvictionThreshold: number` | 预测性淘汰触发阈值：max(gpuUtil, cpuUtil) 超过该比例时标记“将离开视口”的瓦片。 范围建议 (0,1]，默认 0.7。 |

### `MemorySnapshot` `interface`

某一时刻的内存快照（用于 HUD/诊断/回调）。

```ts
interface MemorySnapshot
```

源码定位: [`src/packages/runtime/src/memory-budget.ts#L133`](../../src/packages/runtime/src/memory-budget.ts#L133)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `gpuUsed` | `property` | `readonly gpuUsed: number` | GPU 已用字节（来自 tracker.totalBytes） |
| `gpuBudget` | `property` | `readonly gpuBudget: number` | GPU 预算字节 |
| `gpuUtilization` | `property` | `readonly gpuUtilization: number` | GPU 利用率：gpuUsed / gpuBudget（0~+∞，>1 表示超预算） |
| `cpuUsed` | `property` | `readonly cpuUsed: number` | CPU 已用字节（来自 resourceManager.stats.cpuBytes） |
| `cpuBudget` | `property` | `readonly cpuBudget: number` | CPU 预算字节 |
| `cpuUtilization` | `property` | `readonly cpuUtilization: number` | CPU 利用率：cpuUsed / cpuBudget |
| `tileCacheCount` | `property` | `readonly tileCacheCount: number` | tile 桶资源数量（按 state=`tile` 计数） |
| `textureCacheCount` | `property` | `readonly textureCacheCount: number` | texture 桶资源数量（按 state=`texture` 计数） |
| `bufferCacheCount` | `property` | `readonly bufferCacheCount: number` | buffer 桶资源数量（按 state=`buffer` 计数） |

### `ParsedGeoJSON` `interface`

可由 Worker 传回的标准要素集合及圆点图层的双精度点索引。

```ts
interface ParsedGeoJSON extends FeatureCollection
```

源码定位: [`src/packages/runtime/src/geojson-parser.ts#L8`](../../src/packages/runtime/src/geojson-parser.ts#L8)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `circlePoints` | `property` | `readonly circlePoints: Float64Array` | 每三项依次为 features 零基下标、经度（度）、纬度（度）。 |

### `PerformanceManager` `interface` `@experimental`

Adaptive controller. Only successfully applied registered actions enter its stack.

```ts
interface PerformanceManager
```

源码定位: [`src/packages/runtime/src/performance-manager.ts#L44`](../../src/packages/runtime/src/performance-manager.ts#L44)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `budget` | `property` | `readonly budget: PerformanceBudget` | Immutable resolved limits. |
| `currentQuality` | `property` | `readonly currentQuality: QualityLevel` | User-requested quality, unaffected by temporary degradation. |
| `isAdaptiveEnabled` | `property` | `readonly isAdaptiveEnabled: boolean` | Whether measurements drive automatic changes. |
| `setAdaptiveEnabled` | `method` | `setAdaptiveEnabled(enabled: boolean): void` | Disable and restore current capabilities; enabling starts a fresh measurement streak. |
| `evaluate` | `method` | `evaluate(stats: PerformanceSample): readonly PerformanceAction[]` | Sample a submitted frame once; return immutable applied actions. |
| `setQuality` | `method` | `setQuality(level: QualityLevel): void` | Restore applied capabilities and select a new requested quality. |
| `activeDowngrades` | `property` | `readonly activeDowngrades: readonly PerformanceDowngrade[]` | Independent diagnostics for successfully applied actions. |
| `registerStep` | `method` | `registerStep(step: PerformanceStep): () => void` | Add a real capability; return a remover which restores that capability if active. |
| `reset` | `method` | `reset(): void` | Restore in reverse order and forget measurement identity, e.g. at device replacement. |

### `PredictiveEvictionStats` `interface`

预测性淘汰统计（会话内累计）。

```ts
interface PredictiveEvictionStats
```

源码定位: [`src/packages/runtime/src/memory-budget.ts#L205`](../../src/packages/runtime/src/memory-budget.ts#L205)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `predictiveEvictionCount` | `property` | `readonly predictiveEvictionCount: number` | 累计标记为预测淘汰的瓦片次数（ id 条数累加） |
| `predictionAccuracy` | `property` | `readonly predictionAccuracy: number` | 命中率：累计命中数 / 累计预测数（上一检查周期预测、本周期实际淘汰的交集）。 无预测时为 0。 |

### `RenderResourceScope` `interface`

Resource scope prevents late asynchronous callbacks from reviving removed scene content.

```ts
interface RenderResourceScope
```

源码定位: [`src/packages/runtime/src/render-resources.ts#L64`](../../src/packages/runtime/src/render-resources.ts#L64)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `gpuMemoryBytes` | `property` | `readonly gpuMemoryBytes: number` | Live L1 bytes owned by this scope, including pooled and retiring resources; excludes borrowed services. |
| `services` | `property` | `readonly services: RenderResourceServices` | Borrowed services valid until dispose. |
| `createTemporalHistory` | `method` | `createTemporalHistory(specs: readonly TemporalHistoryTextureSpec[]): TemporalHistoryController` | Host-owned history; extensions receive its access view, never submission authority. |
| `dispose` | `method` | `dispose(): void` | Release this scope only; safe to repeat. |

### `RenderResourceServices` `interface`

Public render services; allocation remains owned by L1.

```ts
interface RenderResourceServices
```

源码定位: [`src/packages/runtime/src/render-resources.ts#L10`](../../src/packages/runtime/src/render-resources.ts#L10)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `bufferPool` | `property` | `readonly bufferPool: BufferPool` | Scope-owned buffer allocation and release. |
| `textureManager` | `property` | `readonly textureManager: TextureManager` | Scope-owned texture allocation and release. |
| `uploader` | `property` | `readonly uploader: GPUUploader` | Uploads using the same buffer and texture owners. |
| `shaderAssembler` | `property` | `readonly shaderAssembler: ShaderAssembler` | Device-generation module assembler; module ids must be unique. |
| `pipelineCache` | `property` | `readonly pipelineCache: PipelineCache` | Shared asynchronous native pipeline cache. |

### `RequestConfig` `interface`

请求调度器运行时配置（并发、每主机上限、超时与本地重试次数）。

```ts
interface RequestConfig
```

源码定位: [`src/packages/runtime/src/request-scheduler.ts#L12`](../../src/packages/runtime/src/request-scheduler.ts#L12)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `maxConcurrent` | `property` | `readonly maxConcurrent: number` | 全局最大并发请求数。 |
| `maxPerHost` | `property` | `readonly maxPerHost: number` | 单主机最大并发数，防止单域占满连接。 |
| `timeout` | `property` | `readonly timeout: number` | 单次请求超时（毫秒），超时后中止 `fetch`。 |
| `retryCount` | `property` | `readonly retryCount: number` | 本地最大重试次数（与 `ErrorRecovery` 策略共同约束）。 |
| `retryDelay` | `property` | `readonly retryDelay: number` | 本地重试基数（毫秒）；与指数退避组合时作为文档中的基数参考。 |

### `RequestScheduler` `interface`

网络请求调度器：入队、限流、优先级出队与统计。

```ts
interface RequestScheduler
```

源码定位: [`src/packages/runtime/src/request-scheduler.ts#L49`](../../src/packages/runtime/src/request-scheduler.ts#L49)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `schedule` | `method` | `schedule<T>(request: ScheduledRequest<T>): Promise<T>` | 将请求入队并在有空闲槽位时执行；返回解析后的响应体。 |
| `reprioritize` | `method` | `reprioritize(id: string, newPriority: RequestPriority): boolean` | 调整已排队请求的优先级；正在执行的请求不受影响。 |
| `cancel` | `method` | `cancel(id: string): boolean` | 取消指定 id：排队项直接移除；进行中的请求通过 `AbortController` 中止。 |
| `cancelByUrl` | `method` | `cancelByUrl(urlPattern: string \| RegExp): number` | 按 URL 模式批量取消（字符串包含匹配或正则测试）。 |
| `cancelAll` | `method` | `cancelAll(): number` | 取消所有排队与进行中的请求。 |
| `stats` | `property` | `readonly stats: { readonly active: number; readonly queued: number; readonly completed: number; readonly failed: number; readonly totalBytes: number; readonly averageLatencyMs: number; }` | 调度统计（只读）。 |
| `onQueueEmpty` | `method` | `onQueueEmpty(callback: () => void): () => void` | 当队列与活动槽同时为空时触发（每次从非空变为空时最多一次）。 |

### `Resource` `interface`

对外暴露的资源快照（只读字段）。

```ts
interface Resource<T = unknown>
```

源码定位: [`src/packages/runtime/src/resource-manager.ts#L39`](../../src/packages/runtime/src/resource-manager.ts#L39)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 全局唯一资源键（通常含 sourceId + tileKey 等） |
| `type` | `property` | `readonly type: ResourceType` | 资源类型，用于按类型淘汰与统计 |
| `state` | `property` | `readonly state: ResourceState` | 当前状态机位置 |
| `data` | `property` | `readonly data?: T` | 解码后的 CPU 侧数据；未就绪时为 undefined |
| `error` | `property` | `readonly error?: Error` | 失败时的错误对象；成功路径为 undefined |
| `byteSize` | `property` | `readonly byteSize: number` | 估算的 CPU 内存占用（字节）。 范围 [0, 2^53-1]；无法估算时为 0。 |
| `gpuByteSize` | `property` | `readonly gpuByteSize: number` | GPU 侧占用（字节）；MVP 默认 0，上传管线可后续写入。 范围 [0, 2^53-1]。 |
| `lastAccessFrame` | `property` | `readonly lastAccessFrame: number` | 最近一次被 markAccessed 记录的帧序号；用于 LRU。 范围 [0, 2^53-1]。 |
| `refCount` | `property` | `readonly refCount: number` | 引用计数；为 0 时表示无外部句柄（仍可由管理器保留直至 evict）。 范围 [0, 2^53-1]。 |

### `ResourceManager` `interface`

资源管理器：加载去重、缓存、事件与统计。

```ts
interface ResourceManager
```

源码定位: [`src/packages/runtime/src/resource-manager.ts#L83`](../../src/packages/runtime/src/resource-manager.ts#L83)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `load` | `method` | `load<T>(id: string, type: ResourceType, loader: () => Promise<T>): Promise<Resource<T>>` | 异步加载资源；同一 `id` 并发调用共享同一 in-flight Promise。 |
| `get` | `method` | `get<T>(id: string): Resource<T> \| undefined` | 同步查询缓存中的资源（若不存在返回 undefined）。 |
| `addRef` | `method` | `addRef(id: string): void` | 增加引用计数；资源必须已存在。 |
| `releaseRef` | `method` | `releaseRef(id: string): void` | 释放一次引用；不会自动销毁资源（由 evict/clear 驱动）。 |
| `markAccessed` | `method` | `markAccessed(id: string, frameIndex: number): void` | 更新 LRU 帧标记（通常在每帧遍历可见资源时调用）。 |
| `evict` | `method` | `evict(ids: string[]): void` | 按 ID 列表驱逐：从缓存移除并触发 `onResourceEvicted`。 |
| `processIdleQueue` | `method` | `processIdleQueue(): void` | 空闲队列处理：MVP 占位，预取/后台解码可在此扩展。 |
| `stats` | `property` | `readonly stats: { readonly totalCount: number; readonly readyCount: number; readonly loadingCount: number; readonly cpuBytes: number; readonly gpuBytes: number; }` | 聚合统计（只读快照） |
| `getByType` | `method` | `getByType(type: ResourceType): Resource[]` | 按类型列出当前缓存中的资源（快照数组）。 |
| `getByState` | `method` | `getByState(state: ResourceState): Resource[]` | 按状态列出资源（快照数组）。 |
| `onResourceReady` | `method` | `onResourceReady(callback: (resource: Resource) => void): () => void` | 订阅资源变为 ready（每次注册返回取消函数）。 |
| `onResourceError` | `method` | `onResourceError(callback: (resource: Resource, error: Error) => void): () => void` | 订阅资源进入 error。 |
| `onResourceEvicted` | `method` | `onResourceEvicted(callback: (resource: Resource) => void): () => void` | 订阅资源被驱逐。 |
| `clearAll` | `method` | `clearAll(): void` | 清空全部缓存并逐条通知 evicted（若适用） |
| `clearByType` | `method` | `clearByType(type: ResourceType): void` | 按类型清空。 |

### `RetryPolicy` `interface`

指数退避重试策略；与瓦片加载文档一致：基数 × 乘方^尝试，上限封顶，可选抖动防惊群。

```ts
interface RetryPolicy
```

源码定位: [`src/packages/runtime/src/error-recovery.ts#L30`](../../src/packages/runtime/src/error-recovery.ts#L30)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `maxRetries` | `property` | `readonly maxRetries: number` | 同一资源允许的最大重试次数（不含首次尝试）。 |
| `baseDelay` | `property` | `readonly baseDelay: number` | 退避基数（毫秒），与 `backoffMultiplier` 组合成指数曲线。 |
| `maxDelay` | `property` | `readonly maxDelay: number` | 单次等待上限（毫秒），避免无限增长。 |
| `backoffMultiplier` | `property` | `readonly backoffMultiplier: number` | 指数乘子，通常为 2。 |
| `jitter` | `property` | `readonly jitter: boolean` | 为 true 时在延迟上叠加随机抖动。 |

### `ScheduledRequest` `interface`

已调度请求描述：调用方提供 `AbortController` 以便外部取消与调度器超时合并。

```ts
interface ScheduledRequest<T = unknown>
```

源码定位: [`src/packages/runtime/src/request-scheduler.ts#L31`](../../src/packages/runtime/src/request-scheduler.ts#L31)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 唯一请求 id，用于取消、重试统计与 `ErrorRecovery` 关联。 |
| `url` | `property` | `readonly url: string` | 完整请求 URL。 |
| `priority` | `property` | `readonly priority: RequestPriority` | 优先级。 |
| `responseType` | `property` | `readonly responseType: 'arrayBuffer' \| 'json' \| 'blob' \| 'text'` | 期望的响应解析方式。 |
| `abortController` | `property` | `readonly abortController: AbortController` | 外部可触发的中止控制器。 |
| `headers` | `property` | `readonly headers?: Record<string, string>` | 可选额外请求头。 |

### `SimulationClock` `interface` `@experimental`

One instance's continuous simulation clock.

```ts
interface SimulationClock
```

源码定位: [`src/packages/runtime/src/simulation-clock.ts#L10`](../../src/packages/runtime/src/simulation-clock.ts#L10)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `timeMs` | `property` | `readonly timeMs: number` | Current UTC milliseconds, retaining fractional milliseconds during continuous advancement. |
| `multiplier` | `property` | `readonly multiplier: number` | Nonnegative time scale; zero pauses simulation while rendering can continue. |
| `revision` | `property` | `readonly revision: number` | Monotonic version for explicit time jumps; continuous advancement does not change it. |
| `setTime` | `method` | `setTime(timeMs: number): boolean` | Set an explicit UTC timestamp atomically. |
| `setMultiplier` | `method` | `setMultiplier(multiplier: number): void` | Change the nonnegative rate without changing time or invalidating history. |
| `advance` | `method` | `advance(deltaTimeSeconds: number): number` | Advance by a validated scheduler interval without allocating a Date. |

### `TileLodConfig` `interface`

高 pitch 时按距地图中心的距离衰减瓦片 zoom（减少远端高清瓦片请求、保证覆盖）。

```ts
interface TileLodConfig
```

源码定位: [`src/packages/runtime/src/tile-scheduler.ts#L49`](../../src/packages/runtime/src/tile-scheduler.ts#L49)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `maxZoomLevelsOnScreen` | `property` | `maxZoomLevelsOnScreen: number` | Max different zoom levels on screen at once. |
| `tileCountMaxMinRatio` | `property` | `tileCountMaxMinRatio: number` | Ratio of max tiles to min tiles at high pitch. |

### `TilePriority` `interface`

单个候选瓦片的优先级信息。

```ts
interface TilePriority
```

源码定位: [`src/packages/runtime/src/tile-scheduler.ts#L117`](../../src/packages/runtime/src/tile-scheduler.ts#L117)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `coord` | `property` | `readonly coord: TileCoord` | 瓦片坐标 |
| `distance` | `property` | `readonly distance: number` | 距离度量（越小越优先）。 MVP：使用视锥中心瓦片与目标瓦片在相同 z 下的欧氏距离（单位：瓦片）。 |
| `screenSpaceError` | `property` | `readonly screenSpaceError: number` | 屏幕空间误差（Screen Space Error）代理量。 MVP：由 zoom 与瓦片层级差、pitch、以及距离共同构成的标量；越小越“够清晰”。 |
| `priorityScore` | `property` | `readonly priorityScore: number` | 多因子综合优先级分数（越大越应优先加载）。 由 `computeTilePriority` 根据 SSE / 可见性 / 缓存 加权得到。 |
| `isVisible` | `property` | `readonly isVisible: boolean` | 当前是否判定为屏幕相关（可见或强预取）。 |
| `isNeeded` | `property` | `readonly isNeeded: boolean` | 是否被策略判定为“需要持有/加载”的瓦片（可见 + 预取）。 |

### `TileScheduler` `interface`

TileScheduler 实例接口。

```ts
interface TileScheduler
```

源码定位: [`src/packages/runtime/src/tile-scheduler.ts#L233`](../../src/packages/runtime/src/tile-scheduler.ts#L233)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `update` | `method` | `update(camera: CameraState, viewport: Viewport): TileScheduleResult` | 根据相机与视口更新调度结果，并推进内部帧计数。 |
| `config` | `property` | `readonly config: TileSchedulerConfig` | 当前配置（只读） |
| `updateConfig` | `method` | `updateConfig(config: Partial<TileSchedulerConfig>): void` | 合并更新配置。 |
| `getTileState` | `method` | `getTileState(coord: TileCoord, sourceId: string): TileState` | 查询瓦片状态。 |
| `getVisibleTiles` | `method` | `getVisibleTiles(sourceId: string): TileCoord[]` | 获取最近一帧判定的可见瓦片列表（拷贝）。 |
| `getCachedTiles` | `method` | `getCachedTiles(sourceId: string): TileCoord[]` | 获取缓存中的瓦片（loaded/cached）。 |
| `registerSource` | `method` | `registerSource(sourceId: string, options: TileSourceOptions): void` | 注册数据源。 |
| `unregisterSource` | `method` | `unregisterSource(sourceId: string): void` | 注销数据源并清理其瓦片表。 |
| `onTileLoaded` | `method` | `onTileLoaded(sourceId: string, coord: TileCoord, data: any): void` | 通知瓦片加载成功。 |
| `onTileError` | `method` | `onTileError(sourceId: string, coord: TileCoord, error: Error): void` | 通知瓦片加载失败。 |
| `reloadAll` | `method` | `reloadAll(): void` | 重新将所有已注册瓦片标记为需要 reload（MVP：清空非 cached 状态并触发队列刷新） |
| `clearCache` | `method` | `clearCache(sourceId?: string): void` | 清理缓存。 |
| `stats` | `property` | `readonly stats: { readonly visibleCount: number; readonly loadingCount: number; readonly cachedCount: number; readonly totalLoaded: number; readonly totalErrors: number; readonly avgTilePriority: number; readonly lodDecreasedTileCount: number; readonly maxZoomDelta: number; }` | 统计信息（只读） |

### `TileSchedulerConfig` `interface`

TileScheduler 配置。

```ts
interface TileSchedulerConfig
```

源码定位: [`src/packages/runtime/src/tile-scheduler.ts#L144`](../../src/packages/runtime/src/tile-scheduler.ts#L144)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `maxConcurrentLoads` | `property` | `readonly maxConcurrentLoads: number` | 最大并发加载数（in-flight loading 上限） |
| `maxCacheSize` | `property` | `readonly maxCacheSize: number` | 最大缓存瓦片数量（超过触发 LRU 卸载候选） |
| `screenSpaceErrorThreshold` | `property` | `readonly screenSpaceErrorThreshold: number` | SSE 阈值：候选瓦片的 sse 超过该值将被降级处理（MVP：不进入 toLoad） |
| `overzoomLevels` | `property` | `readonly overzoomLevels: number` | 过 zoom 级别裕量（配合 TileSourceOptions.maxZoom） |
| `prefetchZoomDelta` | `property` | `readonly prefetchZoomDelta: number` | 预取扩展：在可见窗口外额外扩展的瓦片层数（Chebyshev 半径） |
| `pitchPriorityReduction` | `property` | `readonly pitchPriorityReduction: number` | pitch 惩罚强度：越大越降低高 pitch 区域的加载积极性 |
| `maxSSE` | `property` | `readonly maxSSE: number` | SSE 归一化上界（与 `screenSpaceErrorThreshold` 解耦时可单独调）。 用于 `sse / maxSSE` 计算 SSE 分项；默认与阈值一致。 |
| `priorityWeights` | `property` | `readonly priorityWeights: { readonly sse: number; readonly visibility: number; readonly cache: number; }` | 多因子优先级权重（SSE / 视锥可见 / 缓存），默认 0.5 / 0.3 / 0.2。 三者不必和为 1；最终得分为加权和。 |
| `tileLod` | `property` | `readonly tileLod: TileLodConfig` | 高 pitch 时按距离衰减 zoom 与总瓦片上限（Layer 3 + 6.3）。 |

### `TileScheduleResult` `interface`

`update()` 输出：加载队列、卸载队列、可见集、占位映射。

```ts
interface TileScheduleResult
```

源码定位: [`src/packages/runtime/src/tile-scheduler.ts#L197`](../../src/packages/runtime/src/tile-scheduler.ts#L197)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `toLoad` | `property` | `readonly toLoad: TilePriority[]` | 需要加载的候选（按多因子优先级分数降序） |
| `toUnload` | `property` | `readonly toUnload: TileCoord[]` | 建议卸载的瓦片坐标（LRU/超缓存） |
| `visible` | `property` | `readonly visible: TileCoord[]` | 当前帧判定为可见的瓦片坐标 |
| `placeholder` | `property` | `readonly placeholder: Map<string, TileCoord>` | 占位瓦片映射：key 为 `${x}:${y}:${z}`，value 为父级瓦片坐标（用于未加载时回退显示）。 |

### `TileSourceOptions` `interface`

数据源注册参数（每个 sourceId 一份）。

```ts
interface TileSourceOptions
```

源码定位: [`src/packages/runtime/src/tile-scheduler.ts#L181`](../../src/packages/runtime/src/tile-scheduler.ts#L181)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `minZoom` | `property` | `readonly minZoom: number` | 最小 zoom（含） |
| `maxZoom` | `property` | `readonly maxZoom: number` | 最大 zoom（含） |
| `tileSize` | `property` | `readonly tileSize: number` | 瓦片像素边长（通常为 256/512） |
| `bounds` | `property` | `readonly bounds?: BBox2D` | 可选地理范围约束（经纬度包围盒） |
| `overzoomEnabled` | `property` | `readonly overzoomEnabled: boolean` | 是否允许过 zoom（zoom 超过 maxZoom 时仍使用 maxZoom 瓦片） |

### `ViewMorph` `interface`

ViewMorph 控制器

```ts
interface ViewMorph
```

源码定位: [`src/packages/runtime/src/view-morph.ts#L30`](../../src/packages/runtime/src/view-morph.ts#L30)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `morphTo` | `method` | `morphTo(targetMode: ViewMode, fromCamera: CameraController, toCamera: CameraController, options?: ViewMorphOptions): ViewMorphAnimation` | 开始一次模式过渡 |
| `isMorphing` | `property` | `readonly isMorphing: boolean` | 是否正在过渡 |
| `currentMode` | `property` | `readonly currentMode: ViewMode` | 当前逻辑模式（初始或最近一次完成的 target） |
| `progress` | `property` | `readonly progress: number` | 归一化进度 [0,1] |
| `cancel` | `method` | `cancel(): void` | 取消当前 morph |

### `ViewMorphAnimation` `interface`

单次 morph 动画句柄

```ts
interface ViewMorphAnimation
```

源码定位: [`src/packages/runtime/src/view-morph.ts#L22`](../../src/packages/runtime/src/view-morph.ts#L22)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `finished` | `property` | `readonly finished: Promise<void>` | 完成或取消时 resolve |
| `cancel` | `method` | `cancel(): void` | 取消过渡 |

### `ViewMorphOptions` `interface`

morph 选项

```ts
interface ViewMorphOptions
```

源码定位: [`src/packages/runtime/src/view-morph.ts#L14`](../../src/packages/runtime/src/view-morph.ts#L14)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `duration` | `property` | `readonly duration?: number` | 过渡时长（毫秒） |
| `easing` | `property` | `readonly easing?: (t: number) => number` | 归一化时间 t∈[0,1] 的缓动函数 |

### `WorkerInboundMessage` `interface`

主线程 / 测试代码传入 `handleWorkerMessage` 的入站载荷。
`type` 与 `WorkerPool` 的 `WorkerTaskType` 字符串对齐，便于同一套协议接入真实 Worker。

```ts
interface WorkerInboundMessage
```

源码定位: [`src/packages/runtime/src/worker-entry.ts#L37`](../../src/packages/runtime/src/worker-entry.ts#L37)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 与 `WorkerTask.id` 对应的唯一任务 id。 |
| `type` | `property` | `readonly type: string` | 任务类型键（如 `earcut`、`mvt-decode`）。 |
| `payload` | `property` | `readonly payload: unknown` | 任务输入；具体形状由 `type` 决定。 |

### `WorkerOutboundFailure` `interface`

失败时的出站消息。

```ts
interface WorkerOutboundFailure
```

源码定位: [`src/packages/runtime/src/worker-entry.ts#L63`](../../src/packages/runtime/src/worker-entry.ts#L63)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 对应入站 `id`。 |
| `ok` | `property` | `readonly ok: false` | 失败标记。 |
| `error` | `property` | `readonly error: string` | 可读错误信息。 |
| `code` | `property` | `readonly code?: string` | 可选稳定错误码（如 `GeoForgeError.code`）。 |

### `WorkerOutboundSuccess` `interface`

成功完成的出站消息。

```ts
interface WorkerOutboundSuccess
```

源码定位: [`src/packages/runtime/src/worker-entry.ts#L49`](../../src/packages/runtime/src/worker-entry.ts#L49)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 对应入站 `id`。 |
| `ok` | `property` | `readonly ok: true` | 成功标记。 |
| `result` | `property` | `readonly result: unknown` | 任务结果（可序列化子集）。 |
| `transferables` | `property` | `readonly transferables?: Transferable[]` | 可选 transferable 列表（真实 Worker 路径使用）。 |

### `WorkerPool` `interface`

Worker 池对外能力。

```ts
interface WorkerPool
```

源码定位: [`src/packages/runtime/src/worker-pool.ts#L104`](../../src/packages/runtime/src/worker-pool.ts#L104)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `initialize` | `method` | `initialize(config: WorkerPoolConfig): Promise<void>` | 初始化池；可重复调用时若已初始化则幂等 resolve。 |
| `isInitialized` | `property` | `readonly isInitialized: boolean` | 是否已 initialize 成功 |
| `workerCount` | `property` | `readonly workerCount: number` | 当前并发槽位数（initialize 后有效） |
| `submit` | `method` | `submit<TInput, TOutput>(task: WorkerTask<TInput, TOutput>): Promise<WorkerTaskResult<TOutput>>` | 提交单个任务。 |
| `submitBatch` | `method` | `submitBatch<TInput, TOutput>(tasks: WorkerTask<TInput, TOutput>[]): Promise<WorkerTaskResult<TOutput>[]>` | 批量提交；顺序不保证完成顺序，全部独立入队。 |
| `cancel` | `method` | `cancel(taskId: string): boolean` | 取消指定 ID：若在等待队列则移除并拒绝；若正在运行则标记取消（尽力）。 |
| `cancelByType` | `method` | `cancelByType(type: WorkerTaskType): number` | 按类型批量取消。 |
| `reprioritize` | `method` | `reprioritize(taskId: string, newPriority: number): boolean` | 调整等待中任务的优先级；运行中任务返回 false。 |
| `stats` | `property` | `readonly stats: { readonly activeWorkers: number; readonly idleWorkers: number; readonly queuedTasks: number; readonly runningTasks: number; readonly completedTasks: number; readonly failedTasks: number; readonly averageTaskTimeMs: number; readonly affinityHitCount: number;…` | 运行时统计快照（只读） |
| `terminate` | `method` | `terminate(): void` | 终止池：清空队列、拒绝挂起任务、尽力取消运行中任务；之后 submit 会抛错。 |

### `WorkerPoolConfig` `interface`

Worker 池配置。

```ts
interface WorkerPoolConfig
```

源码定位: [`src/packages/runtime/src/worker-pool.ts#L78`](../../src/packages/runtime/src/worker-pool.ts#L78)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `workerCount` | `property` | `readonly workerCount: number \| 'auto'` | 并发“槽位”数量；`'auto'` 时取 `navigator.hardwareConcurrency` 启发式裁剪。 限制同时运行的任务数量。 |
| `maxQueueSize` | `property` | `readonly maxQueueSize: number` | 等待队列最大长度。0 仅允许直接运行，所有槽忙时返回 WORKER_QUEUE_FULL。 |
| `taskTimeout` | `property` | `readonly taskTimeout: number` | 单任务超时（毫秒）；`<=0` 表示禁用超时。 超时后 Promise reject，并计为 failed。 |
| `enableTaskAffinity` | `property` | `readonly enableTaskAffinity?: boolean` | 是否启用任务类型与 Worker 槽位的亲和路由（O4）。 默认 `true`；为 `false` 时退化为按负载最少分配。 |

### `WorkerTask` `interface`

提交到池中的单个任务描述。

```ts
interface WorkerTask<TInput = unknown, TOutput = unknown>
```

源码定位: [`src/packages/runtime/src/worker-pool.ts#L33`](../../src/packages/runtime/src/worker-pool.ts#L33)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 调用方生成的全局唯一任务 ID，用于 cancel / reprioritize |
| `type` | `property` | `readonly type: WorkerTaskType` | 任务类型，用于 cancelByType 与统计分组 |
| `priority` | `property` | `readonly priority: number` | 优先级；数值越大越先执行。 范围建议 [0, 2^31-1]；相等时按入队顺序 FIFO。 |
| `input` | `property` | `readonly input: TInput` | 任务输入，入队时取得结构化克隆快照，重试沿用该快照。 |
| `transferables` | `property` | `readonly transferables?: Transferable[]` | 提交时即随输入移交所有权的对象列表，排队或取消不会退回已转移的缓冲区。 |
| `abortSignal` | `property` | `readonly abortSignal?: AbortSignal` | 可选中止信号；已 aborted 的任务立即拒绝 |

### `WorkerTaskResult` `interface`

任务完成结果。

```ts
interface WorkerTaskResult<TOutput = unknown>
```

源码定位: [`src/packages/runtime/src/worker-pool.ts#L61`](../../src/packages/runtime/src/worker-pool.ts#L61)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `taskId` | `property` | `readonly taskId: string` | 对应 WorkerTask.id |
| `output` | `property` | `readonly output: TOutput` | 任务处理器返回的计算结果 |
| `transferables` | `property` | `readonly transferables?: Transferable[]` | 任务处理器返回的可转移对象，归结果接收方所有。 |
| `durationMs` | `property` | `readonly durationMs: number` | 从调度开始到 resolve 的耗时（毫秒，performance.now） |

### `CameraType` `type`

相机维度类型标识。
- `2d`：平面地图
- `25d`：倾斜透视
- `3d`：球体/地球模式

```ts
type CameraType = '2d' | '25d' | '3d'
```

源码定位: [`src/packages/runtime/src/camera-controller.ts#L238`](../../src/packages/runtime/src/camera-controller.ts#L238)

### `ErrorCategory` `type`

错误大类，用于上层按类型做策略分流（网络退避、GPU 重建等）。

```ts
type ErrorCategory = 'network' | 'decode' | 'gpu' | 'worker' | 'unknown'
```

源码定位: [`src/packages/runtime/src/error-recovery.ts#L7`](../../src/packages/runtime/src/error-recovery.ts#L7)

### `FramePhase` `type`

帧阶段标签。
- `update`：输入/相机/调度等逻辑更新
- `render`：录制渲染命令/提交 GPU
- `postFrame`：统计、回收、调试输出
- `idle`：低优先级工作（仅在剩余预算内执行）

```ts
type FramePhase = 'idle' | 'update' | 'render' | 'postFrame'
```

源码定位: [`src/packages/runtime/src/frame-scheduler.ts#L24`](../../src/packages/runtime/src/frame-scheduler.ts#L24)

### `RequestPriority` `type`

请求优先级：数值越小越优先（内部映射为 0..4）。

```ts
type RequestPriority = 'critical' | 'high' | 'normal' | 'low' | 'prefetch'
```

源码定位: [`src/packages/runtime/src/request-scheduler.ts#L26`](../../src/packages/runtime/src/request-scheduler.ts#L26)

### `ResourceState` `type`

资源生命周期状态。

```ts
type ResourceState = | 'pending' | 'loading' | 'decoding' | 'uploading' | 'ready' | 'error' | 'evicted'
```

源码定位: [`src/packages/runtime/src/resource-manager.ts#L25`](../../src/packages/runtime/src/resource-manager.ts#L25)

### `ResourceType` `type`

资源大类：瓦片、矢量、地形、3D Tiles、样式、字形等。

```ts
type ResourceType = | 'tile-raster' | 'tile-vector' | 'tile-terrain' | 'tile-3dtiles' | 'geojson' | 'glyph' | 'sprite' | 'style' | 'custom'
```

源码定位: [`src/packages/runtime/src/resource-manager.ts#L11`](../../src/packages/runtime/src/resource-manager.ts#L11)

### `TileState` `type`

瓦片生命周期/缓存状态（调度器视角）。

```ts
type TileState = 'empty' | 'loading' | 'loaded' | 'error' | 'cached'
```

源码定位: [`src/packages/runtime/src/tile-scheduler.ts#L13`](../../src/packages/runtime/src/tile-scheduler.ts#L13)

### `ViewMode` `type`

视图模式枚举

```ts
type ViewMode = '2d' | '25d' | '3d'
```

源码定位: [`src/packages/runtime/src/view-morph.ts#L11`](../../src/packages/runtime/src/view-morph.ts#L11)

### `WorkerOutboundMessage` `type`

`handleWorkerMessage` 的联合返回类型。

```ts
type WorkerOutboundMessage = WorkerOutboundSuccess | WorkerOutboundFailure
```

源码定位: [`src/packages/runtime/src/worker-entry.ts#L77`](../../src/packages/runtime/src/worker-entry.ts#L77)

### `WorkerTaskType` `type`

支持的 Worker 任务类型（与 TileScheduler / StyleEngine 等约定对齐）。
共 16 种，含 `custom` 供扩展。

```ts
type WorkerTaskType = | 'mvt-decode' | 'raster-decode' | 'geojson-parse' | 'triangulate' | 'simplify' | 'rtree-build' | 'rtree-query' | 'label-collision' | 'text-shaping' | 'split-double' | 'terrain-mesh' | 'tiles3d-bvh' | 'antimeridian-cut' | 'cluster' | 'boolean-op' | 'custom'
```

源码定位: [`src/packages/runtime/src/worker-pool.ts#L9`](../../src/packages/runtime/src/worker-pool.ts#L9)

---

## `@gis-forge/camera-2d`

- **架构层**: `L3`（分组 `L3`）
- **入口文件**: [`src/packages/camera-2d/src/index.ts`](../../src/packages/camera-2d/src/index.ts)
- **职责**: 2D 平面正交投影相机与视口坐标逆变换

### `PlanarProjection` `class` `@internal`

在双精度世界像素中执行平面投影。每台相机独占临时向量，输出总是独立坐标。

```ts
class PlanarProjection
```

源码定位: [`src/packages/camera-2d/src/planar-projection.ts#L10`](../../src/packages/camera-2d/src/planar-projection.ts#L10)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `offset` | `method` | `offset(center: [number, number], zoom: number, location: [number, number]): [number, number]` | 投影到相对屏幕中心的 CSS 像素，选择离相机最近的世界副本。 |
| `location` | `method` | `location(center: [number, number], zoom: number, dx: number, dy: number): [number, number]` | 将相机相对像素反投影到连续的地理空间，保留跨线的经度次序。 |
| `align` | `method` | `align(center: [number, number], zoom: number, before: [number, number] \| null, after: [number, number] \| null): [number, number]` | 在同一缩放级别下平移相机，使指针下的地理点重新对齐锚点。 |
| `bounds` | `method` | `bounds(center: [number, number], zoom: number, width: number, height: number): BBox2D` | 计算正交视口覆盖的地理范围。跨日期线时经度保持连续，宽于一周时返回整个世界。 |
| `fit` | `method` | `fit(bounds: BBox2D, width: number, height: number, dx: number, dy: number, minZoom: number, maxZoom: number): { center: [number, number]; zoom: number } \| null` | 从两角在零级世界中的像素跨度直接解出合适的连续缩放和中心。 |

**示例**:

```ts
const projection = new PlanarProjection()
```

### `createCamera2D` `function` `@stable`

创建 2D 正交相机控制器。

返回的 Camera2D 实例提供：
- Web Mercator 投影下的正交渲染矩阵
- 惯性平移（环形缓冲区速度采样 + 指数衰减）
- flyTo 弧线动画和 easeTo 缓动动画
- 锚点缩放（以光标位置为中心缩放）
- 屏幕坐标 ↔ 经纬度双向转换
- 视口级地理包围盒约束

bearing / pitch / roll 在 2D 模式下固定为 0。
setBearing / setPitch / handleRotate 为 no-op。

```ts
function createCamera2D(options?: Camera2DOptions): Camera2D
```

源码定位: [`src/packages/camera-2d/src/Camera2D.ts#L2249`](../../src/packages/camera-2d/src/Camera2D.ts#L2249)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `Camera2DOptions` | 可选 | 初始化选项（中心、缩放、约束、惯性配置） |

**返回值**: `Camera2D` — Camera2D 实例

**示例**:

```ts
const cam = createCamera2D({
  center: [116.39, 39.91],
  zoom: 10,
  maxBounds: { west: 70, south: 10, east: 140, north: 55 },
});

// 每帧更新
function frame(dt: number) {
  const state = cam.update(dt, viewport);
  // 使用 state.vpMatrix 渲染
}

// 交互
canvas.addEventListener('pointerdown', (e) => cam.handlePanStart(e.clientX, e.clientY));
canvas.addEventListener('pointermove', (e) => cam.handlePanMove(e.clientX, e.clientY));
canvas.addEventListener('pointerup', () => cam.handlePanEnd());
canvas.addEventListener('wheel', (e) => cam.handleZoom(-e.deltaY * 0.01, e.clientX, e.clientY));
```

```ts
// 飞行到纽约
const anim = cam.flyTo({ center: [-74.006, 40.7128], zoom: 14, duration: 3000 });
await anim.finished;
```

```ts
// 获取可见范围用于数据加载
const bounds = cam.getVisibleBounds();
fetchData(bounds.west, bounds.south, bounds.east, bounds.north);
```

### `Camera2D` `interface`

2D 正交相机接口。
扩展 {@link CameraController} 基础接口，增加 2D 专用的坐标转换、
可见范围查询和细粒度状态查询方法。

bearing、pitch、roll 在 2D 模式下固定为 0。
setBearing / setPitch / handleRotate 为 no-op（静默忽略）。

```ts
interface Camera2D extends CameraController
```

源码定位: [`src/packages/camera-2d/src/Camera2D.ts#L316`](../../src/packages/camera-2d/src/Camera2D.ts#L316)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: '2d'` | 类型标识，始终为 '2d' |
| `isInertiaActive` | `property` | `readonly isInertiaActive: boolean` | 惯性是否正在运行（松手后的减速滑行阶段）。 不包含手势平移阶段（isPanning）和主动画阶段（isAnimating）。 |
| `isPanning` | `property` | `readonly isPanning: boolean` | 用户是否正在进行手势平移（handlePanStart → handlePanEnd 之间）。 |
| `isMoving` | `property` | `readonly isMoving: boolean` | 相机是否处于任何运动状态。 isMoving = isPanning \|\| isInertiaActive \|\| isAnimating。 可用于决定是否需要持续渲染（非运动时可降频）。 |
| `getVisibleBounds` | `method` | `getVisibleBounds(): BBox2D` | 获取当前视口可见的地理范围。 通过反投影四个屏幕角计算经纬度包围盒。 |
| `screenToLngLat` | `method` | `screenToLngLat(screenX: number, screenY: number): [number, number] \| null` | 将屏幕坐标转换为经纬度。 屏幕坐标原点在视口左上角，X 向右，Y 向下（CSS 像素）。 |
| `lngLatToScreen` | `method` | `lngLatToScreen(lon: number, lat: number): [number, number]` | 将经纬度转换为屏幕坐标。 返回的屏幕坐标原点在视口左上角，X 向右，Y 向下。 |
| `zoomAround` | `method` | `zoomAround(anchorScreenX: number, anchorScreenY: number, anchorLngLat: [number, number], newZoom: number): void` | 以锚点为中心缩放：锚点屏幕位置对应的地理坐标在缩放前后保持不变（Web Mercator 米空间）。 |

**示例**:

```ts
const cam = createCamera2D({ center: [116.39, 39.91], zoom: 12 });
cam.setZoom(14);
const state = cam.update(1/60, viewport);
const bounds = cam.getVisibleBounds();
```

### `Camera2DOptions` `interface`

Camera2D 构造选项。
控制 2D 正交相机的初始状态、约束参数和惯性行为。

```ts
interface Camera2DOptions
```

源码定位: [`src/packages/camera-2d/src/Camera2D.ts#L227`](../../src/packages/camera-2d/src/Camera2D.ts#L227)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `center` | `property` | `readonly center?: [number, number]` | 初始中心坐标 [经度, 纬度]（度）。 经度范围 [-180, 180]，纬度范围 [-85.05, 85.05]。 超出墨卡托有效范围的纬度会被自动钳制。 默认值：[0, 0]（几内亚湾，本初子午线与赤道交点）。 |
| `zoom` | `property` | `readonly zoom?: number` | 初始缩放级别。 连续值（支持小数），范围 [minZoom, maxZoom]。 z=0 为全球视图（1 个瓦片），z=22 约为建筑物级别。 默认值：4（大洲级别）。 |
| `minZoom` | `property` | `readonly minZoom?: number` | 最小缩放级别（含）。 用户无法缩放到此级别以下。 默认值：0。 |
| `maxZoom` | `property` | `readonly maxZoom?: number` | 最大缩放级别（含）。 用户无法缩放到此级别以上。 默认值：22。 |
| `minPitch` | `property` | `readonly minPitch?: number` | 最小俯仰角（弧度）。 2D 模式下固定为 0，此选项仅为兼容 CameraConstraints 接口。 默认值：0。 |
| `maxPitch` | `property` | `readonly maxPitch?: number` | 最大俯仰角（弧度）。 2D 模式下固定为 0，此选项仅为兼容 CameraConstraints 接口。 默认值：0。 |
| `maxBounds` | `property` | `readonly maxBounds?: BBox2D` | 可选地理包围盒约束。 设置后，相机视口将被限制在此范围内（视口级约束，非仅中心点）。 单位：度。west/south 为最小值，east/north 为最大值。 |
| `inertia` | `property` | `readonly inertia?: boolean` | 是否启用惯性平移。 开启时，松手后地图将以拖拽速度惯性滑行并逐渐减速。 默认值：true。 |
| `inertiaDecay` | `property` | `readonly inertiaDecay?: number` | 惯性衰减系数（归一化到 60fps 的每帧乘性因子）。 范围 (0, 1)：越接近 1 滑行距离越长。 实际衰减 = decay^(deltaTime * 60)。 默认值：0.85。 |
| `inertiaSampleFrames` | `property` | `readonly inertiaSampleFrames?: number` | 惯性采样缓冲区容量（帧数）。 控制用于估算拖拽速度的最近样本数量。 范围 [2, 30]，默认值：5。 |

**示例**:

```ts
const options: Camera2DOptions = {
  center: [116.39, 39.91],
  zoom: 10,
  minZoom: 3,
  maxZoom: 18,
  maxBounds: { west: 70, south: 10, east: 140, north: 55 },
  inertia: true,
  inertiaDecay: 0.85,
  inertiaSampleFrames: 5,
};
```

---

## `@gis-forge/camera-25d`

- **架构层**: `L3`（分组 `L3`）
- **入口文件**: [`src/packages/camera-25d/src/index.ts`](../../src/packages/camera-25d/src/index.ts)
- **职责**: 2.5D 透视倾斜相机（Pitch 0–85° / Bearing 旋转 / 视锥计算）

### `constrainCameraToTerrain` `function` `@internal`

将轨道抬至地形之上，并给近平面留出安全间距。

```ts
function constrainCameraToTerrain(camera: CameraState, viewport: Viewport, sample: TerrainSampler, elevationRange: readonly [number, number] = DEFAULT_TERRAIN_ELEVATION_RANGE, collisionSample: TerrainSampler = sample, frame: { state: { center: [number, number]; terrainElevationRange: [number, number]; targetElevation: number; zoom: number; bearing: number; pitch: number; roll: number; fov: number; altitude: number; ... 6 more ...; inverseVPMatrix: Float32Array<...>; }; eye:…
```

源码定位: [`src/packages/camera-25d/src/terrain-camera.ts#L79`](../../src/packages/camera-25d/src/terrain-camera.ts#L79)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `camera` | `CameraState` | 必填 | 未约束的相机 |
| `viewport` | `Viewport` | 必填 | 视口，CSS 像素 |
| `sample` | `TerrainSampler` | 必填 | 轨道目标高程，米 |
| `elevationRange` | `readonly [number, number]` | 可选 | 潜在地形范围，米 |
| `collisionSample` | `TerrainSampler` | 可选 | 兼顾当前网格和目标高程的碰撞采样 |
| `frame` | `{ state: { center: [number, number]; terrainElevationRange: [number, number]; targetElevation: number; zoom: number; bearing: number; pitch: number; roll: number; fov: number; altitude: number; ... 6 more ...; inverseVPMatrix: Float32Array<...>; }; eye: Float…` | 可选 | 可选的独占快照存储，在调用方归还前有效 |

**返回值**: `CameraState` — 与当前有限反向深度矩阵一致的独立快照

**示例**:

```ts
const view = constrainCameraToTerrain(base, viewport, sample);
```

### `createCamera25D` `function` `@stable`

创建 2.5D 透视相机控制器。

返回的 Camera25D 实例提供：
- Web Mercator 投影下的透视渲染矩阵（Reversed-Z）
- bearing（方位角）和 pitch（俯仰角）交互支持
- 三通道独立惯性衰减（pan / bearing / pitch）
- flyTo 弧线动画和 easeTo 缓动动画（含 bearing/pitch 插值）
- resetNorth / resetNorthPitch / snapToNorth 旋转复位动画
- 锚点缩放（以光标位置为中心缩放）
- 射线-平面相交的 screenToLngLat（高 pitch 兼容）
- 地平线 Y 计算
- 视口级地理包围盒约束

```ts
function createCamera25D(options?: Camera25DOptions): Camera25D
```

源码定位: [`src/packages/camera-25d/src/Camera25D.ts#L2990`](../../src/packages/camera-25d/src/Camera25D.ts#L2990)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `Camera25DOptions` | 可选 | 初始化选项 |

**返回值**: `Camera25D` — Camera25D 实例

**示例**:

```ts
const cam = createCamera25D({
  center: [116.39, 39.91],
  zoom: 10,
  bearing: 0,
  pitch: Math.PI / 6,
  maxBounds: { west: 70, south: 10, east: 140, north: 55 },
});

// 每帧更新
function frame(dt: number) {
  const state = cam.update(dt, viewport);
  // 使用 state.vpMatrix 渲染
}

// 交互
canvas.addEventListener('pointerdown', (e) => cam.handlePanStart(e.clientX, e.clientY));
canvas.addEventListener('pointermove', (e) => cam.handlePanMove(e.clientX, e.clientY));
canvas.addEventListener('pointerup', () => cam.handlePanEnd());
canvas.addEventListener('wheel', (e) => cam.handleZoom(-e.deltaY * 0.01, e.clientX, e.clientY));

// 旋转/倾斜（右键拖拽或双指旋转）
cam.handleRotate(bearingDelta, pitchDelta);

// 复位
await cam.resetNorth().finished;
await cam.resetNorthPitch().finished;
cam.snapToNorth();
```

```ts
// 飞行到上海并倾斜视角
const anim = cam.flyTo({
  center: [121.47, 31.23],
  zoom: 14,
  bearing: Math.PI / 4,
  pitch: Math.PI / 4,
  duration: 3000,
});
await anim.finished;
```

### `createTerrainCameraPool` `function` `@internal`

分离渲染帧与同步查询的存储，确保连续交互不改写仍在使用的相机。

```ts
function createTerrainCameraPool(): ObjectPool<{ state: { center: [number, number]; terrainElevationRange: [number, number]; targetElevation: number; zoom: number; bearing: number; pitch: number; roll: number; fov: number; altitude: number; ... 6 more ...; inverseVPMatrix: Float32Array<...>; };…
```

源码定位: [`src/packages/camera-25d/src/terrain-camera.ts#L38`](../../src/packages/camera-25d/src/terrain-camera.ts#L38)

**返回值**: `ObjectPool<{ state: { center: [number, number]; terrainElevationRange: [number, number]; targetElevation: number; zoom: number; bearing: number; pitch: number; roll: number; fov: number; altitude: number; ... 6 more ...; inverseVPMatrix: Float32Array<...>; };…` — 每个地图独立拥有的快照池

**示例**:

```ts
const pool = createTerrainCameraPool();
```

### `fitTerrainBounds` `function` `@internal`

求已知姿态下的最大连续缩放。每个候选中心都经地形和碰撞约束重新检查。

```ts
function fitTerrainBounds(bounds: BBox2D, viewport: Viewport, padding: readonly [top: number, right: number, bottom: number, left: number], minZoom: number, maxZoom: number, viewAt: ViewAt, sample?: TerrainSampler): { center: Point; zoom: number } | null
```

源码定位: [`src/packages/camera-25d/src/terrain-bounds.ts#L167`](../../src/packages/camera-25d/src/terrain-bounds.ts#L167)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `bounds` | `BBox2D` | 必填 | 目标经纬度范围，允许跨日期线 |
| `viewport` | `Viewport` | 必填 | 可用屏幕的原始视口 |
| `padding` | `readonly [top: number, right: number, bottom: number, left: number]` | 必填 | 上右下左留白，CSS 像素 |
| `minZoom` | `number` | 必填 | 最低允许缩放 |
| `maxZoom` | `number` | 必填 | 最高允许缩放 |
| `viewAt` | `ViewAt` | 必填 | 预设实际渲染的相机计算路径 |
| `sample` | `TerrainSampler` | 可选 | 显示地表高程采样，米 |

**返回值**: `{ center: Point; zoom: number } | null` — 中心与缩放，输入无效时返回 null

**示例**:

```ts
fitTerrainBounds(bounds, viewport, [0, 0, 0, 0], 0, 22, viewAt)
```

### `isStableTerrainAnchor` `function` `@internal`

检查已命中的地面点能否作为拖拽或缩放锚点。该判断不改变拾取和坐标查询。

```ts
function isStableTerrainAnchor(camera: CameraState, viewport: Viewport, point: [number, number], hit: [number, number], sample: TerrainSampler): boolean
```

源码定位: [`src/packages/camera-25d/src/terrain-gesture.ts#L20`](../../src/packages/camera-25d/src/terrain-gesture.ts#L20)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `camera` | `CameraState` | 必填 | 经过地形碰撞修正的相机 |
| `viewport` | `Viewport` | 必填 | 画布视口，CSS 像素 |
| `point` | `[number, number]` | 必填 | 指针相对画布的坐标，CSS 像素 |
| `hit` | `[number, number]` | 必填 | 射线命中的连续经纬度，度 |
| `sample` | `TerrainSampler` | 必填 | 实际显示高程采样，米 |

**返回值**: `boolean` — 相邻像素在交点所在水平面上的位移增益是否可控

**示例**:

```ts
isStableTerrainAnchor(camera, viewport, [600, 296], hit, sample)
```

### `projectTerrainPoint` `function` `@internal`

投影到距相机最近的世界副本，采样器始终接收规范经度。

```ts
function projectTerrainPoint(camera: CameraState, width: number, height: number, point: [number, number], sample: TerrainSampler): [number, number]
```

源码定位: [`src/packages/camera-25d/src/terrain-camera.ts#L151`](../../src/packages/camera-25d/src/terrain-camera.ts#L151)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `camera` | `CameraState` | 必填 | 当前地形相机 |
| `width` | `number` | 必填 | 视口宽度，CSS 像素 |
| `height` | `number` | 必填 | 视口高度，CSS 像素 |
| `point` | `[number, number]` | 必填 | 经纬度，度 |
| `sample` | `TerrainSampler` | 必填 | 地形采样函数，米 |

**返回值**: `[number, number]` — 屏幕 CSS 像素

**示例**:

```ts
projectTerrainPoint(camera, 1200, 800, [-179.9, 40], sample);
```

### `terrainBounds` `function` `@internal`

计算可见地表的地理包围盒。平地直接裁剪视锥，地形按已加载高程估算局部高差。

```ts
function terrainBounds(camera: CameraState, viewport: Viewport, sample?: TerrainSampler): BBox2D
```

源码定位: [`src/packages/camera-25d/src/terrain-bounds.ts#L79`](../../src/packages/camera-25d/src/terrain-bounds.ts#L79)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `camera` | `CameraState` | 必填 | 地形相机快照 |
| `viewport` | `Viewport` | 必填 | 可视区域，CSS 像素 |
| `sample` | `TerrainSampler` | 可选 | 当前显示的地表采样器，无地形省略 |

**返回值**: `BBox2D` — 跨日期线时保持连续的经度范围，纬度不超过墨卡托边界

**示例**:

```ts
terrainBounds(camera, viewport)
```

### `unprojectTerrainPoint` `function` `@internal`

在有限视锥内寻找沿屏幕射线的第一个地形交点。

```ts
function unprojectTerrainPoint(camera: CameraState, width: number, height: number, point: [number, number], sample: TerrainSampler): [number, number] | null
```

源码定位: [`src/packages/camera-25d/src/terrain-camera.ts#L172`](../../src/packages/camera-25d/src/terrain-camera.ts#L172)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `camera` | `CameraState` | 必填 | 当前地形相机 |
| `width` | `number` | 必填 | 视口宽度，CSS 像素 |
| `height` | `number` | 必填 | 视口高度，CSS 像素 |
| `point` | `[number, number]` | 必填 | 屏幕坐标，CSS 像素 |
| `sample` | `TerrainSampler` | 必填 | 地形高程查询，米 |

**返回值**: `[number, number] | null` — 相对当前世界副本连续的经纬度，无交点返回 null

**示例**:

```ts
unprojectTerrainPoint(camera, 1200, 800, [600, 400], sample)
```

### `Camera25D` `interface`

2.5D 透视相机接口。
扩展 {@link CameraController} 基础接口，增加 bearing/pitch 交互、
旋转复位动画、地平线计算和透视坐标转换。

与 Camera2D 的核心区别：
- 透视投影（perspectiveReversedZ）替代正交投影
- bearing/pitch 可变且支持交互
- 三通道独立惯性衰减
- 地平线 Y 计算
- 射线-平面相交的 screenToLngLat

```ts
interface Camera25D extends CameraController
```

源码定位: [`src/packages/camera-25d/src/Camera25D.ts#L384`](../../src/packages/camera-25d/src/Camera25D.ts#L384)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: '25d'` | 类型标识，始终为 '25d' |
| `isInertiaActive` | `property` | `readonly isInertiaActive: boolean` | 惯性是否正在运行（松手后的减速滑行/旋转/倾斜阶段）。 任一通道（pan/bearing/pitch）有非零速度即为 true。 |
| `isPanning` | `property` | `readonly isPanning: boolean` | 用户是否正在进行手势平移（handlePanStart → handlePanEnd 之间）。 |
| `isMoving` | `property` | `readonly isMoving: boolean` | 相机是否处于任何运动状态。 isMoving = isPanning \|\| isInertiaActive \|\| isAnimating。 |
| `setBearing` | `method` | `setBearing(bearing: number): void` | 设置方位角 bearing（弧度）。 **2.5D 模式下有效**：立即更改旋转角。 值会被归一化到 [-π, π]。 |
| `setPitch` | `method` | `setPitch(pitch: number): void` | 设置俯仰角 pitch（弧度）。 **2.5D 模式下有效**：自动钳制到 [0, maxPitch]。 |
| `resetNorth` | `method` | `resetNorth(options?: { duration?: number }): CameraAnimation` | 动画复位方位角到正北（bearing=0）。 pitch 保持不变。 |
| `resetNorthPitch` | `method` | `resetNorthPitch(options?: { duration?: number }): CameraAnimation` | 动画同时复位方位角和俯仰角（bearing=0, pitch=0）。 |
| `snapToNorth` | `method` | `snapToNorth(options?: { duration?: number }): CameraAnimation` | 若 bearing 接近正北（\|bearing\| < SNAP_TO_NORTH_THRESHOLD）， 则动画吸附到正北；否则不执行任何操作。 |
| `getHorizonY` | `method` | `getHorizonY(): number` | 计算当前视口中地平线的 Y 坐标（CSS 像素，从顶部计）。 在高 pitch 场景下用于裁剪地平线以上区域。 pitch=0 时返回 0（地平线在视口上方不可见）。 |
| `getVisibleBounds` | `method` | `getVisibleBounds(): BBox2D` | 获取当前视口可见的地理范围。 通过反投影视口角点到地面平面计算经纬度包围盒。 高 pitch 时底部角点更远、顶部角点可能在地平线以上。 |
| `screenToLngLat` | `method` | `screenToLngLat(screenX: number, screenY: number): [number, number] \| null` | 将屏幕坐标转换为经纬度（射线-地面平面相交）。 在高 pitch 时若射线未命中地面（指向天空），返回 null。 |
| `lngLatToScreen` | `method` | `lngLatToScreen(lon: number, lat: number): [number, number]` | 将经纬度转换为屏幕坐标。 |
| `zoomAround` | `method` | `zoomAround(anchorScreenX: number, anchorScreenY: number, anchorLngLat: [number, number], newZoom: number): void` | 以锚点为中心缩放：俯仰近 0 时与 2D 相同（墨卡托米空间）；否则先应用目标 zoom 再按屏幕误差修正中心。 |

**示例**:

```ts
const cam = createCamera25D({
  center: [116.39, 39.91],
  zoom: 12,
  pitch: Math.PI / 6,
  bearing: 0.5,
});
cam.setBearing(Math.PI / 4);
cam.setPitch(Math.PI / 4);
const state = cam.update(1/60, viewport);
```

### `Camera25DOptions` `interface`

Camera25D 构造选项。
控制 2.5D 透视相机的初始状态、约束参数和三通道惯性行为。

```ts
interface Camera25DOptions
```

源码定位: [`src/packages/camera-25d/src/Camera25D.ts#L263`](../../src/packages/camera-25d/src/Camera25D.ts#L263)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `center` | `property` | `readonly center?: [number, number]` | 初始中心坐标 [经度, 纬度]（度）。 经度范围 [-180, 180]，纬度范围 [-85.05, 85.05]。 超出墨卡托有效范围的纬度会被自动钳制。 默认值：[0, 0]（几内亚湾，本初子午线与赤道交点）。 |
| `zoom` | `property` | `readonly zoom?: number` | 初始缩放级别。 连续值（支持小数），范围 [minZoom, maxZoom]。 z=0 为全球视图（1 个瓦片），z=22 约为建筑物级别。 默认值：1。 |
| `minZoom` | `property` | `readonly minZoom?: number` | 最小缩放级别（含）。 用户无法缩放到此级别以下。 默认值：0。 |
| `maxZoom` | `property` | `readonly maxZoom?: number` | 最大缩放级别（含）。 用户无法缩放到此级别以上。 默认值：22。 |
| `maxBounds` | `property` | `readonly maxBounds?: BBox2D` | 可选地理包围盒约束。 设置后，相机中心将被限制在此范围内。 单位：度。west/south 为最小值，east/north 为最大值。 |
| `bearing` | `property` | `readonly bearing?: number` | 初始方位角 bearing（弧度）。 0 = 正北（默认），正值顺时针。 范围会被归一化到 [-π, π]。 默认值：0。 |
| `pitch` | `property` | `readonly pitch?: number` | 初始俯仰角 pitch（弧度）。 0 = 正俯视，正值向地平线倾斜。 自动钳制到 [0, maxPitch]。 默认值：0。 |
| `maxPitch` | `property` | `readonly maxPitch?: number` | 最大俯仰角（弧度）。 用户无法将俯仰倾斜超过此角度。 默认值：1.4835（≈85°）。 |
| `fov` | `property` | `readonly fov?: number` | 垂直视场角 FOV（弧度）。 控制透视投影的张角，值越大透视越夸张。 典型范围 [0.3, 1.2]（约 17°~69°）。 默认值：0.6435（≈36.87°）。 |
| `inertia` | `property` | `readonly inertia?: boolean` | 是否启用惯性。 开启时松手后地图将以拖拽速度惯性滑行/旋转/倾斜。 默认值：true。 |
| `panInertiaDecay` | `property` | `readonly panInertiaDecay?: number` | 平移惯性衰减系数（归一化到 60fps）。 范围 (0, 1)：越接近 1 滑行距离越长。 默认值：0.85。 |
| `bearingInertiaDecay` | `property` | `readonly bearingInertiaDecay?: number` | 旋转（bearing）惯性衰减系数。 范围 (0, 1)：越接近 1 旋转惯性越长。 默认值：0.75。 |
| `pitchInertiaDecay` | `property` | `readonly pitchInertiaDecay?: number` | 俯仰（pitch）惯性衰减系数。 范围 (0, 1)：越接近 1 倾斜惯性越长。 默认值：0.7。 |

**示例**:

```ts
const options: Camera25DOptions = {
  center: [116.39, 39.91],
  zoom: 10,
  bearing: 0,
  pitch: Math.PI / 6,
  maxPitch: 1.4835,
  fov: 0.6435,
  inertia: true,
  panInertiaDecay: 0.85,
  bearingInertiaDecay: 0.75,
  pitchInertiaDecay: 0.7,
};
```

### `TerrainCameraFrame` `type`

地形相机独占的快照存储，只能通过所属的快照池获取和归还。

```ts
type TerrainCameraFrame = ReturnType<typeof createTerrainFrame>
```

源码定位: [`src/packages/camera-25d/src/terrain-camera.ts#L30`](../../src/packages/camera-25d/src/terrain-camera.ts#L30)

---

## `@gis-forge/camera-3d`

- **架构层**: `L3`（分组 `L3`）
- **入口文件**: [`src/packages/camera-3d/src/index.ts`](../../src/packages/camera-3d/src/index.ts)
- **职责**: 3D 椭球轨道与飞行相机（有限 Reversed-Z 与近地面碰撞保护）

### `altitudeFromZoom` `function` `@experimental`

将 Web Mercator 连续缩放级别换算为等效 3D 球面俯视相机高度（米）。

与 `src/view-transfer.ts`、`src/search-navigation.ts` 和 2D/2.5D 共用同一套
`groundResolution(clampLatitude(latDeg), zoom) * focalLength(viewportHeight, fovRad)` 尺度契约，
保证 2D / 2.5D / 3D 切换与状态栏 `zoom` 读数完全一致。

```ts
function altitudeFromZoom(zoom: number, latDeg: number = 0, viewportHeight: number = DEFAULT_VIEWPORT_HEIGHT, fovRad: number = DEFAULT_FOV): number
```

源码定位: [`src/packages/camera-3d/src/Camera3D.ts#L279`](../../src/packages/camera-3d/src/Camera3D.ts#L279)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `zoom` | `number` | 必填 | 连续缩放级别（通常在 `[0, 22]`） |
| `latDeg` | `number` | 可选 | 目标纬度（度），自动裁剪至 Web Mercator 有效范围 `±85.0511°` |
| `viewportHeight` | `number` | 可选 | 视口 CSS 高度（像素），缺省或非正时回退至 `800` |
| `fovRad` | `number` | 可选 | 垂直视场角（弧度），缺省或越界时回退至 `π/4` |

**返回值**: `number` — 等效相机海拔（米）

**示例**:

```ts
altitudeFromZoom(15, 39.9093, 800, Math.PI / 4)
```

### `createCamera3D` `function`

```ts
function createCamera3D(opts: Camera3DOptions): Camera3D
```

源码定位: [`src/packages/camera-3d/src/Camera3D.ts#L513`](../../src/packages/camera-3d/src/Camera3D.ts#L513)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `opts` | `Camera3DOptions` | 必填 |  |

**返回值**: `Camera3D`

### `createCameraAnchorConstraint` `function` `@internal`

创建精确屏幕锚点约束。局部射线的 right/up/forward 分量决定透视屏幕坐标；
移动后将该射线最短旋转到新位置通往锚点的方向，即可保持原屏幕坐标。
所有暂存数组只在创建时分配，capture/restore 不分配对象、不持有外部数组。

```ts
function createCameraAnchorConstraint(camera: Camera3D): CameraAnchorConstraint
```

源码定位: [`src/packages/camera-3d/src/CameraAnchorConstraint.ts#L67`](../../src/packages/camera-3d/src/CameraAnchorConstraint.ts#L67)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `camera` | `Camera3D` | 必填 | 通过 look 原语仅旋转朝向的三维相机。 |

**返回值**: `CameraAnchorConstraint` — 独立、一次消费的约束；随其宿主释放引用即可回收。

**示例**:

```ts
const constraint = createCameraAnchorConstraint(camera);
constraint.capture(surfacePoint);
camera.zoomIn(100);
constraint.restore();
```

### `eastNorthUpToFixedFrame` `function`

在 ECEF 点 center 处构建 East-North-Up → Fixed 变换矩阵（4x4 列主序 Float64）。
对标 Cesium Transforms.eastNorthUpToFixedFrame。

```ts
function eastNorthUpToFixedFrame(out: Float64Array, center: Float64Array): void
```

源码定位: [`src/packages/camera-3d/src/Camera3D.ts#L197`](../../src/packages/camera-3d/src/Camera3D.ts#L197)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `out` | `Float64Array` | 必填 | 输出 Float64Array(16)，列主序 4x4 |
| `center` | `Float64Array` | 必填 | ECEF 坐标 Float64Array(3) |

**返回值**: `void`

### `zoomFromAltitude` `function` `@experimental`

将 3D 相机至地表目标的距离（米）换算为连续 Web Mercator 缩放级别。

```ts
function zoomFromAltitude(distanceMeters: number, latDeg: number = 0, viewportHeight: number = DEFAULT_VIEWPORT_HEIGHT, fovRad: number = DEFAULT_FOV, minZoom: number = DEFAULT_MIN_ZOOM, maxZoom: number = DEFAULT_MAX_ZOOM): number
```

源码定位: [`src/packages/camera-3d/src/Camera3D.ts#L316`](../../src/packages/camera-3d/src/Camera3D.ts#L316)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `distanceMeters` | `number` | 必填 | 相机至屏幕中心地表交点的斜距（或朝天时退化为相机海拔），单位米 |
| `latDeg` | `number` | 可选 | 屏幕中心地表纬度（度），自动裁剪至 Web Mercator 有效范围 `±85.0511°` |
| `viewportHeight` | `number` | 可选 | 视口 CSS 高度（像素），缺省或非正时回退至 `800` |
| `fovRad` | `number` | 可选 | 垂直视场角（弧度），缺省或越界时回退至 `π/4` |
| `minZoom` | `number` | 可选 | 最小缩放级别下限，默认 `0` |
| `maxZoom` | `number` | 可选 | 最大缩放级别上限，默认 `22` |

**返回值**: `number` — 钳制在 `[minZoom, maxZoom]` 内的连续缩放级别

**示例**:

```ts
zoomFromAltitude(20_000_000, 39.9093, 800, Math.PI / 4)
```

### `Camera3D` `interface`

```ts
interface Camera3D extends CameraController
```

源码定位: [`src/packages/camera-3d/src/Camera3D.ts#L420`](../../src/packages/camera-3d/src/Camera3D.ts#L420)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: '3d'` | 相机类型标识 |
| `setPosition` | `method` | `setPosition(lon: number, lat: number, alt: number): void` |  |
| `getZoom` | `method` | `getZoom(viewportHeight?: number): number` | 根据当前实时 ECEF 位置与视线方向计算连续 Web Mercator 缩放级别。 即使在调用 setPosition / zoomIn 后、下一帧 update() 运行前，仍返回即时一致的结果。 |
| `getPosition` | `method` | `getPosition(): { lon: number; lat: number; alt: number }` |  |
| `setHeadingPitchRoll` | `method` | `setHeadingPitchRoll(heading: number, pitch: number, roll: number): void` |  |
| `lookAt` | `method` | `lookAt(target: [number, number, number], offset?: { heading?: number; bearing?: number; pitch?: number; range?: number }): void` |  |
| `terrainCollisionEnabled` | `property` | `readonly terrainCollisionEnabled: boolean` |  |
| `setTerrainCollisionEnabled` | `method` | `setTerrainCollisionEnabled(enabled: boolean): void` |  |
| `setMinAltitudeAboveTerrain` | `method` | `setMinAltitudeAboveTerrain(meters: number): void` |  |
| `queryTerrainHeight` | `method` | `queryTerrainHeight(lon: number, lat: number): Promise<number>` |  |
| `ellipsoidCollisionEnabled` | `property` | `readonly ellipsoidCollisionEnabled: boolean` | 椭球碰撞检测开关。 对标 Cesium ScreenSpaceCameraController.enableCollisionDetection。 启用时（默认）相机不能穿透 (R + minimumZoomDistance) 椭球； 关闭时允许相机进入地球内部（地下视角）。 |
| `setEllipsoidCollisionEnabled` | `method` | `setEllipsoidCollisionEnabled(enabled: boolean): void` |  |
| `minimumZoomDistance` | `property` | `readonly minimumZoomDistance: number` | 当前 minimumZoomDistance（米）——硬性配置下界 |
| `maximumZoomDistance` | `property` | `readonly maximumZoomDistance: number` | 当前 maximumZoomDistance（米） |
| `effectiveMinAltitude` | `property` | `readonly effectiveMinAltitude: number` | 当前有效的最小高度（米）= max(minimumZoomDistance, minTerrainAlt)。 仅由位置配置和显式地表净空约束决定，切换影像源或几何层级不改变此值。 globe-interaction.handleZoom 应使用这个值作为 minHeight，而不是裸 minimumZoomDistance。 |
| `flyToPosition` | `method` | `flyToPosition(options: { lon: number; lat: number; alt: number; heading?: number; bearing?: number; pitch?: number; duration?: number }): CameraAnimation` |  |
| `getOrientation` | `method` | `getOrientation(): { bearing: number; pitch: number; roll: number }` |  |
| `setOrientation` | `method` | `setOrientation(bearing: number, pitch: number, roll: number): void` |  |
| `getPositionECEF` | `method` | `getPositionECEF(): Float64Array` |  |
| `getDirection` | `method` | `getDirection(): Float64Array` |  |
| `getUp` | `method` | `getUp(): Float64Array` |  |
| `getRight` | `method` | `getRight(): Float64Array` |  |
| `getConstrainedAxis` | `method` | `getConstrainedAxis(): Float64Array \| null` |  |
| `setConstrainedAxis` | `method` | `setConstrainedAxis(axis: Float64Array \| null): void` | 替换 constrainedAxis。传 null 则移除约束。 对标 Cesium Camera.constrainedAxis setter。 |
| `rotate` | `method` | `rotate(axis: Float64Array, angle: number): void` |  |
| `rotateRight` | `method` | `rotateRight(angle: number): void` |  |
| `rotateUp` | `method` | `rotateUp(angle: number): void` |  |
| `look` | `method` | `look(axis: Float64Array, angle: number): void` |  |
| `zoomIn` | `method` | `zoomIn(amount: number): void` |  |
| `moveAlongDirection` | `method` | `moveAlongDirection(direction: Float64Array, distance: number): void` |  |
| `setPositionDirectionUp` | `method` | `setPositionDirectionUp(pos: Float64Array, dir: Float64Array, up: Float64Array): void` | 直接设置相机的 position/direction/up（ECEF 世界空间）。 对标 Cesium handleZoom sub-path B 中直接写入 camera.position / camera.direction / camera.up。 内部自动重正交化 right/up（Gram-Schmidt）并 clamp altitude。 |
| `setTransform` | `method` | `setTransform(transform: Float64Array): void` | 将 position/direction/up 从世界空间转换到 transform 定义的局部空间。 对标 Cesium Camera._setTransform：保存世界坐标快照，乘以逆变换写入局部坐标。 调用后 getPositionECEF/getDirection/getUp 返回的是局部空间向量。 必须与 restoreTransform 配对使用。 |
| `restoreTransform` | `method` | `restoreTransform(): void` | 将 position/direction/up 从局部空间转换回世界空间。 与 setTransform 配对调用。 |

### `Camera3DOptions` `interface`

```ts
interface Camera3DOptions
```

源码定位: [`src/packages/camera-3d/src/Camera3D.ts#L402`](../../src/packages/camera-3d/src/Camera3D.ts#L402)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `position` | `property` | `readonly position?: { lon: number; lat: number; alt: number }` |  |
| `bearing` | `property` | `readonly bearing?: number` |  |
| `pitch` | `property` | `readonly pitch?: number` |  |
| `fov` | `property` | `readonly fov?: number` |  |
| `minimumZoomDistance` | `property` | `readonly minimumZoomDistance?: number` |  |
| `maximumZoomDistance` | `property` | `readonly maximumZoomDistance?: number` |  |
| `enableCollisionDetection` | `property` | `readonly enableCollisionDetection?: boolean` | 是否启用椭球碰撞检测（默认 true）。 启用时所有改变 position 的原语（zoomIn / moveAlongDirection / setPositionDirectionUp）都会做 ray-ellipsoid 求交拒入， 保证相机不会穿透 (R + minimumZoomDistance) 的安全椭球。 关闭时允许相机进入地球内部（地下视角，对标 Cesium ScreenSpaceCameraController.enableCollisionDetection=false）。 |

### `CameraAnchorConstraint` `interface` `@internal`

单次相机移动的屏幕锚点约束；数据按实例持有，无 GPU 资源。

```ts
interface CameraAnchorConstraint
```

源码定位: [`src/packages/camera-3d/src/CameraAnchorConstraint.ts#L8`](../../src/packages/camera-3d/src/CameraAnchorConstraint.ts#L8)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `capture` | `method` | `capture(anchor: Float64Array \| null): boolean` | 复制可见锚点及其相机局部射线；每次调用先清除之前的记录。 |
| `restore` | `method` | `restore(): boolean` | 消费记录，在移动及高度约束之后仅旋转朝向，恢复锚点的屏幕射线。 投影参数及坐标空间必须与 capture 时一致；相机位置和高度不变。 |

---

## `@gis-forge/view-morph`

- **架构层**: `L3`（分组 `L3`）
- **入口文件**: [`src/packages/view-morph/src/index.ts`](../../src/packages/view-morph/src/index.ts)
- **职责**: 2D ↔ 2.5D ↔ 3D 连续无跳变视图变形相机与锚点拖拽求解器

### `UnifiedAnchorSolver` `class` `@internal`

Solve changes of globe centre in a private camera. Trials never affect the
rendered matrices, and all projection outputs are reused between events.

```ts
class UnifiedAnchorSolver
```

源码定位: [`src/packages/view-morph/src/unified-anchor.ts#L204`](../../src/packages/view-morph/src/unified-anchor.ts#L204)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `solve` | `method` | `solve(out: [number, number], anchor: readonly [number, number], point: readonly [number, number], center: readonly [number, number], zoom: number, bearing: number, pitch: number, width: number, height: number): boolean` | Fit a visible ground point to the pointer or pinch midpoint at the new zoom. An oblate ellipsoid is invariant under rotation around its polar axis. The picked latitude therefore depends only on centre latitude. Solve that one equation, then turn the central meridian to match longitude exactly. |
| `pan` | `method` | `pan(out: [number, number], dx: number, dy: number, center: readonly [number, number], zoom: number, bearing: number, pitch: number, width: number, height: number): boolean` | Rotate continuously for a drag starting over sky or leaving the visible globe. |
| `drag` | `method` | `drag(out: [number, number, number], anchor: readonly [number, number] \| null, point: readonly [number, number], previous: readonly [number, number], center: readonly [number, number], zoom: number, bearing: number, pitch: number, width: number, height: number, constrainPolarAxis: boolean = true): boolean` | Solve a 3D globe gesture (`[lon, lat, bearing]` in degrees).  When `constrainPolarAxis` is `true` (default, matching CesiumJS `camera.constrainedAxis = UNIT_Z`), horizontal motion rotates around Earth's polar axis and vertical motion clamps smoothly before crossing the North or South Pole (`±MAX_CONSTRAINED_POLAR_LAT`) while keeping `bearing` locked (no over-the-pole inversion, no 180° meridian snap, and no roll drift).  When `constrainPolarAxis` is explicitly set to `false` (matching CesiumJS `constrainedAxis = undefined`), mid-latitudes remain fixed-bearing while polar navigation switches seamlessly to minimal-twist 3D Rodrigues frame rotation across `±90°`. |

**示例**:

```ts
const solver = new UnifiedAnchorSolver()
```

### `UnifiedOrbit` `class` `@internal`

A reusable relative-to-eye camera for the WGS84 endpoint. Own one instance per
frame slot so the next update cannot overwrite a pending submission's matrices.

```ts
class UnifiedOrbit
```

源码定位: [`src/packages/view-morph/src/unified-orbit.ts#L48`](../../src/packages/view-morph/src/unified-orbit.ts#L48)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `cameraECEF` | `property` | `readonly cameraECEF: [number, number, number]` | Absolute observer ECEF in metres, retained as a double-precision tuple for Globe consumers. |
| `direction` | `property` | `readonly direction: Float64Array<ArrayBuffer>` | Forward unit vector in ECEF. |
| `right` | `property` | `readonly right: Float64Array<ArrayBuffer>` | Screen-right unit vector in ECEF. |
| `up` | `property` | `readonly up: Float64Array<ArrayBuffer>` | Screen-up unit vector in ECEF. |
| `eye` | `property` | `readonly eye: { lon: number; lat: number; alt: number; bearing: number; pitch: number; roll: number; }` | Borrowed geographic observer and orientation in degrees and metres. |
| `projectionMatrix` | `property` | `readonly projectionMatrix: Mat4d` | Finite reversed projection before temporal jitter, column-major. |
| `vpMatrix` | `property` | `readonly vpMatrix: Mat4d` | Unjittered ECEF relative to the eye → clip space. |
| `inverseVP_RTE` | `property` | `readonly inverseVP_RTE: Mat4d` | Unjittered clip space → ECEF relative to the eye, metres. |
| `inverseVP_ECEF` | `property` | `readonly inverseVP_ECEF: Mat4d` | Unjittered clip space → absolute ECEF for picking, metres. |
| `renderVPMatrix` | `property` | `readonly renderVPMatrix: Mat4d` | Relative-to-eye VP with the current physical-pixel jitter for rasterization. |
| `renderInverseVP_RTE` | `property` | `readonly renderInverseVP_RTE: Mat4d` | Inverse raster VP for reconstructing sky rays with the same jitter. |
| `center` | `property` | `readonly center: [number, number]` | Geographic orbit focus in degrees. |
| `zoom` | `property` | `zoom: number` | Continuous world zoom, 512 CSS pixels at zoom zero. |
| `altitude` | `property` | `altitude: number` | True ellipsoidal observer height in metres. |
| `horizonDist` | `property` | `horizonDist: number` | Globe horizon distance in metres for visibility tests. |
| `nearPlane` | `property` | `nearPlane: number` | Geometry near plane in metres, depth one. |
| `farPlane` | `property` | `farPlane: number` | Geometry far plane in metres, depth zero. |
| `fov` | `property` | `fov: number` | Vertical field of view in radians. |
| `viewportWidth` | `property` | `viewportWidth: number` | Logical viewport width in CSS pixels. |
| `viewportHeight` | `property` | `viewportHeight: number` | Logical viewport height in CSS pixels. |
| `targetFromEye` | `method` | `targetFromEye(eye: UnifiedEye, width: number, height: number): Required<WorldTarget>` | Intersect the observer's principal ray with WGS84 and fit the resulting range using UnifiedView's own viewport-dependent overview scale. |
| `update` | `method` | `update(view: UnifiedView, state: CameraState, viewport: Viewport, jitter: ArrayLike<number> = ZERO_JITTER): this` | Derive the effects camera from the live ENU pose. All arrays are borrowed and reused. The near and far planes are the geometry pass's actual distances. |

**示例**:

```ts
const frame = new UnifiedOrbit().update(world.view, state, viewport)
```

### `UnifiedView` `class` `@experimental`

A camera anchored at one geographic point. Both endpoints use metres in its
east/north/up frame. The GPU receives the matrix and the basis, the CPU keeps
the same operations in Float64 for inverse queries and high-zoom input.

```ts
class UnifiedView
```

源码定位: [`src/packages/view-morph/src/unified-view.ts#L101`](../../src/packages/view-morph/src/unified-view.ts#L101)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `vp` | `property` | `readonly vp: Float32Array<ArrayBuffer>` | Column-major local ENU metres to WebGPU clip space, finite reversed Z. |
| `origin` | `property` | `readonly origin: Float64Array<ArrayBuffer>` | Centre [Mercator X, Mercator Y, ECEF X, ECEF Y, ECEF Z] in metres. |
| `east` | `property` | `readonly east: Float32Array<ArrayBuffer>` | ECEF east unit vector, perpendicular to the central meridian. |
| `north` | `property` | `readonly north: Float32Array<ArrayBuffer>` | ECEF north unit vector, tangent to the WGS84 ellipsoid. |
| `up` | `property` | `readonly up: Float32Array<ArrayBuffer>` | WGS84 geodetic normal at the centre in ECEF. |
| `scale` | `getter` | `get scale(): number` | Centre scale converting Mercator deltas to local metres. |
| `planarWorldSpan` | `getter` | `get planarWorldSpan(): number` | 获取可横向平铺的视口跨度，供栅格和要素共用同一实例范围。 |
| `planarBounds` | `method` | `planarBounds(): BBox2D \| null` | 直接由正交视口求地理范围，避免把宽视口两端折回中心后遗漏中间的列。 |
| `surfaceCurvature` | `getter` | `get surfaceCurvature(): number` | Current surface blend, including in-flight frames. |
| `rearWidth` | `getter` | `get rearWidth(): number` | Rear taper in fractions of one turn, shared with WGSL. |
| `resolution` | `getter` | `get resolution(): number` | Target-plane metres per CSS pixel. |
| `distance` | `getter` | `get distance(): number` | Distance along the principal ray to the target in metres. |
| `pitch` | `getter` | `get pitch(): number` | Actual camera tilt from nadir in degrees after terrain collision avoidance. |
| `near` | `getter` | `get near(): number` | Near plane in metres, depth one. |
| `far` | `getter` | `get far(): number` | Finite far plane in metres, depth zero. |
| `update` | `method` | `update(lon: number, lat: number, zoom: number, bearing: number, pitch: number, perspective: number, curvature: number, width: number, height: number, terrain?: UnifiedTerrainConstraint): void` | Recompute the camera without replacing any of its uniform storage. |
| `project` | `method` | `project(lon: number, lat: number, height: number = 0, out?: [number, number]): [number, number] \| null` | Project a geographic point, rejecting points hidden by the active surface. |
| `unproject` | `method` | `unproject(x: number, y: number, out?: [number, number]): [number, number] \| null` | Find the first intersection with the active sea-level surface on the finite viewing ray. |

**示例**:

```ts
const view = new UnifiedView();
view.update(120, 30, 12, 0, 45, 1, 0.5, 1200, 800);
const centre = view.unproject(600, 400);
```

### `WorldCamera` `class`

Bind an ENU camera to a reusable authoritative scene snapshot, including its inverse.

```ts
class WorldCamera
```

源码定位: [`src/packages/view-morph/src/world-camera.ts#L22`](../../src/packages/view-morph/src/world-camera.ts#L22)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `view` | `property` | `readonly view: UnifiedView` |  |
| `settle` | `method` | `settle(mode: WorldMode): void` | Finish projection only, without jumping to a cancelled camera destination. |
| `values` | `property` | `readonly values: Float64Array<ArrayBuffer>` | [lon, lat, zoom, bearing°, pitch°, perspective, curvature]. |
| `running` | `getter` | `get running(): boolean` | True until the endpoint is reached or interrupted. |
| `begin` | `method` | `begin(mode: WorldMode, options: Required<WorldTarget>, now: number): void` | Begin from the actual last rendered pose, even when reversing an unfinished flight. |
| `stop` | `method` | `stop(): void` | Stop at the current projection without a discontinuity. |
| `step` | `method` | `step(now: number): boolean` | Ease the eye while bending the world. Orthographic transitions separate elevation from bending so a building never moves away from its geodetic footprint. |
| `snapshot` | `method` | `snapshot(width: number, height: number, elevation: number = 0, terrain?: UnifiedTerrainConstraint): CameraState` | Derive both the GPU and interaction transforms from the same pose. Invert the scaled projection analytically to avoid a determinant epsilon in metres. |

### `createViewMorph` `function` `@experimental`

创建视图过渡控制器。
返回的控制器管理 2D ↔ 2.5D ↔ 3D 相机过渡的全部状态。
内部预分配所有矩阵和向量缓冲区，update() 为零分配。

```ts
function createViewMorph(): ViewMorph
```

源码定位: [`src/packages/view-morph/src/ViewMorph.ts#L1718`](../../src/packages/view-morph/src/ViewMorph.ts#L1718)

**返回值**: `ViewMorph` — ViewMorph 实例

**示例**:

```ts
const morph = createViewMorph();
const anim = morph.morphTo('3d', camera2d, camera3d, { duration: 2000 });

// 每帧 UPDATE 阶段
function onFrame(dt: number) {
  const blended = morph.update(dt);
  if (blended) {
    renderer.setCamera(blended);
  }
}

// 清理
morph.destroy();
```

### `MAX_CONSTRAINED_POLAR_LAT` `const`

Maximum absolute latitude (degrees) permitted under Cesium-aligned `UNIT_Z` polar-axis locking.
Mirrors CesiumJS `Camera.js` `rotateVertical` `EPSILON2 = 1e-2 rad` polar margin (`90° - 0.573° ≈ 89.427°`),
keeping both poles viewable while preventing over-the-pole gimbal flips and upside-down inversion.

```ts
const MAX_CONSTRAINED_POLAR_LAT: number
```

源码定位: [`src/packages/view-morph/src/unified-anchor.ts#L44`](../../src/packages/view-morph/src/unified-anchor.ts#L44)

### `UnifiedEye` `interface` `@experimental`

Physical observer in the degree-based Globe3D camera convention.

```ts
interface UnifiedEye
```

源码定位: [`src/packages/view-morph/src/unified-orbit.ts#L27`](../../src/packages/view-morph/src/unified-orbit.ts#L27)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `lon` | `property` | `readonly lon: number` | Geodetic longitude in degrees, periodic. |
| `lat` | `property` | `readonly lat: number` | Geodetic latitude in degrees, [-90, 90]. |
| `alt` | `property` | `readonly alt: number` | Height above the WGS84 ellipsoid in metres, positive for a surface-facing preset. |
| `bearing` | `property` | `readonly bearing: number` | Bearing clockwise from local north in degrees. |
| `pitch` | `property` | `readonly pitch: number` | Degrees above the local horizontal. Nadir is -90, the horizon is 0. |
| `roll` | `property` | `readonly roll?: number` | Roll about the optical axis in degrees, default zero. An orbit has no independent bank. |

### `UnifiedTerrainConstraint` `interface`

Terrain elevation sampler and shift metadata for perspective camera collision avoidance.

```ts
interface UnifiedTerrainConstraint
```

源码定位: [`src/packages/view-morph/src/unified-view.ts#L73`](../../src/packages/view-morph/src/unified-view.ts#L73)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `sample` | `method` | `sample(lon: number, lat: number): number \| null` | Sample the conservative exaggerated terrain elevation in WGS84 metres at `(lon, lat)`, or return null when no terrain covers the location. |
| `targetShift` | `property` | `readonly targetShift: number` | Vertical offset already subtracted from terrain vertices in local ENU metres (`targetElevation * perspective` for relief meshes, `0` for unshifted baked elevation). |
| `elevationRange` | `property` | `readonly elevationRange?: readonly [number, number]` | Optional exaggerated terrain `[min, max]` elevation bounds in metres for extending the far plane over deep valleys below an elevated target. |

### `ViewMorph` `interface` `@experimental`

视图过渡控制器接口。
管理 2D ↔ 2.5D ↔ 3D 之间的平滑相机过渡。

```ts
interface ViewMorph
```

源码定位: [`src/packages/view-morph/src/ViewMorph.ts#L190`](../../src/packages/view-morph/src/ViewMorph.ts#L190)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `morphTo` | `method` | `morphTo(targetMode: ViewMode, fromCamera: CameraController, toCamera: CameraController, options?: ViewMorphOptions): ViewMorphAnimation` | 启动视图模式过渡。 如果已有过渡在进行中，先取消当前再启动新的。 |
| `cancel` | `method` | `cancel(): void` | 取消当前正在进行的过渡。无过渡时为空操作。 |
| `state` | `property` | `readonly state: ViewMorphState` | 当前过渡状态的只读快照 |
| `update` | `method` | `update(deltaTime: number): CameraState \| null` | 每帧更新：推进过渡进度并计算混合相机状态。 应在引擎 UPDATE 阶段调用。 |
| `onMorphStart` | `method` | `onMorphStart(callback: () => void): () => void` | 注册过渡开始回调。 |
| `onMorphProgress` | `method` | `onMorphProgress(callback: (progress: number) => void): () => void` | 注册过渡进度回调（每帧触发）。 |
| `onMorphEnd` | `method` | `onMorphEnd(callback: () => void): () => void` | 注册过渡结束回调。 |
| `destroy` | `method` | `destroy(): void` | 销毁过渡控制器，释放所有资源和回调。销毁后不可再使用。 |

**示例**:

```ts
const morph = createViewMorph();
morph.onMorphStart(() => console.log('开始过渡'));
const anim = morph.morphTo('3d', camera2d, camera3d, { duration: 2500 });
// 每帧 UPDATE 阶段调用
const blended = morph.update(deltaTime);
if (blended) { renderer.setCamera(blended); }
```

### `ViewMorphAnimation` `interface` `@experimental`

视图过渡动画句柄。
可取消、可 await 完成态。

```ts
interface ViewMorphAnimation
```

源码定位: [`src/packages/view-morph/src/ViewMorph.ts#L168`](../../src/packages/view-morph/src/ViewMorph.ts#L168)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `finished` | `property` | `readonly finished: Promise<void>` | 当动画完成（或被取消）时 resolve 的 Promise |
| `cancel` | `method` | `cancel(): void` | 立即取消当前过渡动画 |

**示例**:

```ts
const anim = viewMorph.morphTo('3d', cam2d, cam3d);
anim.cancel(); // 取消
await anim.finished; // 等待完成或取消
```

### `ViewMorphOptions` `interface` `@experimental`

视图过渡选项。
控制过渡动画的时长、缓动曲线、缩放偏移和投影混合方式。

```ts
interface ViewMorphOptions
```

源码定位: [`src/packages/view-morph/src/ViewMorph.ts#L97`](../../src/packages/view-morph/src/ViewMorph.ts#L97)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `duration` | `property` | `duration?: number` | 过渡动画持续时间（毫秒）。 范围 [500, 10000]，默认 2000。 值越大过渡越平滑，但用户等待时间越长。 |
| `easing` | `property` | `easing?: (t: number) => number` | 缓动函数，将线性进度 t∈[0,1] 映射到缓动后的值。 默认 easeInOutCubic。 必须满足 f(0)≈0, f(1)≈1。 |
| `maxZoomOffset` | `property` | `maxZoomOffset?: number` | 最大缩放偏移量（zoom 级数）。 2D→3D 过渡期间，zoom 可临时偏离起终值的最大量， 用于在过渡中"拉远"镜头产生飞行效果。 范围 [0, 5]，默认 2。 |
| `projectionBlendMethod` | `property` | `projectionBlendMethod?: 'parameter' \| 'matrix'` | 投影矩阵混合方式。 - `'parameter'`：插值 fov/near/far 参数后重建矩阵（推荐，视觉更正确） - `'matrix'`：逐元素线性插值投影矩阵（简单但可能产生轻微畸变） 默认 `'parameter'`。 |

**示例**:

```ts
const options: ViewMorphOptions = {
  duration: 3000,
  easing: t => t * t,
  maxZoomOffset: 3,
  projectionBlendMethod: 'parameter',
};
```

### `ViewMorphState` `interface` `@experimental`

视图过渡的实时状态快照（只读）。
每帧通过 `ViewMorph.state` 获取，可用于 UI 或调试。

```ts
interface ViewMorphState
```

源码定位: [`src/packages/view-morph/src/ViewMorph.ts#L140`](../../src/packages/view-morph/src/ViewMorph.ts#L140)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `isMorphing` | `property` | `readonly isMorphing: boolean` | 是否正在进行视图过渡 |
| `progress` | `property` | `readonly progress: number` | 当前过渡进度 [0, 1]，0=开始，1=结束；未过渡时为 0 |
| `currentMode` | `property` | `readonly currentMode: ViewMode` | 当前（源）视图模式 |
| `targetMode` | `property` | `readonly targetMode: ViewMode` | 目标视图模式 |
| `blendedState` | `property` | `readonly blendedState: CameraState` | 混合后的相机状态（过渡期间每帧更新，用于渲染） |

**示例**:

```ts
if (viewMorph.state.isMorphing) {
  console.log(`进度: ${(viewMorph.state.progress * 100).toFixed(1)}%`);
}
```

### `WorldTarget` `interface`

Spatial interpolation parameters. Angles match the preset's degree-based setters.

```ts
interface WorldTarget
```

源码定位: [`src/packages/view-morph/src/world-camera.ts#L7`](../../src/packages/view-morph/src/world-camera.ts#L7)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `center` | `property` | `center?: [number, number]` | Centre in degrees. |
| `zoom` | `property` | `zoom?: number` | World width 512 × 2^zoom. |
| `bearing` | `property` | `bearing?: number` | Clockwise from north, degrees. |
| `pitch` | `property` | `pitch?: number` | From nadir, degrees. |
| `duration` | `property` | `duration?: number` | Milliseconds, defaults to zero. |

### `ViewMode` `type` `@experimental`

视图模式枚举。
- `'2d'`：纯 2D 平面地图（正交投影，pitch=0, bearing=0）
- `'25d'`：2.5D 倾斜地图（透视投影，pitch/bearing 可变）
- `'3d'`：3D 地球模式（透视投影，ECEF 坐标系）

```ts
type ViewMode = '2d' | '25d' | '3d'
```

源码定位: [`src/packages/view-morph/src/ViewMorph.ts#L81`](../../src/packages/view-morph/src/ViewMorph.ts#L81)

### `WorldMode` `type`

Endpoints share a projection. All intermediate states are valid camera inputs.

```ts
type WorldMode = '2d' | '25d' | '3d'
```

源码定位: [`src/packages/view-morph/src/world-camera.ts#L5`](../../src/packages/view-morph/src/world-camera.ts#L5)
