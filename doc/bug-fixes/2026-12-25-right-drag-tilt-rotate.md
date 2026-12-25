# 2.5D/3D 右键拖拽倾斜旋转、2D 模式锁定保护及设置弹窗 `Escape` 关闭修复

## 1. 问题概述

- **问题标题**：2.5D 与 3D 模式仅响应鼠标中键拖拽倾斜/旋转而忽略右键拖拽；`Map25D._install25DInteractions()` 未读取当前模式有效上限 `_maxPitchRadians`，导致统一场景 `MapFull` 在 2D 正交模式下仍允许中键旋转方位角；顶栏设置模态框缺少 `Escape` 键盘关闭支持。
- **发现日期**：2026-12-25
- **当前状态**：已修复并验证通过
- **影响模块**：
  - [src/packages/preset-25d/src/map-25d.ts](../../src/packages/preset-25d/src/map-25d.ts)
  - [src/packages/preset-3d/src/globe-interaction.ts](../../src/packages/preset-3d/src/globe-interaction.ts)
  - [src/components/layout/TopToolbar.tsx](../../src/components/layout/TopToolbar.tsx)
- **预期行为**：
  1. 2.5D 与 3D 模式均同时支持中键拖拽与右键拖拽控制俯仰（`pitch`）与方位角（`bearing`）。
  2. 右键拖拽期间及完成后阻止浏览器上下文菜单弹出，但普通右键单击（无拖拽位移）保留默认 `contextmenu` 行为。
  3. 统一场景 `MapFull` 处于 2D 模式（或 `maxPitch: 0`）时，严格锁定 `bearing = 0`、`pitch = 0`，中键与右键拖拽均不生效；2.5D 模式俯仰角严格遵循 `85°` 上限。
  4. 顶栏“设置”模态框打开后按 `Escape` 键可立即关闭，并在关闭/卸载时移除全局 `keydown` 监听。
- **实际行为**：
  1. `map-25d.ts` 与 `globe-interaction.ts` 仅判断 `e.button === 1`，右键拖拽在 2.5D 与 3D 中均完全无响应。
  2. `map-25d.ts` 使用静态字段 `this._maxPitch`（在 `MapFull` 中恒为 `89°`），未检查 `this._maxPitchRadians <= 0`，导致 `MapFull` 2D 模式下中键拖拽会改变方位角。
  3. `TopToolbar.tsx` 的设置弹窗仅绑定点击遮罩和“关闭”按钮，按 `Escape` 无反应。

## 2. 复现环境与前置条件

- **修复前提交**：`8615627`
- **访问入口**：`http://localhost:3011/` 与 `http://localhost:3011/?classic`
- **运行环境**：Windows 11，Chromium WebGPU

## 3. 复现步骤与证据

1. 在 `/`（2.5D 或 3D）与 `/?classic`（3D）画布上按住鼠标右键拖动：视角无任何俯仰或旋转变化。
2. 在 `/` 切到 `2D` 后按住中键水平拖动：违背 2D 正交 `bearing=0` 约束。
3. 点击顶栏齿轮图标打开“设置”弹窗，按键盘 `Escape` 键：弹窗保持打开状态。

## 4. 定位过程与根因

- [map-25d.ts](../../src/packages/preset-25d/src/map-25d.ts) 第 353 行仅检查 `e.button !== MIDDLE_BUTTON`，第 378 行直接以 `this._maxPitch` 而非受子类覆写的 `this._maxPitchRadians` 做俯仰钳制，也未在 `maxPitchDeg <= 0` 时提前返回。
- [globe-interaction.ts](../../src/packages/preset-3d/src/globe-interaction.ts) 第 1627 与 1652 行仅接受 `e.button === 1` / `state.dragButton === 1`。
- [TopToolbar.tsx](../../src/components/layout/TopToolbar.tsx) 缺少监听 `Escape` 键的 `useEffect`。

## 5. 修复过程

1. 在 [map-25d.ts](../../src/packages/preset-25d/src/map-25d.ts) 新增 `RIGHT_BUTTON = 2` 与 `RIGHT_DRAG_SUPPRESS_PX = 2` 常量，重写 `_install25DInteractions()`：
   - 同时接受中键与右键；按下和移动时均以 `this._maxPitchRadians * RAD2DEG` 校验当前模式上限，上限 `<= 0`（如 `MapFull` 2D 模式）直接忽略并终止拖拽。
   - 记录右键累计位移，仅在发生右键拖拽（`>= 2 px`）或拖拽进行中时阻止 `contextmenu`，普通右键单击保留默认菜单；新增 `window` `blur` 监听防止拖拽失焦残留。
2. 在 [globe-interaction.ts](../../src/packages/preset-3d/src/globe-interaction.ts) 中让 `onMouseDown` 与 `onMouseMove` 同时支持 `button === 1`（中键）与 `button === 2`（右键）驱动 `tilt3D`。
3. 在 [TopToolbar.tsx](../../src/components/layout/TopToolbar.tsx) 中新增 `settingsOpen` 生效时的 `Escape` 键盘事件监听与清理逻辑。
4. 在 [tests/preset-25d/interaction.test.ts](../../tests/preset-25d/interaction.test.ts)、[tests/preset-full/terrain-camera.test.ts](../../tests/preset-full/terrain-camera.test.ts) 与新增的 [tests/preset-3d/globe-interaction-tilt.test.ts](../../tests/preset-3d/globe-interaction-tilt.test.ts) 中覆盖右键拖拽、普通右键菜单保留、2D 锁定、失焦清理及 `Globe3D` 中/右键倾斜一致性。

## 6. 修复验证与回归

- 单元测试：`npx vitest run tests/preset-25d/interaction.test.ts tests/preset-3d/globe-interaction-tilt.test.ts tests/preset-full/terrain-camera.test.ts` — 3 份测试文件 16/16 通过（覆盖 2.5D/3D 右键拖拽、`contextmenu` 拖拽抑制与普通右键单击保留、`blur` 失焦收尾、2D `_maxPitchRadians=0` 锁定以及 `Globe3D` 中/右键倾斜 8 位小数一致性）。
- 类型与分层检查：`npx tsc --noEmit` 0 错误；`npm run check:deps` 扫描 406 个 `.ts` 文件，0 分层违例；`git diff --check` 无异常。
- Chromium WebGPU 实机验证：
  1. `http://localhost:3011/` 设置弹窗：点击齿轮按钮后 `[role="dialog"]` 正常显示，按键盘 `Escape` 立即关闭。
  2. `http://localhost:3011/` 3D 模式右键拖拽（`+80, +60`）：`P0.0° B0.0°` 平滑变为 `P18.0° B40.0°`。
  3. `http://localhost:3011/` 2.5D 模式右键拖拽（`+80, +40`）：`P45.0° B40.0°` 平滑变为 `P57.0° B80.0°`。
  4. `http://localhost:3011/` 2D 模式中键与右键拖拽（`+100, +80`）：严格锁定 `P0.0° B0.0°`，零倾斜、零旋转。
  5. `http://localhost:3011/?classic` `Globe3D` 模式右键拖拽：`P-89.9° B-48.9°` 平滑倾斜并旋转至 `P-69.9° B159.0°`（呈现球面地平线与体积云）。
  6. 两个入口控制台、页面未捕获异常、WebGPU 及 HTTP 均 0 错误。

## 7. 结论与后续状态

- 2.5D/3D 右键拖拽倾斜旋转、2D 姿态锁定与设置弹窗 `Escape` 关闭均已验证通过，随本记录提交。
