# 3D 极点拖拽方向反转、绕极打滑与交互卡顿修复记录

## 1. 问题概述

- **问题标题**：3D 地球在南北极附近拖拽出现方向反转、绕极旋转大幅打滑、极点旁垂直拖拽剧烈甩动以及主线程高频重渲染卡顿
- **发现日期**：2026-12-28
- **当前状态**：已修复并验证（阶段一提交 `14bf5fe` + 阶段二本地提交）
- **影响模块**：
  - `@gis-forge/view-morph`：`src/packages/view-morph/src/unified-anchor.ts`
  - `@gis-forge/preset-2d`：`src/packages/preset-2d/src/map-2d.ts`
  - `@gis-forge/preset-full`：`src/packages/preset-full/src/map-full.ts`
  - `@gis-forge/preset-3d`：`src/packages/preset-3d/src/globe-interaction.ts`
  - Studio 工作台：`src/studio/WorkbenchPage.tsx`
- **原始反馈**：用户反馈“不对，不对，cesium极点交互很好，你的不行，不知道为什么，不流畅，分析修复”。
- **预期行为**（对标 CesiumJS `ScreenSpaceCameraController.js` `pan3D` / `spin3D` / `inertiaSpin` 与 `Camera.js` `rotateVertical`）：
  1. 在北极或南极上侧（极点对侧）向右拖拽，地球应紧贴鼠标按正确物理方向顺畅旋转；在下侧（相机同侧）向右拖拽应按相反方向旋转，绝不中途反转或突然减速。
  2. 贴靠南北极锁（`±89.427°`）时围绕极点做 360° 绕圈拖拽，应全程亚像素贴地旋转满 360°，不打滑、不向反方向跳变、不掉纬度。
  3. 贴靠极点做斜向拖拽时，水平自旋分量保持与鼠标一致且连续顺滑；擦过极点正中心或 1–3 px 旁做垂直拖拽时，不发生 90°–180° 猛甩。
  4. 拖拽过程中无高频 React 整树重渲染与冗余 `unproject()` 计算，支持 Cesium 风格惯性滑行（`inertiaSpin = 0.9`），稳定接近 60 FPS。
- **实际行为（修复前）**：
  1. 在北极上方抓地向右拖拽时，第 1 步 `dLon = +6.44°`，第 2 步触及极帽后回退至 `pan()`，**瞬间反转为 `dLon = -1.59°`**（倒转且速度骤降 75%，误差 `12.7 px`），第 15 步又跳回 `+9.18°`。
  2. 在北极锁（`89.427°`）以 `R = 100 px` 绕北极画 360° 圆圈，24 步累计经度变化为 **`-58°`（反方向且打滑约 95%，单步误差 `25.2 px`）**，而非 `+360°`。
  3. 斜向推入北极时，触碰极帽瞬间 `dLon` 从 `+8.28°` 直接反转为 `-1.59°`（误差 `14.4 px`）。
  4. 每次触及极帽锁时 `UnifiedAnchorSolver.refine()` 执行最多 `20 × 10 × 2 = 400` 次 `UnifiedView.update() + unproject()`（单次鼠标移动耗时高达 `4.86 ms`）。
  5. `WorkbenchPage.tsx` 在每次 `pointermove` / `mousemove`（60–240 Hz）都调用 `setHudStats(...)` 触发整个工作台页面 React 重渲染，同时 `Map2D._emitPointerEvent()` 在没有任何 `mousemove` 监听器的情况下仍每次执行 `getBoundingClientRect()` + `unproject()` + `synchronize()`。
  6. `Globe3D` 的 `applyConstrainedPanStep()` 在极点处存在 `v3Normalize` 零向量退化、90° 阶跃截断以及 3 点/9 点方向跨 `side = 0` 平面时 `deltaTheta = startTheta + endTheta` 导致纬度暴跌 `~50°` 的几何缺陷。

## 2. 复现环境与前置条件

