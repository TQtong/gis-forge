# 3D 模式在线 Web Mercator 影像在南北极出现 Natural Earth II 异色圆盘拼接痕迹

## 1. 问题概述

- **问题标题**：3D 模式开启在线 Web Mercator 影像（如 Bing Maps Aerial）时，北极（`> 85.0511°N`）与南极（`< -85.0511°S`）出现与周围影像色差剧烈的圆形补丁（亮蓝灰北极圆盘、灰青色南极圆盘）
- **发现日期**：2026-12-25
- **当前状态**：修复中（已完成核心层 `buildDualGrid` 极冠扩展，待完成 GPU 地形/栅格接入与工作台切换及实机验证）
- **影响模块**：
  - `src/packages/core/src/algorithm/dual-grid.ts`
  - `src/packages/scene/src/unified-terrain-gpu.ts`
  - `src/packages/scene/src/unified-planar-cover.ts`
  - `src/packages/scene/src/unified-raster.ts`
  - `src/packages/scene/src/unified-terrain.ts`
  - `src/workbench-imagery.ts`
- **原始反馈**：用户反馈“为什么极点渲染是这样，你看看cesium，是没有的”，并附北极视图截图（`media_1798165154489_cc6e24c2.jpg`）。
- **预期行为**：在 3D 球体模式下使用 Web Mercator 在线底图（如 Bing Maps Aerial、OSM）时，北极与南极 `±85.0511° → ±90°` 极冠区域与 CesiumJS 一致，由当前在线底图自身边缘像素在精确 WGS84 椭球面上平滑延展无缝闭合，无色差圆盘、无极点空洞、无 2D/2.5D 畸变；切换离线或在线加载失败时仍立即回退至本地 `NaturalEarthII` 地理底图。
- **实际行为**：在深海蓝色的 Bing Maps Aerial 北冰洋中央出现一块边缘锐利的亮蓝灰色圆形 `NaturalEarthII` 海底地形圆盘；在白色 Bing Maps Aerial 南极洲冰盖中央同样出现一块暗灰青色圆形 `NaturalEarthII` 补丁。

## 2. 复现环境与前置条件

- **修复前基线提交**：`47ead5c`（`master` 分支）
- **启动命令**：`npm run dev`（访问 `http://localhost:3011/`）
- **硬件与环境**：Windows 11、Chromium WebGPU、在线网络可用（加载 Cesium ion Bing Maps Aerial Web Mercator 影像，同时默认启用 `terrain-3d` GPU 顶点位移地形）
- **相机与场景条件**：
  - 模式：`3d`
  - 视角：拖拽球体使北极（`lat ≈ 90°N`）或南极（`lat ≈ -90°S`）位于视口中央，`zoom ≈ 2.25 ~ 5`
  - 图层：`AERIAL_LAYER`（Bing Maps Aerial，Web Mercator，上限 `±85.05112878°`）+ `EARTH_LAYER`（`NaturalEarthII`，EPSG:4326）

## 3. 复现步骤与证据

1. 启动开发服务 `npm run dev` 并打开 `http://localhost:3011/`。
2. 等待右下角来源切换为 `Bing Maps Aerial`（在线影像就绪）。
3. 在 `3D` 模式下向上或向下连续拖拽球体，使北极点（`lat ≈ 90°N`）或南极点（`lat ≈ -90°S`）进入屏幕中心。
4. **修复前实际现象**：
   - 北极：`> 85.0511°N` 区域渲染出一个边界极其锋利的亮蓝灰色圆盘，内部带有 `NaturalEarthII` 的洋脊阴影纹理，与周围近乎深黑蓝色的 Bing Maps Aerial 北冰洋形成明显割裂（见用户截图 `media_1798165154489_cc6e24c2.jpg`）。
   - 南极：`< -85.0511°S` 区域渲染出一块灰青色圆盘，嵌入在纯白色的 Bing Maps Aerial 南极冰盖正中（见先前验证截图 `final_step_67.png`）。

## 4. 定位过程与根因

1. **排查 `src/workbench-imagery.ts`**：
   - `addLocalEarth` 加载本地 `EPSG:4326` 的 `NaturalEarthII` 作为 `EARTH_LAYER`；在线影像 `AERIAL_LAYER`（Web Mercator）通过 `beforeId: EARTH_LAYER` 插入其下方。
   - 当在线影像就绪并调用 `reveal(next)` 时，代码执行 `map.setPaintProperty(EARTH_LAYER, 'raster-polar-only', true)`，保留 `EARTH_LAYER` 在极区之上覆盖。
2. **排查 `src/packages/scene/src/unified-draw.ts` 与 `src/packages/scene/src/unified-raster.ts`**：
   - `UnifiedRaster.encode` 在 `this.caps === true` 时提交 `NaturalEarthII` 的极区瓦片，并在片元着色器中按 `if (i.extra.w > 0.08665) { discard; }`（对应 `cos(85.0511°)`）硬裁剪出两个半径约 `4.95°` 的精确圆形贴片。
   - `UnifiedDraw` 与 `UnifiedTerrainRenderer` 均采用 `depthCompare: 'greater-equal'`，叠加的 `NaturalEarthII` 圆形贴片与 Bing Maps Aerial 色调完全不同（北冰洋亮蓝灰 vs 深海蓝；南极暗灰青 vs 纯白），导致视觉上出现刺眼的“圆洞/贴纸”。
