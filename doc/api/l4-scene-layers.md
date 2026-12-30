# GIS-Forge API 参考 — L4 场景、地球模型与图层

> 场景图、样式编译、注记避让、WGS84 椭球模型以及 15 类原生 WebGPU 地图图层。

> 本文档由 `npm run docs:api`（`scripts/generate-api-docs.ts`）直接基于 TypeScript 源码 AST 自动生成，禁止手动篡改。

## 包索引

| 包名 | 架构层 | 公共符号数 | 职责说明 |
| --- | --- | ---: | --- |
| [`@gis-forge/scene`](#gis-forgescene) | `L4` | 144 | 场景图、图层/数据源管理器、样式编译、注记避让、统一地形与空间查询 |
| [`@gis-forge/globe`](#gis-forgeglobe) | `L4` | 58 | WGS84 椭球瓦片网格、太阳/月球天体光照、大气与星空渲染模块 |
| [`@gis-forge/layer-tile-raster`](#gis-forgelayer-tile-raster) | `L4` | 6 | 栅格瓦片图层（XYZ/TMS/WMTS 异步纹理上传与渐进回退） |
| [`@gis-forge/layer-tile-vector`](#gis-forgelayer-tile-vector) | `L4` | 9 | MVT 矢量瓦片解码与多维度统一渲染图层 |
| [`@gis-forge/layer-geojson`](#gis-forgelayer-geojson) | `L4` | 13 | GeoJSON 矢量图层（面/线/点三角剖分、表达式过滤与要素状态） |
| [`@gis-forge/layer-extrusion`](#gis-forgelayer-extrusion) | `L4` | 3 | 3D 建筑拉伸白模图层（带法线照明与楼顶/立面样式） |
| [`@gis-forge/layer-terrain`](#gis-forgelayer-terrain) | `L4` | 7 | DEM 高程地形网格图层与夸张系数控制 |
| [`@gis-forge/layer-cesium-terrain`](#gis-forgelayer-cesium-terrain) | `L4` | 13 | Quantized-Mesh（Cesium Terrain）高精度流式地形解码与渲染图层 |
| [`@gis-forge/layer-terrain-drape`](#gis-forgelayer-terrain-drape) | `L4` | 4 | 矢量要素贴合地形起伏的贴地渲染（Terrain Drape）图层 |
| [`@gis-forge/layer-3dtiles`](#gis-forgelayer-3dtiles) | `L4` | 18 | OGC 3D Tiles 倾斜摄影 / BIM 瓦片集 SSE 调度与渲染图层 |
| [`@gis-forge/layer-pointcloud`](#gis-forgelayer-pointcloud) | `L4` | 6 | 大规模激光雷达点云 WebGPU 实例化渲染图层 |
| [`@gis-forge/layer-heatmap`](#gis-forgelayer-heatmap) | `L4` | 3 | GPU 核密度热力图与色带映射图层 |
| [`@gis-forge/layer-marker`](#gis-forgelayer-marker) | `L4` | 8 | 实例化图标点标与动态聚合标记图层 |
| [`@gis-forge/layer-trajectory`](#gis-forgelayer-trajectory) | `L4` | 3 | 时空轨迹流光尾迹与动态回放图层 |
| [`@gis-forge/layer-wind`](#gis-forgelayer-wind) | `L4` | 4 | 基于 GPU Compute 粒子平流的风场/洋流可视化图层 |
| [`@gis-forge/layer-flatgeobuf`](#gis-forgelayer-flatgeobuf) | `L4` | 4 | FlatGeobuf 流式二进制矢量空间索引图层 |
| [`@gis-forge/layer-video`](#gis-forgelayer-video) | `L4` | 4 | 地理配准实时视频纹理投影图层 |

---

## `@gis-forge/scene`

- **架构层**: `L4`（分组 `L4`）
- **入口文件**: [`src/packages/scene/src/index.ts`](../../src/packages/scene/src/index.ts)
- **职责**: 场景图、图层/数据源管理器、样式编译、注记避让、统一地形与空间查询

### `DamReservoirLayer` `class` `@experimental`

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

### `GlobeEffectsState` `class` `@experimental`

Single L4 source of requested effects configuration. A change is not a GPU readiness claim.

```ts
class GlobeEffectsState
```

源码定位: [`src/packages/scene/src/globe-effects-state.ts#L203`](../../src/packages/scene/src/globe-effects-state.ts#L203)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(initial: GlobeEffectsUpdate = {})` | Start from defaults and atomically apply an initial update. |
| `current` | `getter` | `get current(): GlobeEffectsOptions` | Borrow an immutable target without allocating in the frame loop. |
| `version` | `getter` | `get version(): number` | Configuration revision for scene-history invalidation. |
| `setEnvironmentEnabled` | `method` | `setEnvironmentEnabled(group: 'atmosphere' \| 'sky', enabled: boolean): boolean` | Apply an existing scalar environment API without interpreting undefined as a skipped update. |
| `update` | `method` | `update(update: GlobeEffectsUpdate): boolean` | Validate and merge a complete candidate before publishing anything. |
| `snapshot` | `method` | `snapshot(): GlobeEffectsOptions` | Return an independent, deeply frozen snapshot. |

**示例**:

```ts
const state = new GlobeEffectsState({ sky: { enabled: false } });
```

### `HydrologyEngine` `class` `@experimental`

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

### `TerrainGridGeometry` `class` `@internal`

Shared static indexed grid cache owned per terrain renderer. Every tile with the same
subdivision count (e.g. `segments = 32`, 20.5 KB total) reuses the exact same vertex and
index buffers via L1 BufferPool.

```ts
class TerrainGridGeometry
```

源码定位: [`src/packages/scene/src/unified-terrain-gpu.ts#L1304`](../../src/packages/scene/src/unified-terrain-gpu.ts#L1304)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(services: RenderResourceServices)` | Create a static grid geometry cache backed by L1 services. |
| `get` | `method` | `get(segments: number): TerrainGridLease` | Acquire or reuse the shared static indexed grid for `segments`. |
| `destroy` | `method` | `destroy(): void` | Release all cached static grid vertex/index buffers back to L1 BufferPool. |

**示例**:

```ts
const grids = new TerrainGridGeometry(services)
```

### `UnifiedLayer` `class`

A common layer contract for raster, vector, extrusion and spatial mesh data.

```ts
class UnifiedLayer implements Layer
```

源码定位: [`src/packages/scene/src/unified-layer.ts#L145`](../../src/packages/scene/src/unified-layer.ts#L145)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `projection` | `property` | `readonly projection: "geodetic"` | 投影标识；`ui-overlay` 表示屏幕叠加 Pass |
| `id` | `property` | `readonly id: string` | 图层唯一 id（与样式文档中 `id` 一致） |
| `source` | `property` | `readonly source: string` | 绑定的数据源 id |
| `type` | `property` | `readonly type: string` | 图层类型（`raster` / `fill` / `custom` 等） |
| `visible` | `property` | `visible: boolean` | 是否参与渲染（false 时仍保留在树中，便于快速开关） |
| `opacity` | `property` | `opacity: number` | 不透明度，范围通常 [0, 1] |
| `zIndex` | `property` | `zIndex: number` | 同投影内排序主键（越大越靠上） |
| `isLoaded` | `property` | `isLoaded: boolean` | 数据是否已就绪（瓦片/解析完成） |
| `batch` | `property` | `batch?: WorldBatch` |  |
| `raster` | `property` | `raster?: UnifiedRaster` |  |
| `pickOffset` | `property` | `pickOffset: number` | Offset allocated only for the current frame, independent of the data generation. |
| `constructor` | `constructor` | `constructor(opts: WorldLayerOptions)` | Store the data binding independently of the GPU. |
| `renderOrder` | `getter` | `get renderOrder(): number` | 全局渲染次序（通常由 LayerManager 与 zIndex 同步） |
| `isTransparent` | `getter` | `get isTransparent(): boolean` | 是否包含半透明内容（用于合成排序提示） |
| `onAdd` | `method` | `onAdd(ctx: LayerContext): void` | 图层加入场景时调用一次，可创建 GPU 资源。 |
| `whenReady` | `method` | `whenReady(): Promise<void>` | 等待已挂载图层的异步资源准备完成。失败时拒绝，阻止地图提前宣告就绪。 |
| `refresh` | `method` | `refresh(): void` | Re-evaluate a dynamic style without blocking a camera frame. |
| `syncState` | `method` | `syncState(): void` | Map selected identities back to GPU tokens after a new tile generation. |
| `onUpdate` | `method` | `onUpdate(_dt: number, camera: CameraState): void` | 每帧更新（动画、瓦片状态等）。 |
| `encode` | `method` | `encode(pass: GPURenderPassEncoder): void` | 将绘制命令编码进当前 RenderPass。 |
| `onRemove` | `method` | `onRemove(): void` | 图层从场景移除时调用，应释放 GPU 资源。 |
| `setLayoutProperty` | `method` | `setLayoutProperty(name: string, value: unknown): void` | 设置 layout 属性 |
| `getLayoutProperty` | `method` | `getLayoutProperty(name: string): unknown` | 读取 layout 属性 |
| `querySurfaceElevation` | `method` | `querySurfaceElevation(lon: number, lat: number): number \| null` | Sample the currently rendered relief elevation of this layer, excluding hidden, transparent or preloading imagery layers that do not draw yet. |
| `getData` | `method` | `getData(): unknown` | Return current source statistics for the workbench, without exposing GPU leases. |
| `setPaintProperty` | `method` | `setPaintProperty(name: string, value: unknown): void` | 设置 paint 属性（样式规范 v8） |
| `getPaintProperty` | `method` | `getPaintProperty(name: string): unknown` | 读取 paint 属性 |
| `filterBy` | `method` | `filterBy(filter: FilterExpression): void` | Update source filtering for all geometry types. |

### `UnifiedRaster` `class`

Whole-world fallback plus viewport-resolution imagery. Geometry is cached independently
of the current projection, so an animated bend never reuploads a loaded mesh.

```ts
class UnifiedRaster
```

源码定位: [`src/packages/scene/src/unified-raster.ts#L235`](../../src/packages/scene/src/unified-raster.ts#L235)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(options: UnifiedRasterOptions)` | Choose a small complete world matrix. Bounded sources such as Natural Earth can stay entirely resident, even while looking straight at a pole. |
| `setPolarOnly` | `method` | `setPolarOnly(enabled: boolean): void` | Restrict the fallback to the portion absent from Web Mercator. The complete matrix stays resident for a same-frame return to local imagery. |
| `visibleTiles` | `getter` | `get visibleTiles(): number` | Number of actually encoded tiles in the most recent draw. |
| `cacheBytes` | `getter` | `get cacheBytes(): number` | CPU image and mesh/texture payload in the imagery cache. |
| `pendingTiles` | `getter` | `get pendingTiles(): number` | Inspect outstanding requests, including detail retries. |
| `failedTiles` | `getter` | `get failedTiles(): number` | Check progress of the current detail group. |
| `imageryLevel` | `getter` | `get imageryLevel(): number \| null` | Level of the active imagery grid, including progressive 2D/3D loads and locally filled gaps. |
| `initialize` | `method` | `initialize(): Promise<void>` | Await complete fallback imagery before allowing a map load event. |
| `invalidateTerrain` | `method` | `async invalidateTerrain(): Promise<void>` | Refresh a changed elevation sampler after initialization. Supersession aborts the previous generation and keeps the most recent complete generation visible. |
| `updateTerrain` | `method` | `updateTerrain(lon: number, lat: number, zoom: number, style: UnifiedStyle): void` | Keep image and terrain detail independent. A local Natural Earth or cached ancestor texture can supply dozens of fine relief meshes. |
| `terrainTileCount` | `getter` | `get terrainTileCount(): number` | Inspect live geometry without exposing its GPU buffers. |
| `querySurfaceElevation` | `method` | `querySurfaceElevation(lon: number, lat: number): number \| null` | Sample the exaggerated height of the relief mesh currently drawn by this raster. |
| `hasTerrainImagery` | `getter` | `get hasTerrainImagery(): boolean` | Distinguish a usable terrain photograph from a world root stretched into a close-up. |
| `focalTerrainReady` | `getter` | `get focalTerrainReady(): boolean` | Verify the current focal mesh and its actual bound photograph before a source handoff. |
| `update` | `method` | `update(lon: number, lat: number, zoom: number, style: UnifiedStyle): void` | Select new content only after an actual view change. Previously loaded meshes are reused when switching between projection modes. |
| `encode` | `method` | `encode(pass: GPURenderPassEncoder, style: UnifiedStyle, opacity: number, preload: boolean = false): void` | Draw exactly one resolution for every visible patch. |
| `suspend` | `method` | `suspend(): void` | Pause a hidden layer without discarding reusable imagery or its world roots. |
| `destroy` | `method` | `destroy(): void` | Release the layer's own resources and cancel network, decode and retry lifetimes. |

### `UnifiedTerrain` `class` `@internal`

Stage a complete terrain mesh over the current image set. The live patch
remains drawable during DEM refreshes. Texture bytes never go through this path.

```ts
class UnifiedTerrain
```

源码定位: [`src/packages/scene/src/unified-terrain.ts#L271`](../../src/packages/scene/src/unified-terrain.ts#L271)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(services: RenderResourceServices, workers: WorkerPool, geographic: boolean, dirty: () => void, report: (cause: unknown) => void, gpu?: UnifiedTerrainGpuContext)` | Borrow the map services and its repaint callback. |
| `patches` | `getter` | `get patches(): readonly SurfacePatch[]` | Current complete mesh, empty while no matching coverage exists. |
| `sampleElevation` | `method` | `sampleElevation(lon: number, lat: number): number \| null` | Sample the exaggerated height of the currently published GPU relief mesh. |
| `update` | `method` | `update(source: TerrainSurfaceSource \| undefined, tiles: readonly TileCoord[], ready: boolean = true, focus: TileCoord = tiles[0]): void` | Change the working set only when the view crosses a tile or relevant DEM boundary. |
| `destroy` | `method` | `destroy(): void` | Release every live lease and cancel pending generations. |

**示例**:

```ts
const relief = new UnifiedTerrain(services, workers, true, dirty, report)
```

### `UnifiedTerrainRenderer` `class` `@internal`

Per-layer GPU vertex-displacement terrain renderer. Writes one shared `TerrainFrame`
uniform ONCE per frame, binds one shared static indexed grid per segment count, and
draws every terrain tile with zero CPU vertex-mesh reconstruction.

```ts
class UnifiedTerrainRenderer
```

源码定位: [`src/packages/scene/src/unified-terrain-gpu.ts#L1498`](../../src/packages/scene/src/unified-terrain-gpu.ts#L1498)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(device: GPUDevice, services: RenderResourceServices, pipeline: GPURenderPipeline)` | Allocate the single shared per-frame TerrainFrame uniform and bind group. |
| `encode` | `method` | `encode(pass: GPURenderPassEncoder, style: UnifiedStyle, opacity: number, patches: readonly TerrainGpuDrawablePatch[], getTextureGroup: (textureKey: string) => GPUBindGroup \| undefined, polarHarmonics?: Float32Array): number` | Encode all GPU vertex-displacement terrain patches in one pipeline batch with a single frame uniform upload and shared static index/vertex buffers. |
| `destroy` | `method` | `destroy(): void` | Release the shared frame uniform and all cached static grid buffers. |

**示例**:

```ts
const renderer = new UnifiedTerrainRenderer(device, services, terrainPipeline)
```

### `buildBasinRatingCurve` `function` `@experimental`

根据 256×256 真实峡谷高程场数值积分构建水库 `V(H)` 与 `A(H)` 特征曲线。
仅对 `basinMask > 0.5` 的上游闭合库盆单元积分，保证严密物理一致性与严格单调性。

```ts
function buildBasinRatingCurve(terrain: CanyonTerrainData): BasinRatingCurve
```

源码定位: [`src/packages/scene/src/reservoir/hydrology-engine.ts#L283`](../../src/packages/scene/src/reservoir/hydrology-engine.ts#L283)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `terrain` | `CanyonTerrainData` | 必填 | 预构建峡谷地形数据 |

**返回值**: `BasinRatingCurve`

**示例**:

```ts
const curve = buildBasinRatingCurve(terrain);
```

### `buildCanyonTerrainData` `function` `@experimental`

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

### `buildDamModelBundle` `function` `@experimental`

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

### `buildTerrainGridBuffers` `function` `@internal`

Build CPU-side static indexed grid arrays: `(segments + 1)²` surface vertices,
`4 × (segments + 1)` watertight perimeter skirt vertices, and `2 × POLAR_CAP_RINGS × (segments + 1)`
Web Mercator North/South polar cap ring vertices stitched directly onto surface `row = 0`
and `row = segments` for bit-for-bit watertight polar closure.

```ts
function buildTerrainGridBuffers(segments: number): { readonly vertices: Float32Array; readonly indices: Uint16Array | Uint32Array; readonly indexFormat: GPUIndexFormat; readonly indexCount: number; readonly surfaceIndexCount: number; readonly northCapFirstIndex: number; readonly northCapIndexCount: number; re…
```

源码定位: [`src/packages/scene/src/unified-terrain-gpu.ts#L544`](../../src/packages/scene/src/unified-terrain-gpu.ts#L544)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `segments` | `number` | 必填 | Grid cells along each tile edge, integer in [1, 512]. |

**返回值**: `{ readonly vertices: Float32Array; readonly indices: Uint16Array | Uint32Array; readonly indexFormat: GPUIndexFormat; readonly indexCount: number; readonly surfaceIndexCount: number; readonly northCapFirstIndex: number; readonly northCapIndexCount: number; re…` — Vertex Float32Array, index TypedArray, WebGPU index format, and index sub-ranges.

**示例**:

```ts
const grid = buildTerrainGridBuffers(32)
```

### `classifyRainGrade` `function` `@experimental`

根据 1 小时降雨强度（mm/h）映射气象等级中文标签。

```ts
function classifyRainGrade(rainMmH: number): RainGradeLabel
```

源码定位: [`src/packages/scene/src/reservoir/hydrology-engine.ts#L454`](../../src/packages/scene/src/reservoir/hydrology-engine.ts#L454)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `rainMmH` | `number` | 必填 | 降雨强度（mm/h） |

**返回值**: `RainGradeLabel`

**示例**:

```ts
classifyRainGrade(120); // '暴雨'
```

### `collectGlobeEffectsStats` `function` `@experimental`

Report current resource readiness separately from the last successfully submitted work.
Removed entries remain visible for that frame's measured draw total; their live bytes are zero.

```ts
function collectGlobeEffectsStats(input: GlobeEffectsStatsInput): GlobeEffectsStats
```

源码定位: [`src/packages/scene/src/globe-effects-stats.ts#L38`](../../src/packages/scene/src/globe-effects-stats.ts#L38)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `input` | `GlobeEffectsStatsInput` | 必填 | Current owners and latest successful frame. |

**返回值**: `GlobeEffectsStats` — Independent immutable actual-state snapshot.

**示例**:

```ts
const snapshot = collectGlobeEffectsStats(input);
```

### `computeFlipBucketExitSpeed` `function` `@experimental`

计算挑流鼻坎出口水流速度（m/s），直接驱动 3D 挑流水舌的真实抛物线射程。

```ts
function computeFlipBucketExitSpeed(reservoirLevelM: number, activeSpillwayFlowM3s: number): number
```

源码定位: [`src/packages/scene/src/reservoir/hydrology-engine.ts#L436`](../../src/packages/scene/src/reservoir/hydrology-engine.ts#L436)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `reservoirLevelM` | `number` | 必填 | 水库水位海拔（米） |
| `activeSpillwayFlowM3s` | `number` | 必填 | 表孔总泄流量（m³/s） |

**返回值**: `number` — 鼻坎出口水流速度（m/s），无表孔过流时为 0

**示例**:

```ts
const vExit = computeFlipBucketExitSpeed(548, 4200);
```

### `computeGantryCraneMatrix` `function` `@experimental`

计算坝顶门式启闭机在指定拱轴弧长 `arcPositionM` 处的 Column-Major 4×4 局部→站点变换矩阵。

```ts
function computeGantryCraneMatrix(out: Float32Array, arcPositionM: number): Float32Array
```

源码定位: [`src/packages/scene/src/reservoir/dam-geometry.ts#L1397`](../../src/packages/scene/src/reservoir/dam-geometry.ts#L1397)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `out` | `Float32Array` | 必填 | 目标 16 元素 Float32Array（Column-Major） |
| `arcPositionM` | `number` | 必填 | 沿大坝拱轴的位置（米，推荐范围 `[-95, +95]`） |

**返回值**: `Float32Array` — `out`

**示例**:

```ts
computeGantryCraneMatrix(matOut, 0);
```

### `computeRadialGateMatrix` `function` `@experimental`

计算指定闸孔在给定机械开度 `opening01 ∈ [0, 1]` 下的 Column-Major 4×4 局部→站点变换矩阵。
写入目标 Float32Array（热路径零分配，直接供 GPU Uniform 上传）。

```ts
function computeRadialGateMatrix(out: Float32Array, bay: SpillwayBayDescriptor, opening01: number): Float32Array
```

源码定位: [`src/packages/scene/src/reservoir/dam-geometry.ts#L1341`](../../src/packages/scene/src/reservoir/dam-geometry.ts#L1341)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `out` | `Float32Array` | 必填 | 目标 16 元素 Float32Array（Column-Major） |
| `bay` | `SpillwayBayDescriptor` | 必填 | 闸孔描述符 |
| `opening01` | `number` | 必填 | 当前机械开度 `[0, 1]` |

**返回值**: `Float32Array` — `out`

**示例**:

```ts
computeRadialGateMatrix(matOut, dam.bays[2], 0.75);
```

### `computeSpillwayGateDischarge` `function` `@experimental`

按标准水力学公式计算单个溢流表孔的实时出库流量（m³/s）。
- 当水位低于堰顶（518 m）或闸门全关时返回 0；
- 当闸门开高 `e < 0.65 h` 时按有压闸孔出流计算；
- 当 `e >= 0.65 h` 时平滑过渡为 WES 实用堰自由溢流，避免流量跳变。

```ts
function computeSpillwayGateDischarge(reservoirLevelM: number, gateOpening01: number): number
```

源码定位: [`src/packages/scene/src/reservoir/hydrology-engine.ts#L402`](../../src/packages/scene/src/reservoir/hydrology-engine.ts#L402)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `reservoirLevelM` | `number` | 必填 | 水库当前水位海拔（米） |
| `gateOpening01` | `number` | 必填 | 单孔闸门当前机械开度 `[0, 1]` |

**返回值**: `number` — 该孔实时泄流量（m³/s）

**示例**:

```ts
const q = computeSpillwayGateDischarge(548, 0.8);
```

### `createA11yManager` `function`

创建无障碍管理器（单页应用内可多次创建，但通常单例）。

```ts
function createA11yManager(): A11yManager
```

源码定位: [`src/packages/scene/src/a11y.ts#L346`](../../src/packages/scene/src/a11y.ts#L346)

**返回值**: `A11yManager` — A11yManager

**示例**:

```ts
const a11y = createA11yManager();
```

### `createAnimationManager` `function`

创建 AnimationManager 单例实现。

```ts
function createAnimationManager(): AnimationManager
```

源码定位: [`src/packages/scene/src/animation.ts#L389`](../../src/packages/scene/src/animation.ts#L389)

**返回值**: `AnimationManager` — 管理器实例

**示例**:

```ts
export const animations = createAnimationManager();
```

### `createAntiMeridianHandler` `function`

实现 AntiMeridianHandler。

```ts
function createAntiMeridianHandler(): AntiMeridianHandler
```

源码定位: [`src/packages/scene/src/antimeridian.ts#L452`](../../src/packages/scene/src/antimeridian.ts#L452)

**返回值**: `AntiMeridianHandler` — 处理器实例

**示例**:

```ts
const h = createAntiMeridianHandler();
```

### `createCanyonElevationSampler` `function` `@experimental`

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

### `createDefaultGlobeEffectsOptions` `function` `@experimental`

Create the full documented baseline without sharing mutable data between owners.

```ts
function createDefaultGlobeEffectsOptions(): GlobeEffectsOptions
```

源码定位: [`src/packages/scene/src/globe-effects-state.ts#L174`](../../src/packages/scene/src/globe-effects-state.ts#L174)

**返回值**: `GlobeEffectsOptions` — Deeply frozen complete target options from doc/3d-effects/07.

**示例**:

```ts
const defaults = createDefaultGlobeEffectsOptions();
```

### `createDefaultLayer` `function`

创建默认桩图层（无注册工厂时使用）。

```ts
function createDefaultLayer(spec: LayerSpec): Layer
```

源码定位: [`src/packages/scene/src/layer-manager.ts#L410`](../../src/packages/scene/src/layer-manager.ts#L410)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `spec` | `LayerSpec` | 必填 | 图层规格 |

**返回值**: `Layer` — 桩图层实例

**示例**:

```ts
const layer = createDefaultLayer({ id: 'x', type: 'fill', source: 's' });
```

### `createFeatureStateManager` `function`

创建 FeatureStateManager 实例。

```ts
function createFeatureStateManager(): FeatureStateManager
```

源码定位: [`src/packages/scene/src/feature-state.ts#L436`](../../src/packages/scene/src/feature-state.ts#L436)

**返回值**: `FeatureStateManager` — 新的管理器

**示例**:

```ts
const fsm = createFeatureStateManager();
fsm.setState('osm', 'way/1', { hover: true });
const n = fsm.trackedFeatureCount;
```

### `createGeoJSONSource` `function` `@internal`

将 GeoJSON URL 或内联对象交给调度器，以同一份解析结果供绘制和源查询使用。

```ts
function createGeoJSONSource(taskId: string, input: unknown, requests: RequestScheduler, workers: WorkerPool): GeoJSONSource
```

源码定位: [`src/packages/scene/src/geojson-source.ts#L24`](../../src/packages/scene/src/geojson-source.ts#L24)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `taskId` | `string` | 必填 | 在当前地图中唯一的源加载序号 |
| `input` | `unknown` | 必填 | 内联 GeoJSON 对象或非空 URL |
| `requests` | `RequestScheduler` | 必填 | 所属地图的请求调度器 |
| `workers` | `WorkerPool` | 必填 | 已初始化的计算池 |

**返回值**: `GeoJSONSource` — 该源的只读结果与生命周期

**示例**:

```ts
createGeoJSONSource('geo-3', '/places.json', requests, workers)
```

### `createGlyphManager` `function`

创建 GlyphManager（MVP：无真实纹理与网络）。

```ts
function createGlyphManager(): GlyphManager
```

源码定位: [`src/packages/scene/src/glyph-manager.ts#L317`](../../src/packages/scene/src/glyph-manager.ts#L317)

**返回值**: `GlyphManager` — GlyphManager 实例

**示例**:

```ts
const gm = createGlyphManager();
```

### `createLabelManager` `function`

创建 LabelManager 实例（MVP 碰撞与统计）。

```ts
function createLabelManager(): LabelManager
```

源码定位: [`src/packages/scene/src/label-manager.ts#L937`](../../src/packages/scene/src/label-manager.ts#L937)

**返回值**: `LabelManager` — LabelManager 实现

**示例**:

```ts
const manager = createLabelManager();
manager.submitLabels([]);
```

### `createLayerManager` `function`

创建图层管理器实例。

```ts
function createLayerManager(context?: LayerContext): LayerManager
```

源码定位: [`src/packages/scene/src/layer-manager.ts#L781`](../../src/packages/scene/src/layer-manager.ts#L781)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `context` | `LayerContext` | 可选 | 可选引擎上下文 |

**返回值**: `LayerManager` — LayerManager 实现

**示例**:

```ts
const lm = createLayerManager({ gpuDevice: null });
lm.registerLayerType('custom', (s, c) => new MyLayer(s, c));
```

### `createSceneGraph` `function`

创建空的多投影场景图实例。

```ts
function createSceneGraph(): SceneGraph
```

源码定位: [`src/packages/scene/src/scene-graph.ts#L764`](../../src/packages/scene/src/scene-graph.ts#L764)

**返回值**: `SceneGraph` — 可变的 SceneGraph 实现

**示例**:

```ts
const graph = createSceneGraph();
graph.addLayer(myLayer);
```

### `createSourceManager` `function`

创建 SourceManager 实例。

```ts
function createSourceManager(): SourceManager
```

源码定位: [`src/packages/scene/src/source-manager.ts#L615`](../../src/packages/scene/src/source-manager.ts#L615)

**返回值**: `SourceManager` — 新的 SourceManager

**示例**:

```ts
const sm = createSourceManager();
await sm.addSource({ id: 'g', type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
```

### `createSpatialQuery` `function`

创建空间查询 MVP 实例（结果为空 / null，占位后续引擎接入）。

```ts
function createSpatialQuery(): SpatialQuery
```

源码定位: [`src/packages/scene/src/spatial-query.ts#L281`](../../src/packages/scene/src/spatial-query.ts#L281)

**返回值**: `SpatialQuery` — SpatialQuery 实现

**示例**:

```ts
const spatialQuery = createSpatialQuery();
```

### `createStyleEngine` `function`

创建 StyleEngine 实例。

```ts
function createStyleEngine(): StyleEngine
```

源码定位: [`src/packages/scene/src/style-engine.ts#L685`](../../src/packages/scene/src/style-engine.ts#L685)

**返回值**: `StyleEngine` — 新的 StyleEngine

**示例**:

```ts
const se = createStyleEngine();
const c = se.compile('#ff5500');
console.assert(c.wgslCode.includes('vec4'));
```

### `createTerrainGpuPatch` `function` `@internal`

Allocate and upload per-patch GPU storage + uniform resources for one terrain tile.

```ts
function createTerrainGpuPatch(device: GPUDevice, services: RenderResourceServices, pipeline: GPURenderPipeline, tile: TileCoord, geographic: boolean, segments: number, paddedRawHeights: Float32Array, poleElevation: number = 0): TerrainGpuPatchResources
```

源码定位: [`src/packages/scene/src/unified-terrain-gpu.ts#L1407`](../../src/packages/scene/src/unified-terrain-gpu.ts#L1407)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `device` | `GPUDevice` | 必填 | Active WebGPU device. |
| `services` | `RenderResourceServices` | 必填 | L1 buffer pool and uploader. |
| `pipeline` | `GPURenderPipeline` | 必填 | Compiled GPU terrain displacement pipeline. |
| `tile` | `TileCoord` | 必填 | XYZ tile coordinate. |
| `geographic` | `boolean` | 必填 | True for 2:1 geographic matrix, false for Web Mercator. |
| `segments` | `number` | 必填 | Grid subdivisions along each edge. |
| `paddedRawHeights` | `Float32Array` | 必填 | `(segments + 3)²` unexaggerated raw heights in metres. |
| `poleElevation` | `number` | 可选 | Optional raw unexaggerated elevation at ±90° in metres for Web Mercator polar caps. |

**返回值**: `TerrainGpuPatchResources` — Resident per-patch GPU handles and bind groups.

**示例**:

```ts
const gpu = createTerrainGpuPatch(device, services, pipeline, tile, false, 32, heights)
```

### `damAxisTangentAngle` `function` `@experimental`

计算大坝拱轴在横向坐标 `x` 处的切线方位角（相对 +X 轴的弧度，向上游偏转为正）。

```ts
function damAxisTangentAngle(xM: number): number
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L256`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L256)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `xM` | `number` | 必填 | 局部东向坐标（米） |

**返回值**: `number` — 切线倾角（弧度）

**示例**:

```ts
const angle = damAxisTangentAngle(0); // 0
```

### `damAxisY` `function` `@experimental`

计算拱形重力坝拱轴在给定横向坐标 `x`（米）处的纵向位置 `y`（米）。
拱顶位于 `(0, 0)`，圆心位于下游 `(0, -DAM_ARCH_RADIUS_M)`，使迎水面向着上游 `+Y` 拱起，
将水库静水推力真实传递至两岸陡峭基岩坝肩。

```ts
function damAxisY(xM: number): number
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L242`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L242)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `xM` | `number` | 必填 | 局部东向坐标（米），有效范围 `[-DAM_HALF_SPAN_M, DAM_HALF_SPAN_M]` |

**返回值**: `number` — 对应拱轴中心线的局部北向坐标 `y`（米）

**示例**:

```ts
const crownY = damAxisY(0); // 0
```

### `evaluateCanyonZLocal` `function` `@experimental`

解析求值任意局部平面点 `(xM, yM)` 的峡谷地形局部高程 `zLocal`（米，相对 400 m 基准面）。
该函数保证确定性、C¹ 连续，且在边界 `max(|x|, |y|) >= 1965 m` 平滑衰减为 0，
与 MapFull 全球 WGS84 地球无缝衔接。

```ts
function evaluateCanyonZLocal(xM: number, yM: number): number
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L355`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L355)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `xM` | `number` | 必填 | 局部东向坐标（米） |
| `yM` | `number` | 必填 | 局部北向坐标（米） |

**返回值**: `number` — 局部高程 zLocal（米，>= 0）

**示例**:

```ts
const z = evaluateCanyonZLocal(0, 0); // ~30 m (display 430 m)
```

### `evaluateRatingCurve` `function` `@experimental`

给定海拔高程 `elevationM`，在线性插值库容曲线上查询对应库容（m³）与水面面积（m²）。

```ts
function evaluateRatingCurve(curve: BasinRatingCurve, elevationM: number): { volumeM3: number; areaM2: number }
```

源码定位: [`src/packages/scene/src/reservoir/hydrology-engine.ts#L334`](../../src/packages/scene/src/reservoir/hydrology-engine.ts#L334)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `curve` | `BasinRatingCurve` | 必填 | 流域库容曲线 |
| `elevationM` | `number` | 必填 | 库水位海拔（米） |

**返回值**: `{ volumeM3: number; areaM2: number }` — `{ volumeM3, areaM2 }`

**示例**:

```ts
const { volumeM3, areaM2 } = evaluateRatingCurve(curve, 540);
```

### `evaluateTerrainVertexCPU` `function` `@internal`

Pure CPU reference mirror of the WGSL `processVertex` math using `Math.fround`
everywhere to simulate exact GPU f32 execution for sub-millimetre parity tests.

```ts
function evaluateTerrainVertexCPU(frame: Float32Array, patch: Float32Array, heights: Float32Array, col: number, row: number, worldInstance: number = 0, skirtCode: number = 0): { readonly xy: readonly [number, number]; readonly ecefDelta: readonly [number, number, number]; readonly local: readonly [number, number, number]; readonly shade: number; readonly uv: readonly [number, number]; readonly light: readonly [number, number]; }
```

源码定位: [`src/packages/scene/src/unified-terrain-gpu.ts#L955`](../../src/packages/scene/src/unified-terrain-gpu.ts#L955)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `frame` | `Float32Array` | 必填 | Packed 64-float TerrainFrame uniform. |
| `patch` | `Float32Array` | 必填 | Packed 32-float PatchParams uniform. |
| `heights` | `Float32Array` | 必填 | Padded `(segments + 3)²` raw elevation storage buffer. |
| `col` | `number` | 必填 | Vertex integer column in `[0, segments]`. |
| `row` | `number` | 必填 | Vertex integer row in `[0, segments]`. |
| `worldInstance` | `number` | 可选 | Planar world copy instance index, default 0. |
| `skirtCode` | `number` | 可选 |  |

**返回值**: `{ readonly xy: readonly [number, number]; readonly ecefDelta: readonly [number, number, number]; readonly local: readonly [number, number, number]; readonly shade: number; readonly uv: readonly [number, number]; readonly light: readonly [number, number]; }` — Computed f32 Mercator offset, ECEF offset, ENU local position, hillshade, and UV.

**示例**:

```ts
evaluateTerrainVertexCPU(frame, patch, heights, 16, 16)
```

### `geodeticToSiteLocal` `function` `@experimental`

将 WGS84 经纬度 `(lonDeg, latDeg)` 换算为站点局部 ENU 平面坐标 `[xM, yM]`（米）。

```ts
function geodeticToSiteLocal(lonDeg: number, latDeg: number): [number, number]
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L675`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L675)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `lonDeg` | `number` | 必填 | 经度（度） |
| `latDeg` | `number` | 必填 | 纬度（度） |

**返回值**: `[number, number]` — `[xM, yM]` 站点局部米制坐标

**示例**:

```ts
const [x, y] = geodeticToSiteLocal(102.905, 27.223); // [0, 0]
```

### `getSharedCanyonTerrainData` `function` `@experimental`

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

### `initializeL4` `function`

初始化 L4 场景层的所有模块。

```ts
function initializeL4(): L4Context
```

源码定位: [`src/packages/scene/src/index.ts#L109`](../../src/packages/scene/src/index.ts#L109)

**返回值**: `L4Context` — L4Context

**示例**:

```ts
const l4 = initializeL4();
l4.layerManager.addLayer({ id: 'test', type: 'fill', source: 'streets' });
```

### `invertRatingCurveVolume` `function` `@experimental`

已知蓄水量 `volumeM3`，通过单调二分查找反算精确库水位海拔（米）。

```ts
function invertRatingCurveVolume(curve: BasinRatingCurve, volumeM3: number): number
```

源码定位: [`src/packages/scene/src/reservoir/hydrology-engine.ts#L364`](../../src/packages/scene/src/reservoir/hydrology-engine.ts#L364)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `curve` | `BasinRatingCurve` | 必填 | 流域库容曲线 |
| `volumeM3` | `number` | 必填 | 蓄水库容（m³） |

**返回值**: `number` — 对应海拔高程（米），钳位在 `[minElevationM, maxElevationM]`

**示例**:

```ts
const levelM = invertRatingCurveVolume(curve, 25_000_000);
```

### `isUnifiedCustomLayer` `function` `@experimental`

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

### `packTerrainFrameUniform` `function` `@internal`

Pack the shared per-frame `TerrainFrame` uniform once per frame (`416 bytes`, 104 floats).

```ts
function packTerrainFrameUniform(out: Float32Array, style: UnifiedStyle, opacity: number, polarHarmonics?: Float32Array): Float32Array
```

源码定位: [`src/packages/scene/src/unified-terrain-gpu.ts#L848`](../../src/packages/scene/src/unified-terrain-gpu.ts#L848)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `out` | `Float32Array` | 必填 | Destination Float32Array of length >= `TERRAIN_FRAME_FLOATS`. |
| `style` | `UnifiedStyle` | 必填 | Current frame camera, projection, and live terrain parameters. |
| `opacity` | `number` | 必填 | Layer opacity in [0, 1]. |
| `polarHarmonics` | `Float32Array` | 可选 | Optional 40-float North/South degree-2 harmonic coefficients for Web Mercator polar caps. |

**返回值**: `Float32Array` — The mutated `out` buffer.

**示例**:

```ts
packTerrainFrameUniform(frameBuf, style, 1)
```

### `packTerrainPatchParams` `function` `@internal`

Compute exact Float64 tile-center parameters and Split-Double anchor into a 32-float
`PatchParams` uniform buffer (`128 bytes`, 16-byte aligned).

```ts
function packTerrainPatchParams(out: Float32Array, tile: TileCoord, geographic: boolean, segments: number, uv: readonly [number, number, number] = [1, 0, 0], poleElevation: number = 0): Float32Array
```

源码定位: [`src/packages/scene/src/unified-terrain-gpu.ts#L725`](../../src/packages/scene/src/unified-terrain-gpu.ts#L725)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `out` | `Float32Array` | 必填 | Destination Float32Array of length >= 32. |
| `tile` | `TileCoord` | 必填 | XYZ tile coordinate. |
| `geographic` | `boolean` | 必填 | True for 2:1 geographic matrix, false for Web Mercator. |
| `segments` | `number` | 必填 | Grid cells along each edge. |
| `uv` | `readonly [number, number, number]` | 可选 | Optional imagery affine sub-rectangle `[scale, offsetX, offsetY]`. |
| `poleElevation` | `number` | 可选 | Optional raw unexaggerated elevation at ±90° in metres for Web Mercator polar caps. |

**返回值**: `Float32Array` — The mutated `out` buffer.

**示例**:

```ts
packTerrainPatchParams(buf, { z: 12, x: 3300, y: 1628 }, false, 32, [1, 0, 0])
```

### `releaseTerrainGpuPatch` `function` `@internal`

Release one GPU terrain patch's storage and uniform buffers back to L1 BufferPool.

```ts
function releaseTerrainGpuPatch(services: RenderResourceServices, gpu: TerrainGpuPatchResources): void
```

源码定位: [`src/packages/scene/src/unified-terrain-gpu.ts#L1483`](../../src/packages/scene/src/unified-terrain-gpu.ts#L1483)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `services` | `RenderResourceServices` | 必填 | L1 buffer pool owner. |
| `gpu` | `TerrainGpuPatchResources` | 必填 | Per-patch GPU resource bundle. |

**返回值**: `void`

**示例**:

```ts
releaseTerrainGpuPatch(services, patch.gpu)
```

### `riverCenterX` `function` `@experimental`

计算主河道中心线在给定纵向坐标 `y`（米）处的横向坐标 `x`（米）。
坝址核心段 `y ∈ [-260, 220]` 强制收束居中，确保大坝对称嵌合于最窄峡口；
上游库区与下游河谷呈现自然蜿蜒河湾。

```ts
function riverCenterX(yM: number): number
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L273`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L273)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `yM` | `number` | 必填 | 局部北向坐标（米），`> 0` 为上游，`< 0` 为下游 |

**返回值**: `number` — 主河槽中心线东向坐标 `x`（米）

**示例**:

```ts
const cx = riverCenterX(600);
```

### `sampleTerrainZLocal` `function` `@experimental`

在预计算的 256×256 网格上双线性采样局部地形高程 `zLocal`（米）。
超出 4 km × 4 km 范围返回 `null`，供 MapFull 地形碰撞与高程读数回退使用。

```ts
function sampleTerrainZLocal(terrain: CanyonTerrainData, xM: number, yM: number): number | null
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L693`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L693)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `terrain` | `CanyonTerrainData` | 必填 | 预构建峡谷地形数据 |
| `xM` | `number` | 必填 | 站点局部东向坐标（米） |
| `yM` | `number` | 必填 | 站点局部北向坐标（米） |

**返回值**: `number | null` — 局部高程 `zLocal`（米），越界或非法输入返回 `null`

**示例**:

```ts
const z = sampleTerrainZLocal(terrain, 0, 120);
```

### `siteLocalToGeodetic` `function` `@experimental`

将站点局部 ENU 平面坐标 `(xM, yM)` 换算为 WGS84 经纬度 `[lonDeg, latDeg]`。

```ts
function siteLocalToGeodetic(xM: number, yM: number): [number, number]
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L659`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L659)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `xM` | `number` | 必填 | 东向偏移（米） |
| `yM` | `number` | 必填 | 北向偏移（米） |

**返回值**: `[number, number]` — `[lonDeg, latDeg]` WGS84 经纬度（度）

**示例**:

```ts
const [lon, lat] = siteLocalToGeodetic(0, 0); // [102.905, 27.223]
```

### `unifiedTerrainPipeline` `function` `@internal`

Register the modular GPU vertex-displacement terrain WGSL modules with ShaderAssembler
and asynchronously retrieve/prewarm the cached Reversed-Z render pipeline.

```ts
function unifiedTerrainPipeline(services: RenderResourceServices): Promise<GPURenderPipeline>
```

源码定位: [`src/packages/scene/src/unified-terrain-gpu.ts#L1204`](../../src/packages/scene/src/unified-terrain-gpu.ts#L1204)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `services` | `RenderResourceServices` | 必填 | Shared L1/L2 device services. |

**返回值**: `Promise<GPURenderPipeline>` — Compiled WebGPU render pipeline whose

**示例**:

```ts
const pipeline = await unifiedTerrainPipeline(services)
```

### `CANYON_GRID_RESOLUTION` `const`

局部地形高程网格分辨率（256 × 256 顶点，130,050 三角形，约 15.69 m/格）。

```ts
const CANYON_GRID_RESOLUTION: 256 = 256
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L26`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L26)

### `CANYON_HALF_EXTENT_M` `const`

局部水文峡谷域半边长（米），总覆盖范围 4000 m × 4000 m。

```ts
const CANYON_HALF_EXTENT_M: 2000 = 2000.0
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L23`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L23)

### `CANYON_VERTEX_BYTES` `const`

地形顶点字节步幅（8 × 4 = 32 bytes）。

```ts
const CANYON_VERTEX_BYTES: number
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L32`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L32)

### `CANYON_VERTEX_FLOATS` `const`

地形顶点浮点步幅：[x, y, zLocal, nx, ny, nz, d8FlowNorm, basinMask]。

```ts
const CANYON_VERTEX_FLOATS: 8 = 8
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L29`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L29)

### `DAM_ARCH_RADIUS_M` `const`

拱形重力坝拱轴曲率半径（米）；拱顶在 (0, 0)，圆心在下游 (0, -380)，迎水面向上游 (+Y) 拱起。

```ts
const DAM_ARCH_RADIUS_M: 380 = 380.0
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L35`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L35)

### `DAM_CREST_LOCAL_Z` `const`

门机与静态大坝共用常量导出（供测试与渲染器读取）。

```ts
const DAM_CREST_LOCAL_Z: number
```

源码定位: [`src/packages/scene/src/reservoir/dam-geometry.ts#L1426`](../../src/packages/scene/src/reservoir/dam-geometry.ts#L1426)

### `DAM_FLIP_BUCKET_LOCAL_Z` `const`

```ts
const DAM_FLIP_BUCKET_LOCAL_Z: number
```

源码定位: [`src/packages/scene/src/reservoir/dam-geometry.ts#L1428`](../../src/packages/scene/src/reservoir/dam-geometry.ts#L1428)

### `DAM_HALF_SPAN_M` `const`

大坝横跨峡谷半弧弦跨度（米）；左右坝肩延伸至 ±248 m，深嵌两岸陡峭山体。

```ts
const DAM_HALF_SPAN_M: 248 = 248.0
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L38`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L38)

### `DAM_PICK_BODY` `const`

GPU Color-ID 局部拾取 Token：拱形混凝土大坝主体。

```ts
const DAM_PICK_BODY: 1 = 1
```

源码定位: [`src/packages/scene/src/reservoir/dam-geometry.ts#L51`](../../src/packages/scene/src/reservoir/dam-geometry.ts#L51)

### `DAM_PICK_CREST_CRANE` `const`

GPU Color-ID 局部拾取 Token：坝顶交通桥与门式启闭机。

```ts
const DAM_PICK_CREST_CRANE: 3 = 3
```

源码定位: [`src/packages/scene/src/reservoir/dam-geometry.ts#L55`](../../src/packages/scene/src/reservoir/dam-geometry.ts#L55)

### `DAM_PICK_GATE_BASE` `const`

GPU Color-ID 局部拾取 Token 基址：#1–#5 孔弧形钢闸门（分别占用 11..15）。

```ts
const DAM_PICK_GATE_BASE: 11 = 11
```

源码定位: [`src/packages/scene/src/reservoir/dam-geometry.ts#L63`](../../src/packages/scene/src/reservoir/dam-geometry.ts#L63)

### `DAM_PICK_POWERHOUSE` `const`

GPU Color-ID 局部拾取 Token：坝后水电站厂房与压力钢管。

```ts
const DAM_PICK_POWERHOUSE: 4 = 4
```

源码定位: [`src/packages/scene/src/reservoir/dam-geometry.ts#L57`](../../src/packages/scene/src/reservoir/dam-geometry.ts#L57)

### `DAM_PICK_RESERVOIR_WATER` `const`

GPU Color-ID 局部拾取 Token：上游水库水体。

```ts
const DAM_PICK_RESERVOIR_WATER: 16 = 16
```

源码定位: [`src/packages/scene/src/reservoir/dam-geometry.ts#L65`](../../src/packages/scene/src/reservoir/dam-geometry.ts#L65)

### `DAM_PICK_SPILLWAY` `const`

GPU Color-ID 局部拾取 Token：5 孔 WES 溢流坝段与挑流鼻坎。

```ts
const DAM_PICK_SPILLWAY: 2 = 2
```

源码定位: [`src/packages/scene/src/reservoir/dam-geometry.ts#L53`](../../src/packages/scene/src/reservoir/dam-geometry.ts#L53)

### `DAM_PICK_STAFF_GAUGE` `const`

GPU Color-ID 局部拾取 Token：上游水位标尺塔。

```ts
const DAM_PICK_STAFF_GAUGE: 6 = 6
```

源码定位: [`src/packages/scene/src/reservoir/dam-geometry.ts#L61`](../../src/packages/scene/src/reservoir/dam-geometry.ts#L61)

### `DAM_PICK_STILLING_BASIN` `const`

GPU Color-ID 局部拾取 Token：下游消力池护坦与导墙。

```ts
const DAM_PICK_STILLING_BASIN: 5 = 5
```

源码定位: [`src/packages/scene/src/reservoir/dam-geometry.ts#L59`](../../src/packages/scene/src/reservoir/dam-geometry.ts#L59)

### `DAM_PICK_TAILWATER` `const`

GPU Color-ID 局部拾取 Token：下游尾水河道。

```ts
const DAM_PICK_TAILWATER: 17 = 17
```

源码定位: [`src/packages/scene/src/reservoir/dam-geometry.ts#L67`](../../src/packages/scene/src/reservoir/dam-geometry.ts#L67)

### `DAM_RADIAL_GATE_HEIGHT_M` `const`

```ts
const DAM_RADIAL_GATE_HEIGHT_M: 21
```

源码定位: [`src/packages/scene/src/reservoir/dam-geometry.ts#L1429`](../../src/packages/scene/src/reservoir/dam-geometry.ts#L1429)

### `DAM_SPILLWAY_CREST_LOCAL_Z` `const`

```ts
const DAM_SPILLWAY_CREST_LOCAL_Z: number
```

源码定位: [`src/packages/scene/src/reservoir/dam-geometry.ts#L1427`](../../src/packages/scene/src/reservoir/dam-geometry.ts#L1427)

### `DAM_TOTAL_PICK_TOKENS` `const`

水库大坝图层向 MapFull 申请的局部拾取 Token 总数。

```ts
const DAM_TOTAL_PICK_TOKENS: 20 = 20
```

源码定位: [`src/packages/scene/src/reservoir/dam-geometry.ts#L69`](../../src/packages/scene/src/reservoir/dam-geometry.ts#L69)

### `DAM_VERTEX_BYTES` `const`

大坝网格顶点字节步幅（40 bytes）。

```ts
const DAM_VERTEX_BYTES: number
```

源码定位: [`src/packages/scene/src/reservoir/dam-geometry.ts#L29`](../../src/packages/scene/src/reservoir/dam-geometry.ts#L29)

### `DAM_VERTEX_FLOATS` `const`

大坝网格交错顶点浮点步幅：`[x, y, zLocal, nx, ny, nz, u, v, materialId, partToken]`。

```ts
const DAM_VERTEX_FLOATS: 10 = 10
```

源码定位: [`src/packages/scene/src/reservoir/dam-geometry.ts#L26`](../../src/packages/scene/src/reservoir/dam-geometry.ts#L26)

### `EFFECTIVE_WATERSHED_AREA_M2` `const`

汇入本峡谷水库的上游集水区等效产流面积（m²，220 km²）。
视觉渲染的 4 km × 4 km 高精峡谷位于该 220 km² 山地流域出口，
使中暴雨（80–160 mm/h）产生真实量级入库洪水并与 5 孔大坝泄流能力相匹配。

```ts
const EFFECTIVE_WATERSHED_AREA_M2: 220000000 = 220_000_000.0
```

源码定位: [`src/packages/scene/src/reservoir/hydrology-engine.ts#L75`](../../src/packages/scene/src/reservoir/hydrology-engine.ts#L75)

### `ELEV_CHECK_FLOOD_M` `const`

校核洪水位海拔高程（米，对应 zLocal = 167 m）。

```ts
const ELEV_CHECK_FLOOD_M: 567 = 567.0
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L59`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L59)

### `ELEV_DAM_CREST_M` `const`

大坝坝顶交通桥海拔高程（米，对应 zLocal = 175 m）。

```ts
const ELEV_DAM_CREST_M: 575 = 575.0
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L62`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L62)

### `ELEV_DEAD_LEVEL_M` `const`

死水位海拔高程（米，对应 zLocal = 75 m；深孔发电进水口下限）。

```ts
const ELEV_DEAD_LEVEL_M: 475 = 475.0
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L44`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L44)

### `ELEV_FLIP_BUCKET_M` `const`

溢流表孔挑流鼻坎出口海拔高程（米，对应 zLocal = 74 m）。

```ts
const ELEV_FLIP_BUCKET_M: 474 = 474.0
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L47`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L47)

### `ELEV_FLOOD_LIMIT_M` `const`

汛期防洪限制水位海拔高程（米，对应 zLocal = 135 m）。

```ts
const ELEV_FLOOD_LIMIT_M: 535 = 535.0
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L53`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L53)

### `ELEV_NORMAL_POOL_M` `const`

兴利正常蓄水位海拔高程（米，对应 zLocal = 155 m）。

```ts
const ELEV_NORMAL_POOL_M: 555 = 555.0
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L56`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L56)

### `ELEV_RIVERBED_M` `const`

坝基河床海拔高程（米，对应 zLocal = 30 m）。

```ts
const ELEV_RIVERBED_M: 430 = 430.0
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L41`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L41)

### `ELEV_SPILLWAY_CREST_M` `const`

5 孔 WES 溢流堰顶海拔高程（米，对应 zLocal = 118 m）。

```ts
const ELEV_SPILLWAY_CREST_M: 518 = 518.0
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L50`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L50)

### `ELEV_TAILWATER_BASE_M` `const`

下游消力池枯水基准尾水位海拔高程（米，对应 zLocal = 36 m）。

```ts
const ELEV_TAILWATER_BASE_M: 436 = 436.0
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L65`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L65)

### `FLIP_BUCKET_ANGLE_RAD` `const`

挑流鼻坎上翘挑角（弧度，28°）。

```ts
const FLIP_BUCKET_ANGLE_RAD: number
```

源码定位: [`src/packages/scene/src/reservoir/hydrology-engine.ts#L56`](../../src/packages/scene/src/reservoir/hydrology-engine.ts#L56)

### `GRAVITY_MS2` `const`

重力加速度（m/s²）。

```ts
const GRAVITY_MS2: 9.80665 = 9.80665
```

源码定位: [`src/packages/scene/src/reservoir/hydrology-engine.ts#L29`](../../src/packages/scene/src/reservoir/hydrology-engine.ts#L29)

### `MAX_HYDRO_TIME_SCALE` `const`

```ts
const MAX_HYDRO_TIME_SCALE: 600 = 600.0
```

源码定位: [`src/packages/scene/src/reservoir/hydrology-engine.ts#L112`](../../src/packages/scene/src/reservoir/hydrology-engine.ts#L112)

### `MAX_RAIN_INTENSITY_MMH` `const`

降雨强度上限（mm/h，对应特大暴雨极值）。

```ts
const MAX_RAIN_INTENSITY_MMH: 220 = 220.0
```

源码定位: [`src/packages/scene/src/reservoir/hydrology-engine.ts#L108`](../../src/packages/scene/src/reservoir/hydrology-engine.ts#L108)

### `MIN_HYDRO_TIME_SCALE` `const`

水文演进倍率允许范围 [1×, 600×]。

```ts
const MIN_HYDRO_TIME_SCALE: 1 = 1.0
```

源码定位: [`src/packages/scene/src/reservoir/hydrology-engine.ts#L111`](../../src/packages/scene/src/reservoir/hydrology-engine.ts#L111)

### `RADIAL_GATE_MAX_ROTATION_RAD` `const`

弧形闸门全开最大绕铰轴旋转角（弧度，约 54°，完全脱离急流水面）。

```ts
const RADIAL_GATE_MAX_ROTATION_RAD: number
```

源码定位: [`src/packages/scene/src/reservoir/dam-geometry.ts#L107`](../../src/packages/scene/src/reservoir/dam-geometry.ts#L107)

### `RESERVOIR_BASE_DATUM_M` `const`

显示海拔基准偏移（米）。
MapFull 全局地球基准面位于 zLocal = 0；局部峡谷外缘平滑羽化至 zLocal = 0，
而河床置于 zLocal = 30 m（对应海拔 430 m），从而彻底避免边缘断崖与地球椭球穿透河床。

```ts
const RESERVOIR_BASE_DATUM_M: 400 = 400.0
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L20`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L20)

### `RESERVOIR_SITE_ORIGIN` `const`

案例场景 WGS84 地理锚点 [lonDeg, latDeg]（西南金沙江典型高山深切峡谷段）。

```ts
const RESERVOIR_SITE_ORIGIN: readonly [number, number]
```

源码定位: [`src/packages/scene/src/reservoir/canyon-terrain.ts#L13`](../../src/packages/scene/src/reservoir/canyon-terrain.ts#L13)

### `SPILLWAY_BAY_PITCH_M` `const`

相邻溢流孔中心沿拱弧间距（米，14 m 净宽 + 4.6 m 闸墩 = 18.6 m）。

```ts
const SPILLWAY_BAY_PITCH_M: number
```

源码定位: [`src/packages/scene/src/reservoir/dam-geometry.ts#L92`](../../src/packages/scene/src/reservoir/dam-geometry.ts#L92)

### `SPILLWAY_GATE_COUNT` `const`

泄洪表孔数量（5 孔独立弧形钢闸门）。

```ts
const SPILLWAY_GATE_COUNT: 5 = 5
```

源码定位: [`src/packages/scene/src/reservoir/hydrology-engine.ts#L32`](../../src/packages/scene/src/reservoir/hydrology-engine.ts#L32)

### `SPILLWAY_GATE_MAX_OPENING_M` `const`

单孔弧形闸门最大垂直开启高度（米）。

```ts
const SPILLWAY_GATE_MAX_OPENING_M: 18 = 18.0
```

源码定位: [`src/packages/scene/src/reservoir/hydrology-engine.ts#L38`](../../src/packages/scene/src/reservoir/hydrology-engine.ts#L38)

### `SPILLWAY_GATE_WIDTH_M` `const`

单孔泄洪表孔净宽（米）。

```ts
const SPILLWAY_GATE_WIDTH_M: 14 = 14.0
```

源码定位: [`src/packages/scene/src/reservoir/hydrology-engine.ts#L35`](../../src/packages/scene/src/reservoir/hydrology-engine.ts#L35)

### `A11yManager` `interface`

无障碍管理器接口。

```ts
interface A11yManager
```

源码定位: [`src/packages/scene/src/a11y.ts#L60`](../../src/packages/scene/src/a11y.ts#L60)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `enableKeyboardNavigation` | `method` | `enableKeyboardNavigation(enabled?: boolean): void` | 开关键盘导航（注册/移除全局 keydown 监听）。 |
| `isKeyboardNavigationEnabled` | `method` | `isKeyboardNavigationEnabled(): boolean` | 当前是否启用键盘导航。 |
| `keyMap` | `property` | `readonly keyMap: A11yKeyMap` | 当前键位映射（只读视图；修改请用 setKeyMap）。 |
| `setKeyMap` | `method` | `setKeyMap(partial: A11yKeyMap): void` | 合并覆盖默认键位（未指定的键保留默认）。 |
| `setAriaLabel` | `method` | `setAriaLabel(controlId: string, label: string): void` | 为逻辑控件设置可访问名称（写入内部表并刷新 live region 提示）。 |
| `setAriaDescription` | `method` | `setAriaDescription(controlId: string, description: string): void` | 为逻辑控件设置详细描述。 |
| `announceViewChange` | `method` | `announceViewChange(message: string): void` | 向屏幕阅读器播报视图变化（例如飞行动画结束）。 |
| `announceFeature` | `method` | `announceFeature(feature: Feature): void` | 播报要素摘要并加入焦点环列表。 |
| `focusedFeature` | `property` | `readonly focusedFeature: Feature \| null` | 当前键盘焦点对应的要素（由 focusNext/focusPrevious 驱动）。 |
| `focusNext` | `method` | `focusNext(): boolean` | 焦点移到下一个已播报要素（环形）。 |
| `focusPrevious` | `method` | `focusPrevious(): boolean` | 焦点移到上一个已播报要素（环形）。 |
| `enableHighContrast` | `method` | `enableHighContrast(enabled: boolean): void` | 开关高对比样式（在 documentElement 上挂 class）。 |
| `isHighContrastEnabled` | `method` | `isHighContrastEnabled(): boolean` | 是否已启用高对比。 |
| `prefersReducedMotion` | `method` | `prefersReducedMotion(): boolean` | 用户系统是否偏好减少动效（matchMedia）。 |

**示例**:

```ts
const a11y = createA11yManager();
a11y.enableKeyboardNavigation(true);
```

### `Animation` `interface`

动画对外句柄：可查询进度、暂停/恢复/取消/反向，await `finished`。

```ts
interface Animation
```

源码定位: [`src/packages/scene/src/animation.ts#L79`](../../src/packages/scene/src/animation.ts#L79)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 动画实例唯一 ID（UUID 或时间戳随机串）。 |
| `state` | `property` | `readonly state: 'pending' \| 'running' \| 'paused' \| 'finished' \| 'cancelled'` | 状态机：`pending`（仅延迟阶段）→`running`→`finished` \| `cancelled`；`paused` 为运行中暂停。 |
| `progress` | `property` | `readonly progress: number` | 线性进度 [0,1]（已含缓动前的归一化时间，再经 easing 映射前的 t）。  finished/cancelled 后分别固定为 1 或 0（取消为当前瞬时进度快照）。 |
| `pause` | `method` | `pause(): void` | 暂停动画（仅 `running` 有效）。 |
| `resume` | `method` | `resume(): void` | 从 `paused` 恢复为 `running`。 |
| `cancel` | `method` | `cancel(): void` | 取消动画并进入 `cancelled`，`finished` resolve。 |
| `reverse` | `method` | `reverse(): void` | 反转播放方向：从当前值折返向另一端；保持时长剩余比例一致（MVP 近似）。 |
| `finished` | `property` | `readonly finished: Promise<void>` | 动画结束（完成、取消）时 resolve 的 Promise。 |

**示例**:

```ts
const a = manager.animateProperty(obj, 'opacity', 0, 1, { duration: 400 });
a.finished.then(() => console.log('done'));
```

### `AnimationManager` `interface`

全局动画与场景时钟管理器。

```ts
interface AnimationManager
```

源码定位: [`src/packages/scene/src/animation.ts#L142`](../../src/packages/scene/src/animation.ts#L142)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `setCameraController` | `method` | `setCameraController(controller: CameraController \| null): void` | 绑定用于 `flyTo` 的相机控制器；`null` 表示未绑定。 |
| `animateProperty` | `method` | `animateProperty(target: Record<string, unknown>, property: string, from: number, to: number, options?: AnimationOptions): Animation` | 对对象上的数值属性做补间动画。 |
| `flyTo` | `method` | `flyTo(options: Parameters<CameraController['flyTo']>[0]): CameraAnimation` | 委托 `CameraController.flyTo`；需先 `setCameraController`。 |
| `setClock` | `method` | `setClock(seconds: number): void` | 将场景时钟绝对时间设为指定秒（非负有限）。 |
| `clock` | `property` | `readonly clock: { readonly currentTime: number; readonly multiplier: number; readonly isPlaying: boolean; }` | 只读时钟视图：当前时间（秒）、倍速、是否播放。 |
| `playClock` | `method` | `playClock(): void` | 开始或继续时钟推进。 |
| `pauseClock` | `method` | `pauseClock(): void` | 暂停时钟（不修改 currentTime）。 |
| `update` | `method` | `update(deltaTime: number): void` | 每帧调用：推进所有属性动画与全局时钟。 |
| `getAnimation` | `method` | `getAnimation(id: string): Animation \| undefined` | 按 ID 获取动画句柄（若不存在则 undefined）。 |
| `getActiveAnimations` | `method` | `getActiveAnimations(): readonly Animation[]` | 当前未处于 `finished`/`cancelled` 的动画列表（含 `pending`/`paused`）。 |
| `cancelAll` | `method` | `cancelAll(): void` | 取消所有由本管理器创建的属性动画（不影响已委托的 CameraAnimation）。 |

**示例**:

```ts
const m = createAnimationManager();
m.setCameraController(camera);
m.flyTo({ zoom: 12, duration: 800 });
```

### `AnimationOptions` `interface`

属性动画的可选参数。

```ts
interface AnimationOptions
```

源码定位: [`src/packages/scene/src/animation.ts#L45`](../../src/packages/scene/src/animation.ts#L45)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `duration` | `property` | `readonly duration?: number` | 单次动画时长（毫秒）。 必须为正有限数；非法时回退为 `DEFAULT_DURATION_MS`。 单位：毫秒（ms）。 |
| `easing` | `property` | `readonly easing?: EasingFunction` | 缓动函数；省略则为线性插值。 输入为归一化时间 t∈[0,1]。 |
| `delay` | `property` | `readonly delay?: number` | 开始补间前的延迟（毫秒）。 延迟期间状态为 `pending`；非负有限数，否则视为 0。 |
| `loop` | `property` | `readonly loop?: boolean \| number` | 是否循环：`true` 为无限循环；有限正整数为剩余重复次数；`false`/0 为不循环。 每次循环重新从 from→to 播放。 |

**示例**:

```ts
const opts: AnimationOptions = { duration: 500, easing: (t) => t * t, delay: 100, loop: false };
```

### `AntiMeridianHandler` `interface`

剖分与归一化门面：线/面在 ±180° 处切分，瓦片/经度包装。

```ts
interface AntiMeridianHandler
```

源码定位: [`src/packages/scene/src/antimeridian.ts#L32`](../../src/packages/scene/src/antimeridian.ts#L32)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `normalizeLongitude` | `method` | `normalizeLongitude(lonDeg: number): number` | 将经度包装到半开区间 [-180, 180)（180° 映射为 -180°）。 |
| `normalizeTileCoord` | `method` | `normalizeTileCoord(coord: TileCoord): TileCoord` | 将瓦片 x 索引包装到当前 z 的有效列范围 [0, 2^z - 1]。 |
| `getWorldCopies` | `method` | `getWorldCopies(viewBounds: BBox2D): readonly number[]` | 根据视域经纬度范围计算需要重复绘制的世界副本偏移（度）。 偏移量用于将 [-180,180] 主世界平移 k×360°。 |
| `splitGeometry` | `method` | `splitGeometry(geometry: Geometry): readonly Geometry[]` | 剖分 GeoJSON 几何：跨 ±180° 的 LineString/Polygon 等切分为多块。 |
| `splitFeatures` | `method` | `splitFeatures(features: readonly Feature[]): readonly Feature[]` | 对要素数组逐个剖分几何并展开为一维数组。 |

**示例**:

```ts
const h = createAntiMeridianHandler();
const lon = h.normalizeLongitude(190);
```

### `BasinRatingCurve` `interface`

单个高程切片的真实流域库容-面积查找表。

```ts
interface BasinRatingCurve
```

源码定位: [`src/packages/scene/src/reservoir/hydrology-engine.ts#L144`](../../src/packages/scene/src/reservoir/hydrology-engine.ts#L144)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `minElevationM` | `property` | `readonly minElevationM: number` | 最低起始海拔（米，等于河床高程 430 m）。 |
| `maxElevationM` | `property` | `readonly maxElevationM: number` | 最高海拔（米，等于坝顶高程 575 m）。 |
| `stepM` | `property` | `readonly stepM: number` | 切片间隔（米，默认 1.0 m）。 |
| `volumesM3` | `property` | `readonly volumesM3: Float64Array` | 各切片对应的累计库容（m³），严格单调非减。 |
| `areasM2` | `property` | `readonly areasM2: Float64Array` | 各切片对应的水面水平投影面积（m²），严格单调非减。 |

### `CanyonTerrainData` `interface`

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

### `CompiledStyle` `interface`

编译后的样式着色器片段与元数据。

```ts
interface CompiledStyle
```

源码定位: [`src/packages/scene/src/style-engine.ts#L36`](../../src/packages/scene/src/style-engine.ts#L36)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `wgslCode` | `property` | `readonly wgslCode: string` | 生成的 WGSL 源码片段（包含一个可调用入口函数）。 |
| `uniformValues` | `property` | `readonly uniformValues: Readonly<Record<string, number \| number[]>>` | 与 WGSL 对应的 CPU 侧 uniform 常量快照（MVP 可能为空）。 |
| `isConstant` | `property` | `readonly isConstant: boolean` | 若表达式无 zoom/feature 依赖，则为 true，可跳过每帧求值。 |
| `dependsOnZoom` | `property` | `readonly dependsOnZoom: boolean` | 表达式是否引用 zoom 或 interpolate 依赖 zoom。 |
| `dependsOnFeature` | `property` | `readonly dependsOnFeature: boolean` | 表达式是否包含 get/feature 相关依赖。 |
| `requiredAttributes` | `property` | `readonly requiredAttributes: readonly string[]` | 顶点/实例所需属性名列表（供 ShaderAssembler 绑定）。 |

### `DamModelBundle` `interface`

完整大坝三维工程模型集合（静态主坝 + 可旋转单扇闸门原型 + 可移动门机 + 5 孔泄槽挑流带）。

```ts
interface DamModelBundle
```

源码定位: [`src/packages/scene/src/reservoir/dam-geometry.ts#L150`](../../src/packages/scene/src/reservoir/dam-geometry.ts#L150)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `staticDamMesh` | `property` | `readonly staticDamMesh: PackedIndexedMesh` | 静态主体网格（主拱坝、溢流堰、6 闸墩、坝顶桥、护栏灯柱、厂房与钢管、消力池、标尺塔）。 |
| `radialGateLocalMesh` | `property` | `readonly radialGateLocalMesh: PackedIndexedMesh` | 单扇弧形钢闸门局部空间网格（原点位于支铰轴，围绕局部 X 轴旋转即可真实启闭）。 |
| `gantryCraneLocalMesh` | `property` | `readonly gantryCraneLocalMesh: PackedIndexedMesh` | 坝顶黄色门式启闭机局部空间网格（原点位于坝顶轨道中心，可沿拱轴平移）。 |
| `spillwayWaterRibbonMesh` | `property` | `readonly spillwayWaterRibbonMesh: PackedIndexedMesh` | 5 孔泄槽高速急流 + 抛物线挑流水舌共享基础网格。 `meta.x = bayIndex (0..4)`，`meta.y = isBallisticJet (0 = 贴壁泄槽, 1 = 自由挑流抛物线)`。 |
| `bays` | `property` | `readonly bays: readonly SpillwayBayDescriptor[]` | 5 孔溢流表孔支铰与鼻坎出口完整运动学描述符。 |

### `DamReservoirLayerOptions` `interface`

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

### `FeatureStateManager` `interface`

FeatureStateManager 公共接口。

```ts
interface FeatureStateManager
```

源码定位: [`src/packages/scene/src/feature-state.ts#L71`](../../src/packages/scene/src/feature-state.ts#L71)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `setState` | `method` | `setState(sourceId: string, featureId: string \| number, patch: Readonly<Record<string, unknown>>): void` | 为单个要素设置/合并状态（浅合并一层键）。 |
| `removeState` | `method` | `removeState(sourceId: string, featureId: string \| number): boolean` | 移除某要素的全部状态跟踪。 |
| `getState` | `method` | `getState(sourceId: string, featureId: string \| number): Readonly<Record<string, unknown>> \| undefined` | 读取某要素当前完整状态快照。 |
| `setStates` | `method` | `setStates(updates: readonly FeatureStateBatchItem[]): void` | 批量设置状态（每个要素独立浅合并）。 |
| `clearStates` | `method` | `clearStates(sourceId?: string): void` | 清空全部或指定数据源的状态。 |
| `uploadStatesToGPU` | `method` | `uploadStatesToGPU(uploader: GPUUploaderLike): BufferHandleLike` | 将当前全部状态序列化并上传到 GPU（供 compute/shader 读取）。 |
| `onStateChange` | `method` | `onStateChange(handler: FeatureStateChangeHandler): () => void` | 订阅状态变更。 |
| `trackedFeatureCount` | `property` | `readonly trackedFeatureCount: number` | 当前跟踪的 (source, feature) 对数量。 |

### `GeoJSONSource` `interface`

单个源的一次加载。不同代次有各自的请求号和取消信号。

```ts
interface GeoJSONSource
```

源码定位: [`src/packages/scene/src/geojson-source.ts#L5`](../../src/packages/scene/src/geojson-source.ts#L5)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `data` | `property` | `readonly data?: ParsedGeoJSON` | URL 下载、解析和点索引全部完成前不发布部分数据。 |
| `ready` | `property` | `readonly ready: Promise<ParsedGeoJSON>` | 所有引用同一源的图层共用该任务。 |
| `dispose` | `method` | `dispose(): void` | 同时取消网络和 Worker 工作。 |

### `GlobeEffectsStatsInput` `interface`

Actual inputs supplied by the composition root; no GPU ownership crosses this boundary.

```ts
interface GlobeEffectsStatsInput
```

源码定位: [`src/packages/scene/src/globe-effects-stats.ts#L8`](../../src/packages/scene/src/globe-effects-stats.ts#L8)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `assets` | `property` | `readonly assets?: readonly GlobeEffectsAssetStats[]` | Built-in asset owners; these do not invent additional draw/pass measurements. |
| `device` | `property` | `readonly device: DeviceRecoveryStatus` | Current base-device generation state. |
| `requestedQuality` | `property` | `readonly requestedQuality: GlobeEffectsQuality` | User's requested effect sampling quality. |
| `effectiveQuality` | `property` | `readonly effectiveQuality: GlobeEffectsQuality \| null` | Actual quality of active built-in sampling algorithms; null until such an algorithm is active. |
| `renderScale` | `property` | `readonly renderScale: number` | Actual surface resolution scale. |
| `states` | `property` | `readonly states: readonly GlobeEffectsPassState[]` | Current effect-owner states, including pending and suspended entries. |
| `frame` | `property` | `readonly frame: FrameStats \| undefined` | Latest submitted measurements, absent before initialization. |
| `graphMemoryBytes` | `property` | `readonly graphMemoryBytes: number` | Live additional HDR targets owned by the graph. |

### `GlyphManager` `interface`

MSDF 字形管理器：注册字体、查询字形、Unicode 块加载、文本 shaping。

```ts
interface GlyphManager
```

源码定位: [`src/packages/scene/src/glyph-manager.ts#L154`](../../src/packages/scene/src/glyph-manager.ts#L154)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `registerFont` | `method` | `registerFont(name: string, options?: { readonly urlTemplate?: string }): void` | 注册或更新字体栈元数据（不下载二进制）。 |
| `getGlyph` | `method` | `getGlyph(fontName: string, codePoint: number): GlyphMetrics \| null` | 查询单个码位度量；MVP 恒返回 null。 |
| `getGlyphs` | `method` | `getGlyphs(fontName: string, codePoints: readonly number[]): readonly (GlyphMetrics \| null)[]` | 批量查询码位度量；MVP 全为 null。 |
| `isBlockLoaded` | `method` | `isBlockLoaded(fontName: string, block: UnicodeBlock): boolean` | 某 Unicode 块是否已加载（MVP：loadBlock 后即为 true）。 |
| `loadBlock` | `method` | `loadBlock(fontName: string, block: UnicodeBlock): Promise<void>` | 异步加载某 Unicode 块（MVP：无 I/O，立即 resolve）。 |
| `shape` | `method` | `shape(fontName: string, text: string, fontSize: number): ShapedTextResult` | 将文本 shaping 为字形四边形序列（MVP：空四边形 + 估算宽高）。 |
| `atlas` | `property` | `readonly atlas: TextureHandleLike \| null` | 当前 MSDF 图集纹理句柄；未分配时为 null。 |
| `atlasSize` | `property` | `readonly atlasSize: AtlasSize` | 图集像素尺寸；未创建时为 {0,0}。 |
| `stats` | `property` | `readonly stats: GlyphManagerStats` | 统计信息。 |

**示例**:

```ts
const gm = createGlyphManager();
gm.registerFont('sans', { urlTemplate: 'https://x/{name}.woff2' });
```

### `GlyphMetrics` `interface`

单个码位的 MSDF 图集度量信息。

```ts
interface GlyphMetrics
```

源码定位: [`src/packages/scene/src/glyph-manager.ts#L31`](../../src/packages/scene/src/glyph-manager.ts#L31)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `codePoint` | `property` | `readonly codePoint: number` | Unicode 码位（标量值）。 |
| `width` | `property` | `readonly width: number` | 字形位图/距离场在图集中的像素宽度。 |
| `height` | `property` | `readonly height: number` | 字形位图/距离场在图集中的像素高度。 |
| `bearingX` | `property` | `readonly bearingX: number` | 水平 bearing（基线左侧偏移，像素）。 |
| `bearingY` | `property` | `readonly bearingY: number` | 垂直 bearing（基线到字形顶部，像素）。 |
| `advance` | `property` | `readonly advance: number` | 前进宽度（水平 advance，像素）。 |
| `atlasRegion` | `property` | `readonly atlasRegion: { readonly u0: number; readonly v0: number; readonly u1: number; readonly v1: number }` | 图集 UV 包围盒（归一化 0~1）。 |

**示例**:

```ts
const m: GlyphMetrics = {
  codePoint: 0x4e2d,
  width: 20,
  height: 22,
  bearingX: 1,
  bearingY: 18,
  advance: 21,
  atlasRegion: { u0: 0, v0: 0, u1: 0.1, v1: 0.1 },
};
```

### `HydrographSample` `interface`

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

### `HydrologyEngineOptions` `interface`

水文引擎初始化配置选项。

```ts
interface HydrologyEngineOptions
```

源码定位: [`src/packages/scene/src/reservoir/hydrology-engine.ts#L260`](../../src/packages/scene/src/reservoir/hydrology-engine.ts#L260)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `initialLevelM` | `property` | `readonly initialLevelM?: number` | 初始库水位海拔（米，默认 526.0 m，略高于 518 m 堰顶，便于快速演示蓄水与开闸泄洪）。 |
| `initialPreset` | `property` | `readonly initialPreset?: ReservoirScenarioPreset` | 初始工况预设（默认 `'rain-impound'`）。 |
| `hydroTimeScale` | `property` | `readonly hydroTimeScale?: number` | 初始水文倍率（默认 120×）。 |
| `watershedAreaM2` | `property` | `readonly watershedAreaM2?: number` | 流域等效产流面积覆盖值（m²，默认 `EFFECTIVE_WATERSHED_AREA_M2`）。 |

### `L4Context` `interface`

L4 全局初始化结果。

```ts
interface L4Context
```

源码定位: [`src/packages/scene/src/index.ts#L86`](../../src/packages/scene/src/index.ts#L86)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `featureState` | `property` | `readonly featureState: FeatureStateManager` |  |
| `antimeridian` | `property` | `readonly antimeridian: AntiMeridianHandler` |  |
| `glyphManager` | `property` | `readonly glyphManager: GlyphManager` |  |
| `styleEngine` | `property` | `readonly styleEngine: StyleEngine` |  |
| `labelManager` | `property` | `readonly labelManager: LabelManager` |  |
| `sourceManager` | `property` | `readonly sourceManager: SourceManager` |  |
| `animationManager` | `property` | `readonly animationManager: AnimationManager` |  |
| `spatialQuery` | `property` | `readonly spatialQuery: SpatialQuery` |  |
| `a11y` | `property` | `readonly a11y: A11yManager` |  |
| `layerManager` | `property` | `readonly layerManager: LayerManager` |  |
| `sceneGraph` | `property` | `readonly sceneGraph: SceneGraph` |  |

### `LabelManager` `interface`

全局标注管理器接口。

```ts
interface LabelManager
```

源码定位: [`src/packages/scene/src/label-manager.ts#L278`](../../src/packages/scene/src/label-manager.ts#L278)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `submitLabels` | `method` | `submitLabels(labels: readonly LabelSpec[]): void` | 提交本帧候选标注（覆盖上一轮提交内容）。 |
| `clearLabels` | `method` | `clearLabels(): void` | 清空候选标注与解析缓存。 |
| `resolve` | `method` | `resolve(camera: CameraState, viewport: Viewport): readonly PlacedLabel[]` | 根据当前相机与视口解析布局（MVP：优先级 + 轴对齐碰撞）。 |
| `config` | `property` | `config: LabelManagerConfig` | 读取/更新配置（浅合并）。 |
| `getLabelAt` | `method` | `getLabelAt(screenX: number, screenY: number): PlacedLabel \| null` | 在屏幕点拾取最上层命中标注（逆序查找）。 |
| `getVisibleLabels` | `method` | `getVisibleLabels(): readonly PlacedLabel[]` | 返回最近一次 resolve 的可见标注列表。 |
| `stats` | `property` | `readonly stats: LabelManagerStats` | 统计信息（只读视图）。 |

**示例**:

```ts
const lm = createLabelManager();
lm.submitLabels([spec]);
const placed = lm.resolve(camera, viewport);
```

### `LabelSpec` `interface`

标注输入规格：由 Layer / Worker 汇总后提交给 LabelManager。

```ts
interface LabelSpec
```

源码定位: [`src/packages/scene/src/label-manager.ts#L126`](../../src/packages/scene/src/label-manager.ts#L126)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 标注实例唯一 id（同帧内唯一）。 |
| `layerId` | `property` | `readonly layerId: string` | 所属图层 id。 |
| `featureId` | `property` | `readonly featureId: string \| number` | 关联要素 id（字符串或数值）。 |
| `text` | `property` | `readonly text: string` | 文本内容（空字符串仍合法，但不会产生可见字形）。 |
| `position` | `property` | `readonly position: readonly [number, number]` | 锚点位置（屏幕空间 CSS 像素），已由上游投影到屏幕。 [x, y]，原点为画布左上角。 |
| `anchor` | `property` | `readonly anchor: \| 'center' \| 'left' \| 'right' \| 'top' \| 'bottom' \| 'top-left' \| 'top-right' \| 'bottom-left' \| 'bottom-right'` | 文本锚点：决定 `position` 对应到包围盒哪一侧/中心。 - `center`：包围盒中心落在 position - `left`/`right`/`top`/`bottom`：相应边/角对齐 |
| `priority` | `property` | `readonly priority: number` | 优先级：数值越大越优先保留（碰撞时低优先级被剔除）。 范围建议 [0, 2^31)，默认 0。 |
| `placement` | `property` | `readonly placement: 'point' \| 'line' \| 'viewport'` | 布局模式：点标注 / 线标注 / 视口固定（MVP 仅 point 参与碰撞盒计算）。 |
| `offset` | `property` | `readonly offset: readonly [number, number]` | 在锚点基础上的额外像素偏移 [dx, dy]（CSS 像素）。 |
| `rotation` | `property` | `readonly rotation: number` | 顺时针旋转角（弧度）。MVP 碰撞仍按轴对齐盒近似（不计旋转扩展）。 |
| `allowOverlap` | `property` | `readonly allowOverlap: boolean` | 为 true 时始终放置（仍计入 visible，但不参与阻挡后续标注）。 为 false 时参与与已放置盒的碰撞检测。 |
| `optional` | `property` | `readonly optional?: Record<string, unknown>` | 扩展字段：如 `fontSize`、`scale`、`textField` 等。 `fontSize` 用于估算包围盒宽度/高度。 |

**示例**:

```ts
const spec: LabelSpec = {
  id: 'lbl-1',
  layerId: 'roads',
  featureId: 42,
  text: 'Main St',
  position: [400, 300],
  anchor: 'center',
  priority: 10,
  placement: 'point',
  offset: [0, 0],
  rotation: 0,
  allowOverlap: false,
  optional: { fontSize: 14 },
};
```

### `Layer` `interface`

图层抽象：生命周期、渲染编码、样式与可选空间查询。
所有具体图层（栅格、矢量、自定义）均实现此接口。

```ts
interface Layer
```

源码定位: [`src/packages/scene/src/scene-graph.ts#L84`](../../src/packages/scene/src/scene-graph.ts#L84)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 图层唯一 id（与样式文档中 `id` 一致） |
| `type` | `property` | `readonly type: string` | 图层类型（`raster` / `fill` / `custom` 等） |
| `source` | `property` | `readonly source: string` | 绑定的数据源 id |
| `projection` | `property` | `readonly projection: string` | 投影标识；`ui-overlay` 表示屏幕叠加 Pass |
| `visible` | `property` | `visible: boolean` | 是否参与渲染（false 时仍保留在树中，便于快速开关） |
| `opacity` | `property` | `opacity: number` | 不透明度，范围通常 [0, 1] |
| `zIndex` | `property` | `zIndex: number` | 同投影内排序主键（越大越靠上） |
| `onAdd` | `method` | `onAdd(context: any): void` | 图层加入场景时调用一次，可创建 GPU 资源。 |
| `whenReady` | `method` | `whenReady?(): Promise<void>` | 等待已挂载图层的异步资源准备完成。失败时拒绝，阻止地图提前宣告就绪。 |
| `onRemove` | `method` | `onRemove(): void` | 图层从场景移除时调用，应释放 GPU 资源。 |
| `onUpdate` | `method` | `onUpdate(deltaTime: number, camera: CameraState): void` | 每帧更新（动画、瓦片状态等）。 |
| `encode` | `method` | `encode(encoder: GPURenderPassEncoder, camera: CameraState): void` | 将绘制命令编码进当前 RenderPass。 |
| `encodePicking` | `method` | `encodePicking?(encoder: GPURenderPassEncoder, camera: CameraState): void` | 可选：拾取 Pass 编码（与主通道分离时） |
| `setData` | `method` | `setData?(data: any): void` | 可选：设置原始数据（GeoJSON、瓦片解码结果等） |
| `getData` | `method` | `getData?(): any` | 可选：读取当前数据引用 |
| `setPaintProperty` | `method` | `setPaintProperty(name: string, value: any): void` | 设置 paint 属性（样式规范 v8） |
| `setLayoutProperty` | `method` | `setLayoutProperty(name: string, value: any): void` | 设置 layout 属性 |
| `getPaintProperty` | `method` | `getPaintProperty(name: string): any` | 读取 paint 属性 |
| `getLayoutProperty` | `method` | `getLayoutProperty(name: string): any` | 读取 layout 属性 |
| `queryFeatures` | `method` | `queryFeatures?(bbox: BBox2D, filter?: FilterExpression): Feature[]` | 可选：包围盒内要素查询（CPU） |
| `queryRenderedFeatures` | `method` | `queryRenderedFeatures?(point: [number, number]): Feature[]` | 可选：屏幕点选查询 |
| `setFeatureState` | `method` | `setFeatureState?(featureId: string, state: Record<string, any>): void` | 可选：设置要素级状态（高亮等） |
| `getFeatureState` | `method` | `getFeatureState?(featureId: string): Record<string, any> \| undefined` | 可选：读取要素级状态 |
| `isLoaded` | `property` | `readonly isLoaded: boolean` | 数据是否已就绪（瓦片/解析完成） |
| `isTransparent` | `property` | `readonly isTransparent: boolean` | 是否包含半透明内容（用于合成排序提示） |
| `renderOrder` | `property` | `readonly renderOrder: number` | 全局渲染次序（通常由 LayerManager 与 zIndex 同步） |

### `LayerContext` `interface`

引擎注入上下文（MVP：引用为可选，便于无 GPU 单测）。
强类型模块就绪后可逐步收窄为具体类。

```ts
interface LayerContext
```

源码定位: [`src/packages/scene/src/layer-manager.ts#L77`](../../src/packages/scene/src/layer-manager.ts#L77)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `renderServices` | `property` | `readonly renderServices?: RenderResourceServices` | Typed rendering services borrowed from the owning scene resource scope. |
| `gpuDevice` | `property` | `readonly gpuDevice?: GPUDevice \| null` | 当前 WebGPU 设备（未创建管线时可为 null） |
| `canvasSize` | `property` | `readonly canvasSize?: readonly [number, number]` | 2D 画布或离屏表面尺寸提示（CSS 像素） |
| `services` | `property` | `readonly services?: Record<string, unknown>` | 扩展服务注册表（TileScheduler、WorkerPool 等） |
| `map` | `property` | `readonly map?: unknown` | 地图/引擎宿主引用（生命周期、事件总线） |

### `LayerManager` `interface`

图层管理器：注册类型、创建/删除图层、批量属性变更、订阅事件。

```ts
interface LayerManager
```

源码定位: [`src/packages/scene/src/layer-manager.ts#L93`](../../src/packages/scene/src/layer-manager.ts#L93)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `addLayer` | `method` | `addLayer(spec: LayerSpec): Layer` | 按规格添加图层；若已注册工厂则走工厂，否则使用默认桩图层。 |
| `removeLayer` | `method` | `removeLayer(id: string): void` | 移除图层并调用 `onRemove`。 |
| `getLayer` | `method` | `getLayer(id: string): Layer \| undefined` | 查询图层。 |
| `getLayers` | `method` | `getLayers(): Layer[]` | 返回所有图层（按 zIndex 升序，同 zIndex 按 id 字典序稳定排序）。 |
| `registerLayerType` | `method` | `registerLayerType(type: string, factory: LayerFactory): void` | 注册某 `type` 的工厂，后注册覆盖先注册。 |
| `setVisibility` | `method` | `setVisibility(id: string, visible: boolean): void` | 设置可见性并触发 `onLayerChanged('visible')`。 |
| `setOpacity` | `method` | `setOpacity(id: string, opacity: number): void` | 设置不透明度并触发 `onLayerChanged('opacity')`。 |
| `setZIndex` | `method` | `setZIndex(id: string, zIndex: number): void` | 设置 zIndex 并触发 `onLayerChanged('zIndex')`。 |
| `setFilter` | `method` | `setFilter(id: string, filter: FilterExpression \| null): void` | 设置过滤器并触发 `onLayerChanged('filter')`。 |
| `getFilter` | `method` | `getFilter(id: string): FilterExpression \| null` | 读取过滤器（未设置则为 null）。 |
| `setLayerOrder` | `method` | `setLayerOrder(ids: string[]): void` | 按当前 zIndex 顺序重排：传入的 id 数组为从底到顶的新顺序。 |
| `moveLayer` | `method` | `moveLayer(id: string, newIndex: number): void` | 将图层移动到全局顺序中的 `newIndex`（0=最底层）。 |
| `onLayerAdded` | `method` | `onLayerAdded(callback: (layer: Layer) => void): () => void` | 订阅图层添加。 |
| `onLayerRemoved` | `method` | `onLayerRemoved(callback: (layerId: string) => void): () => void` | 订阅图层移除。 |
| `onLayerChanged` | `method` | `onLayerChanged(callback: (layerId: string, property: string) => void): () => void` | 订阅图层属性变化。 |

### `LayerSpec` `interface`

图层规格（对标样式文档单层 + 运行时投影/可见性覆盖）。

```ts
interface LayerSpec
```

源码定位: [`src/packages/scene/src/layer-manager.ts#L42`](../../src/packages/scene/src/layer-manager.ts#L42)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 全局唯一图层 id |
| `type` | `property` | `readonly type: string` | 图层类型，用于查找 `registerLayerType` 注册的工厂 |
| `source` | `property` | `readonly source: string` | 数据源 id |
| `sourceLayer` | `property` | `readonly sourceLayer?: string` | MVT source-layer 名（矢量瓦片） |
| `projection` | `property` | `readonly projection?: string` | 投影 id；缺省为 `mercator`，UI 叠加可用 `ui-overlay` |
| `minZoom` | `property` | `readonly minZoom?: number` | 最小可见缩放级 |
| `maxZoom` | `property` | `readonly maxZoom?: number` | 最大可见缩放级 |
| `visible` | `property` | `readonly visible?: boolean` | 初始可见性 |
| `opacity` | `property` | `readonly opacity?: number` | 初始不透明度 [0,1] |
| `zIndex` | `property` | `readonly zIndex?: number` | 初始 zIndex |
| `filter` | `property` | `readonly filter?: FilterExpression` | 要素过滤器 |
| `paint` | `property` | `readonly paint?: Record<string, any>` | paint 属性表 |
| `layout` | `property` | `readonly layout?: Record<string, any>` | layout 属性表 |
| `metadata` | `property` | `readonly metadata?: Record<string, any>` | 任意元数据 |

### `PackedIndexedMesh` `interface`

打包好的索引三角形网格数据，可直接上传至 WebGPU GPUBuffer。

```ts
interface PackedIndexedMesh
```

源码定位: [`src/packages/scene/src/reservoir/dam-geometry.ts#L114`](../../src/packages/scene/src/reservoir/dam-geometry.ts#L114)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `vertices` | `property` | `readonly vertices: Float32Array` | 交错顶点数组（步幅 `DAM_VERTEX_FLOATS = 10` floats）。 |
| `indices` | `property` | `readonly indices: Uint32Array` | 三角形索引数组（CCW 外法向）。 |
| `vertexCount` | `property` | `readonly vertexCount: number` | 顶点数量。 |
| `indexCount` | `property` | `readonly indexCount: number` | 索引数量。 |

### `PlacedLabel` `interface`

解析后的屏幕标注：供渲染与拾取。

```ts
interface PlacedLabel
```

源码定位: [`src/packages/scene/src/label-manager.ts#L197`](../../src/packages/scene/src/label-manager.ts#L197)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 对应 LabelSpec.id。 |
| `screenBBox` | `property` | `readonly screenBBox: ScreenBBox2D` | 轴对齐屏幕包围盒（碰撞与拾取用）。 |
| `screenPosition` | `property` | `readonly screenPosition: readonly [number, number]` | 锚点屏幕坐标（含 offset 后）。 |
| `rotation` | `property` | `readonly rotation: number` | 旋转角（弧度）。 |
| `visible` | `property` | `readonly visible: boolean` | 是否参与显示（被碰撞剔除则为 false）。 |
| `glyphQuads` | `property` | `readonly glyphQuads: readonly GlyphQuad[]` | 字形四边形列表（MVP 可单四边形占位）。 |

**示例**:

```ts
const placed: PlacedLabel = {
  id: 'a',
  screenBBox: { minX: 0, minY: 0, maxX: 10, maxY: 10 },
  screenPosition: [5, 5],
  rotation: 0,
  visible: true,
  glyphQuads: [],
};
```

### `QueryOptions` `interface`

空间查询选项：限制图层、要素过滤器、数量上限、几何容差。

```ts
interface QueryOptions
```

源码定位: [`src/packages/scene/src/spatial-query.ts#L22`](../../src/packages/scene/src/spatial-query.ts#L22)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `layers` | `property` | `readonly layers?: readonly string[]` | 仅在这些图层 ID 内查询；省略表示“全部图层”（由后续实现解析样式栈）。 |
| `filter` | `property` | `readonly filter?: FilterExpression` | MapLibre 风格过滤器表达式；省略表示不过滤属性。 |
| `limit` | `property` | `readonly limit?: number` | 最大返回要素条数；非正或 NaN 时由实现回退为安全默认。 |
| `tolerance` | `property` | `readonly tolerance?: number` | 几何匹配容差：点查询时为像素半径；线/面为米或像素（由投影实现定义）；MVP 忽略。 单位：像素或米（实现阶段固定文档）。 |

**示例**:

```ts
const q: QueryOptions = { layers: ['roads'], limit: 50, tolerance: 2 };
```

### `ReservoirTelemetry` `interface`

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

### `SceneGraph` `interface`

场景图：多投影子树 + UI 叠加组 + 脏标记 + 遍历/序列化。

```ts
interface SceneGraph
```

源码定位: [`src/packages/scene/src/scene-graph.ts#L261`](../../src/packages/scene/src/scene-graph.ts#L261)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `root` | `property` | `readonly root: SceneNode` | 根节点（`type==='root'`） |
| `addLayer` | `method` | `addLayer(layer: Layer): void` | 将图层插入对应投影分组（或 ui-overlay 分组），并按 zIndex 排序。 |
| `removeLayer` | `method` | `removeLayer(layerId: string): void` | 按 id 移除图层节点；不存在则抛错。 |
| `moveLayer` | `method` | `moveLayer(layerId: string, index: number): void` | 在同一投影分组内调整图层顺序。 |
| `getLayersByProjection` | `method` | `getLayersByProjection(projection: string): Layer[]` | 返回指定投影分组下的图层（自上而下渲染顺序）。 |
| `getVisibleLayers` | `method` | `getVisibleLayers(): Layer[]` | 所有 `visible===true` 的图层，按全局渲染顺序（投影组顺序 + 组内顺序）。 |
| `getActiveProjections` | `method` | `getActiveProjections(): string[]` | 当前至少有一个可见图层的投影 id 列表（不含空分组）。 |
| `getOverlayLayers` | `method` | `getOverlayLayers(): Layer[]` | UI 叠加分组中的可见图层（按组内顺序）。 |
| `isDirty` | `property` | `readonly isDirty: boolean` | 结构或成员变化后为 true，直到 `clearDirty()` |
| `clearDirty` | `method` | `clearDirty(): void` | 清除脏标记（通常在帧调度合成阶段后调用） |
| `traverse` | `method` | `traverse(visitor: (node: SceneNode, depth: number) => boolean \| void): void` | 深度优先遍历。 |
| `toJSON` | `method` | `toJSON(): Record<string, unknown>` | 调试导出（仅包含节点 id、类型、投影与图层 id，不含 GPU 资源句柄）。 |

### `SceneNode` `interface`

只读场景节点快照（对外 API）。
子节点顺序即同组内渲染顺序（已按 zIndex / renderOrder 排序）。

```ts
interface SceneNode
```

源码定位: [`src/packages/scene/src/scene-graph.ts#L240`](../../src/packages/scene/src/scene-graph.ts#L240)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 节点 id（调试与 JSON 序列化） |
| `type` | `property` | `readonly type: SceneNodeKind` | 节点语义类型 |
| `children` | `property` | `readonly children: readonly SceneNode[]` | 子节点（叶层节点通常为空数组） |
| `projection` | `property` | `readonly projection?: string` | 投影分组节点携带投影 id；根与 ui-overlay 分组可省略 |
| `layer` | `property` | `readonly layer?: Layer` | 仅 `type==='layer'` 时指向图层实例 |
| `visible` | `property` | `readonly visible: boolean` | 节点是否“可见”：图层节点同步 `Layer.visible`； 分组节点为子树是否存在可见图层（空组为 false）。 |

### `Source` `interface`

运行时数据源实例：持有加载状态、可选瓦片/要素加载钩子与生命周期。

```ts
interface Source
```

源码定位: [`src/packages/scene/src/source-manager.ts#L128`](../../src/packages/scene/src/source-manager.ts#L128)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 与 SourceSpec.id 一致的数据源 ID。 |
| `type` | `property` | `readonly type: string` | 数据源类型字符串。 |
| `loaded` | `property` | `readonly loaded: boolean` | 是否已完成初始化并成功进入可用状态。 |
| `error` | `property` | `readonly error: GeoForgeError \| null` | 若加载或运行失败则非 null；成功为 null。 |
| `metadata` | `property` | `readonly metadata: SourceMetadata` | 解析得到的元数据（TileJSON 等），无则为空对象。 |
| `loadTile` | `method` | `loadTile?(coord: TileCoord, signal: AbortSignal): Promise<unknown>` | 异步加载单个瓦片数据（矢量/栅格）；未实现的可选。 |
| `loadFeatures` | `method` | `loadFeatures?(signal: AbortSignal): Promise<readonly Feature[]>` | 直接加载要素列表（如 geojson 内联）；可选。 |
| `setData` | `method` | `setData?(data: object \| string): void` | 运行时替换/设置内嵌数据（geojson）；可选。 |
| `initialize` | `method` | `initialize(): Promise<void>` | 初始化数据源（拉取 TileJSON、探测能力等）。 |
| `destroy` | `method` | `destroy(): void` | 释放网络、句柄与内部缓存。 |

### `SourceManager` `interface`

SourceManager：集中管理数据源实例与自定义类型注册。

```ts
interface SourceManager
```

源码定位: [`src/packages/scene/src/source-manager.ts#L215`](../../src/packages/scene/src/source-manager.ts#L215)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `addSource` | `method` | `addSource(spec: SourceSpec): Promise<void>` | 注册并初始化数据源；重复 id 抛错。 |
| `removeSource` | `method` | `removeSource(id: string): boolean` | 移除并销毁数据源。 |
| `getSource` | `method` | `getSource(id: string): Source \| undefined` | 按 id 获取数据源实例。 |
| `getSources` | `method` | `getSources(): readonly Source[]` | 获取当前全部数据源只读列表（快照）。 |
| `registerSourceType` | `method` | `registerSourceType(type: string, factory: SourceFactory): void` | 注册自定义类型工厂（覆盖同名内置类型时后注册优先，由实现策略决定；此处后注册覆盖）。 |
| `onSourceLoaded` | `method` | `onSourceLoaded(handler: SourceLoadedHandler): () => void` | 订阅数据源加载成功事件。 |
| `onSourceError` | `method` | `onSourceError(handler: SourceErrorHandler): () => void` | 订阅数据源错误事件。 |

### `SourceSpec` `interface`

数据源规格：描述数据来源、瓦片策略与元数据（对齐 Style Spec 常用字段）。

```ts
interface SourceSpec
```

源码定位: [`src/packages/scene/src/source-manager.ts#L53`](../../src/packages/scene/src/source-manager.ts#L53)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 数据源唯一标识（在 StyleSpec.sources 中作为键；此处冗余携带便于对象传递）。 |
| `type` | `property` | `readonly type: string` | 数据源类型（vector / raster / geojson / 自定义扩展名）。 |
| `url` | `property` | `readonly url?: string` | TileJSON 或元数据端点 URL（可选）。 |
| `tiles` | `property` | `readonly tiles?: readonly string[]` | 瓦片 URL 模板列表（可选，与 url 二选一常见）。 |
| `data` | `property` | `readonly data?: object \| string` | 内嵌 GeoJSON 或远程 URL 字符串（geojson 源常用）。 |
| `tileSize` | `property` | `readonly tileSize?: number` | 瓦片边长（像素），常见 256 或 512。 |
| `minZoom` | `property` | `readonly minZoom?: number` | 最小缩放级别（含），范围通常 [0, 22]。 |
| `maxZoom` | `property` | `readonly maxZoom?: number` | 最大缩放级别（含），须 ≥ minZoom。 |
| `bounds` | `property` | `readonly bounds?: BBox2D` | 地理范围（经纬度或投影单位包围盒）。 |
| `attribution` | `property` | `readonly attribution?: string` | 归属/版权 HTML 文本（展示于地图角落）。 |
| `scheme` | `property` | `readonly scheme?: 'xyz' \| 'tms'` | 瓦片坐标方案：xyz 或 tms。 |
| `encoding` | `property` | `readonly encoding?: 'mapbox' \| 'terrarium'` | DEM 编码（仅 raster-dem），mapbox 或 terrarium。 |
| `promoteId` | `property` | `readonly promoteId?: string` | 将指定属性字段提升为 Feature.id（vector/geojson）。 |

### `SpatialQuery` `interface`

统一空间查询接口（MVP 返回空结果，占位 wiring）。

```ts
interface SpatialQuery
```

源码定位: [`src/packages/scene/src/spatial-query.ts#L52`](../../src/packages/scene/src/spatial-query.ts#L52)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `queryAtPoint` | `method` | `queryAtPoint(screenPoint: readonly [number, number], options?: QueryOptions): Feature[]` | 屏幕像素点命中查询（自上而下拾取）。 |
| `queryInRect` | `method` | `queryInRect(rect: readonly [number, number, number, number], options?: QueryOptions): Feature[]` | 轴对齐屏幕矩形内查询。 |
| `queryInBBox` | `method` | `queryInBBox(bbox: BBox2D, options?: QueryOptions): Feature[]` | 地理包围盒内查询（经纬度度）。 |
| `queryInPolygon` | `method` | `queryInPolygon(rings: readonly (readonly (readonly [number, number])[])[], options?: QueryOptions): Feature[]` | 多边形内查询（外环为坐标数组；洞为后续环，MVP 不校验闭合）。 |
| `queryInRadius` | `method` | `queryInRadius(centerLngLat: readonly [number, number], radiusMeters: number, options?: QueryOptions): Feature[]` | 固定半径（米）圆域内查询，中心为经纬度。 |
| `queryNearest` | `method` | `queryNearest(lngLat: readonly [number, number], options?: QueryOptions): Feature \| null` | 最近邻查询：给定经纬度点，返回最近要素。 |
| `screenToLngLat` | `method` | `screenToLngLat(screenPoint: readonly [number, number]): [number, number] \| null` | 屏幕坐标 → 经纬度；需相机与投影（MVP 恒 null）。 |
| `lngLatToScreen` | `method` | `lngLatToScreen(lngLat: readonly [number, number]): [number, number] \| null` | 经纬度 → 屏幕坐标（MVP 恒 null）。 |

**示例**:

```ts
const sq = createSpatialQuery();
const hits = sq.queryAtPoint([100, 200], {});
```

### `SpillwayBayDescriptor` `interface`

单孔可动弧形钢闸门的支铰安装位姿与挑流鼻坎出口运动学参数。

```ts
interface SpillwayBayDescriptor
```

源码定位: [`src/packages/scene/src/reservoir/dam-geometry.ts#L128`](../../src/packages/scene/src/reservoir/dam-geometry.ts#L128)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `bayIndex` | `property` | `readonly bayIndex: number` | 闸孔索引 `0..4`（对应 #1–#5 泄洪孔）。 |
| `arcPositionM` | `property` | `readonly arcPositionM: number` | 沿大坝拱轴的弧长坐标（米，中孔为 0）。 |
| `archThetaRad` | `property` | `readonly archThetaRad: number` | 沿拱轴方位角（弧度）。 |
| `hingeOrigin` | `property` | `readonly hingeOrigin: readonly [number, number, number]` | 弧形闸门支铰中心站点局部坐标 `[x, y, zLocal]`（米）。 |
| `bucketLipOrigin` | `property` | `readonly bucketLipOrigin: readonly [number, number, number]` | 挑流鼻坎出口中心站点局部坐标 `[x, y, zLocal]`（米）。 |
| `bucketExitDir` | `property` | `readonly bucketExitDir: readonly [number, number, number]` | 挑流鼻坎出射单位方向矢量 `[dx, dy, dz]`（已包含 28° 向上挑角）。 |
| `tangentDir` | `property` | `readonly tangentDir: readonly [number, number, number]` | 闸孔宽度方向单位切矢量 `[tx, ty, 0]`。 |
| `pickToken` | `property` | `readonly pickToken: number` | GPU 拾取局部 Token（11..15）。 |

### `StyleEngine` `interface`

StyleEngine 接口：编译、缓存与求值。

```ts
interface StyleEngine
```

源码定位: [`src/packages/scene/src/style-engine.ts#L89`](../../src/packages/scene/src/style-engine.ts#L89)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `compile` | `method` | `compile(expr: StyleExpression): CompiledStyle` | 将样式表达式编译为 WGSL 与元数据。 |
| `compileFilter` | `method` | `compileFilter(filterExpr: FilterExpression): CompiledFilter` | 将过滤器表达式编译为 WGSL + CPU 判定函数。 |
| `evaluate` | `method` | `evaluate(expr: StyleExpression, ctx: StyleEvaluateContext): unknown` | 对表达式求值（CPU 路径，用于布局与调试）。 |
| `cacheSize` | `property` | `readonly cacheSize: number` | 当前编译缓存条目数。 |
| `clearCache` | `method` | `clearCache(): void` | 清空编译缓存。 |

### `SurfacePatch` `interface`

One visual relief tile. Its imagery belongs to the raster LRU, not the elevation cache.

```ts
interface SurfacePatch
```

源码定位: [`src/packages/scene/src/unified-terrain.ts#L24`](../../src/packages/scene/src/unified-terrain.ts#L24)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `texture` | `property` | `texture: string` | Current imagery lease in the raster cache. |
| `uv` | `property` | `uv: Float32Array` | Texture coordinates are local UV times scale plus the two offsets. |
| `frame` | `property` | `frame?: { uniform: ReturnType<RenderResourceServices['bufferPool']['acquire']>; group: GPUBindGroup; }` | A separate frame binding per patch keeps sibling offsets distinct until submission (CPU path). |
| `tile` | `property` | `tile: TileCoord` | Mesh tile and projection-independent address. |
| `segments` | `property` | `segments: number` | Grid cells along each tile edge, matching the uploaded terrain grid. |
| `heights` | `property` | `heights: Float32Array` | Unpadded (segments + 1)² row-major elevations in metres, NW to SE (exaggerated in CPU path, raw in GPU path). |
| `vertices` | `property` | `vertices?: ReturnType<RenderResourceServices['bufferPool']['acquire']>` | L1 vertex allocation for CPU-built dual-grid triangles, omitted in GPU displacement mode. |
| `count` | `property` | `count: number` | Size of the non-indexed triangle list in CPU mode, or 0 in GPU indexed displacement mode. |
| `gpu` | `property` | `gpu?: TerrainGpuPatchResources` | Resident GPU height storage and patch uniform bindings when rendered by UnifiedTerrainRenderer. |
| `demRevision` | `property` | `demRevision?: number` | Last DEM revision verified for this patch, used to skip redundant resampling. |
| `seamKey` | `property` | `seamKey?: string` | Sorted keys of coarser neighbours aligned onto this patch's edges. |
| `styleKey` | `property` | `styleKey?: string` | Style signature (exaggeration/hillshade/light) baked into CPU vertices, or 'gpu' in GPU mode. |

### `UnifiedCustomLayer` `interface` `@experimental`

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

### `UnifiedStyle` `interface`

Per-frame scene settings shared by raster and all vector batches.

```ts
interface UnifiedStyle
```

源码定位: [`src/packages/scene/src/unified-draw.ts#L398`](../../src/packages/scene/src/unified-draw.ts#L398)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `perspective` | `property` | `perspective: number` | Continuous projection amount. |
| `curvature` | `property` | `curvature: number` | Continuous curvature amount. |
| `atmosphere` | `property` | `atmosphere: boolean` | Local atmosphere rim. |
| `shadows` | `property` | `shadows: boolean` | Tangent-plane building shadows. |
| `sun` | `property` | `sun: Float32Array` | Geocentric light direction. |
| `terrain` | `property` | `terrain?: TerrainSurfaceSource` | Live DEM service supplied by the map, if enabled. |
| `targetElevation` | `property` | `targetElevation?: number` | Exaggerated ground height at the optical centre, in metres. |
| `width` | `property` | `width: number` | CSS width. |
| `height` | `property` | `height: number` | CSS height. |
| `viewport` | `property` | `viewport?: Viewport` | 帧附件的实际尺寸，未指定时按 DPR 1 计算裁剪区。 |
| `view` | `property` | `view: UnifiedView` | Unified metric projection. |

### `UnifiedTerrainGpuContext` `interface`

Optional GPU vertex-displacement pipeline context enabling zero-worker height uploads.

```ts
interface UnifiedTerrainGpuContext
```

源码定位: [`src/packages/scene/src/unified-terrain.ts#L16`](../../src/packages/scene/src/unified-terrain.ts#L16)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `device` | `property` | `readonly device: GPUDevice` | Active WebGPU device used to allocate per-patch bind groups. |
| `pipeline` | `property` | `readonly pipeline: GPURenderPipeline` | Compiled GPU vertex-displacement render pipeline. |

### `WorldBatch` `interface`

One immutable mesh generation, also used to resolve pending reads after a data update.

```ts
interface WorldBatch
```

源码定位: [`src/packages/scene/src/unified-layer.ts#L136`](../../src/packages/scene/src/unified-layer.ts#L136)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `features` | `property` | `features: readonly Feature[]` | Inputs in encoded order. |
| `draw` | `property` | `draw?: UnifiedDraw` | Device-local draw, absent for an empty source. |
| `cartography` | `property` | `cartography: boolean` | Keep the offset uniform and shader in sync until the next generation is ready. |
| `terrainClamped` | `property` | `terrainClamped: boolean` | True when circle elevations align with active terrain and share the ENU targetElevation shift. |

### `WorldLayerOptions` `interface`

Map-owned source, style and device services; no layer owns the underlying map.

```ts
interface WorldLayerOptions
```

源码定位: [`src/packages/scene/src/unified-layer.ts#L107`](../../src/packages/scene/src/unified-layer.ts#L107)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `id: string` | Unique layer key. |
| `source` | `property` | `source: string` | Unique source key. |
| `kind` | `property` | `kind: UnifiedMeshOptions['kind'] \| 'raster'` | Geometry representation. |
| `style` | `property` | `style: UnifiedStyle` | Shared coordinate system. |
| `workers` | `property` | `workers: WorkerPool` | Engine-owned worker queue. |
| `paint` | `property` | `paint?: Record<string, unknown>` | Initial paint properties. |
| `layout` | `property` | `layout?: Record<string, unknown>` | Initial visibility. |
| `minzoom` | `property` | `minzoom?: number` | Inclusive lower zoom bound. |
| `maxzoom` | `property` | `maxzoom?: number` | Exclusive upper zoom bound. |
| `filter` | `property` | `filter?: FilterExpression` | Source predicate. |
| `features` | `property` | `features?: Promise<readonly Feature[]>` | Already parsed source data shared by all layers. |
| `raster` | `property` | `raster?: ( device: GPUDevice, services: RenderResourceServices, pipeline: GPURenderPipeline \| Promise<GPURenderPipeline>, terrainPipeline?: GPURenderPipeline \| (() => Promise<GPURenderPipeline>), ) => UnifiedRaster` | Raster cache factory. Accepts a pending surface pipeline and lazy terrain pipeline factory for fast startup. |
| `tiles` | `property` | `tiles?: (change: (features: Feature[]) => void) => TileFeed` | Geometry tile source factory. |
| `report` | `property` | `report: (cause: unknown) => void` | Dynamic failure reporting. |
| `dirty` | `property` | `dirty: () => void` | Invalidate the current frame. |
| `state` | `property` | `state: (id: string \| number) => Record<string, unknown>` | Persistent application state. |
| `sampleTerrain` | `property` | `sampleTerrain?: (lon: number, lat: number) => number \| null` | Optional exaggerated terrain height sampler (metres) for clamping surface circle markers. |

### `FloodAlertLevel` `type`

水库防洪告警级别。

```ts
type FloodAlertLevel = 'normal' | 'flood-limit' | 'check-flood'
```

源码定位: [`src/packages/scene/src/reservoir/hydrology-engine.ts#L139`](../../src/packages/scene/src/reservoir/hydrology-engine.ts#L139)

### `RainGradeLabel` `type`

气象降雨强度等级标签（遵循中国气象局 1 小时降水量标准分级）。

```ts
type RainGradeLabel = '晴朗无雨' | '小雨' | '中雨' | '大雨' | '暴雨' | '特大暴雨'
```

源码定位: [`src/packages/scene/src/reservoir/hydrology-engine.ts#L134`](../../src/packages/scene/src/reservoir/hydrology-engine.ts#L134)

### `ReservoirQualityTier` `type`

粒子质量预算档位（遵循性能预算自适应降级与恢复约束）。

```ts
type ReservoirQualityTier = 'high' | 'medium' | 'low'
```

源码定位: [`src/packages/scene/src/reservoir/dam-reservoir-layer.ts#L93`](../../src/packages/scene/src/reservoir/dam-reservoir-layer.ts#L93)

### `ReservoirScenarioPreset` `type`

四个内置工程调度场景工况预设。

```ts
type ReservoirScenarioPreset = | 'rain-impound' | 'flood-discharge' | 'balanced-dispatch' | 'clear-calm'
```

源码定位: [`src/packages/scene/src/reservoir/hydrology-engine.ts#L125`](../../src/packages/scene/src/reservoir/hydrology-engine.ts#L125)

### `ReservoirSubLayerKey` `type`

子系统可见性开关标识（供 Studio 图层树独立控制）。

```ts
type ReservoirSubLayerKey = 'terrain' | 'dam' | 'water' | 'spillway' | 'rainfall'
```

源码定位: [`src/packages/scene/src/reservoir/dam-reservoir-layer.ts#L96`](../../src/packages/scene/src/reservoir/dam-reservoir-layer.ts#L96)

### `RenderResourceScope` `interface` re-exported from `@gis-forge/runtime`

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

### `RenderResourceServices` `interface` re-exported from `@gis-forge/runtime`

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

---

## `@gis-forge/globe`

- **架构层**: `L4`（分组 `L4`）
- **入口文件**: [`src/packages/globe/src/index.ts`](../../src/packages/globe/src/index.ts)
- **职责**: WGS84 椭球瓦片网格、太阳/月球天体光照、大气与星空渲染模块

### `GlobeEntityPoints` `class` `@internal`

地球专用显示层。点在应用移除前持续存在，GPU 状态则严格归属当前设备。

```ts
class GlobeEntityPoints
```

源码定位: [`src/packages/globe/src/globe-entity-points.ts#L146`](../../src/packages/globe/src/globe-entity-points.ts#L146)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `has` | `method` | `has(id: string): boolean` | 查询调用方指定的 ID 是否已被占用。 |
| `add` | `method` | `add(id: string, position: readonly [number, number, number], style: GlobePointStyle = {}): void` | 加入一个点，不依赖设备是否已经完成初始化。 |
| `remove` | `method` | `remove(id: string): boolean` | 删除指定点，清空集合时及时归还池资源。 |
| `prepare` | `method` | `async prepare(device: GPUDevice, services: RenderResourceServices, format: GPUTextureFormat, signal: AbortSignal): Promise<void>` | 按设备预热异步管线，缓冲延迟到第一次确有可见点时分配。 |
| `encode` | `method` | `encode(pass: GPURenderPassEncoder, camera: GlobeCamera): void` | 依插入顺序收集可见点，只有槽位变化才重新上传实例缓冲。 |
| `releaseGPU` | `method` | `releaseGPU(): void` | 设备丢失或替换时立即废弃异步任务，保留应用注册的位置和样式。 |
| `destroy` | `method` | `destroy(): void` | 地球退出时清除 CPU 快照和本代资源，可重复调用。 |

**示例**:

```ts
const points = new GlobeEntityPoints()
```

### `buildAtmosphereConstants` `function`

构建大气散射物理常量对象。
将模块级常量封装为结构化对象，便于传递给 Shader Uniform。

```ts
function buildAtmosphereConstants(): AtmosphereConstants
```

源码定位: [`src/packages/globe/src/GlobeRenderer.ts#L1140`](../../src/packages/globe/src/GlobeRenderer.ts#L1140)

**返回值**: `AtmosphereConstants` — 不可变的大气常量集合

**示例**:

```ts
const atm = buildAtmosphereConstants();
console.log(atm.earthRadius); // 6371000
console.log(atm.rayleighCoeff); // Float32Array [5.5e-6, 13e-6, 22.4e-6]
```

### `buildParentPositions` `function`

给定一个 (n+1) × (n+1) 的高分辨率网格顶点数组（行主序，每顶点 3 个 f32），
计算它在父级（n/2 + 1 横向分辨率）网格上"对应的"父级位置。

父级位置定义：
- 当 (col, row) 都为偶数时，父级顶点 = 自身（无变化）
- 当 col 为奇数 row 为偶数时，父级顶点 = (col-1, row) 与 (col+1, row) 的中点
- 当 col 为偶数 row 为奇数时，父级顶点 = (col, row-1) 与 (col, row+1) 的中点
- 当 col 和 row 都为奇数时，父级顶点 = 周围 4 个偶数顶点的双线性中心

输出与输入同形状（每顶点 3 个 f32）。配合 `morph factor` 在顶点着色器
中插值即可消除 pop。

```ts
function buildParentPositions(highResPositions: Float32Array, cols: number, rows: number, out?: Float32Array): Float32Array
```

源码定位: [`src/packages/globe/src/lod-geomorph.ts#L114`](../../src/packages/globe/src/lod-geomorph.ts#L114)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `highResPositions` | `Float32Array` | 必填 | Float32Array (rows*cols*3)，高分辨率位置 |
| `cols` | `number` | 必填 | 列数（顶点数，不是 cell 数） |
| `rows` | `number` | 必填 | 行数 |
| `out` | `Float32Array` | 可选 | 输出 Float32Array（可选，可重用） |

**返回值**: `Float32Array`

### `computeCascadeSplits` `function`

计算级联阴影贴图（CSM）的级联分割距离。
使用对数-均匀混合方案（Practical Split Scheme）：
  split_i = λ × log_split + (1 - λ) × uniform_split
其中：
  log_split = near × (far / near)^(i / N)
  uniform_split = near + (far - near) × i / N

λ = 0 → 纯均匀分割（近处阴影精度不足）
λ = 1 → 纯对数分割（远处阴影精度浪费）
λ = 0.5 → 折中方案（推荐值）

```ts
function computeCascadeSplits(cascadeCount: number, nearPlane: number, farPlane: number, lambda: number = CASCADE_SPLIT_LAMBDA): number[]
```

源码定位: [`src/packages/globe/src/GlobeRenderer.ts#L1084`](../../src/packages/globe/src/GlobeRenderer.ts#L1084)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `cascadeCount` | `number` | 必填 | 级联数量，范围 [2, 4] |
| `nearPlane` | `number` | 必填 | 相机近裁剪面距离（米） |
| `farPlane` | `number` | 必填 | 相机远裁剪面距离（米） |
| `lambda` | `number` | 可选 | 混合因子，范围 [0, 1]，默认 CASCADE_SPLIT_LAMBDA |

**返回值**: `number[]` — number[] — 长度为 cascadeCount+1 的分割距离数组（含 near 和 far）

**示例**:

```ts
const splits = computeCascadeSplits(3, 0.1, 1000, 0.5);
// splits ≈ [0.1, 3.24, 31.8, 1000]
// 级联 0: [0.1, 3.24] 近处高精度
// 级联 1: [3.24, 31.8] 中距离
// 级联 2: [31.8, 1000] 远处低精度
```

### `computeMorphFactor` `function`

根据 zoom 计算 2.5D ↔ 3D morph 因子。
- zoom >= 5 → 0（纯 2.5D 平面）
- zoom <= 3 → 1（纯 3D Globe）
- 中间线性过渡

```ts
function computeMorphFactor(zoom: number): number
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L2021`](../../src/packages/globe/src/globe-tile-mesh.ts#L2021)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `zoom` | `number` | 必填 | 当前连续 zoom 级别 |

**返回值**: `number` — morphFactor ∈ [0, 1]

**示例**:

```ts
computeMorphFactor(6);   // 0 — 纯 2.5D
computeMorphFactor(4);   // 0.5 — 过渡中
computeMorphFactor(2);   // 1 — 纯 Globe
```

### `computeMorphVertices` `function`

为 morph 过渡生成双坐标顶点数据。
两套坐标都是**相对坐标**（数值量级相近 ±几千），适合 shader 中 mix。

输出交错格式（每顶点 11 个 Float32）：
  [flatRelX, flatRelY, flatRelZ, globeRelX, globeRelY, globeRelZ, nx, ny, nz, u, v]

v3 变更：
- 新增 `scheme` 参数（默认 WebMercator，保持向后兼容）
- UV V 使用 Mercator Y 非线性映射（WebMercator 方案）或线性映射（Geographic 方案）
- sinLat/cosLat 提升到外层循环——同行所有列共享纬度，消除内层重复 trig
- 法线改为内联球面近似计算，复用外层 sinLat/cosLat

```ts
function computeMorphVertices(tileZ: number, tileX: number, tileY: number, segments: number, worldSize2D: number, centerWorld2D: [number, number], camECEF: [number, number, number], ellipsoid: Ellipsoid = WGS84_ELLIPSOID, scheme: TilingScheme = WebMercator): Float32Array
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L2060`](../../src/packages/globe/src/globe-tile-mesh.ts#L2060)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `tileZ` | `number` | 必填 | 瓦片 zoom |
| `tileX` | `number` | 必填 | 瓦片列号 |
| `tileY` | `number` | 必填 | 瓦片行号 |
| `segments` | `number` | 必填 | 细分段数 |
| `worldSize2D` | `number` | 必填 | 2.5D 模式下的 worldSize = 512 × 2^zoom |
| `centerWorld2D` | `[number, number]` | 必填 | 2.5D 相机中心世界像素坐标 [cx, cy] |
| `camECEF` | `[number, number, number]` | 必填 | 相机 ECEF 位置 |
| `ellipsoid` | `Ellipsoid` | 可选 | 椭球体参数，默认 WGS84。影响 3D 球面坐标的 ECEF 计算 |
| `scheme` | `TilingScheme` | 可选 | 瓦片方案，默认 WebMercator。影响 UV V 坐标的映射方式 |

**返回值**: `Float32Array` — Float32Array 交错顶点数据

**示例**:

```ts
const morphVerts = computeMorphVertices(4, 8, 5, 16, worldSize, center, camECEF);
device.queue.writeBuffer(morphBuffer, 0, morphVerts);
```

### `computeSunDirectionECEF` `function` `@stable`

Compute the geocentric Sun direction using the shared L0 orbit and Earth rotation.

```ts
function computeSunDirectionECEF(date: Date): [number, number, number]
```

源码定位: [`src/packages/globe/src/sun.ts#L33`](../../src/packages/globe/src/sun.ts#L33)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `date` | `Date` | 必填 | UTC native Date; invalid input raises CONFIG_INVALID_SIMULATION_TIME. |

**返回值**: `[number, number, number]` — Allocated ECEF unit tuple, preserving the established public signature.

**示例**:

```ts
computeSunDirectionECEF(new Date('2026-06-21T04:00:00Z'));
```

### `computeSunPosition` `function` `@stable`

Return the shared geometric Sun solution in the reference equatorial ENU frame.

```ts
function computeSunPosition(date: Date): SunPosition
```

源码定位: [`src/packages/globe/src/sun.ts#L45`](../../src/packages/globe/src/sun.ts#L45)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `date` | `Date` | 必填 | UTC native Date, sharing the exact model used by Globe3D lighting. |

**返回值**: `SunPosition` — Azimuth, altitude and direction at longitude zero and latitude zero.

**示例**:

```ts
computeSunPosition(new Date('2026-06-21T12:00:00Z'));
```

### `computeSunPositionECEF` `function` `@experimental`

Write the same geometric Sun centre used by Globe3D, retaining the legacy output type.

```ts
function computeSunPositionECEF(date: Date, out: Float32Array): Float32Array
```

源码定位: [`src/packages/globe/src/GlobeRenderer.ts#L900`](../../src/packages/globe/src/GlobeRenderer.ts#L900)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `date` | `Date` | 必填 | UTC native Date; invalid dates raise a structured time error. |
| `out` | `Float32Array` | 必填 | Caller-owned Float32 output, ECEF metres, length at least three. |

**返回值**: `Float32Array` — out. Distance follows the orbit instead of being fixed to one AU.

**示例**:

```ts
computeSunPositionECEF(new Date('2026-06-21T04:00:00Z'), new Float32Array(3));
```

### `computeTileGeomorph` `function`

计算单个 tile 的 morph 因子。

```ts
function computeTileGeomorph(cameraPos: readonly [number, number, number], tileCenter: readonly [number, number, number], tileSize: number, config: LODGeomorphConfig): number
```

源码定位: [`src/packages/globe/src/lod-geomorph.ts#L61`](../../src/packages/globe/src/lod-geomorph.ts#L61)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `cameraPos` | `readonly [number, number, number]` | 必填 | 相机世界坐标 |
| `tileCenter` | `readonly [number, number, number]` | 必填 | tile 中心世界坐标 |
| `tileSize` | `number` | 必填 | tile 边长（用作距离归一化单位） |
| `config` | `LODGeomorphConfig` | 必填 | 配置 |

**返回值**: `number` — morph ∈ [0, 1]，0 = 保持高分辨率，1 = 完全退化为父级

**示例**:

```ts
const morph = computeTileGeomorph(
  [0, 0, 1000],
  [500, 500, 0],
  1000,
  { morphStart: 0.5, morphEnd: 1.5 },
);
```

### `computeTileGeomorphBatch` `function`

给一组 tile 计算各自的 morph 因子（批量）。

```ts
function computeTileGeomorphBatch(cameraPos: readonly [number, number, number], tileCenters: ReadonlyArray<readonly [number, number, number]>, tileSizes: ReadonlyArray<number>, config: LODGeomorphConfig, out?: Float32Array): Float32Array
```

源码定位: [`src/packages/globe/src/lod-geomorph.ts#L81`](../../src/packages/globe/src/lod-geomorph.ts#L81)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `cameraPos` | `readonly [number, number, number]` | 必填 |  |
| `tileCenters` | `ReadonlyArray<readonly [number, number, number]>` | 必填 |  |
| `tileSizes` | `ReadonlyArray<number>` | 必填 |  |
| `config` | `LODGeomorphConfig` | 必填 |  |
| `out` | `Float32Array` | 可选 |  |

**返回值**: `Float32Array`

### `computeTransmittanceLUT` `function`

计算大气透射率查找表（Transmittance LUT）。

透射率 T(P→Q) = exp(-∫ (βR·ρR(h) + βM·ρM(h)) ds)
即沿光线路径 P→Q 上，Rayleigh + Mie 消光系数的积分。

LUT 参数化：
  - 水平轴 (width)：cos(天顶角 θ) ∈ [-1, 1]
  - 垂直轴 (height)：观测点高度 h ∈ [0, atmosphereHeight]
每个像素存储 RGB 三通道的透射率值。

在 GPU Shader 中通过双线性插值采样此 LUT，避免实时积分开销。

```ts
function computeTransmittanceLUT(width: number = TRANSMITTANCE_LUT_WIDTH, height: number = TRANSMITTANCE_LUT_HEIGHT, numSamples: number = 40): Float32Array
```

源码定位: [`src/packages/globe/src/GlobeRenderer.ts#L931`](../../src/packages/globe/src/GlobeRenderer.ts#L931)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `width` | `number` | 可选 | LUT 纹理宽度（水平采样数），默认 256 |
| `height` | `number` | 可选 | LUT 纹理高度（垂直采样数），默认 64 |
| `numSamples` | `number` | 可选 | 每条射线的光线步进采样数，默认 40 |

**返回值**: `Float32Array` — Float32Array — RGBA 格式的 LUT 数据，长度 = width × height × 4

**示例**:

```ts
const lut = computeTransmittanceLUT(256, 64, 40);
// lut 可直接上传为 GPU 纹理 (RGBA32Float, 256×64)
```

### `coveringTilesGlobe` `function` `@experimental`

从根节点开始细分可见瓦片。优先处理单纹素屏幕误差最大的叶节点。

```ts
function coveringTilesGlobe(camera: GlobeCamera, scheme: TilingScheme = WebMercator): GlobeTileID[]
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L1859`](../../src/packages/globe/src/globe-tile-mesh.ts#L1859)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `camera` | `GlobeCamera` | 必填 | 当前渲染相机。几何分辨率取决于实际视口、焦距和距离。 |
| `scheme` | `TilingScheme` | 可选 | 纹理与网格共享的瓦片矩阵，默认 WebMercator。 |

**返回值**: `GlobeTileID[]` — 按距离排序的完整可见叶节点集，预算不足时保留未细分的父瓦片。

**示例**:

```ts
const tiles = coveringTilesGlobe(camera, Geographic);
```

### `createAtmosphereRenderer` `function` `@experimental`

创建大气散射渲染器。
内部预计算透射率 LUT，并提供每帧渲染接口。

```ts
function createAtmosphereRenderer(options?: AtmosphereRendererOptions): AtmosphereRenderer
```

源码定位: [`src/packages/globe/src/atmosphere.ts#L534`](../../src/packages/globe/src/atmosphere.ts#L534)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `AtmosphereRendererOptions` | 可选 | 大气参数 |

**返回值**: `AtmosphereRenderer` — AtmosphereRenderer 实例

**示例**:

```ts
const atmo = createAtmosphereRenderer({ density: 1.2 });
atmo.setSunDirection([0.5, 0.8, 0.2]);
atmo.render(ctx);
```

### `createGlobeTileCover` `function` `@internal`

创建独立于其他场景的同步瓦片选择器，返回值仅在下一次调用之前有效。

```ts
function createGlobeTileCover(): (camera: GlobeCamera, scheme: TilingScheme, rootLevel?: 0 | 1) => GlobeTileID[]
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L1876`](../../src/packages/globe/src/globe-tile-mesh.ts#L1876)

**返回值**: `(camera: GlobeCamera, scheme: TilingScheme, rootLevel?: 0 | 1) => GlobeTileID[]` — 每帧接收相机、矩阵及可选起始层级的选择函数。默认从 0 级开始，1 级可直接覆盖四个子象限。
异步请求应复制坐标值。

**示例**:

```ts
const cover = createGlobeTileCover(); const tiles = cover(camera, Geographic);
```

### `createSkyboxRenderer` `function` `@experimental`

创建星空天穹渲染器。
生成随机恒星位置并提供每帧渲染接口。

```ts
function createSkyboxRenderer(options?: SkyboxRendererOptions): SkyboxRenderer
```

源码定位: [`src/packages/globe/src/skybox.ts#L225`](../../src/packages/globe/src/skybox.ts#L225)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `SkyboxRendererOptions` | 可选 | 恒星数量、种子、旋转 |

**返回值**: `SkyboxRenderer` — SkyboxRenderer 实例

**示例**:

```ts
const sky = createSkyboxRenderer({ starCount: 10000 });
sky.setRotation(Math.PI / 4);
sky.render(ctx);
```

### `generateEllipsoidMesh` `function`

生成 WGS84 椭球体网格（顶点位置 ECEF、法线、纹理坐标、三角形索引）。

网格拓扑：经度方向 `segments` 个分段，纬度方向 `segments / 2` 个分段。
顶点数 = (lonSegments + 1) × (latSegments + 1)。
三角形数 = lonSegments × latSegments × 2。

使用 WGS84 椭球体参数（长半轴 a = 6378137m），
通过 geodeticToECEF 将每个经纬度格点转换为 ECEF 坐标。

```ts
function generateEllipsoidMesh(segments: number = DEFAULT_GLOBE_SEGMENTS): EllipsoidMeshData
```

源码定位: [`src/packages/globe/src/GlobeRenderer.ts#L692`](../../src/packages/globe/src/GlobeRenderer.ts#L692)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `segments` | `number` | 可选 | 经度方向分段数，范围 [16, 256]，默认 64 |

**返回值**: `EllipsoidMeshData` — 完整的椭球体网格数据

**示例**:

```ts
const mesh = generateEllipsoidMesh(64);
console.log(mesh.vertexCount);  // (64+1) × (32+1) = 2145
console.log(mesh.indexCount);   // 64 × 32 × 6 = 12288
```

### `generateStarfield` `function`

生成星空数据：在单位球面上均匀分布随机星星，亮度按幂律分布。

使用 Marsaglia (1972) 球面均匀采样方法：
  1. 在 [-1, 1]² 中均匀采样 (u, v)，丢弃 u²+v² ≥ 1 的样本
  2. 将接受的样本投影到球面
此方法比经纬度随机更均匀（无极点聚集问题）。

亮度分布：brightness = random^2.5，幂律分布使大多数星较暗，
少量星非常亮，模拟真实星空的视星等分布。

```ts
function generateStarfield(count: number = DEFAULT_STAR_COUNT, seed: number = 0): StarfieldData
```

源码定位: [`src/packages/globe/src/GlobeRenderer.ts#L822`](../../src/packages/globe/src/GlobeRenderer.ts#L822)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `count` | `number` | 可选 | 星数量，范围 [1000, 100000] |
| `seed` | `number` | 可选 | 伪随机种子（可选），用于可重复生成。传入 0 使用 Math.random() |

**返回值**: `StarfieldData` — 星空数据（缓冲区 + 数量）

**示例**:

```ts
const stars = generateStarfield(10000);
console.log(stars.count); // 10000
console.log(stars.buffer.length); // 40000 (10000 × 4)
```

### `getSegments` `function`

根据瓦片覆盖的角跨度决定曲面细分段数。
低 zoom（大瓦片）覆盖角度大→需要更多段以逼近球面曲率；
高 zoom（小瓦片）几乎平面→4 段足够。

```ts
function getSegments(tileZ: number): number
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L416`](../../src/packages/globe/src/globe-tile-mesh.ts#L416)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `tileZ` | `number` | 必填 | 瓦片的整数 zoom 级别 |

**返回值**: `number` — 细分段数（4 | 8 | 16 | 32 | 64）

**示例**:

```ts
getSegments(0);  // 64 — zoom 0 每瓦片覆盖 180° 纬度
getSegments(10); // 4  — zoom 10 每瓦片覆盖 ~0.18°
```

### `globeToScreen` `function` `@internal`

使用绘制帧的 Float64 相机投影地理位置，并剔除椭球背面和有限视锥外的点。

```ts
function globeToScreen(lon: number, lat: number, altitude: number, camera: GlobeCamera): [number, number] | null
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L1423`](../../src/packages/globe/src/globe-tile-mesh.ts#L1423)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `lon` | `number` | 必填 | 经度，度。 |
| `lat` | `number` | 必填 | 纬度，度，范围 [-90, 90]。 |
| `altitude` | `number` | 必填 | 相对椭球面的高程，米。 |
| `camera` | `GlobeCamera` | 必填 | 最后成功绘制帧的相机快照。 |

**返回值**: `[number, number] | null` — 左上原点的 CSS 像素，或位置无效、不可见时返回 null。

**示例**:

```ts
globeToScreen(116.3974, 39.9093, 0, camera)
```

### `isPolarTile` `function` `@stable`

判断给定瓦片是否为极地瓦片（北极或南极边缘行）。
极地瓦片在 Web Mercator 网格中位于 y=0（北极边缘）或 y=numTiles-1（南极边缘）。

```ts
function isPolarTile(z: number, y: number): boolean
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L163`](../../src/packages/globe/src/globe-tile-mesh.ts#L163)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `z` | `number` | 必填 | 瓦片 zoom 级别（0, 1, 2, ...） |
| `y` | `number` | 必填 | 瓦片行号（0 = 最北行） |

**返回值**: `boolean` — 若瓦片位于极地行则返回 true

**示例**:

```ts
isPolarTile(0, 0);   // true — zoom=0 只有 1 行，既是北极也是南极
isPolarTile(2, 0);   // true — 北极行
isPolarTile(2, 3);   // true — 南极行（numTiles=4, y=3）
isPolarTile(2, 1);   // false — 中纬度
```

### `isTileVisible_Frustum` `function`

瓦片包围球是否与视锥体相交。
在 RTE 空间中执行（包围球中心需减去相机 ECEF）。

```ts
function isTileVisible_Frustum(bsCenter: [number, number, number], bsRadius: number, vpMatrix: Float32Array, camECEF: [number, number, number]): boolean
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L1678`](../../src/packages/globe/src/globe-tile-mesh.ts#L1678)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `bsCenter` | `[number, number, number]` | 必填 | 包围球中心 ECEF [x, y, z] |
| `bsRadius` | `number` | 必填 | 包围球半径（米） |
| `vpMatrix` | `Float32Array` | 必填 | RTE 空间的 VP 矩阵 |
| `camECEF` | `[number, number, number]` | 必填 | 相机 ECEF 坐标 |

**返回值**: `boolean` — true = 在视锥内或部分相交

### `isTileVisible_Horizon` `function`

瓦片是否在地平线以上（面向相机的半球上）。

原理：
- 相机到瓦片中心的向量与瓦片法线的点积
- dot < 0 → 法线朝向相机 → 可见
- 大瓦片需要加余量（边缘可能跨越地平线）

```ts
function isTileVisible_Horizon(tx: number, ty: number, tz: number, camECEF: [number, number, number], ellipsoid: Ellipsoid = WGS84_ELLIPSOID, scheme: TilingScheme = WebMercator): boolean
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L1592`](../../src/packages/globe/src/globe-tile-mesh.ts#L1592)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `tx` | `number` | 必填 | 瓦片列号 |
| `ty` | `number` | 必填 | 瓦片行号 |
| `tz` | `number` | 必填 | 瓦片 zoom 级别 |
| `camECEF` | `[number, number, number]` | 必填 | 相机 ECEF 坐标 |
| `ellipsoid` | `Ellipsoid` | 可选 | 椭球体参数，默认 WGS84。影响瓦片中心 ECEF 和地平线余量 |
| `scheme` | `TilingScheme` | 可选 |  |

**返回值**: `boolean` — true = 可见（在地平线之上或部分跨越）

**示例**:

```ts
const visible = isTileVisible_Horizon(3, 2, 4, camera.cameraECEF);
if (!visible) { /* 背面瓦片，跳过渲染 *\/ }
```

### `latToTileY` `function` `@deprecated`

纬度 → 瓦片行号（浮点，需 floor 取整）。

> **已废弃**: 使用 `WebMercator.latY(latDeg, z)` 替代。保留至 v4 移除。

```ts
function latToTileY(latDeg: number, z: number): number
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L483`](../../src/packages/globe/src/globe-tile-mesh.ts#L483)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `latDeg` | `number` | 必填 | 纬度（度） |
| `z` | `number` | 必填 | zoom 级别 |

**返回值**: `number` — 浮点瓦片 Y 坐标

### `lngToTileX` `function` `@deprecated`

经度 → 瓦片列号（浮点，需 floor 取整）。

> **已废弃**: 使用 `WebMercator.lngX(lngDeg, z)` 替代。保留至 v4 移除。

```ts
function lngToTileX(lngDeg: number, z: number): number
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L471`](../../src/packages/globe/src/globe-tile-mesh.ts#L471)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `lngDeg` | `number` | 必填 | 经度（度） |
| `z` | `number` | 必填 | zoom 级别 |

**返回值**: `number` — 浮点瓦片 X 坐标

### `meshToRTE` `function`

```ts
function meshToRTE(mesh: GlobeTileMesh, camECEF: [number, number, number]): Float32Array
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L1270`](../../src/packages/globe/src/globe-tile-mesh.ts#L1270)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `mesh` | `GlobeTileMesh` | 必填 |  |
| `camECEF` | `[number, number, number]` | 必填 |  |

**返回值**: `Float32Array`

### `meshToRTE_HighLow` `function`

将 Globe 瓦片网格从 ECEF 转为 RTE 高低精度拆分格式（EncodedCartesian3）。
每个位置分量拆分为 high + low 两个 Float32，在 GPU 着色器中重组：
  position = (posHigh - eyeHigh) + (posLow - eyeLow)

这种方式避免了大数减法的 Float32 精度丢失，适用于 Intel Arc 等 GPU。

输出交错格式（每顶点 14 个 Float32）：
  [highX, highY, highZ, lowX, lowY, lowZ, nx, ny, nz, u, v, pad, pad, pad]

```ts
function meshToRTE_HighLow(mesh: GlobeTileMesh, camECEF: [number, number, number]): Float32Array
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L1301`](../../src/packages/globe/src/globe-tile-mesh.ts#L1301)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `mesh` | `GlobeTileMesh` | 必填 | 瓦片网格（ECEF Float64 位置） |
| `camECEF` | `[number, number, number]` | 必填 | 相机 ECEF 位置 |

**返回值**: `Float32Array` — Float32Array 交错顶点数据

**示例**:

```ts
const rte = meshToRTE_HighLow(mesh, camera.cameraECEF);
```

### `meshToRTEInto` `function`

将 RTE 顶点数据写入已有 `Float32Array`（无堆分配），供每帧批量上传 GPU 时复用 scratch。
要求 `out.length >= mesh.vertexCount * 8`。

```ts
function meshToRTEInto(out: Float32Array, mesh: GlobeTileMesh, camECEF: [number, number, number]): void
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L1240`](../../src/packages/globe/src/globe-tile-mesh.ts#L1240)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `out` | `Float32Array` | 必填 | 预分配缓冲，长度至少 vertexCount×8 |
| `mesh` | `GlobeTileMesh` | 必填 | 瓦片网格 |
| `camECEF` | `[number, number, number]` | 必填 | 相机 ECEF（米） |

**返回值**: `void`

### `screenToGlobe` `function`

屏幕像素 → 椭球面经纬度（度）。
使用 ECEF 空间的 inverseVP 矩阵构造射线，与椭球体 (x/a)²+(y/a)²+(z/b)²=1 求交。

```ts
function screenToGlobe(sx: number, sy: number, inverseVP_ECEF: Float64Array, vpWidth: number, vpHeight: number, ellipsoid: Ellipsoid = WGS84_ELLIPSOID): [number, number] | null
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L1479`](../../src/packages/globe/src/globe-tile-mesh.ts#L1479)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `sx` | `number` | 必填 | 屏幕 x（CSS 像素） |
| `sy` | `number` | 必填 | 屏幕 y（CSS 像素） |
| `inverseVP_ECEF` | `Float64Array` | 必填 | 逆 VP 矩阵（ECEF 绝对坐标版） |
| `vpWidth` | `number` | 必填 | 视口宽度 |
| `vpHeight` | `number` | 必填 | 视口高度 |
| `ellipsoid` | `Ellipsoid` | 可选 | 椭球体参数，默认 WGS84。影响射线-椭球体求交和 ECEF→大地坐标逆转换 |

**返回值**: `[number, number] | null` — [lngDeg, latDeg] 或 null（射线不与椭球面相交——太空方向）

**示例**:

```ts
const hit = screenToGlobe(400, 300, camera.inverseVP_ECEF, 800, 600);
if (hit) console.log(`Hit at ${hit[0]}°, ${hit[1]}°`);
```

```ts
// 月球椭球体
const MOON: Ellipsoid = { a: 1737400, b: 1737400, e2: 0 };
const moonHit = screenToGlobe(400, 300, cam.inverseVP_ECEF, 800, 600, MOON);
```

### `tessellateGlobePolarCap` `function` `@experimental`

生成极地冰盖（Polar Cap）球面网格。
覆盖 Web Mercator 无法投影的 ±85.05° → ±90° 极地区域，
使用方位等距（Azimuthal Equidistant）UV 映射将圆形极地纹理正确贴合到球冠曲面上。

## 网格拓扑
- **中心极点**：1 个顶点，位于 ±90° 纬度的椭球面位置，UV = (0.5, 0.5)
- **同心环**：`rings` 个环，从极点向外（朝 ±85.05°）等纬度间距分布
- **径向扇区**：每环 `sectors` 个顶点，沿经度均匀分布（0°~360°）
- **内层扇形**：极点 → 第 1 环的 `sectors` 个三角形
- **外层网格**：第 1~rings 环之间的 `(rings-1) × sectors` 个四边形 → `×2` 三角形

## UV 映射——方位等距投影（Azimuthal Equidistant）
```
  r = (90° - |latitude|) / (90° - 85.05°)    ∈ [0, 1]
  θ = longitude（弧度）
  u = 0.5 + 0.5 × r × cos(θ)
  v = 0.5 + 0.5 × r × sin(θ)    (南极取 -sin(θ) 以镜像翻转)
```
极点映射到 UV 中心 (0.5, 0.5)，外缘（85.05° 纬度圆）映射到 UV 单位圆边缘。
这使得以极点为中心拍摄/投影的卫星影像可以无变形地映射到球冠上。

## 绕序
所有三角形均为 CCW（从地球外部观察），兼容 `cullMode: 'back'` + `frontFace: 'ccw'`。
- 北极：极点 → ring[i] → ring[i+1]（逆时针，因为从上方看经度递增方向为逆时针）
- 南极：极点 → ring[i+1] → ring[i]（从下方看翻转后仍为逆时针）

```ts
function tessellateGlobePolarCap(isNorth: boolean, sectors: number = POLAR_CAP_SECTORS, rings: number = POLAR_CAP_RINGS, ellipsoid: Ellipsoid = WGS84_ELLIPSOID): GlobeTileMesh
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L1023`](../../src/packages/globe/src/globe-tile-mesh.ts#L1023)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `isNorth` | `boolean` | 必填 | `true` 生成北极冰盖（90° → 85.05°N），`false` 生成南极冰盖（-90° → -85.05°S） |
| `sectors` | `number` | 可选 | 经向扇区数，默认 POLAR_CAP_SECTORS（64） |
| `rings` | `number` | 可选 | 径向环数（不含极点），默认 POLAR_CAP_RINGS（8） |
| `ellipsoid` | `Ellipsoid` | 可选 | 椭球体参数，默认 WGS84 |

**返回值**: `GlobeTileMesh` — 与标准 GlobeTileMesh 兼容的极地冰盖网格，可直接 meshToRTE 后送 GPU

**示例**:

```ts
// 生成北极冰盖网格（默认 64 扇区 × 8 环）
const northCap = tessellateGlobePolarCap(true);
// 生成南极冰盖网格
const southCap = tessellateGlobePolarCap(false);
// 自定义分辨率（128 扇区 × 12 环）
const hiResCap = tessellateGlobePolarCap(true, 128, 12);
```

### `tessellateGlobeTile` `function`

生成一个 Globe 瓦片的曲面网格（含裙边抗接缝几何，Pipeline v2 §3.2）。

算法：
1. 根据瓦片 (z, x, y) 计算经纬度范围
2. 在经纬度范围内均匀采样 (segments+1)² 个网格点
3. 每个点通过 localGeodeticToECEF 映射到椭球面
4. 极地行（y=0 北极 / y=numTiles-1 南极）使用扇形三角形替代退化矩形
5. 为非退化边缘生成裙边顶点（海拔 = -skirtDepth），裙边三角形连接主网格边缘与裙边
6. 计算包围球（含裙边）用于后续 Frustum Culling

裙边设计：
- 每条非退化边缘（segments+1 个顶点）生成 (segments+1) 个裙边顶点
- 裙边深度 = ellipsoid.a × SKIRT_DEPTH_FACTOR ≈ 32km（WGS84）
- 极地行边缘（所有顶点汇聚到极点）跳过裙边生成（退化三角形无视觉意义）
- 裙边三角形绕序保证正面朝外（远离瓦片中心方向）

```ts
function tessellateGlobeTile(z: number, x: number, y: number, segments: number, ellipsoid: Ellipsoid = WGS84_ELLIPSOID, scheme: TilingScheme = WebMercator): GlobeTileMesh
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L532`](../../src/packages/globe/src/globe-tile-mesh.ts#L532)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `z` | `number` | 必填 | 瓦片 zoom 级别 |
| `x` | `number` | 必填 | 瓦片列号 |
| `y` | `number` | 必填 | 瓦片行号 |
| `segments` | `number` | 必填 | 细分段数（推荐使用 getSegments(z) 获取） |
| `ellipsoid` | `Ellipsoid` | 可选 | 椭球体参数，默认 WGS84。支持月球/火星等非地球天体 |
| `scheme` | `TilingScheme` | 可选 |  |

**返回值**: `GlobeTileMesh` — 完整网格数据（含裙边）

**示例**:

```ts
const mesh = tessellateGlobeTile(2, 1, 1, getSegments(2));
// 主网格: (32+1)² = 1089 顶点，裙边: 4×33 = 132 顶点，总计 1221 顶点
```

```ts
// 月球瓦片
const MOON: Ellipsoid = { a: 1737400, b: 1737400, e2: 0 };
const moonMesh = tessellateGlobeTile(3, 2, 2, 16, MOON);
```

### `tileChordSag` `function`

估算经纬格网按纬度等分时单段圆弧的弦高（chord sag），单位：米。

几何意义：当球面被三角形（弦）逼近时，弦的中点比真实球面**低 sag 米**。
弦位于球面内侧。该值用于描述几何逼近误差，不能作为相机最低安全高度。

公式（一段段最大半角）：
  arc_per_segment = (180° / 2^z / segments) × π/180
  sag = R × (1 - cos(arc/2))

该参考弧长不包含三角形对角线，也不描述 WebMercator 的非等距纬度划分。

```ts
function tileChordSag(tileZ: number, segments: number, ellipsoidA: number = WGS84_A): number
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L448`](../../src/packages/globe/src/globe-tile-mesh.ts#L448)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `tileZ` | `number` | 必填 | 瓦片 zoom level |
| `segments` | `number` | 必填 | 该 zoom 的细分段数（来自 getSegments） |
| `ellipsoidA` | `number` | 可选 | 椭球长半轴（默认 WGS84_A） |

**返回值**: `number` — 参考圆弧的弦高（米）

**示例**:

```ts
tileChordSag(0, 64);  // ≈ 1921 米
tileChordSag(20, 4);  // ≈ 4.47e-7 米
```

### `tileYToLat` `function` `@deprecated`

瓦片行号 → 纬度（度）。

> **已废弃**: 使用 `WebMercator.yLat(y, z)` 替代。保留至 v4 移除。

```ts
function tileYToLat(y: number, z: number): number
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L495`](../../src/packages/globe/src/globe-tile-mesh.ts#L495)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `y` | `number` | 必填 | 瓦片行号（浮点或整数） |
| `z` | `number` | 必填 | zoom 级别 |

**返回值**: `number` — 纬度（度）

### `writeGlobeImageryRegion` `function` `@internal`

将显示网格解析到指定影像层级，写入北向起算的祖先坐标和纹理子区域。

```ts
function writeGlobeImageryRegion(out: { -readonly [Key in keyof TileCoord]: TileCoord[Key] }, uv: Float32Array, tile: GlobeTileID, level: number): TileCoord | null
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L226`](../../src/packages/globe/src/globe-tile-mesh.ts#L226)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `out` | `{ -readonly [Key in keyof TileCoord]: TileCoord[Key] }` | 必填 | 可复用的原生请求坐标。 |
| `uv` | `Float32Array` | 必填 | 每次绘制的 Uniform 暂存，前四项为 u、v 偏移和缩放。 |
| `tile` | `GlobeTileID` | 必填 | 几何瓦片，Geographic 方案可有两个根列。 |
| `level` | `number` | 必填 | 指定的可用影像层级，不能高于几何层级。 |

**返回值**: `TileCoord | null` — 成功返回原生坐标，非法层级、坐标或输出空间不足返回 null。

**示例**:

```ts
writeGlobeImageryRegion({x:0, y:0, z:0}, new Float32Array(4), tile, 2)
```

### `LOD_GEOMORPH_VERTEX_WGSL` `const`

配套的 WGSL vertex shader 片段：把 `position` 与 `parentPosition` 按
`uniforms.morphFactor` 插值得到 `morphedPos`。

集成方式：把这段字符串拼到上层 vertex shader 的开头（在投影变换之前）。

预期 vertex 输入布局：

```ts
const LOD_GEOMORPH_VERTEX_WGSL: string
```

源码定位: [`src/packages/globe/src/lod-geomorph.ts#L178`](../../src/packages/globe/src/lod-geomorph.ts#L178)

### `MERCATOR_LAT_LIMIT` `const` `@stable`

Web Mercator（EPSG:3857）纬度极限（度）。
超出此纬度的区域无法由 Mercator 瓦片覆盖——sin(85.05112878°) 使 Mercator Y 趋向无穷。
数学推导：lat = 2·arctan(e^π) - π/2 ≈ 85.05112878°。
极地冰盖网格从此纬度延伸到 ±90°。

```ts
const MERCATOR_LAT_LIMIT: 85.05112878 = 85.05112878
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L112`](../../src/packages/globe/src/globe-tile-mesh.ts#L112)

### `POLAR_CAP_RINGS` `const` `@experimental`

极地冰盖网格的默认径向环数。
8 环覆盖 5° 纬度跨度（85° → 90°），每环约 0.625°。
在高纬度球面曲率变化较小，8 环足以近似为无缝曲面。

```ts
const POLAR_CAP_RINGS: 8 = 8
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L145`](../../src/packages/globe/src/globe-tile-mesh.ts#L145)

### `POLAR_CAP_SECTORS` `const` `@experimental`

极地冰盖网格的默认经向扇区数。
64 扇区 → 每扇区 5.625°，在极冠外缘（85°纬度圆上）
的弧长约 6378137 × cos(85°) × 5.625° × π/180 ≈ 54.7km，
肉眼不可见锯齿。

```ts
const POLAR_CAP_SECTORS: 64 = 64
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L136`](../../src/packages/globe/src/globe-tile-mesh.ts#L136)

### `POLE_LAT_NORTH` `const` `@stable`

北极极点纬度（度），即极地冰盖网格的北向极限。

```ts
const POLE_LAT_NORTH: 90 = 90.0
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L119`](../../src/packages/globe/src/globe-tile-mesh.ts#L119)

### `POLE_LAT_SOUTH` `const` `@stable`

南极极点纬度（度），即极地冰盖网格的南向极限。

```ts
const POLE_LAT_SOUTH: -90 = -90.0
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L126`](../../src/packages/globe/src/globe-tile-mesh.ts#L126)

### `WGS84_ELLIPSOID` `const`

WGS84 椭球体常量对象。
参考来源：NIMA TR8350.2 (2000)，IERS Conventions (2010)。
所有函数的 ellipsoid 参数默认值均指向此对象。

```ts
const WGS84_ELLIPSOID: { a, b, e2 }
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L94`](../../src/packages/globe/src/globe-tile-mesh.ts#L94)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `a` | `property` | `a: 6378137.0` |  |
| `b` | `property` | `b: 6356752.314245179` |  |
| `e2` | `property` | `e2: 0.00669437999014` |  |

### `AtmosphereConstants` `interface`

大气散射物理常量集合。
封装 Rayleigh + Mie 散射模型所需的全部物理参数。
用于 CPU 端预计算透射率 LUT 和 GPU Shader 中的实时散射积分。

```ts
interface AtmosphereConstants
```

源码定位: [`src/packages/globe/src/GlobeRenderer.ts#L166`](../../src/packages/globe/src/GlobeRenderer.ts#L166)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `earthRadius` | `property` | `readonly earthRadius: number` | 地球平均半径（米），大气散射模型中的球体近似半径 |
| `atmosphereRadius` | `property` | `readonly atmosphereRadius: number` | 大气层外边界半径（米），散射积分上限 |
| `rayleighCoeff` | `property` | `readonly rayleighCoeff: Float32Array` | 瑞利散射系数 [R, G, B]，单位 m⁻¹。 Float32Array 长度 3，对应 680nm / 550nm / 440nm 波长的散射强度。 |
| `rayleighHeight` | `property` | `readonly rayleighHeight: number` | 瑞利散射标高（米），大气密度指数衰减特征高度 |
| `mieCoeff` | `property` | `readonly mieCoeff: number` | 米氏散射系数，单位 m⁻¹，波长无关的气溶胶散射 |
| `mieHeight` | `property` | `readonly mieHeight: number` | 米氏散射标高（米），气溶胶集中在低层大气 |
| `mieG` | `property` | `readonly mieG: number` | 米氏散射非对称因子 g ∈ (-1, 1)，0.76 表示强前向散射 |

**示例**:

```ts
const constants: AtmosphereConstants = {
  earthRadius: 6371000,
  atmosphereRadius: 6471000,
  rayleighCoeff: new Float32Array([5.5e-6, 13.0e-6, 22.4e-6]),
  rayleighHeight: 8000,
  mieCoeff: 21e-6,
  mieHeight: 1200,
  mieG: 0.76,
};
```

### `AtmosphereLUTData` `interface`

预计算的透射率 LUT 数据。

```ts
interface AtmosphereLUTData
```

源码定位: [`src/packages/globe/src/atmosphere.ts#L124`](../../src/packages/globe/src/atmosphere.ts#L124)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `data` | `property` | `readonly data: Float32Array` | LUT 像素数据（RGBA float，宽×高×4）。 |
| `width` | `property` | `readonly width: number` | 纹理宽度。 |
| `height` | `property` | `readonly height: number` | 纹理高度。 |

### `AtmosphereRenderContext` `interface`

渲染上下文（由帧循环传入）。

```ts
interface AtmosphereRenderContext
```

源码定位: [`src/packages/globe/src/atmosphere.ts#L107`](../../src/packages/globe/src/atmosphere.ts#L107)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `viewProjectionMatrix` | `property` | `readonly viewProjectionMatrix: Float32Array` | 视图投影矩阵（Float32Array[16]，列主序）。 |
| `cameraPosition` | `property` | `readonly cameraPosition: Float32Array` | 相机位置（世界空间，米）。 |
| `viewportWidth` | `property` | `readonly viewportWidth: number` | 视口宽度（像素）。 |
| `viewportHeight` | `property` | `readonly viewportHeight: number` | 视口高度（像素）。 |

### `AtmosphereRenderer` `interface`

大气渲染器公共接口。

```ts
interface AtmosphereRenderer
```

源码定位: [`src/packages/globe/src/atmosphere.ts#L138`](../../src/packages/globe/src/atmosphere.ts#L138)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `render` | `method` | `render(ctx: AtmosphereRenderContext): void` | 渲染大气散射效果（每帧调用）。 |
| `setDensity` | `method` | `setDensity(density: number): void` | 设置大气密度缩放。 |
| `setSunDirection` | `method` | `setSunDirection(direction: [number, number, number]): void` | 设置太阳方向。 |
| `getLUTData` | `method` | `getLUTData(): AtmosphereLUTData` | 获取预计算的透射率 LUT 数据（可用于 GPU 纹理上传）。 |
| `destroy` | `method` | `destroy(): void` | 释放内部资源。 |

### `AtmosphereRendererOptions` `interface`

大气渲染器构造选项。

```ts
interface AtmosphereRendererOptions
```

源码定位: [`src/packages/globe/src/atmosphere.ts#L93`](../../src/packages/globe/src/atmosphere.ts#L93)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `density` | `property` | `readonly density?: number` | 大气密度缩放因子（0~5），默认 1.0。 |
| `sunDirection` | `property` | `readonly sunDirection?: [number, number, number]` | 初始太阳方向（单位向量 [x, y, z]）。 |
| `integrationSteps` | `property` | `readonly integrationSteps?: number` | 散射积分步数（4~64），默认 16。 |

### `Ellipsoid` `interface`

椭球体参数接口，描述旋转椭球体的几何形状。
支持 WGS84（地球）、月球、火星等任意天体。

```ts
interface Ellipsoid
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L80`](../../src/packages/globe/src/globe-tile-mesh.ts#L80)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `a` | `property` | `readonly a: number` | 长半轴（赤道半径），单位：米。定义值，无误差 |
| `b` | `property` | `readonly b: number` | 短半轴（极半径），单位：米。由 b = a × (1 - f) 推导 |
| `e2` | `property` | `readonly e2: number` | 第一偏心率的平方 e² = 2f - f²，无量纲。描述偏离正球体的程度 |

**示例**:

```ts
// WGS84 地球椭球体
const earth: Ellipsoid = { a: 6378137.0, b: 6356752.314245179, e2: 0.00669437999014 };
```

```ts
// 月球椭球体（IAU 2015）
const moon: Ellipsoid = { a: 1737400.0, b: 1737400.0, e2: 0.0 };
```

### `EllipsoidMeshData` `interface`

椭球体网格数据，包含顶点位置、法线、纹理坐标和索引。
用于 GPU 渲染地球表面。

```ts
interface EllipsoidMeshData
```

源码定位: [`src/packages/globe/src/GlobeRenderer.ts#L227`](../../src/packages/globe/src/GlobeRenderer.ts#L227)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `positions` | `property` | `readonly positions: Float32Array` | 顶点位置数组，ECEF 坐标（米）。 Float32Array，交错 [x, y, z]，总长度 = vertexCount × 3。 |
| `normals` | `property` | `readonly normals: Float32Array` | 顶点法线数组，归一化方向向量。 Float32Array，交错 [nx, ny, nz]，总长度 = vertexCount × 3。 法线近似为球面法线（从球心指向地表点）。 |
| `uvs` | `property` | `readonly uvs: Float32Array` | 纹理坐标数组。 Float32Array，交错 [u, v]，总长度 = vertexCount × 2。 u = longitude 映射到 [0, 1]（0°→0, 360°→1）。 v = latitude 映射到 [0, 1]（-90°→0, +90°→1）。 |
| `indices` | `property` | `readonly indices: Uint32Array` | 三角形索引数组。 Uint32Array，每 3 个连续值描述一个三角形。 使用 Uint32 以支持超过 65535 个顶点。 |
| `vertexCount` | `property` | `readonly vertexCount: number` | 顶点总数 |
| `indexCount` | `property` | `readonly indexCount: number` | 三角形索引总数（三角形数 × 3） |

**示例**:

```ts
const mesh = generateEllipsoidMesh(64);
// mesh.positions: Float32Array — 交错 [x,y,z] ECEF 坐标
// mesh.normals: Float32Array — 交错 [nx,ny,nz] 法线
// mesh.uvs: Float32Array — 交错 [u,v] 经纬度映射纹理坐标
// mesh.indices: Uint32Array — 三角形索引列表
```

### `GlobeCamera` `interface`

3D 相机状态子集——coveringTilesGlobe / screenToGlobe 所需的最小字段集合。
与 core/types/viewport.ts 的 CameraState 兼容但不强制完整依赖。

```ts
interface GlobeCamera
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L252`](../../src/packages/globe/src/globe-tile-mesh.ts#L252)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `nearPlane` | `property` | `readonly nearPlane: number` | Finite reversed near distance in metres. |
| `farPlane` | `property` | `readonly farPlane: number` | Finite reversed far distance in metres. |
| `vpMatrix` | `property` | `readonly vpMatrix: Float64Array` | 视图投影矩阵（RTE 空间），Float64Array[16]，column-major；上传 GPU 时截断为 Float32 |
| `inverseVP_ECEF` | `property` | `readonly inverseVP_ECEF: Float64Array` | 逆 VP 矩阵（ECEF 绝对空间版），Float64 精度——用于 screenToGlobe 射线反投影 |
| `inverseVP_RTE` | `property` | `readonly inverseVP_RTE: Float64Array` | 逆 VP 矩阵（RTE 版），Float64 精度——用于大气/天穹 shader 射线方向计算 |
| `cameraECEF` | `property` | `readonly cameraECEF: [number, number, number]` | 相机 ECEF 坐标 [x, y, z]（米），Float64 精度 |
| `center` | `property` | `readonly center: [number, number]` | 注视点经纬度 [lng, lat]（度） |
| `zoom` | `property` | `readonly zoom: number` | 连续 zoom 级别 |
| `altitude` | `property` | `readonly altitude: number` | 相机海拔（米） |
| `horizonDist` | `property` | `readonly horizonDist: number` | 地平线距离（米） |
| `fov` | `property` | `readonly fov: number` | 垂直 FOV（弧度） |
| `viewportWidth` | `property` | `readonly viewportWidth: number` | 视口宽度（CSS 像素） |
| `viewportHeight` | `property` | `readonly viewportHeight: number` | 视口高度（CSS 像素） |
| `ellipsoid` | `property` | `readonly ellipsoid?: Ellipsoid` | 可选椭球体参数。 默认 WGS84。设为月球/火星椭球体可渲染非地球天体。 影响球面视锥、地平线裁剪和投影误差计算。 |

### `GlobePointStyle` `interface` `@experimental`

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

### `GlobeTileID` `interface`

3D Globe 瓦片标识——渲染调度用的完整标识。
v3 变更：常规层级使用数值键，高层级自动回退字符串键，并新增 schemeId。

```ts
interface GlobeTileID
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L201`](../../src/packages/globe/src/globe-tile-mesh.ts#L201)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `z` | `property` | `readonly z: number` | 瓦片 zoom 级别 |
| `x` | `property` | `readonly x: number` | 瓦片列号 |
| `y` | `property` | `readonly y: number` | 瓦片行号 |
| `key` | `property` | `readonly key: number \| string` | 安全缓存键；zoom≤17 为 number，更高 zoom 自动回退为 string。 |
| `distToCamera` | `property` | `readonly distToCamera: number` | 与相机注视点的大圆距离（米），用于排序 |
| `schemeId` | `property` | `readonly schemeId: number` | 方案 ID，轻量引用而非完整 TilingScheme 对象 |

### `GlobeTileMesh` `interface`

Globe 瓦片曲面网格（含裙边几何）。
positions 使用 Float64Array（ECEF 精度），normals/uvs 使用 Float32Array（GPU 精度足够）。
vertexCount 包含主网格和裙边顶点之和。

```ts
interface GlobeTileMesh
```

源码定位: [`src/packages/globe/src/globe-tile-mesh.ts#L177`](../../src/packages/globe/src/globe-tile-mesh.ts#L177)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `positions` | `property` | `readonly positions: Float64Array` | ECEF 坐标，Float64 紧凑排列 [x0,y0,z0, x1,y1,z1, ...]，每顶点 3 个分量 |
| `normals` | `property` | `readonly normals: Float32Array` | 椭球面法线（球面近似），Float32 紧凑排列 |
| `uvs` | `property` | `readonly uvs: Float32Array` | UV 纹理坐标，Float32 紧凑排列 [u0,v0, u1,v1, ...]，u∈[0,1] v∈[0,1] |
| `indices` | `property` | `readonly indices: Uint32Array` | 三角形索引，CCW 正面朝外 |
| `vertexCount` | `property` | `readonly vertexCount: number` | 顶点总数 = 主网格 (segments+1)² + 裙边顶点 |
| `indexCount` | `property` | `readonly indexCount: number` | 索引总数（主网格 + 裙边三角形） |
| `boundingSphere` | `property` | `readonly boundingSphere: { readonly center: [number, number, number]; readonly radius: number; }` | 包围球（ECEF 坐标），用于 Frustum Culling，涵盖主网格和裙边 |

### `LODGeomorphConfig` `interface`

LOD Geomorph 配置参数。

```ts
interface LODGeomorphConfig
```

源码定位: [`src/packages/globe/src/lod-geomorph.ts#L37`](../../src/packages/globe/src/lod-geomorph.ts#L37)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `morphStart` | `property` | `readonly morphStart: number` | Morph 开始的归一化距离（0 = 此距离时还未开始 morph） |
| `morphEnd` | `property` | `readonly morphEnd: number` | Morph 完成的归一化距离（≥ 此距离时完全退化为父级网格） |

### `SkyboxRenderContext` `interface`

渲染上下文。

```ts
interface SkyboxRenderContext
```

源码定位: [`src/packages/globe/src/skybox.ts#L74`](../../src/packages/globe/src/skybox.ts#L74)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `viewProjectionMatrix` | `property` | `readonly viewProjectionMatrix: Float32Array` | 视图投影矩阵（Float32Array[16]，列主序）。 |
| `viewportWidth` | `property` | `readonly viewportWidth: number` | 视口宽度（像素）。 |
| `viewportHeight` | `property` | `readonly viewportHeight: number` | 视口高度（像素）。 |

### `SkyboxRenderer` `interface`

星空渲染器公共接口。

```ts
interface SkyboxRenderer
```

源码定位: [`src/packages/globe/src/skybox.ts#L88`](../../src/packages/globe/src/skybox.ts#L88)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `render` | `method` | `render(ctx: SkyboxRenderContext): void` | 渲染星空背景（每帧调用）。 |
| `setStarCount` | `method` | `setStarCount(count: number): void` | 更改恒星数量并重新生成星空数据。 |
| `setRotation` | `method` | `setRotation(radians: number): void` | 设置天穹旋转角度（弧度，绕 Y 轴）。 |
| `getStarData` | `method` | `getStarData(): { data: Float32Array; count: number }` | 获取当前恒星位置 + 颜色数据（用于 GPU 上传）。 |
| `destroy` | `method` | `destroy(): void` | 释放内部资源。 |

### `SkyboxRendererOptions` `interface`

星空渲染器构造选项。

```ts
interface SkyboxRendererOptions
```

源码定位: [`src/packages/globe/src/skybox.ts#L60`](../../src/packages/globe/src/skybox.ts#L60)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `starCount` | `property` | `readonly starCount?: number` | 恒星数量，默认 8000。 |
| `seed` | `property` | `readonly seed?: number` | 随机种子（用于可复现的星空），默认 42。 |
| `rotation` | `property` | `readonly rotation?: number` | 初始天穹旋转（弧度，绕 Y 轴），默认 0。 |

### `StarfieldData` `interface`

星空数据，包含顶点缓冲区数据和星数量。
每颗星用 4 个 float 表示：[x, y, z, brightness]。
x/y/z 是单位球面上的位置，brightness ∈ [0, 1]。

```ts
interface StarfieldData
```

源码定位: [`src/packages/globe/src/GlobeRenderer.ts#L203`](../../src/packages/globe/src/GlobeRenderer.ts#L203)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `buffer` | `property` | `readonly buffer: Float32Array` | 星空顶点数据缓冲区。 Float32Array，每 4 个元素描述一颗星：[x, y, z, brightness]。 总长度 = count × 4。 x/y/z 为单位球面方向向量，brightness ∈ [0, 1]（视星等映射后的亮度）。 |
| `count` | `property` | `readonly count: number` | 星的总数量，等于 buffer.length / 4 |

**示例**:

```ts
const starfield: StarfieldData = {
  buffer: new Float32Array(40000), // 10000 stars × 4 floats
  count: 10000,
};
```

### `SunPosition` `interface`

Compatibility result at longitude/latitude zero, in local east/north/up axes.

```ts
interface SunPosition
```

源码定位: [`src/packages/globe/src/sun.ts#L5`](../../src/packages/globe/src/sun.ts#L5)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `azimuth` | `property` | `readonly azimuth: number` | Clockwise azimuth from north, radians in [0, 2π). |
| `altitude` | `property` | `readonly altitude: number` | Geometric elevation above the horizon, radians in [-π/2, π/2]. |
| `direction` | `property` | `readonly direction: [number, number, number]` | Earth-centred direction expressed in the reference ENU basis. |

---

## `@gis-forge/layer-tile-raster`

- **架构层**: `L4`（分组 `L4`）
- **入口文件**: [`src/packages/layer-tile-raster/src/index.ts`](../../src/packages/layer-tile-raster/src/index.ts)
- **职责**: 栅格瓦片图层（XYZ/TMS/WMTS 异步纹理上传与渐进回退）

### `TerrainMeshBudget` `class` `@internal`

每张地图独占一份预算。图层在 onUpdate 登记需求，首个 encode 按轮次分配。
只以渲染通道识别同帧，允许宿主连续复用相机快照。

```ts
class TerrainMeshBudget
```

源码定位: [`src/packages/layer-tile-raster/src/terrain-mesh-budget.ts#L10`](../../src/packages/layer-tile-raster/src/terrain-mesh-budget.ts#L10)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `request` | `method` | `request(owner: object, count: number): void` | 上报当前可见、待处理的不同网格数。 |
| `take` | `method` | `take(pass: GPURenderPassEncoder, owner: object): number` | 领取一次当前绘制通道的配额，重复领取返回零。 |
| `release` | `method` | `release(owner: object): void` | 移除不再参与本地图绘制的图层，避免保留其 GPU 资源引用。 |

**示例**:

```ts
const budget = new TerrainMeshBudget(); budget.request(raster, 3);
```

### `createRasterTileLayer` `function` `@experimental`

创建栅格瓦片图层完整实例。
包含 O(1) LRU 缓存、请求调度、父瓦片占位、相机相对坐标、
WebGPU 管线创建和 encode() 完整绘制实现。

```ts
function createRasterTileLayer(opts: RasterTileLayerOptions): RasterTileLayer
```

源码定位: [`src/packages/layer-tile-raster/src/RasterTileLayer.ts#L2611`](../../src/packages/layer-tile-raster/src/RasterTileLayer.ts#L2611)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `opts` | `RasterTileLayerOptions` | 必填 | 构造选项 |

**返回值**: `RasterTileLayer` — 完整 RasterTileLayer 实例

**示例**:

```ts
const layer = createRasterTileLayer({
  id: 'osm', source: 'osm-tiles',
  tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
  tileSize: 256,
});
```

### `resolveTerrainLight` `function` `@internal`

在地图修改状态前验证方向光并转换为统一地表的参数。

```ts
function resolveTerrainLight(light: LightSpec): TerrainLight
```

源码定位: [`src/packages/layer-tile-raster/src/terrain-light.ts#L132`](../../src/packages/layer-tile-raster/src/terrain-light.ts#L132)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `light` | `LightSpec` | 必填 | 包含全部或部分字段的光照规格 |

**返回值**: `TerrainLight` — 可供各影像层共享的只读光照快照

**示例**:

```ts
resolveTerrainLight({ anchor: 'viewport', position: [1.15, 90, 45] })
```

### `RasterTileLayer` `interface` `@experimental`

栅格瓦片图层公开接口。

```ts
interface RasterTileLayer extends Layer
```

源码定位: [`src/packages/layer-tile-raster/src/RasterTileLayer.ts#L629`](../../src/packages/layer-tile-raster/src/RasterTileLayer.ts#L629)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'raster'` | 图层类型鉴别字面量 |
| `visibleTiles` | `property` | `readonly visibleTiles: number` | 当前帧可见瓦片数 |
| `hasVisibleImagery` | `property` | `readonly hasVisibleImagery: boolean` | 当前视口是否有可绘制影像，不含只为过渡保留的旧视口瓦片。 |
| `loadingTiles` | `property` | `readonly loadingTiles: number` | 加载中瓦片数 |
| `cachedTileCount` | `property` | `readonly cachedTileCount: number` | 缓存总瓦片数 |
| `isOverzoomed` | `property` | `readonly isOverzoomed: boolean` | 当前是否处于 overzoom 状态（camera.zoom > maxNativeZoom） |
| `currentOverzoomLevels` | `property` | `readonly currentOverzoomLevels: number` | 当前 overzoom 级数（0 = 正常，>0 = overzoom 中） |
| `setBrightness` | `method` | `setBrightness(value: number): void` |  |
| `getBrightness` | `method` | `getBrightness(): number` |  |
| `setContrast` | `method` | `setContrast(value: number): void` |  |
| `getContrast` | `method` | `getContrast(): number` |  |
| `setSaturation` | `method` | `setSaturation(value: number): void` |  |
| `getSaturation` | `method` | `getSaturation(): number` |  |
| `setHueRotate` | `method` | `setHueRotate(degrees: number): void` |  |
| `getHueRotate` | `method` | `getHueRotate(): number` |  |
| `setFadeDuration` | `method` | `setFadeDuration(ms: number): void` |  |
| `waitForIdle` | `method` | `waitForIdle(): Promise<void>` | 方案八 IdleDetector：所有瓦片加载完成后 resolve。 可用于截图等需要等待完整渲染的场景。 |
| `isIdle` | `method` | `isIdle(): boolean` | 当前是否处于 idle（无进行中的瓦片加载）。 |
| `setRenderEnabled` | `method` | `setRenderEnabled(enabled: boolean): void` | 启/停该图层的绘制编码。保留瓦片下载 / 缓存等所有能力，仅禁用 `encode` 的实际 draw call。 停绘期间仍可访问缓存。2.5D 统一地表通过 setTerrainSource 配置。 |
| `whenReady` | `method` | `whenReady(): Promise<void>` | 等待已挂载图层的统一地表管线。 |
| `setTerrainSource` | `method` | `setTerrainSource(source: (() => TerrainSurfaceSource \| null) \| null, budget?: TerrainMeshBudget, light?: TerrainLight): void` | 切换统一地表，缺失高程时在同一网格上显示平地。 |
| `prepareTerrainFrame` | `method` | `prepareTerrainFrame?(pass: GPURenderPassEncoder, camera: CameraState, now: number): boolean` | 在地图确定最终的地形相机之前，定格本帧地表并领取共享配额。 |
| `querySurfaceElevation` | `method` | `querySurfaceElevation(lng: number, lat: number): number \| null` | Rendered elevation in metres, including the current geometry transition. |
| `getTextureForTile` | `method` | `getTextureForTile(z: number, x: number, y: number): GPUTexture \| null` | 同步读取已就绪瓦片的 GPU 纹理（若存在）。 供地形层 drape 借用，避免重复下载 OSM。 |
| `requireTile` | `method` | `requireTile(z: number, x: number, y: number): void` | 异步触发指定瓦片的加载（若缓存/待队列中都没有）。 地形层在 drape 贴图未命中时调用，让下次命中可立即拿到。 |

### `RasterTileLayerOptions` `interface`

栅格瓦片图层构造选项。

```ts
interface RasterTileLayerOptions
```

源码定位: [`src/packages/layer-tile-raster/src/RasterTileLayer.ts#L564`](../../src/packages/layer-tile-raster/src/RasterTileLayer.ts#L564)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 图层唯一 ID |
| `source` | `property` | `readonly source: string` | 绑定的栅格数据源 ID |
| `tiles` | `property` | `readonly tiles?: string[]` | 瓦片 URL 模板列表，支持北向 XYZ 的 {z}/{x}/{y} 或 {quadkey}。 |
| `tileSize` | `property` | `readonly tileSize?: number` | 瓦片像素尺寸，可选，默认 256 |
| `opacity` | `property` | `readonly opacity?: number` | 初始不透明度 [0,1]，默认 1 |
| `minzoom` | `property` | `readonly minzoom?: number` | 最小可见缩放级别，默认 0 |
| `maxzoom` | `property` | `readonly maxzoom?: number` | 最大可见缩放级别，默认 22 |
| `fadeDuration` | `property` | `readonly fadeDuration?: number` | 渐显时长（毫秒），默认 300 |
| `projection` | `property` | `readonly projection?: string` | 投影标识，默认 'mercator' |
| `minNativeZoom` | `property` | `readonly minNativeZoom?: number` | 数据源最小原生 zoom（有些源不提供低 zoom 瓦片），默认等于 minzoom。 当 camera.zoom < minNativeZoom 时触发 underzoom（缩小显示 minNativeZoom 瓦片）。 |
| `maxNativeZoom` | `property` | `readonly maxNativeZoom?: number` | 数据源最大原生 zoom（源实际提供瓦片的最高级别），默认等于 maxzoom。 当 camera.zoom > maxNativeZoom 时触发 overzoom（放大显示子区域）。 注意与 maxzoom 不同：maxzoom 控制图层最大可见级别，maxNativeZoom 控制数据源边界。 |
| `overzoom` | `property` | `readonly overzoom?: Partial<OverzoomConfig>` | Overzoom 配置，控制超出数据源 zoom 范围时的行为。 部分字段可省略，未指定的字段使用默认值 { strategy:'scale', maxOverzoom:6, maxUnderzoom:0 }。 |
| `fadeInZoom` | `property` | `readonly fadeInZoom?: { readonly start: number; readonly end: number }` | Zoom fade-in 范围——图层在 [start, end] 范围内从透明渐变为不透明。 用于多图层平滑切换（如位图→矢量过渡）。 |
| `fadeOutZoom` | `property` | `readonly fadeOutZoom?: { readonly start: number; readonly end: number }` | Zoom fade-out 范围——图层在 [start, end] 范围内从不透明渐变为透明。 用于多图层平滑切换。 |
| `paint` | `property` | `readonly paint?: Record<string, unknown>` | paint 属性 |
| `layout` | `property` | `readonly layout?: Record<string, unknown>` | layout 属性 |

**示例**:

```ts
const opts: RasterTileLayerOptions = {
  id: 'satellite',
  source: 'mapbox-satellite',
  tiles: ['https://tile.example.com/{z}/{x}/{y}.png'],
  tileSize: 256,
  opacity: 0.9,
  minzoom: 0,
  maxzoom: 19,
};
```

### `TerrainLight` `interface`

由宿主分发到各影像表面的不可变方向光。

```ts
interface TerrainLight
```

源码定位: [`src/packages/layer-tile-raster/src/terrain-light.ts#L45`](../../src/packages/layer-tile-raster/src/terrain-light.ts#L45)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `viewport` | `property` | `readonly viewport: boolean` | 为 true 时在每帧将屏幕方位角旋转至地图方位角。 |
| `azimuth` | `property` | `readonly azimuth: number` | 顺时针方位角，弧度。 |
| `horizontal` | `property` | `readonly horizontal: number` | 光源水平单位分量。 |
| `up` | `property` | `readonly up: number` | 光源竖直单位分量。 |
| `colorIntensity` | `property` | `readonly colorIntensity: readonly [number, number, number, number]` | sRGB 归一化颜色及与 alpha 合并的强度。 |

---

## `@gis-forge/layer-tile-vector`

- **架构层**: `L4`（分组 `L4`）
- **入口文件**: [`src/packages/layer-tile-vector/src/index.ts`](../../src/packages/layer-tile-vector/src/index.ts)
- **职责**: MVT 矢量瓦片解码与多维度统一渲染图层

### `UnifiedVectorTiles` `class`

Map source serving the same logical MVT features in planar, tilted and globe views.

```ts
class UnifiedVectorTiles
```

源码定位: [`src/packages/layer-tile-vector/src/unified-vector.ts#L14`](../../src/packages/layer-tile-vector/src/unified-vector.ts#L14)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(options: UnifiedTileOptions, changed: (features:Feature[])=>void, fail: (cause:unknown)=>void)` | Configure an XYZ URL and optional logical layer. |
| `update` | `method` | `update(lon: number, lat: number, zoom: number, width: number, height: number): void` | Recompute coverage only when the integer tile range changes. |
| `destroy` | `method` | `destroy(): void` | Release downloads, workers and retained data. |

### `createVectorTileLayer` `function` `@experimental`

创建矢量瓦片图层实例。
返回完整的 {@link VectorTileLayer} 实现，包含每瓦片要素管理、
空间查询和 GPU 编码桩。

GPU 渲染管线（encode/encodePicking）在 MVP 阶段为桩实现——
完整管线需要 L2/ShaderAssembler + PipelineCache 协同，
将在后续 Sprint 接入。

```ts
function createVectorTileLayer(opts: VectorTileLayerOptions): VectorTileLayer
```

源码定位: [`src/packages/layer-tile-vector/src/VectorTileLayer.ts#L522`](../../src/packages/layer-tile-vector/src/VectorTileLayer.ts#L522)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `opts` | `VectorTileLayerOptions` | 必填 | 矢量图层构造选项 |

**返回值**: `VectorTileLayer` — 完整的 VectorTileLayer 实例

**示例**:

```ts
const vectorLayer = createVectorTileLayer({
  id: 'water',
  source: 'openmaptiles',
  sourceLayer: 'water',
  renderType: 'fill',
  paint: { 'fill-color': '#0f3460' },
});
sceneGraph.addLayer(vectorLayer);
```

### `VectorTileLayer` `interface`

矢量瓦片图层接口——在 Layer 基础上扩展要素查询和瓦片状态查询。
实例由 `createVectorTileLayer` 工厂创建。

```ts
interface VectorTileLayer extends Layer
```

源码定位: [`src/packages/layer-tile-vector/src/VectorTileLayer.ts#L203`](../../src/packages/layer-tile-vector/src/VectorTileLayer.ts#L203)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: string` | 图层渲染子类型（'fill' \| 'line' \| 'circle' \| 'symbol' \| 'fill-extrusion'） |
| `visibleFeatureCount` | `property` | `readonly visibleFeatureCount: number` | 当前所有已加载瓦片中可见要素总数 |
| `loadedTileCount` | `property` | `readonly loadedTileCount: number` | 已加载瓦片总数 |
| `queryFeatures` | `method` | `queryFeatures(bbox: BBox2D, filter?: FilterExpression): Feature[]` | 按包围盒查询要素（CPU 端空间查询）。 遍历所有已加载瓦片中的要素，返回几何包围盒与查询范围相交的要素。 |
| `queryRenderedFeatures` | `method` | `queryRenderedFeatures(point: [number, number]): Feature[]` | 按屏幕坐标查询渲染要素。 使用 PickingEngine 在拾取 Pass 中查找屏幕坐标处命中的要素。 MVP 阶段返回空数组（完整实现需 GPU readback）。 |

**示例**:

```ts
const layer = createVectorTileLayer({
  id: 'roads',
  source: 'openmaptiles',
  sourceLayer: 'transportation',
  renderType: 'line',
  paint: { 'line-color': '#888', 'line-width': 2 },
});
const hits = layer.queryFeatures({ west: 116, south: 39, east: 117, north: 40 });
```

### `VectorTileLayerOptions` `interface`

矢量瓦片图层构造选项。
由用户传入 `createVectorTileLayer`，驱动图层初始化。

```ts
interface VectorTileLayerOptions
```

源码定位: [`src/packages/layer-tile-vector/src/VectorTileLayer.ts#L86`](../../src/packages/layer-tile-vector/src/VectorTileLayer.ts#L86)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 图层唯一 ID，在同一地图实例内不得重复。 必填。 |
| `source` | `property` | `readonly source: string` | 绑定的矢量数据源 ID（对应 StyleSpec.sources 中的键名）。 必填。 |
| `sourceLayer` | `property` | `readonly sourceLayer?: string` | MVT 矢量瓦片中的子图层名称（source-layer）。 一个矢量瓦片数据源通常包含多个逻辑子图层（如 'building', 'water', 'road'）， 此字段指定当前图层绑定哪一个子图层的要素。 可选——若数据源仅含一个子图层可省略。 |
| `renderType` | `property` | `readonly renderType: 'fill' \| 'line' \| 'circle' \| 'symbol' \| 'fill-extrusion'` | 渲染类型，决定使用哪套 GPU 管线和着色器模块。 支持值：'fill' \| 'line' \| 'circle' \| 'symbol' \| 'fill-extrusion'。 必填。 |
| `filter` | `property` | `readonly filter?: FilterExpression` | 要素过滤表达式（v8 样式规范 filter）。 仅渲染满足此表达式的要素。 可选——缺省渲染子图层的所有要素。 |
| `paint` | `property` | `readonly paint?: Record<string, unknown>` | paint 属性表（v8 样式规范 paint 属性子集）。 具体可用键取决于 renderType，如 fill-color, line-width, circle-radius 等。 值可以是常量或样式表达式。 可选。 |
| `layout` | `property` | `readonly layout?: Record<string, unknown>` | layout 属性表（v8 样式规范 layout 属性子集）。 具体可用键取决于 renderType，如 line-cap, symbol-placement 等。 可选。 |
| `minzoom` | `property` | `readonly minzoom?: number` | 图层可见的最小缩放级别（含）。 范围 [0, 22]。 可选，默认 0。 |
| `maxzoom` | `property` | `readonly maxzoom?: number` | 图层可见的最大缩放级别（含）。 范围 [0, 22]，必须 ≥ minzoom。 可选，默认 22。 |
| `opacity` | `property` | `readonly opacity?: number` | 图层初始不透明度。 范围 [0, 1]。 可选，默认 1。 |
| `projection` | `property` | `readonly projection?: string` | 投影标识。 可选，默认 `'mercator'`。 |

**示例**:

```ts
const opts: VectorTileLayerOptions = {
  id: 'buildings',
  source: 'openmaptiles',
  sourceLayer: 'building',
  renderType: 'fill-extrusion',
  minzoom: 14,
  maxzoom: 22,
  filter: ['>', ['get', 'height'], 0],
  paint: {
    'fill-extrusion-color': '#aaa',
    'fill-extrusion-height': ['get', 'height'],
    'fill-extrusion-opacity': 0.8,
  },
  layout: { visibility: 'visible' },
};
```

### `decodeMVT` `function` `@stable` re-exported from `@gis-forge/core`

解码 MVT（Mapbox Vector Tile）二进制数据为结构化瓦片对象。

MVT 顶层为 Tile 消息，包含重复的 Layer 子消息（字段号 3）。

```ts
function decodeMVT(buffer: ArrayBuffer, strict: boolean = false): MVTTile
```

源码定位: [`src/packages/core/src/algorithm/mvt-decoder.ts#L659`](../../src/packages/core/src/algorithm/mvt-decoder.ts#L659)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `buffer` | `ArrayBuffer` | 必填 | MVT 二进制数据（通常从 fetch 获得） |
| `strict` | `boolean` | 可选 | 抛出图层解码错误，默认允许读取其他有效图层。 |

**返回值**: `MVTTile` — 解码后的 MVTTile

**示例**:

```ts
const response = await fetch(tileUrl);
const buf = await response.arrayBuffer();
const tile = decodeMVT(buf);
for (const layer of tile.layers) {
  console.log(layer.name, layer.features.length);
}
```

### `MVTFeature` `interface` re-exported from `@gis-forge/core`

MVT 解码后的单个要素。

```ts
interface MVTFeature
```

源码定位: [`src/packages/core/src/algorithm/mvt-decoder.ts#L88`](../../src/packages/core/src/algorithm/mvt-decoder.ts#L88)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: number \| null` | 要素 ID（可选，MVT 规范中为可选 uint64）。 |
| `id64` | `property` | `readonly id64?: string` | Decimal ID for uint64 values outside JS safe integer range. |
| `type` | `property` | `readonly type: MVTGeometryType` | 几何类型。 |
| `properties` | `property` | `readonly properties: Record<string, string \| number \| boolean \| null>` | 属性表（键值对）。 值类型可为 string \| number \| boolean \| null。 |
| `geometry` | `property` | `readonly geometry: number[][][]` | 解码后的几何坐标。 点：[[x, y], ...] 线：[[x0,y0], [x1,y1], ...]（多段为嵌套数组） 面：[外环, ...内环]，每环为 [x,y][] 序列 坐标单位为瓦片坐标（0~extent）。 |

### `MVTLayer` `interface` re-exported from `@gis-forge/core`

MVT 解码后的单个图层。

```ts
interface MVTLayer
```

源码定位: [`src/packages/core/src/algorithm/mvt-decoder.ts#L116`](../../src/packages/core/src/algorithm/mvt-decoder.ts#L116)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `name` | `property` | `readonly name: string` | 层名称。 |
| `extent` | `property` | `readonly extent: number` | 坐标范围（通常 4096）。 |
| `features` | `property` | `readonly features: MVTFeature[]` | 层内要素列表。 |

### `MVTTile` `interface` re-exported from `@gis-forge/core`

MVT 解码后的完整瓦片。

```ts
interface MVTTile
```

源码定位: [`src/packages/core/src/algorithm/mvt-decoder.ts#L130`](../../src/packages/core/src/algorithm/mvt-decoder.ts#L130)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `layers` | `property` | `readonly layers: MVTLayer[]` | 层列表（有序）。 |

### `MVTGeometryType` `type` re-exported from `@gis-forge/core`

MVT 要素几何类型字面量。

```ts
type MVTGeometryType = 'Unknown' | 'Point' | 'LineString' | 'Polygon'
```

源码定位: [`src/packages/core/src/algorithm/mvt-decoder.ts#L83`](../../src/packages/core/src/algorithm/mvt-decoder.ts#L83)

---

## `@gis-forge/layer-geojson`

- **架构层**: `L4`（分组 `L4`）
- **入口文件**: [`src/packages/layer-geojson/src/index.ts`](../../src/packages/layer-geojson/src/index.ts)
- **职责**: GeoJSON 矢量图层（面/线/点三角剖分、表达式过滤与要素状态）

### `createGeoJSONLayer` `function` `@experimental`

创建 GeoJSON 图层实例。
返回完整的 {@link GeoJSONLayer} 实现，包含数据解析、
聚合逻辑、空间查询和 GPU 编码桩。

```ts
function createGeoJSONLayer(opts: GeoJSONLayerOptions): GeoJSONLayer
```

源码定位: [`src/packages/layer-geojson/src/GeoJSONLayer.ts#L1067`](../../src/packages/layer-geojson/src/GeoJSONLayer.ts#L1067)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `opts` | `GeoJSONLayerOptions` | 必填 | GeoJSON 图层构造选项 |

**返回值**: `GeoJSONLayer` — 完整的 GeoJSONLayer 实例

**示例**:

```ts
const geojsonLayer = createGeoJSONLayer({
  id: 'earthquakes',
  data: 'https://example.com/earthquakes.geojson',
  renderType: 'circle',
  cluster: true,
  clusterRadius: 60,
  paint: { 'circle-radius': 6, 'circle-color': '#f00' },
});
sceneGraph.addLayer(geojsonLayer);
```

### `createGeoJSONVT` `function` `@stable`

创建 GeoJSON 瓦片切片器。
将 GeoJSON 数据预处理并按需切片到任意瓦片坐标。

```ts
function createGeoJSONVT(data: Record<string, unknown>, options?: GeoJSONVTOptions): GeoJSONVT
```

源码定位: [`src/packages/layer-geojson/src/geojson-vt.ts#L653`](../../src/packages/layer-geojson/src/geojson-vt.ts#L653)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `data` | `Record<string, unknown>` | 必填 | GeoJSON 对象（FeatureCollection 或 Feature） |
| `options` | `GeoJSONVTOptions` | 可选 | 切片选项 |

**返回值**: `GeoJSONVT` — GeoJSONVT 实例

**示例**:

```ts
const vt = createGeoJSONVT(geojsonData, { maxZoom: 16 });
const tile = vt.getTile(10, 512, 341);
if (tile) {
  for (const f of tile.features) {
    console.log(f.type, f.geometry);
  }
}
```

### `matchesGeoJSONFilter` `function` `@experimental`

在同一语义下处理旧版属性过滤和表达式过滤，保留布尔短路。

```ts
function matchesGeoJSONFilter(feature: Feature, filter: FilterExpression | null | undefined, zoom: number): boolean
```

源码定位: [`src/packages/layer-geojson/src/circle-style.ts#L44`](../../src/packages/layer-geojson/src/circle-style.ts#L44)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `feature` | `Feature` | 必填 | 源对象中的要素 |
| `filter` | `FilterExpression \| null \| undefined` | 必填 | 样式过滤条件，未设置时全选 |
| `zoom` | `number` | 必填 | 查询或绘制时的连续缩放级别 |

**返回值**: `boolean` — 是否匹配

**示例**:

```ts
matchesGeoJSONFilter(feature, ['==', ['get', 'kind'], 'park'], 10)
```

### `GeoJSONIncrementalDiffStats` `interface`

`setDataIncremental` 最近一次执行的要素差异统计。
用于调试与性能观测（避免全量重建时的重复工作）。

```ts
interface GeoJSONIncrementalDiffStats
```

源码定位: [`src/packages/layer-geojson/src/GeoJSONLayer.ts#L261`](../../src/packages/layer-geojson/src/GeoJSONLayer.ts#L261)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `added` | `property` | `readonly added: number` | 相对上一快照新出现的要素 id 数量 |
| `removed` | `property` | `readonly removed: number` | 上一快照存在但本次数据中缺失的要素 id 数量 |
| `modified` | `property` | `readonly modified: number` | id 仍存在但 geometry 或 properties 发生变化的要素数量 |
| `unchanged` | `property` | `readonly unchanged: number` | 内容完全相同的要素数量 |

### `GeoJSONLayer` `interface`

GeoJSON 图层接口——在 Layer 基础上扩展数据更新、聚合查询和要素查询。
实例由 `createGeoJSONLayer` 工厂创建。

```ts
interface GeoJSONLayer extends Layer
```

源码定位: [`src/packages/layer-geojson/src/GeoJSONLayer.ts#L290`](../../src/packages/layer-geojson/src/GeoJSONLayer.ts#L290)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `whenReady` | `method` | `whenReady(): Promise<void>` | 等待当前图层 GPU 管线及帧绑定完成。 |
| `setFilter` | `method` | `setFilter(filter: FilterExpression \| null): void` | 更新图层过滤条件。 |
| `hitTest` | `method` | `hitTest(pointOrBox?: CircleQuery): Feature[]` | 从最后绘制的圆点实例查询屏幕覆盖，供地图异步查询和事件使用。 |
| `pickCircles` | `method` | `pickCircles(point: [number, number]): PickResult[]` | 读取命中的实际子点及其裁剪空间深度，供地图派发图层事件。 |
| `type` | `property` | `readonly type: string` | 图层渲染子类型 |
| `visibleFeatureCount` | `property` | `readonly visibleFeatureCount: number` | 当前可见（经缩放/过滤后）的要素总数 |
| `totalFeatureCount` | `property` | `readonly totalFeatureCount: number` | 数据集中的要素总数（含聚合前的原始要素） |
| `setData` | `method` | `setData(data: string \| object): void` | 替换图层数据。 接受 GeoJSON FeatureCollection、单个 Feature、Geometry 对象或 URL 字符串。 触发完整的数据处理流程（解析→聚合→GPU 缓冲区重建）。 |
| `setDataIncremental` | `method` | `setDataIncremental(newData: FeatureCollection): GeoJSONIncrementalDiffStats` | 基于要素 id（或 `properties.id` 或数组下标）对现有数据做差分更新， 仅对新增 / 删除 / 修改的要素触发重新索引与（在必要时）重新聚合。 |
| `lastIncrementalDiffStats` | `property` | `readonly lastIncrementalDiffStats: GeoJSONIncrementalDiffStats \| null` | 最近一次 `setDataIncremental` 的差分统计；若尚未调用过增量更新则为 `null`。 |
| `getData` | `method` | `getData(): FeatureCollection` | 读取当前数据（FeatureCollection 格式）。 |
| `getClusterExpansionZoom` | `method` | `getClusterExpansionZoom(clusterId: number): number` | 获取聚合点的展开缩放级别。 返回使得该聚合点拆分为子聚合或单点的最小缩放级别。 |
| `getClusterChildren` | `method` | `getClusterChildren(clusterId: number): Feature[]` | 获取聚合点的直接子节点（子聚合 + 单点）。 |
| `getClusterLeaves` | `method` | `getClusterLeaves(clusterId: number, limit?: number, offset?: number): Feature[]` | 获取聚合点包含的所有叶子要素（完全展开）。 |
| `queryFeatures` | `method` | `queryFeatures(bbox: BBox2D, filter?: FilterExpression): Feature[]` | 按包围盒查询要素。 |
| `queryRenderedFeatures` | `method` | `queryRenderedFeatures(point: [number, number]): Feature[]` | 按屏幕坐标查询渲染要素。 MVP 阶段返回空数组（完整实现需 GPU readback）。 |

**示例**:

```ts
const layer = createGeoJSONLayer({
  id: 'points',
  data: { type: 'FeatureCollection', features: [] },
  renderType: 'circle',
  cluster: true,
});
layer.setData(newFeatureCollection);
const expansion = layer.getClusterExpansionZoom(42);
```

### `GeoJSONLayerOptions` `interface`

GeoJSON 图层构造选项。
由用户传入 `createGeoJSONLayer`，驱动图层初始化。

```ts
interface GeoJSONLayerOptions
```

源码定位: [`src/packages/layer-geojson/src/GeoJSONLayer.ts#L102`](../../src/packages/layer-geojson/src/GeoJSONLayer.ts#L102)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 图层唯一 ID，在同一地图实例内不得重复。 必填。 |
| `source` | `property` | `readonly source?: string` | 宿主源标识，内嵌数据未指定时使用图层 ID。 |
| `data` | `property` | `readonly data: string \| object` | GeoJSON 数据来源。 - `string`: GeoJSON 文件 URL，引擎自动 fetch 并解析 - `object`: 内嵌 GeoJSON 对象（FeatureCollection 或单个 Feature） 必填。 |
| `renderType` | `property` | `readonly renderType: 'fill' \| 'line' \| 'circle' \| 'symbol' \| 'fill-extrusion'` | 渲染类型（决定使用哪套着色器管线）。 支持值：'fill' \| 'line' \| 'circle' \| 'symbol' \| 'fill-extrusion'。 必填。 |
| `cluster` | `property` | `readonly cluster?: boolean` | 是否启用点聚合（Supercluster 风格）。 仅对 Point 几何有效。 可选，默认 false。 |
| `clusterRadius` | `property` | `readonly clusterRadius?: number` | 聚合半径（像素）。 在同一缩放级别下，半径内的点被合并为一个聚合点。 仅在 `cluster: true` 时有效。 可选，默认 50。 |
| `clusterMaxZoom` | `property` | `readonly clusterMaxZoom?: number` | 聚合的最大缩放级别。 超过此级别后不再聚合，显示原始点。 仅在 `cluster: true` 时有效。 可选，默认 14。 |
| `clusterProperties` | `property` | `readonly clusterProperties?: Record<string, [string, unknown]>` | 聚合属性表达式。 键为输出属性名，值为 MapReduce 表达式元组 [operator, mapExpr]。 例如 `{ sum_mag: ['+', ['get', 'mag']] }` 表示对聚合内所有点的 mag 属性求和。 仅在 `cluster: true` 时有效。 可选。 |
| `filter` | `property` | `readonly filter?: FilterExpression` | 要素过滤表达式。 仅渲染满足此表达式的要素。 可选。 |
| `paint` | `property` | `readonly paint?: Record<string, unknown>` | paint 属性表（v8 样式规范）。 可选。 |
| `layout` | `property` | `readonly layout?: Record<string, unknown>` | layout 属性表（v8 样式规范）。 可选。 |
| `tolerance` | `property` | `readonly tolerance?: number` | 几何简化容差（Douglas-Peucker 算法，像素单位）。 值越大简化程度越高，性能越好但精度越低。 可选，默认 0.375。 |
| `buffer` | `property` | `readonly buffer?: number` | 瓦片缓冲区像素数。 扩展瓦片边界，避免边缘要素被裁切。 可选，默认 128。 |
| `keepStaleOnUpdate` | `property` | `readonly keepStaleOnUpdate?: boolean` | setData 更新时是否保留旧数据直到新数据就绪。 true = 新数据加载完成前继续显示旧数据（防止闪烁）。 false = 立即清除旧数据。 可选，默认 false。 |
| `minzoom` | `property` | `readonly minzoom?: number` | 图层可见的最小缩放级别。 可选，默认 0。 |
| `maxzoom` | `property` | `readonly maxzoom?: number` | 图层可见的最大缩放级别。 可选，默认 22。 |
| `opacity` | `property` | `readonly opacity?: number` | 图层初始不透明度。 范围 [0, 1]。 可选，默认 1。 |
| `projection` | `property` | `readonly projection?: string` | 投影标识。 可选，默认 `'mercator'`。 |

**示例**:

```ts
const opts: GeoJSONLayerOptions = {
  id: 'earthquakes',
  data: 'https://example.com/earthquakes.geojson',
  renderType: 'circle',
  cluster: true,
  clusterRadius: 60,
  clusterMaxZoom: 15,
  paint: { 'circle-radius': 8, 'circle-color': '#f00' },
};
```

### `GeoJSONVT` `interface`

GeoJSON-VT 实例接口。

```ts
interface GeoJSONVT
```

源码定位: [`src/packages/layer-geojson/src/geojson-vt.ts#L119`](../../src/packages/layer-geojson/src/geojson-vt.ts#L119)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `getTile` | `method` | `getTile(z: number, x: number, y: number): VTTile \| null` | 获取指定瓦片的切片数据。 |
| `getCachedTileCount` | `method` | `getCachedTileCount(): number` | 获取已缓存的瓦片总数（调试用途）。 |

### `GeoJSONVTOptions` `interface`

GeoJSON-VT 配置选项。

```ts
interface GeoJSONVTOptions
```

源码定位: [`src/packages/layer-geojson/src/geojson-vt.ts#L61`](../../src/packages/layer-geojson/src/geojson-vt.ts#L61)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `maxZoom` | `property` | `readonly maxZoom?: number` | 最大缩放级别，默认 14。 |
| `indexMaxZoom` | `property` | `readonly indexMaxZoom?: number` | 索引构建最大缩放，默认 5。 |
| `tolerance` | `property` | `readonly tolerance?: number` | 简化容差（瓦片坐标比率），默认 3/4096。 |
| `extent` | `property` | `readonly extent?: number` | 瓦片坐标范围，默认 4096。 |
| `buffer` | `property` | `readonly buffer?: number` | 裁剪缓冲（瓦片坐标比率），默认 64/4096。 |

### `SlicedFeature` `interface`

切片后的单个要素。

```ts
interface SlicedFeature
```

源码定位: [`src/packages/layer-geojson/src/geojson-vt.ts#L81`](../../src/packages/layer-geojson/src/geojson-vt.ts#L81)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `index` | `property` | `readonly index: number` | 原始 GeoJSON 要素索引。 |
| `type` | `property` | `readonly type: number` | 几何类型：1=Point, 2=LineString, 3=Polygon。 |
| `geometry` | `property` | `readonly geometry: number[][][]` | 几何坐标（瓦片坐标 [0, extent]）。 点：[x, y][] 线/面：[x, y][][] （环列表） |
| `properties` | `property` | `readonly properties: Record<string, unknown> \| null` | 属性（与原始 GeoJSON 共享引用）。 |
| `id` | `property` | `readonly id: string \| number \| null` | 要素 ID（来自 GeoJSON feature.id）。 |

### `VTTile` `interface`

切片后的单个瓦片。

```ts
interface VTTile
```

源码定位: [`src/packages/layer-geojson/src/geojson-vt.ts#L105`](../../src/packages/layer-geojson/src/geojson-vt.ts#L105)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `features` | `property` | `readonly features: SlicedFeature[]` | 瓦片内要素列表。 |
| `numFeatures` | `property` | `readonly numFeatures: number` | 要素总数。 |
| `numPoints` | `property` | `readonly numPoints: number` | 点数总数（用于统计/调试）。 |

### `buildUnifiedMesh` `function` `@experimental` re-exported from `@gis-forge/core`

在数据发生变化时生成双投影三角形。返回数组可直接将所有权移交主线程。

```ts
function buildUnifiedMesh(features: readonly Feature[], options: UnifiedMeshOptions): Float32Array
```

源码定位: [`src/packages/core/src/algorithm/unified-geometry.ts#L396`](../../src/packages/core/src/algorithm/unified-geometry.ts#L396)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `features` | `readonly Feature[]` | 必填 | 来源要素，空几何和不匹配的图层类型保留编号但不生成三角形。 |
| `options` | `UnifiedMeshOptions` | 必填 | 物理线宽、屏幕半径、颜色与 ID 起点。 |

**返回值**: `Float32Array` — 紧密排布的 20 浮点顶点数组。

**示例**:

```ts
buildUnifiedMesh(features, {kind: 'fill', color: '#aaccee', firstId: 1})
```

### `UNIFIED_VERTEX_FLOATS` `const` re-exported from `@gis-forge/core`

每顶点 80 字节，与渲染管线的 arrayStride 一致。

```ts
const UNIFIED_VERTEX_FLOATS: 20 = 20
```

源码定位: [`src/packages/core/src/algorithm/unified-geometry.ts#L32`](../../src/packages/core/src/algorithm/unified-geometry.ts#L32)

### `UnifiedMeshOptions` `interface` re-exported from `@gis-forge/core`

统一绘制批次。要素自身的同名样式属性优先于图层默认值。

```ts
interface UnifiedMeshOptions
```

源码定位: [`src/packages/core/src/algorithm/unified-geometry.ts#L12`](../../src/packages/core/src/algorithm/unified-geometry.ts#L12)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `kind` | `property` | `readonly kind: 'circle' \| 'line' \| 'fill' \| 'fill-extrusion' \| 'mesh'` | mesh 接受独立三角面片，保留垂直面和每个顶点的高程。 |
| `color` | `property` | `readonly color: string` | 十六进制 CSS 颜色，可选 alpha 通道。 |
| `width` | `property` | `readonly width?: number` | 地表线宽，米，默认 1。 |
| `radius` | `property` | `readonly radius?: number` | 圆点半径，CSS 像素，默认 5。 |
| `height` | `property` | `readonly height?: number` | 拉伸顶面高程，米，默认与底面相同。 |
| `base` | `property` | `readonly base?: number` | 拉伸底面高程，米，默认 0。 |
| `firstId` | `property` | `readonly firstId: number` | 首个要素的拾取编号，RGB8 存储 1～16777215。 |
| `selectionMarker` | `property` | `readonly selectionMarker?: boolean` | When enabled, emit a screen marker for the same ID at overview scales. |

---

## `@gis-forge/layer-extrusion`

- **架构层**: `L4`（分组 `L4`）
- **入口文件**: [`src/packages/layer-extrusion/src/index.ts`](../../src/packages/layer-extrusion/src/index.ts)
- **职责**: 3D 建筑拉伸白模图层（带法线照明与楼顶/立面样式）

### `createExtrusionLayer` `function` `@experimental`

创建 3D 建筑拉伸图层实例。
返回完整的 {@link ExtrusionLayer} 实现，包含多边形拉伸几何生成
（顶面 earcut + 底面 + 侧面）、垂直渐变、Lambert 漫反射光照。

GPU 渲染管线（encode/encodePicking）在 MVP 阶段为桩实现。

```ts
function createExtrusionLayer(opts: ExtrusionLayerOptions): ExtrusionLayer
```

源码定位: [`src/packages/layer-extrusion/src/ExtrusionLayer.ts#L1005`](../../src/packages/layer-extrusion/src/ExtrusionLayer.ts#L1005)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `opts` | `ExtrusionLayerOptions` | 必填 | 拉伸图层构造选项 |

**返回值**: `ExtrusionLayer` — 完整的 ExtrusionLayer 实例

**示例**:

```ts
const extLayer = createExtrusionLayer({
  id: 'buildings-3d',
  source: 'openmaptiles',
  sourceLayer: 'building',
  paint: {
    'fill-extrusion-height': ['get', 'height'],
    'fill-extrusion-base': ['get', 'min_height'],
    'fill-extrusion-color': '#aaa',
    'fill-extrusion-opacity': 0.8,
  },
});
sceneGraph.addLayer(extLayer);
```

### `ExtrusionLayer` `interface`

3D 建筑拉伸图层接口——在 Layer 基础上扩展光照控制和几何统计。
实例由 `createExtrusionLayer` 工厂创建。

```ts
interface ExtrusionLayer extends Layer
```

源码定位: [`src/packages/layer-extrusion/src/ExtrusionLayer.ts#L256`](../../src/packages/layer-extrusion/src/ExtrusionLayer.ts#L256)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'fill-extrusion'` | 图层类型鉴别字面量，固定为 `'fill-extrusion'` |
| `triangleCount` | `property` | `readonly triangleCount: number` | 当前帧渲染的三角形总数 |
| `featureCount` | `property` | `readonly featureCount: number` | 当前帧渲染的要素数量 |
| `setLight` | `method` | `setLight(light: LightSpec): void` | 设置全局光照参数。 |

**示例**:

```ts
const layer = createExtrusionLayer({ id: 'buildings', source: 'omt', sourceLayer: 'building' });
layer.setLight({ anchor: 'viewport', intensity: 0.7, position: [1.15, 200, 40] });
```

### `ExtrusionLayerOptions` `interface`

3D 建筑拉伸图层构造选项。

```ts
interface ExtrusionLayerOptions
```

源码定位: [`src/packages/layer-extrusion/src/ExtrusionLayer.ts#L180`](../../src/packages/layer-extrusion/src/ExtrusionLayer.ts#L180)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 图层唯一 ID。 必填。 |
| `source` | `property` | `readonly source: string` | 绑定的数据源 ID。 必填。 |
| `sourceLayer` | `property` | `readonly sourceLayer?: string` | MVT 矢量瓦片中的 source-layer 名。 仅当 source type 为 vector 时需要。 可选。 |
| `projection` | `property` | `readonly projection?: string` | 投影标识。 可选，默认 `'mercator'`。 |
| `paint` | `property` | `readonly paint?: Record<string, unknown>` | paint 属性表（v8 样式规范 fill-extrusion paint 属性）。 支持键： - `'fill-extrusion-height'`: 拉伸高度（米），number 或 StyleExpression，默认 0 - `'fill-extrusion-base'`: 底部高度（米），number 或 StyleExpression，默认 0 - `'fill-extrusion-color'`: 填充颜色，string 或 StyleExpression，默认 '#000000' - `'fill-extrusion-opacity'`: 不透明度 [0,1]，默认 1 - `'fill-extrusion-translate'`: 平移 [x, y]（像素），默认 [0, 0] - `'fill-extrusion-vertical-gradient'`: 是否启用垂直渐变，默认 true 可选。 |
| `filter` | `property` | `readonly filter?: FilterExpression` | 要素过滤器表达式。 可选。 |
| `minzoom` | `property` | `readonly minzoom?: number` | 图层可见的最小缩放级别。 可选，默认 0。 |
| `maxzoom` | `property` | `readonly maxzoom?: number` | 图层可见的最大缩放级别。 可选，默认 22。 |
| `opacity` | `property` | `readonly opacity?: number` | 初始不透明度。 可选，默认 1。 |

**示例**:

```ts
const opts: ExtrusionLayerOptions = {
  id: 'buildings-3d',
  source: 'openmaptiles',
  sourceLayer: 'building',
  paint: {
    'fill-extrusion-height': ['get', 'height'],
    'fill-extrusion-base': ['get', 'min_height'],
    'fill-extrusion-color': '#aaaaaa',
    'fill-extrusion-opacity': 0.8,
    'fill-extrusion-vertical-gradient': true,
  },
  filter: ['>', ['get', 'height'], 0],
  minzoom: 14,
};
```

---

## `@gis-forge/layer-terrain`

- **架构层**: `L4`（分组 `L4`）
- **入口文件**: [`src/packages/layer-terrain/src/index.ts`](../../src/packages/layer-terrain/src/index.ts)
- **职责**: DEM 高程地形网格图层与夸张系数控制

### `buildTerrainMesh` `function` `@stable`

从 DEM 数据构建地形三角网格。

生成规则网格（resolution × resolution 四边形 → 2×resolution² 三角形），
每个顶点通过双线性插值从 DEM 采样高程，并计算平滑顶点法线。
可选生成裙边几何（skirt）以遮蔽相邻瓦片 LOD 裂缝。

```ts
function buildTerrainMesh(dem: DEMData, options?: TerrainMeshOptions): TerrainMesh
```

源码定位: [`src/packages/layer-terrain/src/terrain-mesh-builder.ts#L309`](../../src/packages/layer-terrain/src/terrain-mesh-builder.ts#L309)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `dem` | `DEMData` | 必填 | DEM 高程数据 |
| `options` | `TerrainMeshOptions` | 可选 | 分辨率、裙边、夸张选项 |

**返回值**: `TerrainMesh` — TerrainMesh 包含 vertices, indices, normals, skirtIndices

**示例**:

```ts
const mesh = buildTerrainMesh(demData, { resolution: 64, exaggeration: 1.5 });
// 上传 mesh.vertices / mesh.indices / mesh.normals 到 GPU
```

### `createTerrainLayer` `function` `@experimental`

创建地形图层实例。
返回完整的 {@link TerrainLayer} 实现，包含 DEM 解码、网格生成、
高程查询、Morphing 过渡和 LOD 边缘约束逻辑。

GPU 渲染管线（encode）在 MVP 阶段为桩实现——
完整管线需要 L2/ShaderAssembler + PipelineCache + FrameGraphBuilder 协同，
将在后续 Sprint 接入。

```ts
function createTerrainLayer(opts: TerrainLayerOptions): TerrainLayer
```

源码定位: [`src/packages/layer-terrain/src/TerrainLayer.ts#L1425`](../../src/packages/layer-terrain/src/TerrainLayer.ts#L1425)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `opts` | `TerrainLayerOptions` | 必填 | 地形图层构造选项 |

**返回值**: `TerrainLayer` — 完整的 TerrainLayer 实例

**示例**:

```ts
const terrainLayer = createTerrainLayer({
  id: 'terrain',
  source: 'mapbox-terrain-dem',
  exaggeration: 1.5,
  meshResolution: 64,
  encoding: 'mapbox',
  enableMorphing: true,
  enableLighting: true,
});
sceneGraph.addLayer(terrainLayer);

// 异步高程查询
const elevation = await terrainLayer.getElevation(116.39, 39.91);
```

### `DEMData` `interface`

DEM（Digital Elevation Model）输入数据。

```ts
interface DEMData
```

源码定位: [`src/packages/layer-terrain/src/terrain-mesh-builder.ts#L73`](../../src/packages/layer-terrain/src/terrain-mesh-builder.ts#L73)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `elevations` | `property` | `readonly elevations: Float32Array` | 高程值数组（行优先，从左上角开始）。 长度 = width × height。 值单位为米。NaN 或 -Infinity 表示无数据。 |
| `width` | `property` | `readonly width: number` | DEM 宽度（像素/采样点数）。 |
| `height` | `property` | `readonly height: number` | DEM 高度（像素/采样点数）。 |

### `TerrainLayer` `interface`

地形图层接口——在 Layer 基础上扩展高程查询、夸张系数控制和网格分辨率调节。
实例由 `createTerrainLayer` 工厂创建。

```ts
interface TerrainLayer extends Layer
```

源码定位: [`src/packages/layer-terrain/src/TerrainLayer.ts#L467`](../../src/packages/layer-terrain/src/TerrainLayer.ts#L467)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'terrain'` | 图层类型鉴别字面量，固定为 `'terrain'` |
| `exaggeration` | `property` | `readonly exaggeration: number` | 当前高程夸张系数（只读，通过 setExaggeration 修改） |
| `getElevation` | `method` | `getElevation(lon: number, lat: number): Promise<number>` | 异步查询指定经纬度的高程值（米）。 使用双线性插值从最接近的已加载 DEM 瓦片中采样。 若对应瓦片未加载，会等待加载完成或超时。 |
| `getElevationSync` | `method` | `getElevationSync(lon: number, lat: number): number \| null` | 同步查询指定经纬度的高程值。 仅在对应 DEM 瓦片已加载到缓存中时返回数值，否则返回 null。 不会触发网络请求，适用于高频调用场景（如鼠标移动）。 |
| `getElevationProfile` | `method` | `getElevationProfile(points: ReadonlyArray<[number, number]>, sampleCount?: number): Promise<number[]>` | 批量查询高程剖面线。 沿给定点列等间距采样，返回每个采样点的高程值数组。 |
| `setExaggeration` | `method` | `setExaggeration(value: number): void` | 设置高程夸张系数。 已加载瓦片的网格不会立即重建——新值将在下一帧 onUpdate 中生效， 后续加载的瓦片将使用新系数。 |
| `setMeshResolution` | `method` | `setMeshResolution(resolution: number): void` | 设置网格分辨率。 已加载瓦片不受影响，新值对后续加载的瓦片生效。 |
| `getElevationTexture` | `method` | `getElevationTexture(): null` | 获取全局高程纹理。 MVP 阶段返回 null——完整实现将返回一个拼合的全局 DEM 纹理， 供其它图层（如水面、阴影）读取地形高度。 |
| `getNormalTexture` | `method` | `getNormalTexture(): null` | 获取全局法线纹理。 MVP 阶段返回 null——完整实现将返回法线贴图用于光照。 |

**示例**:

```ts
const terrain = createTerrainLayer({
  id: 'terrain',
  source: 'mapbox-terrain-dem',
  exaggeration: 1.5,
  encoding: 'mapbox',
});
sceneGraph.addLayer(terrain);

// 查询某点高程
const h = await terrain.getElevation(116.39, 39.91);
console.log(`北京高程: ${h}m`);

// 同步查询（瓦片未加载时返回 null）
const hSync = terrain.getElevationSync(116.39, 39.91);
```

### `TerrainLayerOptions` `interface`

地形图层构造选项。
由用户传入 `createTerrainLayer`，驱动图层初始化。

```ts
interface TerrainLayerOptions
```

源码定位: [`src/packages/layer-terrain/src/TerrainLayer.ts#L170`](../../src/packages/layer-terrain/src/TerrainLayer.ts#L170)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 图层唯一 ID，在同一地图实例内不得重复。 必填。 |
| `source` | `property` | `readonly source: string` | 绑定的 DEM 数据源 ID（对应 StyleSpec.sources 中的键名）。 数据源应提供 Terrain-RGB 或 Terrarium 编码的 PNG 瓦片。 必填。 |
| `exaggeration` | `property` | `readonly exaggeration?: number` | 高程夸张系数。 1.0 = 真实高度，2.0 = 两倍高度。 用于在低山区域增强地形起伏的视觉效果。 范围 [0, 100]。0 = 完全平坦。 可选，默认 1.0。 |
| `meshResolution` | `property` | `readonly meshResolution?: number` | 网格分辨率——每瓦片一条边被分割的段数。 值越大则三角网越精细、高程还原越准确，但顶点数呈二次方增长。 必须为 2 的幂次方，范围 [8, 128]。 可选，默认 32。 |
| `encoding` | `property` | `readonly encoding?: 'mapbox' \| 'terrarium'` | DEM 像素编码格式。 - `'mapbox'`：Mapbox Terrain-RGB。 height = -10000 + (R×65536 + G×256 + B) × 0.1 - `'terrarium'`：Terrarium。 height = (R×256 + G + B/256) - 32768 可选，默认 `'mapbox'`。 |
| `skirtHeight` | `property` | `readonly skirtHeight?: number \| 'auto'` | 裙边高度（米）。 裙边是沿瓦片四边向下延伸的三角条带，用于遮挡相邻瓦片之间的缝隙。 - 数值：固定裙边高度（米） - `'auto'`：根据瓦片高程范围自动计算（最大高差 × SKIRT_HEIGHT_FACTOR） 可选，默认 `'auto'`。 |
| `enableMorphing` | `property` | `readonly enableMorphing?: boolean` | 是否启用 LOD Morphing 过渡。 启用后，瓦片在缩放级别切换时顶点高程在父级和子级之间平滑插值， 避免突变弹跳（popping）。 可选，默认 true。 |
| `morphRange` | `property` | `readonly morphRange?: number` | Morph 过渡区间比例。 当缩放级别的小数部分进入 [1 - morphRange, 1] 时开始过渡。 范围 (0, 1)。值越大过渡区间越长、越平滑但计算量越大。 可选，默认 0.3。 |
| `enableLighting` | `property` | `readonly enableLighting?: boolean` | 是否启用光照计算（基于法线的漫反射着色）。 关闭时使用纯色/纹理着色，无明暗变化。 可选，默认 true。 |
| `minzoom` | `property` | `readonly minzoom?: number` | 图层可见的最小缩放级别（含）。 低于此级别时图层不渲染。 范围 [0, 22]。 可选，默认 0。 |
| `maxzoom` | `property` | `readonly maxzoom?: number` | 图层可见的最大缩放级别（含）。 范围 [0, 22]，必须 ≥ minzoom。 可选，默认 22。 |
| `opacity` | `property` | `readonly opacity?: number` | 图层初始不透明度。 范围 [0, 1]。 可选，默认 1。 |
| `projection` | `property` | `readonly projection?: string` | 投影标识（对应 SceneGraph 的投影分组键）。 可选，默认 `'mercator'`。 |
| `paint` | `property` | `readonly paint?: Record<string, unknown>` | paint 属性表（预留扩展，地形图层暂无 paint 属性）。 可选。 |
| `layout` | `property` | `readonly layout?: Record<string, unknown>` | layout 属性表。 支持键： - `'visibility'`: `'visible'` \| `'none'` 可选。 |

**示例**:

```ts
const opts: TerrainLayerOptions = {
  id: 'terrain-dem',
  source: 'mapbox-terrain-dem',
  exaggeration: 1.5,
  meshResolution: 64,
  encoding: 'mapbox',
  skirtHeight: 'auto',
  enableMorphing: true,
  morphRange: 0.3,
  enableLighting: true,
};
```

### `TerrainMesh` `interface`

构建结果：GPU 可直接消费的缓冲数据。

```ts
interface TerrainMesh
```

源码定位: [`src/packages/layer-terrain/src/terrain-mesh-builder.ts#L114`](../../src/packages/layer-terrain/src/terrain-mesh-builder.ts#L114)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `vertices` | `property` | `readonly vertices: Float32Array` | 顶点位置（Float32Array），每 3 个分量为一个顶点 (x, y, z)。 包含主网格 + 裙边顶点。 x ∈ [0, 1]，y = 归一化高程，z ∈ [0, 1]。 |
| `indices` | `property` | `readonly indices: Uint32Array` | 三角形索引（Uint32Array 或 Uint16Array）， 主网格三角形索引。 |
| `normals` | `property` | `readonly normals: Float32Array` | 顶点法线（Float32Array），每 3 个分量为一个法线 (nx, ny, nz)。 与 vertices 一一对应。 |
| `skirtIndices` | `property` | `readonly skirtIndices: Uint32Array` | 裙边三角形索引（Uint32Array）。 渲染时可单独提交或与主索引合并。 |
| `vertexCount` | `property` | `readonly vertexCount: number` | 主网格顶点数。 |
| `skirtVertexCount` | `property` | `readonly skirtVertexCount: number` | 裙边顶点数。 |
| `triangleCount` | `property` | `readonly triangleCount: number` | 主网格三角形数。 |
| `skirtTriangleCount` | `property` | `readonly skirtTriangleCount: number` | 裙边三角形数。 |
| `minElevation` | `property` | `readonly minElevation: number` | DEM 高程最小值（米）。 |
| `maxElevation` | `property` | `readonly maxElevation: number` | DEM 高程最大值（米）。 |

### `TerrainMeshOptions` `interface`

网格构建选项。

```ts
interface TerrainMeshOptions
```

源码定位: [`src/packages/layer-terrain/src/terrain-mesh-builder.ts#L91`](../../src/packages/layer-terrain/src/terrain-mesh-builder.ts#L91)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `resolution` | `property` | `readonly resolution?: number` | 网格分辨率（每边细分数），默认 64。 实际顶点数 = (resolution+1)²。 必须在 [2, 256] 范围内。 |
| `skirtHeightRatio` | `property` | `readonly skirtHeightRatio?: number` | 裙边高度比例因子（相对高程范围），默认 0.01。 0 表示不生成裙边。 |
| `exaggeration` | `property` | `readonly exaggeration?: number` | 高程夸张系数，默认 1.0。 |

---

## `@gis-forge/layer-cesium-terrain`

- **架构层**: `L4`（分组 `L4`）
- **入口文件**: [`src/packages/layer-cesium-terrain/src/index.ts`](../../src/packages/layer-cesium-terrain/src/index.ts)
- **职责**: Quantized-Mesh（Cesium Terrain）高精度流式地形解码与渲染图层

### `CesiumTerrainProvider` `class`

```ts
class CesiumTerrainProvider
```

源码定位: [`src/packages/layer-cesium-terrain/src/cesium-terrain-provider.ts#L59`](../../src/packages/layer-cesium-terrain/src/cesium-terrain-provider.ts#L59)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(baseUrl: string, options?: CesiumTerrainProviderOptions)` |  |
| `baseUrl` | `getter` | `get baseUrl(): string` |  |
| `metadata` | `getter` | `get metadata(): CesiumTerrainMetadata \| null` |  |
| `ready` | `getter` | `get ready(): boolean` |  |
| `initialize` | `method` | `async initialize(): Promise<CesiumTerrainMetadata>` | 拉取并解析 layer.json（重复调用返回相同 Promise） |
| `isTileAvailable` | `method` | `isTileAvailable(z: number, x: number, y: number): boolean` | 判断瓦片是否可用（根据 available 矩阵）。 |
| `loadTile` | `method` | `loadTile(z: number, x: number, y: number): Promise<QuantizedMeshRaw>` | 请求并解码单个瓦片（内部维护 6 并发） |
| `abortAll` | `method` | `abortAll(includeMetadata: boolean = false): void` | 取消排队和在途地形任务，按需撤销冷启动元数据。 |
| `retainRequests` | `method` | `retainRequests(keys: ReadonlySet<string>): ReadonlySet<string>` | Drop obsolete work during a pan/zoom instead of draining a stale FIFO first. |
| `onHeightfieldReady` | `method` | `onHeightfieldReady(cb: (e: HeightfieldEntry) => void): () => void` | 订阅 heightfield 就绪事件（用于失效并重建 mesh 瓦片） |
| `sampleHeight` | `method` | `sampleHeight(lng: number, lat: number, strictZoom?: number): number` | 采样给定经纬度的高程（米）。 |
| `ensureCoverage` | `method` | `ensureCoverage(west: number, south: number, east: number, north: number, targetQmZoom: number): void` | 确保覆盖给定 bbox 的 QM 瓦片处于下载/解码中。 已缓存或正在处理的跳过。下载完成后 heightfield 自动光栅化并触发回调。 |
| `heightfieldCount` | `getter` | `get heightfieldCount(): number` | 返回已缓存的 heightfield 数量（用于调试/统计） |
| `findCommonHeightfieldZoom` | `method` | `findCommonHeightfieldZoom(points: ReadonlyArray<readonly [number, number]>, maxZoomHint?: number): number` | 为一组地理采样点找到它们**全部都有缓存覆盖**的最深 Cesium zoom 层级。 任何一个点在某个 zoom 找不到缓存 → 降到更浅的 zoom；逐层下降直到 找到全命中的层级，或返回 -1 表示无任何层级可用。  这是保证一个 mesh 内所有顶点**同源采样**的唯一可靠方法，消除相邻 顶点从不同 zoom heightfield 取值造成的金字塔尖刺。 |

### `computeGeographicCoveringTiles` `function`

```ts
function computeGeographicCoveringTiles(camera: CameraState, availability: AvailabilityChecker, opts: GeographicScheduleOptions): GeographicScheduledTile[]
```

源码定位: [`src/packages/layer-cesium-terrain/src/geographic-tile-scheduler.ts#L28`](../../src/packages/layer-cesium-terrain/src/geographic-tile-scheduler.ts#L28)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `camera` | `CameraState` | 必填 |  |
| `availability` | `AvailabilityChecker` | 必填 |  |
| `opts` | `GeographicScheduleOptions` | 必填 |  |

**返回值**: `GeographicScheduledTile[]`

### `computeTerrainVertexNormals` `function`

面积加权法线；输入坐标轴为 east / south / up，并统一朝向地表上方。

```ts
function computeTerrainVertexNormals(positions: Float32Array, indices: Uint16Array | Uint32Array, out: Float32Array): void
```

源码定位: [`src/packages/layer-cesium-terrain/src/CesiumTerrainLayer.ts#L194`](../../src/packages/layer-cesium-terrain/src/CesiumTerrainLayer.ts#L194)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `positions` | `Float32Array` | 必填 |  |
| `indices` | `Uint16Array \| Uint32Array` | 必填 |  |
| `out` | `Float32Array` | 必填 |  |

**返回值**: `void`

### `createCesiumTerrainLayer` `function`

```ts
function createCesiumTerrainLayer(opts: CesiumTerrainLayerOptions): Layer & { readonly provider: CesiumTerrainProvider; queryTerrainElevation(lng: number, lat: number): number | null; }
```

源码定位: [`src/packages/layer-cesium-terrain/src/CesiumTerrainLayer.ts#L271`](../../src/packages/layer-cesium-terrain/src/CesiumTerrainLayer.ts#L271)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `opts` | `CesiumTerrainLayerOptions` | 必填 |  |

**返回值**: `Layer & { readonly provider: CesiumTerrainProvider; queryTerrainElevation(lng: number, lat: number): number | null; }`

### `createTerrainElevationLayer` `function` `@internal`

创建仅提供三角网高程的图层，实际绘制由统一影像地表负责。

```ts
function createTerrainElevationLayer(opts: CesiumTerrainLayerOptions, view?: UnifiedView): TerrainElevationLayer
```

源码定位: [`src/packages/layer-cesium-terrain/src/TerrainElevationLayer.ts#L284`](../../src/packages/layer-cesium-terrain/src/TerrainElevationLayer.ts#L284)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `opts` | `CesiumTerrainLayerOptions` | 必填 | 数据源、层级及地形显示参数 |
| `view` | `UnifiedView` | 可选 | 统一视图；省略时沿用 2.5D 墨卡托像素调度 |

**返回值**: `TerrainElevationLayer` — 可按经纬度同步采样的图层

**示例**:

```ts
createTerrainElevationLayer({ id: 'dem', source: 'dem', url: '/terrain/' })
```

### `getTerrainSurfaceIndexCount` `function`

常规地形绘制只提交主表面索引。

quantized-mesh 的边缘条带是用于特定 LOD 接缝的可选几何；若每个瓦片都
无条件绘制，缺失邻瓦片或祖先兜底期间会把条带暴露成竖直纹理墙。

```ts
function getTerrainSurfaceIndexCount(tile: Pick<DecodedTerrainTile, 'indexCount' | 'mainIndexCount'>): number
```

源码定位: [`src/packages/layer-cesium-terrain/src/CesiumTerrainLayer.ts#L63`](../../src/packages/layer-cesium-terrain/src/CesiumTerrainLayer.ts#L63)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `tile` | `Pick<DecodedTerrainTile, 'indexCount' \| 'mainIndexCount'>` | 必填 |  |

**返回值**: `number`

### `sampleDecodedTerrainElevation` `function`

在已解码三角网格上对指定经纬度做重心插值。

```ts
function sampleDecodedTerrainElevation(tile: DecodedTerrainTile, lng: number, lat: number): number | null
```

源码定位: [`src/packages/layer-cesium-terrain/src/CesiumTerrainLayer.ts#L239`](../../src/packages/layer-cesium-terrain/src/CesiumTerrainLayer.ts#L239)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `tile` | `DecodedTerrainTile` | 必填 |  |
| `lng` | `number` | 必填 |  |
| `lat` | `number` | 必填 |  |

**返回值**: `number | null`

### `CesiumTerrainLayerOptions` `interface`

外部构造选项

```ts
interface CesiumTerrainLayerOptions
```

源码定位: [`src/packages/layer-cesium-terrain/src/types.ts#L163`](../../src/packages/layer-cesium-terrain/src/types.ts#L163)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` |  |
| `source` | `property` | `readonly source: string` |  |
| `url` | `property` | `readonly url: string` |  |
| `drapeUrlTemplate` | `property` | `readonly drapeUrlTemplate?: string` | 用于地形 drape 的栅格瓦片 URL 模板（如 OSM `https://tile.openstreetmap.org/{z}/{x}/{y}.png`） |
| `drapeMaxZoom` | `property` | `readonly drapeMaxZoom?: number` |  |
| `exaggeration` | `property` | `readonly exaggeration?: number` |  |
| `opacity` | `property` | `readonly opacity?: number` |  |
| `maxScreenSpaceError` | `property` | `readonly maxScreenSpaceError?: number` |  |
| `lightDirection` | `property` | `readonly lightDirection?: readonly [number, number, number]` |  |
| `ambient` | `property` | `readonly ambient?: number` |  |
| `minZoom` | `property` | `readonly minZoom?: number` |  |
| `maxZoom` | `property` | `readonly maxZoom?: number` |  |
| `maxConcurrentRequests` | `property` | `readonly maxConcurrentRequests?: number` | 可选最大并发地形瓦片请求数，默认 6（高吞吐 3D 场景可提升至 16）。 |
| `workers` | `property` | `readonly workers?: WorkerPool` | 可选 L3 WorkerPool；传入后 quantized-mesh 解码与空间索引构建将卸载至工作线程。 |
| `paint` | `property` | `readonly paint?: Record<string, unknown>` |  |
| `layout` | `property` | `readonly layout?: Record<string, unknown>` |  |

### `CesiumTerrainMetadata` `interface`

Provider 元数据（layer.json 解析后）

```ts
interface CesiumTerrainMetadata
```

源码定位: [`src/packages/layer-cesium-terrain/src/types.ts#L120`](../../src/packages/layer-cesium-terrain/src/types.ts#L120)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `bounds` | `property` | `readonly bounds: readonly [number, number, number, number]` |  |
| `maxZoom` | `property` | `readonly maxZoom: number` |  |
| `minZoom` | `property` | `readonly minZoom: number` |  |
| `tileUrlTemplates` | `property` | `readonly tileUrlTemplates: readonly string[]` |  |
| `attribution` | `property` | `readonly attribution: string` |  |
| `version` | `property` | `readonly version: string` |  |
| `scheme` | `property` | `readonly scheme: 'tms' \| 'xyz'` | URL 中 y 坐标的约定；内部调度始终使用 Geographic TMS。 |
| `available` | `property` | `readonly available: ReadonlyArray<ReadonlyArray<{ readonly startX: number; readonly startY: number; readonly endX: number; readonly endY: number; }>>` | available[z] = rectangle list，标识该层哪些 (x,y) 有瓦片 |

### `DecodedTerrainTile` `interface`

瓦片解码结果（主线程处理后的顶点数据，zoom-independent）

```ts
interface DecodedTerrainTile
```

源码定位: [`src/packages/layer-cesium-terrain/src/types.ts#L78`](../../src/packages/layer-cesium-terrain/src/types.ts#L78)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `coord` | `property` | `readonly coord: TileCoord` |  |
| `vertices` | `property` | `readonly vertices: Float32Array` | 8 floats 交错：   posXY (z=0 mercator px，相对瓦片中心)   height (米)   normal xyz (世界空间)   uv (OSM drape 图集归一化 UV) |
| `indices` | `property` | `readonly indices: Uint16Array \| Uint32Array` | 顶点索引 |
| `vertexCount` | `property` | `readonly vertexCount: number` | 顶点总数（含裙边） |
| `indexCount` | `property` | `readonly indexCount: number` | 索引总数（主网格 + 可选裙边；常规绘制不提交裙边） |
| `mainIndexCount` | `property` | `readonly mainIndexCount: number` | 主网格索引数（前 mainIndexCount 个索引） |
| `bbox` | `property` | `readonly bbox: readonly [number, number, number, number]` | 瓦片地理 bbox：[west, south, east, north]（度） |
| `heightRange` | `property` | `readonly heightRange: readonly [number, number]` | 高度范围（米） |
| `tileCenterMercatorPxZ0` | `property` | `readonly tileCenterMercatorPxZ0: readonly [number, number]` | 瓦片中心墨卡托像素坐标（z=0 基准，zoom-independent） |
| `tileCenterLngLat` | `property` | `readonly tileCenterLngLat: readonly [number, number]` | 瓦片中心 (lng,lat) 度 |
| `drapeOsm` | `property` | `readonly drapeOsm: DrapeTileCoverage` | 用于 drape 的 OSM XYZ 瓦片图集覆盖范围 |
| `byteSize` | `property` | `readonly byteSize: number` | 原始字节数（用于 LRU 计费） |

### `DrapeTileCoverage` `interface`

Web-Mercator XYZ tiles packed into one terrain drape texture atlas.

```ts
interface DrapeTileCoverage
```

源码定位: [`src/packages/layer-cesium-terrain/src/types.ts#L111`](../../src/packages/layer-cesium-terrain/src/types.ts#L111)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `z` | `property` | `readonly z: number` |  |
| `xMin` | `property` | `readonly xMin: number` |  |
| `yMin` | `property` | `readonly yMin: number` |  |
| `xMax` | `property` | `readonly xMax: number` |  |
| `yMax` | `property` | `readonly yMax: number` |  |

### `TerrainElevationLayer` `type`

```ts
type TerrainElevationLayer = Layer & TerrainSurfaceSource & { readonly provider: CesiumTerrainProvider; }
```

源码定位: [`src/packages/layer-cesium-terrain/src/TerrainElevationLayer.ts#L17`](../../src/packages/layer-cesium-terrain/src/TerrainElevationLayer.ts#L17)

### `decodeQuantizedMesh` `function` `@internal` re-exported from `@gis-forge/core`

解码 Cesium quantized-mesh 1.0 二进制瓦片。

```ts
function decodeQuantizedMesh(buffer: ArrayBuffer): QuantizedMeshRaw
```

源码定位: [`src/packages/core/src/algorithm/quantized-mesh.ts#L167`](../../src/packages/core/src/algorithm/quantized-mesh.ts#L167)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `buffer` | `ArrayBuffer` | 必填 | 原始 `.terrain` 响应字节缓冲。 |

**返回值**: `QuantizedMeshRaw` — 纯几何解码结果。

**示例**:

```ts
const raw = decodeQuantizedMesh(arrayBuffer)
```

---

## `@gis-forge/layer-terrain-drape`

- **架构层**: `L4`（分组 `L4`）
- **入口文件**: [`src/packages/layer-terrain-drape/src/index.ts`](../../src/packages/layer-terrain-drape/src/index.ts)
- **职责**: 矢量要素贴合地形起伏的贴地渲染（Terrain Drape）图层

### `createTerrainDrapeLayer` `function`

```ts
function createTerrainDrapeLayer(opts: TerrainDrapeLayerOptions): Layer
```

源码定位: [`src/packages/layer-terrain-drape/src/TerrainDrapeLayer.ts#L79`](../../src/packages/layer-terrain-drape/src/TerrainDrapeLayer.ts#L79)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `opts` | `TerrainDrapeLayerOptions` | 必填 |  |

**返回值**: `Layer`

### `DemTileData` `interface`

```ts
interface DemTileData
```

源码定位: [`src/packages/layer-terrain-drape/src/types.ts#L121`](../../src/packages/layer-terrain-drape/src/types.ts#L121)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `data` | `property` | `readonly data: Float32Array` | 归一化高度 [0, 1]，行主序 width×height floats |
| `width` | `property` | `readonly width: number` |  |
| `height` | `property` | `readonly height: number` |  |
| `minHeight` | `property` | `readonly minHeight: number` | 实际最低高度（米） |
| `maxHeight` | `property` | `readonly maxHeight: number` | 实际最高高度（米） |

### `ElevationSource` `interface`

```ts
interface ElevationSource
```

源码定位: [`src/packages/layer-terrain-drape/src/types.ts#L132`](../../src/packages/layer-terrain-drape/src/types.ts#L132)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `initialize` | `method` | `initialize(): Promise<void>` |  |
| `ready` | `property` | `readonly ready: boolean` |  |
| `hasTile` | `method` | `hasTile(z: number, x: number, y: number): boolean` | 该 Mercator XYZ 瓦片是否有 DEM 覆盖 |
| `loadDem` | `method` | `loadDem(z: number, x: number, y: number): Promise<DemTileData \| null>` | 异步获取归一化 DEM 数据（65×65 Float32） |

### `TerrainDrapeLayerOptions` `interface`

```ts
interface TerrainDrapeLayerOptions
```

源码定位: [`src/packages/layer-terrain-drape/src/types.ts#L66`](../../src/packages/layer-terrain-drape/src/types.ts#L66)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` |  |
| `rasterUrlTemplate` | `property` | `readonly rasterUrlTemplate: string` | OSM/卫星 raster URL 模板，含 {z}/{x}/{y} |
| `rasterMaxZoom` | `property` | `readonly rasterMaxZoom?: number` |  |
| `elevationUrl` | `property` | `readonly elevationUrl?: string` | 可选 Cesium QM 地形服务根 URL（末尾含 /） |
| `elevationMaxZoom` | `property` | `readonly elevationMaxZoom?: number` |  |
| `exaggeration` | `property` | `readonly exaggeration?: number` | 高程夸张系数，默认 1.5 |
| `opacity` | `property` | `readonly opacity?: number` | 不透明度，默认 1 |
| `hillshadeStrength` | `property` | `readonly hillshadeStrength?: number` | hillshade 强度（0=无，0.15=默认，1=极强） |
| `lightDirection` | `property` | `readonly lightDirection?: readonly [number, number, number]` | 光照方向（世界空间），默认 [-0.5, -0.7, 1.0] |
| `minZoom` | `property` | `readonly minZoom?: number` |  |
| `maxZoom` | `property` | `readonly maxZoom?: number` |  |

---

## `@gis-forge/layer-3dtiles`

- **架构层**: `L4`（分组 `L4`）
- **入口文件**: [`src/packages/layer-3dtiles/src/index.ts`](../../src/packages/layer-3dtiles/src/index.ts)
- **职责**: OGC 3D Tiles 倾斜摄影 / BIM 瓦片集 SSE 调度与渲染图层

### `UnifiedTileset` `class`

Unified source adapter for explicit OGC 3D Tiles with b3dm or GLB content.

```ts
class UnifiedTileset
```

源码定位: [`src/packages/layer-3dtiles/src/unified-tiles.ts#L151`](../../src/packages/layer-3dtiles/src/unified-tiles.ts#L151)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(options: UnifiedTileOptions, changed: (features:Feature[])=>void, fail: (cause:unknown)=>void)` | Keep geometry and material data alive when the map changes projections. |
| `update` | `method` | `update(lon: number, lat: number, zoom: number, width: number, height: number): void` | Update a conservative ground footprint shared by transformed and planar camera states. |
| `destroy` | `method` | `destroy(): void` | Stop loading and release visible geometry and worker slots. |

### `createTiles3DLayer` `function` `@experimental`

创建 3D Tiles 图层实例。
返回完整的 {@link Tiles3DLayer} 实现，包含 BVH 构建、SSE 遍历、
视锥剔除、内存淘汰和瓦片内容异步加载（桩实现）。

GPU 渲染管线（encode）在 MVP 阶段为桩实现——
完整管线需要 L2/ShaderAssembler + PipelineCache + FrameGraphBuilder 协同，
将在后续 Sprint 接入。

```ts
function createTiles3DLayer(opts: Tiles3DLayerOptions): Tiles3DLayer
```

源码定位: [`src/packages/layer-3dtiles/src/Tiles3DLayer.ts#L1907`](../../src/packages/layer-3dtiles/src/Tiles3DLayer.ts#L1907)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `opts` | `Tiles3DLayerOptions` | 必填 | 3D Tiles 图层构造选项 |

**返回值**: `Tiles3DLayer` — 完整的 Tiles3DLayer 实例

**示例**:

```ts
const layer = createTiles3DLayer({
  id: 'buildings',
  url: 'https://example.com/tileset.json',
  maximumScreenSpaceError: 8,
  maximumMemoryUsage: 1024,
});
sceneGraph.addLayer(layer);
```

### `traverseTileset` `function` `@stable`

遍历 3D Tiles BVH 树，返回当前帧可见的瓦片列表（按优先级排序）。

遍历策略：
1. 从根节点开始，递归检查每个节点的包围体是否在视锥内
2. 计算每个可见节点的 SSE
3. SSE ≤ sseThreshold → 当前节点足够精细，加入可见列表
4. SSE > sseThreshold → 继续细分到子节点
5. ADD 模式：父子同时渲染；REPLACE 模式：仅渲染叶子

```ts
function traverseTileset(root: TileNode, camera: TraversalCamera, sseThreshold: number = DEFAULT_SSE_THRESHOLD): VisibleTile[]
```

源码定位: [`src/packages/layer-3dtiles/src/tileset-traversal.ts#L309`](../../src/packages/layer-3dtiles/src/tileset-traversal.ts#L309)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `root` | `TileNode` | 必填 | tileset.json 根节点 |
| `camera` | `TraversalCamera` | 必填 | 相机状态 |
| `sseThreshold` | `number` | 可选 | SSE 阈值（像素），默认 16 |

**返回值**: `VisibleTile[]` — 按优先级排序的可见瓦片列表（priority 越小越优先）

**示例**:

```ts
const visible = traverseTileset(root, camera, 16);
for (const tile of visible) {
  requestTileContent(tile.contentUri, tile.priority);
}
```

### `BoundingVolume` `interface`

3D Tiles 包围体（Bounding Volume）。
支持 BoundingSphere（OGC 3D Tiles 核心规范）。

```ts
interface BoundingVolume
```

源码定位: [`src/packages/layer-3dtiles/src/tileset-traversal.ts#L38`](../../src/packages/layer-3dtiles/src/tileset-traversal.ts#L38)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `sphere` | `property` | `readonly sphere?: readonly [number, number, number, number]` | 包围球：[centerX, centerY, centerZ, radius]。 坐标系为 ECEF（地心地固坐标系），单位米。 |
| `box` | `property` | `readonly box?: readonly number[]` | 包围盒（OBB）：12 个浮点数 [cx,cy,cz, x0,x1,x2, y0,y1,y2, z0,z1,z2]。 中心 + 三个半轴向量。 |
| `region` | `property` | `readonly region?: readonly [number, number, number, number, number, number]` | 包围区域（Region）：[west, south, east, north, minHeight, maxHeight]。 弧度 + 米。 |

### `TileNode` `interface`

3D Tiles 节点（Tile）。

```ts
interface TileNode
```

源码定位: [`src/packages/layer-3dtiles/src/tileset-traversal.ts#L61`](../../src/packages/layer-3dtiles/src/tileset-traversal.ts#L61)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `boundingVolume` | `property` | `readonly boundingVolume: BoundingVolume` | 包围体。 |
| `geometricError` | `property` | `readonly geometricError: number` | 几何误差（米），值越大表示简化越粗糙。 |
| `refine` | `property` | `readonly refine?: 'ADD' \| 'REPLACE'` | 细化策略：'ADD'（加法）或 'REPLACE'（替换）。 |
| `content` | `property` | `readonly content?: { readonly uri?: string; readonly url?: string; }` | 内容 URL（相对或绝对路径）。 |
| `transform` | `property` | `readonly transform?: readonly number[]` | 变换矩阵（4×4 列主序，可选）。 |
| `children` | `property` | `readonly children?: readonly TileNode[]` | 子节点列表。 |

### `Tiles3DLayer` `interface`

3D Tiles 图层接口——在 Layer 基础上扩展 3D Tiles 特有的状态查询、
配置调整、事件回调和飞行动画功能。
实例由 `createTiles3DLayer` 工厂创建。

```ts
interface Tiles3DLayer extends Layer
```

源码定位: [`src/packages/layer-3dtiles/src/Tiles3DLayer.ts#L550`](../../src/packages/layer-3dtiles/src/Tiles3DLayer.ts#L550)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: '3d-tiles'` | 图层类型鉴别字面量，固定为 `'3d-tiles'` |
| `isReady` | `property` | `readonly isReady: boolean` | tileset.json 是否已加载且根 BVH 构建完毕 |
| `loadedTileCount` | `property` | `readonly loadedTileCount: number` | 已加载内容的瓦片数量（contentState === 'loaded'） |
| `renderedTileCount` | `property` | `readonly renderedTileCount: number` | 当前帧实际提交渲染的瓦片数量 |
| `gpuMemoryUsage` | `property` | `readonly gpuMemoryUsage: number` | 当前所有已加载瓦片占用的 GPU 内存（字节） |
| `totalTileCount` | `property` | `readonly totalTileCount: number` | BVH 树中的瓦片总数（含未加载的） |
| `setMaximumScreenSpaceError` | `method` | `setMaximumScreenSpaceError(sse: number): void` | 设置最大屏幕空间误差阈值。 值越小细节越丰富，开销越大。 |
| `setMaximumMemoryUsage` | `method` | `setMaximumMemoryUsage(mb: number): void` | 设置最大 GPU 内存预算。 |
| `setModelScale` | `method` | `setModelScale(scale: number): void` | 设置模型整体缩放。 |
| `setModelOffset` | `method` | `setModelOffset(offset: [number, number, number]): void` | 设置模型整体平移偏移。 |
| `setStyle` | `method` | `setStyle(style: Tiles3DStyle \| null): void` | 设置条件样式。 |
| `getBoundingVolume` | `method` | `getBoundingVolume(): { center: Float32Array; halfAxes: Float32Array } \| null` | 获取瓦片集整体包围体（根节点的世界包围体）。 |
| `flyTo` | `method` | `flyTo(camera: CameraController, options?: { readonly duration?: number; readonly bearing?: number; readonly pitch?: number; }): CameraAnimation` | 飞行至瓦片集的最佳视角。 计算根包围球的包围距离，将相机移至可完整看到瓦片集的位置。 |
| `onReady` | `method` | `onReady(cb: () => void): () => void` | 注册 tileset.json 加载完成回调。 |
| `onTileLoaded` | `method` | `onTileLoaded(cb: (tileId: number) => void): () => void` | 注册单个瓦片内容加载完成回调。 |
| `onAllTilesLoaded` | `method` | `onAllTilesLoaded(cb: () => void): () => void` | 注册当前帧所有需要的瓦片均已加载完成的回调。 |
| `encodeShadow` | `method` | `encodeShadow?(encoder: GPURenderPassEncoder, camera: CameraState): void` | 阴影 Pass 编码（castShadow=true 时由 RenderGraph 调用）。 MVP 阶段为桩实现。 |

**示例**:

```ts
const layer = createTiles3DLayer({
  id: 'city-model',
  url: 'https://example.com/tileset.json',
  maximumScreenSpaceError: 8,
});
layer.onReady(() => {
  console.log('tileset loaded, total tiles:', layer.totalTileCount);
});
```

### `Tiles3DLayerOptions` `interface`

3D Tiles 图层构造选项。
由用户传入 `createTiles3DLayer`，驱动图层初始化和 tileset.json 加载。

```ts
interface Tiles3DLayerOptions
```

源码定位: [`src/packages/layer-3dtiles/src/Tiles3DLayer.ts#L203`](../../src/packages/layer-3dtiles/src/Tiles3DLayer.ts#L203)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 图层唯一 ID，在同一地图实例内不得重复。 必填。 |
| `url` | `property` | `readonly url: string` | tileset.json 的 URL 地址。 支持绝对路径和相对路径；相对路径以当前页面为基准。 必填。 |
| `maximumScreenSpaceError` | `property` | `readonly maximumScreenSpaceError?: number` | 最大屏幕空间误差阈值（像素）。 SSE 大于此值时细化（加载子瓦片），小于时不再细化。 值越小细节越丰富，渲染开销越大。 范围 [1, 256]。 可选，默认 16。 |
| `maximumMemoryUsage` | `property` | `readonly maximumMemoryUsage?: number` | 最大 GPU 内存使用量（MB）。 超过此预算时触发非可见瓦片淘汰。 范围 [64, 4096]。 可选，默认 512。 |
| `show` | `property` | `readonly show?: boolean` | 图层是否可见。 false 时跳过遍历和渲染。 可选，默认 true。 |
| `modelScale` | `property` | `readonly modelScale?: number` | 模型整体缩放比例。 应用于所有瓦片的世界变换矩阵。 通常用于单位换算（如米→其他单位）。 可选，默认 1.0。 |
| `modelOffset` | `property` | `readonly modelOffset?: readonly [number, number, number]` | 模型整体平移偏移量 [x, y, z]（米）。 应用于所有瓦片的世界变换矩阵。 用于将模型移至正确的地理位置。 可选，默认 [0, 0, 0]。 |
| `castShadow` | `property` | `readonly castShadow?: boolean` | 是否投射阴影。 true 时此图层参与 CSM 阴影 Pass 的投射端。 可选，默认 false。 |
| `receiveShadow` | `property` | `readonly receiveShadow?: boolean` | 是否接收阴影。 true 时此图层在主 Pass 中采样阴影贴图。 可选，默认 true。 |
| `pointSize` | `property` | `readonly pointSize?: number` | 点云默认点大小（像素）。 仅对 pnts 格式内容有效。 范围 [0.5, 50]。 可选，默认 2.0。 |
| `style` | `property` | `readonly style?: Tiles3DStyle` | 条件样式配置。 可选——缺省使用瓦片原始材质。 |
| `maxConcurrentRequests` | `property` | `readonly maxConcurrentRequests?: number` | 最大并发瓦片内容请求数。 限制同时发出的 HTTP 请求，避免浏览器连接池耗尽。 范围 [1, 32]。 可选，默认 6。 |

**示例**:

```ts
const opts: Tiles3DLayerOptions = {
  id: 'buildings-3d',
  url: 'https://example.com/tileset.json',
  maximumScreenSpaceError: 8,
  maximumMemoryUsage: 1024,
  show: true,
  modelScale: 1.0,
  modelOffset: [0, 0, 0],
  castShadow: false,
  receiveShadow: true,
  pointSize: 2.0,
  maxConcurrentRequests: 6,
};
```

### `Tiles3DStyle` `interface`

3D Tiles 瓦片集条件样式配置。
对标 Cesium 3D Tiles Styling：支持常量值和条件表达式。

```ts
interface Tiles3DStyle
```

源码定位: [`src/packages/layer-3dtiles/src/Tiles3DLayer.ts#L155`](../../src/packages/layer-3dtiles/src/Tiles3DLayer.ts#L155)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `color` | `property` | `readonly color?: string \| { readonly conditions: ReadonlyArray<readonly [string, string]> }` | 颜色样式。 字符串时为直接 CSS 颜色或样式表达式； 对象时包含条件数组 `conditions`，按顺序匹配第一条为 true 的条件。 条件格式：`[表达式字符串, 颜色表达式字符串]`。 可选——缺省使用瓦片自身材质颜色。 |
| `show` | `property` | `readonly show?: string \| boolean` | 可见性过滤表达式。 布尔值时直接控制显隐；字符串时为样式表达式（如 `'${class} !== "tree"'`）。 可选——缺省全部显示。 |
| `pointSize` | `property` | `readonly pointSize?: number \| string` | 点云点大小。 数值时为固定像素大小；字符串时为样式表达式。 可选——缺省使用 Tiles3DLayerOptions.pointSize。 |

**示例**:

```ts
const style: Tiles3DStyle = {
  color: {
    conditions: [
      ['${height} > 100', 'color("red")'],
      ['true', 'color("white")'],
    ],
  },
  show: '${class} !== "vegetation"',
  pointSize: 3,
};
```

### `TraversalCamera` `interface`

相机状态（遍历所需的最小子集）。

```ts
interface TraversalCamera
```

源码定位: [`src/packages/layer-3dtiles/src/tileset-traversal.ts#L87`](../../src/packages/layer-3dtiles/src/tileset-traversal.ts#L87)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `position` | `property` | `readonly position: readonly [number, number, number]` | 相机位置（ECEF 坐标，米）。 |
| `frustumPlanes` | `property` | `readonly frustumPlanes: readonly (readonly [number, number, number, number])[]` | 视锥平面法线列表（6 个平面，每平面 [nx, ny, nz, d]）。 |
| `screenHeight` | `property` | `readonly screenHeight: number` | 屏幕高度（像素）。 |
| `sseDenominator` | `property` | `readonly sseDenominator: number` | 相机垂直视场角的 tan 值的一半：tan(fovY / 2)。 |

### `VisibleTile` `interface`

可见瓦片条目（遍历结果）。

```ts
interface VisibleTile
```

源码定位: [`src/packages/layer-3dtiles/src/tileset-traversal.ts#L104`](../../src/packages/layer-3dtiles/src/tileset-traversal.ts#L104)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `node` | `property` | `readonly node: TileNode` | 节点引用。 |
| `distanceToCamera` | `property` | `readonly distanceToCamera: number` | 瓦片到相机的距离（米）。 |
| `screenSpaceError` | `property` | `readonly screenSpaceError: number` | 瓦片在屏幕上的估计像素误差。 |
| `depth` | `property` | `readonly depth: number` | 遍历深度。 |
| `priority` | `property` | `readonly priority: number` | 优先级分数（越小越优先加载渲染）。 |
| `contentUri` | `property` | `readonly contentUri: string \| null` | 内容 URI（如有）。 |

### `parseGLTF` `function` `@stable` re-exported from `@gis-forge/core`

解析 glTF 2.0 / glb 二进制数据。

支持：
- glb (binary) 格式：自动检测魔数
- glTF JSON with an embedded base64 buffer

```ts
function parseGLTF(buffer: ArrayBuffer): GLTFData
```

源码定位: [`src/packages/core/src/algorithm/gltf-parser.ts#L431`](../../src/packages/core/src/algorithm/gltf-parser.ts#L431)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `buffer` | `ArrayBuffer` | 必填 | 文件二进制数据 |

**返回值**: `GLTFData` — 解析后的 GLTFData

**示例**:

```ts
const resp = await fetch('model.glb');
const buf = await resp.arrayBuffer();
const gltf = parseGLTF(buf);
for (const mesh of gltf.meshes) {
  for (const prim of mesh.primitives) {
    uploadToGPU(prim.attributes['POSITION'], prim.indices);
  }
}
```

### `GLTFData` `interface` re-exported from `@gis-forge/core`

glTF 完整解析结果。

```ts
interface GLTFData
```

源码定位: [`src/packages/core/src/algorithm/gltf-parser.ts#L181`](../../src/packages/core/src/algorithm/gltf-parser.ts#L181)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `meshes` | `property` | `readonly meshes: GLTFMesh[]` | 所有网格。 |
| `materials` | `property` | `readonly materials: GLTFMaterial[]` | 所有材质。 |
| `textures` | `property` | `readonly textures: GLTFTexture[]` | 所有纹理引用。 |
| `images` | `property` | `readonly images: GLTFImage[]` | 所有图片。 |
| `nodes` | `property` | `readonly nodes: GLTFNode[]` | 所有场景节点。 |
| `sceneNodes` | `property` | `readonly sceneNodes: number[]` | 默认场景的根节点索引列表。 |
| `rtcCenter` | `property` | `readonly rtcCenter?: number[]` | Legacy CESIUM_RTC ECEF offset, when present. |

### `GLTFImage` `interface` re-exported from `@gis-forge/core`

解析后的图片数据。

```ts
interface GLTFImage
```

源码定位: [`src/packages/core/src/algorithm/gltf-parser.ts#L148`](../../src/packages/core/src/algorithm/gltf-parser.ts#L148)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `mimeType` | `property` | `readonly mimeType: string` | MIME 类型（如 'image/png'）。 |
| `data` | `property` | `readonly data: Uint8Array \| null` | 图片二进制数据。 |
| `uri` | `property` | `readonly uri: string \| null` | 外部 URI（若图片未内嵌）。 |

### `GLTFMaterial` `interface` re-exported from `@gis-forge/core`

解析后的 PBR 材质。

```ts
interface GLTFMaterial
```

源码定位: [`src/packages/core/src/algorithm/gltf-parser.ts#L108`](../../src/packages/core/src/algorithm/gltf-parser.ts#L108)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `name` | `property` | `readonly name: string` | 材质名称。 |
| `baseColorFactor` | `property` | `readonly baseColorFactor: [number, number, number, number]` | 基础颜色因子 [r, g, b, a]。 |
| `baseColorTextureIndex` | `property` | `readonly baseColorTextureIndex: number \| null` | 基础颜色纹理索引。 |
| `metallicFactor` | `property` | `readonly metallicFactor: number` | 金属度因子 [0, 1]。 |
| `roughnessFactor` | `property` | `readonly roughnessFactor: number` | 粗糙度因子 [0, 1]。 |
| `doubleSided` | `property` | `readonly doubleSided: boolean` | 是否双面渲染。 |
| `alphaMode` | `property` | `readonly alphaMode: string` | Alpha 模式：OPAQUE / MASK / BLEND。 |
| `alphaCutoff` | `property` | `readonly alphaCutoff: number` | Alpha 裁剪阈值（MASK 模式）。 |

### `GLTFMesh` `interface` re-exported from `@gis-forge/core`

解析后的网格。

```ts
interface GLTFMesh
```

源码定位: [`src/packages/core/src/algorithm/gltf-parser.ts#L97`](../../src/packages/core/src/algorithm/gltf-parser.ts#L97)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `name` | `property` | `readonly name: string` | 网格名称（可选）。 |
| `primitives` | `property` | `readonly primitives: GLTFPrimitive[]` | 基元列表。 |

### `GLTFNode` `interface` re-exported from `@gis-forge/core`

解析后的场景节点。

```ts
interface GLTFNode
```

源码定位: [`src/packages/core/src/algorithm/gltf-parser.ts#L162`](../../src/packages/core/src/algorithm/gltf-parser.ts#L162)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `name` | `property` | `readonly name: string` | 节点名称。 |
| `meshIndex` | `property` | `readonly meshIndex: number \| null` | 网格索引（可选）。 |
| `matrix` | `property` | `readonly matrix: Float32Array` | 局部变换矩阵（4×4 列主序）。 |
| `preciseMatrix` | `property` | `readonly preciseMatrix?: Float64Array` | Double precision node transform, retaining sub-metre ECEF translations. |
| `children` | `property` | `readonly children: number[]` | 子节点索引列表。 |

### `GLTFPrimitive` `interface` re-exported from `@gis-forge/core`

解析后的网格基元（Primitive）。

```ts
interface GLTFPrimitive
```

源码定位: [`src/packages/core/src/algorithm/gltf-parser.ts#L80`](../../src/packages/core/src/algorithm/gltf-parser.ts#L80)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `attributes` | `property` | `readonly attributes: Record<string, Float32Array \| Uint32Array \| Uint16Array \| Uint8Array \| Int16Array \| Int8Array>` | 属性名 → TypedArray 映射（如 POSITION, NORMAL, TEXCOORD_0）。 |
| `indices` | `property` | `readonly indices: Uint16Array \| Uint32Array \| null` | 三角形索引（Uint16 或 Uint32）。 |
| `materialIndex` | `property` | `readonly materialIndex: number \| null` | 引用的材质索引。 |
| `mode` | `property` | `readonly mode: number` | 渲染模式（4=TRIANGLES, 0=POINTS, 1=LINES 等），默认 4。 |

### `GLTFTexture` `interface` re-exported from `@gis-forge/core`

解析后的纹理引用。

```ts
interface GLTFTexture
```

源码定位: [`src/packages/core/src/algorithm/gltf-parser.ts#L137`](../../src/packages/core/src/algorithm/gltf-parser.ts#L137)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `imageIndex` | `property` | `readonly imageIndex: number` | 图片索引。 |
| `samplerIndex` | `property` | `readonly samplerIndex: number` | 采样器索引（-1 表示使用默认）。 |

---

## `@gis-forge/layer-pointcloud`

- **架构层**: `L4`（分组 `L4`）
- **入口文件**: [`src/packages/layer-pointcloud/src/index.ts`](../../src/packages/layer-pointcloud/src/index.ts)
- **职责**: 大规模激光雷达点云 WebGPU 实例化渲染图层

### `createPointCloudLayer` `function` `@experimental`

创建点云图层实例。
返回完整的 {@link PointCloudLayer} 实现，包含多着色模式、EDL 增强、
自适应点尺寸和包围盒管理。

GPU 渲染管线（encode/encodePicking）在 MVP 阶段为桩实现。

```ts
function createPointCloudLayer(opts: PointCloudLayerOptions): PointCloudLayer
```

源码定位: [`src/packages/layer-pointcloud/src/PointCloudLayer.ts#L734`](../../src/packages/layer-pointcloud/src/PointCloudLayer.ts#L734)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `opts` | `PointCloudLayerOptions` | 必填 | 点云图层构造选项 |

**返回值**: `PointCloudLayer` — 完整的 PointCloudLayer 实例

**示例**:

```ts
const pcLayer = createPointCloudLayer({
  id: 'lidar-scan',
  source: 'pointcloud-tiles',
  pointSize: 3.0,
  colorMode: 'height',
  edlStrength: 1.5,
});
sceneGraph.addLayer(pcLayer);
```

### `PointCloudLayer` `interface`

点云图层接口——在 Layer 基础上扩展点云特有的样式控制和状态查询。
实例由 `createPointCloudLayer` 工厂创建。

```ts
interface PointCloudLayer extends Layer
```

源码定位: [`src/packages/layer-pointcloud/src/PointCloudLayer.ts#L319`](../../src/packages/layer-pointcloud/src/PointCloudLayer.ts#L319)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'pointcloud'` | 图层类型鉴别字面量，固定为 `'pointcloud'` |
| `renderedPointCount` | `property` | `readonly renderedPointCount: number` | 当前帧实际渲染的点数量（受 maxPoints 和 LOD 限制） |
| `getBounds` | `method` | `getBounds(): BBox2D \| null` | 获取点云数据的 2D 地理包围盒。 无数据时返回 null。 |
| `setColorMode` | `method` | `setColorMode(mode: PointCloudColorMode): void` | 设置着色模式。 |
| `setPointSize` | `method` | `setPointSize(pixels: number): void` | 设置基础点尺寸。 |
| `setEDL` | `method` | `setEDL(strength: number, radius: number): void` | 设置 Eye-Dome Lighting 参数。 传入 strength=0 时禁用 EDL。 |

**示例**:

```ts
const layer = createPointCloudLayer({ id: 'lidar', source: 'pc-tiles' });
layer.setColorMode('height');
layer.setPointSize(4.0);
console.log(layer.renderedPointCount); // 当前帧渲染的点数
```

### `PointCloudLayerOptions` `interface`

点云图层构造选项。
由用户传入 `createPointCloudLayer`，驱动图层初始化。

```ts
interface PointCloudLayerOptions
```

源码定位: [`src/packages/layer-pointcloud/src/PointCloudLayer.ts#L180`](../../src/packages/layer-pointcloud/src/PointCloudLayer.ts#L180)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 图层唯一 ID，在同一地图实例内不得重复。 必填。 |
| `source` | `property` | `readonly source: string` | 绑定的数据源 ID（对应 StyleSpec.sources 中的键名）。 必填。 |
| `projection` | `property` | `readonly projection?: string` | 投影标识。 可选，默认 `'mercator'`。 |
| `pointSize` | `property` | `readonly pointSize?: number` | 基础点尺寸（像素）。 在 adaptive 模式下作为参考距离处的点大小。 范围 [0.5, 64.0]。 可选，默认 2.0。 |
| `sizeAttenuation` | `property` | `readonly sizeAttenuation?: PointCloudSizeAttenuation` | 点尺寸衰减模式。 可选，默认 `'adaptive'`。 |
| `shape` | `property` | `readonly shape?: PointCloudShape` | 点的渲染形状。 可选，默认 `'circle'`。 |
| `colorMode` | `property` | `readonly colorMode?: PointCloudColorMode` | 点云着色模式。 可选，默认 `'rgb'`。 |
| `heightColorRamp` | `property` | `readonly heightColorRamp?: ReadonlyArray<readonly [number, number, number, number]>` | 高度着色渐变停靠点数组。 每项 [normalizedHeight, r, g, b]，normalizedHeight ∈ [0, 1]，RGB ∈ [0, 255]。 仅在 colorMode='height' 时使用。 可选，默认为蓝→青→绿→黄→红渐变。 |
| `classificationColors` | `property` | `readonly classificationColors?: Record<number, readonly [number, number, number]>` | 分类码颜色自定义覆盖。 键为分类码（数字），值为 [r, g, b]。 仅在 colorMode='classification' 时使用。 可选，默认使用 ASPRS LAS 标准颜色。 |
| `edlStrength` | `property` | `readonly edlStrength?: number` | Eye-Dome Lighting 强度。 0 = 禁用 EDL，越大边缘暗化越明显。 可选，默认 1.0。 |
| `edlRadius` | `property` | `readonly edlRadius?: number` | Eye-Dome Lighting 采样半径（像素）。 控制深度差分比较的像素邻域大小。 可选，默认 1.4。 |
| `maxPoints` | `property` | `readonly maxPoints?: number` | 每帧最大渲染点数。 超过此数量的点将被 LOD 采样或剔除。 可选，默认 5,000,000。 |
| `minzoom` | `property` | `readonly minzoom?: number` | 图层可见的最小缩放级别（含）。 可选，默认 0。 |
| `maxzoom` | `property` | `readonly maxzoom?: number` | 图层可见的最大缩放级别（含）。 可选，默认 22。 |
| `opacity` | `property` | `readonly opacity?: number` | 初始不透明度 [0, 1]。 可选，默认 1。 |

**示例**:

```ts
const opts: PointCloudLayerOptions = {
  id: 'lidar-scan',
  source: 'pointcloud-tiles',
  pointSize: 3.0,
  sizeAttenuation: 'adaptive',
  shape: 'circle',
  colorMode: 'height',
  edlStrength: 1.5,
  edlRadius: 2.0,
  maxPoints: 3000000,
};
```

### `PointCloudColorMode` `type`

点云着色模式。
- `'rgb'`: 使用点自带的 RGB 颜色
- `'height'`: 按高度(Z)映射颜色渐变
- `'intensity'`: 按激光反射强度映射灰度
- `'classification'`: 按 LAS 分类码映射预定义颜色

```ts
type PointCloudColorMode = 'rgb' | 'height' | 'intensity' | 'classification'
```

源码定位: [`src/packages/layer-pointcloud/src/PointCloudLayer.ts#L143`](../../src/packages/layer-pointcloud/src/PointCloudLayer.ts#L143)

### `PointCloudShape` `type`

点的形状。
- `'circle'`: 圆形（fragment shader 中做圆形裁剪）
- `'square'`: 方形（默认 quad）

```ts
type PointCloudShape = 'circle' | 'square'
```

源码定位: [`src/packages/layer-pointcloud/src/PointCloudLayer.ts#L157`](../../src/packages/layer-pointcloud/src/PointCloudLayer.ts#L157)

### `PointCloudSizeAttenuation` `type`

点尺寸衰减模式。
- `'fixed'`: 固定像素大小，不随距离变化
- `'adaptive'`: 根据相机到点的距离自适应缩放

```ts
type PointCloudSizeAttenuation = 'fixed' | 'adaptive'
```

源码定位: [`src/packages/layer-pointcloud/src/PointCloudLayer.ts#L150`](../../src/packages/layer-pointcloud/src/PointCloudLayer.ts#L150)

---

## `@gis-forge/layer-heatmap`

- **架构层**: `L4`（分组 `L4`）
- **入口文件**: [`src/packages/layer-heatmap/src/index.ts`](../../src/packages/layer-heatmap/src/index.ts)
- **职责**: GPU 核密度热力图与色带映射图层

### `createHeatmapLayer` `function` `@experimental`

创建热力图图层实例。
返回完整的 {@link HeatmapLayer} 实现，包含点数据管理、颜色渐变生成、
高斯核密度计算和 2-Pass 渲染概念（密度累积 + 颜色映射）。

GPU 渲染管线（encode/encodePicking）在 MVP 阶段为桩实现——
完整管线需要 L2/ShaderAssembler + PipelineCache + FrameGraphBuilder 协同。

```ts
function createHeatmapLayer(opts: HeatmapLayerOptions): HeatmapLayer
```

源码定位: [`src/packages/layer-heatmap/src/HeatmapLayer.ts#L643`](../../src/packages/layer-heatmap/src/HeatmapLayer.ts#L643)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `opts` | `HeatmapLayerOptions` | 必填 | 热力图图层构造选项 |

**返回值**: `HeatmapLayer` — 完整的 HeatmapLayer 实例

**示例**:

```ts
const heatLayer = createHeatmapLayer({
  id: 'earthquakes-heat',
  source: 'earthquakes',
  paint: {
    'heatmap-radius': 40,
    'heatmap-weight': ['get', 'magnitude'],
    'heatmap-intensity': 1.5,
    'heatmap-opacity': 0.8,
  },
});
sceneGraph.addLayer(heatLayer);
```

### `HeatmapLayer` `interface`

热力图图层接口——在 Layer 基础上扩展热力图特有的样式控制和状态查询。
实例由 `createHeatmapLayer` 工厂创建。

```ts
interface HeatmapLayer extends Layer
```

源码定位: [`src/packages/layer-heatmap/src/HeatmapLayer.ts#L247`](../../src/packages/layer-heatmap/src/HeatmapLayer.ts#L247)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'heatmap'` | 图层类型鉴别字面量，固定为 `'heatmap'` |
| `pointCount` | `property` | `readonly pointCount: number` | 当前帧参与密度计算的点数量 |
| `maxDensity` | `property` | `readonly maxDensity: number` | 当前帧最大密度值（用于归一化） |
| `setRadius` | `method` | `setRadius(pixels: number): void` | 设置热力半径。 |
| `getRadius` | `method` | `getRadius(): number` | 获取当前热力半径。 |
| `setIntensity` | `method` | `setIntensity(value: number): void` | 设置全局强度乘数。 |
| `getIntensity` | `method` | `getIntensity(): number` | 获取当前强度乘数。 |
| `setHeatmapOpacity` | `method` | `setHeatmapOpacity(value: number): void` | 设置热力图不透明度。 |
| `getColorRamp` | `method` | `getColorRamp(): Uint8Array` | 获取颜色渐变查找表（256 条 RGBA 条目，共 1024 字节）。 用于调试或自定义渲染管线。 |
| `setColorStops` | `method` | `setColorStops(stops: ReadonlyArray<readonly [number, number, number, number, number]>): void` | 使用自定义颜色停靠点重新生成颜色渐变。 |

**示例**:

```ts
const layer = createHeatmapLayer({ id: 'heat', source: 'points' });
layer.setRadius(50);
layer.setIntensity(2.0);
console.log(layer.pointCount); // 当前渲染的点数量
```

### `HeatmapLayerOptions` `interface`

热力图图层构造选项。
由用户传入 `createHeatmapLayer`，驱动图层初始化。

```ts
interface HeatmapLayerOptions
```

源码定位: [`src/packages/layer-heatmap/src/HeatmapLayer.ts#L136`](../../src/packages/layer-heatmap/src/HeatmapLayer.ts#L136)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 图层唯一 ID，在同一地图实例内不得重复。 必填。 |
| `source` | `property` | `readonly source: string` | 绑定的数据源 ID（对应 StyleSpec.sources 中的键名）。 必填。 |
| `sourceLayer` | `property` | `readonly sourceLayer?: string` | MVT 矢量瓦片中的 source-layer 名。 仅当 source type 为 vector 时需要。 可选。 |
| `projection` | `property` | `readonly projection?: string` | 投影标识（对应 SceneGraph 的投影分组键）。 可选，默认 `'mercator'`。 |
| `minzoom` | `property` | `readonly minzoom?: number` | 图层可见的最小缩放级别（含）。 低于此级别时图层不渲染。 范围 [0, 22]。 可选，默认 0。 |
| `maxzoom` | `property` | `readonly maxzoom?: number` | 图层可见的最大缩放级别（含）。 超过此级别时图层不渲染。 范围 [0, 22]，必须 ≥ minzoom。 可选，默认 22。 |
| `filter` | `property` | `readonly filter?: FilterExpression` | 要素过滤器表达式。 仅渲染满足条件的点要素。 可选，默认不过滤。 |
| `paint` | `property` | `readonly paint?: Record<string, unknown>` | paint 属性表（v8 样式规范 heatmap paint 属性子集）。 支持键： - `'heatmap-radius'`: 核扩散半径（像素），默认 30 - `'heatmap-weight'`: 点权重（number 或 StyleExpression），默认 1 - `'heatmap-intensity'`: 全局强度乘数，默认 1 - `'heatmap-color'`: 颜色渐变（StyleExpression interpolate 表达式），默认内置渐变 - `'heatmap-opacity'`: 图层不透明度 [0,1]，默认 1 可选。 |
| `layout` | `property` | `readonly layout?: Record<string, unknown>` | layout 属性表（v8 样式规范 heatmap layout 属性子集）。 支持键： - `'visibility'`: `'visible'` \| `'none'`，默认 `'visible'` 可选。 |

**示例**:

```ts
const opts: HeatmapLayerOptions = {
  id: 'earthquakes-heat',
  source: 'earthquakes',
  paint: {
    'heatmap-radius': 40,
    'heatmap-weight': ['get', 'magnitude'],
    'heatmap-intensity': 1.5,
    'heatmap-opacity': 0.8,
  },
  minzoom: 0,
  maxzoom: 14,
};
```

---

## `@gis-forge/layer-marker`

- **架构层**: `L4`（分组 `L4`）
- **入口文件**: [`src/packages/layer-marker/src/index.ts`](../../src/packages/layer-marker/src/index.ts)
- **职责**: 实例化图标点标与动态聚合标记图层

### `createMarkerLayer` `function` `@experimental`

创建标记图层实例。
返回完整的 {@link MarkerLayer} 实现，包含标记 CRUD、
grid-based 聚合、事件分发和图层生命周期管理。

GPU 渲染管线（encode/encodePicking）在 MVP 阶段为桩实现。

```ts
function createMarkerLayer(opts: MarkerLayerOptions): MarkerLayer
```

源码定位: [`src/packages/layer-marker/src/MarkerLayer.ts#L800`](../../src/packages/layer-marker/src/MarkerLayer.ts#L800)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `opts` | `MarkerLayerOptions` | 必填 | 标记图层构造选项 |

**返回值**: `MarkerLayer` — 完整的 MarkerLayer 实例

**示例**:

```ts
const markerLayer = createMarkerLayer({
  id: 'pois',
  markers: [{ id: 'p1', lngLat: [116.39, 39.91], label: 'Beijing' }],
  cluster: true,
  clusterRadius: 60,
});
sceneGraph.addLayer(markerLayer);
```

### `MarkerLayer` `interface`

标记图层接口——在 Layer 基础上扩展标记管理、聚合和事件处理。
实例由 `createMarkerLayer` 工厂创建。

```ts
interface MarkerLayer extends Layer
```

源码定位: [`src/packages/layer-marker/src/MarkerLayer.ts#L371`](../../src/packages/layer-marker/src/MarkerLayer.ts#L371)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'marker'` | 图层类型鉴别字面量，固定为 `'marker'` |
| `addMarker` | `method` | `addMarker(spec: MarkerSpec): void` | 添加单个标记。 |
| `addMarkers` | `method` | `addMarkers(specs: ReadonlyArray<MarkerSpec>): void` | 批量添加标记。 |
| `removeMarker` | `method` | `removeMarker(markerId: string): void` | 移除标记。 |
| `setMarkerPosition` | `method` | `setMarkerPosition(markerId: string, lngLat: [number, number]): void` | 移动标记到新位置。 |
| `updateMarker` | `method` | `updateMarker(markerId: string, updates: Partial<Omit<MarkerSpec, 'id' \| 'lngLat'>>): void` | 更新标记属性（合并更新，未提供的属性保留原值）。 |
| `getMarkers` | `method` | `getMarkers(): MarkerSpec[]` | 获取所有标记列表。 |
| `getMarker` | `method` | `getMarker(markerId: string): MarkerSpec \| undefined` | 获取指定标记。 |
| `clearMarkers` | `method` | `clearMarkers(): void` | 清空所有标记。 |
| `markerCount` | `method` | `markerCount(): number` | 获取标记总数。 |
| `onMarkerClick` | `method` | `onMarkerClick(callback: MarkerClickCallback): () => void` | 订阅标记点击事件。 |
| `onMarkerDragEnd` | `method` | `onMarkerDragEnd(callback: MarkerDragEndCallback): () => void` | 订阅标记拖拽结束事件。 |
| `onMarkerEnter` | `method` | `onMarkerEnter(callback: MarkerEnterCallback): () => void` | 订阅标记鼠标进入事件。 |
| `onMarkerLeave` | `method` | `onMarkerLeave(callback: MarkerLeaveCallback): () => void` | 订阅标记鼠标离开事件。 |

**示例**:

```ts
const layer = createMarkerLayer({ id: 'pois', cluster: true });
layer.addMarker({ id: 'm1', lngLat: [116.39, 39.91], label: 'Beijing' });
layer.onMarkerClick((id, marker) => console.log('Clicked:', id));
```

### `MarkerLayerOptions` `interface`

标记图层构造选项。

```ts
interface MarkerLayerOptions
```

源码定位: [`src/packages/layer-marker/src/MarkerLayer.ts#L244`](../../src/packages/layer-marker/src/MarkerLayer.ts#L244)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 图层唯一 ID。 必填。 |
| `source` | `property` | `readonly source?: string` | 绑定的数据源 ID。 如果提供 markers 数组则此字段作为元数据标识。 可选，默认为空字符串。 |
| `projection` | `property` | `readonly projection?: string` | 投影标识。 可选，默认 `'mercator'`。 |
| `markers` | `property` | `readonly markers?: ReadonlyArray<MarkerSpec>` | 初始标记列表。 可选，也可通过 addMarker / addMarkers 动态添加。 |
| `cluster` | `property` | `readonly cluster?: boolean` | 是否启用聚合。 可选，默认 false。 |
| `clusterRadius` | `property` | `readonly clusterRadius?: number` | 聚合半径（CSS 像素）——在此半径内的标记会被合并。 仅当 cluster=true 时生效。 可选，默认 50。 |
| `clusterMaxZoom` | `property` | `readonly clusterMaxZoom?: number` | 聚合最大缩放级别——超过此级别时所有标记单独显示。 仅当 cluster=true 时生效。 可选，默认 14。 |
| `clusterIconFactory` | `property` | `readonly clusterIconFactory?: (count: number) => string` | 自定义聚合图标工厂——接收簇内标记数量，返回图标名称或 URL。 可选，默认显示数字圆圈。 |
| `minzoom` | `property` | `readonly minzoom?: number` | 图层可见的最小缩放级别。 可选，默认 0。 |
| `maxzoom` | `property` | `readonly maxzoom?: number` | 图层可见的最大缩放级别。 可选，默认 22。 |
| `opacity` | `property` | `readonly opacity?: number` | 初始不透明度 [0, 1]。 可选，默认 1。 |

**示例**:

```ts
const opts: MarkerLayerOptions = {
  id: 'pois',
  markers: [
    { id: 'p1', lngLat: [116.39, 39.91], label: 'Beijing' },
    { id: 'p2', lngLat: [121.47, 31.23], label: 'Shanghai' },
  ],
  cluster: true,
  clusterRadius: 60,
  clusterMaxZoom: 12,
};
```

### `MarkerSpec` `interface`

单个标记点的完整描述。
包含位置、外观、交互属性和用户自定义数据。

```ts
interface MarkerSpec
```

源码定位: [`src/packages/layer-marker/src/MarkerLayer.ts#L105`](../../src/packages/layer-marker/src/MarkerLayer.ts#L105)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 标记唯一 ID，在同一 MarkerLayer 内不得重复。 必填。 |
| `lngLat` | `property` | `readonly lngLat: readonly [number, number]` | 标记的经纬度坐标 [longitude, latitude]。 单位：度（°）。 longitude 范围 [-180, 180]，latitude 范围 [-90, 90]。 必填。 |
| `icon` | `property` | `readonly icon?: string` | 图标名称或 URL。 名称对应 SpriteSheet 中的条目，URL 为自定义图片。 可选，默认使用内置默认标记图标。 |
| `iconSize` | `property` | `readonly iconSize?: number` | 图标尺寸（CSS 像素，正方形边长）。 可选，默认 32。 |
| `iconRotation` | `property` | `readonly iconRotation?: number` | 图标旋转角度（度）。 0 = 正北朝上，正值顺时针旋转。 可选，默认 0。 |
| `color` | `property` | `readonly color?: string` | 标记颜色（CSS 颜色字符串）。 用于默认图标的着色和标签底色。 可选，默认 '#4264fb'。 |
| `label` | `property` | `readonly label?: string` | 文字标签内容。 显示在图标附近，位置由 labelOffset 控制。 可选，不设置则不显示标签。 |
| `labelOffset` | `property` | `readonly labelOffset?: readonly [number, number]` | 标签偏移 [x, y]（CSS 像素，相对于锚点）。 正 X 向右，正 Y 向下。 可选，默认 [0, -20]（图标上方）。 |
| `labelSize` | `property` | `readonly labelSize?: number` | 标签字号（CSS 像素）。 可选，默认 14。 |
| `anchor` | `property` | `readonly anchor?: 'center' \| 'top' \| 'bottom' \| 'left' \| 'right'` | 锚点位置——标记坐标对应图标的哪个点。 可选，默认 'bottom'（坐标对应图标底部中心）。 |
| `draggable` | `property` | `readonly draggable?: boolean` | 是否可拖拽。 可选，默认 false。 |
| `popup` | `property` | `readonly popup?: string` | 点击时显示的弹出内容（HTML 字符串或纯文本）。 可选。 |
| `data` | `property` | `readonly data?: unknown` | 用户自定义数据载荷——不参与渲染，仅在事件回调中透传。 可选。 |
| `priority` | `property` | `readonly priority?: number` | 显示优先级——碰撞检测时高优先级标记优先保留。 越大越优先。 可选，默认 0。 |

**示例**:

```ts
const marker: MarkerSpec = {
  id: 'poi-001',
  lngLat: [116.39, 39.91],
  icon: 'restaurant',
  iconSize: 32,
  label: '天安门广场',
  draggable: false,
  data: { category: 'tourism', rating: 4.5 },
};
```

### `MarkerClickCallback` `type`

标记点击事件回调。

```ts
type MarkerClickCallback = ( markerId: string, marker: MarkerSpec, screenPos: [number, number], ) => void
```

源码定位: [`src/packages/layer-marker/src/MarkerLayer.ts#L326`](../../src/packages/layer-marker/src/MarkerLayer.ts#L326)

### `MarkerDragEndCallback` `type`

标记拖拽结束事件回调。

```ts
type MarkerDragEndCallback = ( markerId: string, newLngLat: [number, number], ) => void
```

源码定位: [`src/packages/layer-marker/src/MarkerLayer.ts#L338`](../../src/packages/layer-marker/src/MarkerLayer.ts#L338)

### `MarkerEnterCallback` `type`

标记鼠标进入事件回调。

```ts
type MarkerEnterCallback = (markerId: string, marker: MarkerSpec) => void
```

源码定位: [`src/packages/layer-marker/src/MarkerLayer.ts#L349`](../../src/packages/layer-marker/src/MarkerLayer.ts#L349)

### `MarkerLeaveCallback` `type`

标记鼠标离开事件回调。

```ts
type MarkerLeaveCallback = (markerId: string) => void
```

源码定位: [`src/packages/layer-marker/src/MarkerLayer.ts#L356`](../../src/packages/layer-marker/src/MarkerLayer.ts#L356)

---

## `@gis-forge/layer-trajectory`

- **架构层**: `L4`（分组 `L4`）
- **入口文件**: [`src/packages/layer-trajectory/src/index.ts`](../../src/packages/layer-trajectory/src/index.ts)
- **职责**: 时空轨迹流光尾迹与动态回放图层

### `createTrajectoryLayer` `function` `@experimental`

创建轨迹动画图层。

```ts
function createTrajectoryLayer(options: TrajectoryLayerOptions): TrajectoryLayer
```

源码定位: [`src/packages/layer-trajectory/src/TrajectoryLayer.ts#L156`](../../src/packages/layer-trajectory/src/TrajectoryLayer.ts#L156)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `TrajectoryLayerOptions` | 必填 | 轨迹与样式 |

**返回值**: `TrajectoryLayer` — 图层实例

### `TrajectoryLayer` `interface` `@experimental`

轨迹图层实例。

```ts
interface TrajectoryLayer extends Layer
```

源码定位: [`src/packages/layer-trajectory/src/TrajectoryLayer.ts#L48`](../../src/packages/layer-trajectory/src/TrajectoryLayer.ts#L48)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `play` | `method` | `play(): void` | 开始或继续播放 |
| `pause` | `method` | `pause(): void` | 暂停 |
| `setTime` | `method` | `setTime(t: number): void` | 设置当前时间（Unix 秒） |
| `getTime` | `method` | `getTime(): number` | 当前时间 |

### `TrajectoryLayerOptions` `interface`

轨迹图层选项。

```ts
interface TrajectoryLayerOptions
```

源码定位: [`src/packages/layer-trajectory/src/TrajectoryLayer.ts#L22`](../../src/packages/layer-trajectory/src/TrajectoryLayer.ts#L22)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 图层 id |
| `source` | `property` | `readonly source: string` | 数据源 id |
| `data` | `property` | `readonly data: FeatureCollection<LineStringGeometry> \| Feature<LineStringGeometry>` | GeoJSON：含 LineString 的 Feature 或 FeatureCollection |
| `speed` | `property` | `readonly speed?: number` | 播放速度倍率（1=实时） |
| `trailLength` | `property` | `readonly trailLength?: number` | 尾迹覆盖的时间长度（秒） |
| `color` | `property` | `readonly color?: readonly [number, number, number, number]` | RGBA 0–1 |
| `width` | `property` | `readonly width?: number` | 线宽（像素） |
| `timestamps` | `property` | `readonly timestamps?: readonly number[]` | 时间戳数组（与折线顶点一一对应，Unix 秒）；也可放在 properties['times'] |
| `zIndex` | `property` | `readonly zIndex?: number` |  |
| `projection` | `property` | `readonly projection?: string` |  |

---

## `@gis-forge/layer-wind`

- **架构层**: `L4`（分组 `L4`）
- **入口文件**: [`src/packages/layer-wind/src/index.ts`](../../src/packages/layer-wind/src/index.ts)
- **职责**: 基于 GPU Compute 粒子平流的风场/洋流可视化图层

### `createWindLayer` `function` `@experimental`

创建风场粒子图层。

```ts
function createWindLayer(options: WindLayerOptions): WindLayer
```

源码定位: [`src/packages/layer-wind/src/WindLayer.ts#L204`](../../src/packages/layer-wind/src/WindLayer.ts#L204)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `WindLayerOptions` | 必填 | 图层与风场参数 |

**返回值**: `WindLayer` — 实现 Layer 的风场图层实例

### `WindFieldGrid` `interface`

风场栅格（等间距经纬度格网），单位：u/v 为 m/s 或与数据一致。

```ts
interface WindFieldGrid
```

源码定位: [`src/packages/layer-wind/src/WindLayer.ts#L30`](../../src/packages/layer-wind/src/WindLayer.ts#L30)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `nx` | `property` | `readonly nx: number` | 列数（经度方向格点数） |
| `ny` | `property` | `readonly ny: number` | 行数（纬度方向格点数） |
| `west` | `property` | `readonly west: number` | 西边界（度） |
| `south` | `property` | `readonly south: number` | 南边界（度） |
| `east` | `property` | `readonly east: number` | 东边界（度） |
| `north` | `property` | `readonly north: number` | 北边界（度） |
| `u` | `property` | `readonly u: Float32Array` | 东西向风速分量，长度 nx*ny，行主序 [row][col] |
| `v` | `property` | `readonly v: Float32Array` | 南北向风速分量 |

### `WindLayer` `interface` `@experimental`

风场图层实例（对外能力）。

```ts
interface WindLayer extends Layer
```

源码定位: [`src/packages/layer-wind/src/WindLayer.ts#L80`](../../src/packages/layer-wind/src/WindLayer.ts#L80)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `setWindData` | `method` | `setWindData(grid: WindFieldGrid): void` | 替换风场数据（运行时热更新） |
| `getParticlePositions` | `method` | `getParticlePositions(): Float32Array` | 获取粒子当前位置（lon/lat 交错，长度 particleCount*2） |

### `WindLayerOptions` `interface`

{@link createWindLayer} 的配置项。

```ts
interface WindLayerOptions
```

源码定位: [`src/packages/layer-wind/src/WindLayer.ts#L52`](../../src/packages/layer-wind/src/WindLayer.ts#L52)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 图层唯一 id |
| `source` | `property` | `readonly source: string` | 绑定的数据源 id（样式层 source 字段） |
| `url` | `property` | `readonly url: string` | 风场 JSON 的 URL（栅格 u/v + 边界） |
| `particleCount` | `property` | `readonly particleCount?: number` | 粒子数量，默认 5000 |
| `fadeOpacity` | `property` | `readonly fadeOpacity?: number` | 轨迹拖尾透明度 [0,1]，越大越淡 |
| `speedFactor` | `property` | `readonly speedFactor?: number` | 速度缩放因子（时间步长乘子） |
| `colorRamp` | `property` | `readonly colorRamp?: readonly (readonly [number, number, number, number])[]` | 颜色渐变（至少 2 个色标） |
| `lineWidth` | `property` | `readonly lineWidth?: number` | 粒子轨迹线宽（像素） |
| `zIndex` | `property` | `readonly zIndex?: number` | 初始 zIndex |
| `projection` | `property` | `readonly projection?: string` | 投影 id；默认 mercator |

---

## `@gis-forge/layer-flatgeobuf`

- **架构层**: `L4`（分组 `L4`）
- **入口文件**: [`src/packages/layer-flatgeobuf/src/index.ts`](../../src/packages/layer-flatgeobuf/src/index.ts)
- **职责**: FlatGeobuf 流式二进制矢量空间索引图层

### `createFlatGeobufLayer` `function` `@experimental`

创建 FlatGeobuf 图层。

```ts
function createFlatGeobufLayer(options: FlatGeobufLayerOptions): FlatGeobufLayer
```

源码定位: [`src/packages/layer-flatgeobuf/src/FlatGeobufLayer.ts#L368`](../../src/packages/layer-flatgeobuf/src/FlatGeobufLayer.ts#L368)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `FlatGeobufLayerOptions` | 必填 | URL 与过滤 |

**返回值**: `FlatGeobufLayer` — 图层实例

### `fetchByteRange` `function`

HTTP Range 读取字节区间（含端点）。

```ts
async function fetchByteRange(url: string, start: number, end: number, signal?: AbortSignal): Promise<ArrayBuffer>
```

源码定位: [`src/packages/layer-flatgeobuf/src/FlatGeobufLayer.ts#L56`](../../src/packages/layer-flatgeobuf/src/FlatGeobufLayer.ts#L56)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `url` | `string` | 必填 |  |
| `start` | `number` | 必填 |  |
| `end` | `number` | 必填 |  |
| `signal` | `AbortSignal` | 可选 |  |

**返回值**: `Promise<ArrayBuffer>`

### `FlatGeobufLayer` `interface` `@experimental`

FlatGeobuf 图层实例。

```ts
interface FlatGeobufLayer extends Layer
```

源码定位: [`src/packages/layer-flatgeobuf/src/FlatGeobufLayer.ts#L48`](../../src/packages/layer-flatgeobuf/src/FlatGeobufLayer.ts#L48)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `setFilter` | `method` | `setFilter(bbox: BBox2D \| null): void` |  |
| `queryFeatures` | `method` | `queryFeatures(bbox: BBox2D, filter?: FilterExpression): Feature[]` | 可选：包围盒内要素查询（CPU） |

### `FlatGeobufLayerOptions` `interface`

FlatGeobuf 图层选项。

```ts
interface FlatGeobufLayerOptions
```

源码定位: [`src/packages/layer-flatgeobuf/src/FlatGeobufLayer.ts#L32`](../../src/packages/layer-flatgeobuf/src/FlatGeobufLayer.ts#L32)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` |  |
| `source` | `property` | `readonly source: string` |  |
| `url` | `property` | `readonly url: string` |  |
| `bbox` | `property` | `readonly bbox?: BBox2D` | 可选空间过滤（地理坐标，与数据 CRS 一致；未变换） |
| `maxFeatures` | `property` | `readonly maxFeatures?: number` |  |
| `zIndex` | `property` | `readonly zIndex?: number` |  |
| `projection` | `property` | `readonly projection?: string` |  |

---

## `@gis-forge/layer-video`

- **架构层**: `L4`（分组 `L4`）
- **入口文件**: [`src/packages/layer-video/src/index.ts`](../../src/packages/layer-video/src/index.ts)
- **职责**: 地理配准实时视频纹理投影图层

### `createVideoLayer` `function` `@experimental`

创建视频叠加图层。

```ts
function createVideoLayer(options: VideoLayerOptions): VideoLayer
```

源码定位: [`src/packages/layer-video/src/VideoLayer.ts#L72`](../../src/packages/layer-video/src/VideoLayer.ts#L72)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `VideoLayerOptions` | 必填 | 视频 URL 与地理范围 |

**返回值**: `VideoLayer` — 图层实例

### `VideoLayer` `interface` `@experimental`

视频图层实例。

```ts
interface VideoLayer extends Layer
```

源码定位: [`src/packages/layer-video/src/VideoLayer.ts#L40`](../../src/packages/layer-video/src/VideoLayer.ts#L40)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `play` | `method` | `play(): void` |  |
| `pause` | `method` | `pause(): void` |  |
| `seek` | `method` | `seek(seconds: number): void` |  |
| `setOpacity` | `method` | `setOpacity(a: number): void` |  |

### `VideoLayerOptions` `interface`

视频图层选项。

```ts
interface VideoLayerOptions
```

源码定位: [`src/packages/layer-video/src/VideoLayer.ts#L20`](../../src/packages/layer-video/src/VideoLayer.ts#L20)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` |  |
| `source` | `property` | `readonly source: string` |  |
| `url` | `property` | `readonly url: string` | 视频地址 |
| `bounds` | `property` | `readonly bounds: LonLatBounds` | [[swLon, swLat], [neLon, neLat]] |
| `opacity` | `property` | `readonly opacity?: number` | [0,1] |
| `loop` | `property` | `readonly loop?: boolean` | 是否循环 |
| `zIndex` | `property` | `readonly zIndex?: number` |  |
| `projection` | `property` | `readonly projection?: string` |  |

### `LonLatBounds` `type`

地理角点：西南、东北 [lon, lat]。

```ts
type LonLatBounds = readonly [readonly [number, number], readonly [number, number]]
```

源码定位: [`src/packages/layer-video/src/VideoLayer.ts#L15`](../../src/packages/layer-video/src/VideoLayer.ts#L15)