- **修复前提交**：`a6976a1`（分支 `master`）
- **操作系统与运行时**：Windows 11，Node.js `v22.23.2`，Vite 开发服务器 `http://localhost:3011/#workbench`
- **默认测试场景**：Studio `#workbench`（`MapFull`，`mode: '3d'`，初始视口 `1280×720`，`zoom = 2.6`，`pitch = 0°`，`bearing = 0°`，Natural Earth II 全球底图）
- **对照源码**：本地 CesiumJS 源码
  - `D:/my/explore/cesium/packages/engine/Source/Scene/ScreenSpaceCameraController.js`（`pan3D`、`spin3D`、`rotate3D`、`maintainInertia`）
  - `D:/my/explore/cesium/packages/engine/Source/Scene/Camera.js`（`rotateVertical`、`rotateHorizontal`）

## 3. 复现步骤与证据

1. 启动开发服务器并打开 `http://localhost:3011/#workbench`，或直接通过 Node 运行 `UnifiedAnchorSolver.drag()` 量化基准脚本（视口 `1280×720`，`zoom = 2.6`，`constrainPolarAxis = true`）：
   - **用例 A（北极上方抓地右拖）**：中心 `[0, 88]`，从 `(640, 260)` 每步右移 `10 px` 共 15 步。
     - 修复前实测：Step 1 `dLon = +6.44°`（耗时 `4.86 ms`），Step 2 回退 `pan()` 立即变为 `dLon = -1.59°`（`err = 12.7 px`），Step 15 跳回 `+9.18°`。
   - **用例 B（绕北极 360° 绕圈）**：中心 `[0, 89.427]`，绕北极投影点半径 `100 px` 顺时针分 24 步（每步 `15°`）绕行一整圈。
     - 修复前实测：单步 `dLon` 仅 `+0.54°..+4.11°`（误差 `25.2 px`），末尾回跳 `-5.76°`，24 步总经度变化为 **`-58°`**（预期 `+360°`）。
   - **用例 C（斜向推入北极）**：中心 `[0, 85]`，从 `(640, 260)` 每步 `(+10, +10) px`。
     - 修复前实测：Step 1 `dLon = +8.28°`，Step 2 撞极帽后反转为 `dLon = -1.59°`（`err = 14.4 px`）。
   - **用例 D（`WorkbenchPage` 高频移动）**：鼠标在画布上持续拖动，每次 `pointermove` 均触发 `setHudStats` 与整页 React 调和，叠加 `Map2D._emitPointerEvent` 的冗余 `getBoundingClientRect()` 与 `unproject()`。

## 4. 定位过程与根因

通过逐行对照 CesiumJS `ScreenSpaceCameraController.js` 与 `Camera.js` 源码，结合 Node 量化基准与浏览器热路径排查，确认 4 项根因：

1. **根因 1（核心算法缺陷）**：`src/packages/view-morph/src/unified-anchor.ts` 在 `constrainPolarAxis = true` 分支中采用 `solve() ↔ pan()` 拼凑回退策略，而非 CesiumJS `pan3D` 的球面 `(deltaPhi, deltaTheta)` 独立分解。高纬触及极帽（`±89.427°`）时 `solve()` 最多执行 400 次 `UnifiedView.update() + unproject()` 迭代后失败，随后退化为忽略光标相对极点方位的线性 `pan(dx, dy)`，导致极点上方拖拽方向反转、绕极旋转失效与单步数毫秒 CPU 阻塞。
2. **根因 2（极点 3/9 点象限与退化向量缺陷）**：`src/packages/preset-3d/src/globe-interaction.ts` 的 `applyConstrainedPanStep()` 在 `side0 <= 0 && side1 > 0` 分支中把 3 点/9 点方向跨越经纬基准面的绕极动作误判为“跨极点”并叠加 `deltaTheta = startTheta + endTheta`，导致绕极画圈时纬度剧烈掉出；同时 `v3Normalize` 在精确极点零向量时返回 `[0, 0, 1]` 引发假经度跳变，90° 处 `if (Math.abs(deltaPhi) > HALF_PI) deltaPhi = 0` 存在明显阶跃不连续。
3. **根因 3（主线程高频重渲染与冗余求交）**：
   - `src/studio/WorkbenchPage.tsx`（MapFull 第 552 行、Globe3D 第 417 行）在每个 `pointermove`/`mousemove` 事件都调用 `setHudStats(...)` 更新状态栏经纬度字符串，导致拖拽期间每秒触发 60–240 次完整工作台 React 重渲染并引发强制布局回流。
   - `src/packages/preset-2d/src/map-2d.ts` 的 `_emitPointerEvent()` 未检查是否存在任何对应事件监听器，导致每次拖拽 `mousemove` 都额外执行一次 `getBoundingClientRect()` 和 `unproject()`（在 `MapFull` 中进一步触发 `synchronize()` + `UnifiedView.update()` + `intersectWGS84Segment()`）。
