# 日落与夜景云层过曝

## 1. 问题概述

- 发现日期：2026-09-20
- 当前状态：已修复并通过真实 WebGPU 回归。
- 影响模块：`src/packages/gpu/src/wgsl/style/globe-clouds.wgsl`。
- 用户可见影响：日落和夜景预设中，太阳已经低于地平线时云层仍显示为高亮纯白斑块，与参考项目的低亮度云层不一致。
- 预期行为：云的太阳散射和天空补光应随采样点的太阳高度衰减；夜间不应继续使用白天的直射光强度。

## 2. 复现环境与前置条件

- 入口：`http://localhost:3010/`。
- 模式：Globe 3D，物理大气和体积云开启，medium 画质，1280×720，pixelRatio=1。
- 预设：选择“日落”（Alt 8 km，UTC `2026-06-21T11:35:00Z`）或“夜景”（Alt 8 km，UTC `2026-06-21T16:00:00Z`）。
- 参考实现：`D:\my\explore\three-geospatial\packages\clouds` 的 `getCloudsSunSkyIrradiance` 和太阳方向光照路径。

## 3. 复现步骤与证据

1. 启动 `npm run dev -- --host 0.0.0.0 --port 3010`。
2. 在三维特效面板选择“日落”，等待相机定位和资源稳定。
3. 记录画面：云层覆盖地平线和下半部分，许多云块接近纯白，背景太阳已贴近地平线。
4. 选择“夜景”并等待稳定帧：黑色背景上仍有高亮白色云块。

预期是太阳低于云层接收点时直射项快速减弱，夜间云层只保留与环境/月光一致的低亮度轮廓。

## 4. 定位过程与根因

`cloudSunSkyRadiance()` 使用固定的 `sunMultiple` 和固定天空补光。虽然 `sunFacing` 被用于缩放白天颜色，但在太阳完全位于地平线下时仍保留了较大的常量太阳项和白天级环境项。该函数没有把太阳高度转换成日照可见度，因此夜间的体积分段仍可积累足以被 HDR 映射为白色的辐射。

## 5. 修复过程

在 `cloudSunSkyRadiance()` 中引入由 `sunFacing` 得到的有界太阳可见度：直射项乘以该可见度，天空补光在日间值和低强度夜间值之间混合。保留云层高度、Beer 透射和多重散射计算，只衰减错误的日照源项，避免改变云密度或遮挡区间。

## 6. 修复验证与回归

- `npx tsc --noEmit`：通过。
- `npm run build`：通过。
- `node tests/browser/verify-globe-physical-atmosphere.cjs`：通过；覆盖 space/day/sunset/night/orbit/north/south/dateline、云层质量、云阴影、光柱、TAA、雾效及设备恢复，控制台/GPU 错误为空。
- 真实 WebGPU 夜景帧的 HDR 最大值为 `0.0143280029296875`，日落帧为 `17024`；太阳低于地平线时直射项已消失，夜景仅保留低强度环境轮廓。
- 云层质量 GPU 中位数为 low `1.369088 ms`、medium `2.03776 ms`、high `2.551808 ms`，质量与成本单调递增。
- 真实截图：`.tmp-light-夜景.png`、`.tmp-light-日落.png`、`.tmp-light-建筑阴影.png`。

## 7. 结论与后续状态

修复只针对太阳高度导致的夜间云源项过曝；完整云多重散射、月光联合照明和设计文档中的综合 S3/S6 验收仍需在接入真实大气辐照度 LUT 时继续扩展。
