# Camera3D 首帧状态未初始化

## 1. 问题概述

- 标题：第一次 `update()` 前读取 `Camera3D.state` 返回原点状态
- 发现日期：2026-09-20
- 当前状态：已修复并验证
- 影响模块：`src/packages/camera-3d/src/Camera3D.ts`
- 用户可见影响：相机 ECEF 姿态在构造函数中初始化前就创建了 `_cachedState`。地图首帧或交互初始化若直接读取 `camera.state`，会得到原点位置、错误经纬度和未对应真实姿态的矩阵；后续 `update()` 才会恢复正常。

## 2. 复现环境与前置条件

- 代码基线：提交 `2b0384e`（地平线倾斜枢轴修复）
- 环境：Node/Vitest；3D `Camera3D`，未调用 `update()`
- 相机：WGS84 位置 `lon=116.3974°`、`lat=39.9093°`、`alt=2_000_000m`

## 3. 复现步骤与证据

1. `createCamera3D({ position: { lon: 116.3974, lat: 39.9093, alt: 2_000_000 } })`。
2. 立即读取 `camera.state`，不调用 `camera.update()`。
3. 修复前缓存是在 `_initFromGeodetic` 之前构造的，`state.position` 仍是零向量，矩阵也不是该相机姿态的结果。
4. 预期构造完成后 `camera.state` 就能反映有效相机；实际依赖首帧 `update()` 才修正。

## 4. 定位过程与根因

`createCamera3D` 中 `_cachedState` 的初始化表达式调用 `_makeState`，但 `_initFromGeodetic` 位于其后。`_makeState` 会读取尚未设置的 `_position`、`_direction` 和 `_up`，因此缓存的状态与真实相机生命周期错位。

## 5. 修复过程

- 将 `_cachedState` 改为声明后延迟初始化。
- 完成 `_initFromGeodetic` 后，使用默认 `1x1` 视口构造一次真实状态；后续 `update(viewport)` 仍按原路径更新矩阵。
- 增加构造后立即读取状态的回归测试，检查位置、姿态和 4x4 矩阵均有限且与相机一致。

## 6. 修复验证与回归

已执行：

- `npm test -- --run tests/camera/camera-3d.test.ts tests/camera/camera-anchor.test.ts`：通过，29 个测试通过。
- `npx tsc --noEmit`：通过。
- `git diff --check`：通过。
- `TEST_BASE_URL=http://127.0.0.1:3010 node --experimental-websocket tests/browser/verify-globe-interaction.cjs`：通过 10 个原有场景及 `horizon-high`、`horizon-low` 两个水平视线场景，浏览器/GPU 错误为空。

## 7. 结论与后续状态

首帧 CameraState 初始化时序已修复并通过单元、类型和真实 WebGPU 交互回归。本记录只覆盖这一初始化问题。
