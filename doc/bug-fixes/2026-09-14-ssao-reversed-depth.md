# SSAO 错判反向深度背景与采样可见性

2026-09-14，修复前基线 `c754ebc`。状态：已修复并验证（现有 L2 SSAO 消费者）；完整 SSAO 扩展和 S0 整体验收尚未完成。

## 1. 问题概述

旧 [SSAO WGSL](../../src/packages/gpu/src/wgsl/compositor/ssao.wgsl) 用 `depth >= 0.9999` 判断背景，跳过反向深度近端几何，并将 clear=0 当成表面。邻域采样没有排除背景或相机背面/裁剪体外样本，噪声与法线平行时会归一化零切向量。旧工厂每次 update 都覆盖同一 GPU Uniform 地址，多个 execute 在同一次提交中会读到最后一次参数。

## 2. 复现环境与前置条件

Windows、Node 20.19.1、Edge `153.0.4234.32`，真实 Intel `gen-12lp`、`fallback=false`。Vite `http://127.0.0.1:3010`，独立浏览器 CDP `http://127.0.0.1:9223`；脚本支持 `TEST_BASE_URL` / `CDP_ENDPOINT`。

[专用测试](../../tests/browser/screen-space-depth.js) 通过 ShaderAssembler 绘制实际颜色、法线与 `depth32float`，以 greater 比较和 0 清屏，随后调用生产工厂并读回 `r32float` AO。场景为 3×3 控制视空间几何，默认反向正交范围 x/y=[-1,1]、near=1、far=101；另覆盖有限反向透视。没有地图影像或网络依赖，经纬度、bearing、pitch 不适用于该独立视空间用例。

## 3. 复现步骤与证据

1. 使用确定性半球核，中心表面视距 2，右邻居位于 near=1；法线为视空间 +Z、切线为 +X，半径为 1。该邻居应参与遮蔽，不能因为 depth=1 被忽略。
2. 把中心表面放到 near，并将法线指向 -Z，沿其半球采样更远的点。近端表面仍需参与计算，不能整体早退返回 1。
3. 将邻居深度清为 0、提供零/平行噪声、将采样点投到近面前、相机后或视口外，检查输出有限且没有伪遮蔽。
4. 同一 encoder 先用 intensity=1 编码，再改为 0 编码，最后只提交一次；两个输出必须保留各自参数。
5. 运行 `node --experimental-websocket tests/browser/verify-screen-space-depth.cjs`。实际中心 AO 分别符合无遮蔽 1、完全遮蔽 0、范围衰减 0.5、强度缩放 0.75 等独立几何期望。

[原始 GPU 数值](../3d-effects/validation/s0-screen-space.json) 包含 20 个 SSAO 像素用例、16 个 EDL 像素用例，以及 8 个资源/帧图共享用例，共 44 个。修复前问题依据源码及几何关系定位，未声称保存过旧版 GPU 截图。

## 4. 定位过程与根因

深度端点约定被旧普通深度分支反用；采样阶段又缺少有效几何和裁剪范围判断。矩阵虽然通过 inverse projection 重建位置，但没有验证它与当前有限反向投影、裁剪参数对应。直接把噪声投影到法线切平面，遇到平行向量会使切线长度为零。共享 Uniform 则属于提交前覆盖：queue.writeBuffer 的最后内容会被多个已编码 Pass 同时读取。

首次新测试误用了普通 `mat4.ortho` 参数顺序，生产投影检查明确拒绝；改为实际反向正交矩阵后继续验证，没有放宽投影约束。后续增加零 bias 的共面用例，使用严格的正向距离差排除同平面自遮蔽。

## 5. 修复过程

- 工厂移至 [ssao-effect.ts](../../src/packages/gpu/src/l2/ssao-effect.ts)，通过原 `post-effects.ts` 和 L2 公共入口重导出。保留 16 样本算法，默认 Halton 核在实例初始化时生成，更新使用可复用 CPU 存储。
- 明确实际 `nearPlane`、`farPlane`、`depthProjection`，验证投影端点和 inverse 矩阵；配置错误保持整个旧快照。拒绝无效数组、裁剪距离、样本、尺寸、负数及非有限参数。
- 深度与法线按像素取样；深度 0 为背景，`1e-25` 仍是有效几何。邻居按选中纹素中心重建，背面、深度裁剪外与屏幕外样本不参与遮蔽。
- 法线明确为**视空间**，默认 `normalEncoding='unorm'`（RGB*2-1），可显式使用 signed；数据纹理不能是 sRGB。S1 的 ECEF 法线附件接入时必须先转换坐标空间，不能直接当作视空间数据。
- 噪声使用任意大小的线性 RGB 纹理平铺，方向为切向参考向量。对零/平行向量构造稳定正交基；对零法线返回无遮蔽。范围差为零时不做零除，大强度先限制响应再相乘。
- 416 字节 ABI 为两矩阵 128 字节、16×vec4 核 256 字节、screen vec4 和 params vec4 各 16 字节。params 为 radius/bias/intensity/signed-normal 标志。
- `execute` 改用实际 texture，以验证格式、大小、采样数和输出别名；旧 view-only 试验接口不再接收。新增 `warmup(format)` 异步准备管线，FrameGraphBuilder 调用者必须提前等待。
- [共享执行器](../../src/packages/gpu/src/l2/screen-space-effect.ts) 使用 L1 Uniform、GPUUploader 和 ShaderAssembler，每次编码持有独立快照；资源交接与 [帧图修复记录](./2026-09-14-render-graph-depth-resources.md) 一起贯通实际提交点。

## 6. 修复验证与回归

44 个真实 GPU 用例全部通过；SSAO 覆盖共面与零 bias、近端中心/邻居、背景、退化噪声、零法线、两种法线编码、范围衰减、强度、零半径、屏幕/裁剪边界、相机背面、极小正深度和默认核。共享测试覆盖同次提交快照、Resize、私有服务、原子更新、别名、丢弃、失败及重复帧；最后管理资源为 0。

`npm test`：36 文件 / 413 项通过；`npx tsc --noEmit`、`npm run build`、`npm run check:deps`（307 TS 文件）通过；`npm run check:bundle` 的当前应用预算通过，JS gzip 173.38 kB、CSS gzip 5.38 kB。

Globe 7 个真实场景（附 CSM/DepthManager）、Fog 30 个 GPU 用例及 Compositor 27 个 GPU 用例回归通过。原始规划基线仍为 283 项；当前结果不能替代独立预设包体预算和 S6 整场景性能。

## 7. 结论与后续状态

现有 L2 SSAO 深度消费、采样和提交资源链已修复并验证。完整可调核、双边滤波、多分辨率策略、EP5 接线和三维主场景仍属于后续 S1～S6；没有将独立 CPU SSAO 原型视为已完成 GPU 扩展。模板附件和资源加载稳定后的三维视觉验收仍需完成，S0 继续保持实施中。
