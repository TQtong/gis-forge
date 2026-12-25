# 3D / 2.5D 地形场景中圆点与搜索定位标记被山体裁切修复

## 1. 问题概述

- **问题标题**：在开启真实 quantized-mesh 地形的统一场景（`MapFull` 3D 与 2.5D 模式）中，通过搜索栏定位华山等陡峭山地时，蓝白圆形定位标记（`circle` 图层）被 1.8× 夸张山坡裁切约一半；且轻微平移离开标记中心点后，标记因未贴合地形高程且未参与 `targetElevation` 局部原点平移而沉入山体或浮空。
- **发现日期**：2026-12-25
- **当前状态**：已修复并验证通过
- **影响模块**：
  - [src/packages/scene/src/unified-draw.ts](../../src/packages/scene/src/unified-draw.ts)
  - [src/packages/scene/src/unified-layer.ts](../../src/packages/scene/src/unified-layer.ts)
  - [src/packages/preset-full/src/map-full.ts](../../src/packages/preset-full/src/map-full.ts)
- **预期行为**：
  1. 地形激活时，`circle` 图层（包括搜索定位标记）实时贴合当前渲染地形（优先 `renderedSurfaceElevation`，回退活动 DEM 源），并在飞行过程中随 quantized-mesh 瓦片流式细化自动更新高程。
  2. 贴地 `circle` 批次与地形网格共用同一 `targetElevation * perspective` 局部 ENU 原点偏移，平移或旋转到不同海拔区域时始终稳固贴合地表。
  3. 贴地屏幕朝向圆点在透视模式下具备与半径成比例的反向深度（Reversed-Z）斜坡偏移，在 1.8× 陡峭山坡上完整可见，同时仍可被前方独立山峰正确遮挡；非地形场景（如 `HarborScene`）行为保持完全不变。
- **实际行为**：
  1. `search-navigation.ts` 添加的二维 `[lon, lat]` 圆点高程恒为 `0`，且 `UnifiedDraw.encode()` 仅对 `relief` 网格写入 `a[51] = targetElevation * perspective`（矢量批次恒为 `0`），导致非中心位置高度错位，即使恰好在视口中心也缺乏流式 DEM 更新。
  2. `unified-draw.ts` 顶点着色器仅在 `marker` 或 `frame.screen.w > 0`（仅当 `cartographic-offset: true` 且分辨率 `> 24 m/px`）时施加 Reversed-Z 广告牌深度偏移；近景 `Z15`（约 `3 m/px`）偏移量为 `0`，屏幕朝向的 `±8 px` 圆盘上半部分直接穿入上坡山体而被深度测试裁掉约一半。

## 2. 复现环境与前置条件

- **修复前提交**：`72bf649`
- **访问入口**：`http://localhost:3012/`（在线 ArcGIS 影像 + 华山 quantized-mesh 1.8× 地形）
- **运行环境**：Windows 11，Chromium WebGPU

## 3. 复现步骤与证据

1. 打开 `http://localhost:3012/`（3D 或 2.5D 模式），在顶栏搜索框输入 `110.08, 34.485`（华山）并回车。
2. 相机 1.2 秒飞抵华山 `Z15` 后观察中心蓝白圆点：可见圆点被 1.8× 陡峭山体裁去约一半，轻微拖拽平移后圆点直接沉入或脱离山坡。

## 4. 定位过程与根因

1. [unified-terrain-gpu.ts](../../src/packages/scene/src/unified-terrain-gpu.ts) 与 [unified-draw.ts](../../src/packages/scene/src/unified-draw.ts) 的地形顶点均存储夸张后的绝对椭球高程 `hExag`，并在顶点着色器中统一减去 `targetElevation * perspective`。而 [unified-layer.ts](../../src/packages/scene/src/unified-layer.ts) 构建 `circle` 批次时未采样地形高程，且 `UnifiedDraw.encode()` 对非 `relief` 批次将 `a[51]` 置 `0`，两者局部垂直基准不一致。
2. [unified-draw.ts](../../src/packages/scene/src/unified-draw.ts) 顶点着色器第 146 行仅对 `marker` 或远景 `frame.screen.w > 0` 启用广告牌 Reversed-Z 偏移，未覆盖近景贴地 `circle` 在陡坡上的投影半径深度差。

## 5. 修复过程

