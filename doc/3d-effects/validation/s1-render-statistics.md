# S1 — 生产渲染统计与原生时间戳

[返回总目录](../README.md) · [管线契约](../02-rendering-pipeline.md) · [公共接口](../06-api-and-controls.md)

日期：2026-09-15；基础提交 `6e94364`，实现与本报告同次提交。此步将真实 draw/dispatch 和逐通道 CPU/GPU 时间接入 RenderGraph 与生产 Globe。完整效果配置、生命周期与预算汇总仍待接入，S1 保持实施中。

## 实现与测量含义

[RenderStats](../../../src/packages/gpu/src/l2/render-stats.ts) 观察实际编码器上的 draw、drawIndexed、间接绘制和 compute dispatch；逻辑节点可以包含多个原生通道。通过 EP5 Context 的设备记录的 RenderBundle 会按实际执行次数累计；外部创建的不可检查 bundle 明确报告计数不完整。draw 与 dispatch 分开计数，不以通道数量推算绘制次数。

共享快照类型在 [L0](../../../src/packages/core/src/types/render-stats.ts) 定义，L2 重导出。生产 `globe.renderer` 保留原有字段，新增 effectDrawCalls、drawCallsComplete、cpuEncodingTimeMs、gpuFrameTimeMs、gpuTimingStatus、gpuTimingError、frameIndex 和 passes。失败的编码不会替换最后一次成功提交的统计。公共快照及通道数组冻结；后来完成的 GPU 读回只影响新查询的快照。

CPU 编码时间是 beginFrame 到提交后 endFrame 的区间，逐节点 CPU 时间包围实际编码回调。GPU 时间来自原生通道描述的 timestampWrites；帧时间累计非重叠的原生 render/compute 区间，不包含 copy 和查询解析。legacy fps 是 CPU 编码平均时长的倒数，不能作为实际显示帧率。真实计时可能因浏览器量化得到零；能力缺失、忙碌、未完成或错误时不返回虚构的零值。

triangleCount 和 instanceCount 只接受显式几何计数，不能从不透明管线或间接缓冲推断。自动观察的绘制没有这些注解时 geometryCountsComplete=false；场景与上传计数也需调用方显式提供。此步不宣称完整的三角形预算或 GlobeEffectsStats 已实现。

## 提交与资源生命周期

查询解析和复制编码在同一个图编码器中，每帧仍一次 queue.submit。QUERY_RESOLVE | COPY_SRC 与 COPY_DST | MAP_READ 使用两个 L1 缓冲，提交后才 mapAsync。最多三组在途资源，每组 512 个查询槽及两个 4096 字节缓冲；查询集另以 4096 字节逻辑结果存储计量，驱动内部查询堆额外开销不可查询。每组计量估值 12288 字节，上限 36864 字节；稳态复用资源。

三组均忙时跳过该帧 GPU 样本并继续绘制。容量不足、外部通道已有 timestampWrites 时保留外部所有权，报告 incomplete。读回失败记录状态和原因，不使已经有效提交的场景失效；下一帧可恢复。丢弃、部分分配失败、Resize、销毁及 device.lost 均清理相应资源。120 帧历史使用代次检查，晚到的读回不能修改复用后的新帧。旧计时方法继续支持，生产图不使用旧方法的额外解析提交路径。

## 原生 WebGPU 验证

环境：Windows，Edge 153.0.4234.32，Intel gen-12lp，非 fallback 适配器，timestamp-query 可用。开发服务为 `npm run dev -- --host 127.0.0.1 --port 3011 --strictPort`，CDP 9223。根目录设置 `$env:TEST_BASE_URL = 'http://127.0.0.1:3011'` 后执行下列脚本。

