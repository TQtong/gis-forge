# 工作台 2.5D 相机钻入地形地下

## 1. 问题概述

- **触发时间与提交基线**：2026-12-24，基线提交 `f1585b3`（`fix(scene): keep loaded 2D imagery sharp while edge tiles stream`）。
- **用户反馈与现象**：默认工作台（`UnifiedWorkbench` / `MapFull`）在 2.5D 地形场景中观察山地并调整视角时，相机穿过地形表面钻入地下，画面上方出现带 Bing Maps Aerial 影像的地形背面，下方为深海蓝清屏背景（`rgb(8, 20, 33)`）。
- **预期行为**：无论用户以何种俯仰角（最高 85°）、方位角、缩放级别或在陡峭山地 / 夸大高程下平移、缩放、旋转或切换投影，相机眼点及整个近裁剪面都必须严格保持在实际绘制地表与加载 DEM 之上，禁止钻入地形内部或用近裁剪面切穿山体；退出山脊后保留用户目标俯仰角。

## 2. 环境与前置条件

- 入口为默认统一工作台 [UnifiedWorkbench.tsx](../../src/UnifiedWorkbench.tsx)，使用 [MapFull](../../src/packages/preset-full/src/map-full.ts) 配合 `ugis-terrain` 量化网格高程源（`terrain-exaggeration: 1.8`）与 `Bing Maps Aerial` 在线影像。
- 区别于经典 `?classic` 模式下的 [Map25D](../../src/packages/preset-25d/src/map-25d.ts)（已通过 `constrainCameraToTerrain` 约束眼点与近平面高度），默认工作台的 `MapFull` 覆写了相机与渲染管线，使用 [WorldCamera](../../src/packages/view-morph/src/world-camera.ts)、[UnifiedView](../../src/packages/view-morph/src/unified-view.ts) 与 [UnifiedFrame](../../src/packages/gpu/src/l2/unified-frame.ts)。

## 3. 复现路径与证据

- **用户截图证据**：画面右下角为 `UnifiedWorkbench` 独有的 `Bing Maps Aerial` 单胶囊署名条，背景为 `UnifiedFrame` 固定清屏色 `[0.031, 0.078, 0.13, 1]`（`rgb(8, 20, 33)`），画面上半部可见由下往上看穿的拉伸山地背面（`unifiedPipeline` 配置 `cullMode: 'none'`）。
- **最小复现条件**：
  1. 在 `MapFull` 的 `25d` 模式下定位至高差明显的山区谷地（如华山或北京延庆/门头沟山地，zoom 13–17，开启 `terrain-exaggeration: 1.8`）。
  2. 以默认 `pitch = 45°` 面向山坡下方，或使用鼠标中键拖拽增大 `pitch` 至 60°–85°。
  3. 只要相机眼点后方山坡高程 $H_{\text{eye}} > H_{\text{target}} + \text{range}\cos(\text{pitch})$，相机眼点与近裁剪面便直接落入地形网格下方。

## 4. 根因分析

1. **主因：`MapFull` / `WorldCamera` / `UnifiedView` 完全缺失地形碰撞避让约束**
   - [map-full.ts](../../src/packages/preset-full/src/map-full.ts) 的 `synchronize()` 仅在焦点中心采样一次高程：`target = terrain?.sampleElevation(center[0], center[1], 'surface') ?? 0`，并通过 `WorldCamera.snapshot(w, h, targetElevation * v[5])` 将焦点移至局部 ENU 原点（`UnifiedDraw` 中 `local.z -= frame.sun.w`）。
   - [unified-view.ts](../../src/packages/view-morph/src/unified-view.ts) 的 `update()` 将眼点固定置于 `eye = -range * forward = (-sinB * sinP * range, -cosB * sinP * range, +cosP * range)`，绝对高度仅为 `targetElevation + range * cos(pitch)`，从未检查眼点及近裁剪面覆盖区域内的真实地形高程。
   - 在 `terrain-exaggeration: 1.8` 下，即便默认 `45°` 俯仰，后方真实坡度超过 $\arctan(\tan 45^\circ / 1.8) \approx 29^\circ$ 即可穿入山体；中键将 `pitch` 拖至 `85°` 时，`range * cos(85°) ≈ 0.087 * range`，几乎任何后方山丘都会让相机深入地下数百米。
   - 同时 `MapFull.getPitch()` 与 `MapFull.camera.getPitch()` 直接返回未约束的 `this._pitch`，无法将地形约束后的真实俯仰同步给状态栏与中键拖拽增量计算。
