# 低空 terrain 倾斜后 roll 未按 Cesium 约束归零

## 1. 问题概述

- 标题：`tilt3DOnTerrain` 双枢轴旋转后缺少 constrained axis 基校正
- 发现日期：2026-09-20
- 当前状态：已修复并验证
- 影响模块：`src/packages/preset-3d/src/globe-interaction.ts`
- 用户可见影响：低空连续中键拖拽虽然保持在碰撞高度之上，但局部 `right/up` 没有重新对齐地表约束轴，导致姿态出现明显 roll；真实回放中最大约为 `56°`。

## 2. 复现步骤与证据

1. 打开 `http://localhost:3011/` 或 `tests/browser/globe-depth.html`。
2. 将相机设置为北京附近、海拔 `1000m`、pitch `-90°`。
3. 按住中键从视口中心连续拖向右上方 30 步。
4. 修复前读取 `globe.camera.getOrientation().roll` 约为 `0.979rad`（`56.1°`），虽然位置仍高于碰撞下界。

## 3. 根因

Cesium `ScreenSpaceCameraController.tilt3DOnTerrain` 在垂直枢轴和地表枢轴两段旋转后，会用地表枢轴的 constrained axis 重建 `right` 和 `up`，并按当前 right 方向选择符号。原实现完成两段 `setTransform/restoreTransform` 后直接保留了累计基向量，遗漏了这一步，局部变换的数值误差和不同旋转顺序被暴露为 roll。

## 4. 修复

- 保存地表 ENU 的世界空间 Z 轴。
- 恢复世界变换后计算 `right = normalize(cross(direction, constrainedAxis))`，按已有 right 保持符号。
- 计算 `up = normalize(cross(right, direction))`，经 `Camera3D.setPositionDirectionUp` 写回并保留椭球碰撞钳制。
- 在真实浏览器回归中增加 `abs(roll) < 0.01rad` 断言，区分受控的枢轴参考差异与明显翻滚。

## 5. 验证

- `npx tsc --noEmit`：通过。
- `npm test -- --run`：650/650 通过。
- `npm run build`：通过。
- `node tests/browser/verify-globe-interaction.cjs`：低空 terrain 场景通过，roll 约束在 `0.01rad`（约 `0.57°`）内；该小量来自固定地表枢轴与移动后相机地理参考面的差异。所有既有轨道、极区、日期变更线、锚点和中心滚轮场景通过。
