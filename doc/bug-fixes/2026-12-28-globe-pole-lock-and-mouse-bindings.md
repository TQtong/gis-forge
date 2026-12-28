# Bug 修复记录：3D 地球南北极万向锁约束缺失与鼠标右键/中键功能重复

## 1. 问题概述

- **问题标题**：3D 地球交互默认缺少 CesiumJS 风格的南北极约束轴（`constrainedAxis = UNIT_Z`）导致地球可被任意跨极翻转旋转；同时鼠标右键按住拖拽与鼠标中键按住拖拽执行完全相同的倾斜/旋转逻辑，未与 CesiumJS 鼠标键位分工对齐。
- **发现日期**：2026-12-28
- **当前状态**：已修复（本地双提交完成）
- **影响模块**：
  - [src/packages/view-morph/src/unified-anchor.ts](../../src/packages/view-morph/src/unified-anchor.ts)
  - [src/packages/preset-full/src/map-full.ts](../../src/packages/preset-full/src/map-full.ts)
  - [src/packages/camera-3d/src/Camera3D.ts](../../src/packages/camera-3d/src/Camera3D.ts)
  - [src/packages/preset-3d/src/globe-interaction.ts](../../src/packages/preset-3d/src/globe-interaction.ts)
  - [src/packages/preset-2d/src/map-2d.ts](../../src/packages/preset-2d/src/map-2d.ts)
  - [src/packages/preset-25d/src/map-25d.ts](../../src/packages/preset-25d/src/map-25d.ts)
  - [src/studio/i18n.ts](../../src/studio/i18n.ts)
  - [src/studio/GuideModal.tsx](../../src/studio/GuideModal.tsx)
- **原始反馈**：用户反馈「有个问题，万向锁没设置，现在地球我可以任意旋转了，还有，右键和鼠标中键按住功能一样了，你看看cesium源码，是怎么对南北极和鼠标交互做设置的」。
- **CesiumJS 源码设计对照（`Camera.js` & `ScreenSpaceCameraController.js`）**：
  1. **南北极约束（`camera.constrainedAxis = Cartesian3.UNIT_Z`）**：
     - CesiumJS 默认将 `camera.constrainedAxis` 设为地球自转轴 `UNIT_Z`（`[0, 0, 1]`）。
     - `pan3D` 在存在 `constrainedAxis` 时严禁走无约束 trackball 任意轴旋转，而是分解为绕 `UNIT_Z` 的水平经度旋转（`rotateRight`）与沿经线的垂直纬度旋转（`rotateUp` → `rotateVertical`）。
     - `Camera.js` 的 `rotateVertical` 通过 `northParallel` / `southParallel`（`EPSILON2 = 1e-2 rad ≈ 0.573°`）和 `angleToAxis - EPSILON4` 钳制垂直角，使镜头可顺畅查看北极与南极，但不可翻越极点导致画面倒转、方位角突跳或任意翻滚；极点处水平旋转与远离极点的反向拖拽均正常工作。仅当调用方显式将 `constrainedAxis` 设为 `undefined`/`null` 时才允许无约束跨极旋转。
  2. **鼠标交互键位分工（`ScreenSpaceCameraController.js` 默认绑定）**：
     - **左键拖拽（`LEFT_DRAG`）**：平移/旋转地球（受 `constrainedAxis = UNIT_Z` 约束）。
     - **右键拖拽（`RIGHT_DRAG`）**：缩放（`zoomEventTypes = [RIGHT_DRAG, WHEEL, PINCH]`），按 `diff = endPosition.y - startPosition.y` 计算缩放量（向下拖放大、向上拖缩小），仅发生拖拽时阻止浏览器右键菜单，普通右键单击保留菜单。
     - **中键拖拽（`MIDDLE_DRAG`）与 `Ctrl + 左/右键拖拽`**：倾斜与绕点旋转（`tiltEventTypes = [MIDDLE_DRAG, PINCH, CTRL+LEFT_DRAG, CTRL+RIGHT_DRAG]`），俯仰角受上限与 nadir 保护约束，2D 正交模式禁止倾斜/旋转。
- **修复前实际行为**：
  1. `MapFull`（工作台 `#workbench` 正在运行）在 `UnifiedAnchorSolver.drag()` 中默认启用无约束三维 Rodrigues 跨极旋转（`solveGlobe` / `panGlobe`），拖拽经过南北极时会翻越极点并翻转 `bearing` 180°，使地球可被任意方向翻转旋转。
  2. `Globe3D` 的 `pan3D()` 在读取 `camera3D.getConstrainedAxis()` 之前无条件执行了无约束 trackball `camera3D.rotate()`，导致 `Camera3D` 默认的 `constrainedAxis = [0, 0, 1]` 极点钳制逻辑成为死代码；且南半球跨极分支误用 `startTheta + endTheta`（接近 `2π`）而非 `(π - startTheta) + (π - endTheta)`。
  3. `Map25D._install25DInteractions()` 与 `Globe3D` 的 `createGlobeMouseHandlers()` 均将 `button === 1`（中键）与 `button === 2`（右键）绑定到了完全相同的倾斜/旋转处理分支，右键拖拽无法缩放，缺少 `Ctrl + 左/右键拖拽` 倾斜支持。

