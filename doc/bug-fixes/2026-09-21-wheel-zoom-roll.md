# 滚轮缩放在斜视角下改变地球姿态

## 1. 问题概述

- 发现日期：2026-09-21
- 状态：已修复并通过真实 WebGPU 回归
- 影响模块：`src/packages/preset-3d/src/globe-interaction.ts`
- 用户可见影响：只使用鼠标滚轮缩放时，斜视地球会出现明显转动；pitch、bearing 和 roll 发生漂移，连续缩放后画面方向与滚轮前不一致。
- 预期行为：滚轮沿 Cesium 的 zoom3D 路径移动相机并保持鼠标锚点；缩放完成后恢复滚轮开始时的 heading/pitch/roll，不产生额外 roll。
- 实际行为：低于 1,000,000 m 的完整球面缩放路径更新 position/direction/up 后直接返回，没有执行 Cesium `camera.setView(scratchZoomViewOptions)` 的姿态恢复。

## 2. 复现环境与前置条件

- 仓库：`D:\my\code\gis-forge`
- 页面：`http://localhost:3011/`，以及同一引擎的 `tests/browser/globe-depth.html`
- 浏览器：Chromium WebGPU，通过 CDP 原生 `Input.dispatchMouseEvent` 连续滚轮
- 视口：1280 x 720，pixel ratio 1
- 初始相机：`lon=116.3974`、`lat=39.9093`、`alt=2,000,000m`、`bearing=20°`、`pitch=-45°`、`roll=0°`

## 3. 复现步骤与证据

1. 启动 3011 开发页面并等待 Globe3D ready。
2. 设置上述斜视角相机。
3. 在视口中心连续发送 3 次 `mouseWheel(deltaY=-40)`。
4. 修复前读数：

   ```text
   before: lon=116.3974 lat=39.9093 alt=2000000 bearing=20 pitch=-45 roll≈0
   after:  lon=120.1123 lat=46.8690 alt=1093992 bearing=22.5508 pitch=-37.5374 roll=-0.0095866
   ```

   根页面真实连续滚轮也能从 `Alt20000km` 快速进入低空，并出现与截图一致的地球表面方向变化。

## 4. 定位过程与根因

- 对照 Cesium `D:\my\explore\cesium\packages\engine\Source\Scene\ScreenSpaceCameraController.js` 的 `handleZoom`：完整 SCENE3D 分支更新位置和方向后，会执行 `camera.setView(scratchZoomViewOptions); return;`。
- `scratchZoomViewOptions.orientation` 在 Cesium `handleZoom` 开始处保存当前 `heading/pitch/roll`，因此这是有意的姿态恢复，不是可选优化。
- GIS-Forge 的 `_handleZoomRotatingFull` 在 `setPositionDirectionUp` 后直接返回；`zoom3D` 的外层姿态恢复位于 `handleZoom` 返回之后，无法覆盖这个提前返回路径。
- 结果是相机局部基随新的 ECEF 位置被保留，重新解释为新的 ENU 姿态，造成 pitch/bearing/roll 漂移，用户看到地球在滚轮过程中旋转。

## 5. 修复过程

- 在 `handleZoom` 入口接收滚轮开始时的 bearing/pitch/roll 快照。
- `_handleZoomRotatingFull` 完成 Cesium 球面位置计算后，立即调用 `camera3D.setHeadingPitchRoll(...)` 恢复快照，再返回。
- 外层 `zoom3D` 对普通路径也执行同一恢复，覆盖 Cesium 最后统一的 `camera.setView(scratchZoomViewOptions)`；只有精确 nadir 中心滚轮保留原有退化保护，避免重建欠定的 bearing 引入浮点噪声。
- 中心滚轮也使用同一个拾取锚点校正，修复姿态后将地表点重新投影回原屏幕坐标；这一步消除了 pitch 视角下的视觉“地球旋转”。
- 不改变 Cesium 的球面锚点位置计算、距离约束或滚轮方向。

## 6. 修复验证与回归

- `node tests/browser/verify-globe-interaction.cjs`：通过 10 个地理场景、滚轮/中键/左键/地平线/近地碰撞；新增斜视中心滚轮断言通过，锚点误差小于 `0.01px`。
- 原生 CDP 鼠标事件复现：修复后 3 次中心滚轮保持 `bearing=20°`、`pitch=-45°`、`roll≈0`，中心锚点为 `[640.000010,359.999930]`。
- `node tests/browser/verify-globe-camera-roll.cjs`：通过，180° roll 像素旋转误差 `7.19e-8`，GPU 错误为 0。
- `npx tsc --noEmit`：通过。
- `npm run build`：通过。

## 7. 结论与后续状态

该问题已解决。生产交互路径现在同时恢复 Cesium HPR 快照和中心/偏心滚轮的地表锚点；滚轮不会再因相机基漂移或中心锚点滑动造成不受控的地球旋转。剩余的经纬度变化是 Cesium 球面 zoom 的相机位置变化，不是 roll/pitch/bearing 漂移。
