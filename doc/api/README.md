# GIS-Forge API 参考文档

> 本目录覆盖 GIS-Forge 全部 **49** 个官方子包、**1160** 个公共导出符号及 **4822** 个公开成员。
> 所有文档均由 `npm run docs:api`（[`scripts/generate-api-docs.ts`](../../scripts/generate-api-docs.ts)）直接解析 TypeScript 源码 AST 自动生成，确保与代码签名 100% 同步。

## 按架构层浏览

| 架构层分组 | 文档链接 | 包含包数 | 公共符号数 | 说明 |
| --- | --- | ---: | ---: | --- |
| `L6` | [GIS-Forge API 参考 — L6 预设层（Presets）](./l6-presets.md) | 4 | 145 | 面向业务应用的开箱即用地图入口：MapFull、Map2D、Map25D、Globe3D 与内置控件。 |
| `L5` | [GIS-Forge API 参考 — L5 扩展、交互、后处理与数据源](./l5-extensions.md) | 18 | 183 | EP1–EP6 扩展注册表与生命周期、绘制/量测/编辑交互、WebGPU 后处理与 OGC/云原生数据源。 |
| `L4` | [GIS-Forge API 参考 — L4 场景、地球模型与图层](./l4-scene-layers.md) | 17 | 307 | 场景图、样式编译、注记避让、WGS84 椭球模型以及 15 类原生 WebGPU 地图图层。 |
| `L3` | [GIS-Forge API 参考 — L3 调度、相机与视图变形](./l3-runtime-camera.md) | 5 | 122 | 帧调度器、瓦片/请求调度、WorkerPool、内存预算、2D/2.5D/3D 相机与连续 ViewMorph。 |
| `L1-L2` | [GIS-Forge API 参考 — L1/L2 WebGPU 资源与渲染管线](./l1-l2-gpu.md) | 1 | 193 | WebGPU 设备管理、显存缓冲池、纹理图集、ShaderAssembler、RenderGraph、Reversed-Z 与 GPU 拾取。 |
| `L0` | [GIS-Forge API 参考 — L0 核心内核、空间分析与平台兼容](./l0-core-analysis.md) | 4 | 210 | 全局共享类型、零分配向量矩阵数学、WGS84/Mercator、算法、空间索引、9 类空间分析与移动端适配。 |

## 全量包清单

