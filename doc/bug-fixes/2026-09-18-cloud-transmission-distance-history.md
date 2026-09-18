# 云历史只保存颜色且半分辨率 MRT 尺寸错误

## 1. 问题概述

- 发现日期：2026-09-18
- 当前状态：已修复并通过真实 WebGPU 回归。
- 影响模块：`globe-cloud-pass`、云 WGSL 输出与云历史下采样。
- 用户可见影响：云的时域重建只有颜色历史，无法用透射率和代表性云距离拒绝跨云边缘、云层高度变化或风移动后的陈旧样本；云层容易出现拖尾、边缘混合和云下/云内不稳定。
- 预期行为：云应独立维护颜色、透射率和代表性距离三条历史，先在云 pass 内完成保守重建，再交给场景 TAA。

## 2. 复现环境与前置条件

- 修复前基线：`468778d` 及其工作区后的云颜色历史实现。
- 启动命令：`npm run dev -- --host 0.0.0.0 --port 3010`。
- 浏览器：Codex 内置 Chromium，原生 WebGPU。
- 入口：`http://localhost:3010/`。
- 视口：浏览器验证固定为 `1280×720` 物理像素，DPR 为 1；应用默认 Globe 3D、中档云质量。
- 参考项目：`D:\my\explore\three-geospatial\packages\clouds`，其中云效果使用体积积分和独立云数据进行时域稳定。

## 3. 复现步骤与证据

1. 打开应用并等待 Globe 3D、云和 TAA 状态为 `ready`。
2. 在固定昼间、日落和轨道视角之间切换，或改变相机/风参数，让云边缘和地表遮挡发生变化。
3. 修复前检查 `globe-clouds`：`historyTextures` 只有 `color`，`cloudResolveHistory` 只比较颜色邻域并固定混合权重，无法识别透射和云前沿变化。
4. 第一次接入三条历史时，直接把半分辨率历史 view 作为主云全屏 MRT 的附件，浏览器立即报告：

   `The color attachment ... size (width: 640, height: 360) does not match the size of the other attachments (width: 1280, height: 720).`

   这证明半分辨率历史不能直接与全分辨率输出放在同一个 render pass。

## 4. 定位过程与根因

1. `src/packages/extensions/src/globe-cloud-pass.ts` 原先只声明 `rgba16float` 的颜色历史；主云 pass 与历史 pass 之间没有传输和距离通道。
2. `src/packages/gpu/src/wgsl/style/globe-clouds.wgsl` 原先只返回颜色，历史 resolve 无法区分“无云/远距离”和“当前有云/近距离”。
3. 云移动或穿过地表/云边缘时，固定颜色权重会把上一帧不相容样本混入当前结果，导致时域拖影。
4. 半分辨率历史的第一次实现把不同尺寸的 texture view 直接放进同一 MRT；WebGPU 要求同一 render pass 的所有 color attachment 尺寸一致，因此触发验证错误。

## 5. 修复过程

1. 在 EP5 pass 中声明两个全分辨率中间纹理：`r16float transmission` 与 `r16float distance`；主云 render pass 现在写入 HDR 颜色加这两个中间结果。
2. 扩展独立历史为三个半分辨率通道：`rgba16float color`、`r16float transmission`、`r16float distance`，由 `TemporalHistory` 统一负责双缓冲、失效和释放。
3. 增加独立的历史下采样 render pass，将三个全分辨率输入同时写入三个同尺寸的半分辨率目标，避免跨尺寸 MRT。
4. 云 WGSL 输出 `CloudOutput` 的三个位点：颜色、透射率和首个有效云距离；无云路径写入透射率 `1` 和空距离哨兵值 `60000 km`。
5. `cloudResolveHistory` 只有在当前/上一帧透射率相容且代表性距离相容时才混合历史，并对邻域颜色执行保守钳制；这一步仍不宣称已经完成风位移重投影或独立 Beer shadow map。
6. 主 pass 不再以输出颜色作为缺失中间纹理的回退；没有全分辨率 transmission/distance 中间纹理时显式抛出结构化 `GeoForgeError`。

## 6. 修复验证与回归

- `npx tsc --noEmit`：通过。
- `npm test -- tests/effects/globe-cloud-pass.test.ts tests/components/effects-presets.test.ts`：通过，7 项测试；同时锁定三条历史与两条全分辨率中间纹理声明。
- 真实 WebGPU：

  `$env:TEST_BASE_URL='http://127.0.0.1:3010'; node --experimental-websocket tests/browser/verify-globe-physical-atmosphere.cjs`

  结果：`PASS: native physical atmosphere scenes and disposal`；`gpuErrors=[]`、`errors=[]`、云 `zeroMax=0`，低/中/高云 GPU timing 中位数分别为 `3.823616 ms`、`4.401152 ms`、`6.459392 ms`；云影差异 `0.483642578125`，光束差异 `0.5037841796875`。
- 浏览器重新加载 `http://localhost:3010/` 后，云 pass 状态为 `ready`，每帧包含主云 MRT 与历史下采样两个 render pass，无尺寸验证错误。

## 7. 结论与后续状态

三条云历史和全分辨率到半分辨率的资源链路已经修复并验证。该记录只解决云历史数据契约和 WebGPU 附件尺寸错误；参考项目级别的云形态、风位移重投影、独立云 Beer shadow map、完整体积阴影及示例地表视觉质量仍在 S3 后续任务中，不能据此宣称三维特效整体完成。
