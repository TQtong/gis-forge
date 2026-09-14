# 异步管线在缓存清空后复活

## 1. 问题概述

发现日期：2026-09-14；状态：已修复并验证。修复前 L2 PipelineCache 的渲染和计算异步编译没有请求去重及代次隔离，缓存 `clear()` 后旧结果仍能进入新缓存，旧编译的 finally 还能把清零后的 compilationQueue 减成负数。这会破坏 S1 的实例销毁、设备更换和编译失败生命周期。

## 2. 复现环境与前置条件

基础提交 `5802f8c`，Windows，Edge 153.0.4234.32、Intel gen-12lp、fallback=false 的原生 WebGPU。测试入口 `tests/browser/pipeline-cache-lifecycle.html`，Vite 3010 / CDP 9223。使用实际 ShaderAssembler 与 PipelineCache；通过控制原生编译 Promise 的交付时刻构造清空与编译完成的确定性竞态，每项原生完成都有明确 ready Promise。渲染和计算都输出到 L1 托管的 4×4 纹理，渲染使用深度 0.5 的已知三角形、depth32float、清屏 0、greater。此缓存专项不依赖经纬度或在线影像。

## 3. 复现步骤与证据

1. 对相同描述同时调用两次 `getOrCreateAsync`；当前只有已完成缓存，两个请求都会进入 GPU 编译。
2. 保持编译未交付，调用 `clear()`，观察计数清零。
3. 交付旧编译结果；当前方法无代次判断，直接 `renderCache.set`，其 finally 对清零计数执行减一。计算管线存在同样路径。

以上已由修复前调用链确认。修复后的相同交付次序、失败重试与实际 GPU 输出均已验证，结果见第 6 节。

## 4. 定位过程与根因

`getOrCreateAsync`、`getOrCreateComputeAsync` 没有 pending 请求表；`clear()` 只清已完成 Map 和统计，没有拒绝旧请求或隔离完成回调。两个异步 builder 始终写入耗时和进度，不能区分清空前后的工作。同步与异步竞争时，晚到的异步结果也可能覆盖已发布同步结果。

## 5. 修复过程

已通过共享 `requestPipeline` 管理两类管线的 pending 请求，并在开始编译前发布 pending 条目，使进度回调中的重入调用也能得到正确所有权。同 key 未完成请求共享一次编译；清空以 `GPU_RESOURCE_DESTROYED` 立即拒绝旧等待者。原生 GPU 编译无法由该接口取消，其晚到成功结果只释放引用或调用兼容的销毁方法；晚到失败由已安装的处理器接收，不产生未处理 Promise 拒绝。

完成回调同时检查缓存代次与 pending 条目身份，不能删除新代次同 key 请求、覆盖新缓存、发送旧完成/失败进度或改变新统计。同步管线先发布时，较早的异步请求复用该已发布对象。编译开始回调中发生 clear 时，不再启动旧原生工作。

异步输入、模块/布局创建和原生编译失败使用 `GeoForgeError`；原生 Error 保留在 cause 中。失败删除 pending 所有权，后续相同描述可重试。`warmup` / `autoWarmup` 也遵守代次取消，取消后不会继续启动下一条描述；autoWarmup 仍可跳过当前代次单条普通编译失败。进度回调清空所有者也会终止批量预热。

统计文档明确为当前代次的实时只读视图；需要持久证据时用 `{ ...cache.stats }` 获取快照。此次没有改变顶点布局、绑定描述、MRT 或 Globe 初始化入口。

## 6. 修复验证与回归

实际执行结果：

| 检查 | 结果 |
| --- | --- |
| `npx vitest run tests/gpu/pipeline-cache-lifecycle.test.ts` | 16 项确定性测试通过：两类管线去重、取消、旧成功/失败、同 key 新代次、原因保留、重试、同步竞争、回调重入、非法输入和两种预热取消 |
| `node --experimental-websocket tests/browser/verify-pipeline-cache-lifecycle.cjs` | 两类管线各 5 次实际原生编译，去重/取消/失败重试通过；6 次完整 RGBA 读回各核对 16 像素，渲染深度全部为 0.5 |
| `node --experimental-websocket tests/browser/verify-globe-shader-assembly.cjs` | 主表面 8 个像素场景、模板缓存身份与持久化预热回归通过 |
| `npm test` | 41 个文件 / 462 项测试通过 |
| `npm run build` | TypeScript 与生产构建通过 |
| `npm run check:deps` | 310 个 TS 文件，零分层违规 |
| `npm run check:bundle` | JS gzip 184.80 KiB / 350，CSS 5.38 KiB / 15，通过 |

原生失败使用有效 WGSL 加不存在的入口名，驱动实际返回 `GPUPipelineError`；随后相同有效缓存描述重新编译并执行，未以伪造 pipeline 替代。每类第一次两个请求只发生一次原生编译，加一次缓存读取后的命中数为 2、未命中为 1。取消旧代次后，新请求仍保持 compilationQueue=1、缓存条目=0，旧结果没有累计耗时；新请求完成后计数为 0。原生错误对象与公开错误 cause 为同一对象。所有实际像素为 `[51,102,153,255]`，GPU 未捕获错误为空，销毁后托管资源计量为 0。

证据：[原生生命周期结果](../3d-effects/validation/s1-pipeline-cache-lifecycle/results.json)、[主表面及预热回归](../3d-effects/validation/s1-pipeline-cache-lifecycle/surface-shaders.json)、[包体报告](../3d-effects/validation/s1-pipeline-cache-lifecycle/bundle-report.json)。本次包体与前次相同：应用主 Globe 尚未引入 PipelineCache，不能把这一数值视为后续正式接线的包体结果。既有单 chunk 大于 500 kB 的构建警告仍在，未放宽预算。

## 7. 结论与后续状态

异步缓存的去重、取消、错误重试和代次统计已修复并通过原生验证。Globe 异步管线接线仍需补齐 32 字节及无顶点输入的缓存描述、实际绑定布局和初始化取消；HDR/MRT、帧上下文与完整 S1 仍未完成。
