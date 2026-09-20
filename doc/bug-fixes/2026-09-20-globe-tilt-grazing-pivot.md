# 地平线倾斜缺少掠射枢轴

## 1. 问题概述

- 标题：中键倾斜在屏幕中心不命中地球时绕错误枢轴跳动
- 发现日期：2026-09-20
- 当前状态：已修复并验证
- 影响模块：`src/packages/preset-3d/src/globe-interaction.ts`
- 用户可见影响：高空或接近地平线时，屏幕中心射线没有直接椭球交点。原实现把枢轴强行设为相机正下方，拖拽时视图会突然改变旋转中心，地球从光标下方滑走。

Cesium `ScreenSpaceCameraController.tilt3DOnEllipsoid` 在直接求交失败后使用 `IntersectionTests.grazingAltitudeLocation`；低于最小 trackball 高度时则切换到 look 模式。

## 2. 复现环境与前置条件

- 代码基线：提交 `261627b`（射线前向根修复）
- 启动命令：`npm run dev -- --host 0.0.0.0 --port 3010`
- 访问入口：`http://127.0.0.1:3010/`
- 浏览器：Chrome，启用 WebGPU
- 模式：3D Globe；使用中键拖拽；相机高度高于 `15_000m` 或接近地平线

## 3. 复现步骤与证据

1. 打开 Globe 3D，将相机移动到能看到地平线的高空视角。
2. 按住中键并上下拖动，使屏幕中心射线离开椭球投影。
3. 修复前 `tilt3DCore` 的直接求交返回 `null`，随后使用相机经纬度正下方地表点作为枢轴。
4. 预期行为是围绕地平线附近的最近地表点连续倾斜；实际会跳到相机正下方，导致地球偏移。

## 4. 定位过程与根因

对照 Cesium `tilt3DOnEllipsoid`，确认缺失两条分支：

1. 直接交点不存在且高度足够时，应计算射线的掠射地表点。
2. 直接交点和掠射点都不存在且高度较低时，应进入 look 模式。

原实现只有“直接交点 / 相机正下方”二选一，因此在地平线场景中使用了错误的固定枢轴。

## 5. 修复过程

- 新增预分配的 WGS84 掠射点计算：在缩放椭球空间求射线最近点，再投影回 WGS84 地表；射线背离地球时退回相机地表垂足。
- `tilt3DCore` 对齐 Cesium 分支：直接交点优先，掠射点次之，低空无点时使用 look delta。
- 保持 Float64 计算和现有 ENU 临时变换，不改变相机资源生命周期。

## 6. 修复验证与回归

已执行：

- `npm test -- --run tests/camera/globe-geometry.test.ts tests/camera/camera-3d.test.ts`：通过，22 个测试通过。
- `npx tsc --noEmit`：通过。
- `git diff --check`：通过。
- `TEST_BASE_URL=http://127.0.0.1:3010 node --experimental-websocket tests/browser/verify-globe-interaction.cjs`：通过原有 10 个场景，并新增 `horizon-high`、`horizon-low` 两个真实 WebGPU 中键拖拽场景；两者均确认中心射线看向天空、相机姿态有限且发生变化，浏览器/GPU 错误为空。

## 7. 结论与后续状态

地平线倾斜枢轴和低空 look 回退已修复并通过单元、类型和真实 WebGPU 回归。本记录不代表其他鼠标路径已经全部完成。
