# 2.5D 地形分帧加载时出现横贯画面的竖墙

## 问题概述

2026-12-16，用户反馈高倾角影像出现整排断面、纹理拉伸和斑点。目标是在影像陆续就绪、地表排队、重新采样和不同细分级别相接时，共边在每一帧都保持连续。已通过网格回归，Chrome 像素结果尚未核实。

## 复现环境与前置条件

基线 `6ce1ac6`，Windows，`npm run dev -- --host 127.0.0.1 --strictPort`，Chrome WebGPU 的 [2.5D 地图](http://127.0.0.1:3010/)，Cesium ion 影像和区域量化地形。接入现有标签页时状态栏显示 zoom 20.33、pitch 77.9°、bearing 331.5°、200 块，已稳定的可见区域没有截图中的两道墙。截图未给出精确相机中心和加载时序，使用下述控制实验固定变量。

## 复现步骤与证据

1. 使用 1200 × 800 CSS 像素、DPR 1、[116.3974°, 39.9093°]、zoom 14、pitch 75°、bearing 0°，让相机与统一地表读取恒定 1200 米的高程，夸张系数 1。
2. 按实际透视覆盖集合，先让北侧 150 块影像就绪，再让其余 49 块同时就绪。在 CPU 记录编码时上传的顶点、索引和绘制参数，按相机投影检查 z14/x13489/y6207 南边中点。原裙边上下端共用 UV (0.5, 1)，屏幕纵坐标约为 396.61 和 689.36，单行影像被拉长约 293 CSS 像素。
3. 缩小为 z10/y512、x300 至 306 的 7 块连续影像，空缓存启动。0、16、141、266 ms 编码时第六、七块边界分别相差 1200、1200、600、0 米。统一提高到 2400 米时，两个批次相差 16 ms 又能产生 76.8 米裂差。此项为网格观测，非浏览器像素测量。
4. 用非线性恒定时序源比较 z10/x300/y512 与 z11/x602/y1024。即使没有过渡，粗边两点间的直线与细边中点也能相差 100 米。

## 定位过程与根因

每帧只能更新六块完整网格，超出配额的影像借用平地，已更新的网格又独立插值。原地表直接绘制四面长裙边，连同 24576 个地面索引共提交 26112 个索引。共边高度差转成竖直三角形，叠加光照、深度写入和同一行 UV 的拉伸。另见[单块内部缺样](2026-12-16-terrain-loading-gaps.md)。

## 实现对照

- [Cesium TerrainFillMesh](https://github.com/CesiumGS/cesium/blob/main/packages/engine/Source/Scene/TerrainFillMesh.js#L92-L104) 从可用邻块传播边界约束。[QuadtreePrimitive](https://github.com/CesiumGS/cesium/blob/main/packages/engine/Source/Scene/QuadtreePrimitive.js#L128-L134) 支持预取祖先，减少粗覆盖缺口。
- [MapLibre Terrain](https://github.com/maplibre/maplibre-gl-js/blob/main/src/render/terrain.ts#L320-L329) 回退到祖先 DEM，[DEMData](https://github.com/maplibre/maplibre-gl-js/blob/main/src/data/dem_data.ts#L78-L82) 为邻块回填留出边缘。[Mapbox GL JS](https://github.com/mapbox/mapbox-gl-js/blob/main/src/terrain/terrain.ts#L323-L326) 也处理相邻 DEM 的边缘对齐。
- [GPU Gems 2 地形章节](https://developer.nvidia.com/gpugems/gpugems2/part-i-geometric-complexity/chapter-2-terrain-rendering-using-gpu-based-geometry) 讨论不同采样密度间的过渡带。这里采用已有 WebGPU 网格和自研边界处理，保持单层影像绘制与反向深度。

## 修复过程

1. `RasterTerrainSurface` 继续按规范化坐标复用高程缓存，每帧最多 6 块新建或更新。首批高程到达时，原先完全缺测和等待中的网格共用相机目标高程作为临时基准。真实地形在 250 ms 内接续，已有地形保留前次绘制进度。高程源的[首批覆盖与失败预览处理](2026-12-16-terrain-ancestor-coverage.md)已分别提交为 `c344fbc`、`8536cca`。
2. `terrain-edge-profiles.ts` 按连续显示列建立邻接。同级共边取本帧一致值，细边按粗边的三角形折线分段插值，先粗后细锁定 T 接点。四角修正平滑延伸到边内，以 Coons 插值向内侧衰减，过渡带最多占 16 格。每块中部的完整细节保留。位置、网格和进度不变时复用求解结果。
3. `terrain-pipeline.ts` 在已有动态 Uniform 中传递边界值与改变量。直接相接的同级地表每块只提交 24576 个地面索引。仅细侧跨级边启用防漏光裙边，最大下伸量同时受单格长度的 1/32 和 0.25 米限制，其余裙边退化为零面积。每块仍只提交一次绘制。CPU 地表查询使用同一高度曲线和顶点三角形。
4. 独立复核揭示三个仅测共边会漏掉的情形。四块中一块排队会令内点升到 1493.3 米，新增沿边平滑修正。zoom 20 首批数据分帧抬升会在 19 米内爬升 1200 米，改为同帧共用新基准。低 zoom 的多世界副本在不同位置会遇到不同粗细网格，改为仅共享采样及顶点缓存，按实际位置确定邻居和查询顺序。

## 修复验证与回归

- `tests/camera/terrain-loading-seams.test.ts` 第一批 9 个用例在基线全部失败。修复后包括上述 3 个复核用例在内的 12 项通过。正负高程、连续更新、日期线、两种方向的粗细边、T 接点及 75° 真实相机覆盖下，边界两侧相距各 1e−8 瓦片的采样高差均小于 0.01 米。恒高四角的内点未越出原始高度范围。zoom 20 试验在 32、48、160、310 ms 跨边的 65 个点保持 1200 米。
- `npx tsc --noEmit`、`npm test -- --maxWorkers=2`（104 个文件、1091 项）、`npm run build`、`npm run check:deps` 和 `npm run check:bundle` 通过。Vite 提示主分块较大。未增加运行时依赖。
- 在 Node 中按 20 列 × 10 行建立 200 个 z14 相邻网格，分别用每帧变化和固定的进度调用 `TerrainEdges.add/solve`。预热 60 轮，统计 200 轮，动态中位数 1.34 ms、P95 2.23 ms，静止中位数 0.0145 ms。没有计入 GPU、原始高程查询和浏览器绘制，不能据此推算完整帧率。
- 启动 Vite 后访问 [WebGPU 像素回归页](http://127.0.0.1:3010/tests/browser/terrain-loading.html)。该页运行生产管线并逐帧读取 896 × 416 窗口内的颜色和反向深度，检测空洞、纹理行拉长、半块缺测、跨级接缝及资源回收。Chrome 扩展在打开页面后读取超时，随即断开，未获得最终结果。

## 结论与后续状态

已消除控制实验中跨批次和跨层级的边界高差。浏览器像素、真实网络到达顺序下的交互帧率、与用户截图完全一致视角下的视觉效果未验证。临时面和网格边界上的插值不能恢复尚未到达的地形细节。

### 2026-12-16 独立复测

重新执行 `fc3d0da` 至 `c6d3953` 的控制实验，7 块空网格获得首批 DEM 时接缝附近均为 1200 米。四块共角的内侧点由 1493.30 米变为 906.70 米，整个格网均在 0 至 1200 米范围内，最大相邻高差 55.96 米。zoom 1、2、3、20.33 的粗细网格共边最大差值约 0.000061 米。失败预览只请求了一次，静止视口 450/450 个采样点有值且图层正常就绪。另见[同一网格内不同级别 DEM 的过渡压力测试](2026-12-16-terrain-dem-level-transition.md)。