## 2. 复现环境与前置条件

- **修复前提交**：`0f67a72`（`master`）
- **访问入口**：`http://localhost:3011/#workbench`（`MapFull` 3D/2.5D/2D）及 `Globe3D` 单测/集成路径
- **运行环境**：Windows 11，Node `v22.23.2`，Chromium WebGPU

## 3. 复现步骤与证据

1. 打开 `http://localhost:3011/#workbench`（默认 `MapFull` 3D 地球）。
2. 按住鼠标左键连续向下或向上拖动地球：地球会直接越过北极或南极，状态栏 `B`（方位角）突变为 `180°` 或任意角度，继续拖动可任意方向自由翻滚，无南北极万向锁保护。
3. 分别按住鼠标右键与鼠标中键拖动：两者均修改 `P`（俯仰角）与 `B`（方位角），`Z`（缩放级别）无变化，功能完全重复。
4. 在 `Globe3D` 路径执行 `pan3D` 连续向北/向南拖拽：因无条件 trackball 分支在 `getConstrainedAxis()` 之前直接 `return`，相机直接翻过南北极且累积 roll。

## 4. 定位过程与根因

1. **极区万向锁缺失（`MapFull` / `UnifiedAnchorSolver`）**：
   - 历史提交 `15671eb` 为实现跨极连续翻转，在 [unified-anchor.ts](../../src/packages/view-morph/src/unified-anchor.ts) 的 `drag()` 中对 `|lat| >= 75°` 默认切换到无约束 Rodrigues 球面旋转 `solveGlobe()` / `panGlobe()`，并在 [map-full.ts](../../src/packages/preset-full/src/map-full.ts) 将旋转后的 `bearing` 写回 `this._bearing`，违背 CesiumJS 默认 `constrainedAxis = UNIT_Z` 行为。
2. **极区约束旁路（`Globe3D` / `globe-interaction.ts`）**：
   - 历史提交 `a9e5514` 为解决 `pan3D` 斜视拖拽 11.75 px 锚点漂移，在 [globe-interaction.ts](../../src/packages/preset-3d/src/globe-interaction.ts) 第 288–299 行把 Cesium 无约束 trackball 旋转放在 `camera3D.getConstrainedAxis()` 检查之前，使默认 `UNIT_Z` 极点锁定失效；同时第 368 行南半球跨极公式未减去 `π` 导致角度错误，且 `Camera3D._rotateUp` 第 722 行存在每帧 `new Float64Array(3)` 临时分配。
3. **右键与中键重复绑定（`Map25D` & `Globe3D`）**：
   - 历史提交 `6e04ed1` 在 [map-25d.ts](../../src/packages/preset-25d/src/map-25d.ts) 与 [globe-interaction.ts](../../src/packages/preset-3d/src/globe-interaction.ts) 中直接把 `button === 2` 并入 `button === 1` 的倾斜/旋转分支，未遵循 CesiumJS `RIGHT_DRAG` 缩放、`MIDDLE_DRAG` / `CTRL+DRAG` 倾斜的分工约定。

## 5. 修复过程

### 第 1 步：恢复并完善 CesiumJS `constrainedAxis = UNIT_Z` 南北极万向锁约束

- **`MapFull` / `UnifiedAnchorSolver`**：
  - 在 [unified-anchor.ts](../../src/packages/view-morph/src/unified-anchor.ts) 导出 `MAX_CONSTRAINED_POLAR_LAT`（`90° - 1e-2 rad ≈ 89.427°`，与 CesiumJS `Camera.js` `EPSILON2 = 1e-2 rad` 一致），为 `UnifiedAnchorSolver.drag()` 新增 `constrainPolarAxis = true` 约束开关与零分配 `panPair` 暂存缓冲。
  - 默认 `constrainPolarAxis = true` 时：锁定 `bearing` 不随极区拖拽翻转，将纬度平滑钳制在 `[-MAX_CONSTRAINED_POLAR_LAT, +MAX_CONSTRAINED_POLAR_LAT]`，并在极区（`|lat| ≥ 80°`）检测并屏蔽 `solve()` 的经度 180° 跳变及与拖拽方向相反的弹回，统一回退到受约束 `pan()`；极点处水平绕极旋转与反向离开极点均可顺畅工作。显式传入 `constrainPolarAxis: false` 时保留自由 360° 跨极轨迹球旋转。
  - 在 [index.ts](../../src/packages/view-morph/src/index.ts) 再导出 `MAX_CONSTRAINED_POLAR_LAT`；在 [map-full.ts](../../src/packages/preset-full/src/map-full.ts) 增加 `MapFullOptions.constrainPolarAxis`（默认 `true`）及 `getConstrainPolarAxis()` / `setConstrainPolarAxis(enabled)` 运行时 API，并在 `_alignGround()` 中透传约束状态。
