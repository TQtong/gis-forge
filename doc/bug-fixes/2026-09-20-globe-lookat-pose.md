# 3D Globe `lookAt` 俯仰姿态错误

## 1. 问题概述

- 发现日期：2026-09-20
- 状态：已修复并验证
- 影响模块：`src/packages/camera-3d/src/Camera3D.ts`、Globe3D 的 `lookAt` 公共 API
- 原始反馈：用户指出 3D 场景矩阵和地球交互基础不正确，应先修复地球相机与交互，再添加特效。
- 预期行为：`lookAt(target, { pitch: -30, range: 100_000 })` 中负俯仰表示从目标上方朝地面观察，相机应位于目标上方并将目标投影到视口中心。
- 实际行为：实现使用 `range * sin(pitch)` 直接沿法线偏移；负俯仰会把相机放到目标下方。极点附近还使用全局 Z 轴构造 ENU，东/北基向量会退化，导致姿态矩阵不稳定。

## 2. 复现环境与前置条件

- 代码版本：修复前工作树（`Camera3D.lookAt` 尚未修复）。
- 启动命令：`npm run dev -- --host 0.0.0.0 --port 3010`
- 入口：`http://localhost:3010/`，或直接实例化 `createCamera3D`。
- 平台：Windows 11，Chrome 152，真实 WebGPU 适配器。
- 相机目标：`[116.3974, 39.9093, 0]`，`range=100000m`，`pitch=-30°`。

## 3. 复现步骤与证据

1. 创建 `Camera3D`，调用 `lookAt([116.3974, 39.9093, 0], { bearing: 0, pitch: -30 * Math.PI / 180, range: 100000 })`。
2. 读取 `camera.getPosition().alt`。
3. 预期海拔为正值（约 50km）；修复前位置落入目标椭球面以下，`alt` 为负值。
4. 在北极目标（`lat=90`）重复调用，修复前 ENU 的全局 Z 叉积退化，姿态向量可能失去有效的东/北方向。

## 4. 定位过程与根因

- `Camera3D.lookAt` 原代码在 `position` 构造中使用 `+ range * sin(pitch) * normalUp`。本项目约定负俯仰表示向下看，因此相机垂直偏移应为 `-sin(pitch)`；原符号将负俯仰放到目标下方。
- ENU 构造使用 `cross(_constrainedAxis, normalUp)`。约束轴默认为全局 Z，在北/南极与 `normalUp` 平行，叉积为零；随后归一化得到退化基，矩阵姿态不再是正交基。
- 该路径没有现有 `Camera3D` 回归测试，因而普通 Globe 交互测试无法覆盖 `lookAt` 公共 API。

## 5. 修复过程

- 增加 `lookAt` 回归测试，覆盖负俯仰的相机海拔、目标投影中心和北极姿态基。
- 使用经度定义的稳定东向量，再以 `north = normal × east` 构造 ENU，避免极点依赖全局叉积退化。
- 将垂直偏移改为 `-range * sin(pitch)`，保持负俯仰位于目标上方；保留目标 ECEF、视线和正交化流程。

## 6. 修复验证与回归

已执行：

- `npm test -- --run tests/camera/camera-3d.test.ts`
- `npx tsc --noEmit`
- `git diff --check`
- `npm test -- --run tests/camera/camera-3d.test.ts tests/camera/camera-anchor.test.ts`
- 真实 WebGPU 浏览器：加载 `tests/browser/globe-depth.html`，调用 `globe.lookAt([116.3974,39.9093,0], { bearing: 0, pitch: -30, range: 100000 })`；目标 `cartographicToScreen` 返回 `[379, 241]`，与 758×482 视口中心一致，相机海拔约 `50584.8m`，浏览器无 GPU 错误。

## 7. 结论与后续状态

`Camera3D.lookAt` 的符号和极点 ENU 退化问题已修复并通过单元、类型和真实 WebGPU 回归。云层和其他后处理特效继续排在 3D 相机/矩阵基础修复之后。
