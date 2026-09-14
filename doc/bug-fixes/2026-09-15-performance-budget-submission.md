# 性能预算未接入生产提交且混淆 CPU/GPU 时间

[返回规范](./README.md) · [管线方案](../3d-effects/02-rendering-pipeline.md)

## 1. 问题与基线

2026-09-15，问题基线 `9513823`，本次父提交 `0400d47`。状态：已修复并验证。原 PerformanceManager 未被生产 Globe 调用，也没有真实降级能力注册；固定动作中的 postprocess id 不能证明任何实际通道已关闭。

原实现拒绝 GPU 时间大于 CPU 编码时间的样本，并以 frameDurationMs 减 gpuDurationMs 推算 JS 时间。生产 WebGPU 分别测量 CPU 编码与 GPU timestamp，两者并行且可以跨帧，不能相减。没有 GPU 计时时，原实现也跳过 JS 4 ms 预算。

## 2. 复现方式

给 createPerformanceManager.evaluate 连续输入 `{frameDurationMs:2,gpuDurationMs:15,drawCallCount:1,triangleCount:1}`，预期 30 个超预算样本后降级，原实现会直接以 CONFIG_INVALID_STATS 拒绝。没有 GPU 时间的 5 ms CPU 样本也应触发 JS 预算，而不是因为低于 16.67 ms 就判为达标。

原生复现/验收环境：Windows、Edge 153.0.4234.32、Intel gen-12lp 非 fallback WebGPU；北京经纬度 `[116.3974,39.9093]`、海拔 20000000 米，UTC 2026-06-21T04:00:00Z、暂停时钟，257 × 191、DPR 1，基础天空/大气关闭、影像最大级别 0。

1. 构造 draw 预算为 5、时间预算为 1000 ms 的 Globe，注册发出 10 次真实 draw 的 EP5 测试通道。
2. 等待实际 setup 成功，逐次执行生产帧并等待提交与 timestamp 读回；没有向生产管理器注入假样本。
3. 观察第 30 个超限样本之后，是否停止 EP5、回到基础输出并释放尺寸附件；继续 60 个达标样本观察恢复。
4. 以 draw 预算 1 重复，检查后续输出缩放、实际深度附件尺寸、拾取和设备恢复。完整命令及脚本见 [专项验收](../3d-effects/validation/s1-performance-budget.md)。

## 3. 定位与根因

通过 `git show 9513823:src/packages/runtime/src/performance-manager.ts` 核对了 `gpuDurationMs > frameDurationMs` 拒绝分支和 `frameDurationMs - gpuDurationMs` 估计分支；它们与生产 RenderStats 的独立 CPU/GPU 测量含义矛盾。搜索生产入口未发现预算调用。另确认 TextureManager.stats.totalBytes 来自共享 tracker，不能用来汇总单个 EP5 的实际显存。

## 4. 修复过程

共享预算、样本及能力契约收敛到 L0，历史错误值保留并统一为 GeoForgeError。管理器使用独立测量、帧号去重和 30/60 样本迟滞；GPU 缺失或计数不完整时不据此宣称可恢复。实际能力应用成功才进入栈，失败保留状态，撤销按依赖反序执行。

L2 增加复用输出样本；L3 GlobePerformanceController 注册真实 EP5 门与 0.75/0.5 缩放，L6 接入原有帧循环。预算门不调用用户 setter，恢复尊重期间的新目标。物理尺寸最少 1 像素，Viewport 同时检查 CSS 尺寸和 DPR，避免舍入后尺寸相同而保留过期信息。

L3 资源作用域记录所属 id，再从权威 L1 tracker 读取字节数；L2 的 HDR B 按实际句柄去重。L5 上报当前所有者状态，L4 合并最后提交的通道测量，Globe 新增真实 getEffectsStats 和 performance 控制入口。预算释放按 queue 完成处理，编码期间改变门会丢弃整帧，设备恢复先撤销旧预算再重建资源。

## 5. 验证与回归

预算、统计与汇总测试 20 项通过；完整 `npm test` 为 54 文件 / 566 项。类型、生产构建、依赖边界、包体预算全部通过。

真实新专项 8 项：效果 draw 10 → 0 → 10，所属字节 983568 → 32 → 983568，输出恢复至已读回的线性 HDR 0.25；缩放后附件为 193×143、129×96，CSS 保持 257×191，地理拾取正常。29 个稳定帧没有新增纹理，每帧仍为一次提交。设备旧代次与最终资源均为 0，无未捕获 GPU 错误。新增专项及既有历史、EP5、时钟、设备回归合计 53 项通过，实际 React 应用 50 次切换通过。证据、源文件哈希、实际预算和失败重跑说明统一保存在 [验收记录](../3d-effects/validation/s1-performance-budget.md)。

## 6. 结论与边界

预算已经作用于真实生产通道与附件，并且统计反映实际状态。任意 EP5 未声明效果采样档位时报告 effectiveQuality=null；当前缩放使用 renderScale 单独表达，不能冒充尚未实现的云质量。当前结果完成 S1 基础，不代替 S2—S6 全套效果及三档性能验收。
