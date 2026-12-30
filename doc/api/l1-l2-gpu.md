# GIS-Forge API 参考 — L1/L2 WebGPU 资源与渲染管线

> WebGPU 设备管理、显存缓冲池、纹理图集、ShaderAssembler、RenderGraph、Reversed-Z 与 GPU 拾取。

> 本文档由 `npm run docs:api`（`scripts/generate-api-docs.ts`）直接基于 TypeScript 源码 AST 自动生成，禁止手动篡改。

## 包索引

| 包名 | 架构层 | 公共符号数 | 职责说明 |
| --- | --- | ---: | --- |
| [`@gis-forge/gpu`](#gis-forgegpu) | `L2` | 193 | L1 WebGPU 设备/显存/缓冲/纹理管理 与 L2 Shader 组装/帧图/Reversed-Z/拾取引擎 |

---

## `@gis-forge/gpu`

- **架构层**: `L2`（分组 `L1-L2`）
- **入口文件**: [`src/packages/gpu/src/index.ts`](../../src/packages/gpu/src/index.ts)
- **职责**: L1 WebGPU 设备/显存/缓冲/纹理管理 与 L2 Shader 组装/帧图/Reversed-Z/拾取引擎

### `GlobeFrameRenderer` `class` `@experimental`

Own the Globe's persistent frame graph without owning its device or shared L1 services.

```ts
class GlobeFrameRenderer
```

源码定位: [`src/packages/gpu/src/l2/globe-frame-renderer.ts#L75`](../../src/packages/gpu/src/l2/globe-frame-renderer.ts#L75)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `renderStats` | `property` | `readonly renderStats: RenderStats` | Actual graph statistics, retained across target/chain replacements. |
| `constructor` | `constructor` | `constructor(device: GPUDevice, services: RenderGraphServices, cache: PipelineCache, canvas: HTMLCanvasElement, format: GPUTextureFormat, cameraGroup: GPUBindGroup, draws: GlobeFrameDrawCallbacks)` | Compose device-generation resources and stable draw callbacks; does not compile or allocate textures. |
| `warmup` | `method` | `async warmup(): Promise<Readonly<Record<GlobeFramePipelineKind, GPURenderPipeline>>>` | Compile the full pipeline set before publishing any stage. |
| `targets` | `getter` | `get targets(): GlobeFrameTargets \| null` | Current borrowed attachment set, or null before the first valid physical viewport. |
| `effectsGpuMemoryBytes` | `getter` | `get effectsGpuMemoryBytes(): number` | Live additional HDR bytes, counting shared handles once across retiring graphs. |
| `prepare` | `method` | `prepare(camera: Readonly<CameraState>, viewport: Readonly<Viewport>, postProcesses: readonly GlobeFramePostProcess[] = NO_POST_PROCESSES, atmosphere: GlobeFrameAtmosphere\|null = null): boolean` | Prepare a complete resolution atomically, preserving the previous set on allocation/compile failure. |
| `writeMotionUniforms` | `method` | `writeMotionUniforms(out: Float32Array, vp: ArrayLike<number>, origin: ArrayLike<number>): void` | Write previous projection and high-precision origin difference into the camera uniform tail. |
| `prepareEffectsFrame` | `method` | `prepareEffectsFrame(camera: Readonly<CameraState>, viewport: Readonly<Viewport>, frameIndex: number, input: GlobeEffectsFrameInput): void` | Stage complete shared inputs before writing camera uniforms. |
| `execute` | `method` | `execute(camera: Readonly<CameraState>, viewport: Readonly<Viewport>, frameIndex: number): Promise<void>` | Encode the scene and active postprocess chain in one submission, returning observable GPU completion. |
| `invalidateHistory` | `method` | `invalidateHistory(reason: GlobeHistoryInvalidation = 'camera-cut'): void` | Clear temporal continuity. |
| `destroy` | `method` | `destroy(): void` | Release all owned targets at owner teardown; does not destroy shared services. |

**示例**:

```ts
const frame = new GlobeFrameRenderer(device, services, cache, canvas, format, cameraBG, callbacks);
```

### `GlobePhysicalAtmosphere` `class` `@internal`

One immutable physical set, with frame-only inputs updated without rebuilding its textures.

```ts
class GlobePhysicalAtmosphere implements GlobeFrameAtmosphere
```

源码定位: [`src/packages/gpu/src/l2/globe-physical-atmosphere.ts#L31`](../../src/packages/gpu/src/l2/globe-physical-atmosphere.ts#L31)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: "globe-atmosphere"` | Actual render graph node, distinct from the user EP5 chain. |
| `luts` | `property` | `readonly luts: GlobeAtmosphereLUTs` | Complete physical table set. |
| `debugLuts` | `property` | `readonly debugLuts: GlobeAtmosphereLUTDebugViews` | Borrowed LUT views exposed to the optics debug path without transferring ownership. |
| `constructor` | `constructor` | `constructor(device: GPUDevice, pipeline: GPURenderPipeline, uploader: GPUUploader, luts: GlobeAtmosphereLUTs)` |  |
| `configure` | `method` | `configure(options: GlobeEffectsOptions): void` | Update cheap query controls independently of the LUT generation. |
| `execute` | `method` | `execute(encoder: GPUCommandEncoder, frame: GlobeEffectsFrameContext, albedo: GPUTextureView, output: GPUTextureView): void` | Encode the complete physical scene before temporal and optical postprocessing. |

**示例**:

```ts
new GlobePhysicalAtmosphere(device,pipeline,uploader,luts);
```

### `GlobeStarRenderer` `class` `@internal`

Encode a catalog with scope-owned L1 buffers; the L3 owner fences and releases their lifetime.

```ts
class GlobeStarRenderer
```

源码定位: [`src/packages/gpu/src/l2/globe-stars.ts#L53`](../../src/packages/gpu/src/l2/globe-stars.ts#L53)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `count` | `property` | `readonly count: number` | Actual catalog instances. |
| `constructor` | `constructor` | `constructor(device: GPUDevice, pipeline: GPURenderPipeline, uploader: GPUUploader, bytes: Uint8Array, sky: BufferHandle)` |  |
| `render` | `method` | `render(pass: GPURenderPassEncoder, vp: ArrayLike<number>, celestial: GlobeCelestialState, width: number, height: number): void` | Draw after the celestial sky and before opaque Earth lighting. |

**示例**:

```ts
new GlobeStarRenderer(device,pipeline,uploader,vertices,sky);
```

### `RenderGraphImpl` `class`

RenderGraph 的具体实现。

```ts
class RenderGraphImpl implements RenderGraph
```

源码定位: [`src/packages/gpu/src/l2/render-graph.ts#L659`](../../src/packages/gpu/src/l2/render-graph.ts#L659)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(device: GPUDevice, services?: RenderGraphServices)` | 构造 RenderGraph。 |
| `passes` | `getter` | `get passes(): ReadonlyMap<string, RenderPassNode>` | 当前注册的所有 Pass（只读映射）。 |
| `bindFrame` | `method` | `bindFrame(camera: Readonly<CameraState>, viewport: Readonly<Viewport>, frameIndex: number, surface?: RenderGraphFrameBinding['surface']): void` | 绑定当前帧状态（由 FrameGraphBuilder 在 compile 前调用）。 |
| `setClearColor` | `method` | `setClearColor(color: [number, number, number, number]): void` | 设置默认帧缓冲清除颜色（RGBA，线性 0~1）。 影响 {@link FrameGraphBuilder } 中未显式指定 `clearColor` 的场景 Pass 与屏幕 Pass 的 `clearValue`。 |
| `getClearColor` | `method` | `getClearColor(): [number, number, number, number]` | 获取当前默认清除颜色（拷贝元组，调用方可安全修改返回值）。 |
| `addPass` | `method` | `addPass(node: RenderPassNode): void` | 添加 Pass；id 冲突时抛错。 |
| `removePass` | `method` | `removePass(id: string): boolean` | 移除 Pass；同步清理其他 Pass 依赖边上指向该 id 的边，避免悬挂引用。 |
| `autoMergePasses` | `method` | `autoMergePasses(): void` | 合并「type===render 且 projection 相同」的多个 Pass 为一个顺序执行节点。 合并后仍保持原拓扑序（在各自依赖约束下尽可能串联）。 |
| `topologicalSort` | `method` | `topologicalSort(): string[]` | Kahn 算法拓扑排序；若存在环则抛出明确错误。 |
| `optimizeResourceLifetimes` | `method` | `optimizeResourceLifetimes(): void` | 基于拓扑序构建资源首次/末次使用表，并检测明显的读写竞争（同帧内写后读冲突报警）。 该结果会影响 compile 的资源池复用策略（保守实现：记录重叠区间）。 |
| `compile` | `method` | `compile(): CompiledRenderGraph` | 将当前图编译为可执行对象；失败时抛出。 |
| `toDot` | `method` | `toDot(): string` | 导出 Graphviz DOT（用于调试依赖结构）。 |

### `TemporalHistory` `class` `@experimental`

Own one effect's independent history group; constructors allocate no GPU textures.

```ts
class TemporalHistory implements TemporalHistoryController
```

源码定位: [`src/packages/gpu/src/l2/temporal-history.ts#L32`](../../src/packages/gpu/src/l2/temporal-history.ts#L32)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `access` | `property` | `readonly access: TemporalHistoryAccess` | Public view has no allocation or submission methods. |
| `constructor` | `constructor` | `constructor(device: GPUDevice, manager: TextureManager, specs: readonly TemporalHistoryTextureSpec[])` |  |
| `resize` | `method` | `resize(width: number, height: number): void` | Replace both banks atomically; zero dimensions release. |
| `begin` | `method` | `begin(frame: Parameters<TemporalHistoryController['begin']>[0]): void` | Stage metadata without publishing a bank. |
| `seal` | `method` | `seal(): PostEffectSubmission` | Close encoding before handing its token to the graph. |
| `discard` | `method` | `discard(): void` | Cancel a failed callback before its token reached the graph. |
| `release` | `method` | `release(): void` | Retire active banks after queued work; later resize may recreate them. |
| `dispose` | `method` | `dispose(): void` | Permanently release all generations, including retiring banks. |

**示例**:

```ts
const history = new TemporalHistory(device, textures, specs);
```

### `UnifiedFrame` `class`

A single visible surface for the plane, the ellipsoid and every intermediate vertex.

```ts
class UnifiedFrame
```

源码定位: [`src/packages/gpu/src/l2/unified-frame.ts#L27`](../../src/packages/gpu/src/l2/unified-frame.ts#L27)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `colorTexture` | `getter` | `get colorTexture(): TextureHandle \| null` | Borrowed world color attachment after the latest allocation. |
| `depthTexture` | `getter` | `get depthTexture(): TextureHandle \| null` | Borrowed reversed-Z depth attachment after the latest allocation. |
| `constructor` | `constructor` | `constructor(device: GPUDevice, canvas: HTMLCanvasElement, format: GPUTextureFormat, services: CompositorServices, depth: DepthManager, projection: FrameProjection, encode: (pass: GPURenderPassEncoder) => void, encodeCompute?: (encoder: GPUCommandEncoder) => void)` | Borrow the device and scope of the map. Layer callbacks may only encode draw commands. |
| `render` | `method` | `render(camera: CameraState, viewport: Viewport, index: number): Promise<void>` | Encode one synchronized scene and asynchronous picking snapshot. |
| `pick` | `method` | `async pick(box?: readonly [number, number, number, number]): Promise<Set<number>>` | Read exactly the covered pixels from the last submitted frame, before any subsequent draw. |
| `depthAt` | `method` | `async depthAt(x: number, y: number): Promise<number\|null>` | Read depth only for subscribed events. |
| `destroy` | `method` | `destroy(): void` | Cancel outstanding readbacks and release owned resources. |

### `UnifiedGBuffer` `class` `@internal`

Convert the current resolved world in one fullscreen draw within GlobeFrameRenderer.geometry.
The owner submits each prepared frame before preparing the next, just as for its camera uniform.

```ts
class UnifiedGBuffer
```

源码定位: [`src/packages/gpu/src/l2/unified-gbuffer.ts#L204`](../../src/packages/gpu/src/l2/unified-gbuffer.ts#L204)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(device: GPUDevice, services: ReconstructionServices, cache: PipelineCache, cameraGroup: GPUBindGroup)` | Borrow a complete Globe rendering context without taking ownership of its resources. |
| `warmup` | `method` | `async warmup(): Promise<void>` | Precompile before rendering, sharing a single uniform allocation even during concurrent setup. |
| `prepare` | `method` | `prepare(color: TextureHandle, depth: TextureHandle, inverseVP: ArrayLike<number>): void` | Bind the actual world sources and stage the matrix corresponding to their depth. |
| `encode` | `method` | `encode(pass: GPURenderPassEncoder): void` | Consume exactly one staged world in the existing Globe MRT render pass. |
| `destroy` | `method` | `destroy(): void` | Release only this converter's uniform. The graph owns all input and output textures. |

**示例**:

```ts
const buffer = new UnifiedGBuffer(device, services, cache, cameraGroup); await buffer.warmup()
```

### `computeCameraHash` `function`

由相机与逻辑视口尺寸计算稳定哈希串（center / zoom / bearing / pitch / width / height）。
用于判断相对上一帧是否可跳过 `build()` 并复用 {@link CompiledRenderGraph}。

```ts
function computeCameraHash(camera: CameraState, logicalWidth: number, logicalHeight: number): string
```

源码定位: [`src/packages/gpu/src/l2/frame-graph-builder.ts#L99`](../../src/packages/gpu/src/l2/frame-graph-builder.ts#L99)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `camera` | `CameraState` | 必填 | 当前帧相机快照 |
| `logicalWidth` | `number` | 必填 | 逻辑视口宽度（CSS 像素，与 Viewport.width 一致） |
| `logicalHeight` | `number` | 必填 | 逻辑视口高度（CSS 像素，与 Viewport.height 一致） |

**返回值**: `string` — 稳定字符串

**示例**:

```ts
const h = computeCameraHash(camera, 800, 600);
```

### `computeCascadeSplits` `function` `@experimental`

Compute practical cascade splits, optionally reusing caller storage.

```ts
function computeCascadeSplits(params: CSMParams, out?: Float64Array): Float64Array
```

源码定位: [`src/packages/gpu/src/l2/csm-cascades.ts#L30`](../../src/packages/gpu/src/l2/csm-cascades.ts#L30)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `params` | `CSMParams` | 必填 | Validated camera clip distances and split controls. |
| `out` | `Float64Array` | 可选 | Optional output with room for every cascade. |

**返回值**: `Float64Array` — Split distances with the last equal to min(far, shadowDistance).

**示例**:

```ts
computeCascadeSplits(params, cachedSplits);
```

### `computeCSMCascades` `function` `@experimental`

Compute all splits and column-major matrices, optionally using persistent output storage.

```ts
function computeCSMCascades(params: CSMParams, invViewProj: Float64Array|number[], lightDir: ArrayLike<number>, out?: CSMCascades): CSMCascades
```

源码定位: [`src/packages/gpu/src/l2/csm-cascades.ts#L65`](../../src/packages/gpu/src/l2/csm-cascades.ts#L65)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `params` | `CSMParams` | 必填 | Full camera projection and split settings. |
| `invViewProj` | `Float64Array\|number[]` | 必填 | Full camera inverse VP; its coordinate origin must match all casters. |
| `lightDir` | `ArrayLike<number>` | 必填 | Direction towards the light source. |
| `out` | `CSMCascades` | 可选 | Optional storage with capacity for all cascades. |

**返回值**: `CSMCascades` — The supplied or newly allocated cascade storage.

**示例**:

```ts
computeCSMCascades(params,frame.inverseVP,sunDirection,cachedCascades);
```

### `computeHorizonYNormalized` `function` `@experimental`

按文档「视口地平线」公式计算归一化 Y（0=顶，1=底）。

```ts
function computeHorizonYNormalized(pitchRad: number, fovRad: number = DEFAULT_FOV_RAD): number
```

源码定位: [`src/packages/gpu/src/l2/sky-renderer.ts#L230`](../../src/packages/gpu/src/l2/sky-renderer.ts#L230)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `pitchRad` | `number` | 必填 | 俯仰（弧度），视线向上为正 |
| `fovRad` | `number` | 可选 | 垂直 FOV（弧度），默认 60° |

**返回值**: `number` — 0~1 钳制后的地平线位置

### `computeLightSpaceVP` `function` `@experimental`

Fit a reversed orthographic matrix for a cascade, preserving the existing output argument.

```ts
function computeLightSpaceVP(invViewProj: Float64Array|number[], nearDistance: number, farDistance: number, lightDir: ArrayLike<number>, out: Float64Array, camera?: CascadeProjection): void
```

源码定位: [`src/packages/gpu/src/l2/csm-cascades.ts#L50`](../../src/packages/gpu/src/l2/csm-cascades.ts#L50)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `invViewProj` | `Float64Array\|number[]` | 必填 | Column-major full camera inverse VP in Float64 ECEF or RTE coordinates. |
| `nearDistance` | `number` | 必填 | Cascade near distance. |
| `farDistance` | `number` | 必填 | Cascade far distance. |
| `lightDir` | `ArrayLike<number>` | 必填 | World direction towards the light source. |
| `out` | `Float64Array` | 必填 | Sixteen-element destination. |
| `camera` | `CascadeProjection` | 可选 | Full camera clip distances; omitted calls treat the supplied slice as the full frustum. |

**返回值**: `void` — Nothing; the output is updated in place.

**示例**:

```ts
computeLightSpaceVP(inv,1,100,light,out,{near:1,far:1000});
```

### `createBindGroupCache` `function`

创建 BindGroup 缓存和 Sampler 缓存。
返回一个组合对象，包含 BindGroupCache 和 SamplerCache。

```ts
function createBindGroupCache(gpuDevice: GPUDevice): BindGroupCache & { sampler: SamplerCache }
```

源码定位: [`src/packages/gpu/src/l1/bind-group-cache.ts#L284`](../../src/packages/gpu/src/l1/bind-group-cache.ts#L284)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `gpuDevice` | `GPUDevice` | 必填 | 已初始化的 GPUDevice |

**返回值**: `BindGroupCache & { sampler: SamplerCache }` — BindGroupCache & { sampler: SamplerCache } 组合对象

**示例**:

```ts
const dm = createDeviceManager();
await dm.initialize();
const cache = createBindGroupCache(dm.device);

// BindGroup 缓存
const bg = cache.getOrCreate(layout, 'my-layout', descriptors, rawEntries);

// Sampler 缓存
const sampler = cache.sampler.getOrCreate({ magFilter: 'linear', minFilter: 'linear' });

// 资源销毁时失效
cache.invalidateByResource('texture-terrain-0');

// 查看统计
console.log(cache.stats); // { hits: 42, misses: 3, size: 3, hitRate: 0.933, invalidations: 0 }
```

### `createBlendPresets` `function`

创建 BlendPresets 实例：包含常用混合模式与 `custom` 校验工厂。

```ts
function createBlendPresets(): BlendPresets
```

源码定位: [`src/packages/gpu/src/l2/blend-presets.ts#L225`](../../src/packages/gpu/src/l2/blend-presets.ts#L225)

**返回值**: `BlendPresets` — 实现了 `BlendPresets` 的新对象（每次调用返回新实例，无全局可变单例）

**示例**:

```ts
const bp = createBlendPresets();
const desc: GPUColorTargetState = {
  format: 'bgra8unorm',
  blend: bp.premultipliedAlpha,
  writeMask: GPUColorWrite.ALL,
};
```

### `createBufferPool` `function`

创建 GPU Buffer 对象池。
管理 Buffer 的分配复用，提供 StagingRing 实现帧间无锁上传。

```ts
function createBufferPool(gpuDevice: GPUDevice, memTracker: GPUMemoryTracker, options?: { stagingRingSize?: number; stagingRingSlots?: number; }): BufferPool
```

源码定位: [`src/packages/gpu/src/l1/buffer-pool.ts#L342`](../../src/packages/gpu/src/l1/buffer-pool.ts#L342)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `gpuDevice` | `GPUDevice` | 必填 | 已初始化的 GPUDevice |
| `memTracker` | `GPUMemoryTracker` | 必填 | GPU 内存跟踪器实例 |
| `options` | `{ stagingRingSize?: number; stagingRingSlots?: number; }` | 可选 | 可选配置 |

**返回值**: `BufferPool` — BufferPool 实例

**示例**:

```ts
const pool = createBufferPool(device, memTracker, {
  stagingRingSize: 4 * 1024 * 1024,
  stagingRingSlots: 3,
});

const vb = pool.acquire(4096, GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST);
// ... 使用 vb.buffer ...
pool.release(vb);
```

### `createCompositor` `function` `@experimental`

Create the compositor; injected services and the GPU device remain caller-owned.

```ts
function createCompositor(device: GPUDevice, depthManager: DepthManager, blendPresets: BlendPresets, services?: CompositorServices): Compositor
```

源码定位: [`src/packages/gpu/src/l2/compositor.ts#L211`](../../src/packages/gpu/src/l2/compositor.ts#L211)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `device` | `GPUDevice` | 必填 | Native WebGPU device. |
| `depthManager` | `DepthManager` | 必填 | Default clips for legacy descriptors. |
| `blendPresets` | `BlendPresets` | 必填 | L2 blending policies. |
| `services` | `CompositorServices` | 可选 | Optional shared L1/L2 services. |

**返回值**: `Compositor` — Compositor with explicit encoding retirement.

**示例**:

```ts
const c = createCompositor(device, depth, blends, services);
```

### `createComputePassManager` `function`

创建 ComputePassManager 实例。

```ts
function createComputePassManager(device: GPUDevice, pipelineCache: PipelineCache): ComputePassManager
```

源码定位: [`src/packages/gpu/src/l2/compute-pass.ts#L331`](../../src/packages/gpu/src/l2/compute-pass.ts#L331)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `device` | `GPUDevice` | 必填 | WebGPU 设备（创建 BindGroup） |
| `pipelineCache` | `PipelineCache` | 必填 | 管线缓存 |

**返回值**: `ComputePassManager` — ComputePassManager

**示例**:

```ts
const cpm = createComputePassManager(device, pipelineCache);
const task = cpm.createFrustumCullTask({ ... });
cpm.encodeAll(encoder, [task]);
```

### `createCSMApplyEffect` `function` `@experimental`

Create the reversed-depth CSM receiver pass using managed uniforms and assembled WGSL.

```ts
function createCSMApplyEffect(device: GPUDevice, resources: CSMApplyResources = {}): CSMApplyEffect
```

源码定位: [`src/packages/gpu/src/l2/post-effects.ts#L83`](../../src/packages/gpu/src/l2/post-effects.ts#L83)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `device` | `GPUDevice` | 必填 | GPU device used by all supplied services. |
| `resources` | `CSMApplyResources` | 可选 | Optional shared L1/L2 services. |

**返回值**: `CSMApplyEffect` — Receiver effect; destroy it before its shared buffer pool.

**示例**:

```ts
createCSMApplyEffect(device,{bufferPool,shaderAssembler});
```

### `createCSMCombinePipelineDescriptor` `function` `@internal`

Describe the HDR combine pipeline with color and visibility textures at group 2.

```ts
function createCSMCombinePipelineDescriptor(format: GPUTextureFormat): PipelineDescriptor
```

源码定位: [`src/packages/gpu/src/l2/csm-combine-shaders.ts#L19`](../../src/packages/gpu/src/l2/csm-combine-shaders.ts#L19)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `format` | `GPUTextureFormat` | 必填 | Output HDR format. |

**返回值**: `PipelineDescriptor` — Serializable descriptor.

**示例**:

```ts
createCSMCombinePipelineDescriptor('rgba16float');
```

### `createDepthManager` `function` `@stable`

Create the finite reverse-depth policy and lazy managed texture owner.

```ts
function createDepthManager(device: GPUDevice, config: { antialias: boolean; reversedZ: true }, textureManager?: TextureManager): DepthManager
```

源码定位: [`src/packages/gpu/src/l2/depth-manager.ts#L87`](../../src/packages/gpu/src/l2/depth-manager.ts#L87)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `device` | `GPUDevice` | 必填 | WebGPU device; allocation failures propagate as structured errors. |
| `config` | `{ antialias: boolean; reversedZ: true }` | 必填 | MSAA must match color attachments; reversedZ is mandatory. |
| `textureManager` | `TextureManager` | 可选 | Optional engine L1 service; otherwise a private L1 owner is created lazily. |

**返回值**: `DepthManager` — Depth manager; call destroy before discarding its device or context.

**示例**:

```ts
const depth = createDepthManager(device, { antialias: false, reversedZ: true }, l1.textureManager);
```

### `createDeviceManager` `function`

创建 WebGPU 设备管理器。
管理 GPUAdapter → GPUDevice 的完整生命周期，提供能力检测、
设备丢失回调、workaround 查询、和设备重建功能。

```ts
function createDeviceManager(): DeviceManager
```

源码定位: [`src/packages/gpu/src/l1/device.ts#L329`](../../src/packages/gpu/src/l1/device.ts#L329)

**返回值**: `DeviceManager` — DeviceManager 实例（未初始化状态）

**示例**:

```ts
const dm = createDeviceManager();
await dm.initialize({ powerPreference: 'high-performance' });

console.log(dm.capabilities.vendor);         // 'nvidia'
console.log(dm.capabilities.maxTextureSize); // 16384

// 注册设备丢失回调
const unsub = dm.onDeviceLost((reason) => {
  console.error('Device lost:', reason);
  dm.recreateDevice();
});

// 使用完毕后销毁
dm.destroy();
```

### `createEDLEffect` `function` `@experimental`

Create the native EDL consumer; precompile the desired target format before rendering.

```ts
function createEDLEffect(device: GPUDevice, services?: ScreenSpaceEffectServices): EDLEffect
```

源码定位: [`src/packages/gpu/src/l2/edl-effect.ts#L35`](../../src/packages/gpu/src/l2/edl-effect.ts#L35)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `device` | `GPUDevice` | 必填 | Shared WebGPU device. |
| `services` | `ScreenSpaceEffectServices` | 可选 | Optional complete L1/L2 services. |

**返回值**: `EDLEffect` — Validated EDL pass, owning only its resources.

**示例**:

```ts
const edl = createEDLEffect(device, services); await edl.warmup('rgba16float');
```

### `createFogManager` `function` `@experimental`

Create a distance fog configuration service. No buffers, textures or Canvas rendering are owned here.

```ts
function createFogManager(options?: { config?: Partial<FogConfig> }): FogManager
```

源码定位: [`src/packages/gpu/src/l2/fog-config.ts#L173`](../../src/packages/gpu/src/l2/fog-config.ts#L173)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `{ config?: Partial<FogConfig> }` | 可选 | Optional initial fog configuration. |

**返回值**: `FogManager` — Manager; reuse a DataView with writeUniforms for frame updates.

**示例**:

```ts
const fog = createFogManager(); fog.writeUniforms(new DataView(new ArrayBuffer(FOG_UNIFORM_SIZE)), 5, { nearPlane: 1, farPlane: 100, depthProjection: 'perspective' });
```

### `createFrameGraphBuilder` `function`

创建 FrameGraphBuilder。

```ts
function createFrameGraphBuilder(renderGraph: RenderGraph, device: GPUDevice): FrameGraphBuilder
```

源码定位: [`src/packages/gpu/src/l2/frame-graph-builder.ts#L1302`](../../src/packages/gpu/src/l2/frame-graph-builder.ts#L1302)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `renderGraph` | `RenderGraph` | 必填 | 由 createRenderGraph 创建的图 |
| `device` | `GPUDevice` | 必填 | GPU 设备（用于参数校验与资源占位） |

**返回值**: `FrameGraphBuilder` — FrameGraphBuilder

**示例**:

```ts
const rg = createRenderGraph(device);
const fgb = createFrameGraphBuilder(rg, device);
fgb.begin(surface, camera);
fgb.addScreenPass({ layers: [] });
const compiled = fgb.build();
compiled.execute(device.queue);
```

### `createGlobeFramePipelineDescriptor` `function` `@experimental`

Build a cached pipeline descriptor for a production frame stage.

```ts
function createGlobeFramePipelineDescriptor(kind: GlobeFramePipelineKind, surfaceFormat: GPUTextureFormat): PipelineDescriptor
```

源码定位: [`src/packages/gpu/src/l2/globe-deferred-shaders.ts#L96`](../../src/packages/gpu/src/l2/globe-deferred-shaders.ts#L96)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `kind` | `GlobeFramePipelineKind` | 必填 | Stage to compile. |
| `surfaceFormat` | `GPUTextureFormat` | 必填 | Final canvas format; HDR intermediates always use rgba16float. |

**返回值**: `PipelineDescriptor` — Independent serializable pipeline description.

**示例**:

```ts
await cache.getOrCreateAsync(createGlobeFramePipelineDescriptor('gbuffer', format));
```

### `createGlobeLunarMipDescriptor` `function` `@internal`

Describe the asynchronous, assembled mip pipeline.

```ts
function createGlobeLunarMipDescriptor(): PipelineDescriptor
```

源码定位: [`src/packages/gpu/src/l2/globe-lunar-mipmaps.ts#L10`](../../src/packages/gpu/src/l2/globe-lunar-mipmaps.ts#L10)

**返回值**: `PipelineDescriptor` — Native descriptor.

**示例**:

```ts
cache.getOrCreateAsync(createGlobeLunarMipDescriptor());
```

### `createGlobePipelineDescriptor` `function` `@experimental`

Describe a production Globe pipeline without allocating GPU objects.

```ts
function createGlobePipelineDescriptor(kind: 'surface' | 'sky' | 'atmosphere', format: GPUTextureFormat): PipelineDescriptor
```

源码定位: [`src/packages/gpu/src/l2/globe-pipeline-descriptors.ts#L22`](../../src/packages/gpu/src/l2/globe-pipeline-descriptors.ts#L22)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `kind` | `'surface' \| 'sky' \| 'atmosphere'` | 必填 | Surface raster, fullscreen sky or additive atmosphere shell. |
| `format` | `GPUTextureFormat` | 必填 | Color attachment format of the target surface. |

**返回值**: `PipelineDescriptor` — Serializable descriptor whose bindings also define the corresponding resource ABI.

**示例**:

```ts
await cache.getOrCreateAsync(createGlobePipelineDescriptor('surface', format));
```

### `createGlobeShadowPipelineDescriptor` `function` `@internal`

Build the reversed-depth, no-color CSM caster descriptor.

```ts
function createGlobeShadowPipelineDescriptor(format: GPUTextureFormat): PipelineDescriptor
```

源码定位: [`src/packages/gpu/src/l2/globe-shadow-shaders.ts#L20`](../../src/packages/gpu/src/l2/globe-shadow-shaders.ts#L20)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `format` | `GPUTextureFormat` | 必填 | Legacy format retained for descriptor compatibility. |

**返回值**: `PipelineDescriptor` — Serializable pipeline descriptor.

**示例**:

```ts
createGlobeShadowPipelineDescriptor('rgba16float');
```

### `createGlobeStarDescriptor` `function` `@internal`

Describe asynchronous native star compilation.

```ts
function createGlobeStarDescriptor(): PipelineDescriptor
```

源码定位: [`src/packages/gpu/src/l2/globe-stars.ts#L15`](../../src/packages/gpu/src/l2/globe-stars.ts#L15)

**返回值**: `PipelineDescriptor` — Assembled instanced additive pipeline.

**示例**:

```ts
cache.getOrCreateAsync(createGlobeStarDescriptor());
```

### `createGPUMemoryTracker` `function`

创建一个 GPU 内存跟踪器实例。
使用 Map 存储资源条目，提供 O(1) 的 track/untrack/markUsed 操作。
enforceBudget 为 O(n log n) —— 需要排序计算淘汰优先级。

```ts
function createGPUMemoryTracker(): GPUMemoryTracker
```

源码定位: [`src/packages/gpu/src/l1/memory-tracker.ts#L206`](../../src/packages/gpu/src/l1/memory-tracker.ts#L206)

**返回值**: `GPUMemoryTracker` — GPUMemoryTracker 实例

**示例**:

```ts
const tracker = createGPUMemoryTracker();

// 跟踪一个 1MB 的纹理
tracker.track({ id: 'tex-terrain-0', type: 'texture', size: 1024 * 1024, label: 'terrain tile 0' });
tracker.markUsed('tex-terrain-0', 1);

// 跟踪一个 64KB 的 buffer
tracker.track({ id: 'buf-vertex-1', type: 'buffer', size: 65536, label: 'vertex data' });
tracker.markUsed('buf-vertex-1', 1);

// 预算为 512KB，淘汰超出部分
const evicted = tracker.enforceBudget(512 * 1024, 10);
// evicted 可能包含 'tex-terrain-0'（如果 refCount === 0 且优先级最高）
```

### `createGPUUploader` `function`

创建 GPU 数据上传器。

```ts
function createGPUUploader(gpuDevice: GPUDevice, bufferPool: BufferPool, textureMgr: TextureManager): GPUUploader
```

源码定位: [`src/packages/gpu/src/l1/uploader.ts#L357`](../../src/packages/gpu/src/l1/uploader.ts#L357)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `gpuDevice` | `GPUDevice` | 必填 | 已初始化的 GPUDevice |
| `bufferPool` | `BufferPool` | 必填 | Buffer 池实例 |
| `textureMgr` | `TextureManager` | 必填 | 纹理管理器实例 |

**返回值**: `GPUUploader` — GPUUploader 实例

**示例**:

```ts
const uploader = createGPUUploader(device, bufferPool, textureManager);

// 上传顶点数据
const vb = uploader.uploadBuffer(
  new Float32Array([0,0, 1,0, 0.5,1]),
  GPUBufferUsage.VERTEX
);

// 每帧更新相机 uniform
uploader.writeUniform(cameraUniform, vpMatrix);
```

### `createIndirectDrawManager` `function`

创建 Indirect Draw Buffer 管理器。

```ts
function createIndirectDrawManager(gpuDevice: GPUDevice, bufferPool: BufferPool): IndirectDrawManager
```

源码定位: [`src/packages/gpu/src/l1/indirect-draw.ts#L182`](../../src/packages/gpu/src/l1/indirect-draw.ts#L182)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `gpuDevice` | `GPUDevice` | 必填 | 已初始化的 GPUDevice |
| `bufferPool` | `BufferPool` | 必填 | Buffer 池实例 |

**返回值**: `IndirectDrawManager` — IndirectDrawManager 实例

**示例**:

```ts
const indirectMgr = createIndirectDrawManager(device, bufferPool);
const ib = indirectMgr.createIndirectBuffer(256, true, 'tile-draws');
```

### `createPhysicalAtmosphereDescriptor` `function` `@internal`

Build the complete assembled HDR atmosphere pipeline with explicit texture dimensions.

```ts
function createPhysicalAtmosphereDescriptor(): PipelineDescriptor
```

源码定位: [`src/packages/gpu/src/l2/globe-physical-atmosphere.ts#L16`](../../src/packages/gpu/src/l2/globe-physical-atmosphere.ts#L16)

**返回值**: `PipelineDescriptor` — Native pipeline descriptor.

**示例**:

```ts
cache.getOrCreateAsync(createPhysicalAtmosphereDescriptor());
```

### `createPickingEngine` `function` `@experimental`

Create a Color-ID/depth query engine using L1 managed textures and readbacks.

```ts
function createPickingEngine(device: GPUDevice, uploader: GPUUploader, textureManager?: TextureManager): PickingEngineInstance
```

源码定位: [`src/packages/gpu/src/l2/picking-engine.ts#L188`](../../src/packages/gpu/src/l2/picking-engine.ts#L188)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `device` | `GPUDevice` | 必填 | Device used by the uploader and texture manager. |
| `uploader` | `GPUUploader` | 必填 | Shared L1 uploader; copies are submitted before the first await. |
| `textureManager` | `TextureManager` | 可选 | Optional shared L1 texture manager; omitted calls own a private manager. |

**返回值**: `PickingEngineInstance` — Engine whose destroy must precede destruction of its shared L1 services.

**示例**:

```ts
const picking = createPickingEngine(device, uploader, textures);
```

### `createPipelineCache` `function`

创建 `PipelineCache` 实现。

```ts
function createPipelineCache(device: GPUDevice, shaderAssembler: ShaderAssembler, options?: PipelineCacheCreateOptions): PipelineCache
```

源码定位: [`src/packages/gpu/src/l2/pipeline-cache.ts#L683`](../../src/packages/gpu/src/l2/pipeline-cache.ts#L683)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `device` | `GPUDevice` | 必填 | WebGPU 设备 |
| `shaderAssembler` | `ShaderAssembler` | 必填 | 着色器拼装器 |
| `options` | `PipelineCacheCreateOptions` | 可选 |  |

**返回值**: `PipelineCache` — `PipelineCache` 实例

**示例**:

```ts
const cache = createPipelineCache(device, shaderAssembler);
const pl = cache.getOrCreate(descriptor);
```

### `createRenderGraph` `function`

创建与指定 `GPUDevice` 关联的 RenderGraph。
返回实例同时支持 `bindFrame`（由 FrameGraphBuilder 在 compile 前注入帧状态）。

```ts
function createRenderGraph(device: GPUDevice, services?: RenderGraphServices): RenderGraph
```

源码定位: [`src/packages/gpu/src/l2/render-graph.ts#L1290`](../../src/packages/gpu/src/l2/render-graph.ts#L1290)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `device` | `GPUDevice` | 必填 | WebGPU 设备 |
| `services` | `RenderGraphServices` | 可选 | 可选共享 L1 资源服务；省略时使用私有管理器。 |

**返回值**: `RenderGraph` — RenderGraph 实现

**示例**:

```ts
const rg = createRenderGraph(device);
(rg as RenderGraphImpl).bindFrame(camera, viewport, 0, surface);
const compiled = rg.compile();
compiled.execute(device.queue);
```

### `createRenderStats` `function` `@experimental`

Collect reusable CPU history and generation-safe GPU samples.

```ts
function createRenderStats(device: GPUDevice, capabilities: RenderStatsCapabilities, services?: RenderStatsServices): RenderStats
```

源码定位: [`src/packages/gpu/src/l2/render-stats.ts#L126`](../../src/packages/gpu/src/l2/render-stats.ts#L126)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `device` | `GPUDevice` | 必填 | Owning native device. |
| `capabilities` | `RenderStatsCapabilities` | 必填 | Requested optional timestamp capability. |
| `services` | `RenderStatsServices` | 可选 | Shared L1 pool; omitted callers receive a private pool. |

**返回值**: `RenderStats` — Disposable statistics service.

**示例**:

```ts
const stats = createRenderStats(device, capabilities, { bufferPool });
```

### `createShaderAssembler` `function`

创建 ShaderAssembler 实现。

```ts
function createShaderAssembler(uniformLayoutBuilder: UniformLayoutBuilder): ShaderAssembler
```

源码定位: [`src/packages/gpu/src/l2/shader-assembler.ts#L621`](../../src/packages/gpu/src/l2/shader-assembler.ts#L621)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `uniformLayoutBuilder` | `UniformLayoutBuilder` | 必填 | 无状态布局构建器（由工厂注入） |

**返回值**: `ShaderAssembler` — `ShaderAssembler` 实例

**示例**:

```ts
const asm = createShaderAssembler(createUniformLayoutBuilder());
asm.registerModule({ type: 'style', id: 'custom', wgslCode: 'fn computeColor(){}' });
```

### `createShadowMapArray` `function` `@experimental`

Allocate reversed-depth cascade attachments through an optional shared L1 manager.

```ts
function createShadowMapArray(device: GPUDevice, options: ShadowMapArrayOptions, manager?: TextureManager): ShadowMapArray
```

源码定位: [`src/packages/gpu/src/l2/shadow-map-pass.ts#L89`](../../src/packages/gpu/src/l2/shadow-map-pass.ts#L89)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `device` | `GPUDevice` | 必填 | GPU device used by the manager and caster pipelines. |
| `options` | `ShadowMapArrayOptions` | 必填 | Power-of-two resolution, one to four cascades and mandatory depth32float format. |
| `manager` | `TextureManager` | 可选 | Optional shared manager; absent calls own a private L1 manager. |

**返回值**: `ShadowMapArray` — Shadow array with cached views and idempotent teardown.

**示例**:

```ts
createShadowMapArray(device,{resolution:1024,numCascades:4},textures);
```

### `createSkyRenderer` `function` `@experimental`

创建天空渲染器（含 Canvas 2D 回退与 WGSL 源码）。

```ts
function createSkyRenderer(options?: { config?: Partial<SkyConfig>; preset?: keyof typeof SKY_PRESETS; }): SkyRenderer
```

源码定位: [`src/packages/gpu/src/l2/sky-renderer.ts#L376`](../../src/packages/gpu/src/l2/sky-renderer.ts#L376)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `{ config?: Partial<SkyConfig>; preset?: keyof typeof SKY_PRESETS; }` | 可选 | 可选初始配置与预设 |

**返回值**: `SkyRenderer` — SkyRenderer 实例

### `createSSAOEffect` `function` `@experimental`

Create the existing 16-sample AO consumer on managed WebGPU resources.

```ts
function createSSAOEffect(device: GPUDevice, services?: ScreenSpaceEffectServices): SSAOEffect
```

源码定位: [`src/packages/gpu/src/l2/ssao-effect.ts#L73`](../../src/packages/gpu/src/l2/ssao-effect.ts#L73)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `device` | `GPUDevice` | 必填 | Shared device. |
| `services` | `ScreenSpaceEffectServices` | 可选 | Optional shared L1/L2 services. |

**返回值**: `SSAOEffect` — AO effect; await warmup before encoding.

**示例**:

```ts
const ssao = createSSAOEffect(device, services); await ssao.warmup('r32float');
```

### `createStencilManager` `function` `@experimental`

Create a stencil owner with optional shared L1 allocation and native multisampling.

```ts
function createStencilManager(device: GPUDevice, textureManager?: TextureManager, options: StencilOptions = {}): StencilManager
```

源码定位: [`src/packages/gpu/src/l2/stencil-manager.ts#L132`](../../src/packages/gpu/src/l2/stencil-manager.ts#L132)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `device` | `GPUDevice` | 必填 | Borrowed GPU device; this manager never destroys it. |
| `textureManager` | `TextureManager` | 可选 | Shared engine allocator, or a lazy private L1 allocator when omitted. |
| `options` | `StencilOptions` | 可选 | Fixed attachment sample count, default one. |

**返回值**: `StencilManager` — Lazy manager. Allocation on an unsupported device throws a structured error.

**示例**:

```ts
const stencil = createStencilManager(device, l1.textureManager, { sampleCount: 4 });
```

### `createSurfaceManager` `function`

创建渲染表面管理器。
管理 Canvas 的 GPUCanvasContext 配置、DPR 处理、MSAA 纹理、
自动 resize 监听和坐标转换。

```ts
function createSurfaceManager(): SurfaceManager
```

源码定位: [`src/packages/gpu/src/l1/surface.ts#L263`](../../src/packages/gpu/src/l1/surface.ts#L263)

**返回值**: `SurfaceManager` — SurfaceManager 实例（未初始化状态）

**示例**:

```ts
const surface = createSurfaceManager();
const dm = createDeviceManager();
await dm.initialize();

surface.initialize(document.getElementById('canvas') as HTMLCanvasElement, dm.device, {
  sampleCount: 4,
  maxPixelRatio: 2,
  alphaMode: 'opaque',
});

surface.startResizeObserver();
surface.startDPRObserver();

const unsub = surface.onResize((cfg) => {
  console.log(`Resized to ${cfg.physicalWidth}×${cfg.physicalHeight}`);
});

// 帧循环中使用
const view = surface.getCurrentTextureView();
const msaa = surface.getMSAATextureView();

// 清理
surface.destroy();
```

### `createTextureManager` `function`

创建纹理管理器。

```ts
function createTextureManager(gpuDevice: GPUDevice, memTracker: GPUMemoryTracker, options?: { maxAtlasSize?: number; defaultAtlasSize?: number; }): TextureManager
```

源码定位: [`src/packages/gpu/src/l1/texture-manager.ts#L469`](../../src/packages/gpu/src/l1/texture-manager.ts#L469)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `gpuDevice` | `GPUDevice` | 必填 | 已初始化的 GPUDevice |
| `memTracker` | `GPUMemoryTracker` | 必填 | GPU 内存跟踪器 |
| `options` | `{ maxAtlasSize?: number; defaultAtlasSize?: number; }` | 可选 | 可选配置 |

**返回值**: `TextureManager` — TextureManager 实例

**示例**:

```ts
const texMgr = createTextureManager(device, memTracker, {
  maxAtlasSize: 4096,
  defaultAtlasSize: 2048,
});
```

### `createUniformLayoutBuilder` `function`

创建新的 `UniformLayoutBuilder` 实例。

```ts
function createUniformLayoutBuilder(): UniformLayoutBuilder
```

源码定位: [`src/packages/gpu/src/l2/uniform-layout.ts#L456`](../../src/packages/gpu/src/l2/uniform-layout.ts#L456)

**返回值**: `UniformLayoutBuilder` — 可链式调用的构建器

**示例**:

```ts
const b = createUniformLayoutBuilder();
b.addField('x', 'f32').build(0, 1);
```

### `createWGSLTemplates` `function`

创建默认 WGSL 模板集合（ShaderAssembler 模块化拼装入口）。

```ts
function createWGSLTemplates(): WGSLTemplates
```

源码定位: [`src/packages/gpu/src/l2/wgsl-templates.ts#L329`](../../src/packages/gpu/src/l2/wgsl-templates.ts#L329)

**返回值**: `WGSLTemplates` — 只读模板聚合对象；已通过占位符与完整性校验

**示例**:

```ts
const wgsl = createWGSLTemplates();
const mercator = wgsl.projectionModules['mercator'];
```

### `encodeGlobeLunarMipmaps` `function` `@internal`

Encode all lower levels without exposing partially filtered textures to the frame.

```ts
function encodeGlobeLunarMipmaps(device: GPUDevice, pipeline: GPURenderPipeline, texture: TextureHandle): GPUCommandBuffer
```

源码定位: [`src/packages/gpu/src/l2/globe-lunar-mipmaps.ts#L25`](../../src/packages/gpu/src/l2/globe-lunar-mipmaps.ts#L25)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `device` | `GPUDevice` | 必填 | Borrowed device generation. |
| `pipeline` | `GPURenderPipeline` | 必填 | Completed cached pipeline. |
| `texture` | `TextureHandle` | 必填 | Validated 1024 × 512 sRGB texture with eleven levels. |

**返回值**: `GPUCommandBuffer` — Commands for the resource owner to submit under its error scope.

**示例**:

```ts
device.queue.submit([encodeGlobeLunarMipmaps(device, pipeline, texture)]);
```

### `generateGlobeAtmosphereLUTs` `function` `@internal`

Prepare complete tables with bounded dispatches and cancellation between submissions.
Allocations roll back on failure; the caller publishes the returned set atomically.

```ts
async function generateGlobeAtmosphereLUTs(device: GPUDevice, services: AtmosphereLUTServices, parameters: GlobeAtmosphereParameters, signal: AbortSignal, progress?: (state:AtmosphereLUTProgress)=>void): Promise<GlobeAtmosphereLUTs>
```

源码定位: [`src/packages/gpu/src/l2/atmosphere-luts.ts#L55`](../../src/packages/gpu/src/l2/atmosphere-luts.ts#L55)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `device` | `GPUDevice` | 必填 | Borrowed live device generation. |
| `services` | `AtmosphereLUTServices` | 必填 | Scope-owned allocation services and shared compilation. |
| `parameters` | `GlobeAtmosphereParameters` | 必填 | Complete validated SI model. |
| `signal` | `AbortSignal` | 必填 | Cancellation from the owning parameter/device generation. |
| `progress` | `(state:AtmosphereLUTProgress)=>void` | 可选 | Optional notification after each real GPU completion. |

**返回值**: `Promise<GlobeAtmosphereLUTs>` — Six completely initialized textures; no partial set is returned.

**示例**:

```ts
const luts=await generateGlobeAtmosphereLUTs(device,scope.services,parameters,signal);
```

### `hexToRGBA` `function`

将 `#RRGGBB` / `#RGB` 解析为线性 0~1 RGBA（alpha 恒为 1）。

```ts
function hexToRGBA(hex: string): [number, number, number, number]
```

源码定位: [`src/packages/gpu/src/l2/sky-renderer.ts#L175`](../../src/packages/gpu/src/l2/sky-renderer.ts#L175)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `hex` | `string` | 必填 | CSS 颜色字符串 |

**返回值**: `[number, number, number, number]` — RGBA 元组

### `initializeL1` `function`

初始化 L1 GPU 层的所有模块。
按依赖顺序创建 8 个模块并返回 L1Context。

```ts
async function initializeL1(canvas: HTMLCanvasElement, options?: L1InitOptions): Promise<L1Context>
```

源码定位: [`src/packages/gpu/src/l1/index.ts#L137`](../../src/packages/gpu/src/l1/index.ts#L137)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `canvas` | `HTMLCanvasElement` | 必填 | HTMLCanvasElement |
| `options` | `L1InitOptions` | 可选 | 可选初始化配置 |

**返回值**: `Promise<L1Context>` — L1Context 包含所有模块实例

**示例**:

```ts
const l1 = await initializeL1(canvas, {
  powerPreference: 'high-performance',
  surface: { sampleCount: 4, maxPixelRatio: 2 },
  stagingRingSize: 4 * 1024 * 1024,
});

// 使用各模块
const vb = l1.uploader.uploadBuffer(vertices, GPUBufferUsage.VERTEX);
l1.uploader.writeUniform(cameraBuffer, vpMatrix);
```

### `initializeL2` `function`

初始化 L2 渲染层的所有模块。
按依赖顺序创建 13 个模块并返回 L2Context。

```ts
function initializeL2(l1: L1Context): L2Context
```

源码定位: [`src/packages/gpu/src/l2/index.ts#L266`](../../src/packages/gpu/src/l2/index.ts#L266)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `l1` | `L1Context` | 必填 | 已初始化的 L1Context（L2 消费 L1 的 GPU 资源） |

**返回值**: `L2Context` — L2Context 包含所有模块实例

**示例**:

```ts
const l1 = await initializeL1(canvas);
const l2 = initializeL2(l1);

// 使用 ShaderAssembler 组装 Shader
const shader = l2.shaderAssembler.assemble({
  projection: 'mercator', geometry: 'polygon',
  style: 'fill_solid', features: [],
});

// 使用 PipelineCache 获取渲染管线
const pipeline = l2.pipelineCache.getOrCreate({ ... });
```

### `registerAtmosphereShaders` `function` `@internal`

Register the complete reusable model without allocating GPU resources.

```ts
function registerAtmosphereShaders(assembler: ShaderAssembler): void
```

源码定位: [`src/packages/gpu/src/l2/atmosphere-shaders.ts#L24`](../../src/packages/gpu/src/l2/atmosphere-shaders.ts#L24)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `assembler` | `ShaderAssembler` | 必填 | Device-generation assembler. |

**返回值**: `void` — No value.

**示例**:

```ts
registerAtmosphereShaders(assembler);
```

### `registerCloudShaders` `function` `@internal`

Register cloud template/modules for the current device generation.

```ts
function registerCloudShaders(assembler: ShaderAssembler): void
```

源码定位: [`src/packages/gpu/src/l2/cloud-shaders.ts#L48`](../../src/packages/gpu/src/l2/cloud-shaders.ts#L48)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `assembler` | `ShaderAssembler` | 必填 | Device-generation ShaderAssembler. |

**返回值**: `void` — No value; no GPU resources are allocated.

**示例**:

```ts
registerCloudShaders(assembler);
```

### `registerContactShadowShaders` `function` `@internal`

Register the contact shadow render template and its complete modules.

```ts
function registerContactShadowShaders(assembler: ShaderAssembler): void
```

源码定位: [`src/packages/gpu/src/l2/contact-shadow-shaders.ts#L19`](../../src/packages/gpu/src/l2/contact-shadow-shaders.ts#L19)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `assembler` | `ShaderAssembler` | 必填 | Owning shader assembler. |

**返回值**: `void` — No value.

**示例**:

```ts
registerContactShadowShaders(assembler);
```

### `registerCSMCombineShaders` `function` `@internal`

Register the complete fullscreen combine variant.

```ts
function registerCSMCombineShaders(assembler: ShaderAssembler): void
```

源码定位: [`src/packages/gpu/src/l2/csm-combine-shaders.ts#L11`](../../src/packages/gpu/src/l2/csm-combine-shaders.ts#L11)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `assembler` | `ShaderAssembler` | 必填 | Shared assembler. |

**返回值**: `void` — No value.

**示例**:

```ts
registerCSMCombineShaders(assembler);
```

### `registerGlobeDeferredShaders` `function` `@experimental`

Register deferred variants after the base Globe surface/environment modules.

```ts
function registerGlobeDeferredShaders(assembler: ShaderAssembler): void
```

源码定位: [`src/packages/gpu/src/l2/globe-deferred-shaders.ts#L46`](../../src/packages/gpu/src/l2/globe-deferred-shaders.ts#L46)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `assembler` | `ShaderAssembler` | 必填 | Owning shader service, already containing RTC and background modules. |

**返回值**: `void` — No return value; only CPU module descriptions are installed.

**示例**:

```ts
registerGlobeDeferredShaders(assembler);
```

### `registerGlobeEnvironmentShaders` `function` `@experimental`

Register the production background modules on the owning device generation's assembler.

```ts
function registerGlobeEnvironmentShaders(assembler: ShaderAssembler): void
```

源码定位: [`src/packages/gpu/src/l2/globe-environment-shaders.ts#L34`](../../src/packages/gpu/src/l2/globe-environment-shaders.ts#L34)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `assembler` | `ShaderAssembler` | 必填 | Shader service owned by the caller; registration invalidates its assembly cache. |

**返回值**: `void` — No return value; no GPU resources are allocated.

**示例**:

```ts
registerGlobeEnvironmentShaders(assembler);
```

### `registerGlobeShadowShaders` `function` `@internal`

Register the complete modular depth-only caster variant.

```ts
function registerGlobeShadowShaders(assembler: ShaderAssembler): void
```

源码定位: [`src/packages/gpu/src/l2/globe-shadow-shaders.ts#L12`](../../src/packages/gpu/src/l2/globe-shadow-shaders.ts#L12)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `assembler` | `ShaderAssembler` | 必填 | Shared L2 assembler. |

**返回值**: `void` — No value.

**示例**:

```ts
registerGlobeShadowShaders(assembler);
```

### `registerGlobeSurfaceShaders` `function` `@experimental`

Register reusable surface modules on an owner-supplied assembler, without allocating GPU resources.

```ts
function registerGlobeSurfaceShaders(assembler: ShaderAssembler): void
```

源码定位: [`src/packages/gpu/src/l2/globe-surface-shaders.ts#L23`](../../src/packages/gpu/src/l2/globe-surface-shaders.ts#L23)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `assembler` | `ShaderAssembler` | 必填 | Device-generation shader service; registration invalidates earlier assemblies. |

**返回值**: `void` — No return value.

**示例**:

```ts
registerGlobeSurfaceShaders(assembler);
```

### `registerOpticsShaders` `function` `@internal`

Register optics modules for one device-generation assembler.

```ts
function registerOpticsShaders(assembler: ShaderAssembler): void
```

源码定位: [`src/packages/gpu/src/l2/optics-shaders.ts#L28`](../../src/packages/gpu/src/l2/optics-shaders.ts#L28)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `assembler` | `ShaderAssembler` | 必填 | Device-generation ShaderAssembler. |

**返回值**: `void` — No value.

**示例**:

```ts
registerOpticsShaders(assembler);
```

### `registerTAAShaders` `function` `@internal`

Register TAA modules for a device-generation assembler.

```ts
function registerTAAShaders(assembler: ShaderAssembler): void
```

源码定位: [`src/packages/gpu/src/l2/taa-shaders.ts#L28`](../../src/packages/gpu/src/l2/taa-shaders.ts#L28)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `assembler` | `ShaderAssembler` | 必填 | Device-generation ShaderAssembler. |

**返回值**: `void` — No value.

**示例**:

```ts
registerTAAShaders(assembler);
```

### `smoothstep` `function`

Hermite 平滑插值；WGSL `smoothstep` 等价。

```ts
function smoothstep(edge0: number, edge1: number, x: number): number
```

源码定位: [`src/packages/gpu/src/l2/sky-renderer.ts#L158`](../../src/packages/gpu/src/l2/sky-renderer.ts#L158)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `edge0` | `number` | 必填 | 下界 |
| `edge1` | `number` | 必填 | 上界 |
| `x` | `number` | 必填 | 输入 |

**返回值**: `number` — 0~1 平滑因子

### `writeGlobeLunarUniforms` `function` `@experimental`

Pack the lunar sphere, illumination and body-fixed orientation without changing the solar input.

```ts
function writeGlobeLunarUniforms(out: Float32Array, celestial?: GlobeCelestialState, enabled: boolean = true): Float32Array
```

源码定位: [`src/packages/gpu/src/l2/globe-lunar-disc.ts#L20`](../../src/packages/gpu/src/l2/globe-lunar-disc.ts#L20)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `out` | `Float32Array` | 必填 | Reusable sky block with at least 56 Float32 elements. |
| `celestial` | `GlobeCelestialState` | 可选 | Shared state for the current UTC instant and observer. |
| `enabled` | `boolean` | 可选 | True only when the requested lunar texture is ready. |

**返回值**: `Float32Array` — out, with the complete lunar region replaced after validation.

**示例**:

```ts
writeGlobeLunarUniforms(skyData, frame.celestial, moonTexture !== null);
```

### `writeGlobeSolarUniforms` `function` `@experimental`

Write solar direction, angular extent and linear HDR radiance into a reusable sky block.

```ts
function writeGlobeSolarUniforms(out: Float32Array, celestial?: GlobeCelestialState, enabled: boolean = true): Float32Array
```

源码定位: [`src/packages/gpu/src/l2/globe-solar-disc.ts#L16`](../../src/packages/gpu/src/l2/globe-solar-disc.ts#L16)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `out` | `Float32Array` | 必填 | At least 32 Float32 elements; the preceding legacy sky fields are preserved. |
| `celestial` | `GlobeCelestialState` | 可选 | Shared observer-dependent solution, or undefined for a legacy sky caller. |
| `enabled` | `boolean` | 可选 | Whether the visible Sun is requested; illumination inputs remain unchanged. |

**返回值**: `Float32Array` — out, with the solar fields replaced atomically after validation.

**示例**:

```ts
writeGlobeSolarUniforms(skyData, frame.celestial, effects.sky.sun);
```

### `writeGlobeStarUniforms` `function` `@internal`

Pack the dated orientation and physical pixel solid angle without allocating frame data.

```ts
function writeGlobeStarUniforms(out: Float32Array, vp: ArrayLike<number>, celestial: GlobeCelestialState, width: number, height: number): Float32Array
```

源码定位: [`src/packages/gpu/src/l2/globe-stars.ts#L33`](../../src/packages/gpu/src/l2/globe-stars.ts#L33)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `out` | `Float32Array` | 必填 | Reused 32-float block. |
| `vp` | `ArrayLike<number>` | 必填 | RTE view-projection. |
| `celestial` | `GlobeCelestialState` | 必填 | Shared dated state. |
| `width` | `number` | 必填 | Physical target width. |
| `height` | `number` | 必填 | Physical target height. |

**返回值**: `Float32Array` — The same output.

**示例**:

```ts
writeGlobeStarUniforms(out,vp,state,1024,720);
```

### `DEFAULT_CLEAR_COLOR_RGBA` `const`

默认帧缓冲清除色（深色主题，线性 RGBA）。
与 {@link ClearColorConfig.clearColor} 默认一致；地平线以上未绘制区域显示为深蓝灰而非纯黑。

```ts
const DEFAULT_CLEAR_COLOR_RGBA: readonly [number, number, number, number]
```

源码定位: [`src/packages/gpu/src/l2/render-graph.ts#L65`](../../src/packages/gpu/src/l2/render-graph.ts#L65)

### `FOG_UNIFORM_SIZE` `const` `@experimental`

Uniform byte size, including four trailing camera/enable scalars and their alignment.

```ts
const FOG_UNIFORM_SIZE: 48 = 48
```

源码定位: [`src/packages/gpu/src/l2/fog-config.ts#L57`](../../src/packages/gpu/src/l2/fog-config.ts#L57)

### `GLOBE_ATMOSPHERE_VARIANT` `const`

Existing additive shell; physical atmosphere scattering is a separate rendering stage.

```ts
const GLOBE_ATMOSPHERE_VARIANT: ShaderVariantKey
```

源码定位: [`src/packages/gpu/src/l2/globe-environment-shaders.ts#L22`](../../src/packages/gpu/src/l2/globe-environment-shaders.ts#L22)

### `GLOBE_FRAME_UNIFORM_BYTES` `const`

Shared camera byte size, including motion data; the first 96 bytes retain the old ABI.

```ts
const GLOBE_FRAME_UNIFORM_BYTES: 192 = 192
```

源码定位: [`src/packages/gpu/src/l2/globe-deferred-shaders.ts#L37`](../../src/packages/gpu/src/l2/globe-deferred-shaders.ts#L37)

### `GLOBE_LUNAR_MIP_LEVELS` `const`

Complete pyramid for the validated 1024 × 512 asset.

```ts
const GLOBE_LUNAR_MIP_LEVELS: 11 = 11
```

源码定位: [`src/packages/gpu/src/l2/globe-lunar-mipmaps.ts#L7`](../../src/packages/gpu/src/l2/globe-lunar-mipmaps.ts#L7)

### `GLOBE_SKY_UNIFORM_BYTES` `const`

Legacy sky 96 bytes, solar source 32 bytes and lunar source 96 bytes.

```ts
const GLOBE_SKY_UNIFORM_BYTES: 224 = 224
```

源码定位: [`src/packages/gpu/src/l2/globe-celestial-radiometry.ts#L3`](../../src/packages/gpu/src/l2/globe-celestial-radiometry.ts#L3)

### `GLOBE_SKY_VARIANT` `const`

Existing gradient background, with finite Reversed-Z near/far ray reconstruction.

```ts
const GLOBE_SKY_VARIANT: ShaderVariantKey
```

源码定位: [`src/packages/gpu/src/l2/globe-environment-shaders.ts#L16`](../../src/packages/gpu/src/l2/globe-environment-shaders.ts#L16)

### `GLOBE_STAR_UNIFORM_BYTES` `const`

Mat4, padded mat3 and viewport/flux vec4.

```ts
const GLOBE_STAR_UNIFORM_BYTES: 128 = 128
```

源码定位: [`src/packages/gpu/src/l2/globe-stars.ts#L10`](../../src/packages/gpu/src/l2/globe-stars.ts#L10)

### `GLOBE_SURFACE_VARIANT` `const`

Forward surface variant; the template preserves the production 32-byte RTC vertex ABI.

```ts
const GLOBE_SURFACE_VARIANT: ShaderVariantKey
```

源码定位: [`src/packages/gpu/src/l2/globe-surface-shaders.ts#L11`](../../src/packages/gpu/src/l2/globe-surface-shaders.ts#L11)

### `SKY_PRESETS` `const` `@experimental`

主题配色预设（仅颜色三元组；可与 `createSkyRenderer` 合并）。

```ts
const SKY_PRESETS: { darkStandard, lightStandard, satellite, twilight }
```

源码定位: [`src/packages/gpu/src/l2/sky-renderer.ts#L123`](../../src/packages/gpu/src/l2/sky-renderer.ts#L123)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `darkStandard` | `property` | `darkStandard: { readonly skyColor: "#0a0f1e"; readonly horizonColor: "#1a2a4a"; readonly fogColor: "#2a3a5a"; }` | 深色 UI 默认 |
| `lightStandard` | `property` | `lightStandard: { readonly skyColor: "#87CEEB"; readonly horizonColor: "#B0C4DE"; readonly fogColor: "#D3D3D3"; }` | 浅色 / 日间 |
| `satellite` | `property` | `satellite: { readonly skyColor: "#000510"; readonly horizonColor: "#0a1528"; readonly fogColor: "#152238"; }` | 卫星底图 |
| `twilight` | `property` | `twilight: { readonly skyColor: "#1a0a2e"; readonly horizonColor: "#4a2060"; readonly fogColor: "#6a3080"; }` | 暮光 |

### `AnisotropicFilterConfig` `interface`

瓦片栅格纹理采样用的各向异性过滤配置（高 pitch 时减轻远处模糊）。

```ts
interface AnisotropicFilterConfig
```

源码定位: [`src/packages/gpu/src/l1/texture-manager.ts#L91`](../../src/packages/gpu/src/l1/texture-manager.ts#L91)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `activationPitch` | `property` | `activationPitch: number` | Pitch threshold to enable anisotropic filtering. |
| `maxAnisotropy` | `property` | `maxAnisotropy: number` | Max anisotropy level. |

### `AssembledShader` `interface`

拼装结果：顶点/片元/可选计算源码与 BindGroup 布局描述。

```ts
interface AssembledShader
```

源码定位: [`src/packages/gpu/src/l2/shader-types.ts#L95`](../../src/packages/gpu/src/l2/shader-types.ts#L95)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `key` | `property` | `readonly key: string` | 与缓存一致的唯一字符串键 |
| `vertexCode` | `property` | `readonly vertexCode: string` | 完整顶点 WGSL |
| `fragmentCode` | `property` | `readonly fragmentCode: string` | 完整片元 WGSL |
| `computeCode` | `property` | `readonly computeCode?: string` | 可选计算 WGSL（扩展剔除/排序等） |
| `bindGroupLayouts` | `property` | `readonly bindGroupLayouts: GPUBindGroupLayoutDescriptor[]` | 本变体所需的 BindGroup 布局描述（按 group 索引顺序） |

### `AtlasRegion` `interface`

Atlas 中的一个子区域。
描述小纹理在大 Atlas 纹理中的位置（像素和 UV 坐标）。

```ts
interface AtlasRegion
```

源码定位: [`src/packages/gpu/src/l1/texture-manager.ts#L57`](../../src/packages/gpu/src/l1/texture-manager.ts#L57)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `atlasId` | `property` | `readonly atlasId: string` | 所属 Atlas 的 ID。 |
| `u0` | `property` | `readonly u0: number` | 区域在 Atlas 中的归一化 UV 左上角 U（水平）。范围 [0, 1]。 |
| `v0` | `property` | `readonly v0: number` | 区域在 Atlas 中的归一化 UV 左上角 V（垂直）。范围 [0, 1]。 |
| `u1` | `property` | `readonly u1: number` | 区域在 Atlas 中的归一化 UV 右下角 U。范围 [0, 1]。 |
| `v1` | `property` | `readonly v1: number` | 区域在 Atlas 中的归一化 UV 右下角 V。范围 [0, 1]。 |
| `pixelX` | `property` | `readonly pixelX: number` | 区域在 Atlas 纹理中的像素 X 坐标。 |
| `pixelY` | `property` | `readonly pixelY: number` | 区域在 Atlas 纹理中的像素 Y 坐标。 |
| `pixelWidth` | `property` | `readonly pixelWidth: number` | 区域的像素宽度（不含 padding）。 |
| `pixelHeight` | `property` | `readonly pixelHeight: number` | 区域的像素高度（不含 padding）。 |

### `AtmosphereLUTProgress` `interface`

Actual preparation progress, not a simulated timer.

```ts
interface AtmosphereLUTProgress
```

源码定位: [`src/packages/gpu/src/l2/atmosphere-luts.ts#L30`](../../src/packages/gpu/src/l2/atmosphere-luts.ts#L30)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `stage` | `property` | `readonly stage: 'transmittance' \| 'multiple' \| 'scattering' \| 'irradiance'` | Currently submitted algorithm. |
| `completed` | `property` | `readonly completed: number` | Completed, GPU-confirmed chunks. |
| `total` | `property` | `readonly total: number` | Total bounded chunks for the complete set. |

### `AtmosphereLUTServices` `interface`

Only downward-facing services are needed to prepare an atmosphere.

```ts
interface AtmosphereLUTServices
```

源码定位: [`src/packages/gpu/src/l2/atmosphere-luts.ts#L22`](../../src/packages/gpu/src/l2/atmosphere-luts.ts#L22)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `bufferPool` | `property` | `readonly bufferPool: BufferPool` | Scope-owned allocation pool. |
| `textureManager` | `property` | `readonly textureManager: TextureManager` | Scope-owned texture manager. |
| `uploader` | `property` | `readonly uploader: GPUUploader` | Scope-owned GPU uploader. |
| `shaderAssembler` | `property` | `readonly shaderAssembler: ShaderAssembler` | Shared generation assembler. |
| `pipelineCache` | `property` | `readonly pipelineCache: PipelineCache` | Shared asynchronous native pipeline cache. |

### `AutoWarmupOptions` `interface`

`autoWarmup()` 可选参数：非阻塞编译完成后的进度回调（用于 UI 进度条）。

```ts
interface AutoWarmupOptions
```

源码定位: [`src/packages/gpu/src/l2/pipeline-cache.ts#L143`](../../src/packages/gpu/src/l2/pipeline-cache.ts#L143)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `onWarmupProgress` | `property` | `readonly onWarmupProgress?: (done: number, total: number) => void` | 每完成一条预热任务（成功或失败均计为一次完成）调用一次；`done` 从 1 递增到 `total`。 |

### `BindGroupCache` `interface`

GPUBindGroup 缓存。
避免每帧为相同的 layout + entries 组合重复创建 BindGroup。

```ts
interface BindGroupCache
```

源码定位: [`src/packages/gpu/src/l1/bind-group-cache.ts#L102`](../../src/packages/gpu/src/l1/bind-group-cache.ts#L102)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `getOrCreate` | `method` | `getOrCreate(layout: GPUBindGroupLayout, layoutLabel: string, descriptors: readonly BindGroupEntryDescriptor[], rawEntries: readonly GPUBindGroupEntry[], label?: string): GPUBindGroup` | 获取或创建 BindGroup。 如果缓存中已有匹配的 BindGroup 则直接返回（cache hit）。 否则创建新的 BindGroup 并存入缓存（cache miss）。 |
| `invalidateByResource` | `method` | `invalidateByResource(resourceId: string): number` | 移除所有引用指定资源 ID 的 BindGroup。 当 Buffer/Texture 被销毁或重建时调用，防止引用已销毁的 GPU 资源。 |
| `invalidateByKey` | `method` | `invalidateByKey(key: string): boolean` | 根据完整 key 移除指定的 BindGroup。 |
| `clear` | `method` | `clear(): void` | 清空所有缓存的 BindGroup。 在设备重建后调用——旧 BindGroup 已失效。 |
| `stats` | `property` | `readonly stats: BindGroupCacheStats` | 获取当前缓存统计信息。 |
| `size` | `property` | `readonly size: number` | 当前缓存中的 BindGroup 数量。 |

**示例**:

```ts
const cache = createBindGroupCache(device);

const bg = cache.getOrCreate(
  layout,
  'my-pipeline-layout',
  [
    { binding: 0, resourceId: 'buffer-uniform-camera' },
    { binding: 1, resourceId: 'texture-terrain-0' },
  ],
  [
    { binding: 0, resource: { buffer: uniformBuffer } },
    { binding: 1, resource: textureView },
  ],
);
```

### `BindGroupCacheStats` `interface`

BindGroup 缓存统计信息。
用于性能监控面板（RenderStats）显示。

```ts
interface BindGroupCacheStats
```

源码定位: [`src/packages/gpu/src/l1/bind-group-cache.ts#L44`](../../src/packages/gpu/src/l1/bind-group-cache.ts#L44)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `hits` | `property` | `readonly hits: number` | 缓存命中次数（getOrCreate 时找到已有 BindGroup） |
| `misses` | `property` | `readonly misses: number` | 缓存未命中次数（getOrCreate 时需要新建 BindGroup） |
| `size` | `property` | `readonly size: number` | 当前缓存中的 BindGroup 数量 |
| `hitRate` | `property` | `readonly hitRate: number` | 命中率 = hits / (hits + misses)。 范围 [0, 1]。当 hits + misses === 0 时返回 0。 |
| `invalidations` | `property` | `readonly invalidations: number` | 通过 invalidateByResource 移除的 BindGroup 累计数量 |

### `BindGroupEntryDescriptor` `interface`

BindGroup 中单个 binding 的资源描述。
用于构造缓存 key——通过 resourceId 标识资源。
不直接持有 GPU 资源引用——那些在 rawEntries 中传递。

```ts
interface BindGroupEntryDescriptor
```

源码定位: [`src/packages/gpu/src/l1/bind-group-cache.ts#L26`](../../src/packages/gpu/src/l1/bind-group-cache.ts#L26)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `binding` | `property` | `readonly binding: number` | binding 索引，对应 WGSL 中的 |
| `resourceId` | `property` | `readonly resourceId: string` | 资源唯一标识符。 用于缓存 key 计算和 invalidateByResource 查找。 格式约定：'buffer-<id>' / 'texture-<id>' / 'sampler-<id>'。 |

### `BlendPresets` `interface`

BlendPresets 对外 API：预置 GPUBlendState 与自定义工厂方法。
所有只读字段在 `createBlendPresets()` 返回实例上冻结语义由实现保证（每次工厂返回新对象）。

```ts
interface BlendPresets
```

源码定位: [`src/packages/gpu/src/l2/blend-presets.ts#L17`](../../src/packages/gpu/src/l2/blend-presets.ts#L17)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `opaque` | `property` | `readonly opaque: undefined` | 不透明绘制：不启用混合。 在 `GPUColorTargetState` 中应设为 `blend: undefined`，由管线以替换方式写入颜色。 |
| `alphaBlend` | `property` | `readonly alphaBlend: GPUBlendState` | 标准（非预乘）Alpha 混合：RGB 与 Alpha 按「SrcAlpha / OneMinusSrcAlpha」合成。 等价颜色：result = src * srcAlpha + dst * (1 - srcAlpha)（分量级 clamp 由 GPU 完成）。 |
| `premultipliedAlpha` | `property` | `readonly premultipliedAlpha: GPUBlendState` | 预乘 Alpha 混合：片元颜色已乘过 alpha，源因子为 One，目标为 OneMinusSrcAlpha。 等价颜色：result = src * 1 + dst * (1 - srcAlpha)。 |
| `additive` | `property` | `readonly additive: GPUBlendState` | 加法混合：源与目标均满强度相加，常用于光晕、粒子。 等价颜色：result = src * 1 + dst * 1。 |
| `multiply` | `property` | `readonly multiply: GPUBlendState` | 乘法混合：逐分量相乘，用于变暗、阴影叠色。 等价颜色：result = src * dst + dst * 0（即 src * dst）。 |
| `screen` | `property` | `readonly screen: GPUBlendState` | Screen（滤色）：亮化叠加，经典公式 1 - (1-src)(1-dst)。 等价颜色：result = src * (1 - dst) + dst * 1。 |
| `stencilOnly` | `property` | `readonly stencilOnly: GPUBlendState` | 模板/深度优先 Pass 的混合占位：源因子为 Zero，目标为 One，颜色保持不变。 与 `colorWriteMask: 0` 一起使用时不写入颜色附件；此处仍提供合法 GPUBlendState 以便复用管线布局。 |
| `custom` | `method` | `custom(colorSrc: GPUBlendFactor, colorDst: GPUBlendFactor, colorOp: GPUBlendOperation, alphaSrc: GPUBlendFactor, alphaDst: GPUBlendFactor, alphaOp: GPUBlendOperation): GPUBlendState` | 按给定因子与方程构造自定义混合状态；参数非法时抛出带说明的 TypeError。 |

### `BufferHandle` `interface`

GPU Buffer 句柄。
封装 GPUBuffer 的引用和元数据，上层模块通过句柄操作 Buffer。
句柄在 release 后仍有效（Buffer 可能被池化复用），
在 destroy 后不可再使用。

```ts
interface BufferHandle
```

源码定位: [`src/packages/gpu/src/l1/buffer-pool.ts#L32`](../../src/packages/gpu/src/l1/buffer-pool.ts#L32)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 唯一标识符，格式 "buf_{N}"。用于 MemoryTracker 和 BindGroupCache 的资源跟踪。 |
| `buffer` | `property` | `readonly buffer: GPUBuffer` | 底层 GPUBuffer 引用。直接传给 setVertexBuffer / setBindGroup 等 API。 |
| `size` | `property` | `readonly size: number` | Buffer 的字节大小。与 GPUBufferDescriptor.size 一致。范围 [4, maxBufferSize]。 |
| `usage` | `property` | `readonly usage: GPUBufferUsageFlags` | Buffer 的用途标记。按位组合的 GPUBufferUsageFlags。 |

### `BufferPool` `interface`

GPU Buffer 对象池接口。
管理 GPUBuffer 的分配复用和 StagingRing 环形上传。

```ts
interface BufferPool
```

源码定位: [`src/packages/gpu/src/l1/buffer-pool.ts#L103`](../../src/packages/gpu/src/l1/buffer-pool.ts#L103)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `acquire` | `method` | `acquire(size: number, usage: GPUBufferUsageFlags, label?: string): BufferHandle` | 获取一个 GPU Buffer。 优先从空闲池中找到大小和 usage 匹配的 Buffer 复用。 未找到时创建新 Buffer。 |
| `release` | `method` | `release(handle: BufferHandle): void` | 将 Buffer 释放回空闲池（不销毁）。 下次相同 size+usage 的 acquire 可复用此 Buffer。 |
| `destroy` | `method` | `destroy(handle: BufferHandle): void` | 真正销毁 Buffer 并从跟踪器移除。 调用 GPUBuffer.destroy() 释放 GPU 内存。 |
| `acquireStaging` | `method` | `acquireStaging(size: number, dstBuffer: GPUBuffer, dstOffset?: number): StagingAllocation` | 从 StagingRing 分配一段可写区域。 返回的 mappedRange 可直接写入 TypedArray 数据。 写入后需调用 encodeStagingCopies + advanceStagingRing。 |
| `encodeStagingCopies` | `method` | `encodeStagingCopies(encoder: GPUCommandEncoder): void` | 将本帧所有 staging 拷贝命令编码到 CommandEncoder。 在 device.queue.submit 之前调用。 |
| `advanceStagingRing` | `method` | `advanceStagingRing(): void` | 推进 StagingRing 到下一个 slot。 在 device.queue.submit 之后调用。 确保 GPU 不再读取前几帧的 staging buffer 后才重新映射。 |
| `stats` | `property` | `readonly stats: { readonly totalAllocated: number; readonly pooledFree: number; readonly stagingUsed: number; readonly adaptiveResizeCount: number; readonly currentStagingSize: number; readonly p95UploadBytes: number; }` | 当前统计信息。 |
| `destroyAll` | `method` | `destroyAll(): void` | 销毁池中所有 Buffer 和 staging ring。 设备重建后必须调用。 |

**示例**:

```ts
const pool = createBufferPool(device, memTracker, { stagingRingSize: 4*1024*1024, stagingRingSlots: 3 });

// 获取一个 vertex buffer
const handle = pool.acquire(1024, GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST, 'vertices');

// 释放回池中
pool.release(handle);

// 通过 staging 上传数据
const staging = pool.acquireStaging(256);
new Float32Array(staging.mappedRange).set([1, 2, 3]);
pool.encodeStagingCopies(encoder);
pool.advanceStagingRing();
```

### `ClearColorConfig` `interface`

帧缓冲清除颜色配置（swapchain / 场景 Pass 的默认 clear）。
由 {@link RenderGraphImpl.setClearColor} 应用；显式传入 `addSceneRenderPass({ clearColor })` 时仍优先使用每 Pass 覆盖值。

```ts
interface ClearColorConfig
```

源码定位: [`src/packages/gpu/src/l2/render-graph.ts#L75`](../../src/packages/gpu/src/l2/render-graph.ts#L75)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `clearColor` | `property` | `clearColor: [number, number, number, number]` | 帧缓冲清除颜色（地平线以上 fallback 背景）。 深色主题默认：[0.10, 0.10, 0.18, 1.0]（#1a1a2e）；浅色主题常用：[0.94, 0.95, 0.96, 1.0]（#f0f2f5）。 分量线性空间 0~1；启用天空 Pass 后多数像素由天空着色覆盖。 |

### `CompiledRenderGraph` `interface`

编译后的可执行渲染图（通常每帧由 FrameGraphBuilder.build() 生成）。

```ts
interface CompiledRenderGraph
```

源码定位: [`src/packages/gpu/src/l2/render-graph.ts#L265`](../../src/packages/gpu/src/l2/render-graph.ts#L265)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `execute` | `method` | `execute(queue: GPUQueue, frame?: RenderGraphFrameBinding): Promise<void>` | 编码并提交本帧命令缓冲。 典型实现：createCommandEncoder → 顺序执行各 Pass → finish → queue.submit。 |
| `stats` | `property` | `readonly stats: { readonly passCount: number; readonly mergedPassCount: number; readonly texturesAllocated: number; readonly commandBufferCount: number; }` | 编译期统计：Pass 数、合并数、分配纹理数、command buffer 数。 |

### `CompileProgressEvent` `interface`

管线 GPU 编译（`createRenderPipeline` / `createComputePipeline`）进度事件（O8）。

```ts
interface CompileProgressEvent
```

源码定位: [`src/packages/gpu/src/l2/pipeline-cache.ts#L156`](../../src/packages/gpu/src/l2/pipeline-cache.ts#L156)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'start' \| 'done' \| 'error'` | 事件阶段：开始、结束或错误。 |
| `key` | `property` | `readonly key: string` | 缓存键或描述键（渲染为 `serializePipelineDescriptor` 输出，计算为 `djb2_…` 哈希键）。 |
| `elapsed` | `property` | `readonly elapsed?: number` | 单次编译耗时（毫秒），在 `done` / `error` 时提供。 |
| `total` | `property` | `readonly total?: number` | 批量预热总条数（如 `autoWarmup`）。 |
| `completed` | `property` | `readonly completed?: number` | 批量预热已完成条数（含缓存命中与失败跳过）。 |

### `Compositor` `interface`

Multi-pass compositor; callers retain encoder/queue ownership and acknowledge submission.

```ts
interface Compositor
```

源码定位: [`src/packages/gpu/src/l2/compositor.ts#L82`](../../src/packages/gpu/src/l2/compositor.ts#L82)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `compose` | `method` | `compose(encoder: GPUCommandEncoder, inputs: readonly CompositorInput[], outputTexture: GPUTexture): CompositorSubmission` | Select nearest geometry, or highest-priority background if all depths are clear. |
| `composeWithOIT` | `method` | `composeWithOIT(encoder: GPUCommandEncoder, opaqueInputs: readonly CompositorInput[], transparentInputs: readonly CompositorInput[], outputTexture: GPUTexture): CompositorSubmission` | Weighted blended OIT with opaque occlusion; each group permits zero to eight inputs. |
| `updateConfiguration` | `method` | `updateConfiguration(inputs: readonly CompositorInput[]): void` | Validate metadata and update hints atomically without GPU allocation. |
| `canSkipComposition` | `property` | `readonly canSkipComposition: boolean` | True for no work or one opaque premultiplied input that can be reused directly. |
| `oitMethod` | `property` | `readonly oitMethod: 'weighted-blended' \| 'none'` | Actual algorithm; no unimplemented depth-peeling mode is advertised. |
| `depthUnificationShader` | `property` | `readonly depthUnificationShader: string` | Finite reverse-depth reconstruction source without entry points. |
| `pendingSubmissionCount` | `property` | `readonly pendingSubmissionCount: number` | Encodings awaiting caller submission or queue completion. |
| `destroy` | `method` | `destroy(): void` | Release owned resources. Unsubmitted encoders must be discarded; repeated calls are safe. |

### `CompositorInput` `interface`

All passes must express distance in the same camera view and world units.

```ts
interface CompositorInput
```

源码定位: [`src/packages/gpu/src/l2/compositor.ts#L31`](../../src/packages/gpu/src/l2/compositor.ts#L31)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `colorTexture` | `property` | `readonly colorTexture: GPUTexture` | Single-sampled RGBA color. |
| `depthTexture` | `property` | `readonly depthTexture: GPUTexture` | Single-sampled floating depth, optionally combined with stencil; exactly zero for background. |
| `projection` | `property` | `readonly projection: string` | Logical label, never used to guess a depth encoding. |
| `priority` | `property` | `readonly priority: number` | Opaque selection/coincident overlays prefer larger priorities; transparent layers otherwise blend. |
| `hasTransparentContent` | `property` | `readonly hasTransparentContent: boolean` | Configuration hint; composeWithOIT's explicit groups determine rendering. |
| `depthSpace` | `property` | `readonly depthSpace: 'reversed-z'` | Ordinary/logarithmic inputs are rejected, including from JavaScript. |
| `depthProjection` | `property` | `readonly depthProjection?: 'perspective' \| 'orthographic'` | Defaults to perspective for existing callers. Orthographic inputs must declare it. |
| `nearPlane` | `property` | `readonly nearPlane?: number` | Actual near; supply with farPlane, otherwise use DepthManager's snapshot. |
| `farPlane` | `property` | `readonly farPlane?: number` | Actual finite far in the shared view units. |
| `alphaMode` | `property` | `readonly alphaMode?: 'premultiplied' \| 'straight'` | Default premultiplied. Output is always premultiplied linear RGBA. |

### `CompositorServices` `interface`

Original three-argument factory remains available using private L1 services.

```ts
interface CompositorServices
```

源码定位: [`src/packages/gpu/src/l2/compositor.ts#L54`](../../src/packages/gpu/src/l2/compositor.ts#L54)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `bufferPool` | `property` | `readonly bufferPool: BufferPool` | L1 allocation owner. |
| `textureManager` | `property` | `readonly textureManager: TextureManager` | L1 attachment owner. |
| `uploader` | `property` | `readonly uploader: GPUUploader` | L1 upload service. |
| `shaderAssembler` | `property` | `readonly shaderAssembler: ShaderAssembler` | L2 modular fullscreen assembly. |

### `CompositorSubmission` `interface`

Encoded resources stay immutable until actual submission completion or explicit discard.

```ts
interface CompositorSubmission
```

源码定位: [`src/packages/gpu/src/l2/compositor.ts#L65`](../../src/packages/gpu/src/l2/compositor.ts#L65)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `submitted` | `method` | `submitted(): Promise<void>` | Call AFTER queue.submit; repeated calls return the same completion promise. |
| `discard` | `method` | `discard(): void` | Recycle an unsubmitted encoding whose command encoder/buffer will be discarded. |

### `ComputedUniformLayout` `interface`

已计算的字节布局与 WGSL 片段，供 BindGroup / CPU 写入共用。

```ts
interface ComputedUniformLayout
```

源码定位: [`src/packages/gpu/src/l2/uniform-layout.ts#L41`](../../src/packages/gpu/src/l2/uniform-layout.ts#L41)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `fields` | `property` | `readonly fields: readonly UniformField[]` | 有序字段列表（与 struct 声明顺序一致） |
| `offsets` | `property` | `readonly offsets: ReadonlyMap<string, number>` | 字段名 → 字节偏移（自 buffer 起点） |
| `totalSize` | `property` | `readonly totalSize: number` | 含尾部 padding 的总字节数（满足 struct 对齐） |
| `wgslStructCode` | `property` | `readonly wgslStructCode: string` | 生成的 WGSL struct 源码（不含 group/binding） |
| `wgslBindingCode` | `property` | `readonly wgslBindingCode: string` | 生成的 `@group` / `@binding` / `var<uniform>` 声明 |

### `ComputePassManager` `interface`

ComputePassManager：构建内置任务与编码顺序。

```ts
interface ComputePassManager
```

源码定位: [`src/packages/gpu/src/l2/compute-pass.ts#L104`](../../src/packages/gpu/src/l2/compute-pass.ts#L104)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `createFrustumCullTask` | `method` | `createFrustumCullTask(options: { readonly objectBoundsBuffer: BufferHandle; readonly objectCount: number; readonly frustumPlanesBuffer: BufferHandle; readonly outputVisibilityBuffer: BufferHandle; }): ComputeTaskDescriptor` | 创建视锥剔除任务：AABB storage、六平面 storage、可见性 u32 输出。 |
| `createDepthSortTask` | `method` | `createDepthSortTask(options: { readonly keyBuffer: BufferHandle; readonly valueBuffer: BufferHandle; readonly count: number; }): ComputeTaskDescriptor` | 创建深度排序占位任务：depth key 与 values（通常为索引）成对。 |
| `createLabelCollisionTask` | `method` | `createLabelCollisionTask(options: { readonly labelBoxBuffer: BufferHandle; readonly labelCount: number; readonly viewportWidth: number; readonly viewportHeight: number; readonly outputVisibilityBuffer: BufferHandle; }): ComputeTaskDescriptor` | 创建标注碰撞任务：像素空间 AABB，输出每标注是否可见。 |
| `createPointClusterTask` | `method` | `createPointClusterTask(options: { readonly positionBuffer: BufferHandle; readonly pointCount: number; readonly cellSize: number; readonly outputClusterBuffer: BufferHandle; }): ComputeTaskDescriptor` | 创建点聚类（空间哈希）任务。 |
| `createCustomTask` | `method` | `createCustomTask(descriptor: ComputeTaskDescriptor): ComputeTaskDescriptor` | 透传自定义任务（做浅拷贝校验）。 |
| `encodeAll` | `method` | `encodeAll(encoder: GPUCommandEncoder, tasks: ComputeTaskDescriptor[]): void` | 按依赖拓扑排序后，依次 beginComputePass → setPipeline → setBindGroup → dispatch。 |
| `builtinShaders` | `property` | `readonly builtinShaders: { readonly frustumCull: string; readonly radixSort: string; readonly labelCollision: string; readonly spatialHash: string; readonly terrainTessellation: string; }` | 内置 WGSL 源码字符串（可在外部自定义管线中复用）。 |

### `ComputeTaskDescriptor` `interface`

单次计算任务描述：管线、BindGroup、三维 workgroup 网格与可选依赖。

常规路径：encodeAll 在 beginComputePass 后自动执行
  setPipeline(pipeline) → setBindGroup(0..) → dispatchWorkgroups(workgroupCount)

需要多 pass（如 Bitonic Sort 的 O(log²N) 个 dispatch）时，可提供
`executeOverride` 回调自行在 compute pass encoder 上编码任意序列。
回调返回后 encodeAll 会调用 pass.end()。

```ts
interface ComputeTaskDescriptor
```

源码定位: [`src/packages/gpu/src/l2/compute-pass.ts#L72`](../../src/packages/gpu/src/l2/compute-pass.ts#L72)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 任务唯一 id，用于依赖边与调试。 |
| `type` | `property` | `readonly type: BuiltinComputeTask \| 'custom'` | 内置类型或 `custom`。 |
| `pipeline` | `property` | `readonly pipeline: GPUComputePipeline` | 已创建的计算管线（入口 `cs_main`）。 |
| `bindGroups` | `property` | `readonly bindGroups: GPUBindGroup[]` | 与 `@group(i)` 对齐的 BindGroup 数组。 |
| `workgroupCount` | `property` | `readonly workgroupCount: [x: number, y: number, z: number]` | dispatchWorkgroups(x,y,z)。 |
| `dependencies` | `property` | `readonly dependencies?: string[]` | 必须先完成的其它任务 id（拓扑边：依赖 -> 本任务）。 |
| `executeOverride` | `property` | `readonly executeOverride?: (pass: GPUComputePassEncoder) => void` | 可选自定义编码回调：完全接管"setPipeline / setBindGroup / dispatch"序列。 若提供，encodeAll 将忽略 pipeline / bindGroups / workgroupCount，仅调用此 函数（在 beginComputePass 和 pass.end 之间）。  典型用法：Bitonic Sort / 多 pass 卷积 / 需要循环 dispatch 的算法。 |

### `CSMApplyEffect` `interface`

```ts
interface CSMApplyEffect
```

源码定位: [`src/packages/gpu/src/l2/post-effects.ts#L58`](../../src/packages/gpu/src/l2/post-effects.ts#L58)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `updateUniforms` | `method` | `updateUniforms(u: CSMApplyUniforms): void` | Validate and upload one complete set of camera and light uniforms. |
| `execute` | `method` | `execute(encoder: GPUCommandEncoder, inputs: CSMApplyExecuteInputs): void` | Encode visibility after the scene and caster passes have written their attachments. |
| `destroy` | `method` | `destroy(): void` | Release the managed uniform allocation once. |

### `CSMApplyExecuteInputs` `interface`

```ts
interface CSMApplyExecuteInputs
```

源码定位: [`src/packages/gpu/src/l2/post-effects.ts#L47`](../../src/packages/gpu/src/l2/post-effects.ts#L47)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `depthView` | `property` | `depthView: GPUTextureView` | Submitted scene depth attachment, at the output's physical size. |
| `shadowMapArrayView` | `property` | `shadowMapArrayView: GPUTextureView` | 4 级 shadow map 的 texture_depth_2d_array view |
| `outputView` | `property` | `outputView: GPUTextureView` | Visibility render attachment. |
| `outputFormat` | `property` | `outputFormat: GPUTextureFormat` | Render target format, matching outputView. |

### `CSMApplyResources` `interface`

Shared services for a CSM pass; omitted services are owned by the pass.

```ts
interface CSMApplyResources
```

源码定位: [`src/packages/gpu/src/l2/post-effects.ts#L68`](../../src/packages/gpu/src/l2/post-effects.ts#L68)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `bufferPool` | `property` | `readonly bufferPool?: BufferPool` | L1 uniform allocation and accounting. |
| `shaderAssembler` | `property` | `readonly shaderAssembler?: ShaderAssembler` | L2 fullscreen shader template assembly. |

### `CSMApplyUniforms` `interface`

```ts
interface CSMApplyUniforms
```

源码定位: [`src/packages/gpu/src/l2/post-effects.ts#L21`](../../src/packages/gpu/src/l2/post-effects.ts#L21)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `invViewProj` | `property` | `invViewProj: Float32Array` | 相机逆视图投影矩阵（Float32Array length 16） |
| `lightVP` | `property` | `lightVP: Float32Array` | 4 级光空间 VP（Float32Array length 64） |
| `cascadeSplits` | `property` | `cascadeSplits: [number, number, number, number]` | 4 级末端的视空间分割距离（米） |
| `depthBias` | `property` | `depthBias: number` | 深度偏差（典型 0.0005） |
| `normalBias` | `property` | `normalBias: number` | 法线偏差（典型 0.01） |
| `pcfRadius` | `property` | `pcfRadius: number` | PCF 半径（texels） |
| `near` | `property` | `near: number` | 相机 near 平面（米）。用于 shader 里把 NDC 深度反算为视空间 z。 必须为有限反向投影的实际近距离，不能交换 near/far。 |
| `far` | `property` | `far: number` | 相机 far 平面（米）。 |
| `numCascades` | `property` | `numCascades?: 1 \| 2 \| 3 \| 4` | Active cascade count, defaults to four; must match the supplied shadow array. |
| `orthographic` | `property` | `orthographic?: boolean` | True for a reversed orthographic camera, false for perspective. |

### `CSMCascades` `interface`

Cascade output storage; may be reused when calling computeCSMCascades.

```ts
interface CSMCascades
```

源码定位: [`src/packages/gpu/src/l2/csm-cascades.ts#L15`](../../src/packages/gpu/src/l2/csm-cascades.ts#L15)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `splits` | `property` | `readonly splits: Float64Array` | End distance of every cascade. |
| `lightViewProj` | `property` | `readonly lightViewProj: Float64Array` | Packed column-major light matrices, 16 elements per cascade. |

### `CSMParams` `interface`

Directional shadow split and projection parameters, in the camera's coordinate space.

```ts
interface CSMParams extends CascadeProjection
```

源码定位: [`src/packages/gpu/src/l2/csm-cascades.ts#L6`](../../src/packages/gpu/src/l2/csm-cascades.ts#L6)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `numCascades` | `property` | `readonly numCascades: number` | Integer cascade count, 1 through 4. |
| `shadowDistance` | `property` | `readonly shadowDistance: number` | Effective shadow cutoff in metres, bounded by the camera far plane. |
| `lambda` | `property` | `readonly lambda: number` | Logarithmic split weight in [0,1]; zero is uniform, one logarithmic. |

### `DepthConfig` `interface`

Immutable finite Reversed-Z configuration.

```ts
interface DepthConfig
```

源码定位: [`src/packages/gpu/src/l2/depth-manager.ts#L19`](../../src/packages/gpu/src/l2/depth-manager.ts#L19)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `useReversedZ` | `property` | `readonly useReversedZ: true` | Mandatory: near maps to one and far to zero. |
| `useLogarithmicDepth` | `property` | `readonly useLogarithmicDepth: false` |  |
| `nearPlane` | `property` | `readonly nearPlane: number` | Positive near distance in the same units as the camera. |
| `farPlane` | `property` | `readonly farPlane: number` | Finite far distance greater than nearPlane. |
| `depthFormat` | `property` | `readonly depthFormat: typeof SCENE_DEPTH_FORMAT` | Scene attachment format, always depth32float. |

### `DepthManager` `interface`

Finite reversed depth policy, shader helpers and managed attachment ownership.

```ts
interface DepthManager
```

源码定位: [`src/packages/gpu/src/l2/depth-manager.ts#L33`](../../src/packages/gpu/src/l2/depth-manager.ts#L33)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `config` | `property` | `readonly config: DepthConfig` | Frozen snapshot, replaced only after a valid clip-distance change. |
| `depthCompare` | `property` | `readonly depthCompare: typeof REVERSED_DEPTH_COMPARE` | Strict opaque comparison; equal-depth overlays explicitly choose their own policy. |
| `clearDepthValue` | `property` | `readonly clearDepthValue: typeof REVERSED_DEPTH_CLEAR` | Background clear value. |
| `logDepthVertexCode` | `property` | `readonly logDepthVertexCode: string` |  |
| `logDepthFragmentCode` | `property` | `readonly logDepthFragmentCode: string` |  |
| `linearizeDepthCode` | `property` | `readonly linearizeDepthCode: string` | Finite perspective/orthographic distance and geometry-presence helpers for ShaderAssembler. |
| `createDepthTexture` | `method` | `createDepthTexture(width: number, height: number): TextureHandle` | Allocate a managed scene depth attachment using this manager's fixed sample count. |
| `releaseDepthTexture` | `method` | `releaseDepthTexture(handle: TextureHandle): void` | Release one owned attachment; repeated release and foreign handles are harmless. |
| `updateClipPlanes` | `method` | `updateClipPlanes(near: number, far: number): void` | Atomically replace the clips. Invalid input leaves the previous snapshot intact. |
| `destroy` | `method` | `destroy(): void` | Release all owned attachments; an injected shared L1 manager remains usable. |

### `DeviceManager` `interface`

WebGPU 设备管理器接口。
封装 Adapter/Device 的完整生命周期管理。

```ts
interface DeviceManager
```

源码定位: [`src/packages/gpu/src/l1/device.ts#L137`](../../src/packages/gpu/src/l1/device.ts#L137)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `initialize` | `method` | `initialize(config?: { powerPreference?: GPUPowerPreference }): Promise<void>` | 初始化 WebGPU adapter 和 device。 必须在使用 device/queue 之前调用，且只能成功初始化一次 （重复调用会先销毁旧资源再重新初始化）。 |
| `device` | `property` | `readonly device: GPUDevice` | 当前 GPUDevice 实例。未初始化时访问会抛出错误。 |
| `queue` | `property` | `readonly queue: GPUQueue` | 当前 GPUQueue 实例。未初始化时访问会抛出错误。 |
| `capabilities` | `property` | `readonly capabilities: GPUCapabilities` | 硬件能力描述。未初始化时访问会抛出错误。 |
| `isInitialized` | `property` | `readonly isInitialized: boolean` | 是否已成功初始化。 |
| `onDeviceLost` | `method` | `onDeviceLost(callback: (reason: string) => void): () => void` | 注册设备丢失回调。 支持多个回调，按注册顺序调用。 |
| `recreateDevice` | `method` | `recreateDevice(): Promise<void>` | 重新创建 device（设备丢失后恢复）。 销毁旧 device，重新走完整初始化流程。 调用方需在此之后重建所有 GPU 资源。 |
| `needsWorkaround` | `method` | `needsWorkaround(id: string): boolean` | 查询是否需要特定 workaround。 |
| `destroy` | `method` | `destroy(): void` | 销毁设备管理器，释放所有资源。 调用后不可再使用任何属性或方法。 |

**示例**:

```ts
const dm = createDeviceManager();
await dm.initialize({ powerPreference: 'high-performance' });
const device = dm.device;
const queue = dm.queue;
dm.onDeviceLost((reason) => console.error('GPU lost:', reason));
```

### `EDLEffect` `interface` `@experimental`

EDL encoder; callers acknowledge queue submission or discard.

```ts
interface EDLEffect extends ScreenSpaceEffectLifecycle
```

源码定位: [`src/packages/gpu/src/l2/edl-effect.ts#L21`](../../src/packages/gpu/src/l2/edl-effect.ts#L21)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `updateUniforms` | `method` | `updateUniforms(uniforms: EDLUniforms): void` | Validate and save one CPU snapshot without mutating any encoded GPU work. |
| `execute` | `method` | `execute(encoder: GPUCommandEncoder, inputs: EDLExecuteInputs): PostEffectSubmission` | Encode using the latest accepted snapshot. |

### `EDLExecuteInputs` `interface` `@experimental`

Actual textures allow extent, usage and alias validation.

```ts
interface EDLExecuteInputs
```

源码定位: [`src/packages/gpu/src/l2/edl-effect.ts#L15`](../../src/packages/gpu/src/l2/edl-effect.ts#L15)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `colorTexture` | `property` | `colorTexture: GPUTexture` | Linear premultiplied scene color; sRGB texture formats decode on load. |
| `depthTexture` | `property` | `depthTexture: GPUTexture` | Same-frame finite reversed depth32float, clear=0. |
| `outputTexture` | `property` | `outputTexture: GPUTexture` | Distinct single-sample color target. |

### `EDLUniforms` `interface` `@experimental`

Frame-specific EDL settings; update atomically before execute.

```ts
interface EDLUniforms extends ScreenSpaceDepthParameters
```

源码定位: [`src/packages/gpu/src/l2/edl-effect.ts#L8`](../../src/packages/gpu/src/l2/edl-effect.ts#L8)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `screenSize` | `property` | `screenSize: [number, number]` | Physical output dimensions, matching color and depth. |
| `strength` | `property` | `strength: number` | Nonnegative response strength; legacy 300x scale is retained. |
| `radius` | `property` | `radius: number` | Ring radius in physical pixels, nonnegative. |
| `opacity` | `property` | `opacity: number` | Overall opacity in [0,1], applied to premultiplied RGBA. |

### `EncodeCascadesOptions` `interface`

每帧编码参数。

```ts
interface EncodeCascadesOptions
```

源码定位: [`src/packages/gpu/src/l2/shadow-map-pass.ts#L52`](../../src/packages/gpu/src/l2/shadow-map-pass.ts#L52)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `cascadeVPs` | `property` | `readonly cascadeVPs: Float32Array` | 各级列主序光空间 VP 矩阵（Float32Array length = 16 * numCascades） |
| `casters` | `property` | `readonly casters: readonly ShadowCaster[]` | 参与阴影投射的图层列表 |
| `camera` | `property` | `readonly camera: CameraState` | 当前相机状态 |

### `FogConfig` `interface` `@experimental`

Distance fog configuration; colors are CSS sRGB, distances are normalized positive view distances.

```ts
interface FogConfig
```

源码定位: [`src/packages/gpu/src/l2/fog-config.ts#L9`](../../src/packages/gpu/src/l2/fog-config.ts#L9)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `enabled` | `property` | `enabled: boolean` | Whether geometry receives fog; background is always preserved. |
| `fogColor` | `property` | `fogColor: string` | CSS hexadecimal RGB/RGBA, converted to linear RGB for the shader. |
| `fogStart` | `property` | `fogStart: number` | Start at (viewDistance-near)/(far-near), in [0, fogEnd). |
| `fogEnd` | `property` | `fogEnd: number` | End at (viewDistance-near)/(far-near), in (fogStart, 1]. |
| `fogType` | `property` | `fogType: 'linear' \| 'exponential' \| 'exponential-squared'` | Attenuation curve. |
| `fogDensity` | `property` | `fogDensity: number` | Nonnegative finite density before zoom scaling, representable as f32. |

### `FogDepthParameters` `interface` `@experimental`

Camera metadata of the frame that produced the sampled depth; no default projection is inferred.

```ts
interface FogDepthParameters
```

源码定位: [`src/packages/gpu/src/l2/fog-config.ts#L25`](../../src/packages/gpu/src/l2/fog-config.ts#L25)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `nearPlane` | `property` | `nearPlane: number` | Positive finite near distance, in the camera's view-space units. |
| `farPlane` | `property` | `farPlane: number` | Finite far distance greater than near, in the same units. |
| `depthProjection` | `property` | `depthProjection: 'perspective' \| 'orthographic'` | Actual projection used to write the depth32float attachment. |

### `FogManager` `interface` `@experimental`

Public fog configuration service; frame-loop callers reuse output/storage.

```ts
interface FogManager
```

源码定位: [`src/packages/gpu/src/l2/fog-config.ts#L64`](../../src/packages/gpu/src/l2/fog-config.ts#L64)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `setConfig` | `method` | `setConfig(config: Partial<FogConfig>): void` | Atomically validate and merge a partial configuration; reject invalid/unknown fields. |
| `getConfig` | `method` | `getConfig(): FogConfig` | Return a detached configuration snapshot. |
| `computeUniforms` | `method` | `computeUniforms(zoom: number, depth: FogDepthParameters, out?: FogUniforms): FogUniforms` | Compute the frame's uniforms. |
| `writeUniforms` | `method` | `writeUniforms(target: DataView, zoom: number, depth: FogDepthParameters): DataView` | Pack all f32/u32 fields, without frame allocations. |
| `applyToCanvas2D` | `method` | `applyToCanvas2D(ctx: CanvasRenderingContext2D, width: number, height: number, horizonY: number, pitch: number): void` |  |
| `getWGSLSource` | `method` | `getWGSLSource(): string` | Return the complete fog/depth helper module for ShaderAssembler. |
| `shouldSync` | `method` | `shouldSync(skyConfig: SkyConfig): boolean` | Compare actual RGBA values against the sky configuration. |

### `FogUniforms` `interface` `@experimental`

CPU snapshot corresponding to the 48-byte WGSL FogUniforms layout.

```ts
interface FogUniforms
```

源码定位: [`src/packages/gpu/src/l2/fog-config.ts#L35`](../../src/packages/gpu/src/l2/fog-config.ts#L35)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `fogColor` | `property` | `fogColor: [number, number, number, number]` | Linear RGB and unassociated fog opacity, each in [0,1]. |
| `fogStart` | `property` | `fogStart: number` | Normalized view-distance start. |
| `fogEnd` | `property` | `fogEnd: number` | Normalized view-distance end. |
| `fogDensity` | `property` | `fogDensity: number` | Density multiplied by clamp(1-(zoom-5)/10, 0.1, 1). |
| `fogType` | `property` | `fogType: 0 \| 1 \| 2` | 0=linear, 1=exponential, 2=exponential-squared; packed as u32. |
| `nearPlane` | `property` | `nearPlane: number` | Validated f32 near distance. |
| `farPlane` | `property` | `farPlane: number` | Validated f32 far distance. |
| `depthProjection` | `property` | `depthProjection: 0 \| 1` | 0=perspective, 1=orthographic; packed as u32. |
| `enabled` | `property` | `enabled: 0 \| 1` | 0=disabled, 1=enabled; packed as u32. |

### `FrameGraphBuilder` `interface`

声明式 FrameGraph 构建器。

```ts
interface FrameGraphBuilder
```

源码定位: [`src/packages/gpu/src/l2/frame-graph-builder.ts#L189`](../../src/packages/gpu/src/l2/frame-graph-builder.ts#L189)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `begin` | `method` | `begin(surface: SurfaceConfig, camera: CameraState): void` | 开始新一帧：重置内部计数并清空 RenderGraph。 |
| `addFrustumCullPass` | `method` | `addFrustumCullPass(options: { inputBuffers: BufferHandle[]; frustum: Mat4f }): string` | 添加视锥剔除计算 Pass（占位实现：调试标记 + 资源校验钩子）。 |
| `addDepthSortPass` | `method` | `addDepthSortPass(options: { inputBuffer: BufferHandle; cameraPosition: Vec3f }): string` | 添加深度排序计算 Pass（占位实现：调试标记）。 |
| `addLabelCollisionPass` | `method` | `addLabelCollisionPass(options: { labelBoxes: BufferHandle; labelCount: number; viewport: Viewport }): string` | 添加标注碰撞计算 Pass（占位实现：调试标记）。 |
| `addCustomComputePass` | `method` | `addCustomComputePass(pass: { id: string; pipeline: GPUComputePipeline; bindGroups: GPUBindGroup[]; workgroupCount: [number, number, number]; dependencies?: string[]; }): string` | 添加自定义计算 Pass（直接派发 workgroups）。 |
| `addSceneRenderPass` | `method` | `addSceneRenderPass(options: { id: string; projection: string; layers: Layer[]; clearColor?: [number, number, number, number]; dependencies?: string[]; }): string` | 添加场景渲染 Pass（MRT：颜色 + 深度）。 |
| `addPostProcessPass` | `method` | `addPostProcessPass(pass: { id: string; factory: PostProcessPassFactory; inputPassId: string }): string` | 添加后处理 Pass（读写纹理由工厂闭包完成）。 |
| `addScreenPass` | `method` | `addScreenPass(options: { layers: Layer[] }): string` | 添加呈现至 swapchain 的 Pass。 |
| `addPickingPass` | `method` | `addPickingPass(options: { layers: Layer[]; pixelX?: number; pixelY?: number }): string` | 添加拾取 Pass（离屏颜色附件 + 深度）。 |
| `addShadowMapPass` | `method` | `addShadowMapPass(options: { id: string; shadowMapArray: ShadowMapArray; cascadeVPs: Float32Array; casters: readonly ShadowCaster[]; dependencies?: string[]; }): string` | 添加 CSM 阴影贴图渲染 Pass：为 N 级级联分别渲染 caster 图层到 同一个 `texture_depth_2d_array`。Pass 执行后整个数组纹理可供 下游的 `addCSMApplyPass` 作为输入。 |
| `addSSAOPass` | `method` | `addSSAOPass(options: { id: string; effect: SSAOEffect; depthTextureName: string; normalTextureName: string; noiseTexture: GPUTexture; outputFormat?: GPUTextureFormat; dependencies?: string[]; updateUniforms: () => SSAOUniforms; }): string` | 添加 SSAO 后处理 Pass。每帧重建 bind group；uniform 在 `updateUniforms` 回调里验证快照。添加前先 await effect.warmup(outputFormat)。 |
| `addEDLPass` | `method` | `addEDLPass(options: { id: string; effect: EDLEffect; inputPassId: string; outputFormat?: GPUTextureFormat; dependencies?: string[]; updateUniforms: () => EDLUniforms; }): string` | 添加 Eye-Dome Lighting 后处理 Pass；添加前先 await effect.warmup(outputFormat)。 |
| `addCSMApplyPass` | `method` | `addCSMApplyPass(options: { id: string; effect: CSMApplyEffect; shadowMapArray: ShadowMapArray; sceneDepthPassId: string; shadowPassId: string; outputFormat?: GPUTextureFormat; dependencies?: string[]; updateUniforms: () => CSMApplyUniforms; }): string` | 添加 CSM 应用 Pass：输入场景深度 + shadow map array，输出可见度纹理。 |
| `build` | `method` | `build(): CompiledRenderGraph` | 编译为可执行对象（内部 bindFrame → compile）。 |
| `tryReuse` | `method` | `tryReuse(): CompiledRenderGraph \| null` | 若本帧 `begin()` 判定与上一成功 `build()` 时相机与表面哈希一致，则返回缓存的 {@link CompiledRenderGraph}，跳过图构建与 `compile()`。 调用后本帧不应再调用任何 `add*` 或 `build()`（除非再次 `begin()`）。 |
| `getFrameGraphReuseStats` | `method` | `getFrameGraphReuseStats(): { readonly reuseCount: number; readonly rebuildCount: number }` | 读取 FrameGraph 复用统计（调试 / 性能分析）。 |

### `FrameProjection` `interface`

Mutable camera metadata consumed synchronously by the compositor.

```ts
interface FrameProjection
```

源码定位: [`src/packages/gpu/src/l2/unified-frame.ts#L20`](../../src/packages/gpu/src/l2/unified-frame.ts#L20)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `near` | `property` | `near: number` | Finite near clip in metres. |
| `far` | `property` | `far: number` | Finite far clip in metres. |
| `orthographic` | `property` | `orthographic: boolean` | True at the orthographic endpoint. |

### `GlobeAtmosphereLUTs` `interface`

Complete table set; its L3 allocation scope owns all handles.

```ts
interface GlobeAtmosphereLUTs
```

源码定位: [`src/packages/gpu/src/l2/atmosphere-luts.ts#L15`](../../src/packages/gpu/src/l2/atmosphere-luts.ts#L15)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `textures` | `property` | `readonly textures: Readonly<Record<AtmosphereLUTName,TextureHandle>>` | Six compatible, fully submitted lookup textures. |
| `parameters` | `property` | `readonly parameters: GlobeAtmosphereParameters` | SI parameters from which this set was generated. |
| `uniforms` | `property` | `readonly uniforms: BufferHandle` | Immutable physical GPU block, also used for runtime queries. |
| `sampler` | `property` | `readonly sampler: GPUSampler` | Linear clamp-to-edge filtering without mipmaps. |

### `GlobeFrameAtmosphere` `interface`

Built-in physical lighting stage, preceding and independent of the user EP5 budget gate.

```ts
interface GlobeFrameAtmosphere
```

源码定位: [`src/packages/gpu/src/l2/globe-frame-renderer.ts#L34`](../../src/packages/gpu/src/l2/globe-frame-renderer.ts#L34)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | Unique physical pass identity. |
| `debugLuts` | `property` | `readonly debugLuts: GlobeAtmosphereLUTDebugViews` | Ready physical-atmosphere LUT views, borrowed by downstream debug passes. |
| `execute` | `method` | `execute(encoder: GPUCommandEncoder, frame: GlobeEffectsFrameContext, albedo: GPUTextureView, output: GPUTextureView): void` | Transform celestial background and scene albedo into a complete HDR atmosphere. |

### `GlobeFrameDrawCallbacks` `interface`

Stable callbacks compose existing geometry/background owners into one graph.

```ts
interface GlobeFrameDrawCallbacks
```

源码定位: [`src/packages/gpu/src/l2/globe-frame-renderer.ts#L42`](../../src/packages/gpu/src/l2/globe-frame-renderer.ts#L42)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `shadow` | `method` | `shadow?(encoder: GPUCommandEncoder): void` | Encode external shadow attachments before the G-buffer consumes scene geometry. |
| `geometry` | `method` | `geometry(pass: GPURenderPassEncoder): void` | Encode tiles and polar geometry into the active MRT pass. |
| `sky` | `method` | `sky(pass: GPURenderPassEncoder): void` | Encode the optional sky before opaque/coverage lighting. |
| `overlay` | `method` | `overlay?(pass: GPURenderPassEncoder): void` | Encode unjittered screen markers after display conversion on the same color attachment. |
| `atmosphere` | `method` | `atmosphere?(pass: GPURenderPassEncoder): void` | Optional legacy environment callback; production physical atmosphere owns its separate pass. |

### `GlobeFramePostProcess` `interface`

Encoder contract accepted structurally from EP5 without importing the extension layer.

```ts
interface GlobeFramePostProcess
```

源码定位: [`src/packages/gpu/src/l2/globe-frame-renderer.ts#L27`](../../src/packages/gpu/src/l2/globe-frame-renderer.ts#L27)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | Unique pass id. |
| `execute` | `method` | `execute(encoder: GPUCommandEncoder, color: GPUTextureView, depth: GPUTextureView, output: GPUTextureView, frame?: GlobeEffectsFrameContext, trackSubmission?: (submission: PostEffectSubmission) => void): void` | Encode one complete HDR transform; failures discard the entire frame. |

### `GlobeFrameTargets` `interface`

Borrowed G-buffer/HDR views; consumers must never release these handles.

```ts
interface GlobeFrameTargets
```

源码定位: [`src/packages/gpu/src/l2/globe-frame-renderer.ts#L18`](../../src/packages/gpu/src/l2/globe-frame-renderer.ts#L18)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `albedo` | `property` | `readonly albedo: TextureHandle` | Linear albedo and coverage. |
| `normal` | `property` | `readonly normal: TextureHandle` | ECEF unit normal; alpha marks usable previous projection. |
| `velocity` | `property` | `readonly velocity: TextureHandle` | Previous unjittered UV minus current unjittered UV. |
| `depth` | `property` | `readonly depth: TextureHandle` | Finite reversed geometry depth, clear zero. |
| `hdr` | `property` | `readonly hdr: TextureHandle` | Linear HDR scene, before final display encoding. |
| `hdrB` | `property` | `readonly hdrB?: TextureHandle` | HDR ping-pong target allocated only while a postprocess pass consumes it. |

### `GPUCapabilities` `interface`

GPU 硬件能力描述。
在 initialize 时从 GPUAdapter/GPUDevice 提取并冻结。
上层模块根据此信息选择渲染路径（如禁用 timestamp query、降低纹理尺寸）。

```ts
interface GPUCapabilities
```

源码定位: [`src/packages/gpu/src/l1/device.ts#L29`](../../src/packages/gpu/src/l1/device.ts#L29)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `maxTextureSize` | `property` | `readonly maxTextureSize: number` | 2D 纹理的最大宽/高像素数。 对应 GPUDevice.limits.maxTextureDimension2D。 典型值 8192（移动端）或 16384（桌面端）。 |
| `maxBufferSize` | `property` | `readonly maxBufferSize: number` | 单个 GPUBuffer 的最大字节数。 对应 GPUDevice.limits.maxBufferSize。 超过此大小的数据需拆分为多个 Buffer。 |
| `maxStorageBufferBindingSize` | `property` | `readonly maxStorageBufferBindingSize: number` | 单个 storage buffer binding 的最大字节数。 对应 GPUDevice.limits.maxStorageBufferBindingSize。 影响 Compute Shader 可访问的最大数据量。 |
| `maxComputeWorkgroupsPerDimension` | `property` | `readonly maxComputeWorkgroupsPerDimension: number` | 每个维度的最大工作组数量。 对应 GPUDevice.limits.maxComputeWorkgroupsPerDimension。 影响 Compute Shader dispatch 的最大网格尺寸。 |
| `maxComputeInvocationsPerWorkgroup` | `property` | `readonly maxComputeInvocationsPerWorkgroup: number` | 单个工作组的最大调用次数。 对应 GPUDevice.limits.maxComputeInvocationsPerWorkgroup。 典型值 256（最小保证值）。 |
| `supportsFloat32Filterable` | `property` | `readonly supportsFloat32Filterable: boolean` | 是否支持 float32 纹理的线性过滤。 对应 'float32-filterable' feature。 不支持时需使用 nearest 采样或手动双线性插值。 |
| `supportsTimestampQuery` | `property` | `readonly supportsTimestampQuery: boolean` | 是否支持 GPU 时间戳查询。 对应 'timestamp-query' feature。 不支持时 RenderStats 回退到 CPU performance.now()。 |
| `supportsIndirectFirstInstance` | `property` | `readonly supportsIndirectFirstInstance: boolean` | 是否支持 indirect draw 的 firstInstance 参数。 对应 'indirect-first-instance' feature。 不支持时 IndirectDrawManager 需要回退到非 indirect 路径。 |
| `preferredCanvasFormat` | `property` | `readonly preferredCanvasFormat: GPUTextureFormat` | 首选 Canvas 纹理格式。 通过 navigator.gpu.getPreferredCanvasFormat() 获取。 通常为 'bgra8unorm'（Windows/macOS）或 'rgba8unorm'（Android/Linux）。 |
| `vendor` | `property` | `readonly vendor: string` | GPU 厂商名称。 从 GPUAdapterInfo.vendor 或 description 推断。 可能的值：'nvidia', 'amd', 'intel', 'apple', 'qualcomm', 'arm', 'unknown'。 |
| `architecture` | `property` | `readonly architecture: string` | GPU 架构名称。 从 GPUAdapterInfo.architecture 获取。 如 'ampere', 'rdna3', 'xe', 'apple gpu' 等。 未提供时为空字符串。 |
| `description` | `property` | `readonly description: string` | GPU 描述字符串。 从 GPUAdapterInfo.description 获取。 如 'NVIDIA GeForce RTX 4090'。 未提供时为空字符串。 |
| `isMobile` | `property` | `readonly isMobile: boolean` | 是否为移动端设备。 从 User-Agent 推断——包含 'Mobile', 'Android', 'iPhone' 等关键词时为 true。 移动端可能触发降质策略（降分辨率、减 Pass、激进 LOD）。 |

**示例**:

```ts
if (!caps.supportsTimestampQuery) {
  // 使用 CPU 计时而非 GPU timestamp
}
```

### `GPUMemoryTracker` `interface`

GPU 内存跟踪器接口。
负责跟踪所有 GPU 资源的生命周期，提供 LRU 淘汰和陈旧审计功能。
由 createGPUMemoryTracker 工厂函数创建。

```ts
interface GPUMemoryTracker
```

源码定位: [`src/packages/gpu/src/l1/memory-tracker.ts#L105`](../../src/packages/gpu/src/l1/memory-tracker.ts#L105)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `track` | `method` | `track(entry: Omit<GPUResourceEntry, 'lastUsedFrame' \| 'refCount'>): void` | 注册一个新的 GPU 资源进行跟踪。 |
| `untrack` | `method` | `untrack(id: string): void` | 移除一个 GPU 资源的跟踪记录。 调用后该资源从 entries 中删除，totalBytes 相应减少。 |
| `addRef` | `method` | `addRef(id: string): void` | 增加资源的引用计数（+1）。 |
| `releaseRef` | `method` | `releaseRef(id: string): void` | 减少资源的引用计数（-1），最低为 0。 |
| `markUsed` | `method` | `markUsed(id: string, frame: number): void` | 标记资源在指定帧号被使用过。 |
| `enforceBudget` | `method` | `enforceBudget(budget: number, currentFrame: number): string[]` | 在超出内存预算时淘汰 LRU 资源。 只淘汰 refCount === 0 的资源，按类型权重 × LRU 优先级排序。 |
| `audit` | `method` | `audit(currentFrame: number, staleThreshold: number): GPUResourceEntry[]` | 审计陈旧资源——返回超过指定帧数未被使用的资源列表。 |
| `totalBytes` | `property` | `readonly totalBytes: number` | 当前所有被跟踪资源的总字节数。 |
| `entryCount` | `property` | `readonly entryCount: number` | 当前被跟踪的资源总数。 |
| `entries` | `property` | `readonly entries: ReadonlyMap<string, GPUResourceEntry>` | 所有被跟踪资源条目的只读 Map 视图。 |

**示例**:

```ts
const tracker = createGPUMemoryTracker();
tracker.track({ id: 'buf-1', type: 'buffer', size: 1024, label: 'vertex' });
tracker.markUsed('buf-1', 42);
tracker.addRef('buf-1');          // refCount → 2
tracker.releaseRef('buf-1');      // refCount → 1
const stale = tracker.audit(100, 50); // 返回 50 帧未使用的资源
```

### `GPUResourceEntry` `interface`

GPU 资源条目。
描述一个被跟踪的 GPU 资源的元信息——不持有实际 GPU 对象引用。
MemoryBudget 和 ResourceManager 根据此信息做淘汰与审计决策。

```ts
interface GPUResourceEntry
```

源码定位: [`src/packages/gpu/src/l1/memory-tracker.ts#L28`](../../src/packages/gpu/src/l1/memory-tracker.ts#L28)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 资源唯一标识符，由调用方分配（如 "buffer-tile-12-3-5"）。 |
| `type` | `property` | `readonly type: GPUResourceType` | 资源类型。 影响 enforceBudget 的淘汰优先级： texture（最大）> buffer > pipeline > bindGroup（最小）。 |
| `size` | `property` | `readonly size: number` | 资源占用字节数。 Buffer 为 GPUBufferDescriptor.size； Texture 为 width × height × bytesPerPixel × mipLevels； Pipeline/BindGroup 为估算值（通常较小，可设 0）。 QuerySet 以查询结果的逻辑字节数估算；驱动内部查询堆的额外开销不可查询。 范围 [0, +∞)。 |
| `lastUsedFrame` | `property` | `readonly lastUsedFrame: number` | 资源最后被使用的帧编号。 由 markUsed 更新，帧号由 FrameScheduler 单调递增分配。 初始值为 0（表示从未被使用）。 |
| `label` | `property` | `readonly label?: string` | 可选的可读标签，用于调试（如 Chrome DevTools GPU 标签列）。 |
| `refCount` | `property` | `readonly refCount: number` | 引用计数。 创建时为 1，调用 addRef 加 1，releaseRef 减 1。 为 0 时资源可被 enforceBudget 淘汰。 范围 [0, +∞)。 |

### `GPUUploader` `interface`

GPU 数据上传器接口。
连接 L0 CPU 数据和 L1 GPU 资源的桥梁。

```ts
interface GPUUploader
```

源码定位: [`src/packages/gpu/src/l1/uploader.ts#L48`](../../src/packages/gpu/src/l1/uploader.ts#L48)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `uploadBuffer` | `method` | `uploadBuffer(data: ArrayBuffer \| ArrayBufferView, usage: GPUBufferUsageFlags, label?: string): BufferHandle` | 上传 TypedArray 到新的 GPU Buffer。 内部使用 queue.writeBuffer 进行数据传输。 |
| `updateBuffer` | `method` | `updateBuffer(handle: BufferHandle, data: ArrayBuffer \| ArrayBufferView, offset?: number): void` | 更新已有 Buffer 的指定偏移处的数据。 |
| `writeUniform` | `method` | `writeUniform(handle: BufferHandle, data: ArrayBufferView, offset?: number): void` | 直接写入 Uniform Buffer（每帧高频操作）。 使用 queue.writeBuffer 最快路径，不走 StagingRing。 |
| `uploadMat4` | `method` | `uploadMat4(mat: Mat4f, label?: string): BufferHandle` | 上传 Mat4f（4×4 矩阵，64 字节）到新的 Uniform Buffer。 |
| `updateMat4` | `method` | `updateMat4(handle: BufferHandle, mat: Mat4f, offset?: number): void` | 更新已有的 Mat4 Uniform Buffer。 |
| `uploadDoublePrecisionPositions` | `method` | `uploadDoublePrecisionPositions(positions: Float64Array, rtcCenter: { high: Float32Array; low: Float32Array }, label?: string): { highBuffer: BufferHandle; lowBuffer: BufferHandle }` | 上传 Float64 坐标并自动 Split-Double 拆分。 将每个 Float64 值拆分为 high + low 两个 Float32 值， 分别上传到两个 GPU Buffer。GPU 端用 high + low 重组还原精度。 |
| `uploadTexture` | `method` | `uploadTexture(source: ImageBitmap \| HTMLCanvasElement \| OffscreenCanvas \| ImageData, options?: { format?: GPUTextureFormat; mipLevelCount?: number; usage?: GPUTextureUsageFlags; label?: string; }): TextureHandle` | 从 ImageBitmap / HTMLCanvasElement 上传纹理。 |
| `uploadTextureFromBuffer` | `method` | `uploadTextureFromBuffer(data: ArrayBufferView, width: number, height: number, options?: { format?: GPUTextureFormat; bytesPerRow?: number; label?: string; }): TextureHandle` | 从 ArrayBufferView 上传纹理（如 heightmap float 数据）。 |
| `uploadTexture3DFromBuffer` | `method` | `uploadTexture3DFromBuffer(data: ArrayBufferView, width: number, height: number, depth: number, options?: { format?: GPUTextureFormat; label?: string; }): TextureHandle` | Upload tightly packed voxels into a managed 3D texture. |
| `generateMipmaps` | `method` | `generateMipmaps(texture: TextureHandle): void` | 为纹理生成 Mipmap。 WebGPU 不自动生成 mipmap——使用逐级 Blit 的 Render Pass 实现。 |
| `uploadFromTransferable` | `method` | `uploadFromTransferable(data: ArrayBuffer, usage: GPUBufferUsageFlags, label?: string): BufferHandle` | 从 Worker transferable ArrayBuffer 直接上传到 GPU。 避免额外拷贝：Worker → 主线程(transfer) → GPU。 |
| `readbackBuffer` | `method` | `readbackBuffer(handle: BufferHandle, offset?: number, size?: number): Promise<ArrayBuffer>` | 异步读取 GPU Buffer 数据（不阻塞渲染）。 内部使用 staging buffer + mapAsync。 |
| `readbackTexture` | `method` | `readbackTexture(texture: TextureHandle, x: number, y: number, width: number, height: number, signal?: AbortSignal): Promise<ArrayBuffer>` | 异步读取纹理像素数据。 |

**示例**:

```ts
const uploader = createGPUUploader(device, bufferPool, textureMgr);

// 上传顶点数据
const vb = uploader.uploadBuffer(vertices, GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST);

// 每帧更新相机矩阵（小数据走 queue.writeBuffer 最快路径）
uploader.writeUniform(cameraBuffer, vpMatrix);

// 上传双精度坐标（自动 Split-Double）
const { highBuffer, lowBuffer } = uploader.uploadDoublePrecisionPositions(
  positions64, rtcCenter
);
```

### `IndirectDrawManager` `interface`

Indirect Draw Buffer 管理器接口。

```ts
interface IndirectDrawManager
```

源码定位: [`src/packages/gpu/src/l1/indirect-draw.ts#L56`](../../src/packages/gpu/src/l1/indirect-draw.ts#L56)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `createIndirectBuffer` | `method` | `createIndirectBuffer(maxDrawCalls: number, indexed: boolean, label?: string): BufferHandle` | 创建 Indirect Draw Buffer。 Buffer 的用途同时包含 INDIRECT 和 STORAGE（供 Compute Shader 写入）。 |
| `createWriteBindGroupLayout` | `method` | `createWriteBindGroupLayout(): GPUBindGroupLayout` | 创建 BindGroupLayout，供 Compute Shader 写入 Indirect Buffer。 layout 包含一个 storage buffer binding（read-write）。 |
| `createWriteBindGroup` | `method` | `createWriteBindGroup(indirectBuffer: BufferHandle, layout: GPUBindGroupLayout, label?: string): GPUBindGroup` | 创建 BindGroup，将 Indirect Buffer 绑定为 storage buffer。 Compute Shader 通过此 BindGroup 写入 draw 参数。 |
| `encodeIndirectDraw` | `method` | `encodeIndirectDraw(encoder: GPURenderPassEncoder, pipeline: GPURenderPipeline, indirectBuffer: BufferHandle, drawIndex: number, indexed: boolean): void` | 编码一次间接绘制命令。 从 indirect buffer 的指定 drawIndex 位置读取绘制参数。 |
| `encodeMultiIndirectDraw` | `method` | `encodeMultiIndirectDraw(encoder: GPURenderPassEncoder, pipeline: GPURenderPipeline, indirectBuffer: BufferHandle, drawCount: number, indexed: boolean): void` | 编码多次间接绘制（批量 indirect draw）。 从 indirect buffer 连续读取 drawCount 个 draw 参数。 注意：multiDrawIndirect 是 WebGPU 扩展，不是所有浏览器都支持。 不支持时回退到循环调用单个 drawIndirect。 |
| `writeDrawParams` | `method` | `writeDrawParams(indirectBuffer: BufferHandle, drawIndex: number, params: IndirectDrawParams, indexed: boolean): void` | 使用 CPU 写入单个 draw call 的参数到 indirect buffer。 适用于不使用 Compute Shader 的简单场景。 |

**示例**:

```ts
const indirectMgr = createIndirectDrawManager(device, bufferPool);

// 创建支持 100 个 indexed draw call 的 indirect buffer
const ib = indirectMgr.createIndirectBuffer(100, true);

// 为 Compute Shader 创建写入 BindGroup（使 GPU 端可写入绘制参数）
const bgLayout = indirectMgr.createWriteBindGroupLayout();
const bg = indirectMgr.createWriteBindGroup(ib, bgLayout);

// 在渲染 pass 中编码间接绘制
indirectMgr.encodeIndirectDraw(renderPass, pipeline, ib, 0, true);
```

### `IndirectDrawParams` `interface`

间接绘制参数。
对应 WebGPU drawIndirect / drawIndexedIndirect 的参数。

```ts
interface IndirectDrawParams
```

源码定位: [`src/packages/gpu/src/l1/indirect-draw.ts#L152`](../../src/packages/gpu/src/l1/indirect-draw.ts#L152)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `count` | `property` | `readonly count: number` | indexed 时为 indexCount；non-indexed 时为 vertexCount。 |
| `instanceCount` | `property` | `readonly instanceCount?: number` | 实例数量。默认 1。 |
| `first` | `property` | `readonly first?: number` | indexed 时为 firstIndex；non-indexed 时为 firstVertex。默认 0。 |
| `baseVertex` | `property` | `readonly baseVertex?: number` | indexed 模式下的 baseVertex。默认 0。仅 indexed draw 有效。 |
| `firstInstance` | `property` | `readonly firstInstance?: number` | firstInstance。默认 0。需要 'indirect-first-instance' feature 支持。 |

### `L1Context` `interface`

L1 全局初始化结果。
包含所有 8 个 L1 模块的实例。

```ts
interface L1Context
```

源码定位: [`src/packages/gpu/src/l1/index.ts#L81`](../../src/packages/gpu/src/l1/index.ts#L81)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `deviceManager` | `property` | `readonly deviceManager: DeviceManager` | GPU 设备管理器 |
| `surface` | `property` | `readonly surface: SurfaceManager` | 渲染表面管理器 |
| `memoryTracker` | `property` | `readonly memoryTracker: GPUMemoryTracker` | GPU 内存跟踪器 |
| `bufferPool` | `property` | `readonly bufferPool: BufferPool` | GPU Buffer 对象池 |
| `textureManager` | `property` | `readonly textureManager: TextureManager` | 纹理管理器 |
| `bindGroupCache` | `property` | `readonly bindGroupCache: BindGroupCache & { sampler: SamplerCache }` | BindGroup 缓存 |
| `indirectDraw` | `property` | `readonly indirectDraw: IndirectDrawManager` | 间接绘制管理器 |
| `uploader` | `property` | `readonly uploader: GPUUploader` | GPU 上传器 |

### `L1InitOptions` `interface`

L1 初始化配置。

```ts
interface L1InitOptions
```

源码定位: [`src/packages/gpu/src/l1/index.ts#L103`](../../src/packages/gpu/src/l1/index.ts#L103)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `powerPreference` | `property` | `readonly powerPreference?: GPUPowerPreference` | GPU 电源偏好。默认 'high-performance'。 |
| `surface` | `property` | `readonly surface?: SurfaceInitConfig` | Surface 配置。 |
| `stagingRingSize` | `property` | `readonly stagingRingSize?: number` | StagingRing 每个 slot 的大小（字节）。默认 4MB。 |
| `stagingRingSlots` | `property` | `readonly stagingRingSlots?: number` | StagingRing slot 数量。默认 3（三重缓冲）。 |
| `maxAtlasSize` | `property` | `readonly maxAtlasSize?: number` | Atlas 纹理最大尺寸。 |
| `defaultAtlasSize` | `property` | `readonly defaultAtlasSize?: number` | Atlas 纹理初始/默认尺寸。默认 2048。 |

### `L2Context` `interface`

L2 全局初始化结果。
包含所有 13 个 L2 模块的实例。

```ts
interface L2Context
```

源码定位: [`src/packages/gpu/src/l2/index.ts#L219`](../../src/packages/gpu/src/l2/index.ts#L219)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `blendPresets` | `property` | `readonly blendPresets: BlendPresets` | 混合模式预设 |
| `depthManager` | `property` | `readonly depthManager: DepthManager` | 深度缓冲管理器 |
| `stencilManager` | `property` | `readonly stencilManager: StencilManager` | 模板缓冲管理器 |
| `uniformLayoutBuilder` | `property` | `readonly uniformLayoutBuilder: UniformLayoutBuilder` | Uniform 布局构建器 |
| `shaderAssembler` | `property` | `readonly shaderAssembler: ShaderAssembler` | Shader 模块化组装器 |
| `pipelineCache` | `property` | `readonly pipelineCache: PipelineCache` | 渲染/计算管线缓存 |
| `computePassManager` | `property` | `readonly computePassManager: ComputePassManager` | GPU Compute 任务管理器 |
| `renderStats` | `property` | `readonly renderStats: RenderStats` | 渲染统计信息收集器 |
| `compositor` | `property` | `readonly compositor: Compositor` | 多投影合成器 |
| `pickingEngine` | `property` | `readonly pickingEngine: PickingEngine` | Color-ID 拾取引擎 |
| `renderGraph` | `property` | `readonly renderGraph: RenderGraph` | 渲染图 DAG |
| `frameGraphBuilder` | `property` | `readonly frameGraphBuilder: FrameGraphBuilder` | 声明式帧图构建器 |

### `PassExecutionContext` `interface`

Pass 执行期上下文：提供资源解析与帧一致的全局状态。
注意：WebGPU 不允许 encoder 重入；各 Pass 需顺序打开/关闭子 Pass。

```ts
interface PassExecutionContext
```

源码定位: [`src/packages/gpu/src/l2/render-graph.ts#L184`](../../src/packages/gpu/src/l2/render-graph.ts#L184)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `device` | `property` | `readonly device: GPUDevice` | 当前 GPU 设备。 |
| `encoder` | `property` | `readonly encoder: GPUCommandEncoder` | 当前帧命令编码器（所有 Pass 共享）。 |
| `trackSubmission` | `property` | `readonly trackSubmission: (submission: PostEffectSubmission) => void` | Register encoded resources with the graph's actual submit/discard point. |
| `getTexture` | `property` | `readonly getTexture: (name: string) => GPUTexture` | 按逻辑名解析纹理；swapchain 名由内部映射到当前帧纹理。 |
| `getTextureView` | `property` | `readonly getTextureView: (name: string) => GPUTextureView` | 按逻辑名解析纹理视图。 |
| `getBuffer` | `property` | `readonly getBuffer: (name: string) => GPUBuffer` | 按逻辑名解析 buffer。 |
| `camera` | `property` | `readonly camera: Readonly<CameraState>` | 当前帧相机状态（只读快照）。 |
| `viewport` | `property` | `readonly viewport: Readonly<Viewport>` | 当前帧视口（只读快照）。 |
| `frameIndex` | `property` | `readonly frameIndex: number` | 单调递增帧索引；用于时间抖动或缓存失效。 |

### `PickingEngine` `interface`

Color-ID 拾取引擎：渲染拾取帧、异步读回像素、地理/世界反投影。

```ts
interface PickingEngine
```

源码定位: [`src/packages/gpu/src/l2/picking-engine.ts#L46`](../../src/packages/gpu/src/l2/picking-engine.ts#L46)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `renderPickingFrame` | `method` | `renderPickingFrame(graph: RenderGraph, encoder: GPUCommandEncoder): void` | 将拾取 Pass 编码进给定 `encoder`（颜色 ID + 深度）。 `RenderGraph` 中各 Pass 若实现 `encodePicking(passEncoder, colorView, depthView)` 则会被调用。 |
| `pickAt` | `method` | `pickAt(x: number, y: number): Promise<PickResult \| null>` | 读取单像素颜色 ID 并经由已注册解析器解析为 `PickResult`。 须在包含 `renderPickingFrame` 的提交执行完成后再调用（通常下一帧）。 |
| `pickInRect` | `method` | `pickInRect(x1: number, y1: number, x2: number, y2: number): Promise<PickResult[]>` | 在轴对齐矩形内扫描拾取结果（去重后返回非空 `PickResult` 列表）。 |
| `raycast` | `method` | `raycast(origin: Vec3f, direction: Vec3f, maxDistance: number): Promise<PickResult[]>` | 通用场景射线检测目前以 CONFIG_UNSUPPORTED_OPERATION 拒绝；本次不开放通用实体查询。 |
| `readDepthAt` | `method` | `readDepthAt(x: number, y: number): Promise<number>` | 异步读取深度纹理单像素（`depth32float` 原始采样值 [0,1]）。 |
| `readWorldAt` | `method` | `readWorldAt(x: number, y: number, inverseVPMatrix: Mat4f \| Mat4d): Promise<Vec3d \| null>` | Read a geometry position using the supplied submitted frame's inverse VP snapshot. |
| `destroy` | `method` | `destroy(): void` | Cancel pending readbacks and release owned attachments; idempotent. |
| `unprojectScreenToWorld` | `method` | `unprojectScreenToWorld(screenX: number, screenY: number, depth: number, inverseVPMatrix: Mat4f \| Mat4d): Vec3f` | 屏幕坐标 + 深度反投影到世界坐标（列主序 `inverseVPMatrix`）。 |
| `screenToGeodetic` | `method` | `screenToGeodetic(screenX: number, screenY: number, vpMatrix: Mat4f \| Mat4d, inverseVPMatrix: Mat4f \| Mat4d): [number, number, number] \| null` | 三维屏幕点转大地坐标：反向近 1 / 远 0 射线段与 WGS84 椭球求交，CPU 使用 Float64。 |
| `pickRegion` | `method` | `pickRegion(x: number, y: number, width: number, height: number): Promise<Uint32Array>` | 读取矩形区域内每个像素的原始颜色 ID（`rgba32uint` 的 R 通道 u32，小端）。 |
| `registerLayer` | `method` | `registerLayer(layerId: string, resolver: (colorId: number) => PickResult \| null): void` | 注册图层解析器：`colorId` 为 GPU 写入的完整 u32（可含层槽位打包）。 |
| `unregisterLayer` | `method` | `unregisterLayer(layerId: string): void` | 注销图层解析器。 |

### `PipelineBindingLayout` `interface`

Explicit bind group layout; its array index is the WGSL group index.

```ts
interface PipelineBindingLayout
```

源码定位: [`src/packages/gpu/src/l2/pipeline-layouts.ts#L15`](../../src/packages/gpu/src/l2/pipeline-layouts.ts#L15)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `entries` | `property` | `readonly entries: readonly GPUBindGroupLayoutEntry[]` | Binding declarations; binding indices must be unique within the group. |

### `PipelineCache` `interface`

渲染与计算管线缓存接口。

```ts
interface PipelineCache
```

源码定位: [`src/packages/gpu/src/l2/pipeline-cache.ts#L187`](../../src/packages/gpu/src/l2/pipeline-cache.ts#L187)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `getOrCreate` | `method` | `getOrCreate(descriptor: PipelineDescriptor): GPURenderPipeline` | 同步获取或创建渲染管线。 |
| `getOrCreateAsync` | `method` | `getOrCreateAsync(descriptor: PipelineDescriptor): Promise<GPURenderPipeline>` | 异步获取或创建渲染管线（优先原生异步编译，同 key 请求共享进行中的编译）。 |
| `warmup` | `method` | `warmup(descriptors: PipelineDescriptor[]): Promise<void>` | 批量预热：按顺序为每个描述创建管线（异步优先），失败则拒绝 Promise。 |
| `has` | `method` | `has(descriptor: PipelineDescriptor): boolean` | 是否已存在与描述等价的缓存项（序列化键一致）。 |
| `stats` | `property` | `readonly stats: PipelineCacheStats` | 只读实时统计视图；需要固定快照时调用方使用 `{ ...cache.stats }`。 |
| `compilationQueue` | `property` | `readonly compilationQueue: number` | 当前缓存代次飞行中的 GPU 管线编译数（与 `stats.compilationQueue` 相同）。 |
| `sessionStats` | `property` | `readonly sessionStats: Readonly<Record<string, number>>` | 本会话内各「管线描述序列化键」被请求的次数（`getOrCreate` / `getOrCreateAsync` 每次命中或未命中均 +1）。 键与内部 `serializePipelineDescriptor` 输出一致，可供 `saveSessionStats` 持久化。 |
| `saveSessionStats` | `method` | `saveSessionStats(): void` | 将当前 `sessionStats` 中使用次数最多的前 20 条描述键序列化写入 `localStorage`。 写入失败（隐私模式、配额、非浏览器环境）时静默忽略并在 `__DEV__` 下输出原因。 |
| `loadSessionStats` | `method` | `loadSessionStats(): string[]` | 从 `localStorage` 读取上次 `saveSessionStats` 保存的描述键列表；无数据或解析失败时返回空数组。 |
| `autoWarmup` | `method` | `autoWarmup(options?: AutoWarmupOptions): Promise<void>` | 自动预热：优先根据 `loadSessionStats()` 恢复上次常用变体；若无则使用内置四类墨卡托组合（fill / line / circle / raster 语义映射至内置 geometry+style）。 全部通过 `getOrCreateAsync` 异步编译，不阻塞调用线程；单条失败不影响其它条目。 |
| `clear` | `method` | `clear(): void` | 清空当前代次并拒绝未完成请求；无法取消的原生编译完成后丢弃，不写入新缓存。 |
| `getOrCreateCompute` | `method` | `getOrCreateCompute(shaderCode: string, label?: string): GPUComputePipeline` | 同步获取或创建计算管线（以 WGSL 源码为键，入口固定为 `cs_main`）。 |
| `getOrCreateComputeAsync` | `method` | `getOrCreateComputeAsync(shaderCode: string, label?: string): Promise<GPUComputePipeline>` | 异步获取或创建计算管线；去重、clear 取消和失败重试遵循渲染管线相同规则。 |

### `PipelineCacheCreateOptions` `interface`

`createPipelineCache` 可选配置（O8 编译进度回调）。

```ts
interface PipelineCacheCreateOptions
```

源码定位: [`src/packages/gpu/src/l2/pipeline-cache.ts#L176`](../../src/packages/gpu/src/l2/pipeline-cache.ts#L176)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `onCompileProgress` | `property` | `readonly onCompileProgress?: (event: CompileProgressEvent) => void` | 在每次调用 `device.createRenderPipeline` / `device.createComputePipeline` 前后触发， 供 DevTools / 加载条使用。 |

### `PipelineDescriptor` `interface`

渲染管线描述：着色器变体 + 固定功能状态 + 颜色/深度格式与 MSAA。
全字段参与缓存键序列化；`blendState` 为 undefined 时表示不透明替换写入。

```ts
interface PipelineDescriptor extends PipelineInputLayouts
```

源码定位: [`src/packages/gpu/src/l2/pipeline-cache.ts#L85`](../../src/packages/gpu/src/l2/pipeline-cache.ts#L85)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `shaderVariant` | `property` | `readonly shaderVariant: ShaderVariantKey` | 着色器变体键（由 ShaderAssembler 拼装）。 |
| `topology` | `property` | `readonly topology: GPUPrimitiveTopology` | 图元拓扑（`triangle-list` 等）。 |
| `cullMode` | `property` | `readonly cullMode: GPUCullMode` | 面剔除模式。 |
| `depthCompare` | `property` | `readonly depthCompare: GPUCompareFunction` | 深度比较函数（GIS-Forge 默认 Reversed-Z 为 `greater`）。 |
| `depthWriteEnabled` | `property` | `readonly depthWriteEnabled: boolean` | 是否写入深度缓冲。 |
| `blendState` | `property` | `readonly blendState?: GPUBlendState` | Legacy single-target blend; ignored when colorTargets is supplied. |
| `sampleCount` | `property` | `readonly sampleCount: number` | MSAA 采样数（1 或 4 等）。 |
| `colorFormat` | `property` | `readonly colorFormat: GPUTextureFormat` | Legacy single-target format; ignored when colorTargets is supplied. |
| `colorTargets` | `property` | `readonly colorTargets?: readonly (GPUColorTargetState \| null)[]` | Ordered native targets with independent blending/masks; undefined uses legacy fields, [] is depth-only. |
| `depthFormat` | `property` | `readonly depthFormat: GPUTextureFormat \| null` | Depth attachment format, usually depth32float; null omits depth state and requires depthWriteEnabled=false. |

### `PipelineInputLayouts` `interface`

Optional render ABI overrides. Omission retains the legacy standard template inputs.

```ts
interface PipelineInputLayouts
```

源码定位: [`src/packages/gpu/src/l2/pipeline-layouts.ts#L21`](../../src/packages/gpu/src/l2/pipeline-layouts.ts#L21)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `vertexBuffers` | `property` | `readonly vertexBuffers?: readonly PipelineVertexLayout[]` | Undefined selects the legacy 48-byte vertex format; [] means no vertex buffers. |
| `bindGroupLayouts` | `property` | `readonly bindGroupLayouts?: readonly PipelineBindingLayout[]` | Undefined uses assembler inference; [] explicitly declares no bind groups. |

### `PipelineVertexLayout` `interface`

Explicit vertex input; arrays can be snapshotted and persisted without consuming an iterator.

```ts
interface PipelineVertexLayout
```

源码定位: [`src/packages/gpu/src/l2/pipeline-layouts.ts#L5`](../../src/packages/gpu/src/l2/pipeline-layouts.ts#L5)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `arrayStride` | `property` | `readonly arrayStride: number` | Distance between vertices/instances in bytes; a nonnegative multiple of four. |
| `stepMode` | `property` | `readonly stepMode?: GPUVertexStepMode` | Advance per vertex (default) or per instance. |
| `attributes` | `property` | `readonly attributes: readonly GPUVertexAttribute[]` | Attributes in this buffer; locations must be unique across the entire pipeline. |

### `PostProcessPassFactory` `interface`

后处理 Pass 工厂：由具体效果模块实现（Bloom / ToneMapping 等）。

```ts
interface PostProcessPassFactory
```

源码定位: [`src/packages/gpu/src/l2/frame-graph-builder.ts#L172`](../../src/packages/gpu/src/l2/frame-graph-builder.ts#L172)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `createPass` | `method` | `createPass(inputTexture: GPUTexture, outputTexture: GPUTexture): { execute(context: PassExecutionContext): void }` | 创建后处理执行器（持有 pipeline / bind group 的闭包在工厂内部）。 |

### `RenderGraph` `interface`

运行时 RenderGraph：维护 Pass DAG 并提供分析与编译。

```ts
interface RenderGraph
```

源码定位: [`src/packages/gpu/src/l2/render-graph.ts#L297`](../../src/packages/gpu/src/l2/render-graph.ts#L297)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `addPass` | `method` | `addPass(node: RenderPassNode): void` | 添加 Pass；id 冲突时抛错。 |
| `removePass` | `method` | `removePass(id: string): boolean` | 移除 Pass；同步清理其他 Pass 依赖边上指向该 id 的边，避免悬挂引用。 |
| `autoMergePasses` | `method` | `autoMergePasses(): void` | 合并「type===render 且 projection 相同」的多个 Pass 为一个顺序执行节点。 合并后仍保持原拓扑序（在各自依赖约束下尽可能串联）。 |
| `topologicalSort` | `method` | `topologicalSort(): string[]` | Kahn 算法拓扑排序；若存在环则抛出明确错误。 |
| `optimizeResourceLifetimes` | `method` | `optimizeResourceLifetimes(): void` | 基于拓扑序构建资源首次/末次使用表，并检测明显的读写竞争（同帧内写后读冲突报警）。 该结果会影响 compile 的资源池复用策略（保守实现：记录重叠区间）。 |
| `compile` | `method` | `compile(): CompiledRenderGraph` | 将当前图编译为可执行对象；失败时抛出。 |
| `toDot` | `method` | `toDot(): string` | 导出 Graphviz DOT（用于调试依赖结构）。 |
| `setClearColor` | `method` | `setClearColor(color: [number, number, number, number]): void` | 设置默认帧缓冲清除颜色（RGBA，线性 0~1）。 影响 {@link FrameGraphBuilder } 中未显式指定 `clearColor` 的场景 Pass 与屏幕 Pass 的 `clearValue`。 |
| `getClearColor` | `method` | `getClearColor(): [number, number, number, number]` | 获取当前默认清除颜色（拷贝元组，调用方可安全修改返回值）。 |
| `passes` | `property` | `readonly passes: ReadonlyMap<string, RenderPassNode>` | 当前注册的所有 Pass（只读映射）。 |

### `RenderGraphFrameBinding` `interface` `@experimental`

Frame binding for compilation defaults or an individual execution; borrowed objects are consumed during encoding.

```ts
interface RenderGraphFrameBinding
```

源码定位: [`src/packages/gpu/src/l2/render-graph.ts#L241`](../../src/packages/gpu/src/l2/render-graph.ts#L241)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `camera` | `property` | `readonly camera: Readonly<CameraState>` | 相机快照。 |
| `viewport` | `property` | `readonly viewport: Readonly<Viewport>` | 视口快照。 |
| `frameIndex` | `property` | `readonly frameIndex: number` | 帧索引。 |
| `surface` | `property` | `readonly surface?: import('../l1/surface.ts').SurfaceConfig` | 可选表面配置；用于 screen pass 解析 canvas 与 swapchain。 |
| `textures` | `property` | `readonly textures?: ReadonlyMap<string, TextureHandle>` | Imported L1 textures by logical name; the graph never releases them. Keep them alive until execute settles. |
| `renderStats` | `property` | `readonly renderStats?: RenderStats` | Optional per-execution collector; otherwise use the injected graph collector. |

### `RenderGraphServices` `interface` `@experimental`

Injected L1 ownership for transient graph attachments.

```ts
interface RenderGraphServices
```

源码定位: [`src/packages/gpu/src/l2/render-graph.ts#L25`](../../src/packages/gpu/src/l2/render-graph.ts#L25)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `bufferPool` | `property` | `bufferPool: BufferPool` | Buffer allocation/retirement service. |
| `textureManager` | `property` | `textureManager: TextureManager` | Texture allocation/retirement service. |
| `renderStats` | `property` | `renderStats?: RenderStats` | Optional collector owned by the scene, reused across graph replacements. |
| `memoryTracker` | `property` | `memoryTracker?: GPUMemoryTracker` | Optional shared accounting for auxiliary query objects. |

### `RenderPassNode` `interface`

单个渲染 / 计算 Pass 节点。
dependencies 仅允许引用图中其他 Pass 的 id（边：依赖 → 本节点）。

```ts
interface RenderPassNode
```

源码定位: [`src/packages/gpu/src/l2/render-graph.ts#L139`](../../src/packages/gpu/src/l2/render-graph.ts#L139)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | Pass 唯一 id（在整张图内唯一）。 |
| `type` | `property` | `readonly type: RenderPassType` | Pass 类型，决定 execute 阶段的编码方式（由调用方闭包实现）。 |
| `projection` | `property` | `readonly projection?: string` | 投影标识（如 `mercator` / `globe`）；仅 render/composite 有意义。 autoMergePasses 仅合并「type===render 且 projection 相同」的节点。 |
| `dependencies` | `property` | `readonly dependencies: readonly string[]` | 依赖的 Pass id 列表（必须为图中已存在或后续可解析的边，compile 时统一校验）。 |
| `inputs` | `property` | `readonly inputs: readonly ResourceReference[]` | 输入资源列表（逻辑声明，用于资源分配与生命周期分析）。 |
| `outputs` | `property` | `readonly outputs: readonly ResourceReference[]` | 输出资源列表。 |
| `execute` | `method` | `execute(context: PassExecutionContext): void` | 将本 Pass 编码进 command encoder。 典型实现：beginComputePass / beginRenderPass → 编码 → end。 |

### `RenderSceneCounts` `interface`

Manual scene counters have explicit injection rather than hidden scene dependencies.

```ts
interface RenderSceneCounts
```

源码定位: [`src/packages/gpu/src/l2/render-stats.ts#L20`](../../src/packages/gpu/src/l2/render-stats.ts#L20)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `tileLoadsInFlight` | `property` | `readonly tileLoadsInFlight: number` | Outstanding tile requests. |
| `visibleTileCount` | `property` | `readonly visibleTileCount: number` | Visible tiles. |
| `visibleLabelCount` | `property` | `readonly visibleLabelCount: number` | Visible labels. |
| `visibleFeatureCount` | `property` | `readonly visibleFeatureCount: number` | Visible features. |

### `RenderStats` `interface` `@experimental`

Statistics API. Native graph users use instrumentEncoder and encodeGPUTimers before submission.

```ts
interface RenderStats
```

源码定位: [`src/packages/gpu/src/l2/render-stats.ts#L27`](../../src/packages/gpu/src/l2/render-stats.ts#L27)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `beginFrame` | `method` | `beginFrame(frameIndex: number): void` | Start a frame. |
| `recordDrawCall` | `method` | `recordDrawCall(triangles: number, instances: number): void` | Add explicitly known geometry counts. |
| `recordPass` | `method` | `recordPass(): void` | Record an uninstrumented native pass. |
| `recordUpload` | `method` | `recordUpload(type: 'texture' \| 'buffer', bytes: number): void` | Add upload bytes. |
| `setSceneCounts` | `method` | `setSceneCounts(counts: RenderSceneCounts): void` | Inject scene counts. |
| `endFrame` | `method` | `endFrame(): void` | Publish CPU statistics only after successful queue submission. |
| `discardFrame` | `method` | `discardFrame(): void` | Discard an unsubmitted frame without replacing the last successful snapshot. |
| `currentFrame` | `property` | `readonly currentFrame: FrameStats` | Latest successful frame; independent frozen snapshot. |
| `drawCallCount` | `property` | `readonly drawCallCount: number` | Latest known draw count without allocating a snapshot. |
| `readPerformanceSample` | `method` | `readPerformanceSample(out: PerformanceSample): boolean` | Copy the newest settled submitted measurement without allocating a snapshot. |
| `averageFrameTime` | `property` | `readonly averageFrameTime: number` | Mean CPU encoding duration over at most sixty frames. |
| `fps` | `property` | `readonly fps: number` | Legacy reciprocal of CPU duration; this is not the displayed presentation rate. |
| `getHistory` | `method` | `getHistory(count: number): FrameStats[]` | Historical frozen snapshots in chronological order. |
| `beginPass` | `method` | `beginPass(id: string): void` | Start a logical node's CPU interval. |
| `endPass` | `method` | `endPass(): void` | End the current logical node's CPU interval. |
| `instrumentEncoder` | `method` | `instrumentEncoder(encoder: GPUCommandEncoder): GPUCommandEncoder` | Observe actual native passes and draw/dispatch calls. |
| `instrumentDevice` | `method` | `instrumentDevice(device: GPUDevice): GPUDevice` | Observe bundle recording without altering other device methods. |
| `encodeGPUTimers` | `method` | `encodeGPUTimers(encoder: GPUCommandEncoder): PostEffectSubmission` | Encode query resolve and copy in the graph encoder. |
| `beginGPUTimer` | `method` | `beginGPUTimer(encoder: GPUCommandEncoder, label: string): void` | Legacy boundary timer; records an empty native compute pass. |
| `endGPUTimer` | `method` | `endGPUTimer(encoder: GPUCommandEncoder, label: string): void` | Close a legacy boundary timer. |
| `resolveGPUTimers` | `method` | `resolveGPUTimers(): Promise<Record<string, number>>` | Legacy standalone resolution after commands were submitted; graph users use the lease. |
| `destroy` | `method` | `destroy(): void` | Cancel pending reads and release all owned GPU resources; idempotent. |

### `RenderStatsServices` `interface`

Optional shared L1 allocator; the statistics owner never destroys a borrowed pool.

```ts
interface RenderStatsServices
```

源码定位: [`src/packages/gpu/src/l2/render-stats.ts#L15`](../../src/packages/gpu/src/l2/render-stats.ts#L15)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `bufferPool` | `property` | `readonly bufferPool: BufferPool` | Shared, accounted allocation service. |
| `memoryTracker` | `property` | `readonly memoryTracker?: GPUMemoryTracker` | Shared query-set accounting; omitted callers receive a private tracker for query metadata. |

### `ResourceReference` `interface`

资源引用：描述 Pass 对纹理或 buffer 的逻辑读写需求。
compile() 会据此创建 GPU 资源（或绑定 swapchain 代理名）。

```ts
interface ResourceReference
```

源码定位: [`src/packages/gpu/src/l2/render-graph.ts#L98`](../../src/packages/gpu/src/l2/render-graph.ts#L98)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `name` | `property` | `readonly name: string` | 逻辑资源名（在图内唯一）。 约定使用 `scene-xxx-color` / `post-xxx-out` 等稳定字符串，便于 FrameGraphBuilder 串联。 |
| `type` | `property` | `readonly type: 'texture' \| 'buffer'` | 资源种类：纹理或 buffer。 |
| `usage` | `property` | `readonly usage: 'read' \| 'write' \| 'readwrite'` | 访问模式：只读、只写或读写。 映射到 WebGPU 纹理 usage / buffer usage 的保守超集。 |
| `format` | `property` | `readonly format?: GPUTextureFormat` | 纹理格式；buffer 时通常省略。 未指定时由 compile 回退为 `rgba8unorm`（可渲染可采样）。 |
| `storage` | `property` | `readonly storage?: boolean` | Opt in to a storage texture binding; depth/stencil and sRGB formats cannot request it. |
| `imported` | `property` | `readonly imported?: boolean` | Borrow an L1 texture from the execution frame instead of allocating it; unsupported for buffers. |
| `size` | `property` | `readonly size?: { width: number; height: number }` | 纹理像素尺寸；buffer 时可用于某些打包描述（可选）。 未指定时使用当前 Viewport 的物理像素尺寸。 |

### `SamplerCache` `interface`

GPUSampler 缓存。
WebGPU 允许的 Sampler 组合有限，缓存所有已创建的组合避免重复。

```ts
interface SamplerCache
```

源码定位: [`src/packages/gpu/src/l1/bind-group-cache.ts#L167`](../../src/packages/gpu/src/l1/bind-group-cache.ts#L167)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `getOrCreate` | `method` | `getOrCreate(descriptor: GPUSamplerDescriptor): GPUSampler` | 获取或创建 Sampler。 按 descriptor 属性拼接成 key 做缓存查找。 |
| `clear` | `method` | `clear(): void` | 清空所有缓存的 Sampler。 |
| `stats` | `property` | `readonly stats: SamplerCacheStats` | 获取当前缓存统计信息。 |
| `size` | `property` | `readonly size: number` | 当前缓存中的 Sampler 数量。 |

**示例**:

```ts
const { sampler: samplerCache } = createBindGroupCache(device);

const linearSampler = samplerCache.getOrCreate({
  magFilter: 'linear',
  minFilter: 'linear',
  mipmapFilter: 'linear',
});
```

### `SamplerCacheStats` `interface`

Sampler 缓存统计信息。

```ts
interface SamplerCacheStats
```

源码定位: [`src/packages/gpu/src/l1/bind-group-cache.ts#L69`](../../src/packages/gpu/src/l1/bind-group-cache.ts#L69)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `hits` | `property` | `readonly hits: number` | 缓存命中次数 |
| `misses` | `property` | `readonly misses: number` | 缓存未命中次数 |
| `size` | `property` | `readonly size: number` | 当前缓存中的 Sampler 数量 |

### `ScreenSpaceDepthParameters` `interface` `@experimental`

Producer metadata of a finite Reversed-Z depth attachment.

```ts
interface ScreenSpaceDepthParameters
```

源码定位: [`src/packages/gpu/src/l2/screen-space-effect.ts#L25`](../../src/packages/gpu/src/l2/screen-space-effect.ts#L25)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `nearPlane` | `property` | `nearPlane: number` | Actual finite positive near distance. |
| `farPlane` | `property` | `farPlane: number` | Actual finite far distance greater than near. |
| `depthProjection` | `property` | `depthProjection: 'perspective' \| 'orthographic'` | Projection which wrote depth; no ordinary or logarithmic option exists. |

### `ScreenSpaceEffectServices` `interface` `@experimental`

Shared services; a factory without services owns private L1 managers.

```ts
interface ScreenSpaceEffectServices
```

源码定位: [`src/packages/gpu/src/l2/screen-space-effect.ts#L14`](../../src/packages/gpu/src/l2/screen-space-effect.ts#L14)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `bufferPool` | `property` | `bufferPool: BufferPool` | Managed uniform allocations. |
| `textureManager` | `property` | `textureManager: TextureManager` | Managed texture service used by the uploader. |
| `uploader` | `property` | `uploader: GPUUploader` | Managed uniform uploads. |
| `shaderAssembler` | `property` | `shaderAssembler: ShaderAssembler` | Fullscreen shader assembly. |

### `ShaderAssembler` `interface`

L2 着色器拼装器：模块注册 + 模板拼装 + Hook 注入 + 缓存。

```ts
interface ShaderAssembler
```

源码定位: [`src/packages/gpu/src/l2/shader-types.ts#L147`](../../src/packages/gpu/src/l2/shader-types.ts#L147)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `registerComputeTemplate` | `method` | `registerComputeTemplate(definition: ShaderComputeTemplate): void` | Register an immutable compute shell. |
| `unregisterComputeTemplate` | `method` | `unregisterComputeTemplate(id: string): void` | Remove a compute shell. |
| `assembleCompute` | `method` | `assembleCompute(key: ShaderComputeVariant): string` | Expand compute feature dependencies and hooks; PipelineCache caches the returned source. |
| `registerRenderTemplate` | `method` | `registerRenderTemplate(definition: ShaderRenderTemplate): void` | 注册并快照渲染模板；验证失败时保留已有模板与缓存。 |
| `unregisterRenderTemplate` | `method` | `unregisterRenderTemplate(id: string): void` | 移除模板并失效缓存；随后使用该 id 拼装会明确报错。 |
| `assembleFullscreen` | `method` | `assembleFullscreen(fragmentWgsl: string): string` | Assemble the shared fullscreen geometry template and a fragment module. |
| `registerModule` | `method` | `registerModule(definition: ShaderModuleDefinition): void` | 注册模块（覆盖同 type+id） |
| `unregisterModule` | `method` | `unregisterModule(type: ShaderModuleType, id: string): void` | 移除模块 |
| `getModule` | `method` | `getModule(type: ShaderModuleType, id: string): ShaderModuleDefinition \| undefined` | 查询单个模块 |
| `listModules` | `method` | `listModules(type?: ShaderModuleType): ShaderModuleDefinition[]` | 列出全部或某类型的模块 |
| `registerHook` | `method` | `registerHook(hook: ShaderHookRegistration): void` | 注册 Hook |
| `unregisterHook` | `method` | `unregisterHook(id: string): void` | 按 id 注销 Hook |
| `assemble` | `method` | `assemble(key: ShaderVariantKey): AssembledShader` | 拼装 WGSL 与布局描述 |
| `buildUniformLayout` | `method` | `buildUniformLayout(key: ShaderVariantKey): UniformLayout` | 仅构建 uniform 布局（不写入缓存着色器） |
| `generateUniformWGSL` | `method` | `generateUniformWGSL(layout: UniformLayout): string` | 将 UniformLayout 转为额外 WGSL struct/binding 文本（不含引擎固定块） |
| `lastCompilationError` | `property` | `readonly lastCompilationError?: { readonly moduleId: string; readonly line: number; readonly message: string }` | 最近一次拼装失败的诊断信息 |

### `ShaderComputeTemplate` `interface`

Compute entry shell; reusable physical functions and structs are registered feature modules.

```ts
interface ShaderComputeTemplate
```

源码定位: [`src/packages/gpu/src/l2/shader-types.ts#L82`](../../src/packages/gpu/src/l2/shader-types.ts#L82)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | Nonempty template identity. |
| `code` | `property` | `readonly code: string` | Complete cs_main entry and FEATURE_MODULES insertion point. Bindings remain explicit WGSL. |

### `ShaderComputeVariant` `interface`

Compute variant independent of vertex/fragment stages.

```ts
interface ShaderComputeVariant
```

源码定位: [`src/packages/gpu/src/l2/shader-types.ts#L87`](../../src/packages/gpu/src/l2/shader-types.ts#L87)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `template` | `property` | `readonly template: string` | Registered compute entry shell. |
| `features` | `property` | `readonly features: readonly string[]` | Feature roots, sorted and dependency-expanded once in the generated program. |

### `ShaderModuleDefinition` `interface`

可注册的 WGSL 模块：由 ShaderAssembler 拼入模板占位符。

```ts
interface ShaderModuleDefinition
```

源码定位: [`src/packages/gpu/src/l2/shader-types.ts#L40`](../../src/packages/gpu/src/l2/shader-types.ts#L40)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: ShaderModuleType` | 模块类型（决定查找表分区） |
| `id` | `property` | `readonly id: string` | 稳定 id（与 ShaderVariantKey 中字符串对应） |
| `wgslCode` | `property` | `readonly wgslCode: string` | 原始 WGSL 片段（函数/结构体，不含模板外壳） |
| `requiredUniforms` | `property` | `readonly requiredUniforms?: string[]` | 引擎固定 uniform 名称列表（校验/文档用，拼装时可检查） |
| `dependencies` | `property` | `readonly dependencies?: string[]` | 依赖的其它模块 id（拓扑展开顺序） |
| `uniformDeclarations` | `property` | `readonly uniformDeclarations?: ShaderUniformDeclaration[]` | 本模块额外 uniform 声明（供 buildUniformLayout） |

### `ShaderRenderTemplate` `interface`

渲染阶段的输入/输出及入口外壳；实际算法仍由投影、几何和样式模块提供。

```ts
interface ShaderRenderTemplate
```

源码定位: [`src/packages/gpu/src/l2/shader-types.ts#L72`](../../src/packages/gpu/src/l2/shader-types.ts#L72)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 非空模板标识；覆盖或注销时失效相关的拼装缓存。 |
| `vertexCode` | `property` | `readonly vertexCode: string` | 顶点外壳，必须包含 PROJECTION_MODULE、GEOMETRY_MODULE 占位。 |
| `fragmentCode` | `property` | `readonly fragmentCode: string` | 片元外壳，必须包含 STYLE_MODULE 占位；可定义 MRT 输出结构。 |

### `ShaderUniformDeclaration` `interface`

单个可在 UniformBuffer 中布局的 uniform 声明（频率分组）。

```ts
interface ShaderUniformDeclaration
```

源码定位: [`src/packages/gpu/src/l2/shader-types.ts#L28`](../../src/packages/gpu/src/l2/shader-types.ts#L28)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `name` | `property` | `readonly name: string` | WGSL 中的 uniform 名称 |
| `type` | `property` | `readonly type: 'f32' \| 'vec2f' \| 'vec3f' \| 'vec4f' \| 'mat3x3f' \| 'mat4x4f' \| 'u32' \| 'i32'` | WGSL 类型（与 UniformLayoutBuilder 可映射子集） |
| `binding` | `property` | `readonly binding: 'perFrame' \| 'perLayer' \| 'perObject'` | 更新频率：帧 / 图层 / 对象 |

### `ShaderVariantKey` `interface`

管线变体键：模板身份及投影/几何/样式/特性组合共同确定完整程序。

```ts
interface ShaderVariantKey
```

源码定位: [`src/packages/gpu/src/l2/shader-types.ts#L58`](../../src/packages/gpu/src/l2/shader-types.ts#L58)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `template` | `property` | `readonly template?: string` | 注册的渲染模板 id；省略时使用现有通用模板。 |
| `projection` | `property` | `readonly projection: string` | 投影模块 id |
| `geometry` | `property` | `readonly geometry: string` | 几何模块 id |
| `style` | `property` | `readonly style: string` | 样式模块 id |
| `features` | `property` | `readonly features: readonly string[]` | 特性模块 id 列表（顺序无关，缓存键会排序） |

### `ShadowCaster` `interface`

阴影投射者图层接口（最小抽象）。
必须提供一个 `encodeShadow(encoder, cascadeVP)` 方法，在其内部
使用给定光空间 VP 矩阵把几何写入 depth-only 管线。

```ts
interface ShadowCaster
```

源码定位: [`src/packages/gpu/src/l2/shadow-map-pass.ts#L42`](../../src/packages/gpu/src/l2/shadow-map-pass.ts#L42)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | Identifier attached to encoding errors. |
| `encodeShadow` | `method` | `encodeShadow(pass: GPURenderPassEncoder, cascadeVP: Float32Array, camera: CameraState): void` | Encode geometry with greater testing; the column-major matrix is valid during this callback. |

### `ShadowMapArray` `interface`

```ts
interface ShadowMapArray
```

源码定位: [`src/packages/gpu/src/l2/shadow-map-pass.ts#L61`](../../src/packages/gpu/src/l2/shadow-map-pass.ts#L61)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `texture` | `property` | `readonly texture: GPUTexture` | 底层数组纹理（texture_depth_2d_array） |
| `view` | `method` | `view(): GPUTextureView` | 整个 array 的 view（供 CSMApply 用） |
| `viewForCascade` | `method` | `viewForCascade(cascadeIdx: number): GPUTextureView` | 某一级的 view（渲染时用） |
| `resolution` | `property` | `readonly resolution: number` | 每级分辨率 |
| `numCascades` | `property` | `readonly numCascades: number` | 级联数 |
| `format` | `property` | `readonly format: GPUTextureFormat` | 深度格式 |
| `encodeCascades` | `method` | `encodeCascades(encoder: GPUCommandEncoder, options: EncodeCascadesOptions): void` | 为每级创建 depth-only render pass 并调用 casters.encodeShadow |
| `destroy` | `method` | `destroy(): void` | 释放 |

### `ShadowMapArrayOptions` `interface`

CSM Shadow Map Array 配置。

```ts
interface ShadowMapArrayOptions
```

源码定位: [`src/packages/gpu/src/l2/shadow-map-pass.ts#L28`](../../src/packages/gpu/src/l2/shadow-map-pass.ts#L28)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `resolution` | `property` | `readonly resolution: number` | 每级 shadow map 的分辨率（正方形，2 的幂） |
| `numCascades` | `property` | `readonly numCascades: number` | 级联数（通常 4） |
| `format` | `property` | `readonly format?: typeof SCENE_DEPTH_FORMAT` | 深度纹理格式，默认 depth32float |

### `SkyConfig` `interface` `@experimental`

天空渲染配置（与 MapLibre sky 规范对齐的简化子集）。

```ts
interface SkyConfig
```

源码定位: [`src/packages/gpu/src/l2/sky-renderer.ts#L14`](../../src/packages/gpu/src/l2/sky-renderer.ts#L14)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `enabled` | `property` | `enabled: boolean` | 是否启用天空渲染；2.5D 模式下由宿主开启 |
| `skyColor` | `property` | `skyColor: string` | 视口顶部颜色（CSS 十六进制，如 `#0a0f1e`） |
| `horizonColor` | `property` | `horizonColor: string` | 地平线过渡色 |
| `fogColor` | `property` | `fogColor: string` | 远处地面雾色（应与 FogConfig.fogColor 一致以避免接缝） |
| `skyHorizonBlend` | `property` | `skyHorizonBlend: number` | 天空→地平线渐变宽度，归一化视口高度 [0,1]；0=硬边，1=整屏渐变 |
| `horizonFogBlend` | `property` | `horizonFogBlend: number` | 地平线→雾渐变宽度 [0,1] |
| `fogGroundBlend` | `property` | `fogGroundBlend: number` | 雾→透明（地图层）渐变宽度 [0,1] |

### `SkyRenderer` `interface` `@experimental`

天空渲染器实例 API。

```ts
interface SkyRenderer
```

源码定位: [`src/packages/gpu/src/l2/sky-renderer.ts#L56`](../../src/packages/gpu/src/l2/sky-renderer.ts#L56)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `setConfig` | `method` | `setConfig(config: Partial<SkyConfig>): void` | 合并更新配置（浅合并到当前配置）。 |
| `getConfig` | `method` | `getConfig(): SkyConfig` |  |
| `computeUniforms` | `method` | `computeUniforms(horizonY: number, pitch: number): SkyUniforms` | 计算当前帧 Uniform（含 pitch 淡入：smoothstep 0°~10°）。 |
| `encode` | `method` | `encode(pass: unknown): void` | 预留：未来在 RenderGraph 中编码 Sky Pass。 |
| `renderToCanvas2D` | `method` | `renderToCanvas2D(ctx: CanvasRenderingContext2D, width: number, height: number, horizonY: number, pitch: number): void` | Canvas 2D 回退：在瓦片之前绘制全屏天空渐变。 |
| `getWGSLSource` | `method` | `getWGSLSource(): string` |  |

### `SkyUniforms` `interface` `@experimental`

GPU 侧天空 Uniform（与 sky.wgsl 中 `SkyUniforms` 布局一致）。

```ts
interface SkyUniforms
```

源码定位: [`src/packages/gpu/src/l2/sky-renderer.ts#L36`](../../src/packages/gpu/src/l2/sky-renderer.ts#L36)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `skyColor` | `property` | `skyColor: [number, number, number, number]` | 天空颜色 RGBA，线性空间 0~1；已乘 skyAlpha |
| `horizonColor` | `property` | `horizonColor: [number, number, number, number]` | 地平线颜色 RGBA |
| `fogColor` | `property` | `fogColor: [number, number, number, number]` | 雾颜色 RGBA |
| `horizonY` | `property` | `horizonY: number` | 地平线归一化 Y（0=顶，1=底），与片元 UV.y 一致 |
| `skyHorizonBlend` | `property` | `skyHorizonBlend: number` | 拷贝自配置，便于与 WGSL 一致 |
| `horizonFogBlend` | `property` | `horizonFogBlend: number` |  |
| `fogGroundBlend` | `property` | `fogGroundBlend: number` |  |

### `SSAOEffect` `interface` `@experimental`

Prepared SSAO consumer with a snapshot per encoding.

```ts
interface SSAOEffect extends ScreenSpaceEffectLifecycle
```

源码定位: [`src/packages/gpu/src/l2/ssao-effect.ts#L26`](../../src/packages/gpu/src/l2/ssao-effect.ts#L26)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `updateUniforms` | `method` | `updateUniforms(uniforms: SSAOUniforms): void` | Validate and publish a CPU snapshot atomically. |
| `execute` | `method` | `execute(encoder: GPUCommandEncoder, inputs: SSAOExecuteInputs): PostEffectSubmission` | Encode AO into a caller target. |

### `SSAOExecuteInputs` `interface` `@experimental`

Actual textures; every input is single-sampled, the output cannot alias any input.

```ts
interface SSAOExecuteInputs
```

源码定位: [`src/packages/gpu/src/l2/ssao-effect.ts#L19`](../../src/packages/gpu/src/l2/ssao-effect.ts#L19)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `depthTexture` | `property` | `depthTexture: GPUTexture` | Finite reversed depth32float from the frame. |
| `normalTexture` | `property` | `normalTexture: GPUTexture` | View-space normals in the declared encoding, at output resolution. |
| `noiseTexture` | `property` | `noiseTexture: GPUTexture` | Tiled signed tangent directions in linear RGB; zero/parallel directions get a stable basis. |
| `outputTexture` | `property` | `outputTexture: GPUTexture` | AO factor target, with 0=occluded and 1=unoccluded. |

### `SSAOUniforms` `interface` `@experimental`

Frame SSAO data; normal conversion into view space belongs to the scene producer.

```ts
interface SSAOUniforms extends ScreenSpaceDepthParameters
```

源码定位: [`src/packages/gpu/src/l2/ssao-effect.ts#L8`](../../src/packages/gpu/src/l2/ssao-effect.ts#L8)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `proj` | `property` | `proj: Float32Array` | Finite reversed projection, column-major 16-element f32 matrix. |
| `invProj` | `property` | `invProj: Float32Array` | Matching inverse projection, including the same projection jitter. |
| `screenSize` | `property` | `screenSize: [number, number]` | Physical dimensions, matching input/output attachments. |
| `radius` | `property` | `radius: number` | Hemisphere sampling radius in view-space units. |
| `bias` | `property` | `bias: number` | Nonnegative view-space self-occlusion bias. |
| `intensity` | `property` | `intensity: number` | Nonnegative AO strength. |
| `samples` | `property` | `samples?: ReadonlyArray<readonly [number, number, number]>` | 16 nonzero tangent-space hemisphere vectors, length <= 1; default is deterministic Halton. |
| `normalEncoding` | `property` | `normalEncoding?: 'unorm' \| 'signed'` | 'unorm' decodes RGB*2-1; 'signed' reads signed view-space RGB. |

### `StagingAllocation` `interface`

从 StagingRing 分配的一段可写内存区域。
调用方通过 mappedRange 写入数据，然后由 encodeStagingCopies 编码拷贝命令。

```ts
interface StagingAllocation
```

源码定位: [`src/packages/gpu/src/l1/buffer-pool.ts#L52`](../../src/packages/gpu/src/l1/buffer-pool.ts#L52)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `buffer` | `property` | `readonly buffer: GPUBuffer` | Staging GPUBuffer 引用。 |
| `offset` | `property` | `readonly offset: number` | 本次分配在 staging buffer 内的偏移（字节）。GPU copy 时用。 |
| `mappedRange` | `property` | `readonly mappedRange: ArrayBuffer` | 可直接写入的 ArrayBuffer 视图，对应 buffer 的 mappedRange[offset..offset+size]。 |

### `StencilManager` `interface`

Native floating depth/stencil attachments and immutable GIS stencil presets.

```ts
interface StencilManager
```

源码定位: [`src/packages/gpu/src/l2/stencil-manager.ts#L17`](../../src/packages/gpu/src/l2/stencil-manager.ts#L17)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `supported` | `property` | `readonly supported: boolean` | Whether the device enabled depth32float-stencil8; unsupported managers allocate nothing. |
| `format` | `property` | `readonly format: typeof STENCIL_DEPTH_FORMAT` | Native combined format; its depth-only aspect is depth32float. |
| `sampleCount` | `property` | `readonly sampleCount: 1 \| 4` | Sample count fixed at construction. |
| `getStencilTexture` | `method` | `getStencilTexture(width: number, height: number): GPUTexture` | Get a borrowed cached attachment. Resize preserves older attachments until explicit release. |
| `createStencilTexture` | `method` | `createStencilTexture(width: number, height: number): TextureHandle` | Allocate an independent attachment, including a managed handle for depth readback. |
| `getStencilAttachment` | `method` | `getStencilAttachment(resource: TextureHandle \| GPUTexture, loadOp?: GPULoadOp): GPURenderPassDepthStencilAttachment` | Get a reusable full-aspect pass attachment with synchronized depth/stencil load operations. |
| `releaseStencilTexture` | `method` | `releaseStencilTexture(resource: TextureHandle \| GPUTexture): void` | Release an owned attachment; repeated calls and foreign resources are harmless. |
| `destroy` | `method` | `destroy(): void` | Release all owned attachments. Discard unsubmitted encoders before calling this method. |
| `presets` | `property` | `readonly presets: { readonly polygonMask: { readonly reference: 1; readonly depthStencilState: GPUDepthStencilState; readonly colorWriteMask: GPUColorWriteFlags; }; readonly terrainDrape: { readonly reference: 2; readonly writeState: GPUDepthStencilState; readonly testState: G…` | Frozen preset states; front and back faces have identical semantics. |

### `StencilOptions` `interface` `@experimental`

Attachment options fixed for a manager's lifetime.

```ts
interface StencilOptions
```

源码定位: [`src/packages/gpu/src/l2/stencil-manager.ts#L11`](../../src/packages/gpu/src/l2/stencil-manager.ts#L11)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `sampleCount` | `property` | `sampleCount?: 1 \| 4` | Must match color attachments; 1 by default, or 4 for native MSAA. |

### `SurfaceConfig` `interface`

当前渲染表面配置的只读快照。
每次 resize 或 DPR 变化后更新。
上层模块读取此对象获取渲染尺寸。

```ts
interface SurfaceConfig
```

源码定位: [`src/packages/gpu/src/l1/surface.ts#L62`](../../src/packages/gpu/src/l1/surface.ts#L62)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `canvas` | `property` | `readonly canvas: HTMLCanvasElement` | Canvas DOM 元素引用。 |
| `devicePixelRatio` | `property` | `readonly devicePixelRatio: number` | 当前生效的设备像素比（已受 maxPixelRatio 限制）。 |
| `width` | `property` | `readonly width: number` | Canvas 逻辑宽度（CSS 像素）。 |
| `height` | `property` | `readonly height: number` | Canvas 逻辑高度（CSS 像素）。 |
| `physicalWidth` | `property` | `readonly physicalWidth: number` | Canvas 物理宽度（设备像素）= width × devicePixelRatio。 |
| `physicalHeight` | `property` | `readonly physicalHeight: number` | Canvas 物理高度（设备像素）= height × devicePixelRatio。 |
| `format` | `property` | `readonly format: GPUTextureFormat` | 当前 Canvas 纹理格式。 |
| `alphaMode` | `property` | `readonly alphaMode: GPUCanvasAlphaMode` | 当前 alpha 混合模式。 |
| `sampleCount` | `property` | `readonly sampleCount: 1 \| 4` | 当前 MSAA 采样数。 |

### `SurfaceInitConfig` `interface`

SurfaceManager 初始化配置。
所有字段均可选——未提供时使用合理的默认值。

```ts
interface SurfaceInitConfig
```

源码定位: [`src/packages/gpu/src/l1/surface.ts#L25`](../../src/packages/gpu/src/l1/surface.ts#L25)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `devicePixelRatio` | `property` | `readonly devicePixelRatio?: number \| 'auto'` | 设备像素比。 - 'auto'（默认）：使用 window.devicePixelRatio - 数字：手动指定（如移动端降质时设为 1.0） |
| `maxPixelRatio` | `property` | `readonly maxPixelRatio?: number` | 最大像素比上限。 限制高 DPI 屏幕的实际渲染分辨率，防止 4K/5K 屏幕的 GPU 负载过高。 默认值 2.0。范围 [1.0, +∞)。 |
| `sampleCount` | `property` | `readonly sampleCount?: 1 \| 4` | MSAA 采样数。 1 = 不使用 MSAA（默认），4 = 4× MSAA。 MSAA 需要额外的 multisample render target 纹理。 |
| `alphaMode` | `property` | `readonly alphaMode?: GPUCanvasAlphaMode` | Canvas 的 alpha 混合模式。 'opaque'（默认）：不透明背景，性能最好。 'premultiplied'：预乘 alpha，支持半透明 Canvas。 |

### `SurfaceManager` `interface`

渲染表面管理器。
管理 Canvas ↔ GPUCanvasContext 的配置、尺寸监听和 MSAA 纹理。

```ts
interface SurfaceManager
```

源码定位: [`src/packages/gpu/src/l1/surface.ts#L107`](../../src/packages/gpu/src/l1/surface.ts#L107)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `initialize` | `method` | `initialize(canvas: HTMLCanvasElement, device: GPUDevice, config?: SurfaceInitConfig): void` | 初始化渲染表面。 配置 GPUCanvasContext、计算 DPR、设置 Canvas 物理尺寸。 |
| `config` | `property` | `readonly config: SurfaceConfig` | 当前表面配置的只读快照。未初始化时抛出。 |
| `getCurrentTexture` | `method` | `getCurrentTexture(): GPUTexture` | 获取当前帧的 Canvas 纹理。 每帧只应调用一次——后续调用返回同一 GPUTexture。 |
| `getCurrentTextureView` | `method` | `getCurrentTextureView(): GPUTextureView` | 获取当前帧的 Canvas 纹理视图。 |
| `getMSAATextureView` | `method` | `getMSAATextureView(): GPUTextureView \| null` | 获取 MSAA 多重采样纹理视图。 仅在 sampleCount > 1 时有效——MSAA 纹理作为 colorAttachment.view， Canvas 纹理作为 colorAttachment.resolveTarget。 |
| `resize` | `method` | `resize(width?: number, height?: number): void` | 手动触发 resize。 更新 Canvas 物理尺寸、重新配置 context、重建 MSAA 纹理、通知回调。 通常由 ResizeObserver 自动触发，也可手动调用。 |
| `startResizeObserver` | `method` | `startResizeObserver(): void` | 启动 ResizeObserver 监听 Canvas 尺寸变化。 当 Canvas 的 content box 尺寸变化时自动调用 resize()。 |
| `stopResizeObserver` | `method` | `stopResizeObserver(): void` | 停止 ResizeObserver。 |
| `startDPRObserver` | `method` | `startDPRObserver(): void` | 启动 DPR（设备像素比）变化监听。 当用户拖动窗口到不同 DPI 屏幕时自动触发 resize。 |
| `stopDPRObserver` | `method` | `stopDPRObserver(): void` | 停止 DPR 监听。 |
| `cssToPhysical` | `method` | `cssToPhysical(cssX: number, cssY: number): [number, number]` | CSS 像素坐标 → 物理像素坐标。 |
| `physicalToCSS` | `method` | `physicalToCSS(physicalX: number, physicalY: number): [number, number]` | 物理像素坐标 → CSS 像素坐标。 |
| `cssToNDC` | `method` | `cssToNDC(cssX: number, cssY: number): [number, number]` | CSS 像素坐标 → NDC（Normalized Device Coordinates）。 NDC 范围：X ∈ [-1, 1], Y ∈ [-1, 1]。 原点左下角（WebGPU 惯例），Y 轴向上。 |
| `getViewport` | `method` | `getViewport(): Viewport` | 获取当前 Viewport 对象（符合 L0 Viewport 类型）。 |
| `onResize` | `method` | `onResize(callback: (config: SurfaceConfig) => void): () => void` | 注册 resize 回调。 每次尺寸变化（包括 DPR 变化）时调用。 |
| `destroy` | `method` | `destroy(): void` | 销毁管理器，清理所有观察者和 GPU 资源。 |

**示例**:

```ts
const surface = createSurfaceManager();
surface.initialize(canvas, device, { sampleCount: 4, maxPixelRatio: 2 });
surface.startResizeObserver();

// 每帧获取当前纹理视图
const view = surface.getCurrentTextureView();
// 如果是 MSAA，获取 MSAA 纹理视图作为 render target
const msaaView = surface.getMSAATextureView();
```

### `TextureHandle` `interface`

GPU 纹理句柄。
封装 GPUTexture 和 GPUTextureView，上层模块通过句柄操作纹理。

```ts
interface TextureHandle
```

源码定位: [`src/packages/gpu/src/l1/texture-manager.ts#L31`](../../src/packages/gpu/src/l1/texture-manager.ts#L31)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 唯一标识符，格式 "tex_{N}"。 |
| `texture` | `property` | `readonly texture: GPUTexture` | 底层 GPUTexture 引用。 |
| `view` | `property` | `readonly view: GPUTextureView` | 预创建的纹理视图。直接传给 BindGroup entries。 |
| `width` | `property` | `readonly width: number` | 纹理宽度（像素）。 |
| `height` | `property` | `readonly height: number` | 纹理高度（像素）。 |
| `format` | `property` | `readonly format: GPUTextureFormat` | 纹理格式。 |

### `TextureManager` `interface`

纹理管理器接口。

```ts
interface TextureManager
```

源码定位: [`src/packages/gpu/src/l1/texture-manager.ts#L113`](../../src/packages/gpu/src/l1/texture-manager.ts#L113)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `create` | `method` | `create(descriptor: GPUTextureDescriptor, label?: string): TextureHandle` | 创建独立纹理。 |
| `release` | `method` | `release(handle: TextureHandle): void` | 释放纹理（销毁 GPU 资源并从跟踪器移除）。 |
| `addToAtlas` | `method` | `addToAtlas(atlasId: string, imageData: ImageBitmap \| HTMLCanvasElement \| OffscreenCanvas \| ImageData, padding?: number): AtlasRegion` | 向 Atlas 添加图像。 使用 Shelf-First-Fit 算法在 Atlas 纹理中找到空闲区域。 |
| `removeFromAtlas` | `method` | `removeFromAtlas(atlasId: string, region: AtlasRegion): void` | 从 Atlas 中移除一个区域（标记为可重用）。 注意：Shelf-First-Fit 不支持完美的空间回收， 移除后的区域可能无法被完全复用。 |
| `getAtlasTexture` | `method` | `getAtlasTexture(atlasId: string): TextureHandle` | 获取 Atlas 的纹理句柄。 |
| `stats` | `property` | `readonly stats: { readonly textureCount: number; readonly totalBytes: number; readonly atlasCount: number; readonly atlasUtilization: Record<string, number>; readonly defragCount: number; readonly fragmentationByAtlas: Record<string, number>; readonly fragmentation: number;…` | 统计信息。 |
| `setAnisotropicConfig` | `method` | `setAnisotropicConfig(config: AnisotropicFilterConfig): void` | 更新各向异性过滤参数；若 `maxAnisotropy` 变化会重建各向异性采样器。 |
| `updatePitchForAnisotropy` | `method` | `updatePitchForAnisotropy(pitchDegrees: number): void` | 按相机 pitch（度）切换标准 / 各向异性瓦片采样器；仅在跨越阈值时产生一次 `__DEV__` 日志。 |
| `getActiveTileSampler` | `method` | `getActiveTileSampler(): GPUSampler` | 返回当前应绑定的瓦片纹理采样器（标准或各向异性）。 |
| `destroyAll` | `method` | `destroyAll(): void` | 销毁所有纹理和 Atlas。 |
| `defragmentAtlas` | `method` | `defragmentAtlas(atlasId?: string): void` | 在空闲时对指定 Atlas 做货架重排与 GPU 子区域拷贝，降低碎片率（O7）。 若未传 `atlasId`，则对所有已存在的 Atlas 依次整理。 |
| `getFragmentation` | `method` | `getFragmentation(): number` | 返回当前 Atlas 集合中的最大碎片率（0 = 无浪费，1 = 整块未用内容意义下最糟）。 公式：`1 - (usedArea / allocatedArea)`，`allocatedArea = width × height`。 |
| `shouldDefragment` | `method` | `shouldDefragment(): boolean` | 是否建议在空闲时执行 defrag：最大碎片率 > 0.3 且自上次 defrag 后 Atlas 有增删改。 |

**示例**:

```ts
const texMgr = createTextureManager(device, memTracker, { defaultAtlasSize: 2048 });
const tex = texMgr.create({ size: { width: 256, height: 256 }, format: 'rgba8unorm', usage: ... });
// ... 使用 tex.texture / tex.view ...
texMgr.release(tex);

// Atlas 使用
const region = texMgr.addToAtlas('icons', imageBitmap, 1);
const atlasTex = texMgr.getAtlasTexture('icons');
```

### `UniformField` `interface`

单个 uniform 字段描述（CPU 布局与 WGSL struct 成员一一对应）。

```ts
interface UniformField
```

源码定位: [`src/packages/gpu/src/l2/uniform-layout.ts#L31`](../../src/packages/gpu/src/l2/uniform-layout.ts#L31)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `name` | `property` | `readonly name: string` | 字段名（WGSL struct 成员名，须为合法标识符） |
| `type` | `property` | `readonly type: UniformFieldType` | WGSL 类型 |

### `UniformLayout` `interface`

从模块 uniform 声明聚合后的布局摘要（CPU 上传与 Pipeline 创建共用）。

```ts
interface UniformLayout
```

源码定位: [`src/packages/gpu/src/l2/shader-types.ts#L111`](../../src/packages/gpu/src/l2/shader-types.ts#L111)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `bindGroupLayouts` | `property` | `readonly bindGroupLayouts: GPUBindGroupLayoutDescriptor[]` | 与 `AssembledShader` 一致的布局描述数组 |
| `perFrameUniforms` | `property` | `readonly perFrameUniforms: ShaderUniformDeclaration[]` | 归类为每帧更新的 uniform 声明 |
| `perLayerUniforms` | `property` | `readonly perLayerUniforms: ShaderUniformDeclaration[]` | 归类为每图层更新的 uniform 声明 |
| `perObjectUniforms` | `property` | `readonly perObjectUniforms: ShaderUniformDeclaration[]` | 归类为每对象更新的 uniform 声明 |
| `perFrameBufferSize` | `property` | `readonly perFrameBufferSize: number` | 每帧 uniform 缓冲字节数（无额外字段时为 0） |
| `perLayerBufferSize` | `property` | `readonly perLayerBufferSize: number` | 每图层 uniform 缓冲字节数 |
| `perObjectBufferSize` | `property` | `readonly perObjectBufferSize: number` | 每对象 uniform 缓冲字节数 |

### `UniformLayoutBuilder` `interface`

无状态可复用的 Uniform 布局构建器（先 `addField` 再 `build`）。

```ts
interface UniformLayoutBuilder
```

源码定位: [`src/packages/gpu/src/l2/uniform-layout.ts#L88`](../../src/packages/gpu/src/l2/uniform-layout.ts#L88)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `addField` | `method` | `addField(name: string, type: UniformFieldType): this` | 追加单个字段（重复名称由实现拒绝） |
| `addFromModule` | `method` | `addFromModule(module: ShaderModuleDefinition): this` | 自 `ShaderModuleDefinition.uniformDeclarations` 批量追加 |
| `build` | `method` | `build(group: number, binding: number): ComputedUniformLayout` | 根据当前字段生成布局与 WGSL 片段 |
| `createWriter` | `method` | `createWriter(layout: ComputedUniformLayout): UniformWriter` | 基于布局创建写入器 |
| `reset` | `method` | `reset(): this` | 清空已登记字段，便于下一缓冲 |

### `UniformWriter` `interface`

CPU 侧按字段名写入 `ArrayBuffer`，与 `ComputedUniformLayout.offsets` 对齐。

```ts
interface UniformWriter
```

源码定位: [`src/packages/gpu/src/l2/uniform-layout.ts#L62`](../../src/packages/gpu/src/l2/uniform-layout.ts#L62)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `buffer` | `property` | `readonly buffer: ArrayBuffer` | 底层字节缓冲 |
| `view` | `property` | `readonly view: DataView` | 按字段偏移写入的 `DataView` |
| `setFloat` | `method` | `setFloat(name: string, value: number): this` | 写入 32 位浮点标量 |
| `setInt` | `method` | `setInt(name: string, value: number): this` | 写入 32 位有符号整型 |
| `setUint` | `method` | `setUint(name: string, value: number): this` | 写入 32 位无符号整型 |
| `setVec2` | `method` | `setVec2(name: string, x: number, y: number): this` | 写入二维浮点向量 |
| `setVec3` | `method` | `setVec3(name: string, x: number, y: number, z: number): this` | 写入三维浮点向量 |
| `setVec4` | `method` | `setVec4(name: string, x: number, y: number, z: number, w: number): this` | 写入四维浮点向量 |
| `setMat4` | `method` | `setMat4(name: string, m: Mat4f): this` | 写入 4×4 矩阵（列主序 16 元） |
| `getData` | `method` | `getData(): ArrayBuffer` | 返回可上传 GPU 的缓冲副本 |

### `WGSLTemplates` `interface`

内置 WGSL 模板与模块化片段集合。
ShaderAssembler 读取本对象中的字符串，替换 {{PLACEHOLDER}} 后生成最终源码。

```ts
interface WGSLTemplates
```

源码定位: [`src/packages/gpu/src/l2/wgsl-templates.ts#L34`](../../src/packages/gpu/src/l2/wgsl-templates.ts#L34)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `vertexTemplate` | `property` | `readonly vertexTemplate: string` | 顶点着色器主模板（含 {{PROJECTION_MODULE}} 等占位符与 HOOK 注释） |
| `fragmentTemplate` | `property` | `readonly fragmentTemplate: string` | 片元着色器主模板（含 {{PER_LAYER_UNIFORMS}}、{{STYLE_MODULE}} 等） |
| `computeTemplates` | `property` | `readonly computeTemplates: Record<string, string>` | 计算着色器模板：键为任务 id（如 `frustumCull`、`depthSort`） |
| `projectionModules` | `property` | `readonly projectionModules: Record<string, string>` | 投影模块：`mercator` \| `globe` \| `ortho`，须实现 `projectPosition` |
| `geometryModules` | `property` | `readonly geometryModules: Record<string, string>` | 几何模块：`point` \| `line` \| `polygon`，须实现 `processVertex` |
| `styleModules` | `property` | `readonly styleModules: Record<string, string>` | 样式模块：`fill_solid` \| `fill_gradient` \| `stroke`，须实现 `computeColor` |
| `featureModules` | `property` | `readonly featureModules: Record<string, string>` | 特性模块：`logDepth` \| `splitDouble` \| `sdf_line` \| `msdf_text`（辅助函数片段） |

### `AtmosphereLUTName` `type`

Stable texture identities shared by the renderer and debug views.

```ts
type AtmosphereLUTName = GlobeAtmosphereLUTDebugName
```

源码定位: [`src/packages/gpu/src/l2/atmosphere-luts.ts#L13`](../../src/packages/gpu/src/l2/atmosphere-luts.ts#L13)

### `BuiltinComputeTask` `type`

内置计算任务类型枚举（与 FrameGraph / 文档约定一致）。

```ts
type BuiltinComputeTask = | 'frustum-cull' | 'depth-sort' | 'label-collision' | 'point-cluster' | 'terrain-tessellation'
```

源码定位: [`src/packages/gpu/src/l2/compute-pass.ts#L55`](../../src/packages/gpu/src/l2/compute-pass.ts#L55)

### `GlobeFramePipelineKind` `type`

Actual scene stages; physical atmosphere replaces the baseline shell in S2.

```ts
type GlobeFramePipelineKind = 'gbuffer' | 'sky' | 'atmosphere' | 'lighting' | 'display'
```

源码定位: [`src/packages/gpu/src/l2/globe-deferred-shaders.ts#L35`](../../src/packages/gpu/src/l2/globe-deferred-shaders.ts#L35)

### `GPUResourceType` `type`

GPU 资源类型枚举，用于 enforceBudget 中的淘汰优先级

```ts
type GPUResourceType = 'buffer' | 'texture' | 'pipeline' | 'bindGroup' | 'querySet'
```

源码定位: [`src/packages/gpu/src/l1/memory-tracker.ts#L19`](../../src/packages/gpu/src/l1/memory-tracker.ts#L19)

### `PickingEngineInstance` `type`

Picking surfaces use physical pixels; CSS dimensions default to the same values.

```ts
type PickingEngineInstance = PickingEngine & { resizePickingTarget(width: number, height: number, cssWidth?: number, cssHeight?: number): void; }
```

源码定位: [`src/packages/gpu/src/l2/picking-engine.ts#L166`](../../src/packages/gpu/src/l2/picking-engine.ts#L166)

### `RenderPassType` `type`

RenderGraph 支持的 Pass 种类。
- compute：计算着色器（剔除 / 排序 / 碰撞等）
- render：常规几何渲染（可带 projection 分组合并）
- composite：多投影或离屏合成
- postprocess：全屏后处理（Bloom / ToneMapping 等）
- screen：最终呈现至 swapchain

```ts
type RenderPassType = 'compute' | 'render' | 'composite' | 'postprocess' | 'screen'
```

源码定位: [`src/packages/gpu/src/l2/render-graph.ts#L92`](../../src/packages/gpu/src/l2/render-graph.ts#L92)

### `ShaderHookPoint` `type`

扩展注入点（与 wgsl-templates 中 `// HOOK:` 注释对齐，含别名映射）。

```ts
type ShaderHookPoint = | 'vertex_position_before_projection' | 'vertex_position_after_projection' | 'vertex_output_custom' | 'fragment_color_before_style' | 'fragment_color_after_style' | 'fragment_discard' | 'fragment_alpha' | 'compute_visibility' | 'compute_sort_key'
```

源码定位: [`src/packages/gpu/src/l2/shader-types.ts#L14`](../../src/packages/gpu/src/l2/shader-types.ts#L14)

### `ShaderModuleType` `type`

着色器模块大类：投影 / 几何 / 样式 / 特性片段。

```ts
type ShaderModuleType = 'projection' | 'geometry' | 'style' | 'feature'
```

源码定位: [`src/packages/gpu/src/l2/shader-types.ts#L9`](../../src/packages/gpu/src/l2/shader-types.ts#L9)

### `UniformFieldType` `type`

WGSL uniform 标量/向量/矩阵字段类型（与 WGSL 对齐规则一致）。

```ts
type UniformFieldType = | 'f32' | 'i32' | 'u32' | 'vec2f' | 'vec2i' | 'vec2u' | 'vec3f' | 'vec3i' | 'vec3u' | 'vec4f' | 'vec4i' | 'vec4u' | 'mat3x3f' | 'mat4x4f'
```

源码定位: [`src/packages/gpu/src/l2/uniform-layout.ts#L12`](../../src/packages/gpu/src/l2/uniform-layout.ts#L12)

### `FrameStats` `interface` re-exported from `@gis-forge/core`

Independent frozen frame snapshot; later GPU completion changes only future snapshots.

```ts
interface FrameStats
```

源码定位: [`src/packages/core/src/types/render-stats.ts#L25`](../../src/packages/core/src/types/render-stats.ts#L25)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `frameIndex` | `property` | `readonly frameIndex: number` | Caller-supplied frame index; discarded attempts do not replace the latest successful frame. |
| `frameDurationMs` | `property` | `readonly frameDurationMs: number` | CPU time between beginFrame and endFrame, in milliseconds. |
| `gpuDurationMs` | `property` | `readonly gpuDurationMs?: number` | Sum of measured non-overlapping native pass intervals; excludes copies and query resolve. |
| `gpuTimingStatus` | `property` | `readonly gpuTimingStatus: GPUTimingStatus` | Availability of GPU timing for the complete frame. |
| `gpuTimingError` | `property` | `readonly gpuTimingError: string \| null` | Failure details or the reason a full measurement is unavailable. |
| `drawCallCount` | `property` | `readonly drawCallCount: number` | Known draw commands, including draws executed from observed bundles. |
| `drawCallsComplete` | `property` | `readonly drawCallsComplete: boolean` | False when an opaque external bundle prevents an exact total. |
| `triangleCount` | `property` | `readonly triangleCount: number` | Triangles explicitly reported with recordDrawCall; not inferred from opaque pipelines. |
| `instanceCount` | `property` | `readonly instanceCount: number` | Instances explicitly reported with recordDrawCall. |
| `geometryCountsComplete` | `property` | `readonly geometryCountsComplete: boolean` | False when automatically observed draws lack explicit geometry annotations. |
| `passCount` | `property` | `readonly passCount: number` | Actual native render/compute passes, or manually reported passes. |
| `textureUploadBytes` | `property` | `readonly textureUploadBytes: number` | Explicitly reported texture upload bytes. |
| `bufferUploadBytes` | `property` | `readonly bufferUploadBytes: number` | Explicitly reported buffer upload bytes. |
| `tileLoadsInFlight` | `property` | `readonly tileLoadsInFlight: number` | Tile requests reported by the scene. |
| `visibleTileCount` | `property` | `readonly visibleTileCount: number` | Visible tiles reported by the scene. |
| `visibleLabelCount` | `property` | `readonly visibleLabelCount: number` | Visible labels reported by the scene. |
| `visibleFeatureCount` | `property` | `readonly visibleFeatureCount: number` | Visible features reported by the scene. |
| `passes` | `property` | `readonly passes: readonly RenderPassStats[]` | Logical graph node statistics in execution order. |

### `PostEffectSubmission` `interface` `@experimental` re-exported from `@gis-forge/core`

One encoding's ownership, handed to the actual queue submitter.

```ts
interface PostEffectSubmission
```

源码定位: [`src/packages/core/src/types/render-submission.ts#L2`](../../src/packages/core/src/types/render-submission.ts#L2)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `submitted` | `method` | `submitted(): Promise<void>` | Call after queue.submit; resolves when this encoding's resources can be reused. |
| `discard` | `method` | `discard(): void` | Discard commands that will never be submitted; repeat calls within the lease are harmless. |

### `RenderPassStats` `interface` re-exported from `@gis-forge/core`

Immutable statistics for one logical graph node, which may encode several native passes.

```ts
interface RenderPassStats
```

源码定位: [`src/packages/core/src/types/render-stats.ts#L11`](../../src/packages/core/src/types/render-stats.ts#L11)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | Logical graph node or legacy timer label. |
| `cpuDurationMs` | `property` | `readonly cpuDurationMs: number` | Synchronous callback encoding duration in milliseconds. |
| `gpuDurationMs` | `property` | `readonly gpuDurationMs: number \| null` | Sum of this node's measured native pass durations; null unless all are available. |
| `drawCallCount` | `property` | `readonly drawCallCount: number` | Direct, indirect and observed bundle draw commands; excludes dispatches. |
| `indirectDrawCallCount` | `property` | `readonly indirectDrawCallCount: number` | Draw commands whose geometry counts reside in GPU buffers. |
| `dispatchCount` | `property` | `readonly dispatchCount: number` | Compute dispatch commands, including indirect dispatches. |
| `renderPassCount` | `property` | `readonly renderPassCount: number` | Native render passes opened by this node. |
| `computePassCount` | `property` | `readonly computePassCount: number` | Native compute passes opened by this node. |
| `untrackedBundleCount` | `property` | `readonly untrackedBundleCount: number` | Executions of opaque bundles created outside the observed device. |
| `gpuTimingStatus` | `property` | `readonly gpuTimingStatus: GPUTimingStatus` | Whether this node has a complete GPU duration. |

### `GPUTimingStatus` `type` re-exported from `@gis-forge/core`

Availability of an actual timestamp measurement; unavailable is never a zero-duration sample.

```ts
type GPUTimingStatus = 'unavailable' | 'pending' | 'ready' | 'busy' | 'incomplete' | 'error'
```

源码定位: [`src/packages/core/src/types/render-stats.ts#L2`](../../src/packages/core/src/types/render-stats.ts#L2)