| 命令 | 结果与证据 |
| --- | --- |
| `node --experimental-websocket tests/browser/verify-render-statistics.cjs` | 13 个用例通过，GPU 错误为空，销毁计量归零；[原始记录](./s1-render-statistics/results.json) |
| `node --experimental-websocket tests/browser/verify-globe-postprocess.cjs` | 7 个生产 EP5 用例通过；两个扩展共 3 次绘制计入总计 6 次，multiply 节点实际包含 2 个 Render Pass；[记录](./s1-render-statistics/globe-postprocess.json) |
| `node --experimental-websocket tests/browser/verify-globe-frame-graph.cjs` | MRT/HDR、线性颜色、运动向量、失败与 Resize 历史、拾取和生命周期通过；[记录](./s1-render-statistics/frame-graph.json) |
| `node --experimental-websocket tests/browser/verify-globe-async-pipelines.cjs` | 五条原生管线的失败位置、ready 顺序和取消通过；[记录](./s1-render-statistics/async-pipelines.json) |
| `node --experimental-websocket tests/browser/verify-globe-managed-resources.cjs` | 六项常驻资源、五种尺寸、三个部分初始化失败及幂等销毁通过；[记录](./s1-render-statistics/managed-resources.json) |
| `node --experimental-websocket tests/browser/verify-globe-depth.cjs` | 反向深度、阴影、拾取、交互、七场景和销毁通过；[完整记录](./s1-render-statistics/globe-depth.json)、[DepthManager](./s1-render-statistics/depth-manager.json) |

13 个统计用例覆盖：真实 9 次绘制和 2 次 dispatch、稳态零新增 GPU 缓冲、外部 bundle 不完整标记、编码失败不发布、三帧并行读回与第四帧背压、map 失败恢复、258 个原生通道导致容量不足、保留外部时间戳、跨 125 帧延迟读回、部分分配失败回滚、嵌套旧计时区间、销毁期间取消，以及另一个真实未启用 timestamp-query 的设备。

测试输出 4×4 图像，逐字节验证 `[51,102,153,255]`；时间戳只来自实际 GPU 查询。样本总 GPU 时间为 0.131072 ms；生产 EP5 本次样本为 0.393216 ms。二者仅证明测量路径可用，不是正式性能基准，不替代 S6 的预热、600 帧采样和三档性能报告。

## 失败调查与画面回归

初次统计测试发现夹具误用 vertexBufferLayouts 字段，以及在同一个已消费适配器上再次 requestDevice。分别改为真实 vertexBuffers 字段、重新请求适配器，保留全部原生像素与能力断言后通过。

深度回归初次出现 524288 字节资源差值。受控延迟真实影像响应后重复得到相同差值，新增项恰为两张底图纹理；[诊断原始条目](./s1-render-statistics/shadow-delayed-imagery.json) 和 [独立修复记录](../../bug-fixes/2026-09-15-depth-probe-resource-race.md) 保存根因。修复测试前置条件后，阴影、拾取和整体销毁的零泄漏断言均通过。

七张固定截图与前一份生产 EP5 基线字节一致，见 [SHA-256 比较](./s1-render-statistics/visual-comparison.json)：[太空](./s1-render-statistics/space.png)、[轨道](./s1-render-statistics/orbit.png)、[低空](./s1-render-statistics/low.png)、[斜视](./s1-render-statistics/tilted.png)、[变更线](./s1-render-statistics/dateline.png)、[北极](./s1-render-statistics/north.png)、[南极](./s1-render-statistics/south.png)。已目视检查太空与斜视图；近地低分辨率影像的外观限制继续保留，不计作最终全特效视觉验收。

## 工程门禁与剩余范围

`npm test`：46 个文件、488 项通过；新增 CPU 统计单测覆盖不可变快照、历史满环后取消、非法生命周期及旧计数边界。`npx tsc --noEmit`、`npm run build`、`npm run check:deps`（319 个 TS 文件）通过。`npm run check:bundle` 通过：现有门禁报告 JS gzip 203.81 KiB、CSS 5.39 KiB，预算保持 350/15 KiB；[包体报告](./s1-render-statistics/bundle-report.json) 留存。构建仍有大 chunk 提示，独立 2D 包尚未生成。

源文件与测试夹具的 [哈希清单](./s1-render-statistics/source-manifest.json) 用于复核本次验证输入。此步完成统计基础；完整 GlobeEffectsStats、质量与降级汇总、共享帧上下文、EP5 update、独立历史和设备重建仍需继续。大气、天体、云、阴影、光学、中文面板、预设及 S6 综合验收保持各自待实现状态。