- **`Camera3D` / `Globe3D`**：
  - 修复 [Camera3D.ts](../../src/packages/camera-3d/src/Camera3D.ts) `_rotateUp` 极点检测热路径中的 `new Float64Array(3)` 临时分配（改为 `v3Length(_position) <= EPSILON2`）。
  - 在 [globe-interaction.ts](../../src/packages/preset-3d/src/globe-interaction.ts) 的 `pan3D()` 中将 `camera3D.getConstrainedAxis()` 检查前移到无约束 trackball 旋转之前（仅当 `constrainedAxis === null` 时才允许自由 trackball），拆分实现 `applyConstrainedPanStep()`：将 `deltaPhi` 包裹至 `[-π, π]`，修正南半球跨极分支使用 `(π - startTheta) + (π - endTheta)`，跨极瞬间抑制 180° 经度跳变，并在严格仅调用 `rotateRight` / `rotateUp` 的前提下叠加最多 3 次零分配 Float64 精化迭代（复用 [globe-buffers.ts](../../src/packages/preset-3d/src/globe-buffers.ts) `_panRefinedECEF`），同时满足南北极锁、零滚转及中低纬度斜视拖拽 `< 0.5 px` 贴地精度。
- **单测补齐**：更新 [unified-anchor.test.ts](../../tests/view-morph/unified-anchor.test.ts)、[camera-3d.test.ts](../../tests/camera/camera-3d.test.ts) 与 [globe-interaction-tilt.test.ts](../../tests/preset-3d/globe-interaction-tilt.test.ts)（49/49 通过，`tsc --noEmit` 与 `npm run check:deps` 通过）。
- **提交哈希**：`626e292`（`fix(camera,view-morph): restore Cesium UNIT_Z polar axis lock in 3D globe dragging`）。

### 第 2 步：按 CesiumJS `ScreenSpaceCameraController` 分离右键缩放与中键 / `Ctrl` 拖拽倾斜交互

- **`Map2D` / `Map25D` / `MapFull`**：
  - 在 [map-2d.ts](../../src/packages/preset-2d/src/map-2d.ts) 新增受保护钩子 `_shouldSuppressLeftDragPan(event)`，供派生类在 `Ctrl + 左键` 倾斜手势时抑制左键平移，避免同一拖拽同时触发平移与倾斜。
  - 重构 [map-25d.ts](../../src/packages/preset-25d/src/map-25d.ts) 的 `_install25DInteractions()`，独立追踪 `_dragRotateEnabled` 与 `_scrollZoomEnabled`，完整对标 CesiumJS 鼠标键位分工：
    - **右键拖拽（无 `Ctrl`）→ 缩放（Zoom）**：在 2D / 2.5D / 3D 模式下均受 `scrollZoom` 控制，遵循 CesiumJS `diff = endY - startY` 符号约定（向下拖放大、向上拖缩小，倍率 `5.0`、单帧比率上限 `0.5`），锚定按下时的画布点调用 `_applyGesture()`；仅当总位移 `>= 2 px` 或按住拖拽期间阻止 `contextmenu`，普通右键单击保留系统菜单。
    - **中键拖拽、`Ctrl + 左键拖拽`、`Ctrl + 右键拖拽` → 倾斜与旋转（Tilt / Orbit）**：受 `dragRotate` 与 `_maxPitchRadians > 0` 约束（正交 2D 自动锁定 `pitch = 0, bearing = 0`），中键按下自动 `preventDefault()` 阻止自动滚屏。
- **`Globe3D`（`globe-interaction.ts`）**：
  - 在 [globe-interaction.ts](../../src/packages/preset-3d/src/globe-interaction.ts) 的 `handleZoom` 中将 `rangeWindowRatio` 改为双向对称钳制 `[-MAXIMUM_MOVEMENT_RATIO, +MAXIMUM_MOVEMENT_RATIO]`。
  - 重构 `createGlobeMouseHandlers()`（在闭包内维护手势模式与右键位移，保持 `GlobeInteractionState` 契约兼容）：左键无 `Ctrl` 走 `spin3D`；右键无 `Ctrl` 走 `zoom3D`（`dy = sy - zoomDragLastY` 向下放大/向上缩小，锚定按下点，受 `enableZoom` 控制）；中键与 `Ctrl + 左/右键` 走 `tilt3D`（受 `enableTilt` 控制）；仅右键位移 `>= 2 px` 时抑制 `contextmenu`。
