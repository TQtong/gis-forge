# 3D 模式在线 Web Mercator 影像在南北极出现 Natural Earth II 异色圆盘拼接痕迹

## 1. 问题概述

- **问题标题**：3D 模式开启在线 Web Mercator 影像（如 Bing Maps Aerial / Esri World Imagery）时，北极（`> 85.0511°N`）与南极（`< -85.0511°S`）出现与周围影像色差剧烈的圆形补丁（亮蓝灰北极圆盘、灰青色南极圆盘）
- **发现日期**：2026-12-25
- **当前状态**：已修复并验证
- **影响模块**：
  - `src/packages/core/src/algorithm/dual-grid.ts`
  - `src/packages/scene/src/polar-cap-harmonics.ts`
  - `src/packages/scene/src/unified-draw.ts`
  - `src/packages/scene/src/unified-terrain-gpu.ts`
  - `src/packages/scene/src/unified-planar-cover.ts`
  - `src/packages/scene/src/unified-raster.ts`
  - `src/packages/scene/src/unified-terrain.ts`
  - `src/workbench-imagery.ts`
- **原始反馈**：用户反馈“为什么极点渲染是这样，你看看cesium，是没有的”，并附北极视图截图（`media_1798165154489_cc6e24c2.jpg`）。
- **预期行为**：在 3D 球体模式下使用 Web Mercator 在线底图（如 Bing Maps Aerial、Esri World Imagery、OSM）时，北极与南极 `±85.0511° → ±90°` 极冠区域与 CesiumJS 一致，由当前在线底图自身在精确 WGS84 椭球面上平滑无缝闭合，无色差圆盘、无放射状星芒条纹、无边界暗线、无极点空洞、无 2D/2.5D 畸变；切换离线或在线加载失败时仍立即回退至本地 `NaturalEarthII` 地理底图。
- **实际行为**：在深海蓝色的 Bing Maps Aerial 北冰洋中央出现一块边缘锐利的亮蓝灰色圆形 `NaturalEarthII` 海底地形圆盘；在白色 Bing Maps Aerial 南极洲冰盖中央同样出现一块暗灰青色圆形 `NaturalEarthII` 补丁。

## 2. 复现环境与前置条件

- **修复前基线提交**：`47ead5c`（`master` 分支）
- **启动命令**：`npm run dev`（访问 `http://localhost:3011/`）
- **硬件与环境**：Windows 11、Chromium WebGPU、在线 Web Mercator 卫星影像 + 默认启用 `terrain-3d` GPU 顶点位移地形
- **相机与场景条件**：
  - 模式：`3d`
  - 视角：拖拽球体使北极（`lat ≈ 90°N`）或南极（`lat ≈ -90°S`）位于视口中央，`zoom ≈ 2.25 ~ 5`
  - 图层：`AERIAL_LAYER`（在线 Web Mercator 底图，上限 `±85.05112878°`）+ `EARTH_LAYER`（`NaturalEarthII`，EPSG:4326）

## 3. 复现步骤与证据

1. 启动开发服务 `npm run dev` 并打开 `http://localhost:3011/`。
2. 等待右下角来源切换为在线 Web Mercator 影像（如 `Bing Maps Aerial`）。
3. 在 `3D` 模式下向上或向下连续拖拽球体，使北极点（`lat ≈ 90°N`）或南极点（`lat ≈ -90°S`）进入屏幕中心。
4. **修复前实际现象**：
   - 北极：`> 85.0511°N` 区域渲染出一个边界极其锋利的亮蓝灰色圆盘，内部带有 `NaturalEarthII` 的洋脊阴影纹理，与周围近乎深黑蓝色的北冰洋形成明显割裂（见用户截图 `media_1798165154489_cc6e24c2.jpg`）。
   - 南极：`< -85.0511°S` 区域渲染出一块灰青色圆盘，嵌入在纯白色南极冰盖正中（见先前验证截图 `final_step_67.png`）。

## 4. 定位过程与根因

