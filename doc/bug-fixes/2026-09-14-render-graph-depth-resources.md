# RenderGraph 的深度附件用途与提交资源交接

2026-09-14，修复前基线 `c754ebc`。状态：已修复并验证（现有图的深度附件与提交交接）；完整 S1 渲染管线仍待实施。

## 1. 问题概述

原 [RenderGraph](../../src/packages/gpu/src/l2/render-graph.ts) 给所有纹理附加 STORAGE_BINDING，包括无法作为 storage texture 的 depth32float；附件还绕过 L1。资源描述合并会用后来的格式覆盖生产者格式，掩盖输入/输出冲突。

编译闭包保留可变 Pass Map，下一次 FrameGraphBuilder.begin 会清空它，导致之前编译的图丢失节点。图也缺少编码资源的提交/丢弃交接，无法安全处理 SSAO/EDL 每次编码所需的独立 Uniform 快照。

## 2. 复现环境与前置条件

Windows、Node 20.19.1、Edge `153.0.4234.32`、Intel `gen-12lp`、真实非 fallback WebGPU。使用 [浏览器测试](../../tests/browser/verify-screen-space-depth.cjs)，默认 Vite 3010、CDP 9223。

实际测试图包含 5 个 Pass、6 张瞬时纹理：几何生产者、两个共享 EDL 实例的 Pass、一个 SSAO Pass、结果拷贝。几何在 3×3 视口写入 rgba16float 颜色/法线与 depth32float；中心视距 2、邻居视距 1，near=1、far=101 的有限反向透视。固定预乘颜色 `[0.5,0.25,0.125,0.5]`。该视空间几何无需地图数据、地理姿态或影像加载。

## 3. 复现步骤与证据

1. 用 FrameGraphBuilder 接入生产者、EDL/SSAO 和捕获 Pass，编译图。
2. 再调用 builder.begin 清空下一帧图，然后执行之前编译的对象；编译对象应保留自己的节点集合。
3. 同一 EDL 实例在两个 Pass 中分别使用 opacity=1/0；统一提交后，第一个输出为有效 EDL 颜色，第二个为透明黑。SSAO 中心为遮蔽值 0。
4. 在捕获 Pass 抛出异常，确认之前的编码 lease 被丢弃、尚未提交的附件和 Uniform 不遗留。
5. 注入第二张纹理分配失败、encoder 创建失败及真实 GPU 工作完成后的队列失败，检查错误传播和资源回收。
6. 声明同名资源的不同格式/尺寸/类型，或要求 depth32float/sRGB 使用 storage，必须在执行绘制前报结构化错误。

运行 `node --experimental-websocket tests/browser/verify-screen-space-depth.cjs`，完整证据见 [s0-screen-space.json](../3d-effects/validation/s0-screen-space.json)。GPU 像素由实际图输出并拷贝到测试持有的 L1 纹理读回；故障注入只改变失败结果，没有替代图像计算。修复前的附件用途及 Map 共享问题通过源码定位，未声称保存过旧版截图。

## 4. 定位过程与根因

图把所有用途当作可兼容的标志集合，没有区分采样深度与存储纹理。资源合并也没有维护生产者描述。编译对象与下一次构建共享可变 Map，生命周期跨越了本应独立的构建边界。

SSAO/EDL 的旧单 Uniform 设计在公共更新/编码接口上缺少真实提交事件；仅增加一个缓冲轮换数或延时销毁无法证明安全，必须由拥有 queue.submit 的图交接资源。相关算法修复分别见 [SSAO](./2026-09-14-ssao-reversed-depth.md) 和 [EDL](./2026-09-14-edl-reversed-depth.md)。

## 5. 修复过程

- 新增 `RenderGraphServices`，通过 L1 BufferPool/TextureManager 创建与释放资源；`initializeL2` 注入共享服务，原单参数工厂保留私有管理器兼容。
- `ResourceReference.storage` 为显式布尔选项，默认 false；只有合法 storage 格式可申请。当前图的场景深度只允许 depth32float。显式尺寸必须是正整数像素；同名资源的类型、显式格式和显式尺寸必须一致，未知消费者不能改变生产者附件。
- 编译保存独立 Pass Map；下一帧清空图不会损坏已编译对象。本次没有声称帧相机/历史附件已经完成全部快照与复用改造。
- `PassExecutionContext.trackSubmission` 接收编码资源 lease；SSAO/EDL 的 FrameGraphBuilder 路径已经接入。图完成 queue.submit 后通知各 lease；编码失败则 discard，禁止用计时器推断完成。
- `CompiledRenderGraph.execute(queue)` 返回 `Promise<void>`，仍在调用期间编码并提交。调用者必须观察完成或失败。所有 lease 完成及本次队列完成均已结算后，释放本次瞬时附件；失败报告 `GPU_SUBMISSION_FAILED` 并保留原因。
- 新增 `CONFIG_INVALID_RENDER_GRAPH`；保护纹理部分分配、encoder 创建和 Pass 编码失败的清理路径。队列必须是创建该图的 device.queue，避免跨设备提交。
- [共享效果执行器](../../src/packages/gpu/src/l2/screen-space-effect.ts) 为每次编码提供独立 Uniform，完成后最多缓存两个空闲 Uniform；取消/销毁幂等。异步 warmup 和 private/shared 服务所有权已贯通工厂。

## 6. 修复验证与回归

- 实际 FrameGraphBuilder/RenderGraph 图的颜色、AO、统一提交与节点快照通过；共享 EDL 实例两次编码输出正确，所有 lease 已退役。
- 分配第二张纹理失败及 encoder 创建失败后，管理资源恢复原值；捕获 Pass 失败后丢弃全部编码。队列失败在真实 GPU 工作完成后注入，相关效果销毁，只有测试持有的输入/输出保留，最后全释放为 0。
- 同名资源格式/类型/尺寸冲突、NaN 尺寸、非布尔 storage、深度/sRGB 非法 storage 及普通 depth24plus 图附件均被拒绝。
- 合并验证共 44 个真实 GPU 用例通过，10 次重复效果提交资源保持 1560 字节；数值详见 JSON。微小测试图不代替 S6 三档整场景性能。
- `npm test`：36 文件 / 413 项通过。TypeScript、生产构建、307 文件依赖边界、当前应用包体检查通过。JS gzip 173.38 kB，CSS gzip 5.38 kB；独立预设预算尚未单独测量。
- Globe 的 7 个真实场景及附带 CSM/DepthManager、Fog 30 个用例、Compositor 27 个用例回归通过。

## 7. 结论与后续状态

当前深度附件、SSAO/EDL 图接线及提交资源交接已通过真实 GPU 验证。图仍按执行创建并在完成后释放瞬时附件；S1 还需完成帧相机快照、持续附件复用、HDR 主场景、运动向量/历史、EP5 和统计，不把本修复计为完整 S1。Compositor 的正式主图接线及其他通道仍按 S1 推进，模板附件和稳定场景视觉检查仍属 S0 未完成项。
