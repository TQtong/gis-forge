# 时域历史 Resize 失败后回到原尺寸未重建

[返回规范](./README.md) · [管线设计](../3d-effects/02-rendering-pipeline.md)

## 1. 问题概述

2026-09-15，S1 独立历史接入过程中发现的新边界，影响 L5 PostProcessChain 的尺寸缓存。状态：已修复并通过原生验证。尚未发布的本次实现以 `ee0686b` 为父提交，最终修改可从本记录 Git 历史追溯。

时域通道的 Resize 回调失败后，宿主释放了未就绪历史，却保留旧的成功宽高。如果容器立即回到该旧尺寸，prepare 可能跳过重建，后续 begin 访问没有纹理的历史，导致整帧失败。预期是重新分配完整历史并以无效历史开始首帧。

## 2. 环境与复现

Windows、原生 WebGPU 浏览器；运行 [原生历史入口](../../tests/browser/globe-temporal-history.html)。Globe 位于北京 `[116.3974,39.9093]`，高度 20000000 米，固定 UTC 2026-06-21T04:00:00Z、暂停时钟、DPR 1；场景历史为全分辨率，云历史为半分辨率。

1. 在 257 × 191 输出上成功提交两个时域通道。
2. 将输出改为 259 × 193，并让云通道 onResize 抛出 `injected-history-resize`。该通道被隔离，基础和前序通道继续提交。
3. 恢复回调并立即将输出改回 257 × 191。
4. 检查云通道重新调用 onResize、生成 129 × 96 历史、首帧拒绝旧值，实际 GPU 颜色重新从 0.5 开始。

## 3. 实际复现与根因

PostProcessChain.resize 的 catch 释放 entry.history，但没有重置 entry.width / entry.height。尺寸缓存和资源状态因此不再一致。修复应同时清除已就绪尺寸，让后续 prepare 在任何尺寸上重新执行完整准备；不能靠重试 begin 或把无资源状态标成有效来规避。

新增原生用例后，在恢复 257 × 191 的 draw 处实际失败，抛出 `GeoForgeError: Postprocess encoding failed; discard this frame.`。失败从历史 begin 经 EP5 错误边界传播，整帧没有提交。其余原有十项历史专项在加入此序列前均已通过，定位到失败 Resize 与尺寸缓存之间的状态不一致。

## 4. 修复过程

在 [PostProcessChain](../../src/packages/extensions/src/postprocess-chain.ts) 的 Resize catch 中，释放历史时同步将该 entry 的 width/height 清零。下次 prepare 必须重新分配完整双缓冲，并通知通道 onResize。原中间纹理的回滚和错误隔离继续生效；不让失败通道进入图，不更改旧 execute 签名。

## 5. 修复验证与结论

Windows、Edge 153.0.4234.32、Intel gen-12lp，非 fallback WebGPU。相同序列现已通过：云历史重建为 129 × 96，历史 valid=false，GPU 颜色返回 0.5，随后可连续采样。整个原生历史专项 11 项通过，未捕获 GPU 错误为 0，最终资源与 RAF 均为 0。

命令与完整结果见 [S1 历史验收](../3d-effects/validation/s1-temporal-history.md)；该报告还记录了 550 项测试、生产构建、依赖边界、包体门禁，以及 EP5/时钟/设备恢复共 34 项原生回归。修复前后的测试使用同一断言，没有跳过恢复原尺寸步骤或降低像素精度。此缺陷已解决，TAA 和云重建算法继续按各自阶段实施。