1. **工作台极区叠加不同色彩体系底图（`src/workbench-imagery.ts` + `src/packages/scene/src/unified-draw.ts`）**：
   - `addLocalEarth` 加载本地 `EPSG:4326` 的 `NaturalEarthII` 作为 `EARTH_LAYER`；在线影像 `AERIAL_LAYER`（Web Mercator）通过 `beforeId: EARTH_LAYER` 插入其下方。
   - 在线影像就绪调用 `reveal(next)` 时设置了 `raster-polar-only: true`，使 `UnifiedDraw` 片元着色器按 `if (i.extra.w > 0.08665) { discard; }` 硬裁剪出两个 `NaturalEarthII` 圆形贴片盖在在线影像之上，形成严重色差圆盘。
2. **三条渲染链路缺少 Web Mercator 极冠几何**：
   - CPU `buildDualGrid` + `UnifiedDraw`、GPU 顶点位移地形 `UnifiedTerrainRenderer` 以及 `unifiedCover` / `UnifiedRaster.cover` 此前仅构建与覆盖到 `±85.0511°`，因此不能直接隐藏 `NaturalEarthII`。
3. **初次纯 UV 钳制延展在实机验证中暴露的次生视觉伪影（实机复现 `final_step_51.png`）**：
   - 仅将 `v = 0 / 1` 边界像素径向拉伸至 `±90°` 时，卫星瓦片沿 `85.0511°N` 的洋底明暗起伏会被拉成收敛于 `90°N` 的放射状“星芒/车辐条纹”；同时部分在线瓦片在 `v = 0` 最边缘 1 像素存在近黑 JPEG 切边压缩伪影，径向拉伸后在西侧 9 点方向形成一条黑线。
   - 因此需要进一步对 `±85.0511°` 360° 内缩边界像素带执行 2 阶圆谐波（Poisson 调和场）拟合，并在片元着色器中对极冠采样做平滑内缩 + 径向羽化过渡至 `C∞` 光滑谐波场，从根本上消除色差圆盘、星芒条纹与切边暗线。

## 5. 修复过程

### 阶段 1：核心 `buildDualGrid` 支持 Web Mercator 极冠延展（提交 `056d6cb`）

- 修改 `src/packages/core/src/algorithm/dual-grid.ts`：
  - 导出 `POLAR_CAP_RINGS = 8`，在 `±MAX_LATITUDE` 到 `±90°` 之间细分 8 个纬度环，将椭球弦高误差由单三角扇的 ~5.9 km 降至 ~93 m，保持光照、地平线曲率与 Reversed-Z 深度精度。
  - 在 `DualGridOptions` 中新增可选字段 `extendPoles`（默认 `false`）、`northPoleHeight`、`southPoleHeight`，对非有限极点高程抛出 `GeoForgeError(TILE_DECODE_FAILED)`。
  - 当 `!geographic && extendPoles` 时，对北边界瓦片（`y === 0`）前置 8 环北极冠、南边界瓦片（`y === numY(z) - 1`）后置 8 环南极冠（`z = 0` 双极冠）。2D / 2.5D 平面分支极冠三角形面积严格为 0；3D WGS84 椭球分支在 `±90°` 处严格收束至 `(0, 0, ±(WGS84_B + poleH))` 零缝汇聚。
- 更新 `tests/core/dual-grid.test.ts` 新增 25 条极冠与回归单测。

### 阶段 2：GPU 顶点位移地形、统一视锥覆盖与栅格调度接入（提交 `b0255f7`）

- 修改 `src/packages/scene/src/unified-terrain-gpu.ts`：
  - 在共享静态索引网格 `buildTerrainGridBuffers(segments)` 末尾追加北极冠（`skirtCode = 5`）与南极冠（`skirtCode = 6`）各 `POLAR_CAP_RINGS = 8` 环顶点及独立索引子区间（`northCapFirstIndex/Count`、`southCapFirstIndex/Count`），第 1 环直接复用地表边界行索引确保 `±85.0511°` 位级水密；常规内陆瓦片 `indexCount` 不变。
  - 零扩展复用 `PatchParams` 128 字节 ABI：`out[31]` 存 `polarMask`（bit 0 北、bit 1 南），`out[21]` 存 `poleElevation`。
  - 在 `TERRAIN_GEOMETRY_MODULE` WGSL 与 CPU 镜像 `evaluateTerrainVertexCPU` 中支持 `skirtCode = 5/6` 极冠顶点评估、精确 WGS84 椭球过渡与跨瓦片无关的 Split-Double `WGS84_B` 极点汇聚。
  - `UnifiedTerrainRenderer.encode` 仅在 `style.curvature > 0` 且 `(polarMask & 1/2) !== 0` 时追加提交极冠索引子区间（2D / 2.5D 零额外 Draw Call）。
