# Bug 修复记录：3D 地球南北极万向锁约束缺失与鼠标右键/中键功能重复

## 1. 问题概述

- **问题标题**：3D 地球交互默认缺少 CesiumJS 风格的南北极约束轴（`constrainedAxis = UNIT_Z`）导致地球可被任意跨极翻转旋转；同时鼠标右键按住拖拽与鼠标中键按住拖拽执行完全相同的倾斜/旋转逻辑，未与 CesiumJS 鼠标键位分工对齐。
- **发现日期**：2026-12-28
- **当前状态**：修复中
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

### 第 2 步：按 CesiumJS `ScreenSpaceCameraController` 分离右键缩放与中键 / `Ctrl` 拖拽倾斜交互

- 待完成并记录实际改动与提交哈希。

## 6. 修复验证与回归

- 待完成单元测试、类型检查、依赖检查、构建与 Chromium WebGPU 实机验证后填入真实结果。

## 7. 结论与后续状态

- 修复进行中。