2. **次因一：已绘制地表网格与异步 DEM 源之间存在代差及空值回落**
   - [unified-terrain.ts](../../src/packages/scene/src/unified-terrain.ts) 通过 Worker 异步构建 GPU 地形网格（`this.live`），上传后未保留可供 CPU 查询的渲染面高程。
   - 当平移或变焦过程中 `terrain.sampleElevation(center, 'surface')` 暂时返回 `null` 时，`synchronize()` 会将 `targetElevation` 瞬间回落为 `0`，而屏幕仍绘制着数千米高的旧网格，导致相机瞬间相对地形骤降到地下；此外在 80 ms 合并或 Worker 重建期间，新旧网格与 DEM 源高度可能不一致，仅查源高程仍可能穿入当前正在绘制的旧网格。
3. **次因二：近裁剪面切穿地形与自定义 `options.elevation` 路径未受保护**
   - 仅检查眼点单点高程不足以防止近裁剪面（`near = range / 1000`，底部下探 `near * (cosP + tan(FOV/2) * sinP)` 且横向张开 `near * aspect * tan(FOV/2)`）在陡坡处切入三角形内部暴露地下空洞。
   - 当通过 `MapFullOptions.elevation` 提供同步高程且未挂载 `cesium-terrain` 图层时，`UnifiedDraw` 未做 `targetElevation` 偏移（`a[51] = 0`），相机同样没有针对该地表做碰撞约束。

## 5. 修复方案与实施过程

按架构分层拆分为可独立验证的小步提交，保持 `UnifiedView`、`WorldCamera`、`MapFull` 与 `UnifiedTerrain` 完整贯通：

1. **L4 场景层（`scene`）**：在 [unified-terrain.ts](../../src/packages/scene/src/unified-terrain.ts) 中于边界对齐（`alignBoundary`）后、Transferable 移交前保留每块已发布 `SurfacePatch` 的紧凑 `(segments + 1)²` 高程网格并建立按级索引，提供与 `buildDualGrid` 对角线划分（NW-SW-SE / NW-SE-NE）及地理瓦片墨卡托插值完全一致的 `sampleElevation(lon, lat)`，经 [unified-raster.ts](../../src/packages/scene/src/unified-raster.ts) 与 [unified-layer.ts](../../src/packages/scene/src/unified-layer.ts) 暴露为 `querySurfaceElevation(lon, lat)`。
2. **L4 视图相机层（`view-morph`）**：在 [unified-view.ts](../../src/packages/view-morph/src/unified-view.ts) 中新增可选地形碰撞约束 `UnifiedTerrainConstraint` 与约束后实际俯仰 `view.pitch`；对所有透视帧（`perspective > 0`，兼容 2.5D、过渡态与 3D 球面）沿眼点周围安全邻域及近裁剪面四角/上下边中点做零分配采样，固定焦点与水平眼点位置垂直抬升眼点（单调收敛至多 3 轮，无水平振荡），同步更新 `effectivePitch`、`range`、`resolution`、`near`、`far`、`vp`，并在 [world-camera.ts](../../src/packages/view-morph/src/world-camera.ts) 中使 `CameraState` 的 `pitch`、`viewMatrix`、`projectionMatrix`、`vpMatrix`、`inverseVPMatrix`、`position`、`altitude` 完全自洽，同时保持 `values[4]` 为未约束用户目标。
3. **L6 预设层（`preset-full`）**：在 [map-full.ts](../../src/packages/preset-full/src/map-full.ts) 中融合已绘制地形网格与当前 DEM 源：焦点高程优先取已绘制网格、缺失时回退 DEM 源并在瓦片在途时保持上一有效值避免瞬降到 `0`；碰撞采样取“已绘制网格与实时 DEM 源”的最大值（无 DEM 图层时支持 `options.elevation`）；将约束同步接入 `WorldCamera.snapshot()`，并使 `MapFull.getPitch()` 与 `MapFull.camera.getPitch()` 返回约束后的实际俯仰（中键拖拽无死区回卷，退出山脊后自动恢复目标俯仰）。