- 修改 `src/packages/scene/src/unified-planar-cover.ts`：扩展 `candidateCurved` 北/南边界瓦片弯曲包围盒至 `±π/2`。
- 修改 `src/packages/scene/src/unified-raster.ts`：Web Mercator 启用 `extendPoles: true`，3D 近极视角路由至 `unifiedCover` 覆盖全部 360° 扇区，修复 `-90°` 处 `Math.floor(latY)` 越界钳制。
- 修改 `src/packages/scene/src/unified-terrain.ts`：为极边界 Web Mercator 瓦片采样单一规范极点高程 `sampleElevation(0, ±90)` 并透传至 GPU（含原地更新）与 CPU 两条路径。
- 更新 `tests/scene/unified-terrain-gpu.test.ts` 与 `tests/scene/unified-raster.test.ts`。

### 阶段 3：工作台在线/离线图层显隐切换（提交 `f6be194`）

- 修改 `src/workbench-imagery.ts`：
  - `reveal(next)` 中关闭 `EARTH_LAYER` 的 `raster-polar-only` 并将 `EARTH_LAYER` 设为 `visibility: 'none'`（保留根瓦片缓存驻留 VRAM），彻底消除 `NaturalEarthII` 异色圆盘叠加。
  - `cancel(release)` 中同步恢复 `EARTH_LAYER` 为 `visibility: 'visible'`，确保离线切换、断网或超时回退下一帧零延迟恢复 32 块 `NaturalEarthII`。
- 更新 `tests/app/workbench-imagery.test.ts` 与 `tests/browser/workbench-imagery.html`。

### 阶段 4：2 阶圆谐波极冠场拟合与片元羽化融合（提交 `4aff326`、`3e8f056`）

- 新增 `src/packages/scene/src/polar-cap-harmonics.ts` 与 `tests/scene/polar-cap-harmonics.test.ts`：
  - 实现 `resolvePolarStripRect`（跳过最外 2 像素 JPEG 切边带，取内部 4 行像素）、`fitPolarHarmonics`（对 360° 根瓦片边界条带拟合带 Fejér 阻尼的 2 阶圆谐波 `H(X, Y) = c0 + a1·X + b1·Y + a2·(X² - Y²) + b2·(2XY)`，保证无 Gibbs 过冲并在 `±90°` 各经线收敛到同一 `c0`）以及 CPU 镜像 `evaluatePolarHarmonic`。
- 修改 `src/packages/scene/src/unified-draw.ts`、`src/packages/scene/src/unified-terrain-gpu.ts` 与 `src/packages/scene/src/unified-raster.ts`：
  - 在 `UnifiedDraw` 上传位图时增加 `GPUTextureUsage.COPY_SRC` 并暴露 `imageryTexture`；`UnifiedRaster.rebuild()` 完成后异步调用 L1 `GPUUploader.readbackTexture` 仅读取根层 4 条 4 行窄条带（全程零 Canvas 2D），拟合南北极 40 浮点谐波系数并触发重绘。
  - 在 `UnifiedDraw`（Frame Uniform 扩展 160 B）与 `UnifiedTerrainRenderer`（TerrainFrame Uniform 由 256 B 扩展至 416 B）顶点着色器输出连续极区切平面笛卡尔坐标 `polarDisk`，在片元着色器中于极冠前 `12.5%` 平滑内缩 `2.5` 纹素避开 1px 切边黑线，并在前 `35%` 使用 `smoothstep` 无缝羽化至 `C∞` 光滑 2 阶谐波场，彻底消除放射状星芒条纹、边界环和经线接缝。