1. 在 [map-full.ts](../../src/packages/preset-full/src/map-full.ts) 新增 `sampleTerrainElevation(lon, lat)`（优先读取已渲染地形网格高度，回退活动 DEM 源或自定义高程回调），并在 `_createLayerInstance()` 中为 `circle` 图层注入 `sampleTerrain`。
2. 在 [unified-layer.ts](../../src/packages/scene/src/unified-layer.ts) 新增纯函数 `clampCircleGeometry()`（支持 `Point` / `MultiPoint` / `GeometryCollection`，保留显式 `z` 作为离地偏移，不篡改供拾取的原始要素），在 `WorldBatch` 记录 `terrainClamped`，并在 `onUpdate()` 中通过 `syncTerrainClamp()` 监测流式 DEM 瓦片到达、精化及地形显隐变化（阈值 `0.25 m`，带 `rebuilding` 防重入）自动触发 `refresh()`。
3. 在 [unified-draw.ts](../../src/packages/scene/src/unified-draw.ts) 为 `UnifiedDraw.encode()` 增加 `terrainClamped` 参数：
   - 与 `relief` 共用 `a[51] = (relief || terrainClamped) ? (style.targetElevation ?? 0) * style.perspective : 0`。
   - 复用 `frame.north.w`（`a[35]`）负值区间传递 `-TERRAIN_CIRCLE_BIAS_SCALE`（`-3.5`，与 draped 线/面的正值 WGS84 卯酉圈半径完全不相交），在顶点着色器中对 `i.extra.z == 1.0 && frame.north.w < 0.0` 施加 `3.5 * frame.screen.y * i.extra.w * frame.east.w` 的 Reversed-Z 偏移；非地形场景保持 0 改动。
4. 在 [tests/preset-full/terrain-camera.test.ts](../../tests/preset-full/terrain-camera.test.ts) 新增单元测试，覆盖未加载 DEM、DEM 瓦片到达（2160 m）、精细渲染网格到达（2340 m）、`a[35]`/`a[51]` 统一缓冲写入以及关闭地形后的回退全流程。

## 6. 修复验证与回归

- 单元测试：`npx vitest run tests/preset-full/terrain-camera.test.ts tests/app/search-navigation.test.ts tests/layer-geojson/unified-geometry.test.ts` — 3 份测试文件 18/18 通过（完整覆盖未加载 DEM、2160 m DEM 瓦片到达、2340 m 渲染网格细化、`a[35]`/`a[51]` 统一缓冲写入以及隐藏地形后的回退）。
- 类型与分层检查：`npx tsc --noEmit` 0 错误；`npm run check:deps` 扫描 406 个 `.ts` 文件，0 分层违例；`git diff --check` 无异常。
- Chromium WebGPU 实机验证（`http://localhost:3012/` 在线 ArcGIS 影像 + 华山 1.8× quantized-mesh 地形）：
  1. 3D 华山（`110.08, 34.485`，`Z15.00`）：蓝白圆形定位标记完整无裁切；在 5 秒生命周期内水平拖拽平移约 `110 px` 后标记严格锚定在 `(110.0800, 34.4850)` 山坡表面，无沉地或浮空；5 秒后自动清除。
  2. 2.5D 华山（`Z15.00 P45.0° B150.0°` 及 `P9.0° B0.0°`）：陡峭山坡上圆点 100% 完整可见；从南峰后方正北低视角（`P45.0° B0.0°`）眺望山谷时，前景更高山峰仍正确遮挡后方谷底标记（保留真实深度遮挡）。
  3. 控制台、页面异常、WebGPU 验证及 HTTP 均 0 错误。
- 回归测试（`http://localhost:3011/` Chromium WebGPU）：
  - `tests/browser/unified-scene.html`：**PASS**（`frames: 76, samples: 3, errors: []`）
  - `tests/browser/harbor-buttons.html`：**PASS**（`clicks: 6`，0 错误）
  - `tests/browser/planar-location.html`：**PASS**（2D 与 2.5D 绘制/查询/定位/五秒清理全通过，0 错误）

## 7. 结论与后续状态

- 3D/2.5D 地形场景圆点贴地、流式 DEM 自动刷新、`targetElevation` 对齐及斜坡 Reversed-Z 广告牌偏移已完整落地并验证通过，随本记录提交。
