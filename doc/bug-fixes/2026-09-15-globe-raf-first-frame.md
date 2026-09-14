# Globe RAF 首帧负间隔

## 1. 问题概述

2026-09-15，接入共享帧上下文时发现：首帧时间戳早于初始化保存的 `performance.now()` 时，Globe 向时钟和相机传入负帧间隔。预期是渲染零间隔首帧；实际会触发时钟配置错误、暂停时钟，并在新增的严格帧校验处丢帧。当前状态：已修复并验证。

## 2. 复现环境与前置条件

代码基线 `f2e9c53`，以及本次尚未加入首帧修正的共享帧上下文工作区。Windows、Edge 153.0.4234.32、Intel gen-12lp、原生 WebGPU。生产 `_startFrameLoop` 使用 `Math.min((now - _lastFrameTime) / 1000, 0.1)`，没有下界。测试入口为 [globe-clock.html](../../tests/browser/globe-clock.html)，256 × 256、DPR 1、北京上空 20000000 米、UTC 2026-06-21T04:00:00Z、暂停时钟。

## 3. 复现步骤与证据

1. 创建 Globe，等待实际 GPU 初始化。
2. 捕获生产 RAF 回调，以比 `_lastFrameTime` 小 5 毫秒的时间戳调用首帧；设备、绘制、提交和读回全部使用真实 WebGPU。
3. 检查应提交一帧、时间保持不变、没有 API 错误。

修正前执行 `verify-globe-clock.cjs`，实际失败信息为 `RAF timestamp before initialization must render with zero delta`。同次自动运行的 `verify-globe-depth.cjs` 在首帧记录 `Invalid Globe effects time, version or clip distances.`，调用链为 RAF → Globe3D._renderFrame → GlobeFrameState.prepare。确定性测试验证了同一负间隔路径；没有将新增的严格校验放宽来绕过错误。

## 4. 定位过程与根因

手动正间隔的 EP5、帧图和时钟用例通过，自动 RAF 场景出现错误。检查原计时表达式发现只限制最大间隔。时钟的 `advance` 正确拒绝负间隔，但调用者随后继续把同一个负值送入渲染。这是调度输入问题，不能修改 UTC 或削弱帧上下文的非负时间约束。

## 5. 修复过程

[Globe3D](../../src/packages/preset-3d/src/globe-3d.ts) 将帧间隔限制在 `[0, 0.1]` 秒；计时基准取 `max(now, previous)`，避免下一帧补计初始化前的时间。零间隔仍渲染，不推进时钟、不触发暂停或错误。时间的真实溢出仍由原有结构化错误路径处理。

在现有生产 RAF 原生验证中新增首帧早到用例，保留全部既有日期、倍率、历史、太阳照明、视差和销毁断言。

## 6. 修复验证与回归

修正前的确定性失败已复现；修正后原生时钟 9 个用例通过，首帧正确提交、时间不变且没有错误。完整 512 项测试、生产构建、依赖/包体门禁、12 项 EP5、原帧图及七场景深度/拾取/交互回归均通过。命令、设备、截图和原始结果见 [共享帧验收](../3d-effects/validation/s1-frame-context.md)。

## 7. 结论与后续状态

保持有限反向深度、非负时钟倍率和严格帧校验。此修正处理初始化计时边界；自动设备恢复、完整特效和综合性能仍按 S1—S6 实施。
