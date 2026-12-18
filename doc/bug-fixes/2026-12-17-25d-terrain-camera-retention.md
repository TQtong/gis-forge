# 2.5D 相机移动期间地形短暂空白

## 1. 问题概述

- 发现日期：2026-12-17
- 当前状态：已修复地形表面先压平再加载的问题，并完成自动化回归，真实远程 WebGPU 回归未执行
- 影响模块：`layer-tile-raster` 的统一 2.5D 地表覆盖调度
- 用户可见影响：相机平移到新覆盖范围时，目标影像可能先到达，地形网格尚未到达就绑定共享零高程网格，画面出现旧地形被压平后再突然抬升。
- 预期行为：新瓦片尚未就绪时，继续显示上一帧已经可渲染的地表，随后再原子切换到新覆盖。

## 2. 复现环境与前置条件

- 代码版本：修复前工作树提交 `3bdef6a`
- 启动方式：`npm run dev`
- 模式：2.5D，透视相机，统一栅格地形表面
- 视口：测试使用 `1024 × 512` CSS 像素，像素比例 1
- 数据：可延迟返回或暂时失败的 XYZ 影像请求，地形源返回有限高程范围
- 浏览器要求：支持 WebGPU。确定性回归使用 RasterTileLayer 的 GPU 边界测试桩

## 3. 复现步骤与证据

1. 加载区域 A，等待其影像和地形表面完成。
2. 在请求尚未返回的情况下将 2.5D 相机移动到区域 B。
3. 观察移动后的首帧和后续等待帧。
4. 修复前，`RasterTileLayer.onUpdate()` 在存在 `terrainSource` 时无条件把 `currentVisibleTiles` 替换为新覆盖集合。新覆盖没有可用影像时集合为空，地表编码被跳过，直到请求完成才重新绘制。

该时序由新增回归测试固定，测试会延迟区域 B 请求，并在请求完成前断言可见地表仍存在。

真实浏览器脚本 `tests/browser/verify-terrain25d.cjs` 当前依赖仓库未安装的 Playwright，因此本次环境未执行真实远程 WebGPU 回归。

## 4. 定位过程与根因

排查了相机覆盖计算、影像缓存、地形网格预算和地形着色器。相机覆盖和地形网格已有父级过渡、跨级边界约束及空高程回退测试。根因位于 `RasterTileLayer.ts` 的可见集仲裁。

修复前条件为 `terrainSource !== null || gapCount === 0 || retainedVisibleTiles.length === 0`。统一地表存在时直接选择 `newVisible`，绕过了上一帧可渲染地表的保留路径。即使新影像已到达，`RasterTerrainSurface.prepareFrame()` 仍会把没有 DEM 网格的瓦片注册为平地，并在 `encode()` 中绑定 `this.flat`。于是相机移动会经历旧高程、零高程、真实 DEM 三个阶段。

## 5. 修复过程

保留已有新覆盖完整时的原子替换策略。当地形源存在且目标影像已到达但 DEM 网格缺失时，继续使用上一帧已经绑定真实高程的集合。冷启动仍允许共享平地作为占位。目标网格完整后在单帧替换，地形网格和边界约束保持原有生命周期。新增回归直接检查移动中间帧的 GPU 顶点缓冲仍为旧真实网格，禁止绑定平地缓冲。

本修复不新增固定裙边几何。当前统一地表使用共享边界约束和跨级边缘融合，相关裙边与 T 接缝测试继续作为回归依据。

## 6. 修复验证与回归

已执行：

- `npx vitest run tests/camera/raster-world-copies.test.ts`，34 项通过
- `npx vitest run tests/camera/terrain-mesh-budget.test.ts tests/camera/terrain-loading-gaps.test.ts tests/camera/terrain-loading-seams.test.ts tests/camera/raster-world-copies.test.ts`，62 项通过，包含影像先到而 DEM 延迟的移动回归
- 18 个地形、覆盖、旋转和统一地形回归文件，146 项通过
- `git diff --check`，通过
- `npm run build`，通过。构建只有既有的大 chunk 警告
- 初次全量地形回归发现旋转合并的重复绘制，已收紧为“新覆盖完全为空才保留旧面”，随后重新执行相关回归。

真实浏览器 WebGPU 回归在缺少 Playwright 的环境中标记为未验证。

## 7. 结论与后续状态

状态：已修复并通过确定性回归。修复提交由 Git 历史记录。真实浏览器 WebGPU 回归仍未验证，因为仓库未安装 Playwright，不能把自动化桩测试表述为实际画面验证。
