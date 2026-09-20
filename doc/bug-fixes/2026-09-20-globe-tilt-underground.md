# 中键倾斜把相机旋入地球内部

## 1. 问题概述

- 标题：近地面中键斜向拖拽后出现巨大贴地纹理平面
- 发现日期：2026-09-20
- 当前状态：已修复并验证
- 影响模块：`src/packages/preset-3d/src/globe-interaction.ts`
- 用户可见影响：相机缩放到约 1km 后进行较大幅度中键斜向拖拽，画面会从地球表面变成重复/拉伸的巨大纹理平面，状态栏高度降到 `0km`。相机实际位置已进入 WGS84 椭球内部。

## 2. 复现环境与前置条件

- 代码基线：提交 `b73ab1f`
- 启动命令：`npm run dev -- --host 0.0.0.0 --port 3010` 或应用入口 `http://localhost:3011/`
- 浏览器：Chrome，启用 WebGPU
- 模式：3D Globe；椭球碰撞检测启用；初始相机高度 `20_000km`、pitch `-90°`

## 3. 复现步骤与证据

1. 打开 Globe 3D，鼠标位于 canvas 中心。
2. 连续向上滚轮约 25 次，将高度压到约 `1km`。
3. 按住中键，从中心向右上方拖动约 `100x80` CSS 像素。
4. 修复前状态栏显示 `Alt0km`，画面出现贴地的巨大纹理平面；用户截图中的斜向平面与此现象一致。
5. 预期相机应保持在椭球外部，最低高度不低于 `camera.effectiveMinAltitude`，倾斜只改变姿态和围绕地表枢轴的轨道。

## 4. 定位过程与根因

`tilt3DCore` 将相机切换到 ENU 局部坐标，调用 `rotateRight/rotateUp` 后恢复世界坐标。该路径没有调用 `Camera3D._clampAltitude` 的公开入口；大幅斜向旋转会使恢复后的 ECEF 位置落入 WGS84 椭球内部。后续渲染仍使用这个位置，近裁剪面和地表网格相交后就会表现为拉伸的贴地平面。

现有 `Camera3D.setPositionDirectionUp` 已经包含姿态正交化和椭球碰撞钳制，是所有直接写入相机位置的统一入口；倾斜路径漏用了它。

## 5. 修复过程

- ENU 变换恢复后，使用当前 position/direction/up 调用 `setPositionDirectionUp`，让现有碰撞策略把相机推回有效最小高度，同时保留旋转后的方向和上向量。
- 不改变 Cesium 对齐的枢轴、极点和 look 分支，只修复恢复后的相机位置生命周期。
- 在真实浏览器回归中加入与用户操作一致的大幅中键拖拽场景，断言每一步高度都不低于有效最小值且姿态仍为有限值。

## 6. 修复验证与回归

已执行：

- `npm test -- --run tests/camera/camera-3d.test.ts tests/camera/camera-anchor.test.ts tests/camera/globe-geometry.test.ts`：通过，35 个测试通过。
- `npx tsc --noEmit`：通过。
- `git diff --check`：通过。
- `TEST_BASE_URL=http://127.0.0.1:3010 node --experimental-websocket tests/browser/verify-globe-interaction.cjs`：通过原有 10 个场景、两个地平线场景和新增近地面大幅拖拽；每一步高度均不低于有效碰撞下界，浏览器/GPU 错误为空。
- 真实 `http://localhost:3011/`：按用户序列滚轮 25 次后中键 `100x80` 拖拽，修复后状态保持 `Alt1km`；修复前同序列为 `Alt0km`。截图证据为工作区临时文件 `.tmp-3011-seq-middle-fixed.png` 与 `.tmp-3011-seq-middle.png`。

## 7. 结论与后续状态

中键倾斜造成的地下相机问题已修复并通过单元、类型和两套真实 WebGPU 页面回归。修复后近地面视角仍会显示大范围地表，这是相机位于约 1km、pitch 约 `-24.6°` 时的正常视野，不再是进入椭球内部的错误平面。