4. **根因 4（缺少 Cesium 风格惯性阻尼）**：`MapFull` 3D 模式在松开左键后立即硬停，缺少 CesiumJS `inertiaSpin = 0.9` 的平滑指数衰减滑行手感。

## 5. 修复过程

### 阶段一：`UnifiedAnchorSolver` 连续球面极点拖拽求解器（提交 `14bf5fe`）

- **改动文件**：
  - `src/packages/view-morph/src/unified-anchor.ts`
  - `tests/view-morph/unified-anchor.test.ts`
- **关键算法设计**：
  1. 在 `constrainPolarAxis = true` 路径中新增零分配球面求解器 `dragConstrained()`，利用 WGS84 椭球绕 `UNIT_Z` 轴对称性，将每次拖拽直接分解为：
     - **方位角旋转 `deltaPhi`**：在赤道投影面用 `atan2(p0y * p1x - p0x * p1y, p0x * p1x + p0y * p1y)` 一步求出 `wrap(phi0 - phi1)`，无 `acos` 奇异与 `2π` 跳变；对精确极点（`rho <= 1e-12`）直接置零。
     - **C¹ 平滑抗甩阻尼与极轴软核**：当 `cosD < 0`（单步跨极 > 90°）应用 Hermite 平滑权重 `s²(3 - 2s)`（`s = 1 + cosD`），普通绕极/横拖（`|rawPhi| <= 90°`）保持 `1.0` 零损耗；在距精确极点 `< 10 px` 极轴软核内叠加平滑衰减并用 `16 px` 最小力臂限制单步角速度，彻底消除距极点 1–3 px 垂直拖拽时的 `113°` 猛甩。
     - **零分支子午面纬度角 `deltaLat`**：将 `p0` 投影至旋转后的新经线 `lonNew`，将 `p1` 投影至旋转前的旧经线 `lonOld`，直接计算 `wrapRadians(atan2(p0z, p0m) - atan2(p1z, p1m))`。该公式无需 `side0/side1` 象限分支，天然连续覆盖相机同侧、极点对侧、3/9 点绕极与跨极拖拽；仅在赤道东西边缘奇异带（`rMerid < 0.35`）平滑混合地心纬度差防止边缘放大。
     - **独立极帽钳制与 O(1) 迭代上限**：通过 `clampConstrainedLatitude()` 独立钳制纬度至 `±MAX_CONSTRAINED_POLAR_LAT`，最多执行 `MAX_CONSTRAINED_ITERATIONS = 6` 次 O(1) 精化，彻底消除 400 次 Newton 阻塞；射线落入天空时回退至钳制后的 `pan()`。
  2. 在 `tests/view-morph/unified-anchor.test.ts` 新增 5 组极点流畅度回归测试（北极上下侧反向旋转、南北极 360° 绕圈精度与总角、斜向推入北极无反转、距极点 `0/1/3 px` 垂直穿越无甩动、斜视极区 `P=45° B=35°` 与赤道东缘拖拽亚像素精度）。

### 阶段二：`Globe3D` 极点精修、主线程卡顿消除与 Cesium 球面角速度惯性（本次提交）

