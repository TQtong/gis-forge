# 2.5D 多个栅格图层分别消耗整帧地形预算

## 问题概述与环境

2026-12-15，审查反馈。Windows，Node.js 22.23.2，基线 `ad138f1`。同一地图上的多个栅格都使用同一高程服务，预期新建和重建合计每帧至多六块。测试固定视口 1024 × 512 CSS 像素，DPR 1，中心 [−180°, 0°]，zoom 4，pitch 和 bearing 0°。由正交覆盖给出固定测试集合，调用 2.5D 的统一地表绘制分支，影像共用已加载的第 0 级纹理，高程源为 50 米。

## 复现步骤

1. 执行 `npm test -- tests/camera/raster-world-copies.test.ts --maxWorkers=1`，以模拟 WebGPU 设备及网络运行两个真实图层。
2. 分别更新两个栅格图层，使用同一个绘制通道编码。每帧递增高程源版本，持续四帧，并统计两个图层的高程采样次数。

首次运行回归，第一帧实际采样 50,700 次，超过共享上限 25,350 次。

## 定位过程与根因

[原预算修复](2026-12-15-terrain-mesh-budget.md) 在每个 `RasterTerrainSurface` 内独立重置六块额度。多个栅格叠加时，所有图层都拥有完整额度。即使共享一个递减计数器，绘制顺序靠前的图层仍可能在 DEM 持续更新时耗尽额度。

## 修复过程

1. 每张 Map25D 创建独立的 `TerrainMeshBudget`，通过栅格包入口和 `setTerrainSource` 注入。未接入地图的单个地表仍使用相同的六块上限。
2. 各图层更新时先根据可见性、几何缓存和数据源版本登记实际需求。场景开始编码时根据同一个 `GPURenderPassEncoder` 分配本帧额度，相机对象复用不影响帧识别。
3. 轮转时每层一次分一块，仍需处理的图层移到队尾，未轮到的保留至下次分配。移除图层或更换预算对象时清除登记。绘制仍按照原顺序，每层分别保留旧几何或共享平地过渡。

## 验证与结论

相同输入下，连续四帧每层各采样 12,675 次，合计 25,350 次。13 个持续有需求的对象在 3 帧内均获配额，反序领取、同通道重复领取、需求不足、移除以及独立地图隔离测试通过。

`npm test -- tests/camera/raster-world-copies.test.ts tests/camera/terrain-stability.test.ts tests/camera/terrain-mesh-budget.test.ts tests/camera/terrain-world-copies.test.ts --maxWorkers=1`，4 文件 33 项通过。`npm run check:deps` 扫描 368 个文件，无违规。`git diff --check` 通过。同一地图使用当前单场景通道时可共享六块预算。计数在模拟 GPU 命令接口下完成，未验证浏览器多图层画面及真实 GPU 帧时间。
