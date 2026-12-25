# `/?classic` 视图模式 `'globe'` / `'3d'` 失配与 `Globe3D` 状态栏缺失

## 1. 问题概述

- **问题标题**：经典模式（`/?classic`）初次加载时顶栏 `2D / 2.5D / 3D` 均未高亮，点击 `3D` 会无故销毁并重建 `Globe3D`；从 `2D`/`2.5D` 切回 `3D` 后 `selectHomeImagery()` 的 `globe` 参数误传 `false`；同时 `Globe3D` 模式下状态栏的鼠标经纬度、可见瓦片数与缓存占用始终显示 `—`。
- **发现日期**：2026-12-25
- **当前状态**：已修复并验证通过
- **影响模块**：
  - [src/components/toolbar/ViewModeSwitch.tsx](../../src/components/toolbar/ViewModeSwitch.tsx)
  - [src/App.tsx](../../src/App.tsx)
  - [src/UnifiedWorkbench.tsx](../../src/UnifiedWorkbench.tsx)
  - [src/packages/preset-3d/src/globe-types.ts](../../src/packages/preset-3d/src/globe-types.ts)
  - [src/packages/preset-3d/src/globe-3d.ts](../../src/packages/preset-3d/src/globe-3d.ts)
- **预期行为**：
  1. `/?classic` 初始进入 3D 球体视图时，顶栏 `3D` 按钮应呈激活态（`aria-pressed="true"`），再次点击 `3D` 不触发重复销毁与重建。
  2. 在 `3D → 2D → 3D` / `3D → 2.5D → 3D` 切换后，回到 3D 时仍正确按球体模式调用 `selectHomeImagery(true, ...)`。
  3. `Globe3D` 渲染期间，底部状态栏实时显示鼠标指向的球面经纬度（或“天空”）、当前渲染瓦片数及已就绪纹理显存占用（MB）。
- **实际行为**：
  1. 初始加载后 `2D`/`2.5D`/`3D` 三个按钮的 `aria-pressed` 全部为 `false`。
  2. 点击已处于 3D 模式的 `3D` 按钮，弹出全屏初始化遮罩并完整销毁重建 `Globe3D`。
  3. 切回 `3D` 后 `viewMode` 变为 `'3d'`，`viewMode === 'globe'` 恒为 `false`。
  4. `Globe3D` 状态栏中坐标、瓦片数、内存三项永远保持 `'—'`。

## 2. 复现环境与前置条件

- **修复前提交**：`2d07e0c`
- **启动命令**：`npm run dev`（`http://localhost:3011`）
- **访问入口**：`http://localhost:3011/?classic`
- **运行环境**：Windows 11，Chromium WebGPU

## 3. 复现步骤与证据

1. 打开 `http://localhost:3011/?classic`，等待地球加载完成。
2. 检查顶栏三个视图按钮：`2D`、`2.5D`、`3D` 的 `aria-pressed` 均为 `"false"`，无高亮。
3. 点击 `3D` 按钮，页面立刻重新出现加载遮罩并重建 `Globe3D`。
4. 移动鼠标至地球表面，查看底部状态栏：坐标、瓦片数（`⬡`）、显存（`MB`）均保持 `—`。

## 4. 定位过程与根因

1. `App.tsx` 使用历史值 `React.useState<MapViewMode>('globe')` 初始化状态，而 `ViewModeSwitch.tsx` 的按钮数组仅为 `MODE_ORDER = ['2d', '2.5d', '3d']` 并直接按 `mode === m` 比较，导致 `'globe'` 与三个按钮全不匹配。
2. 当用户点击 `3D` 按钮后，`handleViewModeChange('3d')` 因 `'3d' !== 'globe'` 触发完整重置与重建；此后 `viewMode` 变为 `'3d'`，使 `selectHomeImagery(viewMode === 'globe', ...)` 永远传入 `false`。
3. `UnifiedWorkbench.tsx` 的 `selectMode` 亦以 `next === '3d'` 判定，若收到 `'globe'` 会错误落入 `'2d'`。
4. `App.tsx` 中 `bootGlobe()` 未监听画布 `mousemove`/`mouseleave` 调用 `globe.screenToCartographic()`，且 `onRender` 未读取 `globe.renderer.tilesRendered` 与瓦片纹理显存占用。

## 5. 修复过程

1. 在 [ViewModeSwitch.tsx](../../src/components/toolbar/ViewModeSwitch.tsx) 新增 `CanonicalViewMode`、`normalizeViewMode()` 与 `isGlobeViewMode()`，兼容历史别名 `'globe'` 到 `'3d'` 的归一化；按钮按归一化结果计算 `aria-pressed`，点击已激活按钮不触发多余 `onModeChange`。
2. 在 [App.tsx](../../src/App.tsx) 将初始模式改为 `'3d'`，`handleViewModeChange` 按归一化值判重，`selectHomeImagery` 改用 `isGlobeViewMode(viewMode)`；并在 `bootGlobe()` 中接入画布 `mousemove`/`mouseleave`（经 `globe.screenToCartographic()` 输出经纬度或“天空”）与 `onRender` 实时刷新 `tilesRendered` 和 `tileCacheBytes`。
3. 在 [globe-types.ts](../../src/packages/preset-3d/src/globe-types.ts) 与 [globe-3d.ts](../../src/packages/preset-3d/src/globe-3d.ts) 的 `GlobeRendererStats` 中新增 `tileCacheBytes`，按已就绪 `TextureHandle` 的 `width × height × 4` 计算实际 RGBA8 纹理显存占用。
4. 在 [UnifiedWorkbench.tsx](../../src/UnifiedWorkbench.tsx) 的 `selectMode` 中改用 `normalizeViewMode(next)`。
5. 新增单元测试 [tests/app/view-mode-switch.test.ts](../../tests/app/view-mode-switch.test.ts)。

## 6. 修复验证与回归

- **单元测试**：`npx vitest run tests/app/view-mode-switch.test.ts tests/preset-3d/app-imagery.test.ts` — 2 文件 23 项全部通过。
- **静态检查与依赖边界**：`npx tsc --noEmit`、`npm run check:deps`（406 文件 0 违规）、`git diff --check` 全部通过。
- **Chromium WebGPU 实机验证（`http://localhost:3011/?classic`）**：
  1. 初始加载完成后，`2D / 2.5D / 3D` 的 `aria-pressed` 为 `false / false / true`（`3D` 高亮）。
  2. 再次点击已激活的 `3D` 按钮，未出现初始化遮罩，画布未卸载/重建。
  3. 鼠标移至球面中心显示 `📍 116.3403, 39.9445│...│⬡ 17│...│5.3 MB`；移至左上角太空区域切换为 `📍 天空`，瓦片数与显存占用均实时非 `—`。
  4. 执行 `3D → 2D → 3D` 往返切换后，按钮高亮、`Globe3D` 底图加载与状态栏均正常，控制台 / 页面 / WebGPU / HTTP 4xx-5xx 错误数为 `0`。

## 7. 结论与后续状态

- 经典模式顶栏按钮同步、重复点击防重建、`selectHomeImagery` 3D 模式判定以及 `Globe3D` 状态栏经纬度/瓦片数/纹理缓存占用均已修复并完成实机回归验证。
