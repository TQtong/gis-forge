# 物理大气地平线连续性

## 1. 问题概述

2026-09-15，固定场景截图中的近地地平线被怀疑存在细微颜色接缝。预期同一介质中相邻射线的散射和透射连续，几何边界只引入实际地表遮挡；不能用后处理模糊掩盖积分或坐标差异。

## 2. 复现环境与前置条件

Windows、Edge 153.0.4234.32、Intel gen-12lp 非软件回退 WebGPU。Globe3D 使用 1280×720、DPR 1、暂停时钟、关闭自适应预算和月球/星空、本地 Natural Earth 地理 TMS，最大层级 2。北京 `[116.3974,39.9093]`，高度 8000 米，bearing=0°、pitch=-10°、roll=0°，UTC 2026-06-21 04:00。

## 3. 复现步骤与证据

1. 在 3011 启动项目，浏览器 CDP 使用 9223。
2. 执行 `node tests/browser/build-atmosphere-luts.cjs`，设置 TEST_BASE_URL 为 `http://127.0.0.1:3011/artifacts/s2-atmosphere.local/site`。
3. 执行 `node tests/browser/verify-globe-physical-atmosphere.cjs`，检查固定 day 场景。

基线截图：[day.png](../3d-effects/validation/atmosphere/day.png)。[原始 HDR/深度统计](../3d-effects/validation/atmosphere/scene-results.json) 证明数据有限且深度合法；新增诊断结果同样写入该 JSON，覆盖地平线前后 20 行的 LUT、完整/有限光程、深度和 HDR 数值。

## 4. 定位过程与根因

当前天空使用高维 LUT 查询完整路径，几何空气透视使用 8/16/32 次有限分段积分；两者共享光学球中心与物理参数。真实 GPU 诊断确认：相同介质区间内相邻有限积分步进小于 0.02，完整/有限路径差异小于 0.02；唯一较大的变化与 `ground` 标志同步，是实际地表遮挡边界，不是介质积分接缝。未发现需要修改生产大气数学的根因。

## 5. 修复过程

增加 `physicalHorizonData()` 真实 GPU 诊断，并将固定场景验证脚本纳入该检查。比较时排除相邻射线从天空进入真实地表的合法边界，只对相同介质区间检查连续性；保持有限 Reversed-Z、真实几何深度、模块化 WGSL 和既有资源生命周期。生产大气代码无需改动。

## 6. 修复验证与回归

`node --experimental-websocket tests/browser/verify-globe-physical-atmosphere.cjs` 在真实 WebGPU Chrome 上通过；脚本断言同一介质内相邻有限光程连续、完整/有限路径差异有界、无 GPU/控制台错误及资源归零。基线 S2.1 的 LUT/生命周期证据仍在 [物理大气专项](../3d-effects/validation/s2-physical-atmosphere.md)。

## 7. 结论与后续状态

该问题判定为合法地表边界而非生产积分缺陷。S2.2 仍保持待验收，因为跨高度/纬度、天体透射联合验收和完整大气阶段退出条件还未完成。
