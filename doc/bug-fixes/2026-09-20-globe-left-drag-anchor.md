# 左键拖拽地表锚点漂移

## 1. 问题概述

- 标题：左键拖拽时被抓住的地表点逐步偏离鼠标
- 发现日期：2026-09-20
- 当前状态：已修复并验证
- 影响模块：`src/packages/preset-3d/src/globe-interaction.ts`
- 用户可见影响：在 2km 高度、pitch `-45°` 的 3D Globe 中，从屏幕地表点开始左键拖动 `96x48` 像素，原实现的锚点最终漂移约 `11.75px`，拖动地球时有明显“滑动感”。

预期行为是 Cesium 的 trackball 旋转：当前鼠标下的射线交点应被旋回上一帧交点，地表锚点跟随光标移动。

## 2. 复现环境与前置条件

- 代码基线：提交 `00d7292`
- 页面：`http://127.0.0.1:3010/tests/browser/globe-depth.html`
- 浏览器：Chrome，真实 WebGPU 适配器
- 相机：`lon=116.3974°`、`lat=39.9093°`、`alt=2_000_000m`、pitch `-45°`、bearing `0°`
- 起点：屏幕 `(520,350)`；终点：`(616,398)`

## 3. 复现步骤与证据

1. 设置上述相机并等待 GlobeCamera 完成一帧。
2. 在 `(520,350)` 左键按下，保存 `screenToCartographic` 返回的地表点。
3. 逐帧移动到 `(520+8i,350+4i)`，每帧将保存的地表点重新投影。
4. 修复前最终投影为约 `(604.26,397.53)`，相对鼠标 `(616,398)` 漂移约 `11.75px`；无浏览器/GPU 报错。

## 4. 定位过程与根因

原 `pan3D` 只根据椭球交点的经纬角分别计算 `deltaPhi` 和 `deltaTheta`，再调用 `rotateRight`/`rotateUp`。在球体上该近似可工作，但 WGS84 椭球的不同半径会让经纬角分解不能精确把 `p1` 旋回 `p0`，误差随拖动帧累积。

Cesium 的无约束 trackball 分支直接使用 `axis = cross(p0,p1)` 与 `angle = acos(dot(p0,p1))` 的精确旋转；这正是当前路径缺失的校正。

## 5. 修复过程

- 增加预分配的 trackball 旋转轴。
- 每帧先将 `p0/p1` 归一化，按 Cesium 精确轴角旋转相机；两点退化重合时保留原有极区经纬角分支作为兜底。
- 不创建帧级对象，不改变现有拾取缓冲生命周期。

## 6. 修复验证与回归

已执行：

- `npm test -- --run tests/camera/camera-3d.test.ts tests/camera/camera-anchor.test.ts tests/camera/globe-geometry.test.ts`：通过，35 个测试通过。
- `npx tsc --noEmit`：通过。
- `git diff --check`：通过。
- `TEST_BASE_URL=http://127.0.0.1:3010 node --experimental-websocket tests/browser/verify-globe-interaction.cjs`：通过全部原有场景、地平线场景、近地面碰撞场景和新增左键拖拽场景；12 步拖动最大锚点漂移 `0.3541px`，浏览器/GPU 错误为空。

## 7. 结论与后续状态

左键地表锚点拖拽已修复并通过单元、类型和真实 WebGPU 回归。本记录只覆盖这一拖拽路径。
