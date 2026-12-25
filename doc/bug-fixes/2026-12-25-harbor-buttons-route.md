# `harbor-buttons.html` 回归页指向旧根路径导致无法加载江湾港场景

## 1. 问题概述

- **问题标题**：`tests/browser/harbor-buttons.html` 的 `<iframe src="/">` 未同步更新为 `/?harbor`，且飞行书签等待采用固定短延时（`2950 ms`），在 Chromium 标签页 `rAF` 节流时易提前断言失败。
- **发现日期**：2026-12-25
- **当前状态**：已修复并验证
- **影响模块**：`tests/browser/harbor-buttons.html`、`src/main.tsx`（路由变更后的回归用例同步）
- **预期行为**：访问 `/tests/browser/harbor-buttons.html` 时，`iframe` 载入江湾港统一场景（`HarborScene`），自动依次验证滚轮缩放锚点、2D / 2.5D / 3D 模式按钮、全景/近景书签、快速反向切换、巡航启停及 390px / 320px 窄视口布局，输出 `status: "PASS"`。
- **实际行为**：修复前 `iframe` 指向 `/`（已切换为 `UnifiedWorkbench`），等待 `.harbor-dock` 15 秒超时并输出 `{"status":"FAILED","message":"scene did not load undefined"}`；修正为 `/?harbor` 后，在后台标签 `rAF` 节流下，2600 ms 飞行动画在固定 `wait(2950)` 时点尚未收到末帧，导致 `globe bookmark` 偶发提前失败。

## 2. 复现环境与前置条件

- **修复前提交**：`9f47eff`
- **启动命令**：`npm run dev`（Vite 开发服务器监听 `http://localhost:3011`）
- **访问入口**：`http://localhost:3011/tests/browser/harbor-buttons.html`
- **运行环境**：Windows 11，Chromium（WebGPU Intel Gen-12LP）

## 3. 复现步骤与证据

1. 启动本地 Vite 开发服务器（`npm run dev`）。
2. 在支持 WebGPU 的 Chromium 浏览器中打开 `http://localhost:3011/tests/browser/harbor-buttons.html`。
3. 修复前等待约 16 秒后 `<output>` 输出：
   ```json
   {"status":"FAILED","message":"scene did not load undefined"}
   ```
   控制台报错：`Uncaught Error: scene did not load undefined (harbor-buttons.html:4)`。
4. 仅将 `src="/"` 改为 `src="/?harbor"` 后，江湾港场景正常加载并通过首轮滚轮锚点及 2D / 2.5D / 3D 按钮切换，但在后台标签 `rAF` 节流下于 `12.6 s` 触发 `{"status":"FAILED","message":"globe bookmark"}`（3.5 秒后状态栏完整收敛到 `缩放 2.25`）。

## 4. 定位过程与根因

- 检查 [src/main.tsx](../../src/main.tsx) 确认入口路由已改为：`/` → `UnifiedWorkbench`，`/?classic` → `App`，`/?harbor` → `HarborScene`。
- [tests/browser/harbor-buttons.html](../../tests/browser/harbor-buttons.html) 第 16 行仍写死 `src="/"`，导致始终无法找到 `.harbor-dock`。
- 检查 [src/native-scene/HarborScene.tsx](../../src/native-scene/HarborScene.tsx) 与 [src/packages/preset-2d/src/map-2d.ts](../../src/packages/preset-2d/src/map-2d.ts)：`HarborScene` 的全景/近景飞行时长 `FLIGHT_MS = 2600` ms，动画末帧由 `requestAnimationFrame` 收敛；`harbor-buttons.html` 原有的 `wait(2950)` 仅留 350 ms 裕量，遇到后台标签 1 Hz `rAF` 节流时必然提前读取未收敛的状态栏文本。

## 5. 修复过程

1. 将 [tests/browser/harbor-buttons.html](../../tests/browser/harbor-buttons.html) 的 `<iframe title="江湾港" src="/">` 修正为 `src="/?harbor"`。
2. 在同文件增加 `until(predicate, timeoutMs)` 轮询辅助函数，将全景书签（`2.25`）、近景书签（`15.45`）和快速反向切换（`2.5D` + `15.45`）的固定短延时等待改为收敛轮询（超时上限分别为 `8000 ms` / `8000 ms` / `5000 ms`），保留全部位置、模式、画布复用、选中态与窄屏断言不变。

## 6. 修复验证与回归

- 在 Chromium WebGPU 中重新访问 `http://localhost:3011/tests/browser/harbor-buttons.html`（耗时约 23 秒）：
  - `<output>` 输出：
    ```json
    {"status":"PASS","clicks":6,"local":"121.49540°E 31.23999°N缩放 15.22","selection":"澜塔ID beacon274米"}
    ```
  - 控制台错误：`0`，页面异常：`0`，WebGPU 错误：`0`，失败网络请求：`0`。

## 7. 结论与后续状态

- **状态**：已修复并验证。江湾港 2D / 2.5D / 3D 投影按钮、书签、巡航与窄屏回归测试已恢复全绿通过。
