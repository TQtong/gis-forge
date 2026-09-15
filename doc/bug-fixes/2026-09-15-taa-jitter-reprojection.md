# TAA 抖动历史采样未补偿前后帧偏移

## 1. 问题概述

- 发现日期：2026-09-15；状态：已修复并验证。
- 影响模块：TAA WGSL 历史采样；启用 Halton 投影抖动后，静止地球和天空无法稳定收敛。
- 预期行为：G-buffer 速度保持未抖动语义，同时 TAA 在历史采样时补偿前后帧的像素抖动；天空方向历史可在无几何法线时参与重建。
- 实际行为：TAA 只使用未抖动速度，忽略前后 jitter 差；天空 `normal.a=0` 被无条件拒绝，静止帧每次都回落当前样本。

## 2. 复现环境与前置条件

- 修复前版本：Halton 投影抖动接入后的工作树（`computeGlobeTAAJitter` 已启用）。
- Windows、Chrome 原生 WebGPU（`--enable-unsafe-webgpu`），1280x720、device pixel ratio 1。
- 北京 `[116.3974,39.9093]`、海拔 8000 m、pitch -10°；云和光学关闭、TAA 开启。
- 命令：`$env:TEST_BASE_URL='http://127.0.0.1:3011'; node --experimental-websocket tests/browser/verify-globe-physical-atmosphere.cjs`。

## 3. 复现步骤与证据

1. 启动 `tests/browser/globe-physical-atmosphere.html` 并运行验证器。
2. 在 `physicalTAA()` 中提交两帧静止相机，读取 `renderer.targets.hdr`。
3. 修复前 `sceneVersion` 连续为 `68,68`，但静止帧 HDR 最大差异为 `0.0970458984375`，触发稳定性断言；无 GPU 或控制台错误。

## 4. 定位过程与根因

1. 版本诊断排除了后处理链反复递增场景版本；前一项幂等修复已使版本稳定。
2. 几何速度约定是“上一帧未抖动 UV - 当前帧未抖动 UV”，而 TAA shader 直接将它加到当前的抖动屏幕 UV，少了 `(previousJitter-currentJitter)/viewport`。
3. 天空没有有效几何法线 alpha，shader 的 `normal.a>0` 条件使天空历史永远失效，放大了每帧抖动差异。

## 5. 修复过程

- TAA 帧 uniform 从 12 扩为 16 个 float，追加上一帧物理像素 jitter。
- 历史 UV 现在统一加上前后 jitter 的屏幕归一化差；几何仍消费原有未抖动速度。
- 深度均为背景时允许方向历史参与重建，几何像素仍要求有效法线 alpha；深度/法线邻域约束保持不变。

## 6. 修复验证与回归

- `npx tsc --noEmit`：通过。
- 同一原生 WebGPU 验证器：静止 TAA 差异降为有限阈值内，关闭/重新开启路由、相机移动、云、光学、物理大气、设备恢复和销毁均通过；GPU/console 错误为空。

## 7. 结论与后续状态

已解决并通过静止与相机移动回归。历史采样继续遵循未抖动速度契约；若以后新增抖动维度，必须同步更新历史 UV 补偿与天空方向分支。
