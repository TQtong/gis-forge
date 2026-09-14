# Camera3D 忽略滚转角

## 1. 问题概述

2026-09-15 在月球原生渲染验收中发现，三维相机接受 `roll` 但画面不旋转，`getOrientation()` 和 `CameraState.roll` 始终为 0。预期是围绕视线旋转，不移动相机或改变观察方向。状态：已修复并验证。

## 2. 环境与前置条件

基线 `4847f47`，Windows、Edge 153.0.4234.32、Intel gen-12lp 原生 WebGPU。现有生产 Globe API `setCameraPosition({ roll: 180 })` 使用度，Camera3D 接口使用弧度。月球测试为 1024 × 720、DPR 1、固定 UTC、暂停时钟、关闭影像及大气；该问题也可在不加载任何资产的 CPU 相机中复现。

## 3. 复现步骤与证据

1. `createCamera3D({ position: { lon: 0, lat: 0, alt: 20000000 } })`。
2. 设置 `setOrientation(0, -Math.PI / 4, 0)`，记录 position/direction/up。
3. 设置相同 bearing、pitch 和 `roll=Math.PI`。
4. 实际 up 未反向、查询 roll 为 0；预期 up/right 同时反向，position/direction 不变。

月球真实 GPU 的对应断言失败：`Camera roll changed Moon texture orientation or radiance`。先前太阳专项虽然传入 roll=27，但只能证明对应实际 VP 下的离轴太阳位置，不能证明滚转生效；本次增加独立旋转不变量断言。

## 4. 定位与根因

`Camera3D.setHeadingPitchRoll(heading, pitch, _roll)` 丢弃第三个参数；`getOrientation()` 和 `_buildState()` 将 roll 硬编码为 0。GPU 正确消费现有相机向量，缺陷发生在向量构造和角度查询，不是月面纹理方向或 WGSL 插值。

## 5. 修复过程

在既有 bearing/pitch 基础上围绕 direction 旋转 up/right；方向和位置保持不变。根据局部 ENU 的零滚转基向量及实际 up 反算有符号 roll，并同步到 CameraState。垂直视线保留最后有效 bearing，极点用经度定义 east，避免退化叉积。非法角度在修改姿态前拒绝。

## 6. 验证与回归

`npm test -- tests/camera/camera-3d.test.ts`：12 项通过，新增 9 项覆盖正负角、垂直视线、两极、向量及状态一致性和非法值原子拒绝。当前含月球工作区的完整回归为 57 个文件、594 项通过；`npx tsc --noEmit` 和依赖检查通过。未把未提交的月球代码纳入此修复提交。

独立原生用例关闭天空、月球、影像和大气，生产 Globe 观察者 `[12°,38°,20000000m]`、bearing=28°、pitch=-77°，768 × 512、DPR 1。roll 从 0° 改为 180° 后，140205 个像素变化，与原 HDR 旋转 180° 的相对误差为 `2.874675209342729e-7`；ECEF 位置不变，查询返回 180°，没有 GPU 错误，最终资源 0 字节。数据见 [原生结果](../3d-effects/validation/camera-roll.json)。

复现：运行 `node tests/browser/build-globe-camera-roll.cjs`，设置 `TEST_BASE_URL=http://127.0.0.1:3011/artifacts/camera-roll.local/site`，在 CDP 9223 浏览器环境中执行 `node tests/browser/verify-globe-camera-roll.cjs`。需要支持全局 WebSocket 的 Node。首次尝试通过开发模块入口访问超过 30 秒，改用现有 Vite 构建后原生断言通过；没有放宽像素断言。

## 7. 后续状态

相机原问题已通过独立回归。月球特效仍在独立实现中，其旋转和其他验收将在此修复后继续；本记录不代表完整特效阶段完成。
