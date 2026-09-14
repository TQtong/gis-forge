# 三维主表面绕过 ShaderAssembler

## 1. 问题概述

2026-09-14，主表面和极区已修复并验证。此前两者直接编译 L6 中的单体 WGSL，投影、几何、样式不能通过引擎模块和 Hook 组合；影像绑定位于 group(1)，与纹理应位于 group(3) 的约定不一致。该问题阻碍 S1 中后续 MRT/HDR 接线。

## 2. 环境与前置条件

起点为 `0724a3c`。Windows、Edge 153.0.4234.32，Intel gen-12lp 原生 WebGPU，开发服务 `http://127.0.0.1:3010`、CDP `9223`。此前 38 个测试文件 / 440 项测试通过，S0 反向深度已独立验收。

## 3. 复现步骤与证据

修复前静态追踪实际调用链：Globe3D._bootstrapAsync → createGlobePipeline → device.createShaderModule(GLOBE_TILE_WGSL)。`globe-shaders.ts` 同时定义相机块、输入/输出、顶点投影和片元照明，不经过 ShaderAssembler；`renderGlobeTiles` 与 `renderSinglePolarCap` 都直接绑定 group(1) 影像。ShaderAssembler 的固定模板要求 48 字节四属性顶点，与 Globe 的 32 字节三属性不一致。该路径可通过 `git show 0724a3c:src/packages/preset-3d/src/globe-gpu.ts` 及同提交的 shader/render 文件复核。

改造前画面基线为 [S0 七场景](../3d-effects/validation/s0-globe-ready.md) 及 [极区显隐记录](./2026-09-14-globe-polar-resources.md)。后者的程序纹理圆形边界与环纹仍是已记录的外观限制，本次模块化不把其当作最终特效验收完成。

## 4. 根因

早期 Globe 绘制链独立实现了布局和 Shader 编译，现有拼装器未提供注册渲染模板的入口。仅把原字符串传入另一个拼接函数不能建立投影、几何和样式的实际组合关系。

## 5. 修复过程

1. [ShaderAssembler](../../src/packages/gpu/src/l2/shader-assembler.ts) 增加渲染模板注册/注销和 `ShaderVariantKey.template`。模板必须含投影、几何、样式插入点；拒绝不受支持的阶段占位。注册保存字符串快照，覆盖/注销失效拼装缓存，失败保留原模板。省略 template 保留原通用路径。
2. [L2 主表面模块](../../src/packages/gpu/src/l2/globe-surface-shaders.ts) 注册 RTC 投影、几何插值和影像照明三种模块，使用独立顶点/片元外壳。相机与 TileParams 的共享声明保持 96 / 32 字节 ABI，三个输入属性仍为 32 字节顶点。移除 L6 的旧 GLOBE_TILE_WGSL，避免存在第二份主表面算法。
3. [Globe GPU 组装](../../src/packages/preset-3d/src/globe-gpu.ts) 持有本设备代次的拼装器，主管线实际消费其组装结果；销毁清除服务引用。主表面、极区、fallback 和回归绘制的影像绑定同步改为 group(3)，group(0) 相机及 group(2) 每 draw 参数保持原语义。
4. [PipelineCache](../../src/packages/gpu/src/l2/pipeline-cache.ts) 的描述序列化、输入验证和持久化预热解析同步保存模板身份，防止同模块组合的不同模板错误共享管线。已创建的 GPU 管线不会被注册操作原地修改；调用者仍须明确重建或清理 GPU 管线缓存，Globe 的完整异步预热接线继续在 S1 实施。
5. 新增模板行为单测和真实 GPU 用例，检查实际样式/Hook 像素及模板缓存。首次像素脚本误把 readbackTexture 的 ArrayBuffer 当 TypedArray，出现空像素数组，审查证据时发现后作废该结果；改为显式 Uint8Array / Float32Array，并强制断言长度、颜色和深度。缓存统计在清理前复制，避免 finally.clear 改写验证快照。最终结果来自修正后的完整重跑。

## 6. 修复验证与回归

