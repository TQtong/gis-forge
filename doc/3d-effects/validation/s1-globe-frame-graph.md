# S1 — 生产地球 MRT、HDR 与运动向量接线

[返回总目录](../README.md) · [管线契约](../02-rendering-pipeline.md)

日期：2026-09-14；基础提交 `fd58282`，实现与本文同次提交。本次把真实 Globe 主绘制迁入既有 RenderGraph，完成几何缓冲、线性 HDR 照明/背景及显示输出三通道。S1 尚未整体完成，后续全部特效仍按阶段推进。

## 实现与数据流

L2 [GlobeFrameRenderer](../../../src/packages/gpu/src/l2/globe-frame-renderer.ts) 通过共享 L1 服务拥有五张持续附件：线性 albedo/覆盖 `rgba8unorm`、法线 `rgba16float`、速度 `rg16float`、反向深度 `depth32float` 和 HDR `rgba16float`。主瓦片与极区写入同一组真实 MRT；法线与速度独立输出，不与影像透明度混合。照明用预乘覆盖合成到 HDR 背景，最后执行 sRGB 显示编码。当前仍是基础太阳照明及旧天空/大气壳；物理散射、ACES、TAA 和完整后处理没有在本次冒充完成。

影像与极区颜色纹理使用 `rgba8unorm-srgb`，由采样器在过滤前正确解码；基础天空/壳的显示颜色在 HDR 合成前转为线性。Shader 均通过 [模块注册和管线描述](../../../src/packages/gpu/src/l2/globe-deferred-shaders.ts) 进入 ShaderAssembler/PipelineCache。五条原生管线并发预编译，全部成功才发布并报告 ready，旧的独立前向辅助管线仍可用于相邻验证。

相机 Uniform 扩展为 192 字节，前 96 字节保持已有 ABI。其后保存上一帧未抖动 RTE VP、由 CPU Float64 相减得到的原点差、历史标记和物理视口。速度定义、字段布局与法线 alpha 的含义统一见 [02](../02-rendering-pipeline.md)。仅在真实提交后推进前帧状态；首帧、相机显式跳转、Resize、隐藏后恢复、编码/提交失败使历史失效。位于旧相机后方或旧视口外的点输出无效历史与零速度，避免半浮点溢出。

每个物理尺寸只创建一套完整附件、绑定组与编译图；Resize 分配失败保留旧套件，成功后旧附件等待其最后一次提交完成再回收。所有图节点借用同一套句柄，图不分配/释放这些附件。Globe 拾取借用该几何深度，继续保持读回与来源帧相机绑定；Surface 获取失败时不替换上一已提交帧。销毁先取消缓存编译、释放图附件，再释放共享 L1 服务和设备。

## 真实 GPU 数值与失败验证

[原生测试页](../../../tests/browser/globe-frame-graph.html) 和 [执行脚本](../../../tests/browser/verify-globe-frame-graph.cjs) 使用 Intel gen-12lp、Edge 153.0.4234.32，非 fallback adapter。所有附件读回先校验字节数，再执行数值断言；测试三角形明确给定颜色、法线、位置及前后相机原点，生产场景部分直接调用实际 Globe 绘制和拾取。

| 用例 | 结果 |
| --- | --- |
| sRGB 输入与覆盖 | `[128,64,32,255]` 影像、覆盖 0.5，线性 albedo 量化为 `[55,13,4,128]`；所有 64 像素一致 |
| HDR 与显示 | HDR 约 `[0.10864,0.02597,0.00903,1]`，显示 `[93,45,24,255]`；与独立传递函数及覆盖公式比较 |
| 法线/深度/静止 | 首帧法线 `[0,0,1,0]`、深度 0.5；静止第二帧速度为零，法线 alpha 为 1 |
| 大原点平移 | ECEF 原点 600 万米，前后差 `(0.25,0.5,0)` 米，中心速度准确为 `(0.125,-0.25)` UV |
| 编码失败 | 注入错误后提交次数不增加，恢复帧不读取旧历史 |
| GPU 完成失败 | 实际编码/提交后注入完成 Promise 拒绝，返回 `GPU_SUBMISSION_FAILED` 并保留 cause；恢复帧清空历史 |
| 分配失败与零尺寸 | 第三张附件创建失败时回滚临时纹理，旧套件及计量不变；零尺寸不分配、不编码、不提交 |
| 提交中的 Resize | 旧提交完成信号未释放前保留两套附件；完成后回收旧套件，7×3 新附件深度及首帧速度正确 |
| 实际 Globe | 拾取使用生产 G-buffer 深度；256² → 320×256、显式相机跳转、隐藏/恢复均有效，销毁后 L1 计量为 0 |

