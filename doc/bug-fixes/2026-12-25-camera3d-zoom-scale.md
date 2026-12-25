# `Camera3D` 与 `Globe3D` 高空缩放级别恒卡 `0.00` 修复

## 1. 问题概述

- **问题标题**：在 3D 球体模式（`Globe3D` / `Camera3D`）中，当相机海拔高于 `156.5 km`（如默认 `20,000 km`、缩放至 `10,000 km`、`500 km`）时，`CameraState.zoom` 与 `Globe3D.getZoom()` 恒被钳制为 `0.00`；且首帧渲染前 `Globe3D.getZoom()` 使用另一套公式返回 `-1.65`，与 2D/2.5D 及 `view-transfer.ts` 严重不一致。
- **发现日期**：2026-12-25
- **当前状态**：已修复并验证通过
- **影响模块**：
  - [src/packages/camera-3d/src/Camera3D.ts](../../src/packages/camera-3d/src/Camera3D.ts)
  - [src/packages/camera-3d/src/index.ts](../../src/packages/camera-3d/src/index.ts)
  - [src/packages/preset-3d/src/globe-3d.ts](../../src/packages/preset-3d/src/globe-3d.ts)
- **预期行为**：
  1. `Camera3D` 与 `Globe3D` 使用与 `view-transfer.ts`、`search-navigation.ts`、2D/2.5D 一致的视口焦距与地面分辨率公式：`altitude = groundResolution(clampLatitude(lat), zoom) × (viewportHeight / (2 × tan(fov / 2)))`。
  2. 初始 `20,000 km` 高度下 `zoom` 显示约 `1.36 ~ 1.54`（随视口高度），与切入 2D 后的缩放级别一致，且随滚轮缩放连续单调变化。
  3. `setZoom(z)` / `jumpTo({ zoom })` / `flyTo({ zoom })` 在 `[0, 22]` 区间内与 `state.zoom` / `getZoom()` 精确往返。
- **实际行为**：
  1. `Camera3D.ts` 中 `altFromZoom(z) = EARTH_CIRCUMFERENCE / (2^z * 256)` 遗漏了视口焦距 `focal`，把“zoom=0 的每像素米数（156.5 km/px）”误当成“zoom=0 的相机海拔（156.5 km）”，导致任何大于 `156.5 km` 的海拔都被 `clamp(..., 0, 22)` 截成 `0.00`。
  2. `Globe3D.getZoom()` 首帧前使用 `log2(WGS84_A / alt)`（在 20,000 km 返回 `-1.65`），首帧后切换为 `CameraState.zoom`（`0.00`），而 `Globe3D.flyTo({ zoom })` 又使用 `WGS84_A / 2^zoom`，三处公式互不一致。

## 2. 复现环境与前置条件

- **修复前提交**：`aa3ab02`
- **访问入口**：`http://localhost:3011/?classic`
- **运行环境**：Windows 11，Chromium WebGPU

## 3. 复现步骤与证据

1. 打开 `http://localhost:3011/?classic`（默认 `Alt 20000km`），底部状态栏在首帧前短暂显示 `Z-1.65`，渲染后即卡在 `z: Z0.00  P-90.0°  B0.0°  Alt20000km`。
2. 连续滚轮放大至 `Alt 10673km`、`Alt 5337km`、`Alt 500km`，`Z` 始终保持 `Z0.00`。
3. 点击顶栏 `2D` 切换后，同一视角立即显示 `z: 1.36`。

## 4. 定位过程与根因

- [Camera3D.ts](../../src/packages/camera-3d/src/Camera3D.ts) 原本将 `zoomFromAlt(alt)` 定义为 `log2(40075017 / (256 * alt))`：
  - 分母 `256` 既不等于核心地理模块 `core/src/geo/mercator.ts` 的 `TILE_SIZE = 512`，也缺失了透视相机焦距 `focal = viewportHeight / (2 * tan(fov / 2))` 与纬度余弦项 `cos(lat)`。
  - 于是 `alt = 156,543 m` 时已降至 `zoom = 0`，所有轨道/洲际高度均被钳制为 `0`。
