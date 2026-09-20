# 偏心滚轮缩放错误改变相机 roll

## 1. 问题概述

- 标题：正俯视时偏离视口中心滚轮会把锚点校正误差写成 roll
- 发现日期：2026-09-20
- 当前状态：已修复并验证
- 影响模块：`src/packages/preset-3d/src/globe-interaction.ts`
- 用户可见影响：只使用滚轮缩放时，高空/低空正俯视相机的 roll 会跳到约 `-77°`，地球画面随之发生横向翻转；中心滚轮还可能出现 pitch 的浮点漂移。

## 2. 复现步骤与证据

1. 打开 `http://localhost:3011/` 或 `tests/browser/globe-depth.html`。
2. 设置相机为北京附近、高度 `2,000,000m`、pitch `-90°`、bearing/roll `0`。
3. 在屏幕偏右下位置连续滚轮缩放。
4. 修复前真实 Chrome/WebGPU 回放读到 roll 约 `-77°`；仅在视口中心滚轮时不会暴露。

## 3. 根因

Cesium `ScreenSpaceCameraController.handleZoom` 的 SCENE3D 路径在球面移动后恢复原始 HPR，屏幕锚点由球面位置变化和 zoom-on-vector 路径共同保持。原实现额外调用 `CameraAnchorConstraint.restore()`，用任意最短轴角旋转补偿屏幕误差；在 nadir 情况下该轴不等于地理 ENU 约束轴，因而把位置误差转成了 roll。

## 4. 修复

- 滚轮结束后先执行 Cesium 等价的原始 HPR 恢复；视口中心滚轮跳过重复 HPR 重建，保留原始 nadir 浮点姿态。
- 偏心滚轮不再把误差交给任意 look 旋转；在固定 HPR 下使用 WGS84 同海拔壳面的数值位置校正，按屏幕投影误差迭代经纬度，保持锚点而不改变相机基。
- 低空/高空、太空、最大高度和极区均复用同一收敛路径；碰撞下界仍由原有相机约束处理。

## 5. 验证

- `npx tsc --noEmit`：通过。
- `npm test -- --run`：650/650 通过。
- `node tests/browser/verify-globe-interaction.cjs`：10 个真实 WebGPU 场景、204 次滚轮、80 次中键、偏心锚点、极区、最大/最小高度、低空 terrain tilt 全部通过；最大锚点误差 `0.000594px`，中心滚轮方向角保持不变。
- 真实偏心滚轮回放：高空正俯视 roll 保持 `0`，锚点误差约 `0.0001px`；修复前 roll 约 `-77°`。
