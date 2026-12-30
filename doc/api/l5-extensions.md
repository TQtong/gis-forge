# GIS-Forge API 参考 — L5 扩展、交互、后处理与数据源

> EP1–EP6 扩展注册表与生命周期、绘制/量测/编辑交互、WebGPU 后处理与 OGC/云原生数据源。

> 本文档由 `npm run docs:api`（`scripts/generate-api-docs.ts`）直接基于 TypeScript 源码 AST 自动生成，禁止手动篡改。

## 包索引

| 包名 | 架构层 | 公共符号数 | 职责说明 |
| --- | --- | ---: | --- |
| [`@gis-forge/extensions`](#gis-forgeextensions) | `L5` | 74 | EP1–EP6 扩展点注册表、生命周期沙箱、错误隔离与后处理链 |
| [`@gis-forge/interaction-draw`](#gis-forgeinteraction-draw) | `L5` | 8 | 矢量要素交互绘制工具（点、折线、多边形与吸附预览） |
| [`@gis-forge/interaction-edit`](#gis-forgeinteraction-edit) | `L5` | 6 | 几何顶点拖拽编辑、增删节点与撤销重做交互工具 |
| [`@gis-forge/interaction-measure`](#gis-forgeinteraction-measure) | `L5` | 11 | 基于 WGS84 椭球测地线的距离与面积交互量测工具 |
| [`@gis-forge/interaction-select`](#gis-forgeinteraction-select) | `L5` | 8 | 点选、框选与套索要素选择交互工具 |
| [`@gis-forge/interaction-split`](#gis-forgeinteraction-split) | `L5` | 4 | 多视图卷帘对比与双屏联动分屏交互组件 |
| [`@gis-forge/postprocess-bloom`](#gis-forgepostprocess-bloom) | `L5` | 3 | HDR 泛光（Bloom）WebGPU 后处理渲染通道 |
| [`@gis-forge/postprocess-ssao`](#gis-forgepostprocess-ssao) | `L5` | 3 | 屏幕空间环境光遮蔽（SSAO）WebGPU 后处理通道 |
| [`@gis-forge/postprocess-shadow`](#gis-forgepostprocess-shadow) | `L5` | 3 | 级联阴影贴图（CSM）与 PCF 软阴影后处理通道 |
| [`@gis-forge/postprocess-fog`](#gis-forgepostprocess-fog) | `L5` | 4 | 基于 Reversed-Z 深度的距离雾与高度雾后处理通道 |
| [`@gis-forge/postprocess-dof`](#gis-forgepostprocess-dof) | `L5` | 4 | 景深虚化（Depth of Field）WebGPU 后处理通道 |
| [`@gis-forge/postprocess-outline`](#gis-forgepostprocess-outline) | `L5` | 3 | 要素高亮描边（Outline）后处理通道 |
| [`@gis-forge/source-wmts`](#gis-forgesource-wmts) | `L5` | 12 | OGC WMTS 瓦片地图服务数据源适配器 |
| [`@gis-forge/source-wms`](#gis-forgesource-wms) | `L5` | 10 | OGC WMS 动态出图服务数据源适配器 |
| [`@gis-forge/source-wfs`](#gis-forgesource-wfs) | `L5` | 8 | OGC WFS 矢量要素查询与分页加载数据源 |
| [`@gis-forge/source-pmtiles`](#gis-forgesource-pmtiles) | `L5` | 13 | 单文件云原生 PMTiles HTTP Range 瓦片数据源 |
| [`@gis-forge/source-cog`](#gis-forgesource-cog) | `L5` | 5 | 云优化 GeoTIFF（COG）流式影像与高程数据源 |
| [`@gis-forge/source-realtime`](#gis-forgesource-realtime) | `L5` | 4 | WebSocket / SSE 实时流式动态目标数据源 |

---

## `@gis-forge/extensions`

- **架构层**: `L5`（分组 `L5`）
- **入口文件**: [`src/packages/extensions/src/index.ts`](../../src/packages/extensions/src/index.ts)
- **职责**: EP1–EP6 扩展点注册表、生命周期沙箱、错误隔离与后处理链

### `ExtensionInteractionError` `class`

扩展交互模块内部错误（结构化，便于上层映射为 `GeoForgeError`）。

```ts
class ExtensionInteractionError extends Error
```

源码定位: [`src/packages/extensions/src/custom-interaction.ts#L13`](../../src/packages/extensions/src/custom-interaction.ts#L13)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `code` | `property` | `readonly code: string` | 错误码（稳定枚举字符串）。 |
| `context` | `property` | `readonly context: Record<string, unknown>` | 附加上下文（调试与遥测）。 |
| `constructor` | `constructor` | `constructor(code: string, message: string, context: Record<string, unknown> = {})` |  |

### `L5Error` `class`

L5 内部结构化错误（上层可映射为统一 `GeoForgeError`）。

```ts
class L5Error extends Error
```

源码定位: [`src/packages/extensions/src/index.ts#L29`](../../src/packages/extensions/src/index.ts#L29)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `code` | `property` | `readonly code: string` | 稳定错误码。 |
| `context` | `property` | `readonly context: Record<string, unknown>` | 调试上下文。 |
| `constructor` | `constructor` | `constructor(code: string, message: string, context: Record<string, unknown> = {})` |  |

### `PostProcessChain` `class` `@experimental`

Manage registered EP5 passes with asynchronous setup and stable frame-graph callbacks.

```ts
class PostProcessChain
```

源码定位: [`src/packages/extensions/src/postprocess-chain.ts#L60`](../../src/packages/extensions/src/postprocess-chain.ts#L60)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(registry: ExtensionRegistry, lifecycle: ExtensionLifecycle, context: Pick<PostProcessContext, 'device' \| 'format' \| 'depthFormat'>, makeScope: () => RenderResourceScope, targets: readonly PostProcessTarget[] = [])` | Attach to an existing registry and initialize its registered passes. |
| `version` | `getter` | `get version(): number` | Configuration/registry revision for temporal invalidation. |
| `hasEnabledPasses` | `getter` | `get hasEnabledPasses(): boolean` | Whether a ready requested pass can actually be suspended. |
| `isReadyAndEnabled` | `method` | `isReadyAndEnabled(id: string): boolean` | Check one pass without allocating a status snapshot; used by frame-time projection gates. |
| `setBudgetEnabled` | `method` | `setBudgetEnabled(enabled: boolean): void` | Suspend or restore the group without invoking user setters. |
| `prepare` | `method` | `prepare(width: number, height: number): readonly PostProcessEncoder[]` | Resize ready passes and return a stable, sorted list of active encoders. |
| `reenable` | `method` | `async reenable(id: string): Promise<boolean>` | Retry a failed setup or manually reenable a callback-disabled pass. |
| `setEnabled` | `method` | `setEnabled(id: string, enabled: boolean): boolean` | Invoke an enabled-state change through the error boundary. |
| `setUniform` | `method` | `setUniform(id: string, name: string, value: number \| readonly number[]): boolean` | Update a ready pass uniform through lifecycle isolation. |
| `getUniform` | `method` | `getUniform(id: string, name: string): number \| readonly number[] \| undefined` | Read a copied uniform value. |
| `getStatus` | `method` | `getStatus(): readonly PostProcessStatus[]` | Return independent status snapshots. |
| `captureTargets` | `method` | `captureTargets(): readonly PostProcessTarget[]` | Capture successful controls for resource recovery, without GPU references. |
| `destroy` | `method` | `destroy(): void` | Detach registry events and cancel every owned pass. |

**示例**:

```ts
const chain = new PostProcessChain(registry, lifecycle, context, makeScope);
```

### `cloudLayerToKm` `function` `@internal`

Convert one validated layer's SI dimensions to the kilometre ABI used by WGSL.

```ts
function cloudLayerToKm(layer: CloudLayerOptions): readonly [number, number, number, number]
```

源码定位: [`src/packages/extensions/src/globe-cloud-pass.ts#L89`](../../src/packages/extensions/src/globe-cloud-pass.ts#L89)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `layer` | `CloudLayerOptions` | 必填 | Normalized cloud layer. |

**返回值**: `readonly [number, number, number, number]` — Four packed values: bottom altitude, thickness, density and coverage.

**示例**:

```ts
cloudLayerToKm(layer);
```

### `cloudLayerToUniformRows` `function` `@internal`

Pack one reference-compatible layer into the four vec4 rows consumed by WGSL.

```ts
function cloudLayerToUniformRows(layer: CloudLayerOptions): Readonly<{ readonly layer: readonly [number, number, number, number]; readonly shape: readonly [number, number, number, number]; readonly profile: readonly [number, number, number, number]; readonly weather: readonly [number, number, number, number]; }>
```

源码定位: [`src/packages/extensions/src/globe-cloud-pass.ts#L99`](../../src/packages/extensions/src/globe-cloud-pass.ts#L99)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `layer` | `CloudLayerOptions` | 必填 | Normalized cloud layer. |

**返回值**: `Readonly<{ readonly layer: readonly [number, number, number, number]; readonly shape: readonly [number, number, number, number]; readonly profile: readonly [number, number, number, number]; readonly weather: readonly [number, number, number, number]; }>` — Layer, shape, density-profile and weather rows.

**示例**:

```ts
cloudLayerToUniformRows(layer).weather[1] === 0;
```

### `createDisabledShaderHookCondition` `function`

返回一个恒为禁用的 `enableCondition`，用于临时停用钩子而不卸载注册。

```ts
function createDisabledShaderHookCondition(): () => boolean
```

源码定位: [`src/packages/extensions/src/shader-hook.ts#L67`](../../src/packages/extensions/src/shader-hook.ts#L67)

**返回值**: `() => boolean` — 返回 `false` 的函数引用

**示例**:

```ts
const hook: ShaderHookDefinition = {
  hookPoint: 'fragment_color_after_style',
  wgslCode: 'color = vec4<f32>(0.0);',
  enableCondition: createDisabledShaderHookCondition(),
};
```

### `createExtensionLifecycle` `function`

创建生命周期管理器：与给定 `registry` 协作完成 `instantiate`。

```ts
function createExtensionLifecycle(registry: ExtensionRegistry): ExtensionLifecycle
```

源码定位: [`src/packages/extensions/src/index.ts#L299`](../../src/packages/extensions/src/index.ts#L299)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `registry` | `ExtensionRegistry` | 必填 | 已创建的扩展注册表 |

**返回值**: `ExtensionLifecycle` — `ExtensionLifecycle` 实现

**示例**:

```ts
const r = createExtensionRegistry();
const life = createExtensionLifecycle(r);
await life.instantiate('projection', 'mercator', {});
```

### `createExtensionRegistry` `function`

创建空注册表：线程安全假设为单线程主线程（WebGPU 约定）。

```ts
function createExtensionRegistry(): ExtensionRegistry
```

源码定位: [`src/packages/extensions/src/index.ts#L77`](../../src/packages/extensions/src/index.ts#L77)

**返回值**: `ExtensionRegistry` — `ExtensionRegistry` 实现

**示例**:

```ts
const r = createExtensionRegistry();
r.has('layer', 'x'); // false
```

### `createGlobeCloudPass` `function` `@experimental`

Create a complete, resource-scoped procedural cloud pass.

```ts
function createGlobeCloudPass(getOptions: () => GlobeEffectsOptions, assetUrls: GlobeCloudAssetUrls = DEFAULT_CLOUD_ASSETS): PostProcessPass
```

源码定位: [`src/packages/extensions/src/globe-cloud-pass.ts#L123`](../../src/packages/extensions/src/globe-cloud-pass.ts#L123)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `getOptions` | `() => GlobeEffectsOptions` | 必填 | Reads the immutable effects snapshot for each borrowed frame. |
| `assetUrls` | `GlobeCloudAssetUrls` | 可选 | Offline asset URLs; defaults to the bundled `/3d-effects/clouds` set. |

**返回值**: `PostProcessPass` — EP5 pass instance.

**示例**:

```ts
registry.registerPostProcess(CLOUD_ID, () => createGlobeCloudPass(() => effects.current));
```

### `createGlobeContactShadowPass` `function` `@experimental`

Create a lifecycle-safe contact shadow pass.

```ts
function createGlobeContactShadowPass(): PostProcessPass
```

源码定位: [`src/packages/extensions/src/globe-contact-shadow-pass.ts#L12`](../../src/packages/extensions/src/globe-contact-shadow-pass.ts#L12)

**返回值**: `PostProcessPass` — EP5 pass using color and depth attachments.

**示例**:

```ts
createGlobeContactShadowPass();
```

### `createGlobeCSMPass` `function` `@experimental`

Create the production object-CSM receiver for a caller-owned shadow resource provider.

```ts
function createGlobeCSMPass(getResources: () => GlobeCSMResources): PostProcessPass
```

源码定位: [`src/packages/extensions/src/globe-csm-pass.ts#L22`](../../src/packages/extensions/src/globe-csm-pass.ts#L22)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `getResources` | `() => GlobeCSMResources` | 必填 | Reads current generation resources. |

**返回值**: `PostProcessPass` — EP5 pass.

**示例**:

```ts
createGlobeCSMPass(() => resources);
```

### `createGlobeOpticsPass` `function` `@experimental`

Create a resource-scoped built-in optics pass.

```ts
function createGlobeOpticsPass(getOptions: () => GlobeEffectsOptions): PostProcessPass
```

源码定位: [`src/packages/extensions/src/globe-optics-pass.ts#L28`](../../src/packages/extensions/src/globe-optics-pass.ts#L28)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `getOptions` | `() => GlobeEffectsOptions` | 必填 | Reads the current immutable effects target. |

**返回值**: `PostProcessPass` — EP5 pass instance.

**示例**:

```ts
registry.registerPostProcess('globe-optics', () => createGlobeOpticsPass(() => state.current));
```

### `createGlobeTAAPass` `function` `@experimental`

Create a full-resolution temporal antialiasing pass.

```ts
function createGlobeTAAPass(): PostProcessPass
```

源码定位: [`src/packages/extensions/src/globe-taa-pass.ts#L28`](../../src/packages/extensions/src/globe-taa-pass.ts#L28)

**返回值**: `PostProcessPass` — EP5 pass with three complete independent history channels.

**示例**:

```ts
registry.registerPostProcess('globe-taa', () => createGlobeTAAPass());
```

### `createInteractionManager` `function` `@stable`

创建交互管理器实例。

```ts
function createInteractionManager(options?: InteractionManagerOptions): InteractionManager
```

源码定位: [`src/packages/extensions/src/interaction-manager.ts#L360`](../../src/packages/extensions/src/interaction-manager.ts#L360)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `InteractionManagerOptions` | 可选 | 注册表与可选上下文 |

**返回值**: `InteractionManager`

**示例**:

```ts
const mgr = createInteractionManager({ registry });
mgr.setDefaultTool('pan', {});
mgr.handleWheel(new WheelEvent('wheel'));
```

### `createInvalidProjectionModule` `function`

返回恒等失败占位投影：仅在调试中使用，`project`/`unproject` 返回 NaN 对。

```ts
function createInvalidProjectionModule(id: string): ProjectionModule
```

源码定位: [`src/packages/extensions/src/custom-projection.ts#L105`](../../src/packages/extensions/src/custom-projection.ts#L105)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | `string` | 必填 | 模块 id |

**返回值**: `ProjectionModule` — 无效但结构完整的 `ProjectionModule`

**示例**:

```ts
const p = createInvalidProjectionModule('null-proj');
const xy = p.project(0, 0);
console.assert(Number.isNaN(xy[0]));
```

### `createMapPointerEvent` `function`

由 DOM `PointerEvent` 与拾取结果构造 `MapPointerEvent`。

```ts
function createMapPointerEvent(ev: PointerEvent, lngLat: [number, number], features: readonly any[]): MapPointerEvent
```

源码定位: [`src/packages/extensions/src/custom-interaction.ts#L277`](../../src/packages/extensions/src/custom-interaction.ts#L277)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `ev` | `PointerEvent` | 必填 | 原始指针事件 |
| `lngLat` | `[number, number]` | 必填 | 已变换的经纬度 |
| `features` | `readonly any[]` | 必填 | 查询结果要素 |

**返回值**: `MapPointerEvent` — 包装后的事件对象

**示例**:

```ts
const ev = new PointerEvent('pointerdown');
const m = createMapPointerEvent(ev, [0, 0], []);
```

### `createNoOpCustomLayer` `function`

创建一个空操作的占位 `CustomLayer`，用于测试或作为默认实现的起点。

```ts
function createNoOpCustomLayer(id: string): CustomLayer
```

源码定位: [`src/packages/extensions/src/custom-layer.ts#L122`](../../src/packages/extensions/src/custom-layer.ts#L122)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | `string` | 必填 | 图层 id |

**返回值**: `CustomLayer` — 不可见、无绘制的自定义图层实例

**示例**:

```ts
const layer = createNoOpCustomLayer('debug-empty');
layer.onAdd(ctx as CustomLayerContext);
layer.render(encoder as GPURenderPassEncoder, {});
layer.onRemove();
```

### `createNoOpDataSource` `function`

创建一个最小占位数据源：元数据为全局 WGS84 边界，不加载任何瓦片。

```ts
function createNoOpDataSource(id: string): DataSource
```

源码定位: [`src/packages/extensions/src/custom-source.ts#L160`](../../src/packages/extensions/src/custom-source.ts#L160)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | `string` | 必填 | 数据源 id |

**返回值**: `DataSource` — 仅用于测试装配的 `DataSource`

**示例**:

```ts
const src = createNoOpDataSource('empty');
await src.initialize({ services: {} } as SourceContext);
const meta = await src.getMetadata();
console.assert(meta.crs === 'EPSG:4326');
src.destroy();
```

### `createNoOpInteractionTool` `function`

最小可用的占位交互工具：空事件订阅，用于测试 `InteractionManager`。

```ts
function createNoOpInteractionTool(id: string, name: string): InteractionTool
```

源码定位: [`src/packages/extensions/src/custom-interaction.ts#L318`](../../src/packages/extensions/src/custom-interaction.ts#L318)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | `string` | 必填 | 工具 id |
| `name` | `string` | 必填 | 显示名 |

**返回值**: `InteractionTool` — 满足 `InteractionTool` 的实例

**示例**:

```ts
const t = createNoOpInteractionTool('noop', 'NoOp');
t.activate(createStubInteractionContext());
t.deactivate();
```

### `createNoOpPostProcessPass` `function` `@experimental`

Create a disabled identity pass; enabling it copies each input RGBA texel to output.
Setup requires the host's typed ShaderAssembler and PipelineCache and must be awaited.
No intermediate textures, buffers, samplers or uniforms are needed. The host bypasses disabled passes.

```ts
function createNoOpPostProcessPass(id: string): PostProcessPass
```

源码定位: [`src/packages/extensions/src/noop-postprocess.ts#L50`](../../src/packages/extensions/src/noop-postprocess.ts#L50)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | `string` | 必填 | Pass id; an empty id retains the historical `noop-post` fallback. |

**返回值**: `PostProcessPass` — Independent pass with device-owned shared shader/pipeline descriptions.

**示例**:

```ts
const pass = createNoOpPostProcessPass('copy'); await pass.setup(context); pass.setEnabled(true);
```

### `createStubInteractionContext` `function`

构造用于 `activate` 的最小桩 `InteractionContext`（仅当引擎尚未注入真实上下文时使用）。

```ts
function createStubInteractionContext(): InteractionContext
```

源码定位: [`src/packages/extensions/src/custom-interaction.ts#L220`](../../src/packages/extensions/src/custom-interaction.ts#L220)

**返回值**: `InteractionContext` — 可安全调用但无实际副作用的上下文

**示例**:

```ts
const ctx = createStubInteractionContext();
tool.activate(ctx);
```

### `getCloudQualityBudget` `function` `@experimental`

Return the bounded ray-march budget used by a requested effects quality.

```ts
function getCloudQualityBudget(quality: GlobeEffectsQuality): Readonly<{ samples: number; lightSamples: number }>
```

源码定位: [`src/packages/extensions/src/globe-cloud-pass.ts#L78`](../../src/packages/extensions/src/globe-cloud-pass.ts#L78)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `quality` | `GlobeEffectsQuality` | 必填 | Requested quality. |

**返回值**: `Readonly<{ samples: number; lightSamples: number }>` — Main and light sample counts.

**示例**:

```ts
getCloudQualityBudget('medium').samples === 96;
```

### `initializeL5` `function`

初始化 L5：构造注册表、生命周期与绑定 Registry 的交互管理器。

```ts
function initializeL5(): L5Context
```

源码定位: [`src/packages/extensions/src/index.ts#L588`](../../src/packages/extensions/src/index.ts#L588)

**返回值**: `L5Context` — 聚合上下文

**示例**:

```ts
const l5 = initializeL5();
l5.registry.registerLayer('x', () => createNoOpCustomLayer('x'));
```

### `isShaderHookPoint` `function`

校验 `ShaderHookPoint` 是否为九个合法字面量之一（用于运行时配置防御）。

```ts
function isShaderHookPoint(value: string): value is ShaderHookPoint
```

源码定位: [`src/packages/extensions/src/shader-hook.ts#L85`](../../src/packages/extensions/src/shader-hook.ts#L85)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `value` | `string` | 必填 | 待校验字符串 |

**返回值**: `value is ShaderHookPoint` — 是否为合法枚举值

**示例**:

```ts
if (!isShaderHookPoint(userInput)) throw new Error('bad hook');
```

### `BBox2DLike` `interface`

轴对齐经纬度边界（度）。west/east 可能跨越反子午线，由 `antimeridianHandling` 解释。

```ts
interface BBox2DLike
```

源码定位: [`src/packages/extensions/src/custom-projection.ts#L13`](../../src/packages/extensions/src/custom-projection.ts#L13)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `west` | `property` | `west: number` | 西边界经度（度，通常为 [-180,180] 区间内的最小值语义）。 |
| `south` | `property` | `south: number` | 南边界纬度（度）。 |
| `east` | `property` | `east: number` | 东边界经度（度）。 |
| `north` | `property` | `north: number` | 北边界纬度（度）。 |

### `CustomLayer` `interface`

用户实现的自定义图层实例接口。

```ts
interface CustomLayer
```

源码定位: [`src/packages/extensions/src/custom-layer.ts#L54`](../../src/packages/extensions/src/custom-layer.ts#L54)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 图层唯一标识（与样式、调试、拾取键一致）。 |
| `type` | `property` | `readonly type: 'custom'` | 判别字段：固定为 `custom` 以参与图层分支。 |
| `onAdd` | `method` | `onAdd(context: CustomLayerContext): void` | 图层加入场景时调用一次，用于创建 GPU 资源、注册管线。 |
| `onRemove` | `method` | `onRemove(): void` | 图层移除时调用，负责释放 GPU 与 CPU 侧资源。 |
| `render` | `method` | `render(encoder: GPURenderPassEncoder, camera: any): void` | 主渲染入口：在此编码绘制命令到给定 `GPURenderPassEncoder`。 |
| `pick` | `method` | `pick?(x: number, y: number): any \| null` | 可选：同步 CPU 拾取（例如读回或几何查询），返回命中结果或 `null`。 |
| `encodePicking` | `method` | `encodePicking?(encoder: GPURenderPassEncoder, camera: any): void` | 可选：GPU 拾取编码（写入 picking buffer / 物体 ID）。 |
| `projection` | `property` | `readonly projection?: string` | 可选：绑定投影模块 id（与 EP2 注册名一致）。 |
| `renderOrder` | `property` | `readonly renderOrder?: number` | 可选：同投影分组内的排序键，越大越后绘（通常用于透明）。 |
| `isTransparent` | `property` | `readonly isTransparent?: boolean` | 可选：是否参与透明合成路径。 |
| `visible` | `property` | `readonly visible?: boolean` | 可选：是否参与本帧渲染（`false` 时引擎跳过）。 |
| `minZoom` | `property` | `readonly minZoom?: number` | 可选：最小可见缩放级别（含）。 |
| `maxZoom` | `property` | `readonly maxZoom?: number` | 可选：最大可见缩放级别（含）。 |

### `CustomLayerContext` `interface`

引擎在 `onAdd` / 每帧渲染前注入给自定义图层的只读上下文。
L1/L2 具体服务类型用 `any` 保持 EP1 文件自洽（避免 `@gis-forge/gpu` 等包耦合）。

```ts
interface CustomLayerContext
```

源码定位: [`src/packages/extensions/src/custom-layer.ts#L16`](../../src/packages/extensions/src/custom-layer.ts#L16)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `device` | `property` | `readonly device: GPUDevice` | WebGPU 设备句柄（来自 L1 DeviceManager）。 |
| `format` | `property` | `readonly format: GPUTextureFormat` | 主交换链 / 离屏颜色附件格式。 |
| `depthFormat` | `property` | `readonly depthFormat: GPUTextureFormat` | 深度附件格式（Reversed-Z 等策略由引擎统一）。 |
| `sampleCount` | `property` | `readonly sampleCount: 1 \| 4` | MSAA 采样数：1 或 4，与 L1 Surface 配置一致。 |
| `camera` | `property` | `readonly camera: any` | 当前帧相机状态快照（类型来自 L0 `CameraState`，此处用 `any` 避免扩展包硬依赖）。 |
| `viewport` | `property` | `readonly viewport: any` | 视口像素矩形与裁剪信息（L0 `Viewport` 语义）。 |
| `pixelRatio` | `property` | `readonly pixelRatio: number` | 设备像素比（DPR），用于线宽/文字锐化等换算。 |
| `frameIndex` | `property` | `readonly frameIndex: number` | 单调递增帧序号（用于时间抖动、缓存失效）。 |
| `elapsedTime` | `property` | `readonly elapsedTime: number` | 自地图启动起的秒级累计时间（秒，非负）。 |
| `l1Services` | `property` | `readonly l1Services?: any` | 可选：L1 子系统聚合句柄（BufferPool / TextureManager / Uploader / …）。 使用 `any` 以避免 EP1 文件对 L1 具体类型的反向依赖。 |
| `l2Services` | `property` | `readonly l2Services?: any` | 可选：L2 子系统聚合句柄（ShaderAssembler / PipelineCache / …）。 |

### `DataSource` `interface`

数据源实例：瓦片型、全量要素型或流式订阅可组合实现。

```ts
interface DataSource<T = unknown>
```

源码定位: [`src/packages/extensions/src/custom-source.ts#L107`](../../src/packages/extensions/src/custom-source.ts#L107)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 数据源 id（在 SourceManager 中唯一）。 |
| `type` | `property` | `readonly type: string` | 类型标签（`vector`/`raster`/…）。 |
| `initialize` | `method` | `initialize(context: SourceContext): Promise<void>` | 异步初始化：建立连接、探测元数据缓存等。 |
| `destroy` | `method` | `destroy(): void` | 释放网络、句柄与内部缓存。 |
| `getMetadata` | `method` | `getMetadata(): Promise<SourceMetadata>` | 返回元数据；失败时应 reject 并由引擎转为 `GeoForgeError`。 |
| `loadTile` | `method` | `loadTile?(params: TileParams): Promise<TileData<T>>` | 可选：加载单个瓦片；取消时 `signal` 被触发。 |
| `cancelTile` | `method` | `cancelTile?(params: TileParams): void` | 可选：主动取消进行中的瓦片请求（若底层 API 支持）。 |
| `loadFeatures` | `method` | `loadFeatures?(extent: SourceBBox2DLike, zoom: number, signal?: AbortSignal): Promise<any[]>` | 可选：按视口加载要素（非瓦片管线）。 |
| `subscribe` | `method` | `subscribe?(extent: SourceBBox2DLike, callback: (update: FeatureUpdate) => void): () => void` | 可选：订阅实时更新；返回取消订阅函数。 |
| `cacheable` | `property` | `readonly cacheable: boolean` | 是否允许磁盘/内存缓存。 |
| `maxCacheAge` | `property` | `readonly maxCacheAge?: number` | 可选：缓存最大存活时间（毫秒）。 |
| `prefetchHint` | `method` | `prefetchHint?(tiles: readonly TileParams[]): void` | 可选：预取提示（调度器优化顺序）。 |

### `ExtensionInfo` `interface`

注册表内一条扩展的索引信息。

```ts
interface ExtensionInfo
```

源码定位: [`src/packages/extensions/src/contracts.ts#L38`](../../src/packages/extensions/src/contracts.ts#L38)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: ExtensionType` | 扩展类别。 |
| `id` | `property` | `readonly id: string` | 扩展 id（用户可见）。 |
| `version` | `property` | `readonly version?: string` | 扩展包版本。 |
| `engineVersionRange` | `property` | `readonly engineVersionRange?: string` | 声明的引擎兼容范围。 |
| `registeredAt` | `property` | `readonly registeredAt: number` | 注册时间戳（`Date.now()`，毫秒）。 |

### `ExtensionInstance` `interface`

运行期跟踪的扩展实例摘要（不含具体 GPU 对象，避免泄漏引擎内部类型）。

```ts
interface ExtensionInstance
```

源码定位: [`src/packages/extensions/src/contracts.ts#L59`](../../src/packages/extensions/src/contracts.ts#L59)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 实例 id（通常与注册 id 相同）。 |
| `type` | `property` | `readonly type: ExtensionType` | 实例类别。 |
| `state` | `property` | `readonly state: ExtensionState` | 当前状态。 |
| `error` | `property` | `readonly error?: Error` | 最近一次错误（`error` 状态时有效）。 |
| `initDurationMs` | `property` | `readonly initDurationMs?: number` | 可选：初始化耗时（毫秒）。 |

### `ExtensionLifecycle` `interface`

扩展生命周期管理器：实例化、销毁与 `safeExecute` 隔离。

```ts
interface ExtensionLifecycle
```

源码定位: [`src/packages/extensions/src/contracts.ts#L117`](../../src/packages/extensions/src/contracts.ts#L117)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `instantiate` | `method` | `instantiate(type: ExtensionType, id: string, options?: Record<string, unknown>): Promise<ExtensionInstance>` |  |
| `destroy` | `method` | `destroy(type: ExtensionType, id: string): void` |  |
| `destroyAll` | `method` | `destroyAll(type?: ExtensionType): void` |  |
| `getInstance` | `method` | `getInstance(type: ExtensionType, id: string): ExtensionInstance \| undefined` |  |
| `getActiveInstances` | `method` | `getActiveInstances(type?: ExtensionType): ExtensionInstance[]` |  |
| `safeExecute` | `method` | `safeExecute<T>(extensionId: string, fn: () => T, fallback?: T): T` |  |
| `safeExecuteAsync` | `method` | `safeExecuteAsync<T>(extensionId: string, fn: () => Promise<T>, fallback?: T): Promise<T>` |  |
| `isDisabled` | `method` | `isDisabled(extensionId: string): boolean` | Whether this execution key has exhausted its consecutive-error budget. |
| `maxConsecutiveErrors` | `property` | `readonly maxConsecutiveErrors: number` |  |
| `setMaxConsecutiveErrors` | `method` | `setMaxConsecutiveErrors(count: number): void` |  |
| `reenable` | `method` | `reenable(type: ExtensionType, id: string): Promise<boolean>` |  |
| `checkCompatibility` | `method` | `checkCompatibility(meta: ExtensionMeta): { compatible: boolean; reason?: string }` |  |
| `onStateChange` | `method` | `onStateChange(callback: (instance: ExtensionInstance, oldState: ExtensionState) => void): () => void` |  |
| `onError` | `method` | `onError(callback: (extensionId: string, error: Error) => void): () => void` |  |

### `ExtensionMeta` `interface`

注册时可选的元数据（版本、作者、兼容性声明）。

```ts
interface ExtensionMeta
```

源码定位: [`src/packages/extensions/src/contracts.ts#L24`](../../src/packages/extensions/src/contracts.ts#L24)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `version` | `property` | `readonly version?: string` | 扩展自身 semver 字符串。 |
| `engineVersionRange` | `property` | `readonly engineVersionRange?: string` | 兼容引擎版本范围（如 `>=1.0.0 <2.0.0`），解析失败时 `checkCompatibility` 标记不兼容。 |
| `description` | `property` | `readonly description?: string` | 一句话描述。 |
| `author` | `property` | `readonly author?: string` | 维护者或组织名。 |

### `ExtensionRegistry` `interface`

统一扩展注册表接口。

```ts
interface ExtensionRegistry
```

源码定位: [`src/packages/extensions/src/contracts.ts#L87`](../../src/packages/extensions/src/contracts.ts#L87)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `registerLayer` | `method` | `registerLayer(id: string, factory: CustomLayerFactory, meta?: ExtensionMeta): void` |  |
| `registerProjection` | `method` | `registerProjection(id: string, module: ProjectionModule, meta?: ExtensionMeta): void` |  |
| `registerSource` | `method` | `registerSource(id: string, factory: DataSourceFactory, meta?: ExtensionMeta): void` |  |
| `registerShaderHook` | `method` | `registerShaderHook(id: string, hook: ShaderHookDefinition, meta?: ExtensionMeta): void` |  |
| `registerPostProcess` | `method` | `registerPostProcess(id: string, factory: PostProcessPassFactory, meta?: ExtensionMeta): void` |  |
| `registerInteraction` | `method` | `registerInteraction(id: string, factory: InteractionToolFactory, meta?: ExtensionMeta): void` |  |
| `getLayer` | `method` | `getLayer(id: string): CustomLayerFactory \| undefined` |  |
| `getProjection` | `method` | `getProjection(id: string): ProjectionModule \| undefined` |  |
| `getSource` | `method` | `getSource(id: string): DataSourceFactory \| undefined` |  |
| `getPostProcess` | `method` | `getPostProcess(id: string): PostProcessPassFactory \| undefined` |  |
| `getInteraction` | `method` | `getInteraction(id: string): InteractionToolFactory \| undefined` |  |
| `getShaderHook` | `method` | `getShaderHook(id: string): ShaderHookDefinition \| undefined` |  |
| `getShaderHooks` | `method` | `getShaderHooks(hookPoint?: ShaderHookPoint): ShaderHookDefinition[]` |  |
| `listAll` | `method` | `listAll(): ExtensionInfo[]` |  |
| `listByType` | `method` | `listByType(type: ExtensionType): ExtensionInfo[]` |  |
| `unregister` | `method` | `unregister(type: ExtensionType, id: string): boolean` |  |
| `unregisterAll` | `method` | `unregisterAll(type?: ExtensionType): void` |  |
| `has` | `method` | `has(type: ExtensionType, id: string): boolean` |  |
| `on` | `method` | `on(event: 'registered' \| 'unregistered', callback: (info: ExtensionInfo) => void): () => void` |  |

### `FeatureUpdate` `interface`

实时要素流增量更新。

```ts
interface FeatureUpdate
```

源码定位: [`src/packages/extensions/src/custom-source.ts#L71`](../../src/packages/extensions/src/custom-source.ts#L71)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'add' \| 'update' \| 'remove'` | 增量类型。 |
| `features` | `property` | `readonly features: readonly any[]` | 受影响要素集合（`any[]` 避免对 L0 `Feature` 的硬引用）。 |

### `GlobeCloudAssetUrls` `interface`

Offline cloud assets copied from the reference package and served by the application.

```ts
interface GlobeCloudAssetUrls
```

源码定位: [`src/packages/extensions/src/globe-cloud-pass.ts#L51`](../../src/packages/extensions/src/globe-cloud-pass.ts#L51)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `localWeather` | `property` | `readonly localWeather: string` | 512x512 RGBA local weather coverage map. |
| `shape` | `property` | `readonly shape: string` | 128^3 single-channel shape volume. |
| `shapeDetail` | `property` | `readonly shapeDetail: string` | 32^3 single-channel detail volume. |
| `turbulence` | `property` | `readonly turbulence: string` | 128x128 RGBA curl/turbulence map. |
| `orbitalWeather` | `property` | `readonly orbitalWeather: string` | 2048x1024 global cloud coverage used only for orbital-distance volume LOD. |

### `GlobeCSMResources` `interface`

Minimal L6-owned resource view consumed by the extension without importing preset internals.

```ts
interface GlobeCSMResources
```

源码定位: [`src/packages/extensions/src/globe-csm-pass.ts#L12`](../../src/packages/extensions/src/globe-csm-pass.ts#L12)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `shadowMapView` | `property` | `readonly shadowMapView: () => GPUTextureView \| null` | Current depth-array view; null while the device generation is unavailable. |
| `lightVP` | `property` | `readonly lightVP: Float32Array` | Packed four-cascade light matrices in the current RTE origin. |
| `splits` | `property` | `readonly splits: Float64Array` | Four monotonic cascade end distances in metres. |

### `InteractionContext` `interface`

引擎注入给交互工具的上下文。

```ts
interface InteractionContext
```

源码定位: [`src/packages/extensions/src/custom-interaction.ts#L70`](../../src/packages/extensions/src/custom-interaction.ts#L70)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `camera` | `property` | `readonly camera: any` | 相机控制器或快照（类型由 L3 提供，此处为 `any`）。 |
| `spatialQuery` | `property` | `readonly spatialQuery: any` | 空间查询服务（点选、范围内查询等）。 |
| `overlay` | `property` | `readonly overlay: OverlayRenderer` | 屏幕空间覆盖层绘制 API。 |
| `surface` | `property` | `readonly surface: any` | 表面 / 画布抽象（`any`，通常为 L1 SurfaceManager）。 |
| `screenToLngLat` | `method` | `screenToLngLat(x: number, y: number): [number, number] \| null` | 屏幕 CSS 坐标 → 经纬度；失败返回 `null`（坐标在视界外等）。 |
| `lngLatToScreen` | `method` | `lngLatToScreen(lng: number, lat: number): [number, number] \| null` | 经纬度 → 屏幕 CSS 坐标；失败返回 `null`。 |

### `InteractionManager` `interface`

EP6 交互管理器：工具激活、默认工具、输入路由与轻量统计。

```ts
interface InteractionManager
```

源码定位: [`src/packages/extensions/src/interaction-manager.ts#L87`](../../src/packages/extensions/src/interaction-manager.ts#L87)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `activateTool` | `method` | `activateTool(toolId: string, options?: Record<string, unknown>): void` | 实例化并激活指定 id 的工具；与此前激活工具互斥（先停旧再启新）。 |
| `deactivateTool` | `method` | `deactivateTool(): void` | 停用当前激活工具（不影响默认工具）。 |
| `getActiveTool` | `method` | `getActiveTool(): InteractionTool \| null` | 返回当前激活工具实例；无则 `null`。 |
| `setDefaultTool` | `method` | `setDefaultTool(toolId: string, options?: Record<string, unknown>): void` | 设置默认工具（平移/缩放等）；与此前默认工具互斥。 |
| `handlePointerDown` | `method` | `handlePointerDown(event: MapPointerEvent): boolean` | 指针按下：激活工具优先，其次默认工具。返回是否被任一工具标记为已消费。 |
| `handlePointerMove` | `method` | `handlePointerMove(event: MapPointerEvent): boolean` | 指针移动。 |
| `handlePointerUp` | `method` | `handlePointerUp(event: MapPointerEvent): boolean` | 指针抬起。 |
| `handlePointerCancel` | `method` | `handlePointerCancel(event: MapPointerEvent): boolean` | 指针取消：映射为各工具可选的 `onPointerUp`（与 EP6 约定一致）。 |
| `handleWheel` | `method` | `handleWheel(event: WheelEvent): boolean` | 滚轮事件路由。 |
| `handleKeyDown` | `method` | `handleKeyDown(event: KeyboardEvent): boolean` | 键盘按下。 |
| `handleKeyUp` | `method` | `handleKeyUp(event: KeyboardEvent): boolean` | 键盘抬起。 |
| `addEventListener` | `method` | `addEventListener(type: InteractionManagerEventType, listener: InteractionManagerListener): () => void` | 注册管理器级事件（工具切换、每次输入分发）。 |
| `removeEventListener` | `method` | `removeEventListener(type: InteractionManagerEventType, listener: InteractionManagerListener): void` | 移除先前通过 {@link addEventListener} 注册的监听器。 |
| `stats` | `property` | `readonly stats: InteractionManagerStats` | 只读统计：激活工具 id 与事件计数。 |

### `InteractionManagerEventDetail` `interface`

事件详情：携带当前工具 id 快照，便于 UI 同步。

```ts
interface InteractionManagerEventDetail
```

源码定位: [`src/packages/extensions/src/interaction-manager.ts#L68`](../../src/packages/extensions/src/interaction-manager.ts#L68)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: InteractionManagerEventType` | 事件名。 |
| `activeToolId` | `property` | `readonly activeToolId: string \| null` | 当前激活工具 id。 |
| `defaultToolId` | `property` | `readonly defaultToolId: string \| null` | 当前默认工具 id。 |
| `eventKind` | `property` | `readonly eventKind?: 'pointer' \| 'wheel' \| 'key'` | 可选：本次分发的事件大类。 |

### `InteractionManagerOptions` `interface`

管理器可选构造参数。

```ts
interface InteractionManagerOptions
```

源码定位: [`src/packages/extensions/src/interaction-manager.ts#L29`](../../src/packages/extensions/src/interaction-manager.ts#L29)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `registry` | `property` | `readonly registry?: InteractionToolRegistryLike` | 用于 `activateTool` / `setDefaultTool` 解析 {@link InteractionTool} 工厂的注册表。 若缺省，则仅当两方法传入前已手动注入工具时可用（通常应提供）。 |
| `context` | `property` | `readonly context?: InteractionContext` | `InteractionTool.activate` 时注入的引擎上下文；缺省时使用桩 {@link createStubInteractionContext}。 |

### `InteractionManagerStats` `interface`

管理器对外暴露的只读统计。

```ts
interface InteractionManagerStats
```

源码定位: [`src/packages/extensions/src/interaction-manager.ts#L45`](../../src/packages/extensions/src/interaction-manager.ts#L45)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `activeToolId` | `property` | `readonly activeToolId: string \| null` | 当前激活工具 id；无激活工具时为 `null`。 |
| `eventCount` | `property` | `readonly eventCount: number` | 累计派发的输入事件次数（指针/滚轮/键盘各计一次）。 |

### `InteractionTool` `interface`

单交互工具实例：处理输入并可选渲染 GPU 覆盖。

```ts
interface InteractionTool
```

源码定位: [`src/packages/extensions/src/custom-interaction.ts#L149`](../../src/packages/extensions/src/custom-interaction.ts#L149)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 工具 id（与 Registry 注册名一致）。 |
| `name` | `property` | `readonly name: string` | 显示名。 |
| `cursor` | `property` | `readonly cursor?: string` | 可选：CSS `cursor` 字符串。 |
| `activate` | `method` | `activate(context: InteractionContext): void` | 激活时注入上下文（建立辅助状态）。 |
| `deactivate` | `method` | `deactivate(): void` | 停用并释放临时状态。 |
| `onPointerDown` | `method` | `onPointerDown?(event: MapPointerEvent): boolean` | 可选：指针按下。返回 `true` 表示已消费。 |
| `onPointerMove` | `method` | `onPointerMove?(event: MapPointerEvent): boolean` | 可选：指针移动。 |
| `onPointerUp` | `method` | `onPointerUp?(event: MapPointerEvent): boolean` | 可选：指针抬起。 |
| `onDoubleClick` | `method` | `onDoubleClick?(event: MapPointerEvent): boolean` | 可选：双击。 |
| `onClick` | `method` | `onClick?(event: MapPointerEvent): boolean` | 可选：单击。 |
| `onContextMenu` | `method` | `onContextMenu?(event: MapPointerEvent): boolean` | 可选：上下文菜单。 |
| `onKeyDown` | `method` | `onKeyDown?(event: KeyboardEvent): boolean` | 可选：键盘按下。 |
| `onKeyUp` | `method` | `onKeyUp?(event: KeyboardEvent): boolean` | 可选：键盘抬起。 |
| `onWheel` | `method` | `onWheel?(event: WheelEvent): boolean` | 可选：滚轮。 |
| `renderOverlay` | `method` | `renderOverlay?(encoder: GPURenderPassEncoder, camera: any): void` | 可选：在本工具激活时附加 GPU 绘制。 |
| `on` | `method` | `on(event: string, callback: (...args: unknown[]) => void): () => void` | 订阅工具结果事件（测量完成等）。 |
| `off` | `method` | `off(event: string, callback: (...args: unknown[]) => void): void` | 取消订阅。 |

### `L5Context` `interface`

L5 初始化返回的聚合上下文（供 L6 预设或集成测试持有）。

```ts
interface L5Context
```

源码定位: [`src/packages/extensions/src/contracts.ts#L75`](../../src/packages/extensions/src/contracts.ts#L75)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `registry` | `property` | `readonly registry: ExtensionRegistry` | 全局扩展注册表。 |
| `lifecycle` | `property` | `readonly lifecycle: ExtensionLifecycle` | 生命周期与错误隔离。 |
| `interactionManager` | `property` | `readonly interactionManager: InteractionManager` | 交互工具管理器（已与 Registry 绑定 `getInteraction`）。 |

### `MapPointerEvent` `interface`

归一化后的地图指针事件：与 DOM `PointerEvent` 解耦，附加地理与拾取结果。

```ts
interface MapPointerEvent
```

源码定位: [`src/packages/extensions/src/custom-interaction.ts#L36`](../../src/packages/extensions/src/custom-interaction.ts#L36)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `screenX` | `property` | `readonly screenX: number` | 相对视口的屏幕 X（CSS 像素）。 |
| `screenY` | `property` | `readonly screenY: number` | 相对视口的屏幕 Y（CSS 像素）。 |
| `lngLat` | `property` | `readonly lngLat: [number, number]` | 当前指针位置对应的经纬度（度）。 |
| `features` | `property` | `readonly features: readonly any[]` | 该点查询到的要素列表（引擎填充；类型为 `any[]` 避免 L0 依赖）。 |
| `originalEvent` | `property` | `readonly originalEvent: PointerEvent` | 原始指针事件（含 `type` 用于分相分发）。 |
| `button` | `property` | `readonly button: number` | 主按键索引（DOM 约定）。 |
| `buttons` | `property` | `readonly buttons: number` | 位掩码：当前按住的所有键。 |
| `ctrlKey` | `property` | `readonly ctrlKey: boolean` | Ctrl 修饰键。 |
| `shiftKey` | `property` | `readonly shiftKey: boolean` | Shift 修饰键。 |
| `altKey` | `property` | `readonly altKey: boolean` | Alt 修饰键。 |
| `metaKey` | `property` | `readonly metaKey: boolean` | Meta/Win 修饰键。 |
| `preventDefault` | `method` | `preventDefault(): void` | 与 `preventDefault` 协作：标记是否应阻止浏览器默认行为。 |
| `stopPropagation` | `method` | `stopPropagation(): void` | 与 `stopPropagation` 协作：标记是否应停止向默认工具冒泡。 |

### `OverlayRenderer` `interface`

矢量覆盖层绘制器：返回可更新的 overlay id。

```ts
interface OverlayRenderer
```

源码定位: [`src/packages/extensions/src/custom-interaction.ts#L116`](../../src/packages/extensions/src/custom-interaction.ts#L116)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `drawLine` | `method` | `drawLine(points: Float64Array, style: LineStyle): string` | 绘制折线。 |
| `drawPolygon` | `method` | `drawPolygon(ring: Float64Array, style: FillStyle): string` | 绘制多边形外环。 |
| `drawCircle` | `method` | `drawCircle(center: readonly [number, number], radius: number, style: FillStyle): string` | 绘制圆（中心 + 半径，单位与投影一致）。 |
| `drawMarker` | `method` | `drawMarker(position: readonly [number, number], style: MarkerStyle): string` | 绘制点符号。 |
| `drawText` | `method` | `drawText(position: readonly [number, number], text: string, style: TextStyle): string` | 绘制屏幕对齐文字（位置为地图坐标）。 |
| `update` | `method` | `update(overlayId: string, geometry: Float64Array): void` | 更新已有 overlay 几何。 |
| `remove` | `method` | `remove(overlayId: string): void` | 移除单个 overlay。 |
| `removeAll` | `method` | `removeAll(): void` | 清空全部 overlay。 |

### `PostProcessContext` `interface`

引擎在 `setup` 时注入的上下文：设备、表面格式与可选 L2 服务句柄。

```ts
interface PostProcessContext extends Partial<RenderResourceServices>
```

源码定位: [`src/packages/extensions/src/custom-postprocess.ts#L17`](../../src/packages/extensions/src/custom-postprocess.ts#L17)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `signal` | `property` | `readonly signal?: AbortSignal` | Owner cancellation; production hosts abort before removing this pass. |
| `getIntermediateTexture` | `property` | `readonly getIntermediateTexture?: (name: string) => GPUTextureView` | Borrow the current view of a declared intermediate; available during onResize/execute. |
| `temporalHistory` | `property` | `readonly temporalHistory?: TemporalHistoryAccess` | Independent history declared by historyTextures; bank advancement belongs to the host submission. |
| `device` | `property` | `readonly device: GPUDevice` | WebGPU 设备。 |
| `format` | `property` | `readonly format: GPUTextureFormat` | 颜色附件格式。 |
| `depthFormat` | `property` | `readonly depthFormat: GPUTextureFormat` | 深度格式（与主场景一致，便于共享深度纹理视图）。 |
| `l2Services` | `property` | `readonly l2Services?: any` |  |

### `PostProcessEncoder` `interface`

Stable encoder adapter structurally consumable by L2 without an upward dependency.

```ts
interface PostProcessEncoder
```

源码定位: [`src/packages/extensions/src/postprocess-chain.ts#L21`](../../src/packages/extensions/src/postprocess-chain.ts#L21)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | Registered pass id. |
| `execute` | `method` | `execute(encoder: GPUCommandEncoder, color: GPUTextureView, depth: GPUTextureView, output: GPUTextureView, frame?: import('../../core/src/types/globe-effects-frame.ts').GlobeEffectsFrameContext, trackSubmission?: (submission: PostEffectSubmission) => void): void` | Internal host adapter; public PostProcessPass.execute keeps its four arguments. |

### `PostProcessIntermediateTextureSpec` `interface`

中间纹理声明：供 FrameGraph 预分配。

```ts
interface PostProcessIntermediateTextureSpec
```

源码定位: [`src/packages/extensions/src/custom-postprocess.ts#L39`](../../src/packages/extensions/src/custom-postprocess.ts#L39)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `name` | `property` | `readonly name: string` | 逻辑名称（在 Pass 内查找）。 |
| `format` | `property` | `readonly format: GPUTextureFormat` | 像素格式。 |
| `scale` | `property` | `readonly scale?: number` | 可选：相对视口比例（0.5 = 半分辨率）。 |

### `PostProcessPass` `interface`

后处理 Pass 实例接口。

```ts
interface PostProcessPass
```

源码定位: [`src/packages/extensions/src/custom-postprocess.ts#L51`](../../src/packages/extensions/src/custom-postprocess.ts#L51)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | Pass 唯一 id（链内去重）。 |
| `name` | `property` | `readonly name: string` | 可读名称（调试 UI）。 |
| `order` | `property` | `readonly order: number` | 链顺序：数值越小越早执行（具体排序由 Compositor 定义）。 |
| `enabled` | `property` | `enabled: boolean` | 当前是否参与渲染。 |
| `setup` | `method` | `setup(context: PostProcessContext): void \| Promise<void>` | 分配管线、缓冲与绑定组。 |
| `destroy` | `method` | `destroy(): void` | 释放 GPU 资源。 |
| `onResize` | `method` | `onResize(width: number, height: number): void` | 表面尺寸变化时重建与视口相关的资源。 |
| `update` | `method` | `update?(frame: GlobeEffectsFrameContext): void` | Read the current Globe frame immediately before execute, within the same error boundary. |
| `execute` | `method` | `execute(encoder: GPUCommandEncoder, inputColor: GPUTextureView, inputDepth: GPUTextureView, outputColor: GPUTextureView): void` | 编码本 Pass：在 `encoder` 上提交命令，读 `input*` 写 `outputColor`。 |
| `setUniform` | `method` | `setUniform(name: string, value: number \| readonly number[]): void` | 设置 uniform（具体名称由 Pass WGSL 决定）。 |
| `getUniform` | `method` | `getUniform(name: string): number \| readonly number[] \| undefined` | 读取已缓存的 uniform；未设置时返回 `undefined`。 |
| `setEnabled` | `method` | `setEnabled(enabled: boolean): void` | 启用或禁用本 Pass（禁用时 `execute` 应快速返回）。 |
| `intermediateTextures` | `property` | `readonly intermediateTextures?: readonly PostProcessIntermediateTextureSpec[]` | 可选：中间纹理需求列表。 |
| `historyTextures` | `property` | `readonly historyTextures?: readonly TemporalHistoryTextureSpec[]` | Complete independent history group. Each execute must populate every current channel. |

### `PostProcessStatus` `interface`

Read-only lifecycle summary; GPU resources stay private.

```ts
interface PostProcessStatus extends GlobeEffectsPassState
```

源码定位: [`src/packages/extensions/src/postprocess-chain.ts#L29`](../../src/packages/extensions/src/postprocess-chain.ts#L29)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `error` | `property` | `readonly error: Error \| null` | Last callback error, or null. |

### `PostProcessTarget` `interface`

CPU controls captured for the same registered factory across device replacement.

```ts
interface PostProcessTarget
```

源码定位: [`src/packages/extensions/src/postprocess-chain.ts#L11`](../../src/packages/extensions/src/postprocess-chain.ts#L11)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | Registry identity. |
| `factory` | `property` | `readonly factory: NonNullable<ReturnType<ExtensionRegistry['getPostProcess']>>` | Factory identity prevents restoring settings into a different registration with the same id. |
| `enabled` | `property` | `readonly enabled: boolean \| undefined` | Most recently observed enabled state, or undefined while no instance was ready. |
| `uniforms` | `property` | `readonly uniforms: readonly (readonly [string, number \| readonly number[]])[]` | Successful explicit uniform updates, with independent immutable vector copies. |

### `ProjectionModule` `interface`

可注册的投影模块：同时声明 CPU 与 GPU 侧契约。

```ts
interface ProjectionModule
```

源码定位: [`src/packages/extensions/src/custom-projection.ts#L39`](../../src/packages/extensions/src/custom-projection.ts#L39)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 模块唯一 id（注册名）。 |
| `epsg` | `property` | `readonly epsg?: string` | 可选：EPSG 代码字符串，如 `EPSG:3857`。 |
| `displayName` | `property` | `readonly displayName: string` | 面向 UI / 调试的可读名称。 |
| `vertexShaderCode` | `property` | `readonly vertexShaderCode: string` | WGSL 顶点阶段片段：需暴露 `projectPosition` 或文档约定入口，由 ShaderAssembler 拼接。 |
| `fragmentShaderCode` | `property` | `readonly fragmentShaderCode?: string` | 可选：需要 per-fragment 修正时附加的片段着色 WGSL。 |
| `project` | `method` | `project(lon: number, lat: number): [x: number, y: number]` | 经纬度 → 投影平面坐标（引擎单位，通常为墨卡托米或归一化）。 |
| `unproject` | `method` | `unproject(x: number, y: number): [lon: number, lat: number]` | 投影坐标 → 经纬度（`project` 的伪逆；奇异点需返回 NaN 并由调用方处理）。 |
| `bounds` | `property` | `readonly bounds: BBox2DLike` | 合法数据范围（投影或经纬度语义由 `isGlobal` 辅助解释）。 |
| `isGlobal` | `property` | `readonly isGlobal: boolean` | 是否为全球连续投影（影响瓦片环绕与裁剪）。 |
| `worldSize` | `property` | `readonly worldSize?: number` | 可选：世界宽度（例如 Web 墨卡托 512×2^z 的基准尺度）。 |
| `requiresDoublePrecision` | `property` | `readonly requiresDoublePrecision: boolean` | 是否建议启用双精度 RTC（大坐标数值稳定）。 |
| `wrapsX` | `property` | `readonly wrapsX: boolean` | X 方向是否周期性环绕（环球）。 |
| `antimeridianHandling` | `property` | `readonly antimeridianHandling: 'split' \| 'wrap' \| 'none'` | 反子午线策略：分割几何 / 环绕 / 不处理。 |
| `tileGrid` | `property` | `readonly tileGrid?: TileGridDefinition` | 可选：与投影匹配的瓦片网格参数。 |
| `distance` | `method` | `distance?(x1: number, y1: number, x2: number, y2: number): number` | 可选：平面近似距离（与 `project` 同一单位）。 |
| `area` | `method` | `area?(ring: Float64Array): number` | 可选：平面近似面积（环为闭合折线序列坐标）。 |
| `preferredCameraType` | `property` | `readonly preferredCameraType?: '2d' \| '25d' \| '3d'` | 可选：推荐相机模式，供 L6 预设参考。 |

### `ShaderHookDefinition` `interface`

单个 Shader 钩子定义：由 ShaderAssembler 按 `hookPoint` 与 `priority` 排序合并。

```ts
interface ShaderHookDefinition
```

源码定位: [`src/packages/extensions/src/shader-hook.ts#L27`](../../src/packages/extensions/src/shader-hook.ts#L27)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `hookPoint` | `property` | `readonly hookPoint: ShaderHookPoint` | 插入锚点（九个之一）。 |
| `wgslCode` | `property` | `readonly wgslCode: string` | 合法 WGSL 片段（需与 uniform/varying 声明一致）。 |
| `priority` | `property` | `readonly priority?: number` | 可选：优先级；数值越大越先插入（默认 0）。 |
| `dependencies` | `property` | `readonly dependencies?: readonly string[]` | 可选：依赖的其他钩子注册 id（由 Registry 解析顺序）。 |
| `extraUniforms` | `property` | `readonly extraUniforms?: ReadonlyArray<{ readonly name: string; readonly type: string }>` | 可选：额外 uniform 声明（名称 + WGSL 类型字符串）。 |
| `extraVaryings` | `property` | `readonly extraVaryings?: ReadonlyArray<{ readonly name: string; readonly type: string }>` | 可选：额外 varying 声明。 |
| `enableCondition` | `property` | `readonly enableCondition?: () => boolean` | 可选：运行时开关；返回 `false` 时本帧跳过该钩子的代码生成。 |

### `SourceBBox2DLike` `interface`

轴对齐边界（数据源语义），用于瓦片范围与数据源全局范围。

```ts
interface SourceBBox2DLike
```

源码定位: [`src/packages/extensions/src/custom-source.ts#L14`](../../src/packages/extensions/src/custom-source.ts#L14)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `west` | `property` | `west: number` | 西边界（投影或经纬度，由 `SourceMetadata.crs` 解释）。 |
| `south` | `property` | `south: number` | 南边界。 |
| `east` | `property` | `east: number` | 东边界。 |
| `north` | `property` | `north: number` | 北边界。 |

### `SourceContext` `interface`

引擎在 `initialize` 时注入的服务集合（RequestScheduler、WorkerPool 等）。
使用单一 `any` 占位，保持扩展包零反向依赖。

```ts
interface SourceContext
```

源码定位: [`src/packages/extensions/src/custom-source.ts#L29`](../../src/packages/extensions/src/custom-source.ts#L29)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `services` | `property` | `readonly services: any` | 聚合的运行时服务句柄（具体类型由引擎装配）。 |

### `SourceMetadata` `interface`

数据源静态元数据：用于图层初始化与 LOD 决策。

```ts
interface SourceMetadata
```

源码定位: [`src/packages/extensions/src/custom-source.ts#L83`](../../src/packages/extensions/src/custom-source.ts#L83)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `crs` | `property` | `readonly crs: string` | 坐标参考系标识（如 `EPSG:4326`）。 |
| `bounds` | `property` | `readonly bounds: SourceBBox2DLike` | 数据整体范围。 |
| `minZoom` | `property` | `readonly minZoom?: number` | 可选：最小可用缩放级别。 |
| `maxZoom` | `property` | `readonly maxZoom?: number` | 可选：最大可用缩放级别。 |
| `tileSize` | `property` | `readonly tileSize?: number` | 可选：瓦片像素尺寸。 |
| `attributeSchema` | `property` | `readonly attributeSchema?: Record<string, 'string' \| 'number' \| 'boolean'>` | 可选：属性字段类型提示（用于样式绑定）。 |
| `format` | `property` | `readonly format?: string` | 可选：格式名（`mvt`/`geojson`/…）。 |
| `attribution` | `property` | `readonly attribution?: string` | 可选：版权/归属文字。 |

### `TileData` `interface`

解码后的瓦片负载与元信息。

```ts
interface TileData<T = unknown>
```

源码定位: [`src/packages/extensions/src/custom-source.ts#L55`](../../src/packages/extensions/src/custom-source.ts#L55)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `data` | `property` | `readonly data: T` | 解码后的业务数据。 |
| `extent` | `property` | `readonly extent: SourceBBox2DLike` | 该瓦片空间范围。 |
| `transferables` | `property` | `readonly transferables?: Transferable[]` | 可选：可转移对象列表，用于 `postMessage` 零拷贝。 |
| `byteSize` | `property` | `readonly byteSize?: number` | 可选：估算字节大小（用于内存预算）。 |
| `expiresAt` | `property` | `readonly expiresAt?: number` | 可选：缓存过期时间戳（ms since epoch）。 |

### `TileGridDefinition` `interface`

瓦片网格约定（可选）：供 TileScheduler 与投影共同使用。

```ts
interface TileGridDefinition
```

源码定位: [`src/packages/extensions/src/custom-projection.ts#L27`](../../src/packages/extensions/src/custom-projection.ts#L27)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `tileSize` | `property` | `readonly tileSize: number` | 瓦片像素边长（通常为 256 或 512）。 |
| `scheme` | `property` | `readonly scheme?: 'xyz' \| 'tms'` | 切片方案：XYZ 或 TMS（Y 轴翻转）。 |
| `maxZoom` | `property` | `readonly maxZoom?: number` | 最大可用缩放级别（含）。 |

### `TileParams` `interface`

单个瓦片请求参数（XYZ/TMS 由数据源解释）。

```ts
interface TileParams
```

源码定位: [`src/packages/extensions/src/custom-source.ts#L37`](../../src/packages/extensions/src/custom-source.ts#L37)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `x` | `property` | `readonly x: number` | 瓦片列索引（非负整数）。 |
| `y` | `property` | `readonly y: number` | 瓦片行索引（非负整数）。 |
| `z` | `property` | `readonly z: number` | 缩放级别（非负整数）。 |
| `extent` | `property` | `readonly extent: SourceBBox2DLike` | 瓦片对应的空间范围（与数据 CRS 一致）。 |
| `signal` | `property` | `readonly signal: AbortSignal` | 取消信号：失效或超时时引擎 abort。 |

### `CustomLayerFactory` `type`

由 `ExtensionRegistry.registerLayer` 注册的工厂：给定用户 options 构造 `CustomLayer`。

```ts
type CustomLayerFactory = (options: Record<string, unknown>) => CustomLayer
```

源码定位: [`src/packages/extensions/src/custom-layer.ts#L106`](../../src/packages/extensions/src/custom-layer.ts#L106)

### `DataSourceFactory` `type`

`ExtensionRegistry.registerSource` 使用的工厂签名。

```ts
type DataSourceFactory = (options: Record<string, unknown>) => DataSource
```

源码定位: [`src/packages/extensions/src/custom-source.ts#L143`](../../src/packages/extensions/src/custom-source.ts#L143)

### `ExtensionState` `type`

扩展实例生命周期状态机。

```ts
type ExtensionState = 'registered' | 'initializing' | 'active' | 'error' | 'destroyed'
```

源码定位: [`src/packages/extensions/src/contracts.ts#L54`](../../src/packages/extensions/src/contracts.ts#L54)

### `ExtensionType` `type`

可注册扩展类别（与 EP1~EP6 一一对应）。

```ts
type ExtensionType = | 'layer' | 'projection' | 'source' | 'shaderHook' | 'postProcess' | 'interaction'
```

源码定位: [`src/packages/extensions/src/contracts.ts#L13`](../../src/packages/extensions/src/contracts.ts#L13)

### `FillStyle` `type`

面填充样式占位。

```ts
type FillStyle = Record<string, unknown>
```

源码定位: [`src/packages/extensions/src/custom-interaction.ts#L101`](../../src/packages/extensions/src/custom-interaction.ts#L101)

### `InteractionManagerEventType` `type`

订阅回调可接收的事件类型。

```ts
type InteractionManagerEventType = | 'activeToolChanged' | 'defaultToolChanged' | 'eventDispatched'
```

源码定位: [`src/packages/extensions/src/interaction-manager.ts#L60`](../../src/packages/extensions/src/interaction-manager.ts#L60)

### `InteractionManagerListener` `type`

事件监听器函数签名。

```ts
type InteractionManagerListener = (detail: InteractionManagerEventDetail) => void
```

源码定位: [`src/packages/extensions/src/interaction-manager.ts#L82`](../../src/packages/extensions/src/interaction-manager.ts#L82)

### `InteractionToolFactory` `type`

交互工具工厂：由 `ExtensionRegistry.registerInteraction` 持有。

```ts
type InteractionToolFactory = (options?: Record<string, unknown>) => InteractionTool
```

源码定位: [`src/packages/extensions/src/custom-interaction.ts#L196`](../../src/packages/extensions/src/custom-interaction.ts#L196)

### `InteractionToolRegistryLike` `type`

可从 Registry 解析交互工厂的最小只读外观（避免 `index.ts` 循环依赖）。

```ts
type InteractionToolRegistryLike = { getInteraction(id: string): InteractionToolFactory | undefined; }
```

源码定位: [`src/packages/extensions/src/custom-interaction.ts#L201`](../../src/packages/extensions/src/custom-interaction.ts#L201)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `getInteraction` | `method` | `getInteraction(id: string): InteractionToolFactory \| undefined` | 按 id 获取先前注册的工厂。 |

### `LineStyle` `type`

线样式占位（具体字段由实现方约定）。

```ts
type LineStyle = Record<string, unknown>
```

源码定位: [`src/packages/extensions/src/custom-interaction.ts#L96`](../../src/packages/extensions/src/custom-interaction.ts#L96)

### `MarkerStyle` `type`

点符号样式占位。

```ts
type MarkerStyle = Record<string, unknown>
```

源码定位: [`src/packages/extensions/src/custom-interaction.ts#L106`](../../src/packages/extensions/src/custom-interaction.ts#L106)

### `PostProcessPassFactory` `type`

`ExtensionRegistry.registerPostProcess` 使用的工厂。

```ts
type PostProcessPassFactory = (options?: Record<string, unknown>) => PostProcessPass
```

源码定位: [`src/packages/extensions/src/custom-postprocess.ts#L120`](../../src/packages/extensions/src/custom-postprocess.ts#L120)

### `ShaderHookPoint` `type`

Shader 组合锚点：顶点 / 片元 / 计算阶段各若干固定插入位置。

```ts
type ShaderHookPoint = | 'vertex_position_before_projection' | 'vertex_position_after_projection' | 'vertex_output_custom' | 'fragment_color_before_style' | 'fragment_color_after_style' | 'fragment_discard' | 'fragment_alpha' | 'compute_visibility' | 'compute_sort_key'
```

源码定位: [`src/packages/extensions/src/shader-hook.ts#L13`](../../src/packages/extensions/src/shader-hook.ts#L13)

### `TextStyle` `type`

文字标注样式占位。

```ts
type TextStyle = Record<string, unknown>
```

源码定位: [`src/packages/extensions/src/custom-interaction.ts#L111`](../../src/packages/extensions/src/custom-interaction.ts#L111)

### `GlobeEffectsFrameContext` `interface` `@experimental` re-exported from `@gis-forge/core`

Data borrowed only during this frame's synchronous update/execute callbacks.
Do not mutate arrays or retain GPU views across frames; asynchronous readback copies CPU inputs.
Previous values refer to the last successful submission; invalid history substitutes current values.

```ts
interface GlobeEffectsFrameContext extends Omit<GlobeEffectsFrameInput, 'sceneVersion' | 'jitter'>
```

源码定位: [`src/packages/core/src/types/globe-effects-frame.ts#L34`](../../src/packages/core/src/types/globe-effects-frame.ts#L34)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `frameIndex` | `property` | `readonly frameIndex: number` | Index of the submission being encoded; a discarded frame does not advance it. |
| `camera` | `property` | `readonly camera: Readonly<CameraState>` | Shared public camera state; use the explicit Float64 RTE matrices below for reconstruction. |
| `viewport` | `property` | `readonly viewport: Readonly<Viewport>` | CSS/physical size and pixel ratio for this submission. |
| `vpMatrix` | `property` | `readonly vpMatrix: Float64Array` | Current unjittered RTE VP, column-major Float64[16]. |
| `previousVPMatrix` | `property` | `readonly previousVPMatrix: Float64Array` | Previous unjittered RTE VP, column-major Float64[16]. |
| `previousInverseVPMatrix` | `property` | `readonly previousInverseVPMatrix: Float64Array` | Previous inverse unjittered RTE VP, column-major Float64[16]. |
| `previousProjectionMatrix` | `property` | `readonly previousProjectionMatrix: Float64Array` | Previous finite reversed projection, column-major Float64[16]. |
| `previousNearPlane` | `property` | `readonly previousNearPlane: number` | Previous finite near distance in metres. |
| `previousFarPlane` | `property` | `readonly previousFarPlane: number` | Previous finite far distance in metres. |
| `jitter` | `property` | `readonly jitter: Float64Array` | Actual current projection offset, physical pixels right/down. |
| `previousJitter` | `property` | `readonly previousJitter: Float64Array` | Previous submitted projection offset, same units and axes. |
| `cameraOriginECEF` | `property` | `readonly cameraOriginECEF: Float64Array` | Current absolute camera ECEF origin, Float64[3], metres. |
| `previousCameraOriginECEF` | `property` | `readonly previousCameraOriginECEF: Float64Array` | Previous absolute camera ECEF origin, Float64[3], metres. |
| `cameraOriginHigh` | `property` | `readonly cameraOriginHigh: Float32Array` | Float32 high component of the current ECEF origin. |
| `cameraOriginLow` | `property` | `readonly cameraOriginLow: Float32Array` | Float32 residual of the current ECEF origin minus its high component. |
| `originDelta` | `property` | `readonly originDelta: Float64Array` | Current minus previous origin, computed in Float64, metres. |
| `color` | `property` | `readonly color: GPUTextureView` | Actual input HDR view for this pass; follows HDR A/B routing. |
| `colorFormat` | `property` | `readonly colorFormat: GPUTextureFormat` | Linear HDR color format. |
| `depth` | `property` | `readonly depth: GPUTextureView` | Borrowed geometry depth view; finite reversed Z, clear zero. |
| `depthFormat` | `property` | `readonly depthFormat: GPUTextureFormat` | Geometry depth format. |
| `normal` | `property` | `readonly normal: GPUTextureView` | ECEF normal RGB, previous-projection validity A. |
| `normalFormat` | `property` | `readonly normalFormat: GPUTextureFormat` | Geometry normal format. |
| `velocity` | `property` | `readonly velocity: GPUTextureView` | Previous unjittered UV minus current unjittered UV. |
| `velocityFormat` | `property` | `readonly velocityFormat: GPUTextureFormat` | Motion-vector format. |
| `atmosphereLuts` | `property` | `readonly atmosphereLuts: GlobeAtmosphereLUTDebugViews \| null` | Ready physical-atmosphere LUT views for debug display, or null when disabled/unavailable. |
| `width` | `property` | `readonly width: number` | Full-resolution attachment width in physical pixels. |
| `height` | `property` | `readonly height: number` | Full-resolution attachment height in physical pixels. |
| `historyValid` | `property` | `readonly historyValid: boolean` | Whether temporal consumers may use the preceding submission. |
| `cameraCut` | `property` | `readonly cameraCut: boolean` | Explicit discontinuous camera move; other invalidations use the reason below. |
| `historyInvalidation` | `property` | `readonly historyInvalidation: GlobeHistoryInvalidation \| null` | Last invalidation reason, null while history is continuous. |
| `sceneVersion` | `property` | `readonly sceneVersion: number` | Host revision incorporating scene content and active graph membership. |
| `surfaceVersion` | `property` | `readonly surfaceVersion: number` | Revision of CSS/physical dimensions or pixel ratio, beginning at one. |

---

## `@gis-forge/interaction-draw`

- **架构层**: `L5`（分组 `L5`）
- **入口文件**: [`src/packages/interaction-draw/src/index.ts`](../../src/packages/interaction-draw/src/index.ts)
- **职责**: 矢量要素交互绘制工具（点、折线、多边形与吸附预览）

### `DrawTool` `class` `@experimental`

矢量绘制交互工具。

提供点、线、多边形、矩形、圆形五种绘制模式。
维护顶点列表与撤销/重做栈，支持吸附检测。
输出标准 GeoJSON Feature。

**不是图层（Layer）**——DrawTool 是交互工具，通过
InteractionManager 注册到引擎，接收指针/键盘事件。

```ts
class DrawTool
```

源码定位: [`src/packages/interaction-draw/src/DrawTool.ts#L201`](../../src/packages/interaction-draw/src/DrawTool.ts#L201)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: "draw"` | 工具唯一标识，用于 InteractionManager 注册 |
| `constructor` | `constructor` | `constructor(options: DrawToolOptions = {})` | 创建绘制工具实例。 |
| `mode` | `getter` | `get mode(): DrawMode` | 获取当前绘制模式。 |
| `isDrawing` | `getter` | `get isDrawing(): boolean` | 是否正在进行绘制操作。 从第一个顶点放置到完成/取消之间为 `true`。 |
| `undoStackSize` | `getter` | `get undoStackSize(): number` | 当前撤销栈的深度。 可用于 UI 上禁用/启用撤销按钮。 |
| `showMeasurements` | `getter` | `get showMeasurements(): boolean` | 是否显示测量值。 |
| `lineStyle` | `getter` | `get lineStyle(): Readonly<Required<LineStyle>>` | 获取当前线条样式（只读副本）。 |
| `fillStyle` | `getter` | `get fillStyle(): Readonly<Required<FillStyle>>` | 获取当前填充样式（只读副本）。 |
| `setMode` | `method` | `setMode(mode: DrawMode): void` | 切换绘制模式。 如果当前正在绘制中，会先自动取消当前绘制。 |
| `undo` | `method` | `undo(): void` | 撤销上一步顶点操作。 如果撤销栈为空则静默返回（不抛异常）。 |
| `redo` | `method` | `redo(): void` | 重做上一步被撤销的操作。 如果重做栈为空则静默返回。 |
| `finish` | `method` | `finish(): Feature \| null` | 完成当前绘制，生成 GeoJSON Feature。  根据当前绘制模式和已收集的顶点生成对应的 Feature： - point → Feature<Point> - line → Feature<LineString>（至少 2 个顶点） - polygon → Feature<Polygon>（至少 3 个顶点，自动闭合） - rectangle → Feature<Polygon>（需完整拖拽） - circle → Feature<Polygon>（需圆心和边缘点）  顶点不足时返回 `null`。 |
| `cancel` | `method` | `cancel(): void` | 取消当前绘制，清除所有顶点和状态。 |
| `getDrawingCoordinates` | `method` | `getDrawingCoordinates(): Position[]` | 获取当前绘制中的坐标列表的防御性浅拷贝。 外部修改返回数组不会影响内部状态。 |
| `getCurrentMouseCoord` | `method` | `getCurrentMouseCoord(): Position \| null` | 获取当前鼠标位置坐标（用于绘制预览线段）。 |
| `on` | `method` | `on(type: DrawEventType, listener: DrawEventListener): this` | 注册事件监听器。 |
| `off` | `method` | `off(type: DrawEventType, listener: DrawEventListener): this` | 移除事件监听器。 |
| `handlePointerDown` | `method` | `handlePointerDown(screenX: number, screenY: number, lngLat: Position): void` | 处理指针按下事件。 由 InteractionManager 分发到此方法。 |
| `handlePointerMove` | `method` | `handlePointerMove(screenX: number, screenY: number, lngLat: Position): void` | 处理指针移动事件。 用于预览绘制效果（橡皮筋线段）、矩形拖拽、自由绘制。 |
| `handlePointerUp` | `method` | `handlePointerUp(screenX: number, screenY: number, lngLat: Position): void` | 处理指针抬起事件。 主要用于矩形模式的拖拽结束和自由绘制模式的完成。 |
| `handleDoubleClick` | `method` | `handleDoubleClick(screenX: number, screenY: number, lngLat: Position): void` | 处理双击事件。 线模式和多边形模式下双击完成绘制。 |
| `handleKeyDown` | `method` | `handleKeyDown(event: KeyboardEvent): void` | 处理键盘按下事件。 支持快捷键： - `Escape`：取消绘制 - `Ctrl+Z` / `Meta+Z`：撤销 - `Ctrl+Shift+Z` / `Ctrl+Y`：重做 - `Enter`：完成绘制 |

**示例**:

```ts
const draw = new DrawTool({ mode: 'polygon', snapDistance: 15 });
draw.on('drawend', (e) => console.log('完成:', e.feature));
draw.setMode('line');
```

### `createDrawTool` `function`

创建 {@link DrawTool} 实例（工厂别名，便于与文档中的 `createDrawTool` 命名一致）。

```ts
function createDrawTool(options?: DrawToolOptions): DrawTool
```

源码定位: [`src/packages/interaction-draw/src/index.ts#L26`](../../src/packages/interaction-draw/src/index.ts#L26)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `DrawToolOptions` | 可选 | 绘制工具配置，全部可选 |

**返回值**: `DrawTool` — 新的 DrawTool 实例

### `DrawEvent` `interface`

绘制事件载荷。
事件回调接收此对象，包含当前绘制状态信息。

```ts
interface DrawEvent
```

源码定位: [`src/packages/interaction-draw/src/DrawTool.ts#L137`](../../src/packages/interaction-draw/src/DrawTool.ts#L137)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: DrawEventType` | 事件类型 |
| `mode` | `property` | `readonly mode: DrawMode` | 当前绘制模式 |
| `coordinates` | `property` | `readonly coordinates: Position[]` | 当前顶点坐标列表的浅拷贝 |
| `feature` | `property` | `readonly feature?: Feature` | 绘制完成时产生的 Feature（仅 `drawend` 事件有值） |

### `DrawToolOptions` `interface`

绘制工具配置选项。
通过构造函数传入，运行时可通过对应 setter 修改部分选项。

```ts
interface DrawToolOptions
```

源码定位: [`src/packages/interaction-draw/src/DrawTool.ts#L75`](../../src/packages/interaction-draw/src/DrawTool.ts#L75)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `mode` | `property` | `mode?: DrawMode` | 初始绘制模式。 默认 `'polygon'`。 |
| `lineStyle` | `property` | `lineStyle?: LineStyle` | 绘制线条样式。 用于折线轮廓和多边形边界的渲染。 |
| `fillStyle` | `property` | `fillStyle?: FillStyle` | 填充样式。 仅对面状要素（polygon / rectangle / circle）有效。 |
| `snapDistance` | `property` | `snapDistance?: number` | 吸附距离（CSS 像素）。 鼠标距离已有顶点小于此值时自动吸附。 设为 `0` 禁用吸附。 范围 [0, 100]，默认 `10`。 |
| `freehand` | `property` | `freehand?: boolean` | 是否启用自由绘制模式。 启用后按住鼠标移动即自动添加顶点（类似手绘）。 默认 `false`。 |
| `freehandMinDistance` | `property` | `freehandMinDistance?: number` | 自由绘制模式下两点最小像素间距。 过小会产生过多顶点导致性能问题。 范围 [1, 50]，默认 `5`。 |
| `showMeasurements` | `property` | `showMeasurements?: boolean` | 是否在绘制过程中显示测量值（距离/面积）。 默认 `true`。 |

### `FillStyle` `interface`

填充样式选项。
控制多边形/矩形/圆形绘制过程中填充的外观。

```ts
interface FillStyle
```

源码定位: [`src/packages/interaction-draw/src/DrawTool.ts#L64`](../../src/packages/interaction-draw/src/DrawTool.ts#L64)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `color` | `property` | `color?: string` | 填充颜色，CSS 颜色字符串，默认 `'#3388ff'` |
| `opacity` | `property` | `opacity?: number` | 填充透明度，范围 [0, 1]，0 完全透明，1 完全不透明，默认 `0.2` |

### `LineStyle` `interface`

线条样式选项。
控制绘制过程中线条的外观。

```ts
interface LineStyle
```

源码定位: [`src/packages/interaction-draw/src/DrawTool.ts#L51`](../../src/packages/interaction-draw/src/DrawTool.ts#L51)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `color` | `property` | `color?: string` | 线条颜色，CSS 颜色字符串，默认 `'#3388ff'` |
| `width` | `property` | `width?: number` | 线条宽度（CSS 像素），范围 [0.5, 20]，默认 `2` |
| `dasharray` | `property` | `dasharray?: number[]` | 虚线模式数组，如 `[5, 3]` 表示 5px 实线 + 3px 间隔，默认 `undefined`（实线） |

### `DrawEventType` `type`

绘制工具事件名称。
- `'drawstart'`：开始绘制（第一个顶点放置时触发）
- `'drawend'`：绘制完成（调用 `finish()` 或双击完成时触发）
- `'drawcancel'`：绘制取消（调用 `cancel()` 或按 Escape 时触发）
- `'vertexadd'`：添加顶点
- `'vertexremove'`：移除顶点（撤销时触发）

```ts
type DrawEventType = 'drawstart' | 'drawend' | 'drawcancel' | 'vertexadd' | 'vertexremove'
```

源码定位: [`src/packages/interaction-draw/src/DrawTool.ts#L131`](../../src/packages/interaction-draw/src/DrawTool.ts#L131)

### `DrawMode` `type`

绘制模式枚举。
- `'point'`：单击放置点要素
- `'line'`：多次单击添加折线顶点，双击完成
- `'polygon'`：多次单击添加多边形顶点，双击闭合完成
- `'rectangle'`：按下拖拽释放绘制矩形
- `'circle'`：第一次单击确定圆心，第二次单击确定半径

```ts
type DrawMode = 'point' | 'line' | 'polygon' | 'rectangle' | 'circle'
```

源码定位: [`src/packages/interaction-draw/src/DrawTool.ts#L45`](../../src/packages/interaction-draw/src/DrawTool.ts#L45)

---

## `@gis-forge/interaction-edit`

- **架构层**: `L5`（分组 `L5`）
- **入口文件**: [`src/packages/interaction-edit/src/index.ts`](../../src/packages/interaction-edit/src/index.ts)
- **职责**: 几何顶点拖拽编辑、增删节点与撤销重做交互工具

### `createEditTool` `function` `@experimental`

创建要素编辑工具。

```ts
function createEditTool(options: EditToolOptions): EditTool
```

源码定位: [`src/packages/interaction-edit/src/EditTool.ts#L115`](../../src/packages/interaction-edit/src/EditTool.ts#L115)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `EditToolOptions` | 必填 | 图层与吸附 |

**返回值**: `EditTool` — 工具实例

### `EditState` `interface`

编辑状态快照。

```ts
interface EditState
```

源码定位: [`src/packages/interaction-edit/src/EditTool.ts#L40`](../../src/packages/interaction-edit/src/EditTool.ts#L40)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `selectedFeatureId` | `property` | `readonly selectedFeatureId: string \| number \| null` | 当前选中的要素 id |
| `activeVertex` | `property` | `readonly activeVertex: EditVertexRef \| null` | 高亮顶点 |
| `enabled` | `property` | `readonly enabled: boolean` | 是否启用 |

### `EditTool` `interface` `@experimental`

编辑工具实例。

```ts
interface EditTool
```

源码定位: [`src/packages/interaction-edit/src/EditTool.ts#L54`](../../src/packages/interaction-edit/src/EditTool.ts#L54)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `enable` | `method` | `enable(): void` |  |
| `disable` | `method` | `disable(): void` |  |
| `selectFeature` | `method` | `selectFeature(featureId: string \| number \| null): void` |  |
| `setWorkingFeature` | `method` | `setWorkingFeature(feature: Feature<LineStringGeometry \| PolygonGeometry> \| null): void` | 绑定当前编辑的要素几何（LineString / Polygon） |
| `getEditState` | `method` | `getEditState(): EditState` |  |
| `undo` | `method` | `undo(): void` |  |
| `redo` | `method` | `redo(): void` |  |
| `save` | `method` | `save(): Feature<LineStringGeometry \| PolygonGeometry> \| null` |  |
| `pointerMove` | `method` | `pointerMove(worldXY: Vec2): void` | 内部：指针移动时更新悬停顶点（地图应传入世界坐标） |
| `pointerDown` | `method` | `pointerDown(worldXY: Vec2): void` | 内部：按下拖拽 |
| `pointerUp` | `method` | `pointerUp(worldXY: Vec2): void` | 内部：释放 |
| `handleDeleteKey` | `method` | `handleDeleteKey(): void` | 内部：删除键 |

### `EditToolOptions` `interface`

编辑工具选项。

```ts
interface EditToolOptions
```

源码定位: [`src/packages/interaction-edit/src/EditTool.ts#L30`](../../src/packages/interaction-edit/src/EditTool.ts#L30)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `layer` | `property` | `readonly layer: string` | 目标图层 id |
| `snapDistance` | `property` | `readonly snapDistance?: number` | 吸附距离（像素，屏幕空间；由上层传入换算后的世界容差时可复用） |

### `EditVertexRef` `interface`

编辑中的顶点引用。

```ts
interface EditVertexRef
```

源码定位: [`src/packages/interaction-edit/src/EditTool.ts#L18`](../../src/packages/interaction-edit/src/EditTool.ts#L18)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `featureId` | `property` | `readonly featureId: string \| number` | 要素 id |
| `ringIndex` | `property` | `readonly ringIndex: number` | 环索引（面要素外环为 0） |
| `vertexIndex` | `property` | `readonly vertexIndex: number` | 顶点索引 |

### `Vec2` `type`

二维点

```ts
type Vec2 = readonly [number, number]
```

源码定位: [`src/packages/interaction-edit/src/EditTool.ts#L13`](../../src/packages/interaction-edit/src/EditTool.ts#L13)

---

## `@gis-forge/interaction-measure`

- **架构层**: `L5`（分组 `L5`）
- **入口文件**: [`src/packages/interaction-measure/src/index.ts`](../../src/packages/interaction-measure/src/index.ts)
- **职责**: 基于 WGS84 椭球测地线的距离与面积交互量测工具

### `MeasureTool` `class` `@experimental`

测量交互工具。

提供距离、面积和高程剖面三种测量模式。
内置 Haversine 距离计算和球面多边形面积公式，
支持多种单位格式化输出。

**不是图层（Layer）**——MeasureTool 是交互工具，通过
InteractionManager 注册到引擎，接收指针事件。

```ts
class MeasureTool
```

源码定位: [`src/packages/interaction-measure/src/MeasureTool.ts#L241`](../../src/packages/interaction-measure/src/MeasureTool.ts#L241)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: "measure"` | 工具唯一标识，用于 InteractionManager 注册 |
| `constructor` | `constructor` | `constructor(options: MeasureToolOptions = {})` | 创建测量工具实例。 |
| `mode` | `getter` | `get mode(): MeasureMode` | 获取当前测量模式。 |
| `isMeasuring` | `getter` | `get isMeasuring(): boolean` | 是否正在进行测量操作。 |
| `showLabels` | `getter` | `get showLabels(): boolean` | 是否显示标签。 |
| `unit` | `getter` | `get unit(): DistanceUnit` | 获取当前距离单位。 |
| `areaUnit` | `getter` | `get areaUnit(): AreaUnit` | 获取当前面积单位。 |
| `lineStyle` | `getter` | `get lineStyle(): Readonly<Required<MeasureLineStyle>>` | 获取当前线条样式（只读）。 |
| `setMode` | `method` | `setMode(mode: MeasureMode): void` | 切换测量模式。 如果当前正在测量中，会先自动清除。 |
| `setUnit` | `method` | `setUnit(unit: DistanceUnit): void` | 设置距离单位。 如果当前有测量结果，会触发 measureupdate 事件以刷新格式化字符串。 |
| `setAreaUnit` | `method` | `setAreaUnit(areaUnit: AreaUnit): void` | 设置面积单位。 如果当前有测量结果，会触发 measureupdate 事件。 |
| `getResult` | `method` | `getResult(): MeasureResult` | 获取当前测量结果。 如果未在测量中或无顶点，返回当前模式的空结果。 |
| `clear` | `method` | `clear(): void` | 清除当前测量，重置所有状态。 |
| `on` | `method` | `on(type: MeasureEventType, listener: MeasureEventListener): this` | 注册事件监听器。 |
| `off` | `method` | `off(type: MeasureEventType, listener: MeasureEventListener): this` | 移除事件监听器。 |
| `handlePointerDown` | `method` | `handlePointerDown(screenX: number, screenY: number, lngLat: Position): void` | 处理指针按下事件。 添加测量顶点。 |
| `handlePointerMove` | `method` | `handlePointerMove(screenX: number, screenY: number, lngLat: Position): void` | 处理指针移动事件。 更新鼠标位置用于实时预览（橡皮筋效果）。 |
| `handleDoubleClick` | `method` | `handleDoubleClick(screenX: number, screenY: number, lngLat: Position): void` | 处理双击事件。 完成当前测量（distance/area 模式下双击结束）。 |

**示例**:

```ts
const measure = new MeasureTool({ mode: 'distance', unit: 'kilometers' });
measure.on('measureend', (e) => console.log('距离:', e.result.formattedDistance));
```

### `createMeasureTool` `function`

创建 {@link MeasureTool} 实例（工厂别名）。

```ts
function createMeasureTool(options?: MeasureToolOptions): MeasureTool
```

源码定位: [`src/packages/interaction-measure/src/index.ts#L29`](../../src/packages/interaction-measure/src/index.ts#L29)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `MeasureToolOptions` | 可选 | 测量工具配置，全部可选 |

**返回值**: `MeasureTool` — 新的 MeasureTool 实例

### `ElevationProfilePoint` `interface`

高程剖面中的单个采样点。

```ts
interface ElevationProfilePoint
```

源码定位: [`src/packages/interaction-measure/src/MeasureTool.ts#L96`](../../src/packages/interaction-measure/src/MeasureTool.ts#L96)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `distance` | `property` | `readonly distance: number` | 采样点距路线起点的累计距离（米） |
| `elevation` | `property` | `readonly elevation: number \| null` | 该采样点的海拔高度（米），未获取到时为 `null` |
| `coordinate` | `property` | `readonly coordinate: Position` | 采样点经纬度坐标 [lng, lat] |

### `MeasureEvent` `interface`

测量事件载荷。

```ts
interface MeasureEvent
```

源码定位: [`src/packages/interaction-measure/src/MeasureTool.ts#L211`](../../src/packages/interaction-measure/src/MeasureTool.ts#L211)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: MeasureEventType` | 事件类型 |
| `mode` | `property` | `readonly mode: MeasureMode` | 当前测量模式 |
| `result` | `property` | `readonly result: MeasureResult` | 当前测量结果（可能为部分结果） |

### `MeasureLineStyle` `interface`

线条样式选项。
控制测量线条的外观。

```ts
interface MeasureLineStyle
```

源码定位: [`src/packages/interaction-measure/src/MeasureTool.ts#L84`](../../src/packages/interaction-measure/src/MeasureTool.ts#L84)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `color` | `property` | `color?: string` | 线条颜色，CSS 颜色字符串，默认 `'#ff6600'` |
| `width` | `property` | `width?: number` | 线条宽度（CSS 像素），范围 [0.5, 20]，默认 `2` |
| `dasharray` | `property` | `dasharray?: number[]` | 虚线模式数组，默认 `[6, 4]`（虚线） |

### `MeasureResult` `interface`

测量结果数据对象。
根据当前测量模式，部分字段可能为 `undefined`。

```ts
interface MeasureResult
```

源码定位: [`src/packages/interaction-measure/src/MeasureTool.ts#L109`](../../src/packages/interaction-measure/src/MeasureTool.ts#L109)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `mode` | `property` | `readonly mode: MeasureMode` | 测量模式 |
| `coordinates` | `property` | `readonly coordinates: Position[]` | 测量路径/多边形的顶点坐标（用户点击产生的） |
| `distance` | `property` | `readonly distance?: number` | 总距离（米）。 距离模式和高程剖面模式下有值。 为所有线段 Haversine 距离之和。 |
| `area` | `property` | `readonly area?: number` | 球面多边形面积（平方米）。 仅面积模式下有值。 |
| `elevationProfile` | `property` | `readonly elevationProfile?: ElevationProfilePoint[]` | 高程剖面数据数组。 仅高程剖面模式下有值。 包含沿路线等间距采样的高程点。 |
| `segmentDistances` | `property` | `readonly segmentDistances?: number[]` | 每条线段的距离数组（米）。 距离和高程剖面模式下有值。 `segmentDistances[i]` 对应 `coordinates[i]` → `coordinates[i+1]` 的距离。 |
| `formattedDistance` | `property` | `readonly formattedDistance?: string` | 带单位的格式化距离字符串。 根据当前 `unit` 设置格式化。 |
| `formattedArea` | `property` | `readonly formattedArea?: string` | 带单位的格式化面积字符串。 根据当前 `areaUnit` 设置格式化。 |

### `MeasureToolOptions` `interface`

测量工具配置选项。

```ts
interface MeasureToolOptions
```

源码定位: [`src/packages/interaction-measure/src/MeasureTool.ts#L163`](../../src/packages/interaction-measure/src/MeasureTool.ts#L163)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `mode` | `property` | `mode?: MeasureMode` | 初始测量模式。 默认 `'distance'`。 |
| `unit` | `property` | `unit?: DistanceUnit` | 距离单位。 默认 `'meters'`。 |
| `areaUnit` | `property` | `areaUnit?: AreaUnit` | 面积单位。 默认 `'sq-meters'`。 |
| `showLabels` | `property` | `showLabels?: boolean` | 是否在测量过程中显示标签（距离/面积文本）。 默认 `true`。 |
| `lineStyle` | `property` | `lineStyle?: MeasureLineStyle` | 测量线条样式。 |
| `profileSampleCount` | `property` | `profileSampleCount?: number` | 高程剖面的沿线采样点数量。 范围 [2, 1000]，默认 `100`。 |

### `AreaUnit` `type`

面积单位枚举。
- `'sq-meters'`：平方米（默认）
- `'sq-kilometers'`：平方公里
- `'hectares'`：公顷
- `'acres'`：英亩

```ts
type AreaUnit = 'sq-meters' | 'sq-kilometers' | 'hectares' | 'acres'
```

源码定位: [`src/packages/interaction-measure/src/MeasureTool.ts#L78`](../../src/packages/interaction-measure/src/MeasureTool.ts#L78)

### `DistanceUnit` `type`

距离单位枚举。
- `'meters'`：米（默认）
- `'kilometers'`：公里
- `'miles'`：英里
- `'nautical-miles'`：海里

```ts
type DistanceUnit = 'meters' | 'kilometers' | 'miles' | 'nautical-miles'
```

源码定位: [`src/packages/interaction-measure/src/MeasureTool.ts#L69`](../../src/packages/interaction-measure/src/MeasureTool.ts#L69)

### `MeasureEventType` `type`

测量工具事件名称。
- `'measurestart'`：开始测量（第一个点放置时触发）
- `'measureend'`：测量完成（双击完成时触发）
- `'measureupdate'`：测量更新（每次添加顶点或鼠标移动时触发）

```ts
type MeasureEventType = 'measurestart' | 'measureend' | 'measureupdate'
```

源码定位: [`src/packages/interaction-measure/src/MeasureTool.ts#L206`](../../src/packages/interaction-measure/src/MeasureTool.ts#L206)

### `MeasureMode` `type`

测量模式枚举。
- `'distance'`：距离测量（折线各段距离 + 总距离）
- `'area'`：面积测量（多边形球面面积）
- `'elevation-profile'`：高程剖面（沿线采样地形高度）

```ts
type MeasureMode = 'distance' | 'area' | 'elevation-profile'
```

源码定位: [`src/packages/interaction-measure/src/MeasureTool.ts#L60`](../../src/packages/interaction-measure/src/MeasureTool.ts#L60)

---

## `@gis-forge/interaction-select`

- **架构层**: `L5`（分组 `L5`）
- **入口文件**: [`src/packages/interaction-select/src/index.ts`](../../src/packages/interaction-select/src/index.ts)
- **职责**: 点选、框选与套索要素选择交互工具

### `SelectTool` `class` `@experimental`

要素选择交互工具。

提供单击选择、框选和套索选择三种模式。
维护一个 `Set<string|number>` 存储选中要素的 ID。
支持多选切换、批量添加/移除、事件通知。

**不是图层（Layer）**——SelectTool 是交互工具，通过
InteractionManager 注册到引擎，接收指针事件。

```ts
class SelectTool
```

源码定位: [`src/packages/interaction-select/src/SelectTool.ts#L153`](../../src/packages/interaction-select/src/SelectTool.ts#L153)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: "select"` | 工具唯一标识，用于 InteractionManager 注册 |
| `constructor` | `constructor` | `constructor(options: SelectToolOptions = {})` | 创建选择工具实例。 |
| `mode` | `getter` | `get mode(): SelectMode` | 获取当前选择模式。 |
| `selectedCount` | `getter` | `get selectedCount(): number` | 获取当前选中的要素数量。 |
| `highlightStyle` | `getter` | `get highlightStyle(): Readonly<Required<HighlightStyle>>` | 获取高亮样式（只读）。 |
| `layers` | `getter` | `get layers(): ReadonlyArray<string>` | 获取可选图层过滤列表（只读副本）。 |
| `multiSelect` | `getter` | `get multiSelect(): boolean` | 是否允许多选。 |
| `setMode` | `method` | `setMode(mode: SelectMode): void` | 切换选择模式。 切换时会取消正在进行的框选/套索操作。 |
| `getSelectedFeatures` | `method` | `getSelectedFeatures(): ReadonlyArray<string \| number>` | 获取当前选中的所有要素 ID 列表。 返回防御性浅拷贝。 |
| `clearSelection` | `method` | `clearSelection(): void` | 清除所有选中。 触发 selectionchange 事件（如果确实有要素被取消选中）。 |
| `selectFeatures` | `method` | `selectFeatures(ids: ReadonlyArray<string \| number>): void` | 通过 ID 列表批量选中要素（替换当前选中集合）。 |
| `addToSelection` | `method` | `addToSelection(ids: ReadonlyArray<string \| number>): void` | 向当前选中集合追加要素。 已存在的 ID 不会重复添加。 |
| `removeFromSelection` | `method` | `removeFromSelection(ids: ReadonlyArray<string \| number>): void` | 从当前选中集合移除要素。 |
| `setQueryFunctions` | `method` | `setQueryFunctions(queryAtPoint: (x: number, y: number) => Feature[], queryInBox: (bbox: BBox2D) => Feature[], queryInPolygon: (polygon: Position[]) => Feature[]): void` | 注册外部查询函数。 由 InteractionManager 在注册时调用，注入引擎的查询能力。 |
| `on` | `method` | `on(type: SelectEventType, listener: SelectEventListener): this` | 注册事件监听器。 |
| `off` | `method` | `off(type: SelectEventType, listener: SelectEventListener): this` | 移除事件监听器。 |
| `handlePointerDown` | `method` | `handlePointerDown(screenX: number, screenY: number, lngLat: Position, shiftKey: boolean = false): void` | 处理指针按下事件。 click 模式下触发选择/切换，box/lasso 模式下开始操作。 |
| `handlePointerMove` | `method` | `handlePointerMove(screenX: number, screenY: number, lngLat: Position): void` | 处理指针移动事件。 box 模式下更新拖拽矩形，lasso 模式下追加路径点。 |
| `handlePointerUp` | `method` | `handlePointerUp(screenX: number, screenY: number, lngLat: Position, shiftKey: boolean = false): void` | 处理指针抬起事件。 box 模式下完成框选，lasso 模式下完成套索选择。 |
| `handleDoubleClick` | `method` | `handleDoubleClick(screenX: number, screenY: number, lngLat: Position): void` | 处理双击事件。 当前实现中双击无特殊逻辑，预留以备扩展。 |

**示例**:

```ts
const select = new SelectTool({ mode: 'box', multiSelect: true });
select.on('selectionchange', (e) => {
  console.log('选中数量:', e.selectedIds.length);
});
```

### `createSelectTool` `function`

创建 {@link SelectTool} 实例（工厂别名）。

```ts
function createSelectTool(options?: SelectToolOptions): SelectTool
```

源码定位: [`src/packages/interaction-select/src/index.ts#L25`](../../src/packages/interaction-select/src/index.ts#L25)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `SelectToolOptions` | 可选 | 选择工具配置，全部可选 |

**返回值**: `SelectTool` — 新的 SelectTool 实例

### `pointInPolygon` `function`

射线投射法判断点是否在多边形内（2D）。

从点向右发射水平射线，统计与多边形边的交叉次数。
奇数次交叉表示在多边形内，偶数次在外。

算法来源：W. Randolph Franklin (WRF)
https://wrf.ecse.rpi.edu/Research/Short_Notes/pnpoly.html

```ts
function pointInPolygon(point: Position, polygon: Position[]): boolean
```

源码定位: [`src/packages/interaction-select/src/SelectTool.ts#L960`](../../src/packages/interaction-select/src/SelectTool.ts#L960)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `point` | `Position` | 必填 | 待检测的点坐标 [x, y] |
| `polygon` | `Position[]` | 必填 | 多边形顶点数组（不要求闭合，函数内部处理环绕） |

**返回值**: `boolean` — 点在多边形内部或边界上返回 `true`

**示例**:

```ts
const inside = pointInPolygon(
  [0.5, 0.5],
  [[0,0], [1,0], [1,1], [0,1]]
);
console.log(inside); // true
```

### `HighlightStyle` `interface`

高亮样式选项。
控制选中要素的视觉高亮效果。

```ts
interface HighlightStyle
```

源码定位: [`src/packages/interaction-select/src/SelectTool.ts#L39`](../../src/packages/interaction-select/src/SelectTool.ts#L39)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `color` | `property` | `color?: string` | 高亮填充颜色，CSS 颜色字符串，默认 `'#ffcc00'` |
| `opacity` | `property` | `opacity?: number` | 高亮填充透明度，范围 [0, 1]，默认 `0.4` |
| `outlineColor` | `property` | `outlineColor?: string` | 高亮轮廓颜色，默认 `'#ff6600'` |
| `outlineWidth` | `property` | `outlineWidth?: number` | 高亮轮廓宽度（CSS 像素），默认 `2` |

### `SelectEvent` `interface`

选择变化事件载荷。

```ts
interface SelectEvent
```

源码定位: [`src/packages/interaction-select/src/SelectTool.ts#L89`](../../src/packages/interaction-select/src/SelectTool.ts#L89)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'selectionchange'` | 事件类型，始终为 `'selectionchange'` |
| `selectedIds` | `property` | `readonly selectedIds: ReadonlyArray<string \| number>` | 当前选中的所有要素 ID 列表 |
| `added` | `property` | `readonly added: ReadonlyArray<string \| number>` | 本次新增选中的要素 ID 列表 |
| `removed` | `property` | `readonly removed: ReadonlyArray<string \| number>` | 本次取消选中的要素 ID 列表 |
| `mode` | `property` | `readonly mode: SelectMode` | 当前选择模式 |

### `SelectToolOptions` `interface`

选择工具配置选项。

```ts
interface SelectToolOptions
```

源码定位: [`src/packages/interaction-select/src/SelectTool.ts#L53`](../../src/packages/interaction-select/src/SelectTool.ts#L53)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `mode` | `property` | `mode?: SelectMode` | 初始选择模式。 默认 `'click'`。 |
| `layers` | `property` | `layers?: string[]` | 限定可选择的图层 ID 列表。 为 `undefined` 或空数组时表示所有图层均可选择。 |
| `multiSelect` | `property` | `multiSelect?: boolean` | 是否允许多选。 启用后 click 模式下单击不会清除已有选中，而是切换。 box/lasso 模式下按住 Shift 追加选择。 默认 `true`。 |
| `highlightStyle` | `property` | `highlightStyle?: HighlightStyle` | 选中要素的高亮样式。 |

### `SelectEventType` `type`

选择工具事件名称。
- `'selectionchange'`：选中集合发生变化时触发

```ts
type SelectEventType = 'selectionchange'
```

源码定位: [`src/packages/interaction-select/src/SelectTool.ts#L84`](../../src/packages/interaction-select/src/SelectTool.ts#L84)

### `SelectMode` `type`

选择模式枚举。
- `'click'`：单击选择/切换单个要素
- `'box'`：框选模式，拖拽矩形范围选择
- `'lasso'`：套索模式，自由绘制闭合多边形范围选择

```ts
type SelectMode = 'click' | 'box' | 'lasso'
```

源码定位: [`src/packages/interaction-select/src/SelectTool.ts#L33`](../../src/packages/interaction-select/src/SelectTool.ts#L33)

---

## `@gis-forge/interaction-split`

- **架构层**: `L5`（分组 `L5`）
- **入口文件**: [`src/packages/interaction-split/src/index.ts`](../../src/packages/interaction-split/src/index.ts)
- **职责**: 多视图卷帘对比与双屏联动分屏交互组件

### `createSplitTool` `function` `@experimental`

创建切割工具。

```ts
function createSplitTool(options: SplitToolOptions): SplitTool
```

源码定位: [`src/packages/interaction-split/src/SplitTool.ts#L146`](../../src/packages/interaction-split/src/SplitTool.ts#L146)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `SplitToolOptions` | 必填 | 目标图层 |

**返回值**: `SplitTool` — 工具实例

### `SplitPreview` `interface`

切割预览（几何片段）。

```ts
interface SplitPreview
```

源码定位: [`src/packages/interaction-split/src/SplitTool.ts#L20`](../../src/packages/interaction-split/src/SplitTool.ts#L20)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `left` | `property` | `readonly left: LineStringGeometry \| PolygonGeometry` | 切割后左侧/首段 |
| `right` | `property` | `readonly right: LineStringGeometry \| PolygonGeometry` | 切割后右侧/次段 |

### `SplitTool` `interface` `@experimental`

切割工具实例。

```ts
interface SplitTool
```

源码定位: [`src/packages/interaction-split/src/SplitTool.ts#L32`](../../src/packages/interaction-split/src/SplitTool.ts#L32)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `enable` | `method` | `enable(): void` |  |
| `disable` | `method` | `disable(): void` |  |
| `setTargetFeature` | `method` | `setTargetFeature(feature: Feature<LineStringGeometry \| PolygonGeometry> \| null): void` | 绑定待切割的线或面 |
| `split` | `method` | `split(cuttingLine: LineStringGeometry): SplitPreview \| null` | 设置切割折线（屏幕/世界坐标由上层统一） |
| `getSplitPreview` | `method` | `getSplitPreview(): SplitPreview \| null` |  |

### `SplitToolOptions` `interface`

切割线选项。

```ts
interface SplitToolOptions
```

源码定位: [`src/packages/interaction-split/src/SplitTool.ts#L12`](../../src/packages/interaction-split/src/SplitTool.ts#L12)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `layer` | `property` | `readonly layer: string` | 目标图层 id |

---

## `@gis-forge/postprocess-bloom`

- **架构层**: `L5`（分组 `L5`）
- **入口文件**: [`src/packages/postprocess-bloom/src/index.ts`](../../src/packages/postprocess-bloom/src/index.ts)
- **职责**: HDR 泛光（Bloom）WebGPU 后处理渲染通道

### `BloomPass` `class` `@experimental`

泛光（Bloom）后处理 Pass。

算法流程：
1. **亮度提取**：计算每像素亮度，超过阈值的像素按比例保留到临时缓冲区
2. **可分离高斯模糊**：对提取结果进行多次水平+垂直 9-tap 高斯模糊
3. **合成**：将模糊后的泛光叠加回原始场景颜色

MVP 实现在 CPU 端 Float32Array 上执行所有运算，
方便在无 WebGPU 环境下验证算法正确性。

```ts
class BloomPass implements PostProcessPass
```

源码定位: [`src/packages/postprocess-bloom/src/BloomPass.ts#L177`](../../src/packages/postprocess-bloom/src/BloomPass.ts#L177)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | Pass 唯一标识符 |
| `enabled` | `property` | `enabled: boolean` | 当前启用状态 |
| `constructor` | `constructor` | `constructor(options: BloomPassOptions = {})` | 创建 BloomPass 实例。 |
| `setThreshold` | `method` | `setThreshold(value: number): void` | 设置亮度提取阈值。 低于阈值的像素不参与泛光，值越低泛光范围越大。 |
| `setIntensity` | `method` | `setIntensity(value: number): void` | 设置泛光叠加强度。 0 = 无泛光，1 = 标准，>1 = 增强发光效果。 |
| `setRadius` | `method` | `setRadius(value: number): void` | 设置模糊半径缩放因子。 值越大高斯模糊的采样步长越大，光晕扩散越远。 |
| `setBlurIterations` | `method` | `setBlurIterations(value: number): void` | 设置高斯模糊迭代次数。 次数越多模糊越平滑，但 CPU 开销线性增长。 |
| `setEnabled` | `method` | `setEnabled(enabled: boolean): void` | 设置启用状态。 禁用后 execute() 将直接将输入颜色拷贝到输出，跳过泛光计算。 |
| `setup` | `method` | `setup(context: { viewport: { width: number; height: number } }): void` | 初始化 Pass，分配内部缓冲区。 首次调用或视口尺寸变化时使用。 |
| `execute` | `method` | `execute(inputColor: Float32Array, inputDepth: Float32Array \| null, outputColor: Float32Array, width: number, height: number): void` | 执行泛光后处理。 完整流程：亮度提取 → 高斯模糊 → 合成。 |
| `onResize` | `method` | `onResize(width: number, height: number): void` | 视口尺寸变化时重新分配内部缓冲区。 |
| `destroy` | `method` | `destroy(): void` | 释放所有内部资源。 调用后该实例不可再使用。 |

**示例**:

```ts
const bloom = new BloomPass({ threshold: 0.8, intensity: 1.5 });
bloom.setup({ viewport: { width: 1920, height: 1080 } });
bloom.execute(inputColor, null, outputColor, 1920, 1080);
```

### `createBloomPass` `function`

创建 {@link BloomPass} 实例（工厂别名）。

```ts
function createBloomPass(options?: BloomPassOptions): BloomPass
```

源码定位: [`src/packages/postprocess-bloom/src/index.ts#L18`](../../src/packages/postprocess-bloom/src/index.ts#L18)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `BloomPassOptions` | 可选 | 泛光参数，全部可选 |

**返回值**: `BloomPass` — 新的 BloomPass 实例

### `BloomPassOptions` `interface`

BloomPass 配置选项。
所有参数均可选，使用默认值即可获得良好的视觉效果。

```ts
interface BloomPassOptions
```

源码定位: [`src/packages/postprocess-bloom/src/BloomPass.ts#L67`](../../src/packages/postprocess-bloom/src/BloomPass.ts#L67)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `threshold` | `property` | `readonly threshold?: number` | 亮度提取阈值。 只有亮度（BT.709 luminance）超过此值的像素才会参与泛光计算。 值越低，更多像素被提取（泛光范围越大）；值越高，只有极亮区域才发光。 默认值：0.8，范围 [0, 2]。 |
| `intensity` | `property` | `readonly intensity?: number` | 泛光叠加强度。 最终混合时 bloom 贡献的乘数。0 = 无泛光，1 = 标准，>1 = 增强。 默认值：1.0，范围 [0, 5]。 |
| `radius` | `property` | `readonly radius?: number` | 模糊半径缩放因子。 控制高斯模糊的采样步长（step = radius / blurIterations）。 值越大模糊范围越大。 默认值：0.5，范围 [0, 2]。 |
| `blurIterations` | `property` | `readonly blurIterations?: number` | 高斯模糊迭代次数。 每次迭代执行一次水平 + 一次垂直分离式模糊。 次数越多结果越平滑，但 CPU 开销线性增长。 默认值：5，范围 [1, 10]。 |

**示例**:

```ts
const options: BloomPassOptions = {
  threshold: 0.8,
  intensity: 1.5,
  radius: 0.6,
  blurIterations: 5,
};
```

---

## `@gis-forge/postprocess-ssao`

- **架构层**: `L5`（分组 `L5`）
- **入口文件**: [`src/packages/postprocess-ssao/src/index.ts`](../../src/packages/postprocess-ssao/src/index.ts)
- **职责**: 屏幕空间环境光遮蔽（SSAO）WebGPU 后处理通道

### `SSAOPass` `class` `@experimental`

屏幕空间环境光遮蔽（Screen-Space Ambient Occlusion）后处理 Pass。

算法流程：
1. **采样核生成**：在初始化时生成半球分布的采样向量（加权朝法线方向集中）
2. **噪声纹理生成**：4×4 随机旋转向量，用于随机化采样方向以消除带状伪影
3. **SSAO 计算**：对每像素从深度缓冲区重建位置，
   用 TBN 矩阵变换采样点，检查遮蔽关系
4. **双边模糊**：5×5 核保边模糊，消除噪声同时保留深度边缘
5. **合成**：场景颜色 × AO 因子

```ts
class SSAOPass implements PostProcessPass
```

源码定位: [`src/packages/postprocess-ssao/src/SSAOPass.ts#L170`](../../src/packages/postprocess-ssao/src/SSAOPass.ts#L170)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | Pass 唯一标识符 |
| `enabled` | `property` | `enabled: boolean` | 当前启用状态 |
| `constructor` | `constructor` | `constructor(options: SSAOPassOptions = {})` | 创建 SSAOPass 实例。 |
| `setRadius` | `method` | `setRadius(value: number): void` | 设置采样半径。 控制遮蔽检测的范围大小。 |
| `setIntensity` | `method` | `setIntensity(value: number): void` | 设置遮蔽强度。 |
| `setKernelSize` | `method` | `setKernelSize(value: 16 \| 32 \| 64): void` | 设置采样核心大小。 更多采样点提供更精确的遮蔽估算，但性能开销更高。 |
| `setBias` | `method` | `setBias(value: number): void` | 设置深度偏移量。 防止平面表面自遮蔽产生的带状伪影。 |
| `setEnabled` | `method` | `setEnabled(enabled: boolean): void` | 设置启用状态。 禁用后 execute() 直接拷贝输入到输出。 |
| `setup` | `method` | `setup(context: { viewport: { width: number; height: number } }): void` | 初始化 Pass，分配内部缓冲区。 |
| `execute` | `method` | `execute(inputColor: Float32Array, inputDepth: Float32Array \| null, outputColor: Float32Array, width: number, height: number): void` | 执行 SSAO 后处理。 完整流程：遮蔽计算 → 双边模糊 → 合成。 |
| `onResize` | `method` | `onResize(width: number, height: number): void` | 视口尺寸变化时重新分配内部缓冲区。 |
| `destroy` | `method` | `destroy(): void` | 释放所有内部资源。 |

**示例**:

```ts
const ssao = new SSAOPass({ radius: 0.5, intensity: 1.0, kernelSize: 32 });
ssao.setup({ viewport: { width: 1920, height: 1080 } });
ssao.execute(inputColor, inputDepth, outputColor, 1920, 1080);
```

### `createSSAOPass` `function`

创建 {@link SSAOPass} 实例（工厂别名）。

```ts
function createSSAOPass(options?: SSAOPassOptions): SSAOPass
```

源码定位: [`src/packages/postprocess-ssao/src/index.ts#L18`](../../src/packages/postprocess-ssao/src/index.ts#L18)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `SSAOPassOptions` | 可选 | SSAO 参数，全部可选 |

**返回值**: `SSAOPass` — 新的 SSAOPass 实例

### `SSAOPassOptions` `interface`

SSAOPass 配置选项。
所有参数均可选，使用默认值即可获得视觉效果与性能的良好平衡。

```ts
interface SSAOPassOptions
```

源码定位: [`src/packages/postprocess-ssao/src/SSAOPass.ts#L59`](../../src/packages/postprocess-ssao/src/SSAOPass.ts#L59)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `radius` | `property` | `readonly radius?: number` | 采样半径（归一化空间）。 控制遮蔽检测的范围：值越大检测范围越广，但过大会导致失真。 默认值：0.5，范围 [0.01, 5]。 |
| `intensity` | `property` | `readonly intensity?: number` | 遮蔽强度。 AO 结果的乘数。0 = 无遮蔽效果，1 = 标准，>1 = 强化阴影。 默认值：1.0，范围 [0, 5]。 |
| `bias` | `property` | `readonly bias?: number` | 深度偏移（Bias）。 防止平面表面自遮蔽产生的带状伪影（acne artifact）。 默认值：0.025，范围 [0, 0.1]。 |
| `kernelSize` | `property` | `readonly kernelSize?: 16 \| 32 \| 64` | 采样核心大小（半球采样点数量）。 更多采样点 = 更精确的遮蔽估算，但 CPU 开销更高。 仅支持 16、32、64 三个预设值。 默认值：32。 |
| `blur` | `property` | `readonly blur?: boolean` | 是否对 AO 结果进行双边模糊。 true（默认）：5×5 双边滤波器平滑 AO 同时保留深度边缘。 false：跳过模糊，AO 结果可能有噪点但更锐利。 |

**示例**:

```ts
const options: SSAOPassOptions = {
  radius: 0.5,
  intensity: 1.5,
  bias: 0.025,
  kernelSize: 32,
  blur: true,
};
```

---

## `@gis-forge/postprocess-shadow`

- **架构层**: `L5`（分组 `L5`）
- **入口文件**: [`src/packages/postprocess-shadow/src/index.ts`](../../src/packages/postprocess-shadow/src/index.ts)
- **职责**: 级联阴影贴图（CSM）与 PCF 软阴影后处理通道

### `ShadowPass` `class` `@experimental`

屏幕空间阴影（Screen-Space Shadow）后处理 Pass。

算法流程：
1. **阴影生成**：根据深度缓冲区识别"凸起"几何体（深度 > 阈值），
   计算其投影阴影在屏幕空间的偏移位置，写入阴影遮罩
2. **高斯模糊**：对阴影遮罩进行可分离高斯模糊以软化边缘
3. **合成**：根据阴影遮罩将场景颜色与阴影颜色混合

```ts
class ShadowPass implements PostProcessPass
```

源码定位: [`src/packages/postprocess-shadow/src/ShadowPass.ts#L186`](../../src/packages/postprocess-shadow/src/ShadowPass.ts#L186)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | Pass 唯一标识符 |
| `enabled` | `property` | `enabled: boolean` | 当前启用状态 |
| `constructor` | `constructor` | `constructor(options: ShadowPassOptions = {})` | 创建 ShadowPass 实例。 |
| `setLightDirection` | `method` | `setLightDirection(dir: [number, number, number]): void` | 设置光照方向。 阴影朝光照反方向投射。输入向量会被自动归一化。 |
| `setShadowColor` | `method` | `setShadowColor(color: string): void` | 设置阴影颜色。 解析 CSS rgba 格式字符串。解析失败时保持原值不变。 |
| `setBlurRadius` | `method` | `setBlurRadius(value: number): void` | 设置模糊半径。 0 = 硬阴影（无模糊），值越大阴影边缘越柔和。 |
| `setOffsetFactor` | `method` | `setOffsetFactor(value: number): void` | 设置偏移因子。 控制阴影长度与几何体高度的比例。 |
| `setEnabled` | `method` | `setEnabled(enabled: boolean): void` | 设置启用状态。 禁用后 execute() 直接拷贝输入到输出。 |
| `setup` | `method` | `setup(context: { viewport: { width: number; height: number } }): void` | 初始化 Pass，分配内部缓冲区。 |
| `execute` | `method` | `execute(inputColor: Float32Array, inputDepth: Float32Array \| null, outputColor: Float32Array, width: number, height: number): void` | 执行阴影后处理。 完整流程：阴影生成 → 高斯模糊 → 合成。 |
| `onResize` | `method` | `onResize(width: number, height: number): void` | 视口尺寸变化时重新分配内部缓冲区。 |
| `destroy` | `method` | `destroy(): void` | 释放所有内部资源。 |

**示例**:

```ts
const shadow = new ShadowPass({ lightDirection: [1, 1, -1], blurRadius: 6 });
shadow.setup({ viewport: { width: 1920, height: 1080 } });
shadow.execute(inputColor, inputDepth, outputColor, 1920, 1080);
```

### `createShadowPass` `function`

创建 {@link ShadowPass} 实例（工厂别名）。

```ts
function createShadowPass(options?: ShadowPassOptions): ShadowPass
```

源码定位: [`src/packages/postprocess-shadow/src/index.ts#L18`](../../src/packages/postprocess-shadow/src/index.ts#L18)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `ShadowPassOptions` | 可选 | 屏幕空间阴影参数，全部可选 |

**返回值**: `ShadowPass` — 新的 ShadowPass 实例

### `ShadowPassOptions` `interface`

ShadowPass 配置选项。
所有参数均可选，使用默认值即可获得合理的投影阴影效果。

```ts
interface ShadowPassOptions
```

源码定位: [`src/packages/postprocess-shadow/src/ShadowPass.ts#L65`](../../src/packages/postprocess-shadow/src/ShadowPass.ts#L65)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `lightDirection` | `property` | `readonly lightDirection?: [number, number, number]` | 光照方向向量 [x, y, z]。 定义平行光的入射方向，阴影朝反方向投射。 不需要归一化（内部会归一化处理）。 默认值：[0.5, 0.5, -1]（太阳从右上方照射）。 |
| `shadowColor` | `property` | `readonly shadowColor?: string` | 阴影颜色，CSS rgba 格式字符串。 格式：'rgba(r,g,b,a)'，其中 r/g/b 范围 [0,255]，a 范围 [0,1]。 默认值：'rgba(0,0,0,0.3)'（半透明黑色）。 |
| `blurRadius` | `property` | `readonly blurRadius?: number` | 阴影模糊半径（像素）。 控制高斯模糊的范围，值越大阴影边缘越柔和。 0 = 无模糊（硬阴影），20 = 非常模糊（软阴影）。 默认值：4，范围 [0, 20]。 |
| `offsetFactor` | `property` | `readonly offsetFactor?: number` | 阴影偏移因子。 控制阴影长度与几何体高度的比例关系。 1.0 = 标准，>1 = 阴影更长，<1 = 阴影更短。 默认值：1.0，范围 [0, 2]。 |

**示例**:

```ts
const options: ShadowPassOptions = {
  lightDirection: [0.5, 0.5, -1],
  shadowColor: 'rgba(0,0,0,0.4)',
  blurRadius: 6,
  offsetFactor: 1.2,
};
```

---

## `@gis-forge/postprocess-fog`

- **架构层**: `L5`（分组 `L5`）
- **入口文件**: [`src/packages/postprocess-fog/src/index.ts`](../../src/packages/postprocess-fog/src/index.ts)
- **职责**: 基于 Reversed-Z 深度的距离雾与高度雾后处理通道

### `createFogPass` `function` `@experimental`

创建雾 Pass。

```ts
function createFogPass(options: FogPassOptions = {}): FogPass
```

源码定位: [`src/packages/postprocess-fog/src/FogPass.ts#L48`](../../src/packages/postprocess-fog/src/FogPass.ts#L48)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `FogPassOptions` | 可选 | 雾参数 |

**返回值**: `FogPass` — Pass 实例

### `FogPass` `interface` `@experimental`

雾 Pass 实例。

```ts
interface FogPass
```

源码定位: [`src/packages/postprocess-fog/src/FogPass.ts#L33`](../../src/packages/postprocess-fog/src/FogPass.ts#L33)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `encode` | `method` | `encode(_encoder: GPURenderPassEncoder, _camera: CameraState): void` |  |
| `setDensity` | `method` | `setDensity(d: number): void` |  |
| `setColor` | `method` | `setColor(c: readonly [number, number, number, number]): void` |  |
| `setRange` | `method` | `setRange(start: number, end: number): void` |  |

### `FogPassOptions` `interface`

雾 Pass 选项。

```ts
interface FogPassOptions
```

源码定位: [`src/packages/postprocess-fog/src/FogPass.ts#L16`](../../src/packages/postprocess-fog/src/FogPass.ts#L16)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `color` | `property` | `readonly color?: readonly [number, number, number, number]` | RGBA，分量 0–1 |
| `density` | `property` | `readonly density?: number` | 密度 [0,1] |
| `start` | `property` | `readonly start?: number` | 近端（与相机空间一致，由上层解释） |
| `end` | `property` | `readonly end?: number` | 远端 |
| `type` | `property` | `readonly type?: FogType` |  |

### `FogType` `type`

雾类型。

```ts
type FogType = 'linear' | 'exponential'
```

源码定位: [`src/packages/postprocess-fog/src/FogPass.ts#L11`](../../src/packages/postprocess-fog/src/FogPass.ts#L11)

---

## `@gis-forge/postprocess-dof`

- **架构层**: `L5`（分组 `L5`）
- **入口文件**: [`src/packages/postprocess-dof/src/index.ts`](../../src/packages/postprocess-dof/src/index.ts)
- **职责**: 景深虚化（Depth of Field）WebGPU 后处理通道

### `createDOFPass` `function` `@experimental`

创建景深 Pass。

```ts
function createDOFPass(options: DOFPassOptions = {}): DOFPass
```

源码定位: [`src/packages/postprocess-dof/src/DOFPass.ts#L45`](../../src/packages/postprocess-dof/src/DOFPass.ts#L45)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `DOFPassOptions` | 可选 | 景深参数 |

**返回值**: `DOFPass` — Pass 实例

### `DOFPass` `interface` `@experimental`

景深 Pass 实例。

```ts
interface DOFPass
```

源码定位: [`src/packages/postprocess-dof/src/DOFPass.ts#L31`](../../src/packages/postprocess-dof/src/DOFPass.ts#L31)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `encode` | `method` | `encode(_encoder: GPURenderPassEncoder, _camera: CameraState): void` |  |
| `setFocusDistance` | `method` | `setFocusDistance(d: number): void` |  |
| `setAperture` | `method` | `setAperture(a: number): void` |  |

### `DOFPassOptions` `interface`

景深 Pass 选项。

```ts
interface DOFPassOptions
```

源码定位: [`src/packages/postprocess-dof/src/DOFPass.ts#L16`](../../src/packages/postprocess-dof/src/DOFPass.ts#L16)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `focusDistance` | `property` | `readonly focusDistance?: number` | 对焦距离（场景单位） |
| `aperture` | `property` | `readonly aperture?: number` | 光圈（越大越浅景深） |
| `maxBlur` | `property` | `readonly maxBlur?: number` | 最大模糊半径（像素） |
| `bokehShape` | `property` | `readonly bokehShape?: BokehShape` |  |

### `BokehShape` `type`

散景形状。

```ts
type BokehShape = 'circle' | 'hexagon'
```

源码定位: [`src/packages/postprocess-dof/src/DOFPass.ts#L11`](../../src/packages/postprocess-dof/src/DOFPass.ts#L11)

---

## `@gis-forge/postprocess-outline`

- **架构层**: `L5`（分组 `L5`）
- **入口文件**: [`src/packages/postprocess-outline/src/index.ts`](../../src/packages/postprocess-outline/src/index.ts)
- **职责**: 要素高亮描边（Outline）后处理通道

### `createOutlinePass` `function` `@experimental`

创建轮廓 Pass。

```ts
function createOutlinePass(options: OutlinePassOptions = {}): OutlinePass
```

源码定位: [`src/packages/postprocess-outline/src/OutlinePass.ts#L41`](../../src/packages/postprocess-outline/src/OutlinePass.ts#L41)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `OutlinePassOptions` | 可选 | 轮廓样式 |

**返回值**: `OutlinePass` — Pass 实例

### `OutlinePass` `interface` `@experimental`

轮廓 Pass 实例。

```ts
interface OutlinePass
```

源码定位: [`src/packages/postprocess-outline/src/OutlinePass.ts#L27`](../../src/packages/postprocess-outline/src/OutlinePass.ts#L27)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `encode` | `method` | `encode(_encoder: GPURenderPassEncoder, _camera: CameraState): void` |  |
| `setColor` | `method` | `setColor(c: readonly [number, number, number, number]): void` |  |
| `setWidth` | `method` | `setWidth(px: number): void` |  |

### `OutlinePassOptions` `interface`

轮廓 Pass 选项。

```ts
interface OutlinePassOptions
```

源码定位: [`src/packages/postprocess-outline/src/OutlinePass.ts#L11`](../../src/packages/postprocess-outline/src/OutlinePass.ts#L11)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `color` | `property` | `readonly color?: readonly [number, number, number, number]` | RGBA 0–1 |
| `width` | `property` | `readonly width?: number` | 线宽 1–5 px |
| `threshold` | `property` | `readonly threshold?: number` | 边缘阈值 0–1 |
| `selectedOnly` | `property` | `readonly selectedOnly?: boolean` | 仅选中要素 |

---

## `@gis-forge/source-wmts`

- **架构层**: `L5`（分组 `L5`）
- **入口文件**: [`src/packages/source-wmts/src/index.ts`](../../src/packages/source-wmts/src/index.ts)
- **职责**: OGC WMTS 瓦片地图服务数据源适配器

### `WMTSSource` `class` `@stable`

OGC WMTS（Web Map Tile Service）数据源。

支持 KVP（查询字符串）和 RESTful（URL 模板）两种请求模式。
负责构建瓦片请求 URL、管理维度参数、解析 Capabilities 文档，
以及处理瓦片加载生命周期（含取消和过期）。

这是一个纯数据源，不继承 Layer，不参与渲染管线。
由上层图层（如 RasterTileLayer）组合使用。

```ts
class WMTSSource
```

源码定位: [`src/packages/source-wmts/src/WMTSSource.ts#L661`](../../src/packages/source-wmts/src/WMTSSource.ts#L661)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'wmts'` | 数据源类型标识，用于运行时类型鉴别 |
| `constructor` | `constructor` | `constructor(options: WMTSSourceOptions)` | 创建 WMTS 数据源实例。 |
| `initialize` | `method` | `async initialize(_context?: unknown): Promise<void>` | 初始化数据源。 建立默认的 zoom → TileMatrix 映射表。 可选传入上下文参数用于高级场景（当前保留）。 |
| `destroy` | `method` | `destroy(): void` | 销毁数据源，释放所有资源。 取消所有进行中的瓦片请求，清除内部状态。 调用后此实例不可再使用。 |
| `getMetadata` | `method` | `getMetadata(): WMTSSourceMetadata` | 获取数据源元数据。 |
| `loadTile` | `method` | `async loadTile(params: WMTSTileLoadParams): Promise<WMTSTileLoadResult>` | 加载指定坐标的瓦片数据。 根据请求模式（KVP / RESTful）构建 URL，发起 fetch 请求，返回二进制数据。 支持通过 AbortSignal 取消请求。 |
| `cancelTile` | `method` | `cancelTile(coord: TileCoord): void` | 取消指定瓦片坐标的加载请求。 如果该瓦片有活跃的 fetch 请求，将通过 AbortController 取消。 |
| `getCapabilities` | `method` | `async getCapabilities(): Promise<WMTSCapabilities>` | 获取 WMTS Capabilities 文档。 首次调用时从服务器获取（当前 MVP 版本返回桩数据），后续返回缓存。 解析完成后会更新 zoom → TileMatrix 映射表。 |
| `setDimension` | `method` | `setDimension(name: string, value: string \| undefined): void` | 动态设置或更新维度参数值。 设置后后续的瓦片请求将携带新的维度值。 常用于时间维度切换（如气象数据的 TIME 维度）。 |

**示例**:

```ts
const source = new WMTSSource({
  url: 'https://maps.example.com/wmts',
  layer: 'satellite',
  matrixSet: 'EPSG:3857',
  requestMode: 'KVP',
});
await source.initialize();
const tile = await source.loadTile({ coord: { x: 1, y: 0, z: 1 } });
```

### `createWMTSSource` `function`

工厂函数：创建 WMTS 数据源（与 `new WMTSSource(options)` 等价）。

```ts
function createWMTSSource(options: WMTSSourceOptions): WMTSSource
```

源码定位: [`src/packages/source-wmts/src/index.ts#L17`](../../src/packages/source-wmts/src/index.ts#L17)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `WMTSSourceOptions` | 必填 | WMTS 配置 |

**返回值**: `WMTSSource` — WMTSSource 实例

### `TileMatrixDescriptor` `interface` `@stable`

单个 TileMatrix（瓦片矩阵）描述。
对应 WMTS Capabilities 中 <TileMatrix> 元素的关键字段。

```ts
interface TileMatrixDescriptor
```

源码定位: [`src/packages/source-wmts/src/WMTSSource.ts#L196`](../../src/packages/source-wmts/src/WMTSSource.ts#L196)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `identifier` | `property` | `readonly identifier: string` | TileMatrix 标识符（通常是数字字符串如 "0"、"1"，或类似 "EPSG:3857:0"） |
| `scaleDenominator` | `property` | `readonly scaleDenominator: number` | 比例尺分母。 与 OGC_PIXEL_SIZE 结合可计算地面分辨率： groundResolution = scaleDenominator × 0.00028（米/像素）。 |
| `topLeftCorner` | `property` | `readonly topLeftCorner: [number, number]` | 瓦片矩阵左上角坐标 [x, y]。 CRS 相关：EPSG:3857 下为投影坐标（米），EPSG:4326 下为 [lon, lat]（度）。 |
| `tileWidth` | `property` | `readonly tileWidth: number` | 单个瓦片宽度（像素），常见值 256 或 512 |
| `tileHeight` | `property` | `readonly tileHeight: number` | 单个瓦片高度（像素），常见值 256 或 512 |
| `matrixWidth` | `property` | `readonly matrixWidth: number` | 矩阵宽度（瓦片列数） |
| `matrixHeight` | `property` | `readonly matrixHeight: number` | 矩阵高度（瓦片行数） |

### `TileMatrixSetDescriptor` `interface` `@stable`

TileMatrixSet（瓦片矩阵集）描述。
一个 TileMatrixSet 包含一组按分辨率排列的 TileMatrix。

```ts
interface TileMatrixSetDescriptor
```

源码定位: [`src/packages/source-wmts/src/WMTSSource.ts#L232`](../../src/packages/source-wmts/src/WMTSSource.ts#L232)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `identifier` | `property` | `readonly identifier: string` | 矩阵集标识符，如 `'EPSG:3857'`、`'GoogleMapsCompatible'` |
| `supportedCRS` | `property` | `readonly supportedCRS: string` | 支持的坐标参考系 URI，如 `'urn:ogc:def:crs:EPSG::3857'` |
| `matrices` | `property` | `readonly matrices: TileMatrixDescriptor[]` | 包含的 TileMatrix 列表，按 scaleDenominator 从大到小（zoom 从小到大）排列 |

### `WMTSCapabilities` `interface` `@stable`

WMTS 能力文档解析结果。
包含服务中所有图层、矩阵集和资源 URL 模板信息。

```ts
interface WMTSCapabilities
```

源码定位: [`src/packages/source-wmts/src/WMTSSource.ts#L299`](../../src/packages/source-wmts/src/WMTSSource.ts#L299)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `title` | `property` | `readonly title: string` | 服务标题 |
| `layers` | `property` | `readonly layers: WMTSLayerDescriptor[]` | 可用图层列表 |
| `matrixSets` | `property` | `readonly matrixSets: TileMatrixSetDescriptor[]` | 可用瓦片矩阵集列表 |
| `resourceUrls` | `property` | `readonly resourceUrls?: WMTSResourceUrl[]` | RESTful 资源 URL 模板列表。 仅当服务支持 RESTful 编码时存在。 |

### `WMTSLayerDescriptor` `interface` `@stable`

WMTS 图层描述信息。
对应 Capabilities 文档中 <Layer> 元素的摘要。

```ts
interface WMTSLayerDescriptor
```

源码定位: [`src/packages/source-wmts/src/WMTSSource.ts#L249`](../../src/packages/source-wmts/src/WMTSSource.ts#L249)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `identifier` | `property` | `readonly identifier: string` | 图层标识符 |
| `title` | `property` | `readonly title: string` | 图层标题（可读） |
| `styles` | `property` | `readonly styles: string[]` | 图层支持的样式标识符列表 |
| `tileMatrixSetLinks` | `property` | `readonly tileMatrixSetLinks: string[]` | 图层支持的 TileMatrixSet 标识符列表 |
| `formats` | `property` | `readonly formats: string[]` | 图层支持的格式列表，如 ['image/png', 'image/jpeg'] |
| `wgs84BBox` | `property` | `readonly wgs84BBox?: BBox2D` | 图层地理范围（WGS-84 经纬度）。 来源于 Capabilities 中的 <ows:WGS84BoundingBox>。 可选，部分服务不提供此字段。 |

### `WMTSResourceUrl` `interface` `@stable`

WMTS ResourceURL 模板描述。
仅 RESTful 模式使用。

```ts
interface WMTSResourceUrl
```

源码定位: [`src/packages/source-wmts/src/WMTSSource.ts#L279`](../../src/packages/source-wmts/src/WMTSSource.ts#L279)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `format` | `property` | `readonly format: string` | 资源格式（MIME 类型），如 'image/png' |
| `resourceType` | `property` | `readonly resourceType: string` | 资源类型，通常为 'tile' |
| `template` | `property` | `readonly template: string` | URL 模板字符串，含 OGC 标准占位符。 如 `'https://example.com/{Style}/{TileMatrixSet}/{TileMatrix}/{TileRow}/{TileCol}.png'` |

### `WMTSSourceMetadata` `interface` `@stable`

WMTS 数据源元数据。

```ts
interface WMTSSourceMetadata
```

源码定位: [`src/packages/source-wmts/src/WMTSSource.ts#L353`](../../src/packages/source-wmts/src/WMTSSource.ts#L353)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'wmts'` | 数据源类型标识 |
| `layer` | `property` | `readonly layer: string` | 当前配置的图层标识符 |
| `matrixSet` | `property` | `readonly matrixSet: string` | 当前配置的矩阵集标识符 |
| `style` | `property` | `readonly style: string` | 当前配置的样式 |
| `format` | `property` | `readonly format: string` | 当前配置的格式 |
| `requestMode` | `property` | `readonly requestMode: WMTSRequestMode` | 请求模式 |
| `initialized` | `property` | `readonly initialized: boolean` | 是否已初始化 |

### `WMTSSourceOptions` `interface` `@stable`

WMTS 数据源配置选项。
创建 WMTSSource 时传入，指定服务端点、图层、样式等参数。

```ts
interface WMTSSourceOptions
```

源码定位: [`src/packages/source-wmts/src/WMTSSource.ts#L110`](../../src/packages/source-wmts/src/WMTSSource.ts#L110)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `url` | `property` | `readonly url: string` | WMTS 服务端点 URL。 KVP 模式下为基础 URL（参数将附加为查询字符串）， RESTful 模式下为 URL 模板（含 {TileMatrix}/{TileRow}/{TileCol} 等占位符）。 必填项，不得为空字符串。 |
| `layer` | `property` | `readonly layer: string` | 请求的图层标识符。 对应 WMTS Capabilities 文档中 <Layer><ows:Identifier> 的值。 必填项，大小写敏感。 |
| `style` | `property` | `readonly style?: string` | 图层样式标识符。 对应 WMTS Capabilities 中 <Style><ows:Identifier>。 默认值：`'default'`。 |
| `matrixSet` | `property` | `readonly matrixSet: string` | 瓦片矩阵集标识符。 指定使用的坐标系和分辨率层级方案，如 `'EPSG:3857'`、`'GoogleMapsCompatible'`。 必填项，需与 Capabilities 中的 TileMatrixSet 匹配。 |
| `format` | `property` | `readonly format?: string` | 瓦片输出格式（MIME 类型）。 常见值：`'image/png'`（透明）、`'image/jpeg'`（高压缩）、`'image/webp'`。 默认值：`'image/png'`。 |
| `requestMode` | `property` | `readonly requestMode?: WMTSRequestMode` | 请求模式。 - `'KVP'`：Key-Value-Pair，参数附加为 URL 查询字符串（默认） - `'RESTful'`：使用 ResourceURL 模板，替换 {Style}/{TileMatrixSet}/{TileMatrix}/{TileRow}/{TileCol} 默认值：`'KVP'`。 |
| `dimensions` | `property` | `readonly dimensions?: Record<string, string>` | 额外维度参数映射（如时间维度 TIME、高度维度 ELEVATION）。 Key 为维度名，Value 为维度值字符串。 WMTS 标准允许服务端声明任意自定义维度。 |
| `subdomains` | `property` | `readonly subdomains?: string[]` | 子域名数组，用于域名分散（Domain Sharding）提升并发请求数。 URL 中的 `{s}` 占位符将按轮询替换为子域名。 可选，若 URL 不含 `{s}` 则忽略。 |
| `headers` | `property` | `readonly headers?: Record<string, string>` | 自定义 HTTP 请求头。 用于鉴权（Authorization）、自定义 User-Agent 等场景。 不得包含 Content-Type（由引擎自动设置）。 |
| `tileExpiration` | `property` | `readonly tileExpiration?: number` | 瓦片缓存过期时间（毫秒）。 覆盖服务器返回的 Cache-Control 策略。 0 表示不缓存，undefined 使用服务器策略或默认 24 小时。 |

**示例**:

```ts
const options: WMTSSourceOptions = {
  url: 'https://example.com/wmts',
  layer: 'satellite',
  matrixSet: 'EPSG:3857',
  style: 'default',
  format: 'image/png',
  requestMode: 'KVP',
};
```

### `WMTSTileLoadParams` `interface` `@stable`

瓦片加载参数（传给 loadTile）。

```ts
interface WMTSTileLoadParams
```

源码定位: [`src/packages/source-wmts/src/WMTSSource.ts#L321`](../../src/packages/source-wmts/src/WMTSSource.ts#L321)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `coord` | `property` | `readonly coord: TileCoord` | 瓦片坐标 |
| `signal` | `property` | `readonly signal?: AbortSignal` | 请求取消信号 |

### `WMTSTileLoadResult` `interface` `@stable`

瓦片加载结果。

```ts
interface WMTSTileLoadResult
```

源码定位: [`src/packages/source-wmts/src/WMTSSource.ts#L334`](../../src/packages/source-wmts/src/WMTSSource.ts#L334)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `data` | `property` | `readonly data: ArrayBuffer` | 瓦片图像二进制数据 |
| `coord` | `property` | `readonly coord: TileCoord` | 瓦片坐标（回传便于上层匹配） |
| `expiresAt` | `property` | `readonly expiresAt?: number` | 缓存过期时间戳（Unix 毫秒），undefined 表示未知 |
| `byteSize` | `property` | `readonly byteSize: number` | 瓦片字节大小 |

### `WMTSRequestMode` `type` `@stable`

WMTS 请求模式。
- `'KVP'`：Key-Value-Pair 查询字符串方式，通用性最强
- `'RESTful'`：RESTful URL 模板方式，CDN 友好

```ts
type WMTSRequestMode = 'KVP' | 'RESTful'
```

源码定位: [`src/packages/source-wmts/src/WMTSSource.ts#L92`](../../src/packages/source-wmts/src/WMTSSource.ts#L92)

---

## `@gis-forge/source-wms`

- **架构层**: `L5`（分组 `L5`）
- **入口文件**: [`src/packages/source-wms/src/index.ts`](../../src/packages/source-wms/src/index.ts)
- **职责**: OGC WMS 动态出图服务数据源适配器

### `WMSSource` `class` `@stable`

OGC WMS（Web Map Service）数据源。

支持 WMS 1.1.1 和 1.3.0 版本，自动处理 BBOX 轴序差异。
提供 GetMap（瓦片化请求）和 GetFeatureInfo（点查询）能力。

这是一个纯数据源，不继承 Layer，不参与渲染管线。
由上层图层（如 RasterTileLayer）组合使用。

```ts
class WMSSource
```

源码定位: [`src/packages/source-wms/src/WMSSource.ts#L527`](../../src/packages/source-wms/src/WMSSource.ts#L527)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'wms'` | 数据源类型标识 |
| `constructor` | `constructor` | `constructor(options: WMSSourceOptions)` | 创建 WMS 数据源实例。 |
| `initialize` | `method` | `async initialize(): Promise<void>` | 初始化数据源。 验证配置并准备内部状态。 |
| `destroy` | `method` | `destroy(): void` | 销毁数据源，释放所有资源。 取消所有进行中的请求。 |
| `getMetadata` | `method` | `getMetadata(): WMSSourceMetadata` | 获取数据源元数据。 |
| `loadTile` | `method` | `async loadTile(params: WMSTileLoadParams): Promise<WMSTileLoadResult>` | 加载指定坐标的瓦片（通过 WMS GetMap 请求）。 根据瓦片坐标计算 BBOX，构建 GetMap URL，发起请求。 |
| `cancelTile` | `method` | `cancelTile(coord: TileCoord): void` | 取消指定瓦片坐标的加载请求。 |
| `getFeatureInfo` | `method` | `async getFeatureInfo(lon: number, lat: number, zoom: number): Promise<WMSFeatureInfoResult>` | 执行 GetFeatureInfo 点查询。 给定经纬度和缩放级别，向 WMS 服务查询该位置的要素信息。 |
| `getCapabilities` | `method` | `async getCapabilities(): Promise<WMSCapabilities>` | 获取 WMS Capabilities 文档。 MVP 阶段返回基于当前配置的桩数据。 |

**示例**:

```ts
const source = new WMSSource({
  url: 'https://maps.example.com/wms',
  layers: 'roads,buildings',
  version: '1.3.0',
  crs: 'EPSG:3857',
});
await source.initialize();
const tile = await source.loadTile({ coord: { x: 1, y: 0, z: 1 } });
```

### `createWMSSource` `function`

工厂函数：创建 WMS 数据源（与 `new WMSSource(options)` 等价）。

```ts
function createWMSSource(options: WMSSourceOptions): WMSSource
```

源码定位: [`src/packages/source-wms/src/index.ts#L17`](../../src/packages/source-wms/src/index.ts#L17)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `WMSSourceOptions` | 必填 | WMS 配置 |

**返回值**: `WMSSource` — WMSSource 实例

### `WMSCapabilities` `interface` `@experimental`

WMS Capabilities 简要结果。

```ts
interface WMSCapabilities
```

源码定位: [`src/packages/source-wms/src/WMSSource.ts#L273`](../../src/packages/source-wms/src/WMSSource.ts#L273)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `title` | `property` | `readonly title: string` | 服务标题 |
| `abstract` | `property` | `readonly abstract: string` | 服务摘要 |
| `layers` | `property` | `readonly layers: WMSLayerDescriptor[]` | 可用图层列表 |
| `formats` | `property` | `readonly formats: string[]` | 支持的输出格式列表 |

### `WMSFeatureInfoResult` `interface` `@stable`

GetFeatureInfo 查询结果。

```ts
interface WMSFeatureInfoResult
```

源码定位: [`src/packages/source-wms/src/WMSSource.ts#L254`](../../src/packages/source-wms/src/WMSSource.ts#L254)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `content` | `property` | `readonly content: string` | 原始响应文本内容（GML/JSON/HTML/TEXT，取决于服务配置） |
| `contentType` | `property` | `readonly contentType: string` | 响应的 Content-Type |
| `longitude` | `property` | `readonly longitude: number` | 查询的经度（WGS-84） |
| `latitude` | `property` | `readonly latitude: number` | 查询的纬度（WGS-84） |

### `WMSLayerDescriptor` `interface` `@experimental`

WMS 图层描述信息。

```ts
interface WMSLayerDescriptor
```

源码定位: [`src/packages/source-wms/src/WMSSource.ts#L292`](../../src/packages/source-wms/src/WMSSource.ts#L292)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `name` | `property` | `readonly name: string` | 图层名称（用于 LAYERS 参数） |
| `title` | `property` | `readonly title: string` | 图层标题（可读） |
| `queryable` | `property` | `readonly queryable: boolean` | 图层是否可查询（支持 GetFeatureInfo） |
| `crsList` | `property` | `readonly crsList: string[]` | 支持的 CRS 列表 |
| `wgs84BBox` | `property` | `readonly wgs84BBox?: BBox2D` | 地理范围（WGS-84），可选 |

### `WMSSourceMetadata` `interface` `@stable`

WMS 数据源元数据。

```ts
interface WMSSourceMetadata
```

源码定位: [`src/packages/source-wms/src/WMSSource.ts#L314`](../../src/packages/source-wms/src/WMSSource.ts#L314)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'wms'` | 数据源类型标识 |
| `layers` | `property` | `readonly layers: string` | 请求的图层列表 |
| `version` | `property` | `readonly version: WMSVersion` | WMS 版本 |
| `crs` | `property` | `readonly crs: string` | 坐标参考系 |
| `format` | `property` | `readonly format: string` | 输出格式 |
| `tileSize` | `property` | `readonly tileSize: number` | 瓦片尺寸 |
| `initialized` | `property` | `readonly initialized: boolean` | 是否已初始化 |

### `WMSSourceOptions` `interface` `@stable`

WMS 数据源配置选项。

```ts
interface WMSSourceOptions
```

源码定位: [`src/packages/source-wms/src/WMSSource.ts#L145`](../../src/packages/source-wms/src/WMSSource.ts#L145)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `url` | `property` | `readonly url: string` | WMS 服务端点 URL（不含查询参数）。 必填项，不得为空。 |
| `layers` | `property` | `readonly layers: string` | 请求的图层名列表（逗号分隔字符串）。 对应 WMS GetMap 的 LAYERS 参数。 必填项，至少包含一个图层名。 |
| `version` | `property` | `readonly version?: WMSVersion` | WMS 协议版本。 默认值：`'1.3.0'`。 |
| `crs` | `property` | `readonly crs?: string` | 坐标参考系标识符。 WMS 1.1.1 使用 SRS 参数，1.3.0 使用 CRS 参数。 默认值：`'EPSG:3857'`。 |
| `format` | `property` | `readonly format?: string` | 输出图像格式（MIME 类型）。 默认值：`'image/png'`。 |
| `transparent` | `property` | `readonly transparent?: boolean` | 是否请求透明背景。 对应 GetMap 的 TRANSPARENT 参数。 默认值：`true`。 |
| `styles` | `property` | `readonly styles?: string` | 图层样式列表（逗号分隔字符串）。 与 layers 一一对应，空字符串表示使用默认样式。 可选，未设置时服务端使用默认样式。 |
| `tileSize` | `property` | `readonly tileSize?: 256 \| 512` | 瓦片尺寸（像素），256 或 512。 影响 GetMap 请求的 WIDTH/HEIGHT 参数和 BBOX 计算。 默认值：`256`。 |
| `customParams` | `property` | `readonly customParams?: Record<string, string>` | 自定义查询参数。 附加到每个 GetMap 请求 URL 中的额外键值对。 不得覆盖标准 WMS 参数（如 SERVICE、VERSION、REQUEST 等）。 |
| `headers` | `property` | `readonly headers?: Record<string, string>` | 自定义 HTTP 请求头。 用于鉴权或自定义 User-Agent。 |

**示例**:

```ts
const options: WMSSourceOptions = {
  url: 'https://example.com/wms',
  layers: 'roads,buildings',
  version: '1.3.0',
  crs: 'EPSG:3857',
  format: 'image/png',
  transparent: true,
  tileSize: 256,
};
```

### `WMSTileLoadParams` `interface` `@stable`

WMS 瓦片加载参数。

```ts
interface WMSTileLoadParams
```

源码定位: [`src/packages/source-wms/src/WMSSource.ts#L222`](../../src/packages/source-wms/src/WMSSource.ts#L222)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `coord` | `property` | `readonly coord: TileCoord` | 瓦片坐标 |
| `signal` | `property` | `readonly signal?: AbortSignal` | 请求取消信号 |

### `WMSTileLoadResult` `interface` `@stable`

WMS 瓦片加载结果。

```ts
interface WMSTileLoadResult
```

源码定位: [`src/packages/source-wms/src/WMSSource.ts#L235`](../../src/packages/source-wms/src/WMSSource.ts#L235)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `data` | `property` | `readonly data: ArrayBuffer` | 瓦片图像二进制数据 |
| `coord` | `property` | `readonly coord: TileCoord` | 瓦片坐标 |
| `expiresAt` | `property` | `readonly expiresAt?: number` | 缓存过期时间戳（Unix 毫秒） |
| `byteSize` | `property` | `readonly byteSize: number` | 瓦片字节大小 |

### `WMSVersion` `type` `@stable`

WMS 协议版本。
- `'1.1.1'`：广泛支持的旧版，BBOX 始终为 [minX, minY, maxX, maxY]
- `'1.3.0'`：当前标准，部分 CRS 有轴序反转

```ts
type WMSVersion = '1.1.1' | '1.3.0'
```

源码定位: [`src/packages/source-wms/src/WMSSource.ts#L127`](../../src/packages/source-wms/src/WMSSource.ts#L127)

---

## `@gis-forge/source-wfs`

- **架构层**: `L5`（分组 `L5`）
- **入口文件**: [`src/packages/source-wfs/src/index.ts`](../../src/packages/source-wfs/src/index.ts)
- **职责**: OGC WFS 矢量要素查询与分页加载数据源

### `WFSSource` `class` `@stable`

OGC WFS（Web Feature Service）数据源。

从 WFS 服务获取矢量要素（Feature），支持：
- BBOX 空间过滤加载和全量加载两种策略
- WFS 2.0.0 标准分页（STARTINDEX + COUNT）
- CQL 过滤器动态切换
- BBOX 缓存避免重复请求
- DescribeFeatureType 元数据查询

这是一个纯数据源，不继承 Layer，不参与渲染管线。

```ts
class WFSSource
```

源码定位: [`src/packages/source-wfs/src/WFSSource.ts#L373`](../../src/packages/source-wfs/src/WFSSource.ts#L373)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'wfs'` | 数据源类型标识 |
| `constructor` | `constructor` | `constructor(options: WFSSourceOptions)` | 创建 WFS 数据源实例。 |
| `initialize` | `method` | `async initialize(): Promise<void>` | 初始化数据源。 |
| `destroy` | `method` | `destroy(): void` | 销毁数据源，释放所有资源。 |
| `getMetadata` | `method` | `getMetadata(): WFSSourceMetadata` | 获取数据源元数据。 |
| `loadFeatures` | `method` | `async loadFeatures(extent: BBox2D, zoom: number, signal?: AbortSignal): Promise<Feature[]>` | 加载指定范围内的矢量要素。  根据 strategy 策略决定加载行为： - `'bbox'`：按 extent 参数请求范围内的要素，支持 BBOX 缓存 - `'all'`：忽略 extent 参数，首次加载全部要素后缓存  支持分页请求（WFS 2.0.0 的 STARTINDEX + COUNT 参数）， 最多请求 MAX_PAGES（10）页，防止无限循环。 |
| `cancelTile` | `method` | `cancelTile(coord: TileCoord): void` | 取消指定瓦片坐标的加载请求。 WFS 是非瓦片化数据源，但为统一接口保留此方法。 实际取消的是以 tileKey 为标识的请求。 |
| `describeFeatureType` | `method` | `async describeFeatureType(): Promise<WFSFeatureTypeDescription>` | 查询要素类型描述信息（DescribeFeatureType）。 MVP 阶段返回基于配置的桩数据。 |
| `setCQLFilter` | `method` | `setCQLFilter(filter: string \| undefined): void` | 动态设置或清除 CQL 过滤器。 更改后会清除缓存，下次 loadFeatures 将重新请求。 |

**示例**:

```ts
const source = new WFSSource({
  url: 'https://example.com/wfs',
  typeName: 'buildings',
  strategy: 'bbox',
});
await source.initialize();
const features = await source.loadFeatures(
  { west: 116.0, south: 39.5, east: 117.0, north: 40.5 }, 12
);
```

### `createWFSSource` `function`

工厂函数：创建 WFS 数据源（与 `new WFSSource(options)` 等价）。

```ts
function createWFSSource(options: WFSSourceOptions): WFSSource
```

源码定位: [`src/packages/source-wfs/src/index.ts#L17`](../../src/packages/source-wfs/src/index.ts#L17)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `WFSSourceOptions` | 必填 | WFS 配置 |

**返回值**: `WFSSource` — WFSSource 实例

### `WFSFeatureTypeDescription` `interface` `@experimental`

WFS DescribeFeatureType 结果。

```ts
interface WFSFeatureTypeDescription
```

源码定位: [`src/packages/source-wfs/src/WFSSource.ts#L195`](../../src/packages/source-wfs/src/WFSSource.ts#L195)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `typeName` | `property` | `readonly typeName: string` | 要素类型名称 |
| `properties` | `property` | `readonly properties: WFSPropertyDescriptor[]` | 属性描述列表 |

### `WFSPropertyDescriptor` `interface` `@experimental`

WFS 属性描述。

```ts
interface WFSPropertyDescriptor
```

源码定位: [`src/packages/source-wfs/src/WFSSource.ts#L208`](../../src/packages/source-wfs/src/WFSSource.ts#L208)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `name` | `property` | `readonly name: string` | 属性名称 |
| `type` | `property` | `readonly type: string` | 属性类型（如 'xsd:string'、'xsd:integer'、'gml:PointPropertyType'） |
| `nillable` | `property` | `readonly nillable: boolean` | 是否可为空 |
| `minOccurs` | `property` | `readonly minOccurs: number` | 最小出现次数 |
| `maxOccurs` | `property` | `readonly maxOccurs: number` | 最大出现次数（-1 表示无限） |

### `WFSSourceMetadata` `interface` `@stable`

WFS 数据源元数据。

```ts
interface WFSSourceMetadata
```

源码定位: [`src/packages/source-wfs/src/WFSSource.ts#L230`](../../src/packages/source-wfs/src/WFSSource.ts#L230)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'wfs'` | 数据源类型标识 |
| `typeName` | `property` | `readonly typeName: string` | 要素类型名称 |
| `version` | `property` | `readonly version: WFSVersion` | WFS 版本 |
| `outputFormat` | `property` | `readonly outputFormat: string` | 输出格式 |
| `srsName` | `property` | `readonly srsName: string` | 空间参考系 |
| `strategy` | `property` | `readonly strategy: WFSStrategy` | 加载策略 |
| `cqlFilter` | `property` | `readonly cqlFilter: string \| undefined` | 当前 CQL 过滤表达式 |
| `loadedFeatureCount` | `property` | `readonly loadedFeatureCount: number` | 已加载的要素总数 |
| `initialized` | `property` | `readonly initialized: boolean` | 是否已初始化 |

### `WFSSourceOptions` `interface` `@stable`

WFS 数据源配置选项。

```ts
interface WFSSourceOptions
```

源码定位: [`src/packages/source-wfs/src/WFSSource.ts#L115`](../../src/packages/source-wfs/src/WFSSource.ts#L115)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `url` | `property` | `readonly url: string` | WFS 服务端点 URL（不含查询参数）。 必填项，不得为空。 |
| `typeName` | `property` | `readonly typeName: string` | 要素类型名称（TypeName）。 对应 WFS Capabilities 中 <FeatureType><Name> 的值。 WFS 2.0.0 使用 typeNames（复数），1.1.0 使用 typeName（单数）。 必填项，大小写敏感。 |
| `version` | `property` | `readonly version?: WFSVersion` | WFS 协议版本。 默认值：`'2.0.0'`。 |
| `outputFormat` | `property` | `readonly outputFormat?: string` | 输出格式（MIME 类型）。 推荐使用 `'application/json'`（GeoJSON）。 默认值：`'application/json'`。 |
| `srsName` | `property` | `readonly srsName?: string` | 空间参考系名称。 默认值：`'EPSG:4326'`。 |
| `maxFeatures` | `property` | `readonly maxFeatures?: number` | 最大返回要素数。 所有分页总和不超过此上限。 默认值：`10000`。 |
| `cqlFilter` | `property` | `readonly cqlFilter?: string` | CQL 过滤表达式。 遵循 OGC CQL 语法，如 `"population > 100000 AND country = 'CN'"`。 可选，运行时可通过 setCQLFilter 动态修改。 |
| `propertyNames` | `property` | `readonly propertyNames?: string[]` | 请求的属性名列表。 指定后仅返回这些属性字段，减少传输数据量。 可选，undefined 表示返回所有属性。 |
| `pageSize` | `property` | `readonly pageSize?: number` | 分页大小（每页要素数）。 默认值：`1000`。 |
| `headers` | `property` | `readonly headers?: Record<string, string>` | 自定义 HTTP 请求头。 |
| `strategy` | `property` | `readonly strategy?: WFSStrategy` | 加载策略。 默认值：`'bbox'`。 |

**示例**:

```ts
const options: WFSSourceOptions = {
  url: 'https://example.com/wfs',
  typeName: 'buildings',
  version: '2.0.0',
  strategy: 'bbox',
  pageSize: 1000,
};
```

### `WFSStrategy` `type` `@stable`

WFS 加载策略。
- `'bbox'`：按视口范围请求，适合大数据集（默认）
- `'all'`：一次加载全部要素，适合小数据集

```ts
type WFSStrategy = 'bbox' | 'all'
```

源码定位: [`src/packages/source-wfs/src/WFSSource.ts#L99`](../../src/packages/source-wfs/src/WFSSource.ts#L99)

### `WFSVersion` `type` `@stable`

WFS 协议版本。

```ts
type WFSVersion = '1.1.0' | '2.0.0'
```

源码定位: [`src/packages/source-wfs/src/WFSSource.ts#L90`](../../src/packages/source-wfs/src/WFSSource.ts#L90)

---

## `@gis-forge/source-pmtiles`

- **架构层**: `L5`（分组 `L5`）
- **入口文件**: [`src/packages/source-pmtiles/src/index.ts`](../../src/packages/source-pmtiles/src/index.ts)
- **职责**: 单文件云原生 PMTiles HTTP Range 瓦片数据源

### `PMTilesSource` `class` `@stable`

PMTiles 单文件瓦片数据源。

通过 HTTP Range Request 从 PMTiles v3 归档中按需读取瓦片。
实现 Hilbert 曲线瓦片 ID 编码、v3 头部解析、目录二分查找、
叶目录递归查找和 LRU 目录缓存。

这是一个纯数据源，不继承 Layer，不参与渲染管线。
由上层图层（如 VectorTileLayer、RasterTileLayer）组合使用。

```ts
class PMTilesSource
```

源码定位: [`src/packages/source-pmtiles/src/PMTilesSource.ts#L831`](../../src/packages/source-pmtiles/src/PMTilesSource.ts#L831)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'pmtiles'` | 数据源类型标识，用于运行时类型鉴别 |
| `constructor` | `constructor` | `constructor(options: PMTilesSourceOptions)` | 创建 PMTiles 数据源实例。 |
| `initialize` | `method` | `async initialize(): Promise<void>` | 初始化数据源。 通过 Range Request 读取文件头部（前 127 字节），解析头部信息， 然后读取并解析根目录。 |
| `destroy` | `method` | `destroy(): void` | 销毁数据源，释放所有资源。 取消所有进行中的请求，清除目录缓存。 |
| `getMetadata` | `method` | `getMetadata(): PMTilesSourceMetadata` | 获取数据源元数据。 |
| `loadTile` | `method` | `async loadTile(params: PMTilesTileLoadParams): Promise<PMTilesTileLoadResult>` | 加载指定坐标的瓦片数据。 通过 Hilbert 曲线将 (x, y, z) 转换为 tileId， 在目录（含叶目录递归查找）中定位数据偏移和长度， 然后通过 Range Request 读取瓦片数据。 |
| `cancelTile` | `method` | `cancelTile(coord: TileCoord): void` | 取消指定瓦片坐标的加载请求。 |
| `getHeader` | `method` | `getHeader(): PMTilesHeader \| null` | 获取已解析的文件头部。 |
| `getJSONMetadata` | `method` | `async getJSONMetadata(): Promise<Record<string, unknown>>` | 获取 PMTiles 嵌入的 JSON 元数据。 首次调用时通过 Range Request 读取并解析，后续返回缓存。  JSON 元数据通常包含 TileJSON 兼容字段（name、description、 attribution、vector_layers 等）。 |

**示例**:

```ts
const source = new PMTilesSource({
  url: 'https://example.com/data.pmtiles',
  tileType: 'mvt',
});
await source.initialize();
const tile = await source.loadTile({ coord: { x: 1, y: 0, z: 1 } });
```

### `createPMTilesSource` `function`

工厂函数：创建 PMTiles 数据源（与 `new PMTilesSource(options)` 等价）。

```ts
function createPMTilesSource(options: PMTilesSourceOptions): PMTilesSource
```

源码定位: [`src/packages/source-pmtiles/src/index.ts#L17`](../../src/packages/source-pmtiles/src/index.ts#L17)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `PMTilesSourceOptions` | 必填 | PMTiles 配置 |

**返回值**: `PMTilesSource` — PMTilesSource 实例

### `PMTilesCompression` `const` `@stable`

PMTiles 压缩类型枚举。
对应 v3 头部 internalCompression / tileCompression 字段的数值。

```ts
const PMTilesCompression: { NONE, GZIP, BROTLI, ZSTD }
```

源码定位: [`src/packages/source-pmtiles/src/PMTilesSource.ts#L114`](../../src/packages/source-pmtiles/src/PMTilesSource.ts#L114)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `NONE` | `property` | `NONE: 0` | 无压缩 |
| `GZIP` | `property` | `GZIP: 1` | Gzip 压缩 |
| `BROTLI` | `property` | `BROTLI: 2` | Brotli 压缩 |
| `ZSTD` | `property` | `ZSTD: 3` | Zstd 压缩 |

### `PMTilesTileType` `const` `@stable`

PMTiles 瓦片类型枚举。
对应 v3 头部 tileType 字段的数值。

```ts
const PMTilesTileType: { UNKNOWN, MVT, PNG, JPEG, WEBP, …+1 }
```

源码定位: [`src/packages/source-pmtiles/src/PMTilesSource.ts#L90`](../../src/packages/source-pmtiles/src/PMTilesSource.ts#L90)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `UNKNOWN` | `property` | `UNKNOWN: 0` | 未知类型 |
| `MVT` | `property` | `MVT: 1` | Mapbox Vector Tile (MVT / PBF) |
| `PNG` | `property` | `PNG: 2` | PNG 栅格 |
| `JPEG` | `property` | `JPEG: 3` | JPEG 栅格 |
| `WEBP` | `property` | `WEBP: 4` | WebP 栅格 |
| `AVIF` | `property` | `AVIF: 5` | AVIF 栅格 |

### `PMTilesDirectoryEntry` `interface` `@stable`

目录条目（Directory Entry）。
PMTiles v3 目录由一组 Entry 紧凑排列组成。

```ts
interface PMTilesDirectoryEntry
```

源码定位: [`src/packages/source-pmtiles/src/PMTilesSource.ts#L254`](../../src/packages/source-pmtiles/src/PMTilesSource.ts#L254)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `tileId` | `property` | `readonly tileId: number` | 瓦片 ID（Hilbert 曲线编号） |
| `offset` | `property` | `readonly offset: number` | 瓦片数据在文件中的字节偏移（相对于 tileDataOffset） |
| `length` | `property` | `readonly length: number` | 瓦片数据字节长度 |
| `runLength` | `property` | `readonly runLength: number` | 连续瓦片 run-length（运行长度）。 0 表示此条目指向叶目录（而非瓦片数据）。 ≥1 表示从 tileId 开始连续 runLength 个瓦片共享相同数据。 |

### `PMTilesHeader` `interface` `@stable`

PMTiles v3 文件头部解析结果。
包含归档的完整元信息。

```ts
interface PMTilesHeader
```

源码定位: [`src/packages/source-pmtiles/src/PMTilesSource.ts#L183`](../../src/packages/source-pmtiles/src/PMTilesSource.ts#L183)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `version` | `property` | `readonly version: number` | PMTiles 格式版本号（当前仅支持 3） |
| `rootDirectoryOffset` | `property` | `readonly rootDirectoryOffset: number` | 根目录在文件中的字节偏移 |
| `rootDirectoryLength` | `property` | `readonly rootDirectoryLength: number` | 根目录字节长度 |
| `jsonMetadataOffset` | `property` | `readonly jsonMetadataOffset: number` | JSON 元数据在文件中的字节偏移 |
| `jsonMetadataLength` | `property` | `readonly jsonMetadataLength: number` | JSON 元数据字节长度 |
| `leafDirectoryOffset` | `property` | `readonly leafDirectoryOffset: number` | 叶目录区域在文件中的字节偏移 |
| `leafDirectoryLength` | `property` | `readonly leafDirectoryLength: number` | 叶目录区域字节长度 |
| `tileDataOffset` | `property` | `readonly tileDataOffset: number` | 瓦片数据区域在文件中的字节偏移 |
| `tileDataLength` | `property` | `readonly tileDataLength: number` | 瓦片数据区域字节长度 |
| `numTiles` | `property` | `readonly numTiles: number` | 归档中包含的瓦片总数 |
| `clustered` | `property` | `readonly clustered: boolean` | 瓦片是否按 Hilbert 曲线顺序聚簇存储。 true 时可利用连续 Range Request 预取相邻瓦片。 |
| `internalCompression` | `property` | `readonly internalCompression: PMTilesCompressionValue` | 目录内部压缩方式 |
| `tileCompression` | `property` | `readonly tileCompression: PMTilesCompressionValue` | 瓦片数据压缩方式 |
| `tileType` | `property` | `readonly tileType: PMTilesTileTypeValue` | 瓦片数据类型 |
| `minZoom` | `property` | `readonly minZoom: number` | 最小可用缩放级别 |
| `maxZoom` | `property` | `readonly maxZoom: number` | 最大可用缩放级别 |
| `bounds` | `property` | `readonly bounds: BBox2D` | 数据地理范围（WGS-84 经纬度）。 由头部 minLon/minLat/maxLon/maxLat 字段构成。 |
| `center` | `property` | `readonly center: readonly [number, number, number]` | 数据中心点 [经度, 纬度, 缩放级别]。 推荐的初始视口位置。 |

### `PMTilesSourceMetadata` `interface` `@stable`

PMTiles 数据源元数据。

```ts
interface PMTilesSourceMetadata
```

源码定位: [`src/packages/source-pmtiles/src/PMTilesSource.ts#L309`](../../src/packages/source-pmtiles/src/PMTilesSource.ts#L309)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'pmtiles'` | 数据源类型标识 |
| `url` | `property` | `readonly url: string` | PMTiles 文件 URL |
| `tileType` | `property` | `readonly tileType: PMTilesTileTypeValue` | 检测到的瓦片类型 |
| `minZoom` | `property` | `readonly minZoom: number` | 最小缩放级别 |
| `maxZoom` | `property` | `readonly maxZoom: number` | 最大缩放级别 |
| `bounds` | `property` | `readonly bounds: BBox2D \| null` | 数据范围 |
| `numTiles` | `property` | `readonly numTiles: number` | 瓦片总数 |
| `initialized` | `property` | `readonly initialized: boolean` | 是否已初始化 |

### `PMTilesSourceOptions` `interface` `@stable`

PMTiles 数据源配置选项。

```ts
interface PMTilesSourceOptions
```

源码定位: [`src/packages/source-pmtiles/src/PMTilesSource.ts#L149`](../../src/packages/source-pmtiles/src/PMTilesSource.ts#L149)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `url` | `property` | `readonly url: string` | PMTiles 文件 URL。 服务器必须支持 HTTP Range Request（Accept-Ranges: bytes）。 必填项，不得为空。 |
| `tileType` | `property` | `readonly tileType?: PMTilesUserTileType` | 瓦片数据类型（友好名称）。 可选，若不指定则从 PMTiles 头部自动检测。 'pbf' 等价于 'mvt'。 |
| `headers` | `property` | `readonly headers?: Record<string, string>` | 自定义 HTTP 请求头。 用于鉴权或 CDN token。 |
| `directoryCacheSize` | `property` | `readonly directoryCacheSize?: number` | 目录缓存条目数上限。 默认值：`512`。 |

**示例**:

```ts
const options: PMTilesSourceOptions = {
  url: 'https://example.com/data.pmtiles',
  tileType: 'mvt',
  directoryCacheSize: 512,
};
```

### `PMTilesTileLoadParams` `interface` `@stable`

瓦片加载参数。

```ts
interface PMTilesTileLoadParams
```

源码定位: [`src/packages/source-pmtiles/src/PMTilesSource.ts#L277`](../../src/packages/source-pmtiles/src/PMTilesSource.ts#L277)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `coord` | `property` | `readonly coord: TileCoord` | 瓦片坐标 |
| `signal` | `property` | `readonly signal?: AbortSignal` | 请求取消信号 |

### `PMTilesTileLoadResult` `interface` `@stable`

瓦片加载结果。

```ts
interface PMTilesTileLoadResult
```

源码定位: [`src/packages/source-pmtiles/src/PMTilesSource.ts#L290`](../../src/packages/source-pmtiles/src/PMTilesSource.ts#L290)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `data` | `property` | `readonly data: ArrayBuffer` | 瓦片二进制数据（可能已压缩，取决于 tileCompression） |
| `coord` | `property` | `readonly coord: TileCoord` | 瓦片坐标 |
| `expiresAt` | `property` | `readonly expiresAt?: number` | 缓存过期时间戳（Unix 毫秒） |
| `byteSize` | `property` | `readonly byteSize: number` | 瓦片字节大小 |

### `PMTilesCompressionValue` `type`

PMTiles 压缩类型值的联合类型

```ts
type PMTilesCompressionValue = (typeof PMTilesCompression)[keyof typeof PMTilesCompression]
```

源码定位: [`src/packages/source-pmtiles/src/PMTilesSource.ts#L126`](../../src/packages/source-pmtiles/src/PMTilesSource.ts#L126)

### `PMTilesTileTypeValue` `type`

PMTiles 瓦片类型值的联合类型

```ts
type PMTilesTileTypeValue = (typeof PMTilesTileType)[keyof typeof PMTilesTileType]
```

源码定位: [`src/packages/source-pmtiles/src/PMTilesSource.ts#L106`](../../src/packages/source-pmtiles/src/PMTilesSource.ts#L106)

### `PMTilesUserTileType` `type` `@stable`

用户可指定的瓦片类型字符串（友好名称）。

```ts
type PMTilesUserTileType = 'mvt' | 'png' | 'jpg' | 'webp' | 'avif' | 'pbf'
```

源码定位: [`src/packages/source-pmtiles/src/PMTilesSource.ts#L135`](../../src/packages/source-pmtiles/src/PMTilesSource.ts#L135)

---

## `@gis-forge/source-cog`

- **架构层**: `L5`（分组 `L5`）
- **入口文件**: [`src/packages/source-cog/src/index.ts`](../../src/packages/source-cog/src/index.ts)
- **职责**: 云优化 GeoTIFF（COG）流式影像与高程数据源

### `createCOGSource` `function` `@experimental`

创建 COG 数据源。

```ts
function createCOGSource(options: COGSourceOptions): COGSource
```

源码定位: [`src/packages/source-cog/src/COGSource.ts#L163`](../../src/packages/source-cog/src/COGSource.ts#L163)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `COGSourceOptions` | 必填 | URL 与波段 |

**返回值**: `COGSource` — 数据源实例

### `COGMetadata` `interface`

COG 栅格元数据（简化）。

```ts
interface COGMetadata
```

源码定位: [`src/packages/source-cog/src/COGSource.ts#L39`](../../src/packages/source-cog/src/COGSource.ts#L39)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `width` | `property` | `readonly width: number` | 图像宽（像素） |
| `height` | `property` | `readonly height: number` | 图像高（像素） |
| `tileWidth` | `property` | `readonly tileWidth: number` | 瓦片宽 |
| `tileHeight` | `property` | `readonly tileHeight: number` | 瓦片高 |
| `pixelScale` | `property` | `readonly pixelScale: readonly [number, number, number] \| null` | 地理变换系数（像素大小与原点，若能从 GeoTIFF 标签解析） |

### `COGSource` `interface` `@experimental`

COG 数据源实例。

```ts
interface COGSource
```

源码定位: [`src/packages/source-cog/src/COGSource.ts#L67`](../../src/packages/source-cog/src/COGSource.ts#L67)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `getTile` | `method` | `getTile(z: number, x: number, y: number): Promise<COGTilePayload \| null>` |  |
| `getMetadata` | `method` | `getMetadata(): COGMetadata \| null` |  |
| `getBounds` | `method` | `getBounds(): BBox2D \| null` |  |
| `destroy` | `method` | `destroy(): void` |  |

### `COGSourceOptions` `interface`

COG 构造选项。

```ts
interface COGSourceOptions
```

源码定位: [`src/packages/source-cog/src/COGSource.ts#L25`](../../src/packages/source-cog/src/COGSource.ts#L25)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `url` | `property` | `readonly url: string` | GeoTIFF / COG URL |
| `bands` | `property` | `readonly bands?: readonly number[]` | 请求波段索引（1-based 与 TIFF 一致），默认 [1] |
| `nodata` | `property` | `readonly nodata?: number` | NoData 覆盖（若元数据未提供） |
| `overview` | `property` | `readonly overview?: boolean` | 优先读取 overview（IFD 链），默认 true |

### `COGTilePayload` `interface`

瓦片负载（JPEG/Deflate 等压缩字节，由上层解码）。

```ts
interface COGTilePayload
```

源码定位: [`src/packages/source-cog/src/COGSource.ts#L55`](../../src/packages/source-cog/src/COGSource.ts#L55)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `bytes` | `property` | `readonly bytes: Uint8Array` | 原始压缩字节 |
| `band` | `property` | `readonly band: number` | 波段索引 |

---

## `@gis-forge/source-realtime`

- **架构层**: `L5`（分组 `L5`）
- **入口文件**: [`src/packages/source-realtime/src/index.ts`](../../src/packages/source-realtime/src/index.ts)
- **职责**: WebSocket / SSE 实时流式动态目标数据源

### `createRealtimeSource` `function` `@experimental`

创建实时数据源。

```ts
function createRealtimeSource(options: RealtimeSourceOptions): RealtimeSource
```

源码定位: [`src/packages/source-realtime/src/RealtimeSource.ts#L87`](../../src/packages/source-realtime/src/RealtimeSource.ts#L87)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `RealtimeSourceOptions` | 必填 | 连接与格式 |

**返回值**: `RealtimeSource` — 数据源

### `RealtimeSource` `interface` `@experimental`

实时数据源实例。

```ts
interface RealtimeSource
```

源码定位: [`src/packages/source-realtime/src/RealtimeSource.ts#L46`](../../src/packages/source-realtime/src/RealtimeSource.ts#L46)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `connect` | `method` | `connect(): void` |  |
| `disconnect` | `method` | `disconnect(): void` |  |
| `onMessage` | `method` | `onMessage(handler: (payload: unknown) => void): void` |  |
| `onError` | `method` | `onError(handler: (err: GeoForgeError) => void): void` |  |
| `isConnected` | `method` | `isConnected(): boolean` |  |
| `getStats` | `method` | `getStats(): RealtimeStats` |  |

### `RealtimeSourceOptions` `interface`

实时源选项。

```ts
interface RealtimeSourceOptions
```

源码定位: [`src/packages/source-realtime/src/RealtimeSource.ts#L18`](../../src/packages/source-realtime/src/RealtimeSource.ts#L18)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `url` | `property` | `readonly url: string` |  |
| `type` | `property` | `readonly type: 'websocket' \| 'sse'` |  |
| `format` | `property` | `readonly format: 'geojson' \| 'protobuf'` | 载荷格式 |
| `reconnectInterval` | `property` | `readonly reconnectInterval?: number` | 重连间隔（毫秒），指数退避上限见 {@link MAX_RECONNECT_MS} |

### `RealtimeStats` `interface`

连接统计。

```ts
interface RealtimeStats
```

源码定位: [`src/packages/source-realtime/src/RealtimeSource.ts#L30`](../../src/packages/source-realtime/src/RealtimeSource.ts#L30)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `messagesReceived` | `property` | `readonly messagesReceived: number` | 已接收消息条数 |
| `errors` | `property` | `readonly errors: number` | 错误次数 |
| `reconnects` | `property` | `readonly reconnects: number` | 重连次数 |
| `bufferSize` | `property` | `readonly bufferSize: number` | 当前缓冲条数 |
