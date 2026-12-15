# 2.5D 同一视图的投影和地形求交使用不同相机

## 问题概述

2026-12-15。用户项目分析第 3.2 节指出 2.5D 相机、地形和鼠标交互可能不一致。程序更改相机后，同一帧内以地图坐标投影，再反投影应回到原地。

## 复现环境与前置条件

原始基线 `5b74ac1`，Windows 11、Node 22.23.2、Vitest，1200 × 800 CSS 像素，DPR 1。初始中心 [116.3974°, 39.9093°]，zoom 10，pitch 45°，bearing 45°。无底图和网络，真实相机数学、模拟 DOM 与设备。

## 复现步骤与证据

1. 在首次帧回调前反投影 (800,500)，再立刻投影所获地理坐标。
2. 暂存当前渲染相机快照，调用 `jumpTo({center: [117, 40], zoom: 12})`，立即投影新的中心，再反投影视口中心。
3. 检查投影是否仍对应原屏幕坐标，第一帧快照的中心和裁剪距离是否与其矩阵一致。

修复前，(800,500) 反投影后再投影，x 为 638.235 px。改变视角后，新中心投影 x 为 946.936 px，预期 600 px。

## 定位过程与根因

旧 [Map25D.project](../../src/packages/preset-25d/src/map-25d.ts) 在第一帧前使用正交投影，后续使用上一帧的透视矩阵。反投影则始终重算地形相机。另查 [地形相机](../../src/packages/camera-25d/src/terrain-camera.ts) 的展开拷贝，发现它保留 Camera25D 下一次更新会改写的中心数组，地形碰撞调整的俯仰也未体现在公开读数中。

## 修复过程

1. 统一用当前中心、缩放、目标角度、实际 CSS 和物理画布尺寸构建相机。查询通过独立的池化快照计算，异常时归还池，销毁时释放渲染快照及控制器。
2. 每份快照独占中心、位置、裁剪面、矩阵和地形范围。公开读数使用碰撞后的实际角度，同时保留用户目标，以便解除碰撞后恢复。
3. 投影使用离相机最近的世界副本，采样规范化经度。远平面覆盖日期线另一侧，局部坐标不受经度跳变影响。

## 修复验证与回归

- `npm test -- tests/preset-25d tests/camera/terrain-camera.test.ts tests/camera/terrain-scheduler.test.ts tests/camera/camera-25d.test.ts` 通过 47 项。
- 补充近地碰撞后运行 `npm test -- tests/preset-25d/projection.test.ts tests/preset-25d/interaction.test.ts tests/preset-25d/horizon.test.ts --maxWorkers=1 --no-isolate`，通过 9 项。原复现分别回到 x=800 与 x=600，误差小于 0.005 CSS 像素。zoom 22 时读数与碰撞修正后的渲染矩阵一致，回到 zoom 10 恢复目标俯仰 85°。跨线投影、无效输入、销毁后调用和拖经地平线均通过。
- `npx tsc --noEmit`、`npm run check:deps` 和 `git diff --check` 通过。

## 结论与后续状态

已修正相机快照和投影计算。真实 WebGPU 画面与地形流式加载中的指针操作未验证，本组 Node 运行环境使用模拟设备。