3. **对照 CesiumJS 实现**：
   - CesiumJS 对 Web Mercator 基础影像图层（如 Bing Maps Aerial）采用全域覆盖语义，将其最北行（`v = 0`）和最南行（`v = 1`）边界纹理在精确 WGS84 椭球面上延展闭合至 `±90°`，而非在极点切出另一套不同色彩体系的底图。
   - 实际上北纬 `85.0511°` 以上全经度均为北冰洋（最北陆地为 83.66°N），南纬 `-85.0511°` 以下全经度均为南极冰盖，将当前 Web Mercator 图层自身边界像素延展到极点可在 `±85.0511°` 与邻接经线上达到像素级零缝衔接。
4. **识别渲染全链路**：
   - 本引擎存在三条需要同步闭合极冠的路径：① CPU `buildDualGrid` + `UnifiedDraw`（非地形 3D、2D→3D 桥接与 CPU 地形回退）；② GPU 顶点位移地形 `UnifiedTerrainRenderer`（默认工作台 3D 地形路径）；③ `unifiedCover` / `UnifiedRaster.cover` 视锥剔除与直视极点覆盖。

## 5. 修复过程

### 阶段 1：核心 `buildDualGrid` 支持 Web Mercator 极冠延展（已完成，待后续阶段接入）

- 修改 `src/packages/core/src/algorithm/dual-grid.ts`：
  - 导出 `POLAR_CAP_RINGS = 8`，在 `±MAX_LATITUDE` 到 `±90°` 之间细分 8 个纬度环，将椭球弦高误差由单三角扇的 ~5.9 km 降至 ~93 m，保持正常光照、地平线曲率与 Reversed-Z 深度精度。
  - 在 `DualGridOptions` 中新增可选字段 `extendPoles`（默认 `false`，完全向后兼容）、`northPoleHeight`、`southPoleHeight`，对非有限极点高程抛出 `GeoForgeError(TILE_DECODE_FAILED)`。
  - 当 `!geographic && extendPoles` 时，对北边界瓦片（`y === 0`）前置 8 环北极冠（`+90° → +MAX_LATITUDE`，`v = 0`），对南边界瓦片（`y === numY(z) - 1`）后置 8 环南极冠（`-MAX_LATITUDE → -90°`，`v = 1`）；`z = 0` 同时生成双极冠。
  - 极冠行在墨卡托分支自然钳制在 `±HALF_WORLD`，保证 2D / 2.5D 平面模式下极冠三角形面积严格为 0；在 WGS84 ECEF 分支按精确椭球面收束并在 `±90°` 处强制 `xyz[0] = xyz[1] = 0`、共用单一极点高程，确保所有经线与相邻瓦片在极点处零缝水密汇聚。
- 更新 `tests/core/dual-grid.test.ts`：新增极冠单元测试，验证 `z = 0` 双极冠、北极/南极精确收束、UV 钳制、2D 平面零面积、内陆瓦片零额外开销、相邻瓦片共经线位级一致及非法极点高程校验。

### 阶段 2：GPU 顶点位移地形、统一视锥覆盖与栅格调度接入（已完成，待阶段 3 切换工作台图层显隐）

- 修改 `src/packages/scene/src/unified-terrain-gpu.ts`：
  - 在共享静态索引网格 `buildTerrainGridBuffers(segments)` 末尾追加北极冠（`skirtCode = 5`）与南极冠（`skirtCode = 6`）各 `POLAR_CAP_RINGS = 8` 环顶点与独立索引子区间（`northCapFirstIndex/Count`、`southCapFirstIndex/Count`），其中第 1 环直接复用地表边界行索引（`row = 0` / `row = segments`），确保 `±85.0511°` 接缝位级水密；常规内陆瓦片的 `indexCount` 保持不变（零额外开销）。
  - 零扩展复用 `PatchParams` 128 字节 ABI：`out[31]`（`textureUV.w`）存放 `polarMask`（bit 0 北极冠、bit 1 南极冠，`z = 0` 为 `3`），`out[21]`（`spanRad.y`，非地理瓦片空闲槽）存放极点高程 `poleElevation`。
  - 在 `TERRAIN_GEOMETRY_MODULE` WGSL 与 CPU 镜像 `evaluateTerrainVertexCPU` 中支持 `skirtCode = 5/6` 极冠顶点评估：裙边逻辑限定在 `skirtCode ∈ [1, 4]`；极冠环沿精确 WGS84 椭球面过渡至 `±90°`，`vTex` 钳制 `0`/`1`，`shade = 1.0`，并在精确极点采用与瓦片无关的 Split-Double `WGS84_B` 极点坐标，保证跨经度列与跨 LOD 边界零孔洞汇聚。
  - 在 `UnifiedTerrainRenderer.encode` 中仅当 `style.curvature > 0` 且 `(polarMask & 1/2)` 非零时以零状态切换追加提交极冠索引子区间（2D / 2.5D 零额外 Draw Call）。