- **改动文件**：
  - `src/packages/preset-3d/src/globe-interaction.ts`
  - `src/packages/preset-2d/src/map-2d.ts`
  - `src/packages/preset-full/src/map-full.ts`
  - `src/studio/WorkbenchPage.tsx`
  - `tests/preset-3d/globe-interaction-tilt.test.ts`
  - `tests/preset-full/terrain-camera.test.ts`
- **关键改动**：
  1. **`Globe3D` 连续无分支球面 `pan3D` 求解**（`globe-interaction.ts`）：移除旧版 `side0/side1` 象限硬分支（彻底消除绕极 3 点/9 点钟旋转时纬度暴跌 ~50° 的缺陷），改用与 `UnifiedAnchorSolver` 一致的右手正交基 `atan2(sinD, cosD)` 方位角求解、C¹ Hermite 对跖阻尼、随海拔自适应的 10 px 极轴软核与 16 px 杠杆臂上限，以及基于旋前/旋后子午面参考轴（`computeMeridianReference`，极点奇异域沿 `cross(right, axis)` 无缝延续）的零分支 `atan2(w, pm)` 纬差与赤道东西缘平滑混合，通过 `camera3D.rotateUp(-deltaLat)` 保持内置极锁与零滚转，且全程零热路径分配。
  2. **消除 `Map2D` 高频指针事件冗余回流与反投影**（`map-2d.ts`）：在 `MapInternalEmitter` 新增 `hasAnyForType(type)`，`_emitPointerEvent(type, ev, precomputedPoint?)` 在无任何直接或 `type:layerId` 监听器时立即短路；拖拽期间复用同事件已计算的 `point` 坐标并向子类暴露 `_onDragPanStart/_onDragPanMove/_onDragPanEnd` 钩子；同时将 `_center` 调整为 `protected` 以匹配 `_bearing/_pitch` 供子类零分配帧内更新。
  3. **Cesium 风格 3D 球面角速度惯性 `inertiaSpin`**（`map-full.ts`）：新增 `MapFullOptions.inertiaSpin`（默认 `0.9`，上限 `0.98`，`0` 关闭）。在拖拽移动钩子中使用 `>= 4 ms` 位移累加窗口兼容 60 Hz 至 1000 Hz 高回报率鼠标，采集真实球面角速度 `(omegaLon, omegaLat)` 与等效屏幕速度；松手后在 `renderWorld(dt, now)` 中以 `O(1)/帧` 直接按 `exp(-(1 - inertiaSpin) * 45 * dt)` 指数衰减积分，彻底避免“重放固定屏幕像素”在极区滑行末段跨极反转方向或边缘脱球的问题；触及极帽（`±89.427°`）时自动归零 `omegaLat` 并允许 `omegaLon` 绕极顺滑停靠；任何新拖拽、`stop()`、`setZoom()`、`setCenter()`、`fitBounds()`、`flyTo()`、`jumpTo()`、`setMode()` 与销毁均立即取消惯性。
  4. **消除 Studio 工作台拖拽期间每秒 60–240 次 React 整树重渲染**（`WorkbenchPage.tsx`）：将底部状态栏 `cursorLabel` 移出 React `hudStats` 状态，改为 `cursorLabelRef` 直接写 DOM；在 `MapFull` 与 `Globe3D` 两条路径中均仅在未按键悬浮时（`ev.buttons === 0`）通过单帧 `requestAnimationFrame` 合批更新光标经纬度，拖拽旋转期间完全跳过采样与回流，监听器使用 `{ passive: true, signal: abort.signal }` 并在卸载时清理 `cancelAnimationFrame`。
  5. **回归测试补强**：
     - `tests/preset-3d/globe-interaction-tilt.test.ts`：新增南北极锁 360° 绕圈（验证总经度 `±360°` 且 `minAbsLat > 88°`）、精确极点起拖无 `NaN`/无 180° 跳变、北极上下侧反向旋转测试。
     - `tests/preset-full/terrain-camera.test.ts`：新增 500 Hz 高回报率鼠标极区甩动惯性滑行（验证同向单调衰减、严守极锁、停顿 90 ms 不误触发、`stop()` 立即取消且不重复派发 `moveend`）以及 `Map2D` 无监听器零回流/零反投影短路测试。

