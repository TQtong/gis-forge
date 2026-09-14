# 生产渲染统计遗漏扩展与 GPU 时间

## 1. 问题概述

2026-09-15，状态：已修复并验证。Globe 原先的 drawCalls 仅手工累加基础绘制，EP5 的多次绘制未计入；旧 RenderStats 使用不可用的时间戳入口，不能提供设计要求的真实逐通道 GPU 时间。

## 2. 复现环境与前置条件

代码基线 `6e94364`，Windows、Edge 153.0.4234.32、Intel gen-12lp 原生 WebGPU，支持 timestamp-query。使用开发服务 3011 和 CDP 9223；复现入口为 `tests/browser/globe-postprocess.html`：固定测试几何、线性 HDR 输入约 0.299805，一个扩展内部包含运算与拷贝两个 Render Pass，另一个扩展包含一个 Render Pass。夹具不依赖底图网络请求。

## 3. 复现步骤与证据

1. 注册上述两个 EP5 扩展并等待初始化。
2. 比较实际编码的 draw 调用与 globe.renderer.drawCalls；后者仅在 Globe 内置回调中累加，遗漏三个扩展绘制。
3. 检查现有 RenderStats：beginGPUTimer 在编码器上探测 writeTimestamp，原生接口不提供该方法；ensureResolveBuffer 使用 QUERY_RESOLVE | MAP_READ，违反可映射缓冲的用途约束。

## 4. 定位过程与根因

Globe 未将统计接到 RenderGraph 的实际编码与提交点。RenderStats 的时间戳接口、缓冲用途和异步所有权不符合当前原生接口，也没有 destroy。应使用通道描述的 timestampWrites，并将 QUERY_RESOLVE | COPY_SRC 和 COPY_DST | MAP_READ 分为两个受管缓冲。接口依据：[GPUWeb 类型参考](https://gpuweb.github.io/types/interfaces/GPUComputePassTimestampWrites.html)、[Chrome 实现说明](https://developer.chrome.com/blog/new-in-webgpu-121)。

## 5. 修复过程

统计已接入 RenderGraph 的实际编码与提交点，观察 draw、间接绘制、bundle 和 dispatch；同一编码器内解析查询并复制到独立读回缓冲，提交后才映射。最多三组查询资源经 L1 和共享 tracker 管理；所有资源忙时跳过计时而继续绘制，查询容量和外部时间戳所有权不足时明确报告 incomplete。

Globe 根据适配器能力启用 timestamp-query，将统计器保持到渲染器销毁，并通过 EP5 Context 观察 bundle 记录。保留旧方法和 renderer 既有字段，新增逐通道冻结快照和可用性状态。失败编码不进入历史，迟到读回通过代次保护，map 失败报告原因并允许下帧恢复。销毁、设备丢失和部分分配失败均释放本次所属资源。

底层类型统一在 L0 定义。三角形/实例数只有显式注解才完整；外部不透明 bundle 无法得出准确 draw 总数时标明 drawCallsComplete=false。CPU 编码时长与实际 GPU 区间、显示帧率分别处理。

验证期间修正测试夹具的输入布局字段和第二设备的适配器获取方式，保持真实像素断言；深度回归发现的共享资源计量竞态另记于 [独立记录](./2026-09-15-depth-probe-resource-race.md)。

## 6. 修复验证与回归

`npm test` 通过 46 文件 / 488 项；类型检查、生产构建和依赖检查（319 个 TS 文件）通过，包体门禁 JS gzip 203.81 KiB / CSS 5.39 KiB 通过。

运行 `node --experimental-websocket tests/browser/verify-render-statistics.cjs`，13 个原生场景通过：绘制/计算计数、真实像素、计时、一次提交、复用、三帧在途、失败/重试、容量、旧接口、迟到历史、销毁和无 timestamp-query 的真实设备。GPU 错误为空，最终资源计量为 0。

生产 `verify-globe-postprocess.cjs` 的 7 个用例通过：原先遗漏的 3 次扩展绘制现在计入总计 6 次，各节点 CPU/GPU 结果可查询，五次主动编码失败均不发布新统计。MRT、五管线初始化、常驻资源和深度专项回归通过；七张固定截图与前一基线字节一致。执行条件、命令、数值、截图及源文件哈希见 [完整验证报告](../3d-effects/validation/s1-render-statistics.md)。

## 7. 结论与后续状态

统计遗漏和无效 GPU 时间戳链路已修复并通过原生验证。本项属于 S1 真实统计基础，仍需按完整效果 API 汇总生命周期、质量与预算；S1 及整体目标继续保持实施中。当前计时样本不替代 S6 三档性能报告。