| 包名 | 层级 | 符号数 | 成员数 | 职责说明 |
| --- | --- | ---: | ---: | --- |
| [`@gis-forge/preset-full`](./l6-presets.md#gis-forgepreset-full) | `L6` | 65 | 469 | 统一 2D / 2.5D / 3D 单画布全量预设入口（MapFull 与全套预设类） |
| [`@gis-forge/preset-2d`](./l6-presets.md#gis-forgepreset-2d) | `L6` | 44 | 216 | 轻量 2D 平面正交地图预设、内置控件工厂与引擎初始化编排器 |
| [`@gis-forge/preset-25d`](./l6-presets.md#gis-forgepreset-25d) | `L6` | 6 | 24 | 2.5D 透视倾斜与光照阴影建筑白模地图预设（Map25D） |
| [`@gis-forge/preset-3d`](./l6-presets.md#gis-forgepreset-3d) | `L6` | 30 | 257 | WGS84 真实椭球数字地球、大气散射与后处理特效预设（Globe3D） |
| [`@gis-forge/extensions`](./l5-extensions.md#gis-forgeextensions) | `L5` | 74 | 299 | EP1–EP6 扩展点注册表、生命周期沙箱、错误隔离与后处理链 |
| [`@gis-forge/interaction-draw`](./l5-extensions.md#gis-forgeinteraction-draw) | `L5` | 8 | 38 | 矢量要素交互绘制工具（点、折线、多边形与吸附预览） |
| [`@gis-forge/interaction-edit`](./l5-extensions.md#gis-forgeinteraction-edit) | `L5` | 6 | 20 | 几何顶点拖拽编辑、增删节点与撤销重做交互工具 |
| [`@gis-forge/interaction-measure`](./l5-extensions.md#gis-forgeinteraction-measure) | `L5` | 11 | 41 | 基于 WGS84 椭球测地线的距离与面积交互量测工具 |
| [`@gis-forge/interaction-select`](./l5-extensions.md#gis-forgeinteraction-select) | `L5` | 8 | 33 | 点选、框选与套索要素选择交互工具 |
| [`@gis-forge/interaction-split`](./l5-extensions.md#gis-forgeinteraction-split) | `L5` | 4 | 8 | 多视图卷帘对比与双屏联动分屏交互组件 |
| [`@gis-forge/postprocess-bloom`](./l5-extensions.md#gis-forgepostprocess-bloom) | `L5` | 3 | 16 | HDR 泛光（Bloom）WebGPU 后处理渲染通道 |
| [`@gis-forge/postprocess-ssao`](./l5-extensions.md#gis-forgepostprocess-ssao) | `L5` | 3 | 17 | 屏幕空间环境光遮蔽（SSAO）WebGPU 后处理通道 |
| [`@gis-forge/postprocess-shadow`](./l5-extensions.md#gis-forgepostprocess-shadow) | `L5` | 3 | 16 | 级联阴影贴图（CSM）与 PCF 软阴影后处理通道 |
| [`@gis-forge/postprocess-fog`](./l5-extensions.md#gis-forgepostprocess-fog) | `L5` | 4 | 9 | 基于 Reversed-Z 深度的距离雾与高度雾后处理通道 |
| [`@gis-forge/postprocess-dof`](./l5-extensions.md#gis-forgepostprocess-dof) | `L5` | 4 | 7 | 景深虚化（Depth of Field）WebGPU 后处理通道 |
| [`@gis-forge/postprocess-outline`](./l5-extensions.md#gis-forgepostprocess-outline) | `L5` | 3 | 7 | 要素高亮描边（Outline）后处理通道 |
| [`@gis-forge/source-wmts`](./l5-extensions.md#gis-forgesource-wmts) | `L5` | 12 | 55 | OGC WMTS 瓦片地图服务数据源适配器 |
| [`@gis-forge/source-wms`](./l5-extensions.md#gis-forgesource-wms) | `L5` | 10 | 45 | OGC WMS 动态出图服务数据源适配器 |
| [`@gis-forge/source-wfs`](./l5-extensions.md#gis-forgesource-wfs) | `L5` | 8 | 36 | OGC WFS 矢量要素查询与分页加载数据源 |
| [`@gis-forge/source-pmtiles`](./l5-extensions.md#gis-forgesource-pmtiles) | `L5` | 13 | 59 | 单文件云原生 PMTiles HTTP Range 瓦片数据源 |
| [`@gis-forge/source-cog`](./l5-extensions.md#gis-forgesource-cog) | `L5` | 5 | 15 | 云优化 GeoTIFF（COG）流式影像与高程数据源 |
| [`@gis-forge/source-realtime`](./l5-extensions.md#gis-forgesource-realtime) | `L5` | 4 | 14 | WebSocket / SSE 实时流式动态目标数据源 |
| [`@gis-forge/scene`](./l4-scene-layers.md#gis-forgescene) | `L4` | 144 | 515 | 场景图、图层/数据源管理器、样式编译、注记避让、统一地形与空间查询 |
| [`@gis-forge/globe`](./l4-scene-layers.md#gis-forgeglobe) | `L4` | 58 | 90 | WGS84 椭球瓦片网格、太阳/月球天体光照、大气与星空渲染模块 |
| [`@gis-forge/layer-tile-raster`](./l4-scene-layers.md#gis-forgelayer-tile-raster) | `L4` | 6 | 49 | 栅格瓦片图层（XYZ/TMS/WMTS 异步纹理上传与渐进回退） |
| [`@gis-forge/layer-tile-vector`](./l4-scene-layers.md#gis-forgelayer-tile-vector) | `L4` | 9 | 28 | MVT 矢量瓦片解码与多维度统一渲染图层 |
| [`@gis-forge/layer-geojson`](./l4-scene-layers.md#gis-forgelayer-geojson) | `L4` | 13 | 61 | GeoJSON 矢量图层（面/线/点三角剖分、表达式过滤与要素状态） |
| [`@gis-forge/layer-extrusion`](./l4-scene-layers.md#gis-forgelayer-extrusion) | `L4` | 3 | 13 | 3D 建筑拉伸白模图层（带法线照明与楼顶/立面样式） |
| [`@gis-forge/layer-terrain`](./l4-scene-layers.md#gis-forgelayer-terrain) | `L4` | 7 | 40 | DEM 高程地形网格图层与夸张系数控制 |
| [`@gis-forge/layer-cesium-terrain`](./l4-scene-layers.md#gis-forgelayer-cesium-terrain) | `L4` | 13 | 55 | Quantized-Mesh（Cesium Terrain）高精度流式地形解码与渲染图层 |
| [`@gis-forge/layer-terrain-drape`](./l4-scene-layers.md#gis-forgelayer-terrain-drape) | `L4` | 4 | 20 | 矢量要素贴合地形起伏的贴地渲染（Terrain Drape）图层 |
| [`@gis-forge/layer-3dtiles`](./l4-scene-layers.md#gis-forgelayer-3dtiles) | `L4` | 18 | 85 | OGC 3D Tiles 倾斜摄影 / BIM 瓦片集 SSE 调度与渲染图层 |
| [`@gis-forge/layer-pointcloud`](./l4-scene-layers.md#gis-forgelayer-pointcloud) | `L4` | 6 | 21 | 大规模激光雷达点云 WebGPU 实例化渲染图层 |
| [`@gis-forge/layer-heatmap`](./l4-scene-layers.md#gis-forgelayer-heatmap) | `L4` | 3 | 19 | GPU 核密度热力图与色带映射图层 |
| [`@gis-forge/layer-marker`](./l4-scene-layers.md#gis-forgelayer-marker) | `L4` | 8 | 39 | 实例化图标点标与动态聚合标记图层 |
| [`@gis-forge/layer-trajectory`](./l4-scene-layers.md#gis-forgelayer-trajectory) | `L4` | 3 | 14 | 时空轨迹流光尾迹与动态回放图层 |
| [`@gis-forge/layer-wind`](./l4-scene-layers.md#gis-forgelayer-wind) | `L4` | 4 | 20 | 基于 GPU Compute 粒子平流的风场/洋流可视化图层 |
| [`@gis-forge/layer-flatgeobuf`](./l4-scene-layers.md#gis-forgelayer-flatgeobuf) | `L4` | 4 | 9 | FlatGeobuf 流式二进制矢量空间索引图层 |
| [`@gis-forge/layer-video`](./l4-scene-layers.md#gis-forgelayer-video) | `L4` | 4 | 12 | 地理配准实时视频纹理投影图层 |
| [`@gis-forge/runtime`](./l3-runtime-camera.md#gis-forgeruntime) | `L3` | 84 | 327 | 帧循环、瓦片/请求调度、Worker 任务池、内存预算、性能降级与设备恢复 |
| [`@gis-forge/camera-2d`](./l3-runtime-camera.md#gis-forgecamera-2d) | `L3` | 4 | 23 | 2D 平面正交投影相机与视口坐标逆变换 |
| [`@gis-forge/camera-25d`](./l3-runtime-camera.md#gis-forgecamera-25d) | `L3` | 11 | 27 | 2.5D 透视倾斜相机（Pitch 0–85° / Bearing 旋转 / 视锥计算） |
| [`@gis-forge/camera-3d`](./l3-runtime-camera.md#gis-forgecamera-3d) | `L3` | 8 | 42 | 3D 椭球轨道与飞行相机（有限 Reversed-Z 与近地面碰撞保护） |
| [`@gis-forge/view-morph`](./l3-runtime-camera.md#gis-forgeview-morph) | `L3` | 15 | 84 | 2D ↔ 2.5D ↔ 3D 连续无跳变视图变形相机与锚点拖拽求解器 |
| [`@gis-forge/gpu`](./l1-l2-gpu.md#gis-forgegpu) | `L2` | 193 | 702 | L1 WebGPU 设备/显存/缓冲/纹理管理 与 L2 Shader 组装/帧图/Reversed-Z/拾取引擎 |
| [`@gis-forge/core`](./l0-core-analysis.md#gis-forgecore) | `L0` | 186 | 675 | 全局共享类型、零分配向量矩阵数学、WGS84/Mercator、算法、R-Tree、Split-Double 与事件总线 |
| [`@gis-forge/analysis`](./l0-core-analysis.md#gis-forgeanalysis) | `L0` | 14 | 93 | 9 大纯浏览器端空间分析模块（缓冲、布尔、插值、分类、网格、栅格、变换、聚合、拓扑） |
| [`@gis-forge/compat-mobile`](./l0-core-analysis.md#gis-forgecompat-mobile) | `L0` | 6 | 43 | 移动端 WebGPU 能力探测、触控适配与自动画质降级策略 |
| [`@gis-forge/compat-hidpi`](./l0-core-analysis.md#gis-forgecompat-hidpi) | `L0` | 4 | 15 | 高 DPI / Retina 屏幕像素比检测与画布缩放适配 |

## 重新生成命令

```bash
npm run docs:api
```