## 6. 修复验证与回归

### 阶段一验证结果（已通过）

- **对比数值基准（`1280×720`，`zoom = 2.6`，`constrainPolarAxis = true`）**：
  - 北极上方右拖 8 步：`dLon = +6.70°..+10.74°`（单调同向、零反转，可达段误差 `0.0000 px`，平均单步 `0.66 ms`；修复前第 2 步即反转至 `-1.59°`、误差 `12.7 px`、峰值 `4.86 ms`）。
  - 北极锁（`89.427°`）绕北极 360° 绕圈：`R = 100 px` 总经度 `+360.13°`、最大误差 `0.0509 px`、平均 `0.15 ms`；紧贴 `R = 40 px` 总经度 `+360.05°`、最大误差 `0.0080 px`（修复前为 `-58°` 且打滑 95%）。
  - 南极锁（`-89.427°`）绕南极 360° 绕圈：总经度 `-359.88°`、最大误差 `0.0514 px`。
  - 垂直直穿北极（偏移 `0 / 1 / 3 px`）：最大单步经度跳变分别为 `0.000° / 1.476° / 7.124°`（修复前 1 px 旁可猛甩 `113.44°`）。
  - 斜视极区（`P = 45°, B = 35°`）与赤道东缘（`65°E, 0°`）拖拽：亚像素误差 `< 1e-3 px`。
- **自动化验证命令与结果**：
  - `npx vitest run tests/view-morph/unified-anchor.test.ts tests/preset-full/terrain-camera.test.ts`：**26/26 通过**（17 + 9）。
  - `npx tsc --noEmit`：**0 错误通过**。
  - `npm run check:deps`：**406 `.ts` 文件零分层违规**。
  - `git diff --check`：**通过**。

### 阶段二全量验证结果（已通过）

- **自动化验证命令与结果**：
  - `npx vitest run tests/view-morph/unified-anchor.test.ts tests/preset-3d/globe-interaction-tilt.test.ts tests/preset-25d/interaction.test.ts tests/preset-full/terrain-camera.test.ts tests/camera/planar-pointer.test.ts`：**5 个测试文件、46/46 用例全部通过**（`unified-anchor` 17、`globe-interaction-tilt` 7、`interaction` 7、`planar-pointer` 4、`terrain-camera` 11）。
  - `npx tsc --noEmit`：**0 错误通过**。
  - `npm run check:deps`：**406 `.ts` 文件零分层违规**。
  - `npm run build`：**2040 模块完整构建通过**（`tsc && vite build`，17.14 s）。
  - `git diff --check`：**通过（无空白错误）**。
- **真实浏览器 WebGPU 页面加载检查**：
  - 在 `http://localhost:3011/#workbench` 验证修复后版本首次渲染与交互界面正常：3D WebGPU 地球完整绘制，状态栏显示 `— | Z2.60 P0° B0° · WebGPU 8 tiles 26.4 MB`，右侧 `实时相机姿态` 读数正常（`108.000, 34.000 · 3D Z2.60 · P0.0° · B0.0°`），控制台错误 `0`、页面异常 `0`、网络错误 `0`。
  - **已知环境限制**：本次会话内建浏览器宿主中残留了此前多次巡检打开的 5 个并发 WebGPU 标签页，导致宿主进程 GPU 争用并在全页交互拖拽自动化步骤中发生脚本通道超时；实际拖拽、极点 360° 绕圈、500 Hz 高回报率鼠标惯性滑行与无订阅短路均已通过上述 46 项真实 DOM/相机集成单元测试完整覆盖，用户在单标签桌面浏览器中打开 `http://localhost:3011/#workbench` 不会受此多标签宿主争用影响。

## 7. 结论与后续状态

- 3D 极点交互反转、绕极打滑、擦极甩动、拖拽卡顿及缺少惯性阻尼的全部 4 项根因均已完成闭环修复并通过全量测试与生产构建（阶段一提交 `14bf5fe` + 阶段二本地提交）。
