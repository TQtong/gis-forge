# 后处理每帧开关导致 TAA 历史失效

## 1. 问题概述

- 发现日期：2026-09-15；状态：已修复并验证。
- 影响模块：`PostProcessChain`、Globe3D 内置 TAA；用户可见影响是静止地球在启用非零投影抖动时每帧变化，TAA 无法收敛。
- 预期行为：连续帧目标开关不变时，后处理图版本和时域历史保持连续。
- 实际行为：Globe 帧循环重复调用 `setEnabled('globe-taa', true)`，导致版本每帧递增，历史每帧都被当作场景变化而拒绝。

## 2. 复现环境与前置条件

- 修复前工作树版本：TAA 与 Halton 投影抖动接入后的未修复版本。
- Windows、Chrome 原生 WebGPU（`--enable-unsafe-webgpu`），1280x720、device pixel ratio 1。
- 入口：`tests/browser/globe-physical-atmosphere.html`，北京 `[116.3974,39.9093]`，海拔 8000 m，pitch -10°，TAA 开启、云与光学关闭。
- 启动命令：`$env:TEST_BASE_URL='http://127.0.0.1:3011'; node --experimental-websocket tests/browser/verify-globe-physical-atmosphere.cjs`。

## 3. 复现步骤与证据

1. 启动 Vite 开发服务器并运行上述原生 WebGPU 验证器。
2. 在 `physicalTAA()` 中连续提交两帧静止相机，并读取 `hdr` 输出。
3. 修复前最大静止帧差异超过 0.01，触发 `Static TAA history produced unstable HDR output`。

失败堆栈来自验证器 `physicalTAA` 的静态稳定性断言；同时检查发现 TAA 的 `historyValid` 始终不能跨帧保持。

## 4. 定位过程与根因

1. 非零抖动已确认正确写入几何投影，故帧差异不是固定矩阵或 GPU 编译错误。
2. `Globe3D._renderFrame()` 每帧调用 `PostProcessChain.setEnabled()`。
3. 原实现无论目标是否变化都执行 `revision++`；该版本被纳入 `sceneVersion`。
4. `TemporalHistory.begin()` 看到连续帧 `sceneVersion` 不同，按 `scene` 失效历史，因此每帧只能使用当前抖动图像。

## 5. 修复过程

- 在 `PostProcessChain.setEnabled()` 中先比较 pass 当前状态和已记录目标；两者均与请求一致时直接返回，不递增版本、不触发回调。
- 目标真正变化时仍走原有 `safeExecute`、版本递增、关闭时历史释放路径，保留错误隔离和资源生命周期语义。

## 6. 修复验证与回归

- `npx tsc --noEmit`：通过。
- 原生 WebGPU 验证器：修复后通过；TAA 静止帧差异 `0`，历史拥有者显存约 `36,864,048` 字节，关闭后 effect draw 从 `2` 降为 `1`，重新开启恢复为 `2`，相机移动输出非有限值计数 `0`。
- 同一验证器的物理大气、云、光学、地平线、EP5 顺序、设备恢复和销毁检查均通过，GPU/console 错误为空。

## 7. 结论与后续状态

已解决并通过原场景及相邻 GPU 回归。后续若新增每帧配置门控，必须保持幂等，不得把无变化的目标写成场景版本变化。
