# 3D Globe `CameraState.center` 注视点错误

## 1. 问题概述

- 发现日期：2026-09-20
- 状态：已修复并验证
- 影响模块：`src/packages/camera-3d/src/Camera3D.ts`、Globe 瓦片调度与相机状态
- 原始反馈：用户指出 3D 地球矩阵和基础场景不正确，应先修复相机与地球链路。
- 预期行为：3D `CameraState.center` 表示当前视线与 WGS84 地球表面的交点，用于 Globe 相机注视点、瓦片排序和 LOD。
- 实际行为：`_makeState` 无论 bearing/pitch 都直接把相机自身经纬度作为 center；斜视时相机位置与地表注视点不同，瓦片优先级围绕错误地点计算。

## 2. 复现环境与前置条件

- 代码版本：`11d66b2` 之后、此修复之前的工作树。
- 启动命令：`npm run dev -- --host 0.0.0.0 --port 3010`
- 入口：`http://localhost:3010/` 或 `tests/browser/globe-depth.html`。
- 平台：Windows 11，Chrome 152，真实 WebGPU 适配器。
- 姿态：目标 `[116.3974,39.9093,0]`、`pitch=-30°`、`range=100000m`。

## 3. 复现步骤与证据

1. 调用 `Camera3D.lookAt` 指向上述目标。
2. 调用 `camera.update(0, viewport)` 并读取 `state.center`。
3. 修复前 center 为相机自身位置约 `[116.3974,40.6831]`，而视线实际指向目标 `[116.3974,39.9093]`。
4. Globe 使用该 center 计算瓦片距离排序，因此斜视场景的高优先级瓦片偏离屏幕中心。

## 4. 定位过程与根因

- `_makeState` 先从 `_position` 转换经纬度，再直接赋值 `centerLon/centerLat`。
- Camera3D 已维护单位 `_direction`，但没有用相机位置沿该方向和有限 far plane 与 WGS84 椭球求交。
- Globe 的 `_emitTile` 使用 `camera.center` 与瓦片中心做 Haversine 距离；错误 center 会直接影响排序，即使 GPU VP 矩阵本身可逆。

## 5. 修复过程

- 复用 L0 `intersectWGS84Segment`，以 `_position` 和 `_position + direction * farPlane` 构造有限视线段。
- 命中时将 ECEF 交点转换为大地经纬度写入 `CameraState.center`；天空射线未命中时回退到相机经纬度，保持 sky/LOD 路径稳定。
- 不改变已有 VP 矩阵、near/far 或交互姿态，仅修正共享的注视点元数据。
- 增加 `lookAt` 斜视回归，验证 center 与目标经纬度一致。

## 6. 修复验证与回归

已执行：

- `npm test -- --run tests/camera/camera-3d.test.ts`：16 项通过。
- `npx tsc --noEmit`
- 真实 WebGPU 页面：`lookAt([116.3974,39.9093,0], {bearing:0,pitch:-30,range:100000})` 后 `CameraState.center` 为 `[116.3974,39.9093]`，相机海拔约 `50584.8m`。
- `git diff --check`

## 7. 结论与后续状态

视线与 WGS84 椭球求交已经接入 CameraState，并通过单元、类型和真实 WebGPU 验证。云层和其他后处理特效继续排在 3D 相机/矩阵基础修复之后。