## 6. 修复验证与回归

- **自动化单测与静态检查（全部通过）**：
  - `npm test -- --maxWorkers=2`：**132 个测试文件全部通过，1,385 条测试用例全部通过**（含 `tests/core/dual-grid.test.ts` 25/25、`tests/scene/polar-cap-harmonics.test.ts` 4/4、`tests/scene/unified-terrain-gpu.test.ts` 18/18、`tests/scene/unified-raster.test.ts` 38/38、`tests/app/workbench-imagery.test.ts` 3/3）。
  - `npx tsc --noEmit`：0 错误。
  - `npm run check:deps`：406 个 `.ts` 文件，0 分层违例。
  - `npm run build`：生产构建通过（1.88s）。
  - `npm run check:bundle`：TOTAL JS 468.4 KiB gzip，TOTAL CSS 7.8 KiB gzip。
  - `git diff --check`：通过。
- **实时 WebGPU 浏览器验证（Chromium WebGPU，`http://localhost:3011/`）**：
  - 说明：本地验证时 `/api/cesium/imagery` 因本机上游网络连接返回 `502 Bad Gateway`（`Cesium ion 影像暂不可用`），因此通过官方 `VITE_GLOBE_IMAGERY_URL` 接入公开 Web Mercator 卫星影像（`Esri World Imagery`）走完全一致的 `AERIAL_LAYER` 渲染管线完成实机验收。
  - **自动化极区帧缓冲深度测试**（`tests/browser/workbench-imagery.html`）：
    - 输出：`{"ok":true,"source":"Esri World Imagery","counters":{"visibleTiles":22,"level":3,"cacheBytes":36442668,"pendingTiles":0,"failedTiles":0,"terrainTiles":0,"hasTerrainImagery":false,"surfaceReady":true},"depths":48}`。
    - 实测 `EARTH_LAYER` 在线时 `2d` / `25d` / `3d` 均为 `visibleTiles === 0`，单层在线 Web Mercator 在南北极 `±83° ~ ±90°` 全部 48 个采样点及直视 `±90° (Z4)` 均有真实深度 `depth > 0`，离线切换立即恢复 32 块 `NaturalEarthII`，控制台与 WebGPU 校验错误均为 0。
  - **北极 3D 实机画面（`final_step_61.png`，`89.94°N`，`Z3.03`，`⬡ 62`）**：
    - 亮蓝灰色 `NaturalEarthII` 圆形补丁完全消失；初版出现的放射状星芒条纹与西侧 9 点方向暗线完全消失；北极深海平滑无缝融入格陵兰、斯瓦尔巴群岛与北冰洋周围卫星底图，0 控制台/WebGPU 错误。
  - **南极 3D 实机画面（`final_step_77.png`，`-88.60°S`，`Z3.01`，`⬡ 62`）**：
    - 灰青色圆形补丁完全消失；南极大陆冰盖呈现出完全均匀光滑的纯白色，无任何极点空洞、圆环边界或放射状条纹，0 控制台/WebGPU 错误。
  - **三模式切换回归（`3D → 2.5D → 2D → 3D`）**：
    - 三种模式间切换流畅无黑屏、无 2D/2.5D 几何畸变、共享 WebGPU 表面与缓存不重建，0 控制台/WebGPU 错误。

## 7. 结论与后续状态

- **结论**：本问题已通过核心双网格极冠几何 + GPU 顶点位移极冠索引 + 在线态隐藏 `NaturalEarthII` + 2 阶圆谐波极冠场片元羽化四阶段完整修复，并经全量单测、生产构建与 Chromium WebGPU 实机南北极及三模式切换验收通过。
- **相关提交**：`056d6cb`、`b0255f7`、`f6be194`、`4aff326`、`3e8f056` 及本次验证记录提交。
- **环境备注**：本地测试期间 `/api/cesium/imagery` 上游返回 502，待 Cesium ion 网络/代理恢复后，Bing Maps Aerial 将复用同一 Web Mercator 极冠与 2 阶谐波融合管线自动生效，无需额外改动。