### 实施记录

- **步骤 1（`a0d2a27`，场景层已绘制地形表面查询）**：在 [unified-terrain.ts](../../src/packages/scene/src/unified-terrain.ts) 的 `SurfacePatch` 上保留 `alignBoundary` 后、Transferable 移交前的紧凑 `(segments + 1)²` 夸张高程网格并建立按级索引，新增与 `buildDualGrid` 对角线及地理墨卡托行插值一致的 `sampleElevation(lon, lat)`；经 [unified-raster.ts](../../src/packages/scene/src/unified-raster.ts) 与 [unified-layer.ts](../../src/packages/scene/src/unified-layer.ts) 暴露为 `querySurfaceElevation(lon, lat)`，在 [unified-raster.test.ts](../../tests/scene/unified-raster.test.ts) 补充双对角线、跨日期线、粗细边对齐与流式空源保持测试。
- **步骤 2（`9091cb1`，视图相机层地形碰撞约束）**：在 [unified-view.ts](../../src/packages/view-morph/src/unified-view.ts) 中新增 `UnifiedTerrainConstraint` 与 `view.pitch`；对所有透视帧沿相机对齐 3×3 安全邻域及近裁剪面上下边（含四角与中点）做零分配采样，在平面（2.5D）、过渡（morph）与 WGS84 椭球（3D）分支上分别精确计算最小安全高度并执行至多 3 轮单调垂直抬升（不移动眼点水平位置，避免振荡），同步更新 `pitch`、`range`、`resolution`、`near`、`far` 与 `vp`；在 [world-camera.ts](../../src/packages/view-morph/src/world-camera.ts) 中将约束透传至 `snapshot()` 并令 `CameraState.pitch`、矩阵及解析逆矩阵完全自洽，同时保持 `values[4]` 为用户目标俯仰；在 [world-camera.test.ts](../../tests/view-morph/world-camera.test.ts) 补充高原、陡脊、深谷、负高程盆地、跨日期线、未偏移烘焙高程、3D 日落与山地、过渡态及非法约束共 14 项回归用例。
- **步骤 3（`23bff47`，预设层 `MapFull` 接入与端到端回归）**：在 [map-full.ts](../../src/packages/preset-full/src/map-full.ts) 中实现零分配 `terrainConstraint` 与 `terrainBounds`，`synchronize()` 优先以已绘制地形网格（跳过隐藏、零透明、极盖或预加载图层）锚定焦点高程，其次回退实时 DEM 源，流式瓦片在途（`pendingAt`）时保留上一有效值 `lastTargetElevation` 避免瞬降到 `0`；碰撞采样取“已绘制网格与实时 DEM 源”的保守最大值（无 DEM 图层时兼容 `options.elevation * terrainScale` 且 `targetShift = 0`），接入 `WorldCamera.snapshot()`，并使 `MapFull.getPitch()` 与 `MapFull.camera.getPitch()` 返回约束后的实际俯仰（避免中键拖拽回卷死区并在退出山脊后自动恢复用户目标俯仰）；在 [terrain-camera.test.ts](../../tests/preset-full/terrain-camera.test.ts) 补充 5 项 `MapFull` 端到端回归用例。

## 6. 验证与回归