- **Studio 交互提示同步**：
  - 更新 [i18n.ts](../../src/studio/i18n.ts) 中英文 `onboardingHint` 与 [GuideModal.tsx](../../src/studio/GuideModal.tsx) 操作指南文案，准确反映「左键平移/旋转、滚轮或右键拖拽缩放、中键或 `Ctrl+拖拽` 倾斜旋转」。
- **单测补齐**：更新 [interaction.test.ts](../../tests/preset-25d/interaction.test.ts)、[globe-interaction-tilt.test.ts](../../tests/preset-3d/globe-interaction-tilt.test.ts) 与 [terrain-camera.test.ts](../../tests/preset-full/terrain-camera.test.ts)，全面覆盖右键缩放方向与锚定、普通右键菜单保留、中键 / `Ctrl+左/右键` 倾斜一致性、2D 模式保护以及独立开关隔离。

## 6. 修复验证与回归

### 自动化验证
- **Vitest 回归测试**（`tests/view-morph/`、`tests/camera/`、`tests/preset-25d/`、`tests/preset-3d/`、`tests/preset-full/`、`tests/app/`）：62 个测试文件、643 项用例全部通过（其中 4 个高耗时地形网格测试在浏览器并行结束后单进程复跑 100% 通过）。
- **TypeScript 严格类型检查**：`npx tsc --noEmit` 0 错误。
- **七层架构依赖检查**：`npm run check:deps` 扫描 406 个 `.ts` 文件，0 跨层违规。
- **生产构建验证**：`npm run build`（`tsc && vite build`）构建成功（17.70s）。
- **差异规范检查**：`git diff --check` 无空白或冲突标记错误。

### Chromium WebGPU 实机交互验证（`http://localhost:3011/#workbench`）
- **错误统计**：Console 错误 `0`、未捕获异常 `0`、WebGPU 错误 `0`。
- **测试 1 — 3D 南北极万向锁（左键拖拽）**：
  - 初始 3D 姿态：`lon = 108.000°, lat = 34.000°, Z = 2.60, P = 0.0°, B = 0.0°`。
  - 连续 5 次向下左键拖拽后：精准停止在北极锁 **`lat = +89.427°`**（`B = 0.0°, P = 0.0°`），无跨极翻滚与 180° 方位角跳变。
  - 北极处水平左键拖拽：经度顺畅绕极旋转，`lat < 90°` 且 `B = 0.0°`。
  - 向上左键拖拽顺畅离开北极返回中纬度（`lat = 26.091°, B = 0.0°`）；连续 6 次向上拖拽精准停止在南极锁 **`lat = -89.427°`**（`B = 0.0°, P = 0.0°`）。
- **测试 2 — 右键拖拽缩放（CesiumJS `RIGHT_DRAG`）**：
  - 右键向下拖拽：`Z` 由 `2.60` 放大至 `3.86`，`P = 0.0°`、`B = 0.0°` 严格不变。
  - 右键向上拖拽：`Z` 由 `3.86` 缩小至 `2.46`，`P = 0.0°`、`B = 0.0°` 严格不变。
- **测试 3 — 中键与 `Ctrl + 左键` 倾斜旋转**：
  - 中键斜向拖拽 `(90, 70)`：`P` 增加 `+21.0°`、`B` 增加 `+45.0°`，`Z` 保持不变。
  - `Ctrl + 左键` 斜向拖拽 `(60, 40)`：`P` 继续增加 `+12.0°`、`B` 继续增加 `+30.0°`，`Z` 与中心经纬度保持不变（未触发左键平移）。
- **测试 4 — 2D 模式一致性与文案检查**：
  - 切入 2D 后中键拖拽保持 `P = 0.0°, B = 0.0°`；右键向下拖拽将 `Z` 由 `3.30` 放大至 `4.28` 且 `P/B` 仍为 `0.0°`。
  - 底部提示条与「操作指南」弹窗均已显示更新后的键位说明；实机视觉截图已核验（`final_step_34.png`）。

## 7. 结论与后续状态

- 3D 地球现默认开启与 CesiumJS `Camera.js` 一致的 `UNIT_Z` 极轴约束，杜绝跨极自由翻滚，同时保留显式关闭入口（`MapFullOptions.constrainPolarAxis: false` / `camera3D.setConstrainedAxis(null)`）。
- 鼠标键位在 `Map25D`、`MapFull` 与 `Globe3D` 全链路统一对齐 CesiumJS `ScreenSpaceCameraController.js`：左键平移旋转、滚轮或右键拖拽缩放、中键或 `Ctrl + 左/右键` 倾斜旋转。
- 已完成两步独立验证与本地原子提交，当前无未决阻塞。
