# GIS-Forge API 参考 — L6 预设层（Presets）

> 面向业务应用的开箱即用地图入口：MapFull、Map2D、Map25D、Globe3D 与内置控件。

> 本文档由 `npm run docs:api`（`scripts/generate-api-docs.ts`）直接基于 TypeScript 源码 AST 自动生成，禁止手动篡改。

## 包索引

| 包名 | 架构层 | 公共符号数 | 职责说明 |
| --- | --- | ---: | --- |
| [`@gis-forge/preset-full`](#gis-forgepreset-full) | `L6` | 65 | 统一 2D / 2.5D / 3D 单画布全量预设入口（MapFull 与全套预设类） |
| [`@gis-forge/preset-2d`](#gis-forgepreset-2d) | `L6` | 44 | 轻量 2D 平面正交地图预设、内置控件工厂与引擎初始化编排器 |
| [`@gis-forge/preset-25d`](#gis-forgepreset-25d) | `L6` | 6 | 2.5D 透视倾斜与光照阴影建筑白模地图预设（Map25D） |
| [`@gis-forge/preset-3d`](#gis-forgepreset-3d) | `L6` | 30 | WGS84 真实椭球数字地球、大气散射与后处理特效预设（Globe3D） |

---

## `@gis-forge/preset-full`

- **架构层**: `L6`（分组 `L6`）
- **入口文件**: [`src/packages/preset-full/src/index.ts`](../../src/packages/preset-full/src/index.ts)
- **职责**: 统一 2D / 2.5D / 3D 单画布全量预设入口（MapFull 与全套预设类）

### `MapFull` `class` `@experimental`

Persistent geodetic map. Device, sources, interaction bindings and scene graph share one lifetime.

```ts
class MapFull extends Map25D
```

源码定位: [`src/packages/preset-full/src/map-full.ts#L145`](../../src/packages/preset-full/src/map-full.ts#L145)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(options: MapFullOptions)` | Construct exactly one map surface. |
| `scene` | `getter` | `get scene(): Map25D['scene']` | 场景子系统逃生舱口——暴露 Layer 实例供高级用户直接操作。 |
| `camera` | `getter` | `get camera(): Map25D['camera']` | 同步暴露当前地形约束后的实际俯仰角。 |
| `getConstrainPolarAxis` | `method` | `getConstrainPolarAxis(): boolean` | Query whether 3D globe dragging locks rotation to Earth's North-South polar axis (`UNIT_Z`). |
| `setConstrainPolarAxis` | `method` | `setConstrainPolarAxis(enabled: boolean): this` | Toggle Cesium-style `UNIT_Z` polar axis locking for 3D globe dragging. |
| `currentMode` | `getter` | `get currentMode(): WorldMode` | Current destination. |
| `isMoving` | `method` | `isMoving(): boolean` | True during continuous projection or camera motion. |
| `stop` | `method` | `stop(): this` | Stop camera travel at the current location, closing the requested projection. A partly unrolled ellipsoid must never become a persistent 3D surface. |
| `setZoom` | `method` | `setZoom(...args: Parameters<Map25D['setZoom']>): this` | 设置缩放级别；可选动画。 |
| `setCenter` | `method` | `setCenter(...args: Parameters<Map25D['setCenter']>): this` | 设置地图中心；可选动画。 |
| `fitBounds` | `method` | `fitBounds(...args: Parameters<Map25D['fitBounds']>): this` | 将视图适配 bounds，可选最大 zoom 与动画。 |
| `flyTo` | `method` | `flyTo(...args: Parameters<Map25D['flyTo']>): this` | 飞行动画至目标视图（MVP：等价于平滑插值，忽略 curve 高度）。 |
| `setMode` | `method` | `setMode(mode: WorldMode, options: WorldTarget = {}): this` | Move between projections while retaining layer identity, selection and source caches. |
| `jumpTo` | `method` | `jumpTo(options: Parameters<Map25D['jumpTo']>[0]): this` | 瞬时跳转至目标视图（无 duration）。 |
| `getCameraPosition` | `method` | `getCameraPosition(): Required<UnifiedEye>` | Inspect the physical observer of a complete globe projection. Pitch follows Globe3D's horizon convention, with −90° looking straight down. |
| `setCameraPosition` | `method` | `setCameraPosition(position: Partial<UnifiedEye>): void` | Focus a WGS84 eye on its surface intersection without changing projection. An independent bank or ray entirely above the horizon has no orbit target. |
| `getPitch` | `method` | `getPitch(): number` | 返回当前俯仰角（度）。 |
| `getBounds` | `method` | `getBounds(): ReturnType<Map25D['getBounds']>` | Sample the viewport perimeter and bisect rays that miss the horizon. |
| `project` | `method` | `project(lngLat: [number, number]): [number, number]` | 以当前透视视图投影地表，包括第一帧之前或两次渲染之间的视图修改。 |
| `cartographicToScreen` | `method` | `cartographicToScreen(lon: number, lat: number, height: number = 0): [number, number] \| null` | Project an elevated feature, returning null behind the world. |
| `screenToCartographic` | `method` | `screenToCartographic(x: number, y: number): [number, number] \| null` | Report empty space explicitly for coordinate readouts and click navigation. |
| `unproject` | `method` | `unproject(point: [number, number]): [number, number]` | 反投影屏幕坐标，保留历史元组接口在天空方向返回中心的约定。 |
| `addCustomLayer` | `method` | `addCustomLayer(layer: UnifiedCustomLayer, beforeId?: string): this` | 挂载一个原生 WebGPU 统一多维自定义图层（可含前置 GPU Compute 通道）。 该图层共享 `MapFull` 的 `UnifiedFrame` 渲染目标（颜色、Color-ID 拾取与有限 Reversed-Z 深度）， 并按 `zIndex` 与内置栅格/矢量/地形图层自然融合，随 2D / 2.5D / 3D 变形同步渲染。 |
| `removeLayer` | `method` | `removeLayer(id: string): this` | 移除图层。 |
| `moveLayer` | `method` | `moveLayer(id: string, beforeId?: string): this` | 移动图层顺序。 |
| `triggerRepaint` | `method` | `triggerRepaint(): void` | Wake the next scheduled frame after asynchronous content or style changes. |
| `setFilter` | `method` | `setFilter(id: string, filter: FilterExpression): this` | 设置过滤器。 |
| `setFeatureState` | `method` | `setFeatureState(feature: { source: string; id: string \| number }, state: Record<string, unknown>): void` | 设置要素状态。 |
| `removeFeatureState` | `method` | `removeFeatureState(feature: { source: string; id: string \| number }, key?: string): void` | 移除要素状态或某键。 |
| `queryRenderedFeatures` | `method` | `async queryRenderedFeatures(area?: [number, number] \| [[number, number], [number, number]], options?: { layers?: string[]; filter?: FilterExpression }): Promise<Feature[]>` | 按最近编码的图形查询点或矩形覆盖的要素，自上而下返回。省略查询范围表示全视口。 |
| `add3DTileset` | `method` | `add3DTileset(options: { url: string; maximumScreenSpaceError?: number; show?: boolean; id?: string }): string` | Add a streamed tileset to the same depth and ID target as the ground. |
| `remove3DTileset` | `method` | `remove3DTileset(id: string): this` | Remove a tileset and release its inline source. |
| `setTerrainExaggeration` | `method` | `setTerrainExaggeration(value: number): this` | Update terrain mesh amplitude. |
| `getTerrainHeight` | `method` | `async getTerrainHeight(lon: number, lat: number): Promise<number>` | Get the current terrain height. |
| `setAtmosphereEnabled` | `method` | `setAtmosphereEnabled(value: boolean): this` | Control the rim of the ellipsoid. |
| `setShadowsEnabled` | `method` | `setShadowsEnabled(value: boolean): this` | Toggle projected building shadows. |
| `setDateTime` | `method` | `setDateTime(date: Date): this` | Compute solar direction for a UTC instant. |

**示例**:

```ts
const map=new MapFull({container:'#map',mode:'2d',center:[121.495,31.24],zoom:15})
```

### `MapFullOptions` `interface`

Full map configuration. A single geographic scene survives all view changes.

```ts
interface MapFullOptions extends Map25DOptions
```

源码定位: [`src/packages/preset-full/src/map-full.ts#L112`](../../src/packages/preset-full/src/map-full.ts#L112)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `mode` | `property` | `readonly mode: WorldMode` | Initial world projection. |
| `elevation` | `property` | `readonly elevation?: ( lon: number, lat: number, ) => number \| null` | Optional synchronous height cache in WGS84 metres. |
| `constrainPolarAxis` | `property` | `readonly constrainPolarAxis?: boolean` | Lock 3D globe left-drag rotation to Earth's North-South polar axis (`UNIT_Z`), matching CesiumJS's default `camera.constrainedAxis = Cartesian3.UNIT_Z`. Defaults to `true` so dragging stops cleanly at the North and South Poles without flipping upside down. |
| `inertiaSpin` | `property` | `readonly inertiaSpin?: number` | 3D globe spin inertia decay factor in `[0, 0.98]`, matching CesiumJS `ScreenSpaceCameraController.inertiaSpin`. Defaults to `0.9` for smooth coast-to-stop deceleration after a drag flick; set `0` to disable inertia. |

### `AttributionControl` `class` re-exported from `@gis-forge/preset-2d`

版权/归属信息控件。

```ts
class AttributionControl implements IControl
```

源码定位: [`src/packages/preset-2d/src/controls.ts#L421`](../../src/packages/preset-2d/src/controls.ts#L421)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(options?: AttributionControlOptions)` |  |
| `onAdd` | `method` | `onAdd(_map: Map2D): HTMLElement` | 控件添加到地图时调用，返回根 DOM 元素。 |
| `onRemove` | `method` | `onRemove(_map: Map2D): void` | 控件从地图移除时调用，负责解绑事件与清理。 |
| `getDefaultPosition` | `method` | `getDefaultPosition(): ControlPosition` | 默认建议停靠位置。 |

### `DamReservoirLayer` `class` `@experimental` re-exported from `@gis-forge/scene`

金沙峡谷水利枢纽 · 真实降雨蓄水与泄洪仿真 WebGPU 统一自定义图层。
通过 `map.addCustomLayer(layer)` 直接挂载至 `MapFull`，支持 3D/2.5D/2D 无缝变形与 GPU Color-ID 拾取。

```ts
class DamReservoirLayer implements UnifiedCustomLayer
```

源码定位: [`src/packages/scene/src/reservoir/dam-reservoir-layer.ts#L277`](../../src/packages/scene/src/reservoir/dam-reservoir-layer.ts#L277)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 图层唯一 id（与样式文档中 `id` 一致） |
| `type` | `property` | `readonly type: "custom"` | 图层类型固定为 `'custom'`，用于与内置矢量/栅格/地形图层区分。 |
| `source` | `property` | `readonly source: string` | 绑定的数据源 id |
| `projection` | `property` | `readonly projection: "geodetic"` | 投影标识；`ui-overlay` 表示屏幕叠加 Pass |
| `visible` | `property` | `visible: boolean` | 是否参与渲染（false 时仍保留在树中，便于快速开关） |
| `opacity` | `property` | `opacity: number` | 不透明度，范围通常 [0, 1] |
| `zIndex` | `property` | `zIndex: number` | 同投影内排序主键（越大越靠上） |
| `renderOrder` | `property` | `renderOrder: number` | 全局渲染次序（通常由 LayerManager 与 zIndex 同步） |
| `isTransparent` | `property` | `readonly isTransparent: true` | 是否包含半透明内容（用于合成排序提示） |
| `pickTokenCount` | `property` | `readonly pickTokenCount: 20` | 本图层占用的最大局部拾取 token 数量（正整数，不含背景 0）。 引擎将为其分配不冲突的 `[pickTokenBase + 1, pickTokenBase + pickTokenCount]` 区间。 缺省或为 `0` 表示不参与 Color-ID 拾取。 |
| `isLoaded` | `getter` | `get isLoaded(): boolean` | 是否已完成 WebGPU 全部管线与初始缓冲加载。 |
| `terrain` | `property` | `readonly terrain: CanyonTerrainData` | 共享的高精峡谷水文地形数据。 |
| `damBundle` | `property` | `readonly damBundle: DamModelBundle` | 参数化 3D 大坝与 5 孔可动弧形闸门网格包。 |
| `hydrology` | `property` | `readonly hydrology: HydrologyEngine` | 严格质量守恒的水文产汇流与泄洪水力学求解器。 |
| `constructor` | `constructor` | `constructor(options: DamReservoirLayerOptions = {})` | 创建水库大坝 WebGPU 综合仿真图层。 |
| `needsContinuousRender` | `getter` | `get needsContinuousRender(): boolean` | 指示 MapFull 当前帧是否需要持续 rAF 重绘。 当管线正在异步编译、水文物理活跃（降雨/泄洪/闸门启闭/汇流）或有刚修改的视觉参数时返回 `true`。 |
| `quality` | `getter` | `get quality(): ReservoirQualityTier` | 返回当前生效的粒子性能质量档位。 |
| `whenReady` | `method` | `whenReady(): Promise<void>` | 等待全部 Render 与 Compute 管线异步编译就绪。 |
| `setPreset` | `method` | `setPreset(preset: ReservoirScenarioPreset, resetState: boolean = false): void` | 切换内置调度工况预设（默认无缝衔接当前水位演进）。 |
| `resetSimulation` | `method` | `resetSimulation(preset?: ReservoirScenarioPreset): void` | 重置仿真回指定工况典型初始水位与空历史过程线。 |
| `setRainIntensity` | `method` | `setRainIntensity(mmPerHour: number): void` | 调整实时降雨强度（mm/h，0–220）。 |
| `setWind` | `method` | `setWind(speedMS: number, directionDeg: number): void` | 调整峡谷风速（m/s）与风向（度）。 |
| `setLightningEnabled` | `method` | `setLightningEnabled(enabled: boolean): void` | 开关暴雨云内闪电效果。 |
| `setAllGatesOpening` | `method` | `setAllGatesOpening(opening01: number): void` | 统一设定 5 孔弧形钢闸门目标开度 `[0, 1]`。 |
| `setGateOpening` | `method` | `setGateOpening(gateIndex: number, opening01: number): void` | 独立控制指定泄洪闸孔（`0..4`，对应 #1–#5 孔）开度，并自动驱动坝顶黄色门式启闭机移至该孔上方。 |
| `setTurbineEnabled` | `method` | `setTurbineEnabled(enabled: boolean): void` | 开关坝后水电站深孔发电引水。 |
| `setHydroTimeScale` | `method` | `setHydroTimeScale(scale: number): void` | 设定水文时钟加速倍率（`1× – 600×`），不影响 1× 视觉雨丝与水波流速。 |
| `setSubLayerVisibility` | `method` | `setSubLayerVisibility(key: ReservoirSubLayerKey, visible: boolean): void` | 切换单个子系统渲染可见性（地形 / 大坝 / 水体 / 泄洪水流与水雾 / 降雨与乌云）。 |
| `getSubLayerVisibility` | `method` | `getSubLayerVisibility(key: ReservoirSubLayerKey): boolean` | 查询指定子系统当前可见状态。 |
| `setQualityTier` | `method` | `setQualityTier(tier: ReservoirQualityTier): void` | 手动设定粒子性能档位（高 / 中 / 低）。 |
| `getTelemetry` | `method` | `getTelemetry(): ReservoirTelemetry` | 获取当前水文与工程遥测快照。 |
| `onAdd` | `method` | `onAdd(ctx: LayerContext): void` | 图层加入场景时调用一次，可创建 GPU 资源。 |
| `onUpdate` | `method` | `onUpdate(dt: number, _camera: CameraState): void` | 每帧更新（动画、瓦片状态等）。 |
| `encode` | `method` | `encode(_pass: GPURenderPassEncoder, _camera: CameraState): void` | 将绘制命令编码进当前 RenderPass。 |
| `encodeCompute` | `method` | `encodeCompute(encoder: GPUCommandEncoder, style: UnifiedStyle, dt: number): void` | 可选 GPU Compute 阶段编码入口，在主场景 `world` RenderPass 之前、同一 CommandEncoder 内执行。 适用于粒子物理更新（降雨、泄洪水花/水雾）、GPU 视锥剔除或高度场计算。 |
| `encodeUnified` | `method` | `encodeUnified(pass: GPURenderPassEncoder, style: UnifiedStyle, pickTokenBase: number): void` | 主场景 RenderPass 绘制编码入口。 必须输出至与 `UnifiedFrame` 匹配的 MRT 目标（`color` + `identity`）并遵守有限 Reversed-Z。 |
| `resolvePickedFeature` | `method` | `resolvePickedFeature(localToken: number): Feature \| null` | 可选拾取反查：当 `queryRenderedFeatures` 命中本图层 token 区间时， 将局部 1-based token（`hitToken - pickTokenBase`）还原为标准 GeoJSON `Feature`。 |
| `onRemove` | `method` | `onRemove(): void` | 图层从场景移除时调用，应释放 GPU 资源。 |
| `setPaintProperty` | `method` | `setPaintProperty(_name: string, _value: unknown): void` | 设置 paint 属性（样式规范 v8） |
| `setLayoutProperty` | `method` | `setLayoutProperty(name: string, value: unknown): void` | 设置 layout 属性 |
| `getPaintProperty` | `method` | `getPaintProperty(_name: string): unknown` | 读取 paint 属性 |
| `getLayoutProperty` | `method` | `getLayoutProperty(name: string): unknown` | 读取 layout 属性 |

**示例**:

```ts
const layer = new DamReservoirLayer({ initialPreset: 'rain-impound' });
map.addCustomLayer(layer);
```

### `FullscreenControl` `class` re-exported from `@gis-forge/preset-2d`

全屏控件：请求地图容器或全页进入 Fullscreen API。

```ts
class FullscreenControl implements IControl
```

源码定位: [`src/packages/preset-2d/src/controls.ts#L628`](../../src/packages/preset-2d/src/controls.ts#L628)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(options?: FullscreenControlOptions)` |  |
| `onAdd` | `method` | `onAdd(map: Map2D): HTMLElement` | 控件添加到地图时调用，返回根 DOM 元素。 |
| `onRemove` | `method` | `onRemove(_map: Map2D): void` | 控件从地图移除时调用，负责解绑事件与清理。 |
| `getDefaultPosition` | `method` | `getDefaultPosition(): ControlPosition` | 默认建议停靠位置。 |

### `GeoForgeError` `class` re-exported from `@gis-forge/preset-2d`

结构化错误：携带 `code` 与可选 `context`，便于日志与 DevTools。

```ts
class GeoForgeError extends Error
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L241`](../../src/packages/preset-2d/src/map-2d.ts#L241)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `code` | `property` | `readonly code: GeoForgeErrorCode` | 机器可读错误码。 |
| `context` | `property` | `readonly context?: Record<string, unknown>` | 附加上下文（图层 id、source id 等），便于定位。 |
| `constructor` | `constructor` | `constructor(code: GeoForgeErrorCode, message: string, context?: Record<string, unknown>, cause?: unknown)` |  |

### `GeolocateControl` `class` re-exported from `@gis-forge/preset-2d`

定位控件：使用浏览器 Geolocation API 将地图飞到当前位置。

```ts
class GeolocateControl implements IControl
```

源码定位: [`src/packages/preset-2d/src/controls.ts#L497`](../../src/packages/preset-2d/src/controls.ts#L497)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(options?: GeolocateControlOptions)` |  |
| `onAdd` | `method` | `onAdd(map: Map2D): HTMLElement` | 控件添加到地图时调用，返回根 DOM 元素。 |
| `onRemove` | `method` | `onRemove(_map: Map2D): void` | 控件从地图移除时调用，负责解绑事件与清理。 |
| `trigger` | `method` | `trigger(): boolean` | 以编程方式触发定位；若不可用则返回 false。 |
| `getDefaultPosition` | `method` | `getDefaultPosition(): ControlPosition` | 默认建议停靠位置。 |

### `Globe3D` `class` re-exported from `@gis-forge/preset-3d`

3D 数字地球宿主：DOM + WebGPU + 相机、影像瓦片、天空与大气。
生命周期：`constructor` → 异步 `_bootstrapAsync` → `ready()`；`remove()` 释放 GPU 与监听。

```ts
class Globe3D
```

源码定位: [`src/packages/preset-3d/src/globe-3d.ts#L212`](../../src/packages/preset-3d/src/globe-3d.ts#L212)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(options: Globe3DOptions)` | 创建 Globe3D 实例。 同步解析容器/创建 Canvas/初始化 Camera3D，异步启动 WebGPU。 |
| `camera` | `getter` | `get camera(): Camera3D` | 获取 Camera3D 控制器实例（逃生舱口）。 |
| `extensions` | `getter` | `get extensions(): ExtensionRegistry` | Register EP5 factories before or after ready. |
| `postprocessing` | `getter` | `get postprocessing(): PostProcessChain \| null` | Inspect or control EP5 after base initialization. |
| `performance` | `getter` | `get performance(): GlobePerformanceControls` | Actual budget limits, output scale and reversible adaptive controls. |
| `getEffectsStats` | `method` | `getEffectsStats(): GlobeEffectsStats` | Query current registered effect owners and the last submitted frame. |
| `deviceStatus` | `getter` | `get deviceStatus(): DeviceRecoveryStatus` | Actual base-device readiness and retry reason. |
| `hasVisibleImagery` | `getter` | `get hasVisibleImagery(): boolean` | 检查地球最近一次地表绘制的纹理来源，父图视为有效影像。 |
| `retryDevice` | `method` | `retryDevice(): Promise<void>` | Retry exhausted device initialization/recovery without recreating CPU state. |
| `renderer` | `getter` | `get renderer(): GlobeRendererStats` | 获取渲染器统计信息。 |
| `currentViewMode` | `getter` | `get currentViewMode(): '2d' \| '25d' \| '3d'` | 获取当前视图模式。 |
| `ready` | `method` | `ready(): Promise<void>` | 等待 Globe3D 完成异步初始化（WebGPU 设备创建、管线编译）。 |
| `getCanvas` | `method` | `getCanvas(): HTMLCanvasElement` | 获取主绘制画布元素。 |
| `getContainer` | `method` | `getContainer(): HTMLElement` | 获取挂载容器元素。 |
| `resize` | `method` | `resize(): void` | 响应容器尺寸变化，重新计算 Canvas 大小和视口参数。 |
| `remove` | `method` | `remove(): void` | 销毁 Globe3D 实例，释放所有 GPU 资源和 DOM 元素。 调用后实例不可再使用。 |
| `getZoom` | `method` | `getZoom(): number` | 获取当前连续 zoom 级别。 zoom=0 为全球视图，每增加 1 级分辨率翻倍。 |
| `getBearing` | `method` | `getBearing(): number` | 获取当前方位角（度）。 |
| `getPitch` | `method` | `getPitch(): number` | 获取当前俯仰角（度）。 |
| `getCameraPosition` | `method` | `getCameraPosition(): { lon: number; lat: number; alt: number; bearing: number; pitch: number; roll: number; }` | 获取完整相机位置和姿态。 |
| `setCameraPosition` | `method` | `setCameraPosition(pos: { lon?: number; lat?: number; alt?: number; bearing?: number; pitch?: number; roll?: number; }): void` | 设置相机位置和姿态。 所有参数以度/米为单位，bearing/pitch/roll 为度。 |
| `flyTo` | `method` | `flyTo(options: { center?: [number, number]; altitude?: number; zoom?: number; bearing?: number; pitch?: number; duration?: number; }): void` | 飞行到指定位置/姿态，沿大圆弧平滑过渡。 |
| `lookAt` | `method` | `lookAt(target: [number, number, number], offset?: { bearing?: number; pitch?: number; range?: number }): void` | 将相机朝向指定目标点，可选偏移。 |
| `flyToBounds` | `method` | `flyToBounds(bounds: BBox2D, options?: { padding?: number; duration?: number }): void` | 飞行到适配指定地理范围的视角。 |
| `addImageryLayer` | `method` | `addImageryLayer(options: { url: string; type?: string; alpha?: number; id?: string; scheme?: 'webmercator' \| 'geographic'; maximumLevel?: number; tmsFlipY?: boolean; }): string` | 添加影像底图图层。 |
| `removeImageryLayer` | `method` | `removeImageryLayer(id: string): void` | 移除影像底图图层。 |
| `add3DTileset` | `method` | `add3DTileset(options: { url: string; maximumScreenSpaceError?: number; show?: boolean; id?: string; }): string` | 添加 3D Tiles 数据集。 |
| `remove3DTileset` | `method` | `remove3DTileset(id: string): void` | 移除 3D Tiles 数据集。 |
| `addGeoJSON` | `method` | `addGeoJSON(data: unknown, options?: { id?: string; [key: string]: unknown }): string` | 添加 GeoJSON 数据图层。 |
| `removeGeoJSON` | `method` | `removeGeoJSON(id: string): void` | 移除 GeoJSON 图层。 |
| `addEntity` | `method` | `addEntity(entity: EntitySpec): string` | 添加 WGS84 点实体。渲染循环在下一可用帧显示，不改变场景的时间抗锯齿历史。 |
| `removeEntity` | `method` | `removeEntity(id: string): void` | 移除点实体并释放 ID。未知 ID 抛出与影像图层一致的 CONFIG_NOT_FOUND。 |
| `queryRenderedFeatures` | `method` | `async queryRenderedFeatures(point?: [number, number], options?: { layers?: string[] }): Promise<Feature[]>` | 查询屏幕坐标处已渲染的要素（异步，需要 GPU readback）。 |
| `setTerrainExaggeration` | `method` | `setTerrainExaggeration(value: number): void` | 设置地形高程夸大系数。 |
| `getTerrainHeight` | `method` | `async getTerrainHeight(lon: number, lat: number): Promise<number>` | 查询指定经纬度处的地形高程（异步）。 |
| `setAtmosphereEnabled` | `method` | `setAtmosphereEnabled(enabled: boolean): void` | 启用/禁用大气层渲染。 |
| `setPolarCapsEnabled` | `method` | `setPolarCapsEnabled(enabled: boolean): void` | 启用/禁用极地冰盖（Polar Cap）渲染。 关闭后 ±85.05°→±90° 区域不渲染冰盖纹理，恢复为深色空白（或 fallback 瓦片拉伸）。 |
| `setDemoScene` | `method` | `setDemoScene(enabled: boolean): void` | Enable or disable the deterministic ENU building sample used by effects scenes. |
| `setEffects` | `method` | `setEffects(update: GlobeEffectsUpdate): void` | Apply a validated partial effects target without rebuilding the engine. |
| `getEffects` | `method` | `getEffects(): GlobeEffectsOptions` | Return a deeply independent effects target snapshot. |
| `setShadowsEnabled` | `method` | `setShadowsEnabled(enabled: boolean): void` | 启用/禁用阴影。 |
| `setSkyboxEnabled` | `method` | `setSkyboxEnabled(enabled: boolean): void` | 启用/禁用天空盒渲染。 |
| `setFogEnabled` | `method` | `setFogEnabled(enabled: boolean): void` | 启用/禁用雾效。 |
| `setDateTime` | `method` | `setDateTime(date: Date): void` | 设置仿真日期时间（影响太阳位置和阴影方向）。 |
| `getDateTime` | `method` | `getDateTime(): Date` | 获取当前仿真日期时间。 |
| `setClockMultiplier` | `method` | `setClockMultiplier(multiplier: number): void` | 设置时钟倍速（加速/减速仿真时间流逝）。 |
| `getClockMultiplier` | `method` | `getClockMultiplier(): number` | Read the actual simulation rate; zero means paused. |
| `cartographicToScreen` | `method` | `cartographicToScreen(lon: number, lat: number, alt?: number): [number, number] \| null` | 地理坐标 → 屏幕像素坐标。 如果点不在视口内（被地球遮挡或裁剪），返回 null。 |
| `screenToCartographic` | `method` | `screenToCartographic(x: number, y: number): [number, number, number] \| null` | 屏幕像素坐标 → 地理坐标。 通过 ray-ellipsoid intersection 求交。 |
| `pickGlobe` | `method` | `async pickGlobe(screenX: number, screenY: number): Promise<[number, number, number] \| null>` | 异步拾取最后绘制帧的真实几何位置，返回经纬度与高程。 使用像素中心的反向深度，包括地球网格的实际曲面逼近误差。 同步球面交互仍使用 screenToCartographic，不等待 GPU。 |
| `morphTo2D` | `method` | `morphTo2D(options?: { duration?: number }): void` | 从当前视图过渡到 2D 模式。 |
| `morphTo25D` | `method` | `morphTo25D(options?: { duration?: number }): void` | 从当前视图过渡到 2.5D 模式。 |
| `morphTo3D` | `method` | `morphTo3D(options?: { duration?: number }): void` | 从当前视图过渡到 3D 球体模式。 |
| `on` | `method` | `on<T extends string>(type: T, callback: (e: GlobeEventPayload<T>) => void): void` | 注册事件监听器。 |
| `off` | `method` | `off<T extends string>(type: T, callback: (e: GlobeEventPayload<T>) => void): void` | 移除事件监听器。 |

### `HydrologyEngine` `class` `@experimental` re-exported from `@gis-forge/scene`

高山峡谷水库降雨产汇流与泄洪水力学仿真引擎。

```ts
class HydrologyEngine
```

源码定位: [`src/packages/scene/src/reservoir/hydrology-engine.ts#L474`](../../src/packages/scene/src/reservoir/hydrology-engine.ts#L474)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `ratingCurve` | `property` | `readonly ratingCurve: BasinRatingCurve` | 流域库容曲线（由 256×256 地形数值积分生成）。 |
| `watershedAreaM2` | `property` | `readonly watershedAreaM2: number` | 流域等效总集水面积（m²）。 |
| `normalStorageM3` | `property` | `readonly normalStorageM3: number` | 正常蓄水位对应库容（m³）。 |
| `minStorageM3` | `property` | `readonly minStorageM3: number` | 死水位对应最小库容（m³）。 |
| `maxStorageM3` | `property` | `readonly maxStorageM3: number` | 允许最高蓄水库容（坝顶以下保留 1.5 m 安全超高）。 |
| `constructor` | `constructor` | `constructor(terrain: CanyonTerrainData, options: HydrologyEngineOptions = {})` | 创建水库水文水力学求解器实例。 |
| `applyPreset` | `method` | `applyPreset(preset: ReservoirScenarioPreset, resetState: boolean = false): void` | 切换内置调度工况预设。 默认保持当前水位自然衔接演进；传入 `resetState = true` 时按该工况典型演示水位重置。 |
| `resetSimulation` | `method` | `resetSimulation(preset: ReservoirScenarioPreset = this.preset): void` | 重置仿真至指定预设与初始状态（清空历史过程线）。 |
| `setRainIntensity` | `method` | `setRainIntensity(mmPerHour: number): void` | 设定实时降雨强度（mm/h，0 为无雨，最高 220 mm/h）。 |
| `setWind` | `method` | `setWind(speedMS: number, directionDeg: number): void` | 设定峡谷气象风速与风向。 |
| `setLightningEnabled` | `method` | `setLightningEnabled(enabled: boolean): void` | 开启或关闭暴雨云内闪电效果。 |
| `setAllGatesOpening` | `method` | `setAllGatesOpening(opening01: number): void` | 统一设定 5 孔泄洪表孔目标开度（[0, 1]）。 |
| `setGateOpening` | `method` | `setGateOpening(gateIndex: number, opening01: number): void` | 独立设定指定孔号（0..4，对应 #1–#5 孔）弧形闸门目标开度。 |
| `setTurbineEnabled` | `method` | `setTurbineEnabled(enabled: boolean): void` | 开关坝后水电站深孔发电引水。 |
| `setHydroTimeScale` | `method` | `setHydroTimeScale(scale: number): void` | 调整水文演进时钟倍率（视觉物理时钟恒为 1×，水文积分时钟 = 视觉秒 × 倍率）。 |
| `clearRunoffStorageForTest` | `method` | `clearRunoffStorageForTest(): void` | 清空流域坡面余水蓄量（主要供单元测试严格检验纯干态质量守恒）。 |
| `isActive` | `method` | `isActive(): boolean` | 判断当前物理状态是否需要连续动画渲染。 只要仍在下雨、云雾过渡、闸门启闭、存在泄洪或径流汇入，均返回 `true`。 |
| `step` | `method` | `step(dtVisualSec: number): ReservoirTelemetry` | 推进一个仿真步长：同步演进闸门机械位置、降雨产汇流双水库、质量守恒水位积分、尾水与消落带湿润状态。 |
| `getTelemetry` | `method` | `getTelemetry(): ReservoirTelemetry` | 获取当前帧完整的只读水文与工程遥测快照。 |

**示例**:

```ts
const engine = new HydrologyEngine(terrain);
engine.applyPreset('rain-impound');
engine.step(0.016);
```

### `Map25D` `class` re-exported from `@gis-forge/preset-25d`

Map25D：在 {@link Map2D} 上增加俯仰、方位角与光照控制。

投影矩阵由 {@link Camera25D}（camera-25d 包）生成：
- 使用 `perspectiveReversedZ` 透视投影
- 视图矩阵由 `lookAt(eye, target, up)` 构建，支持 bearing/pitch
- 输出 vpMatrix 经过坐标适配，可直接用于相机相对顶点

```ts
class Map25D extends Map2D
```

源码定位: [`src/packages/preset-25d/src/map-25d.ts#L256`](../../src/packages/preset-25d/src/map-25d.ts#L256)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(options: Map25DOptions)` |  |
| `project` | `method` | `project(lngLat: [number, number]): [number, number]` | 以当前透视视图投影地表，包括第一帧之前或两次渲染之间的视图修改。 |
| `unproject` | `method` | `unproject(point: [number, number]): [number, number]` | 反投影屏幕坐标，保留历史元组接口在天空方向返回中心的约定。 |
| `removeLayer` | `method` | `removeLayer(id: string): this` | 移除图层。 |
| `remove` | `method` | `remove(): void` | 销毁地图实例与 DOM 引用。 |
| `getBounds` | `method` | `getBounds(): BBox2D` | 获取当前透视视锥覆盖的墨卡托地表范围，日期线附近使用连续经度。 |
| `camera` | `getter` | `get camera(): Map2D['camera']` | 同步暴露当前地形约束后的实际俯仰角。 |
| `getPitch` | `method` | `getPitch(): number` | 返回当前俯仰角（度）。 |
| `setPitch` | `method` | `setPitch(pitch: number, options?: AnimationOptions): this` | 设置俯仰角（度），可选动画。 |
| `getBearing` | `method` | `getBearing(): number` | 返回当前方位角（度），范围 [0, 360)。 |
| `setBearing` | `method` | `setBearing(bearing: number, options?: AnimationOptions): this` | 设置方位角（度），可选动画。 |
| `rotateTo` | `method` | `rotateTo(bearing: number, options?: AnimationOptions): this` | 旋转到指定方位角（度）。 语义与 setBearing 相同，仅命名对标 MapLibre。 |
| `resetNorth` | `method` | `resetNorth(options?: AnimationOptions): this` | 将方位角重置为 0°（正北）。 |
| `resetNorthPitch` | `method` | `resetNorthPitch(options?: AnimationOptions): this` | 重置方位角为 0° 且俯仰为 0°。 |
| `snapToNorth` | `method` | `snapToNorth(options?: AnimationOptions): this` | 快速指北（与 resetNorth 相同，保留别名以兼容文档）。 |
| `setLight` | `method` | `setLight(light: LightSpec): this` | 设置全局光照（合并到当前样式光照）。 |
| `getLight` | `method` | `getLight(): LightSpec` | 返回当前光照参数的浅拷贝。 |

**示例**:

```ts
const map = new Map25D({ container: '#map', pitch: 45, bearing: 20, maxPitch: 60 });
```

### `Map2D` `class` re-exported from `@gis-forge/preset-2d`

Map2D：基于 WebGPU 的正交地图预设。

```ts
class Map2D
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L787`](../../src/packages/preset-2d/src/map-2d.ts#L787)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(options: Map2DOptions)` | 创建 Map2D：挂载 canvas、解析视图参数并启动异步初始化。 |
| `ready` | `method` | `ready(): Promise<void>` | 返回初始化 Promise。 |
| `getCenter` | `method` | `getCenter(): [number, number]` | 获取当前地图中心。 |
| `setCenter` | `method` | `setCenter(center: [number, number], options?: AnimationOptions): this` | 设置地图中心；可选动画。 |
| `getZoom` | `method` | `getZoom(): number` | 获取当前缩放级别。 |
| `setZoom` | `method` | `setZoom(zoom: number, options?: AnimationOptions): this` | 设置缩放级别；可选动画。 |
| `getBounds` | `method` | `getBounds(): BBox2D` | 获取当前视口的地理包围盒。跨日期线时东界可大于 180°，西界可小于 -180°。 |
| `setBounds` | `method` | `setBounds(bounds: BBox2D, options?: { padding?: PaddingOptions; duration?: number }): this` | 将视图适配到给定 bounds（可选动画）。 |
| `flyTo` | `method` | `flyTo(options: FlyToOptions): this` | 飞行动画至目标视图（MVP：等价于平滑插值，忽略 curve 高度）。 |
| `easeTo` | `method` | `easeTo(options: FlyToOptions): this` | 与 flyTo 类似；MVP 实现相同。 |
| `jumpTo` | `method` | `jumpTo(options: Omit<FlyToOptions, 'duration' \| 'easing'>): this` | 瞬时跳转至目标视图（无 duration）。 |
| `fitBounds` | `method` | `fitBounds(bounds: BBox2D, options?: { padding?: PaddingOptions; duration?: number; maxZoom?: number }): this` | 将视图适配 bounds，可选最大 zoom 与动画。 |
| `stop` | `method` | `stop(): this` | 停止当前相机动画。 |
| `isMoving` | `method` | `isMoving(): boolean` | 是否处于平移/飞行动画中。 |
| `isZooming` | `method` | `isZooming(): boolean` | 是否处于缩放动画中。 |
| `addSource` | `method` | `addSource(id: string, source: SourceSpec): this` | 添加数据源。 |
| `removeSource` | `method` | `removeSource(id: string): this` | 移除数据源。 |
| `getSource` | `method` | `getSource(id: string): SourceSpec \| undefined` | 获取数据源规格。 |
| `addLayer` | `method` | `addLayer(layer: LayerSpec): this` | 添加图层。 |
| `removeLayer` | `method` | `removeLayer(id: string): this` | 移除图层。 |
| `getLayer` | `method` | `getLayer(id: string): LayerSpec \| undefined` | 获取图层合成规格（layout/paint 为运行时拷贝）。 |
| `moveLayer` | `method` | `moveLayer(id: string, beforeId?: string): this` | 移动图层顺序。 |
| `setLayoutProperty` | `method` | `setLayoutProperty(layerId: string, name: string, value: unknown): this` | 设置 layout 属性。 |
| `setPaintProperty` | `method` | `setPaintProperty(layerId: string, name: string, value: unknown): this` | 设置 paint 属性。 |
| `setFilter` | `method` | `setFilter(layerId: string, filter: FilterExpression): this` | 设置过滤器。 |
| `getFilter` | `method` | `getFilter(layerId: string): FilterExpression \| undefined` | 获取过滤器副本。 |
| `setLayerVisibility` | `method` | `setLayerVisibility(layerId: string, visible: boolean): this` | 设置图层可见性。 |
| `getLayerVisibility` | `method` | `getLayerVisibility(layerId: string): boolean` | 获取图层可见性。 |
| `queryRenderedFeatures` | `method` | `async queryRenderedFeatures(pointOrBox?: [number, number] \| [[number, number], [number, number]], options?: { layers?: string[]; filter?: FilterExpression }): Promise<Feature[]>` | 按最近编码的图形查询点或矩形覆盖的要素，自上而下返回。省略查询范围表示全视口。 |
| `whenSourceReady` | `method` | `async whenSourceReady(id: string): Promise<void>` | 等待指定 GeoJSON 源解析完成。移除后尚未结束的等待将收到 AbortError。 |
| `querySourceFeatures` | `method` | `querySourceFeatures(sourceId: string, options?: { sourceLayer?: string; filter?: FilterExpression }): Feature[]` | 同步读取最后一次解析完成的源数据，不受图层可见范围限制。 |
| `setFeatureState` | `method` | `setFeatureState(feature: { source: string; id: string \| number }, state: Record<string, unknown>): void` | 设置要素状态。 |
| `getFeatureState` | `method` | `getFeatureState(feature: { source: string; id: string \| number }): Record<string, unknown>` | 获取要素状态。 |
| `removeFeatureState` | `method` | `removeFeatureState(feature: { source: string; id: string \| number }, key?: string): void` | 移除要素状态或某键。 |
| `on` | `method` | `on(type: MapEventType, a: ((event: MapEvent \| MapMouseEvent) => void) \| string, b?: (event: MapMouseEvent) => void): this` | 注册事件监听。 |
| `once` | `method` | `once(type: MapEventType, target: string \| ((event: MapEvent \| MapMouseEvent) => void), callback?: (event: MapMouseEvent) => void): this` | 注册只触发一次的全图或指定图层事件，无命中不会消耗图层监听。 |
| `off` | `method` | `off(type: MapEventType, target?: string \| ((event: MapEvent \| MapMouseEvent) => void), callback?: (event: MapMouseEvent) => void): this` | 移除全图或指定图层的监听，省略回调时只清空选定的事件键。 |
| `addControl` | `method` | `addControl(control: IControl, position?: ControlPosition): this` | 添加控件到地图。 |
| `removeControl` | `method` | `removeControl(control: IControl): this` | 移除控件。 |
| `hasControl` | `method` | `hasControl(control: IControl): boolean` | 是否已注册该控件。 |
| `project` | `method` | `project(lngLat: [number, number]): [number, number]` | 经纬度 → 屏幕 CSS 像素坐标（相对容器左上角）。 使用 Web Mercator 投影将经纬度映射到当前视口的像素位置。 |
| `unproject` | `method` | `unproject(point: [number, number]): [number, number]` | 屏幕 CSS 像素坐标 → 经纬度。 将屏幕位置反投影到 Web Mercator 地理坐标。 |
| `getCanvas` | `method` | `getCanvas(): HTMLCanvasElement` | 获取主 WebGL/WebGPU 画布（此处为 2D canvas 占位）。 |
| `getContainer` | `method` | `getContainer(): HTMLElement` | 获取容器元素。 |
| `resize` | `method` | `resize(): this` | 尺寸变化后同步 canvas 缓冲（读 client 尺寸）。 |
| `loaded` | `method` | `loaded(): boolean` | 是否已完成首次加载。 |
| `remove` | `method` | `remove(): void` | 销毁地图实例与 DOM 引用。 |
| `triggerRepaint` | `method` | `triggerRepaint(): void` | 请求重绘（MVP：派发 render 事件）。 |
| `camera` | `getter` | `get camera(): { getCenter: () => [number, number]; getZoom: () => number; getBearing: () => number; getPitch: () => number; }` | 轻量 CameraController 替身（MVP）。 |
| `renderer` | `getter` | `get renderer(): { device: GPUDevice \| null; context: GPUCanvasContext \| null; format: GPUTextureFormat }` | 渲染子系统逃生舱口——暴露 GPU 设备和上下文供高级用户直接操作。 |
| `scene` | `getter` | `get scene(): { layers: ReadonlyMap<string, Layer> }` | 场景子系统逃生舱口——暴露 Layer 实例供高级用户直接操作。 |
| `scheduler` | `getter` | `get scheduler(): { isRunning: boolean }` | 调度子系统逃生舱口（当前暴露帧循环控制）。 |
| `extensions` | `getter` | `get extensions(): Record<string, unknown>` | 扩展子系统逃生舱口（预留）。 |

**示例**:

```ts
const map = new Map2D({ container: '#map', center: [116.39, 39.91], zoom: 10 });
await map.ready();
```

### `NavigationControl` `class` re-exported from `@gis-forge/preset-2d`

缩放与指北控件：提供 +/- 与可选 Compass（MVP 为文本按钮）。

```ts
class NavigationControl implements IControl
```

源码定位: [`src/packages/preset-2d/src/controls.ts#L148`](../../src/packages/preset-2d/src/controls.ts#L148)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(options?: NavigationControlOptions)` |  |
| `onAdd` | `method` | `onAdd(map: Map2D): HTMLElement` | 将控件挂载到地图容器。 |
| `onRemove` | `method` | `onRemove(_map: Map2D): void` | 从地图移除控件。 |
| `getDefaultPosition` | `method` | `getDefaultPosition(): ControlPosition` | 默认停靠位置。 |

### `ScaleControl` `class` re-exported from `@gis-forge/preset-2d`

比例尺控件：根据当前 zoom 与纬度显示刻度。

```ts
class ScaleControl implements IControl
```

源码定位: [`src/packages/preset-2d/src/controls.ts#L254`](../../src/packages/preset-2d/src/controls.ts#L254)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(options?: ScaleControlOptions)` |  |
| `onAdd` | `method` | `onAdd(map: Map2D): HTMLElement` | 控件添加到地图时调用，返回根 DOM 元素。 |
| `onRemove` | `method` | `onRemove(_map: Map2D): void` | 控件从地图移除时调用，负责解绑事件与清理。 |
| `setUnit` | `method` | `setUnit(unit: string): void` | 切换显示单位（metric / imperial / nautical）。 |
| `getDefaultPosition` | `method` | `getDefaultPosition(): ControlPosition` | 默认建议停靠位置。 |

### `buildCanyonTerrainData` `function` `@experimental` re-exported from `@gis-forge/scene`

构建单个高精局部峡谷地形及全部 GPU 辅助数据（顶点、索引、法线、D8 汇流、流域掩码）。

```ts
function buildCanyonTerrainData(resolution: number = CANYON_GRID_RESOLUTION): CanyonTerrainData
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L486`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L486)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `resolution` | `number` | 可选 | 网格分辨率（必须 >= 16 且为整数，默认 `CANYON_GRID_RESOLUTION = 256`） |

**返回值**: `CanyonTerrainData` — 完整的 CanyonTerrainData

**示例**:

```ts
const terrain = buildCanyonTerrainData();
```

### `buildDamModelBundle` `function` `@experimental` re-exported from `@gis-forge/scene`

构建完整参数化 3D 拱形混凝土重力坝与 5 孔可动弧形钢闸门几何集合。

```ts
function buildDamModelBundle(): DamModelBundle
```

源码定位: [`src/packages/scene/src/reservoir/dam-geometry.ts#L1267`](../../src/packages/scene/src/reservoir/dam-geometry.ts#L1267)

**返回值**: `DamModelBundle`

**示例**:

```ts
const dam = buildDamModelBundle();
```

### `clampPitchDeg` `function` re-exported from `@gis-forge/preset-25d`

将俯仰角限制在 [0, maxPitchDeg]（度）。

```ts
function clampPitchDeg(pitchDeg: number, maxPitchDeg: number): number
```

源码定位: [`src/packages/preset-25d/src/map-25d.ts#L162`](../../src/packages/preset-25d/src/map-25d.ts#L162)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `pitchDeg` | `number` | 必填 | 俯仰角（度） |
| `maxPitchDeg` | `number` | 必填 | 上限（度） |

**返回值**: `number` — 钳制后的俯仰角（度）

**示例**:

```ts
clampPitchDeg(100, 85); // 85
```

### `createAttributionControl` `function` `@stable` re-exported from `@gis-forge/preset-2d`

创建版权归属控件。

```ts
function createAttributionControl(options?: AttributionControlOptions): AttributionControl
```

源码定位: [`src/packages/preset-2d/src/controls/AttributionControl.ts#L72`](../../src/packages/preset-2d/src/controls/AttributionControl.ts#L72)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `AttributionControlOptions` | 可选 | 紧凑模式、自定义文案、位置 |

**返回值**: `AttributionControl` — 增强型 AttributionControl 实例

**示例**:

```ts
const attr = createAttributionControl({ customAttribution: '© OpenStreetMap' });
map.addControl(attr);
```

### `createCanyonElevationSampler` `function` `@experimental` re-exported from `@gis-forge/scene`

供 `MapFullOptions.elevation` 使用的零分配高程采样回调（返回 `zLocal` 局部米制高度，
与 3D 地形渲染网格及大坝高程完全一致，从而自动赋能相机防穿地碰撞）。

```ts
function createCanyonElevationSampler(terrain: CanyonTerrainData): (lon: number, lat: number) => number | null
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L727`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L727)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `terrain` | `CanyonTerrainData` | 必填 | 预构建峡谷地形数据 |

**返回值**: `(lon: number, lat: number) => number | null` — `(lon: number, lat: number) => number | null` 采样函数

**示例**:

```ts
const elevation = createCanyonElevationSampler(terrain);
```

### `createFullscreenControl` `function` `@stable` re-exported from `@gis-forge/preset-2d`

创建全屏控件。点击按钮切换全屏状态。

```ts
function createFullscreenControl(options?: FullscreenControlOptions): FullscreenControl
```

源码定位: [`src/packages/preset-2d/src/controls/FullscreenControl.ts#L129`](../../src/packages/preset-2d/src/controls/FullscreenControl.ts#L129)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `FullscreenControlOptions` | 可选 | 目标容器与位置 |

**返回值**: `FullscreenControl` — 增强型 FullscreenControl 实例

**示例**:

```ts
const fs = createFullscreenControl({ container: 'page' });
map.addControl(fs);
```

### `createGeolocateControl` `function` `@stable` re-exported from `@gis-forge/preset-2d`

创建定位控件。使用浏览器 Geolocation API 获取位置并跳转地图。

```ts
function createGeolocateControl(options?: GeolocateControlOptions): GeolocateControl
```

源码定位: [`src/packages/preset-2d/src/controls/GeolocateControl.ts#L95`](../../src/packages/preset-2d/src/controls/GeolocateControl.ts#L95)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `GeolocateControlOptions` | 可选 | 精度、超时、跟踪模式 |

**返回值**: `GeolocateControl` — 增强型 GeolocateControl 实例

**示例**:

```ts
const geo = createGeolocateControl({ enableHighAccuracy: true });
map.addControl(geo);
```

### `createNavigationControl` `function` `@stable` re-exported from `@gis-forge/preset-2d`

创建导航控件（缩放 +/- 与可选 Compass）。

```ts
function createNavigationControl(options?: NavigationControlOptions): NavigationControl
```

源码定位: [`src/packages/preset-2d/src/controls/NavigationControl.ts#L127`](../../src/packages/preset-2d/src/controls/NavigationControl.ts#L127)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `NavigationControlOptions` | 可选 | 显示开关与初始位置 |

**返回值**: `NavigationControl` — 增强型 NavigationControl 实例

**示例**:

```ts
const nav = createNavigationControl({ showCompass: false });
map.addControl(nav, 'top-left');
```

### `createScaleControl` `function` `@stable` re-exported from `@gis-forge/preset-2d`

创建比例尺控件。根据视口中心纬度与缩放级别实时渲染比例尺条与文本。

```ts
function createScaleControl(options?: ScaleControlOptions): ScaleControl
```

源码定位: [`src/packages/preset-2d/src/controls/ScaleControl.ts#L196`](../../src/packages/preset-2d/src/controls/ScaleControl.ts#L196)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `ScaleControlOptions` | 可选 | 最大宽度、单位、位置 |

**返回值**: `ScaleControl` — 增强型 ScaleControl 实例

**示例**:

```ts
const scale = createScaleControl({ unit: 'imperial', maxWidth: 120 });
map.addControl(scale, 'bottom-right');
```

### `getSharedCanyonTerrainData` `function` `@experimental` re-exported from `@gis-forge/scene`

获取共享的默认 256×256 高精峡谷地形实例（懒初始化）。

```ts
function getSharedCanyonTerrainData(): CanyonTerrainData
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L751`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L751)

**返回值**: `CanyonTerrainData` — 默认 CanyonTerrainData

**示例**:

```ts
const terrain = getSharedCanyonTerrainData();
```

### `initializeEngine` `function` `@experimental` re-exported from `@gis-forge/preset-2d`

引擎初始化编排：按 L0→L1→L2→L3→L4→L5 顺序创建所有管理器。

```ts
async function initializeEngine(canvas: HTMLCanvasElement, config: EngineConfig = {}): Promise<EngineContext>
```

源码定位: [`src/packages/preset-2d/src/init.ts#L380`](../../src/packages/preset-2d/src/init.ts#L380)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `canvas` | `HTMLCanvasElement` | 必填 | 渲染目标 canvas 元素 |
| `config` | `EngineConfig` | 可选 | 引擎配置（可选，均有合理默认值） |

**返回值**: `Promise<EngineContext>` — 引擎上下文 Promise（L1 需要异步请求 GPU Device）

**示例**:

```ts
const canvas = document.querySelector('canvas')!;
const engine = await initializeEngine(canvas, { powerPreference: 'high-performance' });
engine.l3.start();
```

### `isUnifiedCustomLayer` `function` `@experimental` re-exported from `@gis-forge/scene`

运行时类型守卫：判断任意 `Layer` 实例是否实现了 {@link UnifiedCustomLayer} 契约。
用于 `MapFull` 帧循环与拾取路径安全分流，避免类型断言掩盖缺损实现。

```ts
function isUnifiedCustomLayer(layer: unknown): layer is UnifiedCustomLayer
```

源码定位: [`src/packages/scene/src/unified-custom-layer.ts#L87`](../../src/packages/scene/src/unified-custom-layer.ts#L87)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `layer` | `unknown` | 必填 | 待检测图层对象 |

**返回值**: `layer is UnifiedCustomLayer` — 若满足 `type === 'custom'` 且具备 `encodeUnified` 方法则返回 `true`

**示例**:

```ts
if (isUnifiedCustomLayer(layer)) {
  layer.encodeUnified(pass, style, pickOffset);
}
```

### `mergeLight` `function` re-exported from `@gis-forge/preset-25d`

合并两个 LightSpec，后者覆盖前者。

```ts
function mergeLight(base: LightSpec, patch: Partial<LightSpec> | undefined): LightSpec
```

源码定位: [`src/packages/preset-25d/src/map-25d.ts#L187`](../../src/packages/preset-25d/src/map-25d.ts#L187)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `base` | `LightSpec` | 必填 | 基础光照 |
| `patch` | `Partial<LightSpec> \| undefined` | 必填 | 覆盖项 |

**返回值**: `LightSpec` — 合并后的新对象

**示例**:

```ts
mergeLight(DEFAULT_LIGHT, { intensity: 0.8 });
```

### `normalizeBearingDeg` `function` re-exported from `@gis-forge/preset-25d`

将角度归一化到 [0, 360) 度区间。

```ts
function normalizeBearingDeg(deg: number): number
```

源码定位: [`src/packages/preset-25d/src/map-25d.ts#L139`](../../src/packages/preset-25d/src/map-25d.ts#L139)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `deg` | `number` | 必填 | 方位角（度），可为任意有限值 |

**返回值**: `number` — 归一化后的角度（度）

**示例**:

```ts
normalizeBearingDeg(370); // 10
```

### `ELEV_CHECK_FLOOD_M` `const` re-exported from `@gis-forge/scene`

校核洪水位海拔高程（米，对应 zLocal = 167 m）。

```ts
const ELEV_CHECK_FLOOD_M: 567 = 567.0
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L59`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L59)

### `ELEV_DAM_CREST_M` `const` re-exported from `@gis-forge/scene`

大坝坝顶交通桥海拔高程（米，对应 zLocal = 175 m）。

```ts
const ELEV_DAM_CREST_M: 575 = 575.0
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L62`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L62)

### `ELEV_DEAD_LEVEL_M` `const` re-exported from `@gis-forge/scene`

死水位海拔高程（米，对应 zLocal = 75 m；深孔发电进水口下限）。

```ts
const ELEV_DEAD_LEVEL_M: 475 = 475.0
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L44`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L44)

### `ELEV_FLOOD_LIMIT_M` `const` re-exported from `@gis-forge/scene`

汛期防洪限制水位海拔高程（米，对应 zLocal = 135 m）。

```ts
const ELEV_FLOOD_LIMIT_M: 535 = 535.0
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L53`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L53)

### `ELEV_NORMAL_POOL_M` `const` re-exported from `@gis-forge/scene`

兴利正常蓄水位海拔高程（米，对应 zLocal = 155 m）。

```ts
const ELEV_NORMAL_POOL_M: 555 = 555.0
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L56`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L56)

### `ELEV_RIVERBED_M` `const` re-exported from `@gis-forge/scene`

坝基河床海拔高程（米，对应 zLocal = 30 m）。

```ts
const ELEV_RIVERBED_M: 430 = 430.0
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L41`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L41)

### `ELEV_SPILLWAY_CREST_M` `const` re-exported from `@gis-forge/scene`

5 孔 WES 溢流堰顶海拔高程（米，对应 zLocal = 118 m）。

```ts
const ELEV_SPILLWAY_CREST_M: 518 = 518.0
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L50`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L50)

### `ELEV_TAILWATER_BASE_M` `const` re-exported from `@gis-forge/scene`

下游消力池枯水基准尾水位海拔高程（米，对应 zLocal = 36 m）。

```ts
const ELEV_TAILWATER_BASE_M: 436 = 436.0
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L65`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L65)

### `GeoForgeErrorCode` `const` re-exported from `@gis-forge/preset-2d`

GIS-Forge 错误码（L6 预设层子集）。
用于 `instanceof GeoForgeError` 与 `code` 分支处理。
错误码联合类型（与 {@link GeoForgeErrorCode} 常量值一致）。

```ts
const GeoForgeErrorCode: { SOURCE_LOAD_FAILED, SOURCE_PARSE_FAILED, GPU_INIT_FAILED, GPU_DEVICE_LOST, CONFIG_INVALID_CONTAINER, …+5 }
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L210`](../../src/packages/preset-2d/src/map-2d.ts#L210)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `SOURCE_LOAD_FAILED` | `property` | `SOURCE_LOAD_FAILED: "DATA_TILE_LOAD"` | GeoJSON 网络请求失败。 |
| `SOURCE_PARSE_FAILED` | `property` | `SOURCE_PARSE_FAILED: "DATA_GEOJSON_PARSE"` | 无法解析源数据。 |
| `GPU_INIT_FAILED` | `property` | `GPU_INIT_FAILED: "GPU_RESOURCE_CREATE"` | 设备、画布或首帧资源准备失败，与 L0 资源错误共用编码。 |
| `GPU_DEVICE_LOST` | `property` | `GPU_DEVICE_LOST: "GPU_DEVICE_LOST"` | 已就绪设备意外丢失。 |
| `CONFIG_INVALID_CONTAINER` | `property` | `CONFIG_INVALID_CONTAINER: 'CONFIG_INVALID_CONTAINER'` | 容器选择器未匹配到任何元素，或传入非法 HTMLElement。 |
| `CONFIG_INVALID_VIEW` | `property` | `CONFIG_INVALID_VIEW: 'CONFIG_INVALID_VIEW'` | center / zoom / bounds 等参数超出可接受范围或 NaN。 |
| `CONFIG_INVALID_ID` | `property` | `CONFIG_INVALID_ID: 'CONFIG_INVALID_ID'` | addSource / addLayer 等操作的 id 非法（空串、重复）。 |
| `CONFIG_NOT_FOUND` | `property` | `CONFIG_NOT_FOUND: 'CONFIG_NOT_FOUND'` | 引用的 source / layer 不存在。 |
| `MAP_DESTROYED` | `property` | `MAP_DESTROYED: 'MAP_DESTROYED'` | 地图实例已销毁仍被调用。 |
| `FEATURE_NOT_IMPLEMENTED` | `property` | `FEATURE_NOT_IMPLEMENTED: 'FEATURE_NOT_IMPLEMENTED'` | 调用了尚未接入稳定渲染链路的公开能力。 |

### `RESERVOIR_BASE_DATUM_M` `const` re-exported from `@gis-forge/scene`

显示海拔基准偏移（米）。
MapFull 全局地球基准面位于 zLocal = 0；局部峡谷外缘平滑羽化至 zLocal = 0，
而河床置于 zLocal = 30 m（对应海拔 430 m），从而彻底避免边缘断崖与地球椭球穿透河床。

```ts
const RESERVOIR_BASE_DATUM_M: 400 = 400.0
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L20`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L20)

### `RESERVOIR_SITE_ORIGIN` `const` re-exported from `@gis-forge/scene`

案例场景 WGS84 地理锚点 [lonDeg, latDeg]（西南金沙江典型高山深切峡谷段）。

```ts
const RESERVOIR_SITE_ORIGIN: readonly [number, number]
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L13`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L13)

### `AnimationOptions` `interface` re-exported from `@gis-forge/preset-2d`

通用相机动画选项（setCenter / setZoom 等）。

```ts
interface AnimationOptions
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L287`](../../src/packages/preset-2d/src/map-2d.ts#L287)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `duration` | `property` | `duration?: number` | 动画时长（毫秒）；0 或 undefined 表示无动画瞬时切换。 |
| `easing` | `property` | `easing?: (t: number) => number` | 缓动函数，参数 t∈[0,1]，返回插值系数。 |

### `BBox2D` `interface` re-exported from `@gis-forge/core`

2D 轴对齐包围盒（Axis-Aligned Bounding Box）。
使用地理坐标命名约定（west/south/east/north），
也可作为通用 2D 矩形使用（west=minX, south=minY, east=maxX, north=maxY）。
此类型为全局共享，上层统一从

```ts
interface BBox2D
```

源码定位: [`src/packages/core/src/types/math-types.ts#L154`](../../src/packages/core/src/types/math-types.ts#L154)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `west` | `property` | `readonly west: number` | 最小 x（经度下界 / 左边界） |
| `south` | `property` | `readonly south: number` | 最小 y（纬度下界 / 下边界） |
| `east` | `property` | `readonly east: number` | 最大 x（经度上界 / 右边界） |
| `north` | `property` | `readonly north: number` | 最大 y（纬度上界 / 上边界） |

**示例**:

```ts
const bbox: BBox2D = { west: -180, south: -85, east: 180, north: 85 };
```

### `CanyonTerrainData` `interface` re-exported from `@gis-forge/scene`

局部峡谷地形与水文基础数据集（CPU 侧查询与 GPU 上传单一数据源）。

```ts
interface CanyonTerrainData
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L96`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L96)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `resolution` | `property` | `readonly resolution: number` | 网格分辨率（每边顶点数，默认 256）。 |
| `halfExtentM` | `property` | `readonly halfExtentM: number` | 覆盖半边长（米，默认 2000）。 |
| `cellSizeM` | `property` | `readonly cellSizeM: number` | 相邻网格节点间距（米）。 |
| `zLocalGrid` | `property` | `readonly zLocalGrid: Float32Array` | 每个格点的局部高程 zLocal（米，相对 RESERVOIR_BASE_DATUM_M），长度 resolution²。 |
| `d8FlowGrid` | `property` | `readonly d8FlowGrid: Float32Array` | 每个格点的归一化 D8 汇流累积指数 [0, 1]，高值对应冲沟与河槽，长度 resolution²。 |
| `basinMaskGrid` | `property` | `readonly basinMaskGrid: Float32Array` | 每个格点的流域掩码：+1 上游库区流域，-1 下游尾水河道，0 外缘或坝体区，长度 resolution²。 |
| `gpuHeightfieldVec4` | `property` | `readonly gpuHeightfieldVec4: Float32Array` | 打包为 GPU Storage Buffer 的 `vec4f` 数组，长度 resolution² × 4： `[zLocalM, d8FlowNorm, slopeSin, basinMask]`，支持全阶段手动双线性采样。 |
| `vertices` | `property` | `readonly vertices: Float32Array` | 渲染用交错顶点数组，步幅 8 floats：`[x, y, zLocal, nx, ny, nz, d8FlowNorm, basinMask]`。 |
| `indices` | `property` | `readonly indices: Uint32Array` | 渲染用三角形索引数组（CCW 朝上），长度 `(resolution - 1)² × 6`。 |
| `maxZLocalM` | `property` | `readonly maxZLocalM: number` | 地形局部最高点 zLocal（米）。 |
| `minZLocalM` | `property` | `readonly minZLocalM: number` | 地形局部最低点 zLocal（米）。 |

### `DamReservoirLayerOptions` `interface` re-exported from `@gis-forge/scene`

`DamReservoirLayer` 构造参数。

```ts
interface DamReservoirLayerOptions extends HydrologyEngineOptions
```

源码定位: [`src/packages/scene/src/reservoir/dam-reservoir-layer.ts#L101`](../../src/packages/scene/src/reservoir/dam-reservoir-layer.ts#L101)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id?: string` | 图层唯一 ID（默认 `'reservoir-dam-sim'`）。 |
| `terrain` | `property` | `readonly terrain?: CanyonTerrainData` | 自定义地形数据（默认复用全局共享 256×256 峡谷地形）。 |
| `quality` | `property` | `readonly quality?: ReservoirQualityTier` | 初始粒子与视觉质量档位（默认 `'high'`）。 |
| `adaptiveQuality` | `property` | `readonly adaptiveQuality?: boolean` | 是否开启基于帧耗时的自适应粒子预算降级（默认 `true`）。 |
| `onTelemetry` | `property` | `readonly onTelemetry?: (telemetry: ReservoirTelemetry) => void` | 可选遥测回调（每帧或节流推送给 HUD，零轮询）。 |

### `EngineConfig` `interface` re-exported from `@gis-forge/preset-2d`

引擎初始化配置。

```ts
interface EngineConfig
```

源码定位: [`src/packages/preset-2d/src/init.ts#L36`](../../src/packages/preset-2d/src/init.ts#L36)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `powerPreference` | `property` | `readonly powerPreference?: GPUPowerPreference` | GPU 电源偏好。 |
| `gpuMemoryBudget` | `property` | `readonly gpuMemoryBudget?: number` | GPU 内存预算（字节），默认 256MB。 |
| `workerCount` | `property` | `readonly workerCount?: number` | Worker 线程数上限，默认 4。 |
| `requestConcurrency` | `property` | `readonly requestConcurrency?: number` | 请求队列并发度，默认 6。 |
| `targetFPS` | `property` | `readonly targetFPS?: number` | 目标帧率（FPS），默认 60。 |
| `maxGPUTimeMs` | `property` | `readonly maxGPUTimeMs?: number` | 最大 GPU 帧时间（毫秒），默认 12。 |
| `maxJSTimeMs` | `property` | `readonly maxJSTimeMs?: number` | 最大 JS 帧时间（毫秒），默认 4。 |
| `antialias` | `property` | `readonly antialias?: boolean` | 是否开启抗锯齿（MSAA 4x），默认 true。 |
| `projection` | `property` | `readonly projection?: string` | 投影名称（MVP 占位），默认 'web-mercator'。 |

### `EngineContext` `interface` re-exported from `@gis-forge/preset-2d`

引擎初始化完成后返回的上下文对象。
持有 L0~L5 各层句柄，供 L6 Map2D / Map25D / Globe3D 使用。

```ts
interface EngineContext
```

源码定位: [`src/packages/preset-2d/src/init.ts#L133`](../../src/packages/preset-2d/src/init.ts#L133)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `l0` | `property` | `readonly l0: L0Handle` | 基础层句柄。 |
| `l1` | `property` | `readonly l1: L1Handle` | GPU 层句柄。 |
| `l2` | `property` | `readonly l2: L2Handle` | 渲染层句柄。 |
| `l3` | `property` | `readonly l3: L3Handle` | 调度层句柄。 |
| `l4` | `property` | `readonly l4: L4Handle` | 场景层句柄。 |
| `l5` | `property` | `readonly l5: L5Handle` | 扩展层句柄。 |
| `canvas` | `property` | `readonly canvas: HTMLCanvasElement` | 画布引用。 |
| `destroy` | `method` | `destroy(): void` | 销毁所有层资源（按逆序 L5→L0）。 |

### `EntitySpec` `interface` `@experimental` re-exported from `@gis-forge/preset-3d`

WGS84 点实体。省略 point 使用蓝色白边默认样式，复杂实体仍会显式拒绝。

```ts
interface EntitySpec
```

源码定位: [`src/packages/preset-3d/src/globe-types.ts#L157`](../../src/packages/preset-3d/src/globe-types.ts#L157)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id?: string` | 非空业务唯一 ID，省略时由引擎生成。 |
| `position` | `property` | `readonly position: [number, number, number]` | [经度°，纬度°，椭球高米]。负高程按地表脚点判断遮挡，投影保留真实高度。 |
| `point` | `property` | `readonly point?: GlobePointStyle` | 显示阶段的屏幕圆点，受视锥和椭球遮挡，不测试地形或模型深度。 |
| `model` | `property` | `readonly model?: { readonly url: string; readonly scale?: number }` | 外部 glTF 模型，当前不支持。 |
| `billboard` | `property` | `readonly billboard?: { readonly image: string; readonly scale?: number }` | 纹理标牌，当前不支持。 |
| `label` | `property` | `readonly label?: { readonly text: string; readonly font?: string }` | 屏幕空间文字，当前不支持。 |

### `Feature` `interface` re-exported from `@gis-forge/core`

GeoJSON Feature（RFC 7946 §3.2）。
表示一个带有几何形状和属性的地理要素。

除标准 GeoJSON 字段外，GIS-Forge 引擎在运行时会附加以 `_` 前缀的内部字段，
用于跟踪要素的来源、归属和状态。这些字段不会序列化到 GeoJSON 输出中。

```ts
interface Feature<G extends Geometry = Geometry, P = Record<string, unknown>>
```

源码定位: [`src/packages/core/src/types/feature.ts#L36`](../../src/packages/core/src/types/feature.ts#L36)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'Feature'` | GeoJSON 对象类型鉴别字面量，固定为 `'Feature'`。 用于在 GeoJSON 联合类型中进行类型窄化。 |
| `id` | `property` | `readonly id?: string \| number` | 要素的唯一标识符（RFC 7946 §3.2）。 可以是字符串或数值类型，在同一 FeatureCollection 内应唯一。 用于 FeatureStateManager 的状态关联和拾取（Picking）结果匹配。 可选，GeoJSON 标准允许省略。 |
| `geometry` | `property` | `readonly geometry: G` | 要素的几何形状。 描述要素在地理空间中的位置和形状。 可以是 Point、LineString、Polygon 等任意 Geometry 类型。 RFC 7946 允许 null（无几何的属性要素），但 GIS-Forge 渲染管线 会跳过 geometry 为 null 的要素。 |
| `properties` | `property` | `readonly properties: P` | 要素的属性集合。 包含非几何的业务数据（如名称、人口、类别等）。 StyleEngine 通过 `['get', 'propertyName']` 表达式访问这些属性。 RFC 7946 允许 null，但 GIS-Forge 内部始终保证为对象（至少为空对象 `{}`）。 |
| `_sourceId` | `property` | `readonly _sourceId?: string` | 要素所属的数据源 ID。 由 SourceManager 在数据解码后填充。 用于 queryRenderedFeatures 结果中追溯数据来源。 引擎内部字段，非 GeoJSON 标准。 |
| `_layerId` | `property` | `readonly _layerId?: string` | 要素当前归属的图层 ID。 由 LayerManager 在要素与图层关联后填充。 同一数据源的要素可能被多个图层引用（通过 source-layer）。 引擎内部字段，非 GeoJSON 标准。 |
| `_tileCoord` | `property` | `readonly _tileCoord?: TileCoord` | 要素来自的瓦片坐标。 对于瓦片化数据源（vector/raster），标识此要素解码自哪个瓦片。 用于 TileScheduler 的瓦片卸载逻辑和跨瓦片要素去重。 对于非瓦片化数据源（如内嵌 GeoJSON），此字段为 undefined。 引擎内部字段，非 GeoJSON 标准。 |
| `_state` | `property` | `readonly _state?: Record<string, unknown>` | 要素的交互状态。 由 FeatureStateManager 管理，存储动态状态（如 hover、selected、custom）。 StyleEngine 通过 `['feature-state', 'stateName']` 表达式读取这些状态 以实现数据驱动的样式交互（如悬停高亮、选中变色）。 引擎内部字段，非 GeoJSON 标准。 |

**示例**:

```ts
const feature: Feature<PointGeometry, { name: string }> = {
  type: 'Feature',
  id: 'poi-001',
  geometry: { type: 'Point', coordinates: [116.39, 39.91] },
  properties: { name: '天安门' },
};
```

### `FlyToOptions` `interface` re-exported from `@gis-forge/preset-2d`

flyTo / easeTo 的完整选项（对标 MapLibre 子集）。

```ts
interface FlyToOptions
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L297`](../../src/packages/preset-2d/src/map-2d.ts#L297)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `center` | `property` | `center?: [number, number]` | 目标中心 [lng, lat]（度）。 |
| `zoom` | `property` | `zoom?: number` | 目标缩放级别。 |
| `bearing` | `property` | `bearing?: number` | 目标方位角（弧度，GIS-Forge 内部统一 bearing）。 |
| `pitch` | `property` | `pitch?: number` | 目标俯仰角（弧度）。 |
| `duration` | `property` | `duration?: number` | 动画时长（毫秒），默认 {@link DEFAULT_FLIGHT_DURATION_MS}。 |
| `easing` | `property` | `easing?: (t: number) => number` | 缓动函数；默认 cubic ease-in-out。 |
| `curve` | `property` | `curve?: number` | 飞行曲线参数（预留，MVP 不模拟弧高）。 |
| `padding` | `property` | `padding?: PaddingOptions` | 视口内边距。 |

### `Globe3DOptions` `interface` re-exported from `@gis-forge/preset-3d`

构造 {@link import ('./globe-3d.ts').Globe3D} 时的选项。
所有字段均为可选侧写默认值；`container` 为唯一必填。

```ts
interface Globe3DOptions
```

源码定位: [`src/packages/preset-3d/src/globe-types.ts#L40`](../../src/packages/preset-3d/src/globe-types.ts#L40)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `performanceBudget` | `property` | `readonly performanceBudget?: Partial<import('../../core/src/index.ts').PerformanceBudget>` | Independent CPU/GPU and command-count budgets; defaults to the runtime budget. |
| `adaptivePerformance` | `property` | `readonly adaptivePerformance?: boolean` | Enable actual adaptive rendering, default true; false keeps requested resolution and effects. |
| `container` | `property` | `readonly container: string \| HTMLElement` | 挂载目标：CSS 选择器字符串或已有 `HTMLElement`。 引擎在容器内创建铺满的 `HTMLCanvasElement`。 |
| `terrain` | `property` | `readonly terrain?: { readonly url: string; readonly scheme?: 'webmercator' \| 'geographic'; readonly format?: 'mapzen' \| 'mapbox' \| 'terrarium' \| 'quantized-mesh'; readonly exaggeration?: number; readonly tmsFlipY?: boolean; readonly maxZoom?: number; }` | 地形数据源（DEM）。当前稳定 Globe3D 路径不支持；显式提供会抛出 FEATURE_NOT_IMPLEMENTED。 |
| `imagery` | `property` | `readonly imagery?: { readonly url?: string; readonly type?: string; readonly scheme?: 'webmercator' \| 'geographic'; readonly subdomains?: string[]; readonly tmsFlipY?: boolean; readonly maximumLevel?: number; readonly alpha?: number; }` | 影像底图（XYZ/WMTS 类瓦片）。 |
| `effects` | `property` | `readonly effects?: import('../../core/src/types/globe-effects.ts').GlobeEffectsUpdate` | Initial partial effects target; explicit fields take precedence over legacy switches. |
| `atmosphere` | `property` | `readonly atmosphere?: boolean` | `false` 关闭大气 pass；默认 `true` |
| `shadows` | `property` | `readonly shadows?: boolean` | Enable object cascaded shadows and cloud/contact shadow consumers; default follows effects state. |
| `skybox` | `property` | `readonly skybox?: boolean` | `false` 不渲染天穹全屏背景；默认 `true` |
| `dateTime` | `property` | `readonly dateTime?: Date` | Initial UTC simulation time; defaults to construction time. The Date value is copied. |
| `clockMultiplier` | `property` | `readonly clockMultiplier?: number` | Initial nonnegative clock rate; defaults to 1. Zero pauses simulation. |
| `polarCaps` | `property` | `readonly polarCaps?: { readonly enabled?: boolean; readonly northTextureUrl?: string; readonly southTextureUrl?: string; }` | 极地冰盖（Polar Cap）配置。 开启后在 Web Mercator 无法覆盖的 ±85.05°→±90° 区域渲染冰盖球冠。 默认开启，使用程序化 Natural Earth 风格纹理。 |
| `fog` | `property` | `readonly fog?: boolean` | 雾效。默认关闭；启用后对有限场景深度应用指数空气透视。 |
| `baseColor` | `property` | `readonly baseColor?: [number, number, number, number]` | 无影像时的地球底色；当前自定义值尚不支持，显式提供会抛错 |
| `targetFrameRate` | `property` | `readonly targetFrameRate?: number` | 目标帧率限制。当前不支持；显式提供会抛出 FEATURE_NOT_IMPLEMENTED。 |
| `antialias` | `property` | `readonly antialias?: boolean` | MSAA。当前仅支持 `false` 或省略；`true` 会抛出 FEATURE_NOT_IMPLEMENTED。 |
| `maxPixelRatio` | `property` | `readonly maxPixelRatio?: number` | 画布 `devicePixelRatio` 上限，减轻 4K/5K 下像素填充压力 |
| `enableRotate` | `property` | `readonly enableRotate?: boolean` | 左键拖拽旋转；默认 `true` |
| `enableZoom` | `property` | `readonly enableZoom?: boolean` | 滚轮缩放；默认 `true` |
| `enableTilt` | `property` | `readonly enableTilt?: boolean` | 中键调节 bearing/pitch；默认 `true` |
| `minimumZoomDistance` | `property` | `readonly minimumZoomDistance?: number` | 相机可到达的最近离地距离（米） |
| `maximumZoomDistance` | `property` | `readonly maximumZoomDistance?: number` | 相机可到达的最远离地距离（米） |
| `center` | `property` | `readonly center?: [number, number]` | 初始注视点 [经度°, 纬度°] |
| `altitude` | `property` | `readonly altitude?: number` | 初始相机海拔（米） |
| `bearing` | `property` | `readonly bearing?: number` | 初始方位角（度），正北为 0 |
| `pitch` | `property` | `readonly pitch?: number` | 初始俯仰（度），俯视常为负 |
| `accessibleTitle` | `property` | `readonly accessibleTitle?: string` | 读屏软件用的 `canvas` `aria-label` |

### `HydrographSample` `interface` re-exported from `@gis-forge/scene`

水文过程线单帧历史采样点（用于 HUD 实时双曲线）。

```ts
interface HydrographSample
```

源码定位: [`src/packages/scene/src/reservoir/hydrology-engine.ts#L160`](../../src/packages/scene/src/reservoir/hydrology-engine.ts#L160)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `timeSec` | `property` | `readonly timeSec: number` | 累计运行视觉时间（秒）。 |
| `inflowM3s` | `property` | `readonly inflowM3s: number` | 入库流量（m³/s）。 |
| `outflowM3s` | `property` | `readonly outflowM3s: number` | 出库流量（m³/s）。 |
| `levelM` | `property` | `readonly levelM: number` | 库水位（米）。 |

### `IControl` `interface` re-exported from `@gis-forge/preset-2d`

UI 控件接口：与 MapLibre IControl 对齐的 MVP 子集。

```ts
interface IControl
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L520`](../../src/packages/preset-2d/src/map-2d.ts#L520)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `onAdd` | `method` | `onAdd(map: Map2D): HTMLElement` | 控件添加到地图时调用，返回根 DOM 元素。 |
| `onRemove` | `method` | `onRemove(map: Map2D): void` | 控件从地图移除时调用，负责解绑事件与清理。 |
| `getDefaultPosition` | `method` | `getDefaultPosition(): ControlPosition` | 默认建议停靠位置。 |

### `LayerSpec` `interface` re-exported from `@gis-forge/preset-2d`

简化图层规格：声明式描述数据来源与样式字段。

```ts
interface LayerSpec
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L399`](../../src/packages/preset-2d/src/map-2d.ts#L399)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 图层唯一 id。 |
| `type` | `property` | `readonly type: string` | 图层类型（raster / fill / line / symbol / background / custom 等）。 |
| `source` | `property` | `readonly source?: string \| SourceSpec` | 数据源 id 或内联 SourceSpec。 |
| `'source-layer'` | `property` | `readonly 'source-layer'?: string` | 矢量切片 source-layer 名称。 |
| `minzoom` | `property` | `readonly minzoom?: number` | 最小可见缩放级别。 |
| `maxzoom` | `property` | `readonly maxzoom?: number` | 最大可见缩放级别。 |
| `filter` | `property` | `readonly filter?: FilterExpression` | 过滤器表达式（MapLibre 风格数组）。 |
| `layout` | `property` | `readonly layout?: Record<string, unknown>` | layout 属性键值。 |
| `paint` | `property` | `readonly paint?: Record<string, unknown>` | paint 属性键值。 |
| `beforeId` | `property` | `readonly beforeId?: string` | 插入到指定图层 id 之前。 |

### `LightSpec` `interface` re-exported from `@gis-forge/core`

全局光照参数。
控制 fill-extrusion（3D 建筑）和 hillshade（山影）图层的光照效果。
定义一个方向光源的锚定模式、颜色、强度和位置。

```ts
interface LightSpec
```

源码定位: [`src/packages/core/src/types/style-spec.ts#L444`](../../src/packages/core/src/types/style-spec.ts#L444)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `anchor` | `property` | `readonly anchor?: 'map' \| 'viewport'` | 光源锚定模式。 - `'map'`: 光源相对于地图固定，旋转地图时光照方向随之变化 - `'viewport'`: 光源相对于视口固定，旋转地图时光照方向不变 可选，默认 `'viewport'`。 |
| `color` | `property` | `readonly color?: string` | 光源颜色。 CSS 颜色字符串（如 `'#ffffff'`、`'rgb(255,255,255)'`、`'white'`）。 可选，默认 `'#ffffff'`（纯白光）。 |
| `intensity` | `property` | `readonly intensity?: number` | 光源强度。 范围 [0.0, 1.0]。 0.0 = 无光照（纯环境光），1.0 = 最大强度。 可选，默认 0.5。 |
| `position` | `property` | `readonly position?: [number, number, number]` | 光源位置 [radialCoordinate, azimuthalAngle, polarAngle]。 - radialCoordinate: 径向距离，范围 [1.0, +∞)，默认 1.15 - azimuthalAngle: 方位角，单位度（°），范围 [0, 360)，0 = 正北，顺时针，默认 210 - polarAngle: 极角/仰角，单位度（°），范围 [0, 90]，0 = 正上方，90 = 地平线，默认 30 可选，默认 [1.15, 210, 30]。 |

**示例**:

```ts
const light: LightSpec = {
  anchor: 'viewport',
  color: '#ffffff',
  intensity: 0.5,
  position: [1.15, 210, 30],
};
```

### `Map25DOptions` `interface` re-exported from `@gis-forge/preset-25d`

Map25D 构造选项：在 {@link Map2DOptions} 基础上增加 2.5D 参数。

```ts
interface Map25DOptions extends Map2DOptions
```

源码定位: [`src/packages/preset-25d/src/map-25d.ts#L110`](../../src/packages/preset-25d/src/map-25d.ts#L110)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `pitch` | `property` | `readonly pitch?: number` | 初始俯仰角（度）。 范围 [0, maxPitch]；默认 0（正俯视）。 |
| `bearing` | `property` | `readonly bearing?: number` | 初始方位角（度）。 范围 [0, 360)；0 表示正北，顺时针为正。 |
| `maxPitch` | `property` | `readonly maxPitch?: number` | 允许的最大俯仰角（度）。 默认 85。 |

### `Map2DOptions` `interface` re-exported from `@gis-forge/preset-2d`

Map2D 构造函数选项。

```ts
interface Map2DOptions
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L461`](../../src/packages/preset-2d/src/map-2d.ts#L461)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `container` | `property` | `container: string \| HTMLElement` | 容器：CSS 选择器或 HTMLElement。 |
| `center` | `property` | `center?: [number, number]` | 初始中心 [lng,lat]（度）。 |
| `zoom` | `property` | `zoom?: number` | 初始缩放级别。 |
| `minZoom` | `property` | `minZoom?: number` | 最小缩放级别。 |
| `maxZoom` | `property` | `maxZoom?: number` | 最大缩放级别。 |
| `bounds` | `property` | `bounds?: BBox2D` | 初始显示范围（与 center/zoom 二选一时优先生效）。 |
| `style` | `property` | `style?: string \| StyleSpec` | 样式 URL 或内联 StyleSpec。 |
| `projection` | `property` | `projection?: string` | 投影名（MVP 仅占位）。 |
| `interactive` | `property` | `interactive?: boolean` | 是否可交互（MVP 仅占位）。 |
| `scrollZoom` | `property` | `scrollZoom?: boolean` | 滚轮缩放（占位）。 |
| `boxZoom` | `property` | `boxZoom?: boolean` | 框选缩放（占位）。 |
| `dragRotate` | `property` | `dragRotate?: boolean` | 拖拽旋转（占位）。 |
| `dragPan` | `property` | `dragPan?: boolean` | 拖拽平移（占位）。 |
| `keyboard` | `property` | `keyboard?: boolean` | 键盘导航（占位）。 |
| `doubleClickZoom` | `property` | `doubleClickZoom?: boolean` | 双击缩放（占位）。 |
| `touchZoomRotate` | `property` | `touchZoomRotate?: boolean` | 触摸缩放旋转（占位）。 |
| `cooperativeGestures` | `property` | `cooperativeGestures?: boolean` | 协作手势（占位）。 |
| `antialias` | `property` | `antialias?: boolean` | 抗锯齿（占位）。 |
| `maxPixelRatio` | `property` | `maxPixelRatio?: number` | 最大 devicePixelRatio 上限。 |
| `preserveDrawingBuffer` | `property` | `preserveDrawingBuffer?: boolean` | 保留绘制缓冲（占位）。 |
| `requestRenderMode` | `property` | `requestRenderMode?: boolean` | 请求渲染模式（占位）。 |
| `hash` | `property` | `hash?: boolean \| string` | URL hash 同步。 |
| `locale` | `property` | `locale?: Record<string, string>` | 国际化字符串表。 |
| `accessibleTitle` | `property` | `accessibleTitle?: string` | Canvas 无障碍标题。 |

### `MapEvent` `interface` re-exported from `@gis-forge/preset-2d`

基础地图事件：携带事件类型与目标地图实例。

```ts
interface MapEvent
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L364`](../../src/packages/preset-2d/src/map-2d.ts#L364)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: MapEventType` | 事件类型字面量。 |
| `target` | `property` | `readonly target: Map2D` | 事件目标（当前为 Map2D）。 |
| `error` | `property` | `readonly error?: GeoForgeError` | error 事件携带的结构化错误，ready 拒绝时传递同一实例。 |
| `sourceId` | `property` | `readonly sourceId?: string` | 数据或错误所属的源 ID。 |

### `MapMouseEvent` `interface` re-exported from `@gis-forge/preset-2d`

指针类地图事件：包含地理坐标与屏幕坐标。

```ts
interface MapMouseEvent extends MapEvent
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L378`](../../src/packages/preset-2d/src/map-2d.ts#L378)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `lngLat` | `property` | `readonly lngLat: [number, number]` | 事件对应的经纬度（度）。 |
| `point` | `property` | `readonly point: [number, number]` | 相对地图容器的 CSS 像素坐标。 |
| `features` | `property` | `readonly features?: PickResult[]` | 对当前图层的命中结果，保留多点要素实际命中的子点。 |
| `originalEvent` | `property` | `readonly originalEvent: MouseEvent \| WheelEvent` | 底层 DOM 指针事件（滚轮为 WheelEvent）。 |
| `preventDefault` | `method` | `preventDefault(): void` | 阻止默认浏览器行为（委托给 originalEvent）。 |

### `PaddingOptions` `interface` re-exported from `@gis-forge/preset-2d`

地图视口内边距（像素），用于 fitBounds / flyTo 等留空区域。

```ts
interface PaddingOptions
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L273`](../../src/packages/preset-2d/src/map-2d.ts#L273)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `top` | `property` | `top?: number` | 上内边距，默认 0，范围 [0, +∞)。 |
| `bottom` | `property` | `bottom?: number` | 下内边距，默认 0，范围 [0, +∞)。 |
| `left` | `property` | `left?: number` | 左内边距，默认 0，范围 [0, +∞)。 |
| `right` | `property` | `right?: number` | 右内边距，默认 0，范围 [0, +∞)。 |

### `ReservoirTelemetry` `interface` re-exported from `@gis-forge/scene`

供渲染器与 UI 消费的实时水文与工程遥测快照（只读）。

```ts
interface ReservoirTelemetry
```

源码定位: [`src/packages/scene/src/reservoir/hydrology-engine.ts#L174`](../../src/packages/scene/src/reservoir/hydrology-engine.ts#L174)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `preset` | `property` | `readonly preset: ReservoirScenarioPreset` | 当前工况预设标识。 |
| `reservoirLevelM` | `property` | `readonly reservoirLevelM: number` | 水库当前水位海拔（米）。 |
| `reservoirZLocalM` | `property` | `readonly reservoirZLocalM: number` | 水库当前水位局部高程 zLocal（米，相对 400 m 基准面）。 |
| `tailwaterLevelM` | `property` | `readonly tailwaterLevelM: number` | 下游尾水当前海拔（米）。 |
| `tailwaterZLocalM` | `property` | `readonly tailwaterZLocalM: number` | 下游尾水局部高程 zLocal（米）。 |
| `highWaterMarkM` | `property` | `readonly highWaterMarkM: number` | 近期历史高水位标记海拔（米，用于渲染退水消落带湿润岩壁）。 |
| `drawdownWetness01` | `property` | `readonly drawdownWetness01: number` | 退水消落带岩壁湿润程度 [0, 1]。 |
| `storageM3` | `property` | `readonly storageM3: number` | 当前蓄水库容（m³）。 |
| `normalStorageM3` | `property` | `readonly normalStorageM3: number` | 正常蓄水位（555 m）对应兴利总库容（m³）。 |
| `storageRatio` | `property` | `readonly storageRatio: number` | 相对正常蓄水位的蓄水率 [0, ~1.25]。 |
| `waterAreaM2` | `property` | `readonly waterAreaM2: number` | 当前水库水面面积（m²）。 |
| `rainIntensityMmH` | `property` | `readonly rainIntensityMmH: number` | 实时降雨强度（mm/h）。 |
| `rainNorm01` | `property` | `readonly rainNorm01: number` | 归一化降雨强度 [0, 1]（0–180 mm/h 线性映射并钳位）。 |
| `rainGrade` | `property` | `readonly rainGrade: RainGradeLabel` | 降雨等级中文标签。 |
| `cloudCover01` | `property` | `readonly cloudCover01: number` | 乌云覆盖度 [0, 1]（随降雨平滑演进）。 |
| `terrainWetness01` | `property` | `readonly terrainWetness01: number` | 山体与大坝表面湿润度 [0, 1]。 |
| `gullyRunoffNorm01` | `property` | `readonly gullyRunoffNorm01: number` | 坡面汇流强度归一化 [0, 1]（驱动沟谷可见径流溪水）。 |
| `windSpeedMS` | `property` | `readonly windSpeedMS: number` | 风速（m/s）。 |
| `windDirectionDeg` | `property` | `readonly windDirectionDeg: number` | 风向角（度，0°=正北风向南吹，顺时针）。 |
| `windVelX` | `property` | `readonly windVelX: number` | 风速局部矢量 X 分量（东向 m/s）。 |
| `windVelY` | `property` | `readonly windVelY: number` | 风速局部矢量 Y 分量（北向 m/s）。 |
| `lightningEnabled` | `property` | `readonly lightningEnabled: boolean` | 是否开启暴雨云内闪电效果。 |
| `lightningFlash01` | `property` | `readonly lightningFlash01: number` | 当前帧闪电脉冲亮度 [0, 1]。 |
| `directRainInflowM3s` | `property` | `readonly directRainInflowM3s: number` | 库面直接降雨入流（m³/s）。 |
| `slopeRunoffInflowM3s` | `property` | `readonly slopeRunoffInflowM3s: number` | 山地坡面汇流入流（m³/s）。 |
| `totalInflowM3s` | `property` | `readonly totalInflowM3s: number` | 总入库流量（m³/s）。 |
| `gateTargetOpenings` | `property` | `readonly gateTargetOpenings: readonly [number, number, number, number, number]` | 5 孔表孔目标开度数组 [0, 1]。 |
| `gateCurrentOpenings` | `property` | `readonly gateCurrentOpenings: readonly [number, number, number, number, number]` | 5 孔表孔当前机械开度数组 [0, 1]。 |
| `gateDischargesM3s` | `property` | `readonly gateDischargesM3s: readonly [number, number, number, number, number]` | 5 孔表孔各自瞬时泄流量（m³/s）。 |
| `spillwayOutflowM3s` | `property` | `readonly spillwayOutflowM3s: number` | 5 孔表孔总泄流量（m³/s）。 |
| `turbineEnabled` | `property` | `readonly turbineEnabled: boolean` | 是否启用深孔水轮机发电引水。 |
| `turbineOutflowM3s` | `property` | `readonly turbineOutflowM3s: number` | 深孔发电引水流量（m³/s）。 |
| `hydropowerMW` | `property` | `readonly hydropowerMW: number` | 估算水电站实时发电出力（MW）。 |
| `totalOutflowM3s` | `property` | `readonly totalOutflowM3s: number` | 总出库流量（m³/s）。 |
| `flipBucketExitSpeedMS` | `property` | `readonly flipBucketExitSpeedMS: number` | 挑流鼻坎出射水流速度（m/s，表孔断流时为 0）。 |
| `levelRateMPerHydroHour` | `property` | `readonly levelRateMPerHydroHour: number` | 水库净水位变化速率（米/水文小时，正值蓄升、负值降落）。 |
| `hydroTimeScale` | `property` | `readonly hydroTimeScale: number` | 水文时钟演进倍率（1× – 600×）。 |
| `floodAlert` | `property` | `readonly floodAlert: FloodAlertLevel` | 防洪告警状态。 |
| `elapsedVisualSec` | `property` | `readonly elapsedVisualSec: number` | 累计视觉运行时间（秒）。 |
| `history` | `property` | `readonly history: readonly HydrographSample[]` | 近 60 秒水文过程线采样快照。 |

### `SourceSpec` `interface` re-exported from `@gis-forge/preset-2d`

简化数据源规格。

```ts
interface SourceSpec
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L425`](../../src/packages/preset-2d/src/map-2d.ts#L425)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: string` | 数据源类型。 |
| `url` | `property` | `readonly url?: string` | TileJSON 或 manifest URL。 |
| `tiles` | `property` | `readonly tiles?: string[]` | 瓦片 URL 模板列表。 |
| `scheme` | `property` | `readonly scheme?: 'geographic' \| 'webmercator'` | Projection of raster tiles, default Web Mercator. |
| `tmsFlipY` | `property` | `readonly tmsFlipY?: boolean` | Reverse XYZ rows when requesting a TMS directory. |
| `maximumScreenSpaceError` | `property` | `readonly maximumScreenSpaceError?: number` | Screen-space error threshold in CSS pixels for a 3D Tiles source. |
| `data` | `property` | `readonly data?: unknown` | 内联 GeoJSON 或任意负载。 |
| `tileSize` | `property` | `readonly tileSize?: number` | 栅格瓦片尺寸（像素），默认 512/256 依规范。 |
| `minzoom` | `property` | `readonly minzoom?: number` | 最小缩放级别。 |
| `maxzoom` | `property` | `readonly maxzoom?: number` | 最大缩放级别。 |
| `rootLevel` | `property` | `readonly rootLevel?: number` | 可选的全球基础根瓦片层级（整数，范围 [0, maxzoom]）。 用于在冷启动时优先加载低分辨率全球根层（如 NaturalEarthII z=0 两张瓦片）， 首帧出图后再在后台按视口渐进细化到更高层级。 |
| `attribution` | `property` | `readonly attribution?: string` | 归属/版权显示字符串。 |

### `UnifiedCustomLayer` `interface` `@experimental` re-exported from `@gis-forge/scene`

统一多维自定义 WebGPU 图层契约（供 `MapFull.addCustomLayer()` 挂载）。

与内置 `UnifiedLayer` 共用同一个 `UnifiedFrame` 渲染通道：
- 颜色附件：`rgba8unorm`（预乘 alpha）
- 拾取附件：`rgba8unorm`（RGB8 编码 1..16777215 要素 token，0 为背景）
- 深度附件：`depth32float`（有限远平面 Reversed-Z，`clear = 0.0`，不透明用 `greater`，透明用 `greater-equal`）

所有 GPU Buffer / Texture / Pipeline 仍必须经由 `onAdd(ctx)` 注入的
`ctx.renderServices`（L1 `BufferPool` / `TextureManager` / `GPUUploader` 与
L2 `ShaderAssembler` / `PipelineCache`）统一管理，禁止绕过资源体系。

```ts
interface UnifiedCustomLayer extends Layer
```

源码定位: [`src/packages/scene/src/unified-custom-layer.ts#L27`](../../src/packages/scene/src/unified-custom-layer.ts#L27)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'custom'` | 图层类型固定为 `'custom'`，用于与内置矢量/栅格/地形图层区分。 |
| `needsContinuousRender` | `property` | `readonly needsContinuousRender: boolean` | 当前是否需要连续动画帧驱动（例如降雨粒子、水面波浪、泄洪水流运动中）。 返回 `true` 时 `MapFull` 会持续请求下一帧重绘；返回 `false` 时恢复按需渲染以节约功耗。 |
| `pickTokenCount` | `property` | `readonly pickTokenCount?: number` | 本图层占用的最大局部拾取 token 数量（正整数，不含背景 0）。 引擎将为其分配不冲突的 `[pickTokenBase + 1, pickTokenBase + pickTokenCount]` 区间。 缺省或为 `0` 表示不参与 Color-ID 拾取。 |
| `encodeCompute` | `method` | `encodeCompute?(encoder: GPUCommandEncoder, style: UnifiedStyle, deltaTime: number): void` | 可选 GPU Compute 阶段编码入口，在主场景 `world` RenderPass 之前、同一 CommandEncoder 内执行。 适用于粒子物理更新（降雨、泄洪水花/水雾）、GPU 视锥剔除或高度场计算。 |
| `encodeUnified` | `method` | `encodeUnified(pass: GPURenderPassEncoder, style: UnifiedStyle, pickTokenBase: number): void` | 主场景 RenderPass 绘制编码入口。 必须输出至与 `UnifiedFrame` 匹配的 MRT 目标（`color` + `identity`）并遵守有限 Reversed-Z。 |
| `resolvePickedFeature` | `method` | `resolvePickedFeature?(localToken: number): Feature \| null` | 可选拾取反查：当 `queryRenderedFeatures` 命中本图层 token 区间时， 将局部 1-based token（`hitToken - pickTokenBase`）还原为标准 GeoJSON `Feature`。 |

### `ControlPosition` `type` re-exported from `@gis-forge/preset-2d`

控件停靠角位置。

```ts
type ControlPosition = 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left'
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L515`](../../src/packages/preset-2d/src/map-2d.ts#L515)

### `MapEventType` `type` re-exported from `@gis-forge/preset-2d`

地图事件名联合（对标 MapLibre 常用子集）。

```ts
type MapEventType = | 'click' | 'dblclick' | 'contextmenu' | 'mousedown' | 'mouseup' | 'mousemove' | 'mouseenter' | 'mouseleave' | 'touchstart' | 'touchend' | 'touchmove' | 'wheel' | 'movestart' | 'move' | 'moveend' | 'zoomstart' | 'zoom' | 'zoomend' | 'rotatestart' | 'rotate' |…
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L321`](../../src/packages/preset-2d/src/map-2d.ts#L321)

### `ReservoirQualityTier` `type` re-exported from `@gis-forge/scene`

粒子质量预算档位（遵循性能预算自适应降级与恢复约束）。

```ts
type ReservoirQualityTier = 'high' | 'medium' | 'low'
```

源码定位: [`src/packages/scene/src/reservoir/dam-reservoir-layer.ts#L93`](../../src/packages/scene/src/reservoir/dam-reservoir-layer.ts#L93)

### `ReservoirScenarioPreset` `type` re-exported from `@gis-forge/scene`

四个内置工程调度场景工况预设。

```ts
type ReservoirScenarioPreset = | 'rain-impound' | 'flood-discharge' | 'balanced-dispatch' | 'clear-calm'
```

源码定位: [`src/packages/scene/src/reservoir/hydrology-engine.ts#L125`](../../src/packages/scene/src/reservoir/hydrology-engine.ts#L125)

### `ReservoirSubLayerKey` `type` re-exported from `@gis-forge/scene`

子系统可见性开关标识（供 Studio 图层树独立控制）。

```ts
type ReservoirSubLayerKey = 'terrain' | 'dam' | 'water' | 'spillway' | 'rainfall'
```

源码定位: [`src/packages/scene/src/reservoir/dam-reservoir-layer.ts#L96`](../../src/packages/scene/src/reservoir/dam-reservoir-layer.ts#L96)

---

## `@gis-forge/preset-2d`

- **架构层**: `L6`（分组 `L6`）
- **入口文件**: [`src/packages/preset-2d/src/index.ts`](../../src/packages/preset-2d/src/index.ts)
- **职责**: 轻量 2D 平面正交地图预设、内置控件工厂与引擎初始化编排器

### `AttributionControlClass` `class`

版权/归属信息控件。

```ts
class AttributionControlClass implements IControl
```

源码定位: [`src/packages/preset-2d/src/controls.ts#L421`](../../src/packages/preset-2d/src/controls.ts#L421)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(options?: AttributionControlOptions)` |  |
| `onAdd` | `method` | `onAdd(_map: Map2D): HTMLElement` | 控件添加到地图时调用，返回根 DOM 元素。 |
| `onRemove` | `method` | `onRemove(_map: Map2D): void` | 控件从地图移除时调用，负责解绑事件与清理。 |
| `getDefaultPosition` | `method` | `getDefaultPosition(): ControlPosition` | 默认建议停靠位置。 |

### `FullscreenControlClass` `class`

全屏控件：请求地图容器或全页进入 Fullscreen API。

```ts
class FullscreenControlClass implements IControl
```

源码定位: [`src/packages/preset-2d/src/controls.ts#L628`](../../src/packages/preset-2d/src/controls.ts#L628)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(options?: FullscreenControlOptions)` |  |
| `onAdd` | `method` | `onAdd(map: Map2D): HTMLElement` | 控件添加到地图时调用，返回根 DOM 元素。 |
| `onRemove` | `method` | `onRemove(_map: Map2D): void` | 控件从地图移除时调用，负责解绑事件与清理。 |
| `getDefaultPosition` | `method` | `getDefaultPosition(): ControlPosition` | 默认建议停靠位置。 |

### `GeoForgeError` `class`

结构化错误：携带 `code` 与可选 `context`，便于日志与 DevTools。

```ts
class GeoForgeError extends Error
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L241`](../../src/packages/preset-2d/src/map-2d.ts#L241)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `code` | `property` | `readonly code: GeoForgeErrorCode` | 机器可读错误码。 |
| `context` | `property` | `readonly context?: Record<string, unknown>` | 附加上下文（图层 id、source id 等），便于定位。 |
| `constructor` | `constructor` | `constructor(code: GeoForgeErrorCode, message: string, context?: Record<string, unknown>, cause?: unknown)` |  |

### `GeolocateControlClass` `class`

定位控件：使用浏览器 Geolocation API 将地图飞到当前位置。

```ts
class GeolocateControlClass implements IControl
```

源码定位: [`src/packages/preset-2d/src/controls.ts#L497`](../../src/packages/preset-2d/src/controls.ts#L497)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(options?: GeolocateControlOptions)` |  |
| `onAdd` | `method` | `onAdd(map: Map2D): HTMLElement` | 控件添加到地图时调用，返回根 DOM 元素。 |
| `onRemove` | `method` | `onRemove(_map: Map2D): void` | 控件从地图移除时调用，负责解绑事件与清理。 |
| `trigger` | `method` | `trigger(): boolean` | 以编程方式触发定位；若不可用则返回 false。 |
| `getDefaultPosition` | `method` | `getDefaultPosition(): ControlPosition` | 默认建议停靠位置。 |

### `Map2D` `class`

Map2D：基于 WebGPU 的正交地图预设。

```ts
class Map2D
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L787`](../../src/packages/preset-2d/src/map-2d.ts#L787)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(options: Map2DOptions)` | 创建 Map2D：挂载 canvas、解析视图参数并启动异步初始化。 |
| `ready` | `method` | `ready(): Promise<void>` | 返回初始化 Promise。 |
| `getCenter` | `method` | `getCenter(): [number, number]` | 获取当前地图中心。 |
| `setCenter` | `method` | `setCenter(center: [number, number], options?: AnimationOptions): this` | 设置地图中心；可选动画。 |
| `getZoom` | `method` | `getZoom(): number` | 获取当前缩放级别。 |
| `setZoom` | `method` | `setZoom(zoom: number, options?: AnimationOptions): this` | 设置缩放级别；可选动画。 |
| `getBounds` | `method` | `getBounds(): BBox2D` | 获取当前视口的地理包围盒。跨日期线时东界可大于 180°，西界可小于 -180°。 |
| `setBounds` | `method` | `setBounds(bounds: BBox2D, options?: { padding?: PaddingOptions; duration?: number }): this` | 将视图适配到给定 bounds（可选动画）。 |
| `flyTo` | `method` | `flyTo(options: FlyToOptions): this` | 飞行动画至目标视图（MVP：等价于平滑插值，忽略 curve 高度）。 |
| `easeTo` | `method` | `easeTo(options: FlyToOptions): this` | 与 flyTo 类似；MVP 实现相同。 |
| `jumpTo` | `method` | `jumpTo(options: Omit<FlyToOptions, 'duration' \| 'easing'>): this` | 瞬时跳转至目标视图（无 duration）。 |
| `fitBounds` | `method` | `fitBounds(bounds: BBox2D, options?: { padding?: PaddingOptions; duration?: number; maxZoom?: number }): this` | 将视图适配 bounds，可选最大 zoom 与动画。 |
| `stop` | `method` | `stop(): this` | 停止当前相机动画。 |
| `isMoving` | `method` | `isMoving(): boolean` | 是否处于平移/飞行动画中。 |
| `isZooming` | `method` | `isZooming(): boolean` | 是否处于缩放动画中。 |
| `addSource` | `method` | `addSource(id: string, source: SourceSpec): this` | 添加数据源。 |
| `removeSource` | `method` | `removeSource(id: string): this` | 移除数据源。 |
| `getSource` | `method` | `getSource(id: string): SourceSpec \| undefined` | 获取数据源规格。 |
| `addLayer` | `method` | `addLayer(layer: LayerSpec): this` | 添加图层。 |
| `removeLayer` | `method` | `removeLayer(id: string): this` | 移除图层。 |
| `getLayer` | `method` | `getLayer(id: string): LayerSpec \| undefined` | 获取图层合成规格（layout/paint 为运行时拷贝）。 |
| `moveLayer` | `method` | `moveLayer(id: string, beforeId?: string): this` | 移动图层顺序。 |
| `setLayoutProperty` | `method` | `setLayoutProperty(layerId: string, name: string, value: unknown): this` | 设置 layout 属性。 |
| `setPaintProperty` | `method` | `setPaintProperty(layerId: string, name: string, value: unknown): this` | 设置 paint 属性。 |
| `setFilter` | `method` | `setFilter(layerId: string, filter: FilterExpression): this` | 设置过滤器。 |
| `getFilter` | `method` | `getFilter(layerId: string): FilterExpression \| undefined` | 获取过滤器副本。 |
| `setLayerVisibility` | `method` | `setLayerVisibility(layerId: string, visible: boolean): this` | 设置图层可见性。 |
| `getLayerVisibility` | `method` | `getLayerVisibility(layerId: string): boolean` | 获取图层可见性。 |
| `queryRenderedFeatures` | `method` | `async queryRenderedFeatures(pointOrBox?: [number, number] \| [[number, number], [number, number]], options?: { layers?: string[]; filter?: FilterExpression }): Promise<Feature[]>` | 按最近编码的图形查询点或矩形覆盖的要素，自上而下返回。省略查询范围表示全视口。 |
| `whenSourceReady` | `method` | `async whenSourceReady(id: string): Promise<void>` | 等待指定 GeoJSON 源解析完成。移除后尚未结束的等待将收到 AbortError。 |
| `querySourceFeatures` | `method` | `querySourceFeatures(sourceId: string, options?: { sourceLayer?: string; filter?: FilterExpression }): Feature[]` | 同步读取最后一次解析完成的源数据，不受图层可见范围限制。 |
| `setFeatureState` | `method` | `setFeatureState(feature: { source: string; id: string \| number }, state: Record<string, unknown>): void` | 设置要素状态。 |
| `getFeatureState` | `method` | `getFeatureState(feature: { source: string; id: string \| number }): Record<string, unknown>` | 获取要素状态。 |
| `removeFeatureState` | `method` | `removeFeatureState(feature: { source: string; id: string \| number }, key?: string): void` | 移除要素状态或某键。 |
| `on` | `method` | `on(type: MapEventType, a: ((event: MapEvent \| MapMouseEvent) => void) \| string, b?: (event: MapMouseEvent) => void): this` | 注册事件监听。 |
| `once` | `method` | `once(type: MapEventType, target: string \| ((event: MapEvent \| MapMouseEvent) => void), callback?: (event: MapMouseEvent) => void): this` | 注册只触发一次的全图或指定图层事件，无命中不会消耗图层监听。 |
| `off` | `method` | `off(type: MapEventType, target?: string \| ((event: MapEvent \| MapMouseEvent) => void), callback?: (event: MapMouseEvent) => void): this` | 移除全图或指定图层的监听，省略回调时只清空选定的事件键。 |
| `addControl` | `method` | `addControl(control: IControl, position?: ControlPosition): this` | 添加控件到地图。 |
| `removeControl` | `method` | `removeControl(control: IControl): this` | 移除控件。 |
| `hasControl` | `method` | `hasControl(control: IControl): boolean` | 是否已注册该控件。 |
| `project` | `method` | `project(lngLat: [number, number]): [number, number]` | 经纬度 → 屏幕 CSS 像素坐标（相对容器左上角）。 使用 Web Mercator 投影将经纬度映射到当前视口的像素位置。 |
| `unproject` | `method` | `unproject(point: [number, number]): [number, number]` | 屏幕 CSS 像素坐标 → 经纬度。 将屏幕位置反投影到 Web Mercator 地理坐标。 |
| `getCanvas` | `method` | `getCanvas(): HTMLCanvasElement` | 获取主 WebGL/WebGPU 画布（此处为 2D canvas 占位）。 |
| `getContainer` | `method` | `getContainer(): HTMLElement` | 获取容器元素。 |
| `resize` | `method` | `resize(): this` | 尺寸变化后同步 canvas 缓冲（读 client 尺寸）。 |
| `loaded` | `method` | `loaded(): boolean` | 是否已完成首次加载。 |
| `remove` | `method` | `remove(): void` | 销毁地图实例与 DOM 引用。 |
| `triggerRepaint` | `method` | `triggerRepaint(): void` | 请求重绘（MVP：派发 render 事件）。 |
| `camera` | `getter` | `get camera(): { getCenter: () => [number, number]; getZoom: () => number; getBearing: () => number; getPitch: () => number; }` | 轻量 CameraController 替身（MVP）。 |
| `renderer` | `getter` | `get renderer(): { device: GPUDevice \| null; context: GPUCanvasContext \| null; format: GPUTextureFormat }` | 渲染子系统逃生舱口——暴露 GPU 设备和上下文供高级用户直接操作。 |
| `scene` | `getter` | `get scene(): { layers: ReadonlyMap<string, Layer> }` | 场景子系统逃生舱口——暴露 Layer 实例供高级用户直接操作。 |
| `scheduler` | `getter` | `get scheduler(): { isRunning: boolean }` | 调度子系统逃生舱口（当前暴露帧循环控制）。 |
| `extensions` | `getter` | `get extensions(): Record<string, unknown>` | 扩展子系统逃生舱口（预留）。 |

**示例**:

```ts
const map = new Map2D({ container: '#map', center: [116.39, 39.91], zoom: 10 });
await map.ready();
```

### `NavigationControlClass` `class`

缩放与指北控件：提供 +/- 与可选 Compass（MVP 为文本按钮）。

```ts
class NavigationControlClass implements IControl
```

源码定位: [`src/packages/preset-2d/src/controls.ts#L148`](../../src/packages/preset-2d/src/controls.ts#L148)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(options?: NavigationControlOptions)` |  |
| `onAdd` | `method` | `onAdd(map: Map2D): HTMLElement` | 将控件挂载到地图容器。 |
| `onRemove` | `method` | `onRemove(_map: Map2D): void` | 从地图移除控件。 |
| `getDefaultPosition` | `method` | `getDefaultPosition(): ControlPosition` | 默认停靠位置。 |

### `ScaleControlClass` `class`

比例尺控件：根据当前 zoom 与纬度显示刻度。

```ts
class ScaleControlClass implements IControl
```

源码定位: [`src/packages/preset-2d/src/controls.ts#L254`](../../src/packages/preset-2d/src/controls.ts#L254)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(options?: ScaleControlOptions)` |  |
| `onAdd` | `method` | `onAdd(map: Map2D): HTMLElement` | 控件添加到地图时调用，返回根 DOM 元素。 |
| `onRemove` | `method` | `onRemove(_map: Map2D): void` | 控件从地图移除时调用，负责解绑事件与清理。 |
| `setUnit` | `method` | `setUnit(unit: string): void` | 切换显示单位（metric / imperial / nautical）。 |
| `getDefaultPosition` | `method` | `getDefaultPosition(): ControlPosition` | 默认建议停靠位置。 |

### `createAttributionControl` `function` `@stable`

创建版权归属控件。

```ts
function createAttributionControl(options?: AttributionControlOptions): AttributionControl
```

源码定位: [`src/packages/preset-2d/src/controls/AttributionControl.ts#L72`](../../src/packages/preset-2d/src/controls/AttributionControl.ts#L72)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `AttributionControlOptions` | 可选 | 紧凑模式、自定义文案、位置 |

**返回值**: `AttributionControl` — 增强型 AttributionControl 实例

**示例**:

```ts
const attr = createAttributionControl({ customAttribution: '© OpenStreetMap' });
map.addControl(attr);
```

### `createFullscreenControl` `function` `@stable`

创建全屏控件。点击按钮切换全屏状态。

```ts
function createFullscreenControl(options?: FullscreenControlOptions): FullscreenControl
```

源码定位: [`src/packages/preset-2d/src/controls/FullscreenControl.ts#L129`](../../src/packages/preset-2d/src/controls/FullscreenControl.ts#L129)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `FullscreenControlOptions` | 可选 | 目标容器与位置 |

**返回值**: `FullscreenControl` — 增强型 FullscreenControl 实例

**示例**:

```ts
const fs = createFullscreenControl({ container: 'page' });
map.addControl(fs);
```

### `createGeolocateControl` `function` `@stable`

创建定位控件。使用浏览器 Geolocation API 获取位置并跳转地图。

```ts
function createGeolocateControl(options?: GeolocateControlOptions): GeolocateControl
```

源码定位: [`src/packages/preset-2d/src/controls/GeolocateControl.ts#L95`](../../src/packages/preset-2d/src/controls/GeolocateControl.ts#L95)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `GeolocateControlOptions` | 可选 | 精度、超时、跟踪模式 |

**返回值**: `GeolocateControl` — 增强型 GeolocateControl 实例

**示例**:

```ts
const geo = createGeolocateControl({ enableHighAccuracy: true });
map.addControl(geo);
```

### `createNavigationControl` `function` `@stable`

创建导航控件（缩放 +/- 与可选 Compass）。

```ts
function createNavigationControl(options?: NavigationControlOptions): NavigationControl
```

源码定位: [`src/packages/preset-2d/src/controls/NavigationControl.ts#L127`](../../src/packages/preset-2d/src/controls/NavigationControl.ts#L127)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `NavigationControlOptions` | 可选 | 显示开关与初始位置 |

**返回值**: `NavigationControl` — 增强型 NavigationControl 实例

**示例**:

```ts
const nav = createNavigationControl({ showCompass: false });
map.addControl(nav, 'top-left');
```

### `createScaleControl` `function` `@stable`

创建比例尺控件。根据视口中心纬度与缩放级别实时渲染比例尺条与文本。

```ts
function createScaleControl(options?: ScaleControlOptions): ScaleControl
```

源码定位: [`src/packages/preset-2d/src/controls/ScaleControl.ts#L196`](../../src/packages/preset-2d/src/controls/ScaleControl.ts#L196)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `ScaleControlOptions` | 可选 | 最大宽度、单位、位置 |

**返回值**: `ScaleControl` — 增强型 ScaleControl 实例

**示例**:

```ts
const scale = createScaleControl({ unit: 'imperial', maxWidth: 120 });
map.addControl(scale, 'bottom-right');
```

### `initializeEngine` `function` `@experimental`

引擎初始化编排：按 L0→L1→L2→L3→L4→L5 顺序创建所有管理器。

```ts
async function initializeEngine(canvas: HTMLCanvasElement, config: EngineConfig = {}): Promise<EngineContext>
```

源码定位: [`src/packages/preset-2d/src/init.ts#L380`](../../src/packages/preset-2d/src/init.ts#L380)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `canvas` | `HTMLCanvasElement` | 必填 | 渲染目标 canvas 元素 |
| `config` | `EngineConfig` | 可选 | 引擎配置（可选，均有合理默认值） |

**返回值**: `Promise<EngineContext>` — 引擎上下文 Promise（L1 需要异步请求 GPU Device）

**示例**:

```ts
const canvas = document.querySelector('canvas')!;
const engine = await initializeEngine(canvas, { powerPreference: 'high-performance' });
engine.l3.start();
```

### `GeoForgeErrorCode` `const`

GIS-Forge 错误码（L6 预设层子集）。
用于 `instanceof GeoForgeError` 与 `code` 分支处理。
错误码联合类型（与 {@link GeoForgeErrorCode} 常量值一致）。

```ts
const GeoForgeErrorCode: { SOURCE_LOAD_FAILED, SOURCE_PARSE_FAILED, GPU_INIT_FAILED, GPU_DEVICE_LOST, CONFIG_INVALID_CONTAINER, …+5 }
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L210`](../../src/packages/preset-2d/src/map-2d.ts#L210)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `SOURCE_LOAD_FAILED` | `property` | `SOURCE_LOAD_FAILED: "DATA_TILE_LOAD"` | GeoJSON 网络请求失败。 |
| `SOURCE_PARSE_FAILED` | `property` | `SOURCE_PARSE_FAILED: "DATA_GEOJSON_PARSE"` | 无法解析源数据。 |
| `GPU_INIT_FAILED` | `property` | `GPU_INIT_FAILED: "GPU_RESOURCE_CREATE"` | 设备、画布或首帧资源准备失败，与 L0 资源错误共用编码。 |
| `GPU_DEVICE_LOST` | `property` | `GPU_DEVICE_LOST: "GPU_DEVICE_LOST"` | 已就绪设备意外丢失。 |
| `CONFIG_INVALID_CONTAINER` | `property` | `CONFIG_INVALID_CONTAINER: 'CONFIG_INVALID_CONTAINER'` | 容器选择器未匹配到任何元素，或传入非法 HTMLElement。 |
| `CONFIG_INVALID_VIEW` | `property` | `CONFIG_INVALID_VIEW: 'CONFIG_INVALID_VIEW'` | center / zoom / bounds 等参数超出可接受范围或 NaN。 |
| `CONFIG_INVALID_ID` | `property` | `CONFIG_INVALID_ID: 'CONFIG_INVALID_ID'` | addSource / addLayer 等操作的 id 非法（空串、重复）。 |
| `CONFIG_NOT_FOUND` | `property` | `CONFIG_NOT_FOUND: 'CONFIG_NOT_FOUND'` | 引用的 source / layer 不存在。 |
| `MAP_DESTROYED` | `property` | `MAP_DESTROYED: 'MAP_DESTROYED'` | 地图实例已销毁仍被调用。 |
| `FEATURE_NOT_IMPLEMENTED` | `property` | `FEATURE_NOT_IMPLEMENTED: 'FEATURE_NOT_IMPLEMENTED'` | 调用了尚未接入稳定渲染链路的公开能力。 |

### `AnimationOptions` `interface`

通用相机动画选项（setCenter / setZoom 等）。

```ts
interface AnimationOptions
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L287`](../../src/packages/preset-2d/src/map-2d.ts#L287)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `duration` | `property` | `duration?: number` | 动画时长（毫秒）；0 或 undefined 表示无动画瞬时切换。 |
| `easing` | `property` | `easing?: (t: number) => number` | 缓动函数，参数 t∈[0,1]，返回插值系数。 |

### `AttributionControlFactory` `interface`

增强型归属控件接口。

```ts
interface AttributionControlFactory extends IControl
```

源码定位: [`src/packages/preset-2d/src/controls/AttributionControl.ts#L44`](../../src/packages/preset-2d/src/controls/AttributionControl.ts#L44)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `setCustomAttribution` | `method` | `setCustomAttribution(text: string): void` | 运行时更新归属文案。 |
| `render` | `method` | `render(): void` | 强制重新渲染控件内容（通常不需要手动调用）。 |

### `AttributionControlOptions` `interface`

AttributionControl 工厂选项。

```ts
interface AttributionControlOptions
```

源码定位: [`src/packages/preset-2d/src/controls/AttributionControl.ts#L28`](../../src/packages/preset-2d/src/controls/AttributionControl.ts#L28)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `compact` | `property` | `readonly compact?: boolean` | 是否使用紧凑模式（减小字号），默认 false。 |
| `customAttribution` | `property` | `readonly customAttribution?: string` | 自定义归属文案（HTML 或纯文本），默认 '© GIS-Forge'。 |
| `position` | `property` | `readonly position?: ControlPosition` | 初始停靠角位置，默认 'bottom-right'。 |

### `EngineConfig` `interface`

引擎初始化配置。

```ts
interface EngineConfig
```

源码定位: [`src/packages/preset-2d/src/init.ts#L36`](../../src/packages/preset-2d/src/init.ts#L36)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `powerPreference` | `property` | `readonly powerPreference?: GPUPowerPreference` | GPU 电源偏好。 |
| `gpuMemoryBudget` | `property` | `readonly gpuMemoryBudget?: number` | GPU 内存预算（字节），默认 256MB。 |
| `workerCount` | `property` | `readonly workerCount?: number` | Worker 线程数上限，默认 4。 |
| `requestConcurrency` | `property` | `readonly requestConcurrency?: number` | 请求队列并发度，默认 6。 |
| `targetFPS` | `property` | `readonly targetFPS?: number` | 目标帧率（FPS），默认 60。 |
| `maxGPUTimeMs` | `property` | `readonly maxGPUTimeMs?: number` | 最大 GPU 帧时间（毫秒），默认 12。 |
| `maxJSTimeMs` | `property` | `readonly maxJSTimeMs?: number` | 最大 JS 帧时间（毫秒），默认 4。 |
| `antialias` | `property` | `readonly antialias?: boolean` | 是否开启抗锯齿（MSAA 4x），默认 true。 |
| `projection` | `property` | `readonly projection?: string` | 投影名称（MVP 占位），默认 'web-mercator'。 |

### `EngineContext` `interface`

引擎初始化完成后返回的上下文对象。
持有 L0~L5 各层句柄，供 L6 Map2D / Map25D / Globe3D 使用。

```ts
interface EngineContext
```

源码定位: [`src/packages/preset-2d/src/init.ts#L133`](../../src/packages/preset-2d/src/init.ts#L133)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `l0` | `property` | `readonly l0: L0Handle` | 基础层句柄。 |
| `l1` | `property` | `readonly l1: L1Handle` | GPU 层句柄。 |
| `l2` | `property` | `readonly l2: L2Handle` | 渲染层句柄。 |
| `l3` | `property` | `readonly l3: L3Handle` | 调度层句柄。 |
| `l4` | `property` | `readonly l4: L4Handle` | 场景层句柄。 |
| `l5` | `property` | `readonly l5: L5Handle` | 扩展层句柄。 |
| `canvas` | `property` | `readonly canvas: HTMLCanvasElement` | 画布引用。 |
| `destroy` | `method` | `destroy(): void` | 销毁所有层资源（按逆序 L5→L0）。 |

### `FlyToOptions` `interface`

flyTo / easeTo 的完整选项（对标 MapLibre 子集）。

```ts
interface FlyToOptions
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L297`](../../src/packages/preset-2d/src/map-2d.ts#L297)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `center` | `property` | `center?: [number, number]` | 目标中心 [lng, lat]（度）。 |
| `zoom` | `property` | `zoom?: number` | 目标缩放级别。 |
| `bearing` | `property` | `bearing?: number` | 目标方位角（弧度，GIS-Forge 内部统一 bearing）。 |
| `pitch` | `property` | `pitch?: number` | 目标俯仰角（弧度）。 |
| `duration` | `property` | `duration?: number` | 动画时长（毫秒），默认 {@link DEFAULT_FLIGHT_DURATION_MS}。 |
| `easing` | `property` | `easing?: (t: number) => number` | 缓动函数；默认 cubic ease-in-out。 |
| `curve` | `property` | `curve?: number` | 飞行曲线参数（预留，MVP 不模拟弧高）。 |
| `padding` | `property` | `padding?: PaddingOptions` | 视口内边距。 |

### `FullscreenControlFactory` `interface`

增强型全屏控件接口。

```ts
interface FullscreenControlFactory extends IControl
```

源码定位: [`src/packages/preset-2d/src/controls/FullscreenControl.ts#L44`](../../src/packages/preset-2d/src/controls/FullscreenControl.ts#L44)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `toggle` | `method` | `toggle(): void` | 切换全屏状态：若当前非全屏则进入，反之退出。 |

### `FullscreenControlOptions` `interface`

FullscreenControl 工厂选项。

```ts
interface FullscreenControlOptions
```

源码定位: [`src/packages/preset-2d/src/controls/FullscreenControl.ts#L28`](../../src/packages/preset-2d/src/controls/FullscreenControl.ts#L28)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `container` | `property` | `readonly container?: 'map' \| 'page'` | 全屏目标：'map' 仅地图容器，'page' 整个页面。 默认 'map'。 |
| `position` | `property` | `readonly position?: ControlPosition` | 初始停靠角位置，默认 'top-right'。 |

### `GeolocateControlFactory` `interface`

增强型定位控件接口。

```ts
interface GeolocateControlFactory extends IControl
```

源码定位: [`src/packages/preset-2d/src/controls/GeolocateControl.ts#L65`](../../src/packages/preset-2d/src/controls/GeolocateControl.ts#L65)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `trigger` | `method` | `trigger(): boolean` | 手动触发一次定位；成功后飞到用户位置。 |
| `trackUserLocation` | `method` | `trackUserLocation(track: boolean): void` | 切换持续跟踪模式。 |

### `GeolocateControlOptions` `interface`

GeolocateControl 工厂选项。

```ts
interface GeolocateControlOptions
```

源码定位: [`src/packages/preset-2d/src/controls/GeolocateControl.ts#L43`](../../src/packages/preset-2d/src/controls/GeolocateControl.ts#L43)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `enableHighAccuracy` | `property` | `readonly enableHighAccuracy?: boolean` | 是否请求高精度定位（GPS），默认 false。 |
| `timeoutMs` | `property` | `readonly timeoutMs?: number` | 定位超时（毫秒），默认 10000。 |
| `maximumAgeMs` | `property` | `readonly maximumAgeMs?: number` | 位置缓存最大年龄（毫秒），默认 0。 |
| `trackUserLocation` | `property` | `readonly trackUserLocation?: boolean` | 是否启用持续跟踪模式，默认 false。 |
| `position` | `property` | `readonly position?: ControlPosition` | 初始停靠角位置，默认 'top-right'。 |

### `IControl` `interface`

UI 控件接口：与 MapLibre IControl 对齐的 MVP 子集。

```ts
interface IControl
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L520`](../../src/packages/preset-2d/src/map-2d.ts#L520)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `onAdd` | `method` | `onAdd(map: Map2D): HTMLElement` | 控件添加到地图时调用，返回根 DOM 元素。 |
| `onRemove` | `method` | `onRemove(map: Map2D): void` | 控件从地图移除时调用，负责解绑事件与清理。 |
| `getDefaultPosition` | `method` | `getDefaultPosition(): ControlPosition` | 默认建议停靠位置。 |

### `L0Handle` `interface`

L0 基础层句柄：数学/类型/基础设施模块引用（无有状态资源）。

```ts
interface L0Handle
```

源码定位: [`src/packages/preset-2d/src/init.ts#L70`](../../src/packages/preset-2d/src/init.ts#L70)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `ready` | `property` | `readonly ready: true` | L0 已就绪标记。 |

### `L1Handle` `interface`

L1 GPU 层句柄：Device、BufferPool、TextureManager 等。

```ts
interface L1Handle
```

源码定位: [`src/packages/preset-2d/src/init.ts#L78`](../../src/packages/preset-2d/src/init.ts#L78)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `device` | `property` | `readonly device: GPUDevice` | 底层 GPUDevice 引用（不可直接使用，仅调试用途）。 |
| `destroy` | `method` | `destroy(): void` | 释放 L1 全部 GPU 资源。 |

### `L2Handle` `interface`

L2 渲染层句柄：ShaderAssembler、PipelineCache、RenderGraph 等。

```ts
interface L2Handle
```

源码定位: [`src/packages/preset-2d/src/init.ts#L89`](../../src/packages/preset-2d/src/init.ts#L89)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `ready` | `property` | `readonly ready: boolean` | 是否已就绪（Pipeline 缓存预热完成后为 true）。 |
| `destroy` | `method` | `destroy(): void` | 释放 L2 渲染资源。 |

### `L3Handle` `interface`

L3 调度层句柄：FrameScheduler、TileScheduler、WorkerPool 等。

```ts
interface L3Handle
```

源码定位: [`src/packages/preset-2d/src/init.ts#L100`](../../src/packages/preset-2d/src/init.ts#L100)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `start` | `method` | `start(): void` | 启动帧循环。 |
| `stop` | `method` | `stop(): void` | 停止帧循环。 |
| `destroy` | `method` | `destroy(): void` | 释放 L3 资源（终止 Worker 等）。 |

### `L4Handle` `interface`

L4 场景层句柄：SceneGraph、LayerManager、SourceManager 等。

```ts
interface L4Handle
```

源码定位: [`src/packages/preset-2d/src/init.ts#L114`](../../src/packages/preset-2d/src/init.ts#L114)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `destroy` | `method` | `destroy(): void` | 释放 L4 场景资源。 |

### `L5Handle` `interface`

L5 扩展层句柄：ExtensionRegistry、Lifecycle。

```ts
interface L5Handle
```

源码定位: [`src/packages/preset-2d/src/init.ts#L122`](../../src/packages/preset-2d/src/init.ts#L122)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `destroy` | `method` | `destroy(): void` | 释放 L5 扩展资源。 |

### `LayerSpec` `interface`

简化图层规格：声明式描述数据来源与样式字段。

```ts
interface LayerSpec
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L399`](../../src/packages/preset-2d/src/map-2d.ts#L399)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 图层唯一 id。 |
| `type` | `property` | `readonly type: string` | 图层类型（raster / fill / line / symbol / background / custom 等）。 |
| `source` | `property` | `readonly source?: string \| SourceSpec` | 数据源 id 或内联 SourceSpec。 |
| `'source-layer'` | `property` | `readonly 'source-layer'?: string` | 矢量切片 source-layer 名称。 |
| `minzoom` | `property` | `readonly minzoom?: number` | 最小可见缩放级别。 |
| `maxzoom` | `property` | `readonly maxzoom?: number` | 最大可见缩放级别。 |
| `filter` | `property` | `readonly filter?: FilterExpression` | 过滤器表达式（MapLibre 风格数组）。 |
| `layout` | `property` | `readonly layout?: Record<string, unknown>` | layout 属性键值。 |
| `paint` | `property` | `readonly paint?: Record<string, unknown>` | paint 属性键值。 |
| `beforeId` | `property` | `readonly beforeId?: string` | 插入到指定图层 id 之前。 |

### `Map2DOptions` `interface`

Map2D 构造函数选项。

```ts
interface Map2DOptions
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L461`](../../src/packages/preset-2d/src/map-2d.ts#L461)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `container` | `property` | `container: string \| HTMLElement` | 容器：CSS 选择器或 HTMLElement。 |
| `center` | `property` | `center?: [number, number]` | 初始中心 [lng,lat]（度）。 |
| `zoom` | `property` | `zoom?: number` | 初始缩放级别。 |
| `minZoom` | `property` | `minZoom?: number` | 最小缩放级别。 |
| `maxZoom` | `property` | `maxZoom?: number` | 最大缩放级别。 |
| `bounds` | `property` | `bounds?: BBox2D` | 初始显示范围（与 center/zoom 二选一时优先生效）。 |
| `style` | `property` | `style?: string \| StyleSpec` | 样式 URL 或内联 StyleSpec。 |
| `projection` | `property` | `projection?: string` | 投影名（MVP 仅占位）。 |
| `interactive` | `property` | `interactive?: boolean` | 是否可交互（MVP 仅占位）。 |
| `scrollZoom` | `property` | `scrollZoom?: boolean` | 滚轮缩放（占位）。 |
| `boxZoom` | `property` | `boxZoom?: boolean` | 框选缩放（占位）。 |
| `dragRotate` | `property` | `dragRotate?: boolean` | 拖拽旋转（占位）。 |
| `dragPan` | `property` | `dragPan?: boolean` | 拖拽平移（占位）。 |
| `keyboard` | `property` | `keyboard?: boolean` | 键盘导航（占位）。 |
| `doubleClickZoom` | `property` | `doubleClickZoom?: boolean` | 双击缩放（占位）。 |
| `touchZoomRotate` | `property` | `touchZoomRotate?: boolean` | 触摸缩放旋转（占位）。 |
| `cooperativeGestures` | `property` | `cooperativeGestures?: boolean` | 协作手势（占位）。 |
| `antialias` | `property` | `antialias?: boolean` | 抗锯齿（占位）。 |
| `maxPixelRatio` | `property` | `maxPixelRatio?: number` | 最大 devicePixelRatio 上限。 |
| `preserveDrawingBuffer` | `property` | `preserveDrawingBuffer?: boolean` | 保留绘制缓冲（占位）。 |
| `requestRenderMode` | `property` | `requestRenderMode?: boolean` | 请求渲染模式（占位）。 |
| `hash` | `property` | `hash?: boolean \| string` | URL hash 同步。 |
| `locale` | `property` | `locale?: Record<string, string>` | 国际化字符串表。 |
| `accessibleTitle` | `property` | `accessibleTitle?: string` | Canvas 无障碍标题。 |

### `MapEvent` `interface`

基础地图事件：携带事件类型与目标地图实例。

```ts
interface MapEvent
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L364`](../../src/packages/preset-2d/src/map-2d.ts#L364)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: MapEventType` | 事件类型字面量。 |
| `target` | `property` | `readonly target: Map2D` | 事件目标（当前为 Map2D）。 |
| `error` | `property` | `readonly error?: GeoForgeError` | error 事件携带的结构化错误，ready 拒绝时传递同一实例。 |
| `sourceId` | `property` | `readonly sourceId?: string` | 数据或错误所属的源 ID。 |

### `MapMouseEvent` `interface`

指针类地图事件：包含地理坐标与屏幕坐标。

```ts
interface MapMouseEvent extends MapEvent
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L378`](../../src/packages/preset-2d/src/map-2d.ts#L378)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `lngLat` | `property` | `readonly lngLat: [number, number]` | 事件对应的经纬度（度）。 |
| `point` | `property` | `readonly point: [number, number]` | 相对地图容器的 CSS 像素坐标。 |
| `features` | `property` | `readonly features?: PickResult[]` | 对当前图层的命中结果，保留多点要素实际命中的子点。 |
| `originalEvent` | `property` | `readonly originalEvent: MouseEvent \| WheelEvent` | 底层 DOM 指针事件（滚轮为 WheelEvent）。 |
| `preventDefault` | `method` | `preventDefault(): void` | 阻止默认浏览器行为（委托给 originalEvent）。 |

### `NavigationControlFactory` `interface`

增强型导航控件接口：IControl + 便捷方法。

```ts
interface NavigationControlFactory extends IControl
```

源码定位: [`src/packages/preset-2d/src/controls/NavigationControl.ts#L47`](../../src/packages/preset-2d/src/controls/NavigationControl.ts#L47)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `enable` | `method` | `enable(): void` | 启用控件交互（按钮可点击）。 |
| `disable` | `method` | `disable(): void` | 禁用控件交互（按钮不可点击、视觉半透明）。 |
| `setPosition` | `method` | `setPosition(position: ControlPosition): void` | 运行时更改停靠位置（需在已挂载后调用）。 |
| `onAdd` | `method` | `onAdd(map: Map2D): HTMLElement` | 控件挂载回调，由 Map2D.addControl 调用。 |
| `onRemove` | `method` | `onRemove(map: Map2D): void` | 控件卸载回调，由 Map2D.removeControl 调用。 |

### `NavigationControlOptions` `interface`

NavigationControl 工厂选项。

```ts
interface NavigationControlOptions
```

源码定位: [`src/packages/preset-2d/src/controls/NavigationControl.ts#L31`](../../src/packages/preset-2d/src/controls/NavigationControl.ts#L31)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `showCompass` | `property` | `readonly showCompass?: boolean` | 是否显示指北 Compass 按钮，默认 true。 |
| `showZoom` | `property` | `readonly showZoom?: boolean` | 是否显示缩放 +/- 按钮，默认 true。 |
| `position` | `property` | `readonly position?: ControlPosition` | 初始停靠角位置，默认 'top-right'。 |

### `PaddingOptions` `interface`

地图视口内边距（像素），用于 fitBounds / flyTo 等留空区域。

```ts
interface PaddingOptions
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L273`](../../src/packages/preset-2d/src/map-2d.ts#L273)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `top` | `property` | `top?: number` | 上内边距，默认 0，范围 [0, +∞)。 |
| `bottom` | `property` | `bottom?: number` | 下内边距，默认 0，范围 [0, +∞)。 |
| `left` | `property` | `left?: number` | 左内边距，默认 0，范围 [0, +∞)。 |
| `right` | `property` | `right?: number` | 右内边距，默认 0，范围 [0, +∞)。 |

### `ScaleControlFactory` `interface`

增强型比例尺控件接口。

```ts
interface ScaleControlFactory extends IControl
```

源码定位: [`src/packages/preset-2d/src/controls/ScaleControl.ts#L69`](../../src/packages/preset-2d/src/controls/ScaleControl.ts#L69)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `enable` | `method` | `enable(): void` | 启用控件显示。 |
| `disable` | `method` | `disable(): void` | 禁用控件（隐藏）。 |
| `setUnit` | `method` | `setUnit(unit: ScaleUnit): void` | 切换度量单位（metric / imperial / nautical）。 |

### `ScaleControlOptions` `interface`

ScaleControl 工厂选项。

```ts
interface ScaleControlOptions
```

源码定位: [`src/packages/preset-2d/src/controls/ScaleControl.ts#L53`](../../src/packages/preset-2d/src/controls/ScaleControl.ts#L53)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `maxWidth` | `property` | `readonly maxWidth?: number` | 比例尺条最大宽度（CSS 像素），默认 100。 |
| `unit` | `property` | `readonly unit?: ScaleUnit` | 初始度量单位，默认 'metric'。 |
| `position` | `property` | `readonly position?: ControlPosition` | 初始停靠角位置，默认 'bottom-left'。 |

### `SourceSpec` `interface`

简化数据源规格。

```ts
interface SourceSpec
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L425`](../../src/packages/preset-2d/src/map-2d.ts#L425)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: string` | 数据源类型。 |
| `url` | `property` | `readonly url?: string` | TileJSON 或 manifest URL。 |
| `tiles` | `property` | `readonly tiles?: string[]` | 瓦片 URL 模板列表。 |
| `scheme` | `property` | `readonly scheme?: 'geographic' \| 'webmercator'` | Projection of raster tiles, default Web Mercator. |
| `tmsFlipY` | `property` | `readonly tmsFlipY?: boolean` | Reverse XYZ rows when requesting a TMS directory. |
| `maximumScreenSpaceError` | `property` | `readonly maximumScreenSpaceError?: number` | Screen-space error threshold in CSS pixels for a 3D Tiles source. |
| `data` | `property` | `readonly data?: unknown` | 内联 GeoJSON 或任意负载。 |
| `tileSize` | `property` | `readonly tileSize?: number` | 栅格瓦片尺寸（像素），默认 512/256 依规范。 |
| `minzoom` | `property` | `readonly minzoom?: number` | 最小缩放级别。 |
| `maxzoom` | `property` | `readonly maxzoom?: number` | 最大缩放级别。 |
| `rootLevel` | `property` | `readonly rootLevel?: number` | 可选的全球基础根瓦片层级（整数，范围 [0, maxzoom]）。 用于在冷启动时优先加载低分辨率全球根层（如 NaturalEarthII z=0 两张瓦片）， 首帧出图后再在后台按视口渐进细化到更高层级。 |
| `attribution` | `property` | `readonly attribution?: string` | 归属/版权显示字符串。 |

### `ControlPosition` `type`

控件停靠角位置。

```ts
type ControlPosition = 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left'
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L515`](../../src/packages/preset-2d/src/map-2d.ts#L515)

### `MapEventType` `type`

地图事件名联合（对标 MapLibre 常用子集）。

```ts
type MapEventType = | 'click' | 'dblclick' | 'contextmenu' | 'mousedown' | 'mouseup' | 'mousemove' | 'mouseenter' | 'mouseleave' | 'touchstart' | 'touchend' | 'touchmove' | 'wheel' | 'movestart' | 'move' | 'moveend' | 'zoomstart' | 'zoom' | 'zoomend' | 'rotatestart' | 'rotate' |…
```

源码定位: [`src/packages/preset-2d/src/map-2d.ts#L321`](../../src/packages/preset-2d/src/map-2d.ts#L321)

### `ScaleUnit` `type`

比例尺支持的度量单位。

```ts
type ScaleUnit = 'metric' | 'imperial' | 'nautical'
```

源码定位: [`src/packages/preset-2d/src/controls/ScaleControl.ts#L46`](../../src/packages/preset-2d/src/controls/ScaleControl.ts#L46)

---

## `@gis-forge/preset-25d`

- **架构层**: `L6`（分组 `L6`）
- **入口文件**: [`src/packages/preset-25d/src/index.ts`](../../src/packages/preset-25d/src/index.ts)
- **职责**: 2.5D 透视倾斜与光照阴影建筑白模地图预设（Map25D）

### `Map25D` `class`

Map25D：在 {@link Map2D} 上增加俯仰、方位角与光照控制。

投影矩阵由 {@link Camera25D}（camera-25d 包）生成：
- 使用 `perspectiveReversedZ` 透视投影
- 视图矩阵由 `lookAt(eye, target, up)` 构建，支持 bearing/pitch
- 输出 vpMatrix 经过坐标适配，可直接用于相机相对顶点

```ts
class Map25D extends Map2D
```

源码定位: [`src/packages/preset-25d/src/map-25d.ts#L256`](../../src/packages/preset-25d/src/map-25d.ts#L256)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(options: Map25DOptions)` |  |
| `project` | `method` | `project(lngLat: [number, number]): [number, number]` | 以当前透视视图投影地表，包括第一帧之前或两次渲染之间的视图修改。 |
| `unproject` | `method` | `unproject(point: [number, number]): [number, number]` | 反投影屏幕坐标，保留历史元组接口在天空方向返回中心的约定。 |
| `removeLayer` | `method` | `removeLayer(id: string): this` | 移除图层。 |
| `remove` | `method` | `remove(): void` | 销毁地图实例与 DOM 引用。 |
| `getBounds` | `method` | `getBounds(): BBox2D` | 获取当前透视视锥覆盖的墨卡托地表范围，日期线附近使用连续经度。 |
| `camera` | `getter` | `get camera(): Map2D['camera']` | 同步暴露当前地形约束后的实际俯仰角。 |
| `getPitch` | `method` | `getPitch(): number` | 返回当前俯仰角（度）。 |
| `setPitch` | `method` | `setPitch(pitch: number, options?: AnimationOptions): this` | 设置俯仰角（度），可选动画。 |
| `getBearing` | `method` | `getBearing(): number` | 返回当前方位角（度），范围 [0, 360)。 |
| `setBearing` | `method` | `setBearing(bearing: number, options?: AnimationOptions): this` | 设置方位角（度），可选动画。 |
| `rotateTo` | `method` | `rotateTo(bearing: number, options?: AnimationOptions): this` | 旋转到指定方位角（度）。 语义与 setBearing 相同，仅命名对标 MapLibre。 |
| `resetNorth` | `method` | `resetNorth(options?: AnimationOptions): this` | 将方位角重置为 0°（正北）。 |
| `resetNorthPitch` | `method` | `resetNorthPitch(options?: AnimationOptions): this` | 重置方位角为 0° 且俯仰为 0°。 |
| `snapToNorth` | `method` | `snapToNorth(options?: AnimationOptions): this` | 快速指北（与 resetNorth 相同，保留别名以兼容文档）。 |
| `setLight` | `method` | `setLight(light: LightSpec): this` | 设置全局光照（合并到当前样式光照）。 |
| `getLight` | `method` | `getLight(): LightSpec` | 返回当前光照参数的浅拷贝。 |

**示例**:

```ts
const map = new Map25D({ container: '#map', pitch: 45, bearing: 20, maxPitch: 60 });
```

### `clampPitchDeg` `function`

将俯仰角限制在 [0, maxPitchDeg]（度）。

```ts
function clampPitchDeg(pitchDeg: number, maxPitchDeg: number): number
```

源码定位: [`src/packages/preset-25d/src/map-25d.ts#L162`](../../src/packages/preset-25d/src/map-25d.ts#L162)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `pitchDeg` | `number` | 必填 | 俯仰角（度） |
| `maxPitchDeg` | `number` | 必填 | 上限（度） |

**返回值**: `number` — 钳制后的俯仰角（度）

**示例**:

```ts
clampPitchDeg(100, 85); // 85
```

### `mergeLight` `function`

合并两个 LightSpec，后者覆盖前者。

```ts
function mergeLight(base: LightSpec, patch: Partial<LightSpec> | undefined): LightSpec
```

源码定位: [`src/packages/preset-25d/src/map-25d.ts#L187`](../../src/packages/preset-25d/src/map-25d.ts#L187)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `base` | `LightSpec` | 必填 | 基础光照 |
| `patch` | `Partial<LightSpec> \| undefined` | 必填 | 覆盖项 |

**返回值**: `LightSpec` — 合并后的新对象

**示例**:

```ts
mergeLight(DEFAULT_LIGHT, { intensity: 0.8 });
```

### `normalizeBearingDeg` `function`

将角度归一化到 [0, 360) 度区间。

```ts
function normalizeBearingDeg(deg: number): number
```

源码定位: [`src/packages/preset-25d/src/map-25d.ts#L139`](../../src/packages/preset-25d/src/map-25d.ts#L139)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `deg` | `number` | 必填 | 方位角（度），可为任意有限值 |

**返回值**: `number` — 归一化后的角度（度）

**示例**:

```ts
normalizeBearingDeg(370); // 10
```

### `Map25DOptions` `interface`

Map25D 构造选项：在 {@link Map2DOptions} 基础上增加 2.5D 参数。

```ts
interface Map25DOptions extends Map2DOptions
```

源码定位: [`src/packages/preset-25d/src/map-25d.ts#L110`](../../src/packages/preset-25d/src/map-25d.ts#L110)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `pitch` | `property` | `readonly pitch?: number` | 初始俯仰角（度）。 范围 [0, maxPitch]；默认 0（正俯视）。 |
| `bearing` | `property` | `readonly bearing?: number` | 初始方位角（度）。 范围 [0, 360)；0 表示正北，顺时针为正。 |
| `maxPitch` | `property` | `readonly maxPitch?: number` | 允许的最大俯仰角（度）。 默认 85。 |

### `LightSpec` `interface` re-exported from `@gis-forge/core`

全局光照参数。
控制 fill-extrusion（3D 建筑）和 hillshade（山影）图层的光照效果。
定义一个方向光源的锚定模式、颜色、强度和位置。

```ts
interface LightSpec
```

源码定位: [`src/packages/core/src/types/style-spec.ts#L444`](../../src/packages/core/src/types/style-spec.ts#L444)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `anchor` | `property` | `readonly anchor?: 'map' \| 'viewport'` | 光源锚定模式。 - `'map'`: 光源相对于地图固定，旋转地图时光照方向随之变化 - `'viewport'`: 光源相对于视口固定，旋转地图时光照方向不变 可选，默认 `'viewport'`。 |
| `color` | `property` | `readonly color?: string` | 光源颜色。 CSS 颜色字符串（如 `'#ffffff'`、`'rgb(255,255,255)'`、`'white'`）。 可选，默认 `'#ffffff'`（纯白光）。 |
| `intensity` | `property` | `readonly intensity?: number` | 光源强度。 范围 [0.0, 1.0]。 0.0 = 无光照（纯环境光），1.0 = 最大强度。 可选，默认 0.5。 |
| `position` | `property` | `readonly position?: [number, number, number]` | 光源位置 [radialCoordinate, azimuthalAngle, polarAngle]。 - radialCoordinate: 径向距离，范围 [1.0, +∞)，默认 1.15 - azimuthalAngle: 方位角，单位度（°），范围 [0, 360)，0 = 正北，顺时针，默认 210 - polarAngle: 极角/仰角，单位度（°），范围 [0, 90]，0 = 正上方，90 = 地平线，默认 30 可选，默认 [1.15, 210, 30]。 |

**示例**:

```ts
const light: LightSpec = {
  anchor: 'viewport',
  color: '#ffffff',
  intensity: 0.5,
  position: [1.15, 210, 30],
};
```

---

## `@gis-forge/preset-3d`

- **架构层**: `L6`（分组 `L6`）
- **入口文件**: [`src/packages/preset-3d/src/index.ts`](../../src/packages/preset-3d/src/index.ts)
- **职责**: WGS84 真实椭球数字地球、大气散射与后处理特效预设（Globe3D）

### `Globe3D` `class`

3D 数字地球宿主：DOM + WebGPU + 相机、影像瓦片、天空与大气。
生命周期：`constructor` → 异步 `_bootstrapAsync` → `ready()`；`remove()` 释放 GPU 与监听。

```ts
class Globe3D
```

源码定位: [`src/packages/preset-3d/src/globe-3d.ts#L212`](../../src/packages/preset-3d/src/globe-3d.ts#L212)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(options: Globe3DOptions)` | 创建 Globe3D 实例。 同步解析容器/创建 Canvas/初始化 Camera3D，异步启动 WebGPU。 |
| `camera` | `getter` | `get camera(): Camera3D` | 获取 Camera3D 控制器实例（逃生舱口）。 |
| `extensions` | `getter` | `get extensions(): ExtensionRegistry` | Register EP5 factories before or after ready. |
| `postprocessing` | `getter` | `get postprocessing(): PostProcessChain \| null` | Inspect or control EP5 after base initialization. |
| `performance` | `getter` | `get performance(): GlobePerformanceControls` | Actual budget limits, output scale and reversible adaptive controls. |
| `getEffectsStats` | `method` | `getEffectsStats(): GlobeEffectsStats` | Query current registered effect owners and the last submitted frame. |
| `deviceStatus` | `getter` | `get deviceStatus(): DeviceRecoveryStatus` | Actual base-device readiness and retry reason. |
| `hasVisibleImagery` | `getter` | `get hasVisibleImagery(): boolean` | 检查地球最近一次地表绘制的纹理来源，父图视为有效影像。 |
| `retryDevice` | `method` | `retryDevice(): Promise<void>` | Retry exhausted device initialization/recovery without recreating CPU state. |
| `renderer` | `getter` | `get renderer(): GlobeRendererStats` | 获取渲染器统计信息。 |
| `currentViewMode` | `getter` | `get currentViewMode(): '2d' \| '25d' \| '3d'` | 获取当前视图模式。 |
| `ready` | `method` | `ready(): Promise<void>` | 等待 Globe3D 完成异步初始化（WebGPU 设备创建、管线编译）。 |
| `getCanvas` | `method` | `getCanvas(): HTMLCanvasElement` | 获取主绘制画布元素。 |
| `getContainer` | `method` | `getContainer(): HTMLElement` | 获取挂载容器元素。 |
| `resize` | `method` | `resize(): void` | 响应容器尺寸变化，重新计算 Canvas 大小和视口参数。 |
| `remove` | `method` | `remove(): void` | 销毁 Globe3D 实例，释放所有 GPU 资源和 DOM 元素。 调用后实例不可再使用。 |
| `getZoom` | `method` | `getZoom(): number` | 获取当前连续 zoom 级别。 zoom=0 为全球视图，每增加 1 级分辨率翻倍。 |
| `getBearing` | `method` | `getBearing(): number` | 获取当前方位角（度）。 |
| `getPitch` | `method` | `getPitch(): number` | 获取当前俯仰角（度）。 |
| `getCameraPosition` | `method` | `getCameraPosition(): { lon: number; lat: number; alt: number; bearing: number; pitch: number; roll: number; }` | 获取完整相机位置和姿态。 |
| `setCameraPosition` | `method` | `setCameraPosition(pos: { lon?: number; lat?: number; alt?: number; bearing?: number; pitch?: number; roll?: number; }): void` | 设置相机位置和姿态。 所有参数以度/米为单位，bearing/pitch/roll 为度。 |
| `flyTo` | `method` | `flyTo(options: { center?: [number, number]; altitude?: number; zoom?: number; bearing?: number; pitch?: number; duration?: number; }): void` | 飞行到指定位置/姿态，沿大圆弧平滑过渡。 |
| `lookAt` | `method` | `lookAt(target: [number, number, number], offset?: { bearing?: number; pitch?: number; range?: number }): void` | 将相机朝向指定目标点，可选偏移。 |
| `flyToBounds` | `method` | `flyToBounds(bounds: BBox2D, options?: { padding?: number; duration?: number }): void` | 飞行到适配指定地理范围的视角。 |
| `addImageryLayer` | `method` | `addImageryLayer(options: { url: string; type?: string; alpha?: number; id?: string; scheme?: 'webmercator' \| 'geographic'; maximumLevel?: number; tmsFlipY?: boolean; }): string` | 添加影像底图图层。 |
| `removeImageryLayer` | `method` | `removeImageryLayer(id: string): void` | 移除影像底图图层。 |
| `add3DTileset` | `method` | `add3DTileset(options: { url: string; maximumScreenSpaceError?: number; show?: boolean; id?: string; }): string` | 添加 3D Tiles 数据集。 |
| `remove3DTileset` | `method` | `remove3DTileset(id: string): void` | 移除 3D Tiles 数据集。 |
| `addGeoJSON` | `method` | `addGeoJSON(data: unknown, options?: { id?: string; [key: string]: unknown }): string` | 添加 GeoJSON 数据图层。 |
| `removeGeoJSON` | `method` | `removeGeoJSON(id: string): void` | 移除 GeoJSON 图层。 |
| `addEntity` | `method` | `addEntity(entity: EntitySpec): string` | 添加 WGS84 点实体。渲染循环在下一可用帧显示，不改变场景的时间抗锯齿历史。 |
| `removeEntity` | `method` | `removeEntity(id: string): void` | 移除点实体并释放 ID。未知 ID 抛出与影像图层一致的 CONFIG_NOT_FOUND。 |
| `queryRenderedFeatures` | `method` | `async queryRenderedFeatures(point?: [number, number], options?: { layers?: string[] }): Promise<Feature[]>` | 查询屏幕坐标处已渲染的要素（异步，需要 GPU readback）。 |
| `setTerrainExaggeration` | `method` | `setTerrainExaggeration(value: number): void` | 设置地形高程夸大系数。 |
| `getTerrainHeight` | `method` | `async getTerrainHeight(lon: number, lat: number): Promise<number>` | 查询指定经纬度处的地形高程（异步）。 |
| `setAtmosphereEnabled` | `method` | `setAtmosphereEnabled(enabled: boolean): void` | 启用/禁用大气层渲染。 |
| `setPolarCapsEnabled` | `method` | `setPolarCapsEnabled(enabled: boolean): void` | 启用/禁用极地冰盖（Polar Cap）渲染。 关闭后 ±85.05°→±90° 区域不渲染冰盖纹理，恢复为深色空白（或 fallback 瓦片拉伸）。 |
| `setDemoScene` | `method` | `setDemoScene(enabled: boolean): void` | Enable or disable the deterministic ENU building sample used by effects scenes. |
| `setEffects` | `method` | `setEffects(update: GlobeEffectsUpdate): void` | Apply a validated partial effects target without rebuilding the engine. |
| `getEffects` | `method` | `getEffects(): GlobeEffectsOptions` | Return a deeply independent effects target snapshot. |
| `setShadowsEnabled` | `method` | `setShadowsEnabled(enabled: boolean): void` | 启用/禁用阴影。 |
| `setSkyboxEnabled` | `method` | `setSkyboxEnabled(enabled: boolean): void` | 启用/禁用天空盒渲染。 |
| `setFogEnabled` | `method` | `setFogEnabled(enabled: boolean): void` | 启用/禁用雾效。 |
| `setDateTime` | `method` | `setDateTime(date: Date): void` | 设置仿真日期时间（影响太阳位置和阴影方向）。 |
| `getDateTime` | `method` | `getDateTime(): Date` | 获取当前仿真日期时间。 |
| `setClockMultiplier` | `method` | `setClockMultiplier(multiplier: number): void` | 设置时钟倍速（加速/减速仿真时间流逝）。 |
| `getClockMultiplier` | `method` | `getClockMultiplier(): number` | Read the actual simulation rate; zero means paused. |
| `cartographicToScreen` | `method` | `cartographicToScreen(lon: number, lat: number, alt?: number): [number, number] \| null` | 地理坐标 → 屏幕像素坐标。 如果点不在视口内（被地球遮挡或裁剪），返回 null。 |
| `screenToCartographic` | `method` | `screenToCartographic(x: number, y: number): [number, number, number] \| null` | 屏幕像素坐标 → 地理坐标。 通过 ray-ellipsoid intersection 求交。 |
| `pickGlobe` | `method` | `async pickGlobe(screenX: number, screenY: number): Promise<[number, number, number] \| null>` | 异步拾取最后绘制帧的真实几何位置，返回经纬度与高程。 使用像素中心的反向深度，包括地球网格的实际曲面逼近误差。 同步球面交互仍使用 screenToCartographic，不等待 GPU。 |
| `morphTo2D` | `method` | `morphTo2D(options?: { duration?: number }): void` | 从当前视图过渡到 2D 模式。 |
| `morphTo25D` | `method` | `morphTo25D(options?: { duration?: number }): void` | 从当前视图过渡到 2.5D 模式。 |
| `morphTo3D` | `method` | `morphTo3D(options?: { duration?: number }): void` | 从当前视图过渡到 3D 球体模式。 |
| `on` | `method` | `on<T extends string>(type: T, callback: (e: GlobeEventPayload<T>) => void): void` | 注册事件监听器。 |
| `off` | `method` | `off<T extends string>(type: T, callback: (e: GlobeEventPayload<T>) => void): void` | 移除事件监听器。 |

### `UnifiedEffects` `class` `@internal`

Render MapFull's current world through the real Globe sky, deferred lighting,
atmosphere, shadows and EP5 transforms. There is no independent frame loop.

```ts
class UnifiedEffects
```

源码定位: [`src/packages/preset-3d/src/unified-effects.ts#L73`](../../src/packages/preset-3d/src/unified-effects.ts#L73)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(options: UnifiedEffectsOptions)` | Validate the entire initial target before allocating GPU resources. |
| `ready` | `getter` | `get ready(): boolean` | Base graph readiness. Optional assets have separate status. |
| `active` | `getter` | `get active(): boolean` | Whether the WGS84 endpoint should use this presenter for the current target. |
| `demoEnabled` | `getter` | `get demoEnabled(): boolean` | Current demo visibility target, including while the panel is closed. |
| `needsFrame` | `getter` | `get needsFrame(): boolean` | Frame demand for time, temporal sampling and asynchronous setup. |
| `warmup` | `method` | `async warmup(): Promise<void>` | Warm the common graph once. A failed attempt returns all its leases and may be retried. Optional assets never block the first world frame. |
| `jitter` | `method` | `jitter(index: number, viewport: Viewport): Float64Array` | Obtain the physical-pixel sample before encoding the world. Both UnifiedOrbit and the source VP must use this same borrowed pair, in pixels right/down. |
| `render` | `method` | `render(camera: CameraState, orbit: UnifiedOrbit, viewport: Viewport, index: number, dt: number, color: TextureHandle, depth: TextureHandle): Promise<void>` | Submit the current world through the Globe graph on the same device queue. The caller retains the input handles through completion and owns presentation when this endpoint is inactive. |
| `suspend` | `method` | `suspend(): void` | Release the temporal channels on leaving WGS84. Keep compiled shaders, texture assets, choices and the UTC clock so returning does not create a new scene. |
| `invalidateHistory` | `method` | `invalidateHistory(reason: GlobeHistoryInvalidation = 'camera-cut'): void` | Mark a discontinuous camera or layer-content change. |
| `getEffects` | `method` | `getEffects(): GlobeEffectsOptions` | Read an independent, immutable target snapshot. |
| `setEffects` | `method` | `setEffects(patch: GlobeEffectsUpdate): void` | Apply a validated atomic change without replacing the scene. |
| `setDemoScene` | `method` | `setDemoScene(enabled: boolean): void` | Control the local sample while retaining the world underneath. |
| `setAtmosphereEnabled` | `method` | `setAtmosphereEnabled(enabled: boolean): void` | Set the physical scattering target and permit explicit retry. |
| `setSkyboxEnabled` | `method` | `setSkyboxEnabled(enabled: boolean): void` | Set celestial background visibility without changing individual body switches. |
| `setShadowsEnabled` | `method` | `setShadowsEnabled(enabled: boolean): void` | Set the shadow group, preserving its individual targets. |
| `setFogEnabled` | `method` | `setFogEnabled(enabled: boolean): void` | Control the extra participating medium. |
| `getDateTime` | `method` | `getDateTime(): Date` | Read the current UTC instant. |
| `setDateTime` | `method` | `setDateTime(date: Date): void` | Set the UTC epoch for lighting, shadows and weather. |
| `getClockMultiplier` | `method` | `getClockMultiplier(): number` | Read the current simulation rate. |
| `setClockMultiplier` | `method` | `setClockMultiplier(multiplier: number): void` | Change continuous playback without resetting spatial history. |
| `getEffectsStats` | `method` | `getEffectsStats(): GlobeEffectsStats` | Read live owner states and actual submitted measurements. |
| `destroy` | `method` | `destroy(): void` | Cancel pending work and return all owned handles. The map retains its device, canvas and services. |

**示例**:

```ts
const effects = new UnifiedEffects(options); await effects.warmup()
```

### `computeLogDepthBufFC` `function` `@deprecated`

WebGPU NDC \(z \in [0,1]\) 下对数深度系数：`logDepthBufFC = 1 / log2(farZ + 1)`。
仅保留旧调用的数学结果；当前 Globe 不上传或使用该系数。

> **已废弃**: 使用有限反向投影矩阵，场景不再额外变换深度。

```ts
function computeLogDepthBufFC(farZ: number): number
```

源码定位: [`src/packages/preset-3d/src/globe-utils.ts#L129`](../../src/packages/preset-3d/src/globe-utils.ts#L129)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `farZ` | `number` | 必填 | 远裁剪面（米），须 > 0 |

**返回值**: `number` — 旧版对数深度系数

### `LOG_DEPTH_WGSL` `const` `@deprecated`

Compatibility hook for consumers that previously appended applyLogDepth.
The input already contains reversed projected depth; preserve homogeneous clipping exactly.

> **已废弃**: Use the finite Reversed-Z VP output directly; no logarithmic transform is applied.

```ts
const LOG_DEPTH_WGSL: "\nfn applyLogDepth(clipPos: vec4<f32>, logDepthBufFC: f32) -> vec4<f32> {\n return clipPos;\n}\n"
```

源码定位: [`src/packages/preset-3d/src/globe-shaders.ts#L13`](../../src/packages/preset-3d/src/globe-shaders.ts#L13)

### `EntitySpec` `interface` `@experimental`

WGS84 点实体。省略 point 使用蓝色白边默认样式，复杂实体仍会显式拒绝。

```ts
interface EntitySpec
```

源码定位: [`src/packages/preset-3d/src/globe-types.ts#L157`](../../src/packages/preset-3d/src/globe-types.ts#L157)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id?: string` | 非空业务唯一 ID，省略时由引擎生成。 |
| `position` | `property` | `readonly position: [number, number, number]` | [经度°，纬度°，椭球高米]。负高程按地表脚点判断遮挡，投影保留真实高度。 |
| `point` | `property` | `readonly point?: GlobePointStyle` | 显示阶段的屏幕圆点，受视锥和椭球遮挡，不测试地形或模型深度。 |
| `model` | `property` | `readonly model?: { readonly url: string; readonly scale?: number }` | 外部 glTF 模型，当前不支持。 |
| `billboard` | `property` | `readonly billboard?: { readonly image: string; readonly scale?: number }` | 纹理标牌，当前不支持。 |
| `label` | `property` | `readonly label?: { readonly text: string; readonly font?: string }` | 屏幕空间文字，当前不支持。 |

### `Globe3DOptions` `interface`

构造 {@link import ('./globe-3d.ts').Globe3D} 时的选项。
所有字段均为可选侧写默认值；`container` 为唯一必填。

```ts
interface Globe3DOptions
```

源码定位: [`src/packages/preset-3d/src/globe-types.ts#L40`](../../src/packages/preset-3d/src/globe-types.ts#L40)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `performanceBudget` | `property` | `readonly performanceBudget?: Partial<import('../../core/src/index.ts').PerformanceBudget>` | Independent CPU/GPU and command-count budgets; defaults to the runtime budget. |
| `adaptivePerformance` | `property` | `readonly adaptivePerformance?: boolean` | Enable actual adaptive rendering, default true; false keeps requested resolution and effects. |
| `container` | `property` | `readonly container: string \| HTMLElement` | 挂载目标：CSS 选择器字符串或已有 `HTMLElement`。 引擎在容器内创建铺满的 `HTMLCanvasElement`。 |
| `terrain` | `property` | `readonly terrain?: { readonly url: string; readonly scheme?: 'webmercator' \| 'geographic'; readonly format?: 'mapzen' \| 'mapbox' \| 'terrarium' \| 'quantized-mesh'; readonly exaggeration?: number; readonly tmsFlipY?: boolean; readonly maxZoom?: number; }` | 地形数据源（DEM）。当前稳定 Globe3D 路径不支持；显式提供会抛出 FEATURE_NOT_IMPLEMENTED。 |
| `imagery` | `property` | `readonly imagery?: { readonly url?: string; readonly type?: string; readonly scheme?: 'webmercator' \| 'geographic'; readonly subdomains?: string[]; readonly tmsFlipY?: boolean; readonly maximumLevel?: number; readonly alpha?: number; }` | 影像底图（XYZ/WMTS 类瓦片）。 |
| `effects` | `property` | `readonly effects?: import('../../core/src/types/globe-effects.ts').GlobeEffectsUpdate` | Initial partial effects target; explicit fields take precedence over legacy switches. |
| `atmosphere` | `property` | `readonly atmosphere?: boolean` | `false` 关闭大气 pass；默认 `true` |
| `shadows` | `property` | `readonly shadows?: boolean` | Enable object cascaded shadows and cloud/contact shadow consumers; default follows effects state. |
| `skybox` | `property` | `readonly skybox?: boolean` | `false` 不渲染天穹全屏背景；默认 `true` |
| `dateTime` | `property` | `readonly dateTime?: Date` | Initial UTC simulation time; defaults to construction time. The Date value is copied. |
| `clockMultiplier` | `property` | `readonly clockMultiplier?: number` | Initial nonnegative clock rate; defaults to 1. Zero pauses simulation. |
| `polarCaps` | `property` | `readonly polarCaps?: { readonly enabled?: boolean; readonly northTextureUrl?: string; readonly southTextureUrl?: string; }` | 极地冰盖（Polar Cap）配置。 开启后在 Web Mercator 无法覆盖的 ±85.05°→±90° 区域渲染冰盖球冠。 默认开启，使用程序化 Natural Earth 风格纹理。 |
| `fog` | `property` | `readonly fog?: boolean` | 雾效。默认关闭；启用后对有限场景深度应用指数空气透视。 |
| `baseColor` | `property` | `readonly baseColor?: [number, number, number, number]` | 无影像时的地球底色；当前自定义值尚不支持，显式提供会抛错 |
| `targetFrameRate` | `property` | `readonly targetFrameRate?: number` | 目标帧率限制。当前不支持；显式提供会抛出 FEATURE_NOT_IMPLEMENTED。 |
| `antialias` | `property` | `readonly antialias?: boolean` | MSAA。当前仅支持 `false` 或省略；`true` 会抛出 FEATURE_NOT_IMPLEMENTED。 |
| `maxPixelRatio` | `property` | `readonly maxPixelRatio?: number` | 画布 `devicePixelRatio` 上限，减轻 4K/5K 下像素填充压力 |
| `enableRotate` | `property` | `readonly enableRotate?: boolean` | 左键拖拽旋转；默认 `true` |
| `enableZoom` | `property` | `readonly enableZoom?: boolean` | 滚轮缩放；默认 `true` |
| `enableTilt` | `property` | `readonly enableTilt?: boolean` | 中键调节 bearing/pitch；默认 `true` |
| `minimumZoomDistance` | `property` | `readonly minimumZoomDistance?: number` | 相机可到达的最近离地距离（米） |
| `maximumZoomDistance` | `property` | `readonly maximumZoomDistance?: number` | 相机可到达的最远离地距离（米） |
| `center` | `property` | `readonly center?: [number, number]` | 初始注视点 [经度°, 纬度°] |
| `altitude` | `property` | `readonly altitude?: number` | 初始相机海拔（米） |
| `bearing` | `property` | `readonly bearing?: number` | 初始方位角（度），正北为 0 |
| `pitch` | `property` | `readonly pitch?: number` | 初始俯仰（度），俯视常为负 |
| `accessibleTitle` | `property` | `readonly accessibleTitle?: string` | 读屏软件用的 `canvas` `aria-label` |

### `GlobeImageryTileErrorEvent` `interface` `@experimental`

当前源的一次加载尝试失败，主动取消和已失效的请求不发布事件。

```ts
interface GlobeImageryTileErrorEvent extends GlobeImageryTileEvent
```

源码定位: [`src/packages/preset-3d/src/globe-types.ts#L31`](../../src/packages/preset-3d/src/globe-types.ts#L31)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `error` | `property` | `readonly error: GeoForgeError` | 包含瓦片键和重试次数的结构化错误。 |

### `GlobeImageryTileEvent` `interface` `@experimental`

影像成功上传并可用于绘制。继承的瓦片坐标按内部 XYZ 行号记录，TMS 只在请求 URL 翻转。

```ts
interface GlobeImageryTileEvent extends TileCoord
```

源码定位: [`src/packages/preset-3d/src/globe-types.ts#L20`](../../src/packages/preset-3d/src/globe-types.ts#L20)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `layerId` | `property` | `readonly layerId: string \| null` | 动态影像图层 ID。构造器直接配置的影像取 null。 |
| `generation` | `property` | `readonly generation: number` | 场景内单调递增的请求代次，切换数据源和清空缓存时更新。 |

### `GlobeRendererStats` `interface`

{@link import ('./globe-3d.ts').Globe3D.renderer}  getter 返回的快照。

```ts
interface GlobeRendererStats
```

源码定位: [`src/packages/preset-3d/src/globe-types.ts#L265`](../../src/packages/preset-3d/src/globe-types.ts#L265)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `tilesRendered` | `property` | `readonly tilesRendered: number` | 上一 pass 绘制过的瓦片 draw 次数（每瓦片 1） |
| `tilesCached` | `property` | `readonly tilesCached: number` | `tileCache` `Map` 当前 size |
| `tileCacheBytes` | `property` | `readonly tileCacheBytes: number` | 已就绪的影像瓦片纹理在显存中占用的估算字节数（RGBA8：width × height × 4） |
| `drawCalls` | `property` | `readonly drawCalls: number` | Actual draw commands, including EP5 and observed bundles; dispatches are separate. |
| `drawCallsComplete` | `property` | `readonly drawCallsComplete: boolean` | False if externally created opaque bundles prevent an exact count. |
| `effectDrawCalls` | `property` | `readonly effectDrawCalls: number` | Draw commands encoded by active EP5 nodes, including their intermediate passes. |
| `cpuEncodingTimeMs` | `property` | `readonly cpuEncodingTimeMs: number` | CPU encoding time for the successful graph submission, in milliseconds. |
| `gpuFrameTimeMs` | `property` | `readonly gpuFrameTimeMs: number \| null` | Measured native render/compute duration in milliseconds; null when unavailable. |
| `gpuTimingStatus` | `property` | `readonly gpuTimingStatus: import('../../core/src/types/render-stats.ts').GPUTimingStatus` | Explicit availability of the most recent frame's GPU sample. |
| `gpuTimingError` | `property` | `readonly gpuTimingError: string \| null` | Unavailability or readback failure reason. |
| `frameIndex` | `property` | `readonly frameIndex: number` | Index of the last submitted frame, -1 before first submission. |
| `passes` | `property` | `readonly passes: readonly import('../../core/src/types/render-stats.ts').RenderPassStats[]` | Independent per-node statistics, including all active EP5 subpasses. |
| `frameTimeMs` | `property` | `readonly frameTimeMs: number` | 上一帧 `_renderFrame`  wall time（毫秒） |

### `UnifiedEffectsOptions` `interface` `@internal`

Resources are borrowed from one MapFull generation.

```ts
interface UnifiedEffectsOptions
```

源码定位: [`src/packages/preset-3d/src/unified-effects.ts#L26`](../../src/packages/preset-3d/src/unified-effects.ts#L26)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `device` | `property` | `readonly device: GPUDevice` | Device which produced the world color and depth. |
| `services` | `property` | `readonly services: RenderResourceServices` | Map's L1 resource pools and L2 shader services. |
| `canvas` | `property` | `readonly canvas: HTMLCanvasElement` | Existing, already configured WebGPU surface. |
| `format` | `property` | `readonly format: GPUTextureFormat` | Swapchain format of that surface. |
| `requestRender` | `property` | `readonly requestRender: () => void` | Wake the map's existing frame scheduler after an async publication or user edit. |
| `onError` | `property` | `readonly onError: (error: GeoForgeError) => void` | Report optional asset, extension and clock failures to the map. |
| `effects` | `property` | `readonly effects?: GlobeEffectsUpdate` | Recursive Globe effects target. Omitted fields use the L4 defaults. |
| `dateTime` | `property` | `readonly dateTime?: Date` | UTC simulation date. Defaults to the current instant. |
| `clockMultiplier` | `property` | `readonly clockMultiplier?: number` | Nonnegative simulated seconds per real second, default one. Zero pauses simulation. |
| `demoScene` | `property` | `readonly demoScene?: boolean` | Add the deterministic local building sample. Defaults to false. |
| `adaptivePerformance` | `property` | `readonly adaptivePerformance?: boolean` | Apply reversible budget gates to supported passes. Defaults to true. |
| `performanceBudget` | `property` | `readonly performanceBudget?: Partial<PerformanceBudget>` | Optional per-metric overrides of the engine frame budget. |

### `CloudDensityProfileOptions` `interface` `@experimental` re-exported from `@gis-forge/core`

Vertical density polynomial copied from the reference cloud layer model.

```ts
interface CloudDensityProfileOptions
```

源码定位: [`src/packages/core/src/types/globe-effects.ts#L12`](../../src/packages/core/src/types/globe-effects.ts#L12)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `expTerm` | `property` | `readonly expTerm: number` | Exponential coefficient applied before the height-dependent exponential term. |
| `exponent` | `property` | `readonly exponent: number` | Exponential slope applied to normalized layer height. |
| `linearTerm` | `property` | `readonly linearTerm: number` | Linear coefficient applied to normalized layer height. |
| `constantTerm` | `property` | `readonly constantTerm: number` | Constant density offset for the layer. |

### `CloudLayerOptions` `interface` `@experimental` re-exported from `@gis-forge/core`

One density layer in the weather texture; arrays replace whole layers.

```ts
interface CloudLayerOptions
```

源码定位: [`src/packages/core/src/types/globe-effects.ts#L24`](../../src/packages/core/src/types/globe-effects.ts#L24)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | Unique, nonempty layer identifier. |
| `channel` | `property` | `readonly channel: 'r' \| 'g' \| 'b' \| 'a'` | Weather density channel; multiple layers may share one channel. |
| `altitude` | `property` | `readonly altitude: number` | Bottom altitude in metres, finite and nonnegative. |
| `height` | `property` | `readonly height: number` | Layer thickness in metres, finite and positive. |
| `densityScale` | `property` | `readonly densityScale: number` | Finite nonnegative multiplier of the reference layer medium density. |
| `coverageScale` | `property` | `readonly coverageScale: number` | Coverage multiplier in [0,1]. |
| `shapeAmount` | `property` | `readonly shapeAmount: number` | Fraction of the coarse shape texture that carves local weather density. |
| `shapeDetailAmount` | `property` | `readonly shapeDetailAmount: number` | Fraction of the detail texture that erodes the coarse cloud body. |
| `weatherExponent` | `property` | `readonly weatherExponent: number` | Exponent applied to the selected weather channel before coverage remap. |
| `shapeAlteringBias` | `property` | `readonly shapeAlteringBias: number` | Semicircle vertical reshaping bias; positive finite values round cloud tops. |
| `coverageFilterWidth` | `property` | `readonly coverageFilterWidth: number` | Weather-density transition width in [0,1]. |
| `densityProfile` | `property` | `readonly densityProfile: CloudDensityProfileOptions` | Height-density profile coefficients evaluated with normalized layer height. |

### `DeviceRecoveryStatus` `interface` re-exported from `@gis-forge/core`

Device/resource readiness, independent of optional effect readiness.

```ts
interface DeviceRecoveryStatus
```

源码定位: [`src/packages/core/src/types/device-recovery.ts#L2`](../../src/packages/core/src/types/device-recovery.ts#L2)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `state` | `property` | `readonly state: 'idle' \| 'initializing' \| 'ready' \| 'recovering' \| 'error' \| 'destroyed'` | idle before start; error after exhausted retries; destroyed after owner removal. |
| `generation` | `property` | `readonly generation: number` | Monotonic resource generation; zero before the first build. |
| `attempt` | `property` | `readonly attempt: number` | Build attempts in the current initialization/recovery cycle, starting at one. |
| `reason` | `property` | `readonly reason: string \| null` | Actual last failure; cleared only by a successful build. |

### `GlobeAtmosphereLUTDebugViews` `interface` `@experimental` re-exported from `@gis-forge/core`

Borrowed physical atmosphere LUTs for debug visualization; null means the resource is not ready or disabled.

```ts
interface GlobeAtmosphereLUTDebugViews
```

源码定位: [`src/packages/core/src/types/globe-effects-frame.ts#L9`](../../src/packages/core/src/types/globe-effects-frame.ts#L9)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `sampler` | `property` | `readonly sampler: GPUSampler` | Filtering sampler owned by the published physical atmosphere generation. |
| `textures` | `property` | `readonly textures: Readonly<Record<GlobeAtmosphereLUTDebugName, GPUTextureView>>` | Texture views keyed by the public debug texture names. |

### `GlobeEffectsAssetStats` `interface` `@experimental` re-exported from `@gis-forge/core`

Read-only built-in asset state; contains no GPU handles or image data.

```ts
interface GlobeEffectsAssetStats
```

源码定位: [`src/packages/core/src/types/globe-effects.ts#L160`](../../src/packages/core/src/types/globe-effects.ts#L160)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | Stable asset identity. |
| `status` | `property` | `readonly status: GlobeEffectsStatus` | Whether the asset is requested and usable. |
| `reason` | `property` | `readonly reason: string \| null` | Most recent failure or preparation explanation, null when ready. |
| `gpuMemoryBytes` | `property` | `readonly gpuMemoryBytes: number` | Owned live and retiring GPU bytes; excludes shared fallback resources. |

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

### `GlobeEffectsFrameInput` `interface` `@internal` re-exported from `@gis-forge/core`

CPU inputs supplied by the composition root before camera uniform upload.

```ts
interface GlobeEffectsFrameInput
```

源码定位: [`src/packages/core/src/types/globe-effects-frame.ts#L15`](../../src/packages/core/src/types/globe-effects-frame.ts#L15)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `deltaTimeSeconds` | `property` | `readonly deltaTimeSeconds: number` | Wall-clock frame interval, seconds, finite and nonnegative. |
| `simulationTimeMs` | `property` | `readonly simulationTimeMs: number` | UTC simulation timestamp in milliseconds; exactly the celestial epoch. |
| `clockMultiplier` | `property` | `readonly clockMultiplier: number` | Finite, nonnegative simulation rate; zero pauses. |
| `sceneVersion` | `property` | `readonly sceneVersion: number` | Revision of successfully published scene content, including asynchronous imagery. |
| `projectionMatrix` | `property` | `readonly projectionMatrix: Float64Array` | Actual unjittered finite reversed projection, column-major Float64[16]. |
| `inverseVPMatrix` | `property` | `readonly inverseVPMatrix: Float64Array` | Actual inverse unjittered relative-to-eye VP, column-major Float64[16]. |
| `nearPlane` | `property` | `readonly nearPlane: number` | Finite positive near distance in metres. |
| `farPlane` | `property` | `readonly farPlane: number` | Finite far distance in metres, greater than near. |
| `jitter` | `property` | `readonly jitter: ArrayLike<number>` | Projection offset in physical pixels, x right/y down; [0,0] without TAA. |
| `celestial` | `property` | `readonly celestial: Readonly<GlobeCelestialState>` | Evaluated celestial solution at this frame's epoch and camera origin. |

### `GlobeEffectsOptions` `interface` `@experimental` re-exported from `@gis-forge/core`

Normalized user target; all groups exist and all nested values are readonly.

```ts
interface GlobeEffectsOptions
```

源码定位: [`src/packages/core/src/types/globe-effects.ts#L46`](../../src/packages/core/src/types/globe-effects.ts#L46)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `enabled` | `property` | `readonly enabled: boolean` | Master switch; false retains the base globe and all child targets. Default true. |
| `quality` | `property` | `readonly quality: GlobeEffectsQuality` | User quality selection; automatic degradation never overwrites it. Default medium. |
| `atmosphere` | `property` | `readonly atmosphere: { readonly enabled: boolean; readonly densityScale: number; readonly aerialPerspective: boolean; }` | Physical atmospheric scattering. |
| `sky` | `property` | `readonly sky: { readonly enabled: boolean; readonly sun: boolean; readonly moon: boolean; readonly stars: boolean; }` | Visible celestial background; lighting inputs remain available when hidden. |
| `clouds` | `property` | `readonly clouds: { readonly enabled: boolean; readonly coverage: number; readonly windDirection: number; readonly windSpeed: number; readonly layers: readonly CloudLayerOptions[]; readonly lightShafts: boolean; }` | Volumetric cloud coverage, motion and density layers. |
| `fog` | `property` | `readonly fog: { readonly enabled: boolean; readonly density: number; }` | Additional thin participating medium. |
| `shadows` | `property` | `readonly shadows: { readonly enabled: boolean; readonly objects: boolean; readonly clouds: boolean; readonly contact: boolean; }` | Shadow system switches; child selections survive disabling the group. |
| `postprocessing` | `property` | `readonly postprocessing: { readonly taa: boolean; readonly bloom: { readonly enabled: boolean; readonly strength: number; readonly threshold: number; readonly radius: number; }; readonly lensFlare: { readonly enabled: boolean; readonly ghosts: boolean; readonly halo: boolean; readonl…` | Temporal reconstruction, optics and output transforms. |
| `debug` | `property` | `readonly debug: { readonly view: 'none' \| 'color' \| 'depth' \| 'normal' \| 'velocity' \| 'shadow' \| 'atmosphere-lut'; readonly depthMode: 'raw' \| 'linear'; readonly shadowSource: 'objects' \| 'clouds' \| 'contact'; readonly cascadeIndex: number; readonly lutTexture: GlobeAtmosphe…` | Actual intermediate-buffer visualization, never a replacement scene depth. |

### `GlobeEffectsPassState` `interface` `@experimental` re-exported from `@gis-forge/core`

Resource-owner state, separate from the last submitted graph measurements.

```ts
interface GlobeEffectsPassState
```

源码定位: [`src/packages/core/src/types/globe-effects.ts#L124`](../../src/packages/core/src/types/globe-effects.ts#L124)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | Registered effect identity. |
| `nodeId` | `property` | `readonly nodeId: string` | Logical graph node whose measured commands belong to this effect. |
| `state` | `property` | `readonly state: GlobeEffectsStatus` | Actual resource and execution state. |
| `disabledByBudget` | `property` | `readonly disabledByBudget: boolean` | True only when a requested effect is held off by its budget gate. |
| `reason` | `property` | `readonly reason: string \| null` | Current failure, initialization or suspension explanation. |
| `gpuMemoryBytes` | `property` | `readonly gpuMemoryBytes: number` | Live owned allocation bytes, including retirement; excludes borrowed scene attachments. |

### `GlobeEffectsPassStats` `interface` `@experimental` re-exported from `@gis-forge/core`

Actual pass state with canonical rendering measurements.

```ts
interface GlobeEffectsPassStats extends RenderPassStats
```

源码定位: [`src/packages/core/src/types/globe-effects.ts#L134`](../../src/packages/core/src/types/globe-effects.ts#L134)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `status` | `property` | `readonly status: GlobeEffectsStatus` | Initialization/visibility/error state, independent of timestamp availability. |
| `disabledByBudget` | `property` | `readonly disabledByBudget: boolean` | Whether this pass is temporarily disabled by the performance budget. |
| `reason` | `property` | `readonly reason: string \| null` | Initialization, failure, degradation or unavailable-data explanation; null when none applies. |
| `gpuMemoryBytes` | `property` | `readonly gpuMemoryBytes: number` | Live owned allocation bytes, including retirement, for this effect owner. |

### `GlobeEffectsStats` `interface` `@experimental` re-exported from `@gis-forge/core`

Independent readonly snapshot of actual execution; never fabricate GPU timing.

```ts
interface GlobeEffectsStats
```

源码定位: [`src/packages/core/src/types/globe-effects.ts#L141`](../../src/packages/core/src/types/globe-effects.ts#L141)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `assets` | `property` | `readonly assets: readonly GlobeEffectsAssetStats[]` | Actual built-in asset readiness and owned memory, separate from measured graph passes. |
| `renderScale` | `property` | `readonly renderScale: number` | Actual surface edge scale relative to requested DPR, independent of effect sampling quality. |
| `status` | `property` | `readonly status: GlobeEffectsStatus` | Actual graph lifecycle; a requested configuration is not proof of readiness. |
| `requestedQuality` | `property` | `readonly requestedQuality: GlobeEffectsQuality` | Requested sampling quality. |
| `effectiveQuality` | `property` | `readonly effectiveQuality: GlobeEffectsQuality \| null` | Actual selected sampling quality; null while no effect configuration is active. |
| `disabledByBudget` | `property` | `readonly disabledByBudget: boolean` | True when the budget has disabled any requested effect. |
| `cpuFrameTimeMs` | `property` | `readonly cpuFrameTimeMs: number` | CPU encoding time in milliseconds for the last submitted frame, zero before the first frame. |
| `gpuFrameTimeMs` | `property` | `readonly gpuFrameTimeMs: number \| null` | Actual GPU time in milliseconds; null unless the measurement is complete. |
| `gpuTimingStatus` | `property` | `readonly gpuTimingStatus: GPUTimingStatus` | Availability of the actual GPU measurement. |
| `gpuTimingError` | `property` | `readonly gpuTimingError: string \| null` | GPU timing failure or unavailability explanation, null when available. |
| `effectsGpuMemoryBytes` | `property` | `readonly effectsGpuMemoryBytes: number` | Live L1-accounted bytes owned by effects, including retiring resources. |
| `effectDrawCalls` | `property` | `readonly effectDrawCalls: number` | Actual draw commands issued by effects in the last submitted frame. |
| `frameIndex` | `property` | `readonly frameIndex: number` | Last submitted frame index; -1 before the first successful submission. |
| `reason` | `property` | `readonly reason: string \| null` | Graph/pass state explanation, null when none applies. |
| `passes` | `property` | `readonly passes: readonly GlobeEffectsPassStats[]` | Independent snapshots, including initializing or disabled requested passes. |

### `GlobePerformanceControls` `interface` `@experimental` re-exported from `@gis-forge/runtime`

Public adaptive controls; effect sampling quality remains owned by the scene configuration.

```ts
interface GlobePerformanceControls extends Pick<PerformanceManager, 'budget' | 'isAdaptiveEnabled' | 'setAdaptiveEnabled' | 'activeDowngrades'>
```

源码定位: [`src/packages/runtime/src/globe-performance.ts#L13`](../../src/packages/runtime/src/globe-performance.ts#L13)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `renderScale` | `property` | `readonly renderScale: number` | Actual edge scale relative to requested pixel ratio. |

### `GlobePointStyle` `interface` `@experimental` re-exported from `@gis-forge/globe`

WGS84 位置的屏幕圆点，颜色为 #RGB、#RGBA、#RRGGBB 或 #RRGGBBAA。

```ts
interface GlobePointStyle
```

源码定位: [`src/packages/globe/src/globe-entity-points.ts#L8`](../../src/packages/globe/src/globe-entity-points.ts#L8)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `pixelSize` | `property` | `readonly pixelSize?: number` | 填充直径，正数，CSS 像素，默认 12。 |
| `color` | `property` | `readonly color?: string` | 填充颜色，默认 #1479ff。 |
| `outlineColor` | `property` | `readonly outlineColor?: string` | 描边颜色，默认 #fff。 |
| `outlineWidth` | `property` | `readonly outlineWidth?: number` | 向外延伸的描边宽度，非负 CSS 像素，默认 2，0 禁用。 |

### `PerformanceBudget` `interface` `@experimental` re-exported from `@gis-forge/core`

Runtime sampling budgets; measurements retain their original CPU/GPU meaning.

```ts
interface PerformanceBudget
```

源码定位: [`src/packages/core/src/types/performance.ts#L4`](../../src/packages/core/src/types/performance.ts#L4)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `targetFPS` | `property` | `readonly targetFPS: number` | Reference presentation rate, default 60 FPS. |
| `maxFrameTimeMs` | `property` | `readonly maxFrameTimeMs: number` | CPU frame duration upper bound, default 1000/60 ms. |
| `maxGPUTimeMs` | `property` | `readonly maxGPUTimeMs: number` | Measured GPU interval upper bound, default 12 ms. |
| `maxJSTimeMs` | `property` | `readonly maxJSTimeMs: number` | Independently measured CPU work upper bound, default 4 ms. |
| `maxTileLoadsPerFrame` | `property` | `readonly maxTileLoadsPerFrame: number` | Newly started tile requests per frame, default 6; checked only when supplied. |
| `maxTrianglesPerFrame` | `property` | `readonly maxTrianglesPerFrame: number` | Triangle upper bound, default 2000000. |
| `maxDrawCallsPerFrame` | `property` | `readonly maxDrawCallsPerFrame: number` | Draw command upper bound, default 200. |

### `PerformanceDowngrade` `interface` re-exported from `@gis-forge/core`

One successful active degradation, independent from mutable user configuration.

```ts
interface PerformanceDowngrade
```

源码定位: [`src/packages/core/src/types/performance.ts#L49`](../../src/packages/core/src/types/performance.ts#L49)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | Registered capability, or legacy action id. |
| `type` | `property` | `readonly type: string` | Action kind. |
| `appliedAt` | `property` | `readonly appliedAt: number` | Monotonic runtime timestamp in ms. |
| `reason` | `property` | `readonly reason: 'gpu-bound' \| 'cpu-bound' \| 'memory-bound'` | Observed cause; memory-bound is reserved for measured memory input. |

### `GlobeAtmosphereLUTDebugName` `type` `@experimental` re-exported from `@gis-forge/core`

Physical atmosphere lookup table names shared by API debug controls and frame-owned borrowed views.

```ts
type GlobeAtmosphereLUTDebugName = 'transmittance' | 'multipleScattering' | 'irradiance' | 'scattering' | 'singleMieScattering' | 'higherOrderScattering'
```

源码定位: [`src/packages/core/src/types/globe-effects.ts#L9`](../../src/packages/core/src/types/globe-effects.ts#L9)

### `GlobeEffectsQuality` `type` `@experimental` re-exported from `@gis-forge/core`

Requested sampling budget, independent of artistic parameters.

```ts
type GlobeEffectsQuality = 'low' | 'medium' | 'high'
```

源码定位: [`src/packages/core/src/types/globe-effects.ts#L5`](../../src/packages/core/src/types/globe-effects.ts#L5)

### `GlobeEffectsStatus` `type` `@experimental` re-exported from `@gis-forge/core`

Actual lifecycle of an effect or the complete effects graph.

```ts
type GlobeEffectsStatus = 'initializing' | 'ready' | 'disabled' | 'error'
```

源码定位: [`src/packages/core/src/types/globe-effects.ts#L7`](../../src/packages/core/src/types/globe-effects.ts#L7)

### `GlobeEffectsUpdate` `type` `@experimental` re-exported from `@gis-forge/core`

Atomic partial update; undefined skips a field and only lutUrl accepts null.

```ts
type GlobeEffectsUpdate = EffectsUpdate<GlobeEffectsOptions>
```

源码定位: [`src/packages/core/src/types/globe-effects.ts#L121`](../../src/packages/core/src/types/globe-effects.ts#L121)

### `GlobeHistoryInvalidation` `type` `@experimental` re-exported from `@gis-forge/core`

Why the preceding submission cannot be accumulated.

```ts
type GlobeHistoryInvalidation = 'first-frame' | 'camera-cut' | 'time-jump' | 'surface' | 'scene' | 'hidden' | 'failure'
```

源码定位: [`src/packages/core/src/types/globe-effects-frame.ts#L7`](../../src/packages/core/src/types/globe-effects-frame.ts#L7)
