# 2.5D 地形动画暂停后查询高程领先于画面

## 问题概述及环境

2026-12-15，审查反馈。Windows，Node.js 22.23.2，基线 `c549ead`，2.5D，中心 [115.8557°, 39.913°]，zoom 13，pitch 0°，bearing 280.5°，1560 × 1200 CSS 像素，DPR 1。使用模拟 GPU 命令和覆盖全球的已就绪高程源，时间由测试控制。预期查询结果与最近绘制的高度相同。

## 复现步骤

1. 运行 `npm test -- tests/camera/terrain-stability.test.ts --maxWorkers=1`。
2. 先绘制 0 米平地，将高程源切换为 100 米，在过渡起点编码一帧。
3. 推进 125 ms 不绘制，查询高程，再恢复绘制。暂停时应保持 0 米，恢复后为 50 米。

修复前定向回归失败，暂停 125 ms 时实际返回 50 米，期望 0 米。

## 定位过程与根因

`RasterTerrainSurface.encode` 把本帧进度写入 Uniform。查询和更换目标高程时却用当前时间重新计算进度，暂停期间同一份已绘制几何会产生不同的查询结果。

## 修复过程

在 `drawIndexed` 后保留这次写入 Uniform 的 f32 进度。三角形查询和中途更换目标均复用该进度。已有动画和预算回归在对应时刻显式编码一帧，保留原有插值高度断言并增加无新帧时的断言。

## 验证结果与结论

`npm test -- tests/camera/terrain-stability.test.ts tests/camera/terrain-mesh-budget.test.ts --maxWorkers=1`，2 文件 11 项通过。`git diff --check` 通过。暂停 125 ms 查询仍为 0 米，恢复后为 50 米。再次暂停后直接更换 200 米目标，从最近绘制的 50 米接续，250 ms 后编码返回 200 米。命令接口与查询回归通过。未验证浏览器真实后台暂停和 GPU 画面，以上为受控时钟与模拟设备实验。