七个顶层用例通过，[完整结果](./s1-globe-frame-graph/results.json) 保存数值及计量。正常帧新增纹理 **0**、编码器 **1**、提交 **1**；数值读回自身的命令不计入渲染统计。生产地球的静止速度约为 `(-2.2e-6,-1.9e-6)` UV，处于浮点投影容差内。

首次测试中的两处夹具假设已纠正：平移后的测试三角形不再覆盖整个视口，Resize 全覆盖检查前恢复原几何；独立 Globe 构造未指定北京中心，现改为显式固定输入。接线期间发现旧 `resize()` 将已生效附件的统计尺寸置零，已改为按实际视口变化失效历史、保留真实附件尺寸。未删除相关断言。

## 初始化、资源与视觉回归

- 五条原生管线的 ready 顺序、逐条编译失败、部分完成后失败及 remove 取消：8 个场景通过，见 [初始化结果](./s1-globe-frame-graph/async-pipelines.json)。
- 常驻六项资源、五次尺寸检查及三个部分初始化失败：通过，[结果](./s1-globe-frame-graph/managed-resources.json)。
- 真实影像缓存、四个回滚位置、同 key 过期结果、301 个网格淘汰与销毁：通过，[结果](./s1-globe-frame-graph/cache-resources.json)。其手工绘制夹具已同步为生产三附件格式，继续检查提交后释放。
- 极区创建、URL 替换失败、十次显隐、真实 15 秒超时、请求取消及销毁：通过，[结果](./s1-globe-frame-graph/polar-resources.json)。一次运行在页面测试开始前发生 CDP `Runtime.enable` 超时，确认进程终止后重跑通过，未把该超时计为通过。
- 原有深度/阴影/拾取专项，以及异步读回跨相机、Resize、跳过帧和销毁：通过，[深度与场景结果](./s1-globe-frame-graph/globe-depth.json)。

以下截图采用既有固定 UTC 时间、本地 Natural Earth 最高 2 级、1280×720 / DPR 1、资源稳定 500ms 后第 64 次实际提交。线性照明改变了颜色，保存新的证据，不声称与旧前向截图逐字节一致。低空接近单色源自现有底图分辨率；极区既有纹理接缝和中心形态不计为 S6 最终外观验收。

| 场景 | 截图 |
| --- | --- |
| 太空、轨道 | [太空](./s1-globe-frame-graph/space.png)、[轨道](./s1-globe-frame-graph/orbit.png) |
| 低空俯视、斜视 | [俯视](./s1-globe-frame-graph/low.png)、[斜视](./s1-globe-frame-graph/tilted.png) |
| 日期变更线、两极 | [变更线](./s1-globe-frame-graph/dateline.png)、[北极](./s1-globe-frame-graph/north.png)、[南极](./s1-globe-frame-graph/south.png) |
| 极区开关 | [北极开启](./s1-globe-frame-graph/north-enabled.png)、[北极关闭](./s1-globe-frame-graph/north-disabled.png)、[南极开启](./s1-globe-frame-graph/south-enabled.png)、[南极关闭](./s1-globe-frame-graph/south-disabled.png) |

两极显隐改变真实画面且不重新分配六项极区资源，见 [极区视觉结果](./s1-globe-frame-graph/polar-visual.json)。GPU 错误列表为空。旧前向辅助表面 8 个模块/Hook 像素用例及基础天空/大气 14 个用例也通过，见 [表面结果](./s1-globe-frame-graph/surface-shaders.json) 和 [环境结果](./s1-globe-frame-graph/environment-shaders.json)。

## 工程门禁与剩余范围

`npx tsc --noEmit`、`npm test` 和 `npm run check:deps` 通过：44 个文件 / 475 项测试，315 个 TS 文件无依赖违规。`npm run build` 与 `npm run check:bundle` 通过，现有门禁报告 JS gzip 194.97 KiB、CSS 5.39 KiB，仍有既有的大 chunk 提示；见同目录 [报告](./s1-globe-frame-graph/bundle-report.json)；完整 JS 预算 350 KiB、CSS 15 KiB 均保持原约束，单独预设分包仍未生成。未增加 npm 依赖。本次修改的源码与测试文件哈希见 [来源清单](./s1-globe-frame-graph/source-manifest.json)。

尚需完成 L0 完整特效帧契约、EP5 Context/update、独立时域历史、场景版本、设备恢复与效果预算管理；HDR B 在实际后处理消费者接入时分配。大气、天体、云、阴影、光学、完整 API/中文面板、六预设和 S6 三档性能/50 次切换仍按设计执行。本记录仅验收本次生产管线接线，不更新 S1—S6 的整阶段完成状态。