- 修改 `src/packages/scene/src/unified-planar-cover.ts`：在 `candidateCurved` 中将北/南边界瓦片的弯曲包围盒纬度扩展至 `±π/2`，确保相机直视或拉近 `±90°` 时极冠瓦片不被视锥剔除。
- 修改 `src/packages/scene/src/unified-raster.ts`：Web Mercator 瓦片启用 `extendPoles: true`；3D 弯曲视角靠近极区时路由至 `unifiedCover` 覆盖全部 360° 经度扇区，避免 9 点屏幕反投影漏掉象限；修复 `updateTerrain`/`focusReady` 在 `-90°` 时 `Math.floor(latY)` 未钳制至 `ny - 1` 的越界问题。
- 修改 `src/packages/scene/src/unified-terrain.ts`：为极边界 Web Mercator 瓦片采样单一规范极点高程（`sampleElevation(0, ±90)`），同时透传至 GPU（含原地 DEM 增量更新同步 `paramsBuffer`）与 CPU `dual-grid` 两条路径。
- 更新 `tests/scene/unified-terrain-gpu.test.ts` 与 `tests/scene/unified-raster.test.ts`，新增 GPU 极冠拓扑/精度/零平面开销/极点水密汇聚及 360° 双极覆盖单测。

### 阶段 3：工作台在线/离线图层显隐切换（已完成）

- 修改 `src/workbench-imagery.ts`：
  - 在 `reveal(next)` 中，在线 Web Mercator 影像已能独立覆盖 `±85.051° → ±90°` 双极冠，因此关闭 `EARTH_LAYER` 的 `raster-polar-only` 并将 `EARTH_LAYER` 设为 `visibility: 'none'`（保留其 `UnifiedRaster` 根缓存驻留 VRAM），彻底消除 `NaturalEarthII` 在南北极叠加的异色圆盘。
  - 在 `cancel(release)` 中同步恢复 `EARTH_LAYER` 为 `visibility: 'visible'`，确保用户手动切换离线、断网事件或在线超时回退时，本地 32 块 `NaturalEarthII` 底图可在下一帧零延迟恢复显示。
  - 保留引擎底层 `raster-polar-only` 能力以兼容显式调用方，不做破坏性删除。
- 更新 `tests/app/workbench-imagery.test.ts` 与 `tests/browser/workbench-imagery.html`：验证在线态下 `EARTH_LAYER` 在 `2d`/`25d`/`3d` 三种模式下 `visibleTiles === 0`，同时在线 Web Mercator 单层在南北极 `±83° ~ ±90°` 全部 48 个采样点及直视 `±90° (Z4)` 下均保持 `depth > 0`，离线切换立即恢复 32 块 `NaturalEarthII`。

## 6. 修复验证与回归

- **阶段 1 验证（已通过）**：
  - `npx vitest run tests/core/dual-grid.test.ts`：25/25 全部通过（含 `z = 0` 双极冠、北极/南极精确收束 `(0, 0, ±(WGS84_B + h))`、UV 严格钳制 `0`/`1`、2D/2.5D 平面零面积、内陆瓦片零额外开销、相邻瓦片共经线位级一致及非法极点高程拒绝）。
  - `npx tsc --noEmit`：0 错误。
  - `npm run check:deps`：405 个 `.ts` 文件，0 分层违例。
  - `git diff --check`：通过。
- **阶段 2 验证（已通过）**：
  - `npx vitest run tests/scene/unified-terrain-gpu.test.ts tests/scene/unified-raster.test.ts`：55/55 全部通过（含 GPU 静态极冠子索引拼接、WGSL 保留字与模块化组装校验、南北极顶点与 `buildDualGrid` 一致性及位级汇聚、2.5D 零额外极冠绘制开销、`unifiedCover` 及非地形 `UnifiedRaster` 360° 双极无漏象限覆盖、缓冲区零泄漏）。
  - `npx tsc --noEmit`：0 错误。
  - `npm run check:deps`：405 个 `.ts` 文件，0 分层违例。
  - `git diff --check`：通过。
- **阶段 3 验证（已通过）**：
  - `npx vitest run tests/app/workbench-imagery.test.ts`：3/3 全部通过（验证预热期保持本地底图可见、在线就绪后原子隐藏 `EARTH_LAYER` 且不启用 `raster-polar-only`、断网/超时/手动切换离线立即恢复 `EARTH_LAYER` 可见）。
  - `npx tsc --noEmit`：0 错误。
  - `npm run check:deps`：405 个 `.ts` 文件，0 分层违例。
  - `git diff --check`：通过。
- 全量测试、构建、体积检查及实时 WebGPU 浏览器南北极与模式切换验收（待全阶段完成后填入）

## 7. 结论与后续状态

- 当前处于分步提交阶段 1，待完成阶段 2、阶段 3 及端到端真实 WebGPU 渲染验证后方可标记为“已修复并验证”。
