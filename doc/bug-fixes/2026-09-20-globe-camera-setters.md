# 3D Globe 相机姿态 setter 不一致

## 1. 问题概述

- 发现日期：2026-09-20
- 状态：已修复并验证
- 影响模块：`src/packages/camera-3d/src/Camera3D.ts`
- 原始反馈：用户要求先修复 3D 地球、矩阵和交互基础，再继续特效。
- 预期行为：`setBearing` 和 `setPitch` 只修改相机姿态，保持 ECEF 位置不变，并让下一帧矩阵反映新姿态。
- 实际行为：`setPitch` 为空函数；`setBearing` 通过 `_rotateRight` 绕约束轴旋转位置、方向和上向量，导致 setter 改变相机地理位置。

## 2. 复现环境与前置条件

- 代码版本：`22f24a8` 之后、此修复之前的工作树。
- 启动命令：`npm run dev -- --host 0.0.0.0 --port 3010`
- 入口：`http://localhost:3010/` 或 `createCamera3D` 公共 API。
- 平台：Windows 11，Chrome 152，真实 WebGPU 适配器。
- 初始相机：`lon=12.5°`、`lat=48.25°`、`alt=750000m`。

## 3. 复现步骤与证据

1. 创建上述 `Camera3D` 并设置一个非垂直姿态。
2. 记录 `getPositionECEF()`。
3. 调用 `setBearing(newBearing)`；修复前 ECEF 位置发生变化。
4. 调用 `setPitch(newPitch)`；修复前方向和 `CameraState` 均不变化。

## 4. 定位过程与根因

- `setBearing` 通过 `_rotateRight`，而 `_rotateRight` 在有 constrained axis 时调用 `_applyRotate`；`_applyRotate` 同时旋转 position、direction、up。这是拖拽轨道旋转原语，不是姿态 setter。
- `setPitch` 的函数体只有注释，公共 `CameraController` 契约因此被破坏。
- `runtime/src/camera-3d.ts` 的同名接口将 heading/pitch 作为姿态状态，也证明 setter 应保持相机位置。

## 5. 修复过程

- 将默认 3D pitch 约束改为 `[-π/2, +π/2]`，与 Camera3D 的姿态定义一致。
- `setBearing` 读取当前 pitch/roll 后调用 `setHeadingPitchRoll`，只重建方向基。
- `setPitch` 读取当前 bearing/roll 后调用 `setHeadingPitchRoll`，只重建方向基。
- 为两个 setter 增加回归测试，验证 ECEF 位置、非目标姿态和状态快照。

## 6. 修复验证与回归

已执行：

- `npm test -- --run tests/camera/camera-3d.test.ts`
- `npm test -- --run tests/camera/camera-3d.test.ts tests/camera/camera-anchor.test.ts tests/camera/globe-geometry.test.ts tests/camera/globe-depth.test.ts`：4 个文件、50 项通过。
- `npx tsc --noEmit`
- `git diff --check`
- `node --experimental-websocket tests/browser/verify-globe-interaction.cjs`：10 个真实 WebGPU 姿态场景通过，最大锚点误差 `0.000001651283px`，无浏览器/GPU 错误。
- 真实 WebGPU 页面 setter 验证：`setCameraPosition({lon:12.5,lat:48.25,alt:750000,bearing:20,pitch:-35,roll:10})` 后调用 `globe.camera.setBearing(70°)` 与 `setPitch(-20°)`；前后 ECEF 坐标逐元素相同，读取姿态为 `bearing=70°`、`pitch=-20°`、`roll=10°`。

## 7. 结论与后续状态

`setBearing` 和 `setPitch` 已恢复为固定位置的姿态 setter，并通过单元、类型及真实 WebGPU 回归。云层和其他后处理特效继续排在 3D 相机/矩阵基础修复之后。