`npm test -- tests/gpu/shader-render-templates.test.ts` 的 4 项检查通过：默认模板兼容、同模块的不同模板身份、模板快照及原子校验、覆盖/注销、模块及 Hook 失效、未知模板和非法标识。

`node --experimental-websocket tests/browser/verify-globe-shader-assembly.cjs` 通过；[实际结果](../3d-effects/validation/s1-globe-shaders/results.json)：

| 实际主管线绘制 | 读回 RGBA8 | 每个深度像素 |
| --- | --- | --- |
| 原始影像样式 | 255,255,255,255 | 0.5 |
| 投影前位置 Hook | 255,255,255,255 | 0.75 |
| 投影后裁剪坐标 Hook | 255,255,255,255 | 0.25 |
| 移除位置 Hook | 255,255,255,255 | 0.5 |
| 注册替换样式 | 51,102,153,255 | 0.5 |
| fragment_color_after_style Hook | 0,255,0,255 | 0.5 |
| 移除 Hook | 51,102,153,255 | 0.5 |
| 恢复原样式 | 255,255,255,255 | 0.5 |

八组绘制各读取完整 4 × 4 目标，验证 64 字节颜色及 16 个深度值；使用真实主表面管线工厂及当前实例的 ShaderAssembler，GPUBuffer/Texture 均经 L1 创建和读回。顶点外壳把投影前 Hook 的 worldPos 写入可变输入，再调用几何和投影模块，避免 Hook 修改被忽略。真实 PipelineCache 为两个模板分别编译管线，相同模板再次请求命中，缓存统计为 2 项 / 1 次命中；保存与恢复预热后仍为 2 项。全部提交完成后销毁设备，跟踪量为 0，无 GPU validation error。

相邻原生回归均通过：

- `node --experimental-websocket tests/browser/verify-globe-managed-resources.cjs`：五种尺寸、常驻资源身份和部分启动失败，[结果](../3d-effects/validation/s1-globe-shaders/persistent-resources.json)。
- `node --experimental-websocket tests/browser/verify-globe-cache-resources.cjs`：四条失败回滚、同 key 替换、301 网格淘汰及所属实例取消，[结果](../3d-effects/validation/s1-globe-shaders/cache-resources.json)。
- `node --experimental-websocket tests/browser/verify-globe-depth.cjs`：七场景反向深度、真实拾取、Resize、帧快照和释放，[结果](../3d-effects/validation/s1-globe-shaders/globe-depth.json)。
- `node --experimental-websocket tests/browser/verify-globe-polar-visual.cjs`：北极和南极分别开启/关闭后的稳定第 64 帧，[结果](../3d-effects/validation/s1-globe-shaders/polar-visual.json)。

七场景和两极显隐共 11 张 PNG 的 SHA256 与改造前对应图片全部一致，见 [比较记录](../3d-effects/validation/s1-globe-shaders/visual-comparison.json)。比较脚本严格读取文件并断言摘要相等；不采用空数组或缺失摘要作为证据。

工程门禁：`npm test` 为 39 文件 / 444 项通过；`npm run check:deps` 扫描 309 个 TS 文件，无依赖违规；`npm run build` 内 TypeScript 和生产构建通过；`npm run check:bundle` 通过，[包体报告](../3d-effects/validation/s1-globe-shaders/bundle-report.json) 为 JS gzip 184.13 KiB / 350 KiB、CSS gzip 5.38 KiB / 15 KiB。主表面正式接入拼装器带来约 9.01 KiB JS 增量，预算未调整。单 chunk 超过 500 kB 的既有提示仍存在，独立 preset 预算和三档帧性能尚未验收。

## 7. 结论与后续状态

主表面与极区已通过实际 ShaderAssembler 模块绘制，纹理槽位、类型、销毁和回归路径均接通；完整功能目标未缩减。天空、基础大气、未开放地形原型仍需模块化迁移；Globe 全管线的异步编译/预热、HDR/MRT、帧上下文、EP5 与完整特效图继续按 [02](../3d-effects/02-rendering-pipeline.md) 实施，S1 保持“实施中”。
