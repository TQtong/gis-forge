# 低空中键倾斜缺少 Cesium terrain 双枢轴路径

## 1. 问题概述

- 标题：低于碰撞地形阈值时，中键拖拽使用错误的单一 ENU 枢轴
- 发现日期：2026-09-20
- 当前状态：已修复并验证
- 影响模块：`src/packages/preset-3d/src/globe-interaction.ts`
- 用户可见影响：连续滚轮把相机降到低空后，中键拖拽会让地表快速倾斜、碰撞下界附近画面不稳定；实现没有对应 Cesium `tilt3DOnTerrain` 的地表枢轴和垂直枢轴分离。

## 2. 复现环境与前置条件

- 代码基线：提交 `e864173`
- 页面：`http://localhost:3011/`，回归页 `http://127.0.0.1:3010/tests/browser/globe-depth.html`
- 浏览器：Chrome，真实 WebGPU 适配器
- 主页面 canvas：CSS 视口约 `774×626`，DPR=1
- 操作：默认多云 Globe；中心连续滚轮 16 次，再从视口中心连续中键拖动到右上方 30 步

## 3. 复现步骤与证据

1. 打开 3011 主页面，等待 Globe 与效果面板 ready。
2. 在 canvas 中心连续发送 16 次 `deltaY=-30` 滚轮，修复前高度约 `253km`。
3. 按住中键，从中心向右上每步移动 `(10,-8)`，持续 30 步。
4. 修复前同一序列可把相机快速推进到约 `5km`，进入低空单一 ENU 倾斜路径；此前截图可见地表被拉成大斜面，低空碰撞和视线姿态没有按 Cesium terrain 规则处理。

## 4. 定位过程与根因

Cesium `ScreenSpaceCameraController.tilt3D` 在相机高度不超过 `_minimumCollisionTerrainHeight` 时选择 `tilt3DOnTerrain`，流程为：

1. 固定起始鼠标位置命中的地表点作为 terrain 枢轴。
2. 以枢轴地心距离构造辅助球，并从“视口中心、起始鼠标 y”射线得到垂直枢轴。
3. 在垂直枢轴变换中只执行 `rotateUp`，必要时暂时取消 constrained axis 防止越过 up 轴。
4. 恢复世界空间后，在地表枢轴变换中只执行 `rotateRight`。

原实现无论高度都执行 `tilt3DCore`，只在当前中心射线的单一 ENU 中同时执行水平和垂直旋转，完全缺少上述 terrain 分支，因此低空交互与 Cesium 的坐标空间和旋转顺序不一致。

## 5. 修复过程

- 为交互状态增加 terrain 手势起始像素，保持整个拖拽的起始地表枢轴。
- 为每个 Globe 实例补充复用的垂直枢轴、ENU 矩阵、屏幕射线和球面求交缓冲。
- 使用 Camera3D 的 Float64 direction/right/up 和 FOV 从 CSS 像素重建 pick ray，避免依赖上一帧 Float32 inverseVP。
- 实现 `tilt3DOnTerrain`，按 Cesium 顺序执行垂直轴 `rotateUp` 和地表轴 `rotateRight`，并在世界空间统一应用椭球碰撞钳制。
- 高于 `15km` 继续使用既有 `tilt3DOnEllipsoid` 路径；低于阈值自动切换 terrain 路径，保持天际线无交点时的 look 回退。

## 6. 修复验证与回归

- `npx tsc --noEmit`：通过。
- `npm test -- --run tests/camera/camera-3d.test.ts tests/camera/camera-anchor.test.ts tests/camera/globe-geometry.test.ts`：35/35 通过。
- 真实 WebGPU `verify-globe-interaction.cjs`：10 个场景、地平线高低空、中键近地碰撞、左键锚点和中心滚轮全部通过；新增低空 orientation/basis 有限性断言通过。
- 真实 3011 连续操作：16 次中心滚轮后从 `435km` 中键拖拽 30 步，状态最终为 `Alt15km`，无浏览器/GPU 错误；最终截图为 `.tmp-3011-low-tilt-terrain-fixed.png`，地平线连续且没有穿地黑屏。

## 7. 结论与后续状态

已完成 Cesium terrain 双枢轴交互路径的迁移并通过原复现和相邻回归。真实 DEM/模型仍不属于本项目当前稳定 Globe 范围，terrain 分支当前对椭球/示例地表使用同一地表交点契约。
