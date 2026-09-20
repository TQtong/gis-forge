# 滚轮缩放意外改变相机滚转

## 1. 问题概述

- 标题：只滚轮缩放时 bearing/pitch/roll 被改写
- 发现日期：2026-09-20
- 当前状态：已修复并验证
- 影响模块：`src/packages/preset-3d/src/globe-interaction.ts`
- 用户可见影响：在 3D Globe 正下视时仅滚轮缩放，第一次滚轮就会让相机从 `bearing=0°、pitch=-90°、roll=0°` 变成约 `bearing=-62.6°、pitch=-85.7°、roll=-65.6°`，画面随之出现明显倾斜/旋转。滚轮不应控制 roll，也不应在光标位于视线中心时改变姿态。

## 2. 复现环境与前置条件

- 代码基线：提交 `a9e5514`；修复提交见本记录对应 Git 历史
- 页面：`http://127.0.0.1:3010/tests/browser/globe-depth.html`；应用入口同样可在 `http://localhost:3011/` 复现
- 浏览器：Chrome，真实 WebGPU 适配器
- 相机：`lon=116.3974°`、`lat=39.9093°`、`alt=2_000_000m`、pitch `-90°`、bearing `0°`、roll `0°`
- 输入：鼠标位于视口中心 `(640,360)`，连续发送滚轮缩放，不发送拖拽或旋转事件

## 3. 复现步骤与证据

1. 设置上述相机并等待 GlobeCamera 完成一帧。
2. 在视口中心连续滚轮一次，读取 `camera.getOrientation()`。
3. 修复前第一次滚轮读数约为 `bearing=-62.57°、pitch=-85.71°、roll=-65.59°`；后续滚轮继续保持错误滚转。
4. 预期高度改变但 orientation 保持 `bearing=0°、pitch=-90°、roll=0°`。
5. 在 `http://127.0.0.1:3011/` 的实际应用 canvas 中连续发送 14 次中心滚轮；修复前在约 `750km` 时 bearing 从 `90°` 跳到 `49.2°`，修复后从 `15_208km` 降到 `435km` 的 14 次状态始终为 `P=-90.0°、B=0.0°`。

## 4. 定位过程与根因

Cesium `ScreenSpaceZoomCameraController` 的 SCENE3D 更新先用 `target - camera.positionWC` 作为方向，再调用 `camera.move(direction, amount)`；未拖拽滚轮时位置固定为 `screenSpaceOrigin`，不会为了中心缩放重建姿态。

本实现的低空旋转缩放路径 `_handleZoomRotatingFull` 对所有锚点都构造球面三角形。视口中心正下视时，`camera -> target` 与相机方向重合，旋转平面退化；代码仍继续捕获曲面锚点并在 `zoom3D` 末尾执行 `anchorConstraint.restore()`，将极小的曲面/投影误差放大成任意 bearing 和 roll。实际 3011 页面在进入低空阈值后复现了这一跳变。

## 5. 修复过程

- 在锚点捕获前同时判断光标是否落在 viewport 中心（2 CSS px 容差）以及 `camera -> anchor` 与当前 `camera.direction` 是否重合。
- 命中中心/视线方向分支时直接执行 `camera.zoomIn(distance)` 并跳过 `anchorConstraint.capture/restore`，完全对应 Cesium 的 `camera.move(direction, amount)` 语义，保证 bearing/pitch/roll 不被改写。
- 非中心光标仍保留 Cesium 的光标跟踪缩放与曲面锚点恢复逻辑；光标移动会重新 pick 锚点，不会复用中心分支。

## 6. 修复验证与回归

- `npm test -- --run tests/camera/camera-3d.test.ts tests/camera/camera-anchor.test.ts tests/camera/globe-geometry.test.ts`：35/35 通过。
- `npx tsc --noEmit`：通过。
- `TEST_BASE_URL=http://127.0.0.1:3010 node --experimental-websocket tests/browser/verify-globe-interaction.cjs`：通过；10 个滚轮/中键场景、horizon-high/low、近地面碰撞、左键拖拽和中心滚轮均通过；左键最大锚点漂移 `0.3541px`，中心滚轮报告 `orientation remained unchanged`，无浏览器/GPU 错误。
- 真实 `http://127.0.0.1:3011/` Chrome/WebGPU 连续操作：14 次中心滚轮从 `15_208km` 到 `435km`，14 次状态均为 `P=-90.0°、B=0.0°`；随后页面可继续响应中键拖拽，浏览器错误为空。
- `git diff --check`：通过（仅 Windows 行尾转换提示）。

## 7. 结论与后续状态

已解决并通过原复现和相邻交互回归。本记录覆盖中心滚轮进入低空旋转阈值后被错误改写 orientation 的问题；非中心滚轮仍按 Cesium 锚点跟踪路径运行。