- **阶段 1（`a0d2a27`）**：`npx tsc --noEmit` 通过；`npm run check:deps`（403 文件）无违规；Node v22.23.2 下 `npm test -- tests/scene/unified-raster.test.ts` 28/28 通过。
- **阶段 2（`9091cb1`）**：`npx tsc --noEmit` 通过；`npm run check:deps`（403 文件）无违规；Node v22.23.2 下 `npm test -- tests/view-morph/` 4 个文件共 82/82 通过。
- **阶段 3（`23bff47`）**：`npx tsc --noEmit` 通过；`npm run check:deps`（403 文件）无违规；Node v22.23.2 下 `npm test -- tests/preset-full/terrain-camera.test.ts tests/preset-25d/ tests/app/workbench-imagery.test.ts` 7 个文件共 36/36 通过。
- **全量回归与构建**（Node v22.23.2）：
  - `npx tsc --noEmit`：0 错误。
  - `npm run check:deps`：403 个 `.ts` 文件，0 违规。
  - `npm test -- --maxWorkers=2`：**129/129 测试文件、1340/1340 用例全部通过**。
  - `npm run build`：`tsc && vite build` 成功（1998 模块，8.01 s）。
  - `npm run check:bundle`：通过（总 JS gzip 450.2 KiB，总 CSS gzip 7.8 KiB）。
- **真机 WebGPU 浏览器验证**（本地 Vite 服务 `http://localhost:3011`，真实 WebGPU + 真实 `ugis-terrain` 量化网格 + `Bing Maps Aerial` 影像）：
  - 自动化页面 [unified-terrain.html](../../tests/browser/unified-terrain.html)：返回 `{"ok":true,"altitude":2313.2365441188376,"patches":56,"globeDepth":0.0009845916647464037,"cachedTiles":47,"cacheBytes":3884926,"loadingCount":0,"scheduledTiles":33,"providerReady":true,"surfaceOnly":true}`，0 控制台/WebGPU 错误。
  - 默认工作台 `UnifiedWorkbench`（`2.5D` 模式，华山山顶 `110.08, 34.485`、华山北麓低谷 `110.08, 34.515` 与峡谷陡坡 `110.08, 34.50`）：
    - 在北麓低谷将方位角旋转至 `B0.0°`（相机眼点移至后方华山峭壁正上方）时，俯仰角即时由 `85.0°` 自动抬升钳制至 `63.3°`；持续中键向下强拖 520 px 仍稳定钳制于 `P73.6°`（`Z15.00`）、`P70.6°`（`Z14.65`），深入峡谷陡坡（`34.50`）后稳定钳制于 `P59.0°`（`Z14.65`）。
    - 在钳制状态下向上轻拖中键 40 px，俯仰角立即回降 12.0°（`73.6° → 61.6°`、`70.6° → 58.6°`），无回卷死区。
    - 旋转至面向峡谷/峭壁（`B180.0°`、`Z14.65`）或山顶外望时正常允许 `P85.0°`，所有视角画面均保持在地形表面之上，无地形背面翻转、无地下蓝黑空洞，0 控制台/WebGPU 错误。

## 7. 结论与遗留限制

- **结论**：已从 `UnifiedTerrain`（L4 已绘制地形表面精确三角查询）→ `UnifiedView` / `WorldCamera`（L4 透视眼点及近裁剪面碰撞避让与自洽矩阵/逆矩阵）→ `MapFull`（L6 融合已绘制网格与实时 DEM 源、流式焦点高程保持与约束后俯仰同步）完整贯通修复，经全量 1340 项单元测试与真实 WebGPU 华山山地浏览器验证确认解决。
- **尚存边界说明**：
  - 若高程源在某区域自身尚未返回任何 DEM 瓦片且历史上也无已绘制地形网格，相机按海平面（`0 m`）约束，待首批 DEM 瓦片到达后在下一渲染帧自动抬升至地表之上。
  - 若本地默认 Node 为 v20.x（缺少 `Promise.withResolvers`），执行 `tests/scene/unified-raster.test.ts` 需使用仓库已验证的 Node 22+ 运行环境。