- [globe-3d.ts](../../src/packages/preset-3d/src/globe-3d.ts) 的首帧前 `getZoom()` 与 `flyTo({ zoom })` 则沿用 `ZOOM_ALTITUDE_C = WGS84_A`，与 `Camera3D` 及 `view-transfer.ts` 脱节。

## 5. 修复过程

1. 在 [Camera3D.ts](../../src/packages/camera-3d/src/Camera3D.ts) 新增并导出 `altitudeFromZoom()` 与 `zoomFromAltitude()`，复用 L0 `core/src/geo` 的 `groundResolution()` 与 `clampLatitude()` 并纳入视口高度与垂直 FOV 焦距计算；非有限 `zoom` 抛出 `GeoForgeError(INVALID_PROJECTION)`。
2. 在 `createCamera3D()` 中维护最近一次有效视口高度 `_viewportHeight`（首帧前默认 `800px`，构造阶段占位 `1px` 视口不覆盖默认值），抽离零分配的 `_computeSurfaceZoom()` 供 `_makeState()` 与新增公共方法 `Camera3D.getZoom(viewportHeight?)` 共用；`setZoom()`、`jumpTo({ zoom })` 与 `flyTo({ zoom })` 同步使用 `altitudeFromZoom()`。
3. 在 [camera-3d/src/index.ts](../../src/packages/camera-3d/src/index.ts) 导出两个换算函数；在 [globe-3d.ts](../../src/packages/preset-3d/src/globe-3d.ts) 中让 `Globe3D.getZoom()` 直接调用实时 `this._camera3D.getZoom(height)`（同时消除 `_render()` 先发 `move` 后写 `_lastCamState` 造成的单帧 `Z`/`Alt` 滞后），并让 `flyTo({ zoom })` 复用 `altitudeFromZoom()`。
4. 在 [tests/camera/camera-3d.test.ts](../../tests/camera/camera-3d.test.ts) 新增单元测试，覆盖 `20,000 km` 与 `view-transfer.ts` 对齐、高度减半 `zoom + 1`、`setPosition`/`zoomIn` 后 `getZoom()` 无需等待 `update()` 即时同步、`[1.5..18]` `setZoom` 往返、视口高度变化及非法/边界输入。

## 6. 修复验证与回归

- 单元测试：`npx vitest run tests/camera/camera-3d.test.ts tests/camera/globe-flight-clearance.test.ts tests/app/view-transfer.test.ts tests/app/search-navigation.test.ts` — 4 份测试文件 40/40 通过。
- 类型与分层检查：`npx tsc --noEmit` 0 错误；`npm run check:deps` 扫描 406 个 `.ts` 文件，0 分层违例；`git diff --check` 无异常。
- Chromium WebGPU 实机验证（`http://localhost:3011/?classic`）：
  1. 3D 球体首帧即显示 `z: Z1.36  P-90.0°  B0.0°  Alt20000km`（不再为 `Z0.00` 或 `Z-1.65`）。
  2. 不移动鼠标，连续触发滚轮向内缩放（`deltaY = -300`）：
     - 第 1 次：`Z2.36  Alt10000km`（`Z` 与 `Alt` 同帧同步更新，零单帧滞后）
     - 第 2 次：`Z3.36  Alt5000km`
     - 第 3 次：`Z4.36  Alt2500km`
  3. 从 `Z4.36  Alt2500km` 切入 `2D` 后底栏显示 `z: 4.36`，与 3D 尺度严格 1:1 一致。
  4. 控制台、页面未捕获异常、WebGPU 验证及 HTTP 请求均 0 错误。

## 7. 结论与后续状态

- 3D 球体全高度区间的缩放换算已与 2D / 2.5D 及 `view-transfer.ts` 统一，且消除单帧滞后；随本记录一并提交。
