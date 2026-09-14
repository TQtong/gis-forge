# S1 — 多颜色附件与无深度管线验收

[返回总目录](../README.md) · [管线契约](../02-rendering-pipeline.md)

日期：2026-09-14。基础提交 `60da300`。本次完成 L2 PipelineCache 的输出描述扩展及原生绘制验证，完整 Globe MRT/HDR 场景接线仍未完成，S1 保持实施中。

## 实现与边界

`PipelineDescriptor.colorTargets` 按位置描述颜色附件，各自具有 format、blend 和 writeMask。省略时沿用 colorFormat/blendState 的单附件行为；空数组表示仅深度，显式 null 槽位保持后续 WGSL location 编号。新数组及嵌套混合字典在进入缓存前复制；枚举的实际支持和附件数量/格式/采样限制由原生编译验证。结构、非有限或越界写入掩码、稀疏数组和无效混合字典提前以 GPU_SHADER_COMPILE 拒绝。未识别的字典字段与 WebGPU 一致被忽略。

`depthFormat: null` 明确省略原生 depthStencil，要求 depthWriteEnabled=false。几何仍沿用有限 Reversed-Z；无深度合成不会建立普通深度分支。同步、异步、has、缓存键及持久化预热均包含这些状态，未传新字段的旧键不增加 colorTargets。原生输出和可选深度结构参照 [GPUDevice.createRenderPipeline 文档](https://developer.mozilla.org/en-US/docs/Web/API/GPUDevice/createRenderPipeline)。

没有增加纹理或缓冲创建旁路、依赖包或第二套渲染循环。验证纹理和读回全部通过 L1 服务管理。此项提供可用的底层编译能力，不能据此宣称主地球已经生成法线、速度或物理 HDR 场景。

## 原生 GPU 验证

Windows，Edge 153.0.4234.32，Intel gen-12lp，fallback=false；Vite 3010、CDP 9223。入口 `tests/browser/pipeline-targets.html`，固定 4×4 纹理及全屏三角形，ShaderAssembler 组装投影/几何/样式。每个读回先验证长度，再检查所有 16 个像素。半浮点按 IEEE binary16 独立解码，负值和大于一的值都保留。

| 用例 | 实际断言 |
| --- | --- |
| 四附件 MRT | rgba8unorm 颜色约 `[64,128,191,255]`；rgba16float 法线约 `[-0.6,0.8,0,1]`；rg16float 速度 `[0.125,-0.25]`；rgba16float HDR `[4,2,0.5,1]` |
| 反向深度 | 清屏 0，greater 写入约 0.6；读回 16 个值误差小于 1e-7 |
| 独立混合/掩码 | 颜色只写 R/A；法线执行相加；速度 writeMask=0 保留清屏；HDR 独立覆盖 |
| 无深度 HDR 采样 | 不挂深度附件，从 HDR 纹理读取后乘 0.125，实际显示输出约 `[128,64,16,255]` |
| 空附件位置 | location 1 为 null，location 2 的速度仍写入正确目标 |
| 仅深度 | colorTargets=[] 的真实绘制成功，深度约 0.6 |
| 同步 MRT 与旧单附件 | 同步 API 输出与异步相同；未传 colorTargets 的单颜色输出保持原行为 |
| 预热恢复 | 六类描述恢复后全部 has 命中，恢复的 MRT 再次绘制并核对全部附件 |
| 原生限制错误 | 请求超过 maxColorAttachments 的目标数，保留原生 GPUPipelineError cause，不发布失败缓存项，编译队列归零 |

以上九个顶层用例通过。GPU 未捕获错误为空，销毁后托管资源计量为 0；结果和全部持久化描述见 [原始数值](./s1-pipeline-targets/results.json)。这不是六个正式场景的截图或三档性能验收。

## 工程与回归结果

- `npx vitest run tests/gpu/pipeline-targets.test.ts tests/gpu/pipeline-input-layouts.test.ts tests/gpu/pipeline-cache-lifecycle.test.ts`：23 项通过，包含独立快照、位置顺序、同步/异步描述一致性、旧字段兼容及失败前验证。
- `node --experimental-websocket tests/browser/verify-pipeline-targets.cjs`：上述原生用例全部通过。
- `verify-pipeline-cache-lifecycle.cjs`、`verify-globe-shader-assembly.cjs`、`verify-globe-environment-shaders.cjs`、`verify-globe-async-pipelines.cjs`：按相同 node 命令串行运行，原有缓存、主表面、天空/大气及真实 Globe 初始化回归全部通过。
- `npx tsc --noEmit`、`npm test`、`npm run build`：类型与构建通过，43 文件 / 469 项测试通过。
- `npm run check:deps`：313 个 TS 文件，无违规。
- `npm run check:bundle`：JS gzip 187.19 KiB / 350，CSS 5.39 KiB / 15，通过；见 [包体报告](./s1-pipeline-targets/bundle-report.json)。既有大 chunk 警告保留，未放宽预算，独立 preset 包体仍未单独构建。

下一步须把持续附件、帧绑定和提交所有权接入同一 RenderGraph，再接通主地球的 MRT、HDR 合成及实际运动向量。本文只更新这项基础能力的证据，不提前勾选 S1 整阶段任务。
