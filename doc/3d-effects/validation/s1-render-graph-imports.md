# S1 — 持续附件与逐帧渲染图绑定验收

[返回总目录](../README.md) · [渲染管线契约](../02-rendering-pipeline.md)

日期：2026-09-14；基础提交 `622d3c7`。本次完成 RenderGraph 的 L1 纹理借用和逐次执行帧绑定，主 Globe 的离屏场景接入及完整 S1 仍未完成。

## 公共接口与所有权

`ResourceReference.imported=true` 将逻辑纹理声明为借用资源。调用 `CompiledRenderGraph.execute(queue, frame)` 时，公开的 `RenderGraphFrameBinding` 提供当前 CameraState、Viewport、frameIndex、可选 Surface 及 `textures: ReadonlyMap<string, TextureHandle>`。旧单参数 execute 仍使用编译时的默认帧；未声明 imported 的附件保留临时分配与提交后回收行为。此项不提供 Buffer 导入。

每次执行在任何 GPU 分配和编码前解析所有导入资源，检查存在性、尺寸、格式、句柄与原生纹理元数据、浮点深度、联合模板 feature 及声明的 storage usage。GPU 实际采样/渲染兼容性仍由 WebGPU 验证，接口不声称能从不透明的原生对象读取设备所有者。输入 Map 的后续修改不改变本次已经捕获的纹理/视图绑定。不同逻辑导入名不能指向同一个原生纹理；重复读取应使用同一逻辑名，A/B 和历史目标保持独立。

导入纹理由调用方持有，RenderGraph 在成功、编码失败或 GPU 完成失败时均不释放它们；调用方须保持资源到 execute 完成，再经 L1 回收。只有图分配的临时句柄由该次执行释放。导入资源不计入 texturesAllocated，不另建提交循环。借用资源的 GPU 内容会按该帧命令改变，不能将“借用”误解为只读。

帧号和相机可以随执行更新。物理尺寸在编译时保存为数值，调用方复用并修改 Viewport 对象也不能绕过 Resize 检查；物理尺寸变化须重编译图并提供匹配附件。任一物理尺寸为零时暂停执行，无分配、编码或提交。恢复原尺寸可继续使用旧编译结果。

## 原生 GPU 证据

环境：Windows、Edge 153.0.4234.32、Intel gen-12lp、fallback=false，Vite 3010 / CDP 9223。入口 `tests/browser/render-graph-imports.html`，固定 4×4 及 Resize 后 7×3 像素纹理，无外部场景数据。

验证通过实际 ShaderAssembler/PipelineCache 生成三附件几何管线，输出 HDR、法线、带符号速度及反向深度，再由第二道无深度通道采样 HDR 写入显示附件。两道通道都通过同一 RenderGraph 编码。每次读回首先检查长度，再验证所有像素；不是仅核对对象形状或固定返回状态。

| 用例 | 实际结果 |
| --- | --- |
| 初始帧 | camera.altitude=2、frameIndex=3 进入 Uniform，HDR `[2,3,0.5,1]`，显示约 `[64,96,16,255]` |
| 更新帧与绑定快照 | 同一编译图接收 altitude=4、frameIndex=5；显示写入新句柄，约 `[128,159,16,255]`；编码中修改输入 Map，旧显示纹理仍保留上一帧数值 |
| 持续 MRT / 深度 | 法线 `[0,1,0,1]`、速度 `[0.125,-0.25]`、反向深度 0.5；每帧新建纹理 0、编码器 1、提交 1 |
| 编码失败 | 在几何编码后注入失败，不提交；借用 HDR 仍可读且保留上一帧内容 |
| 缺失导入 | 在创建纹理/编码器前抛 CONFIG_INVALID_RENDER_GRAPH |
| 零尺寸 | 无新纹理、编码器或提交；计数范围不包含验证自身的读回提交 |
| Resize | 调用方在前次完成后回收旧附件，7×3 重编译后新帧 HDR `[3,6,0.5,1]`，显示约 `[96,191,16,255]` |

六个顶层场景通过，两个尺寸共用一次提交约定，GPU 未捕获错误为空，最终 L1 计量为 0。完整数值、逐帧观察和统计见 [原始结果](./s1-render-graph-imports/results.json)。测试初次把验证读回的提交混入零尺寸计数，导致断言失败；已将计数起点放在待测执行之前并重新通过，没有修改生产行为来迁就该断言。

## 工程与相邻回归

- `npx vitest run tests/gpu/render-graph-imports.test.ts`：6 项通过，包含绑定快照、临时/借用所有权、编码与 GPU 失败、缺失/格式/尺寸/别名、零尺寸、复用视口的 Resize、结构错误、导入声明及深度/feature/storage 限制。
- `node --experimental-websocket tests/browser/verify-render-graph-imports.cjs`：上述真实两通道、当前帧与持续附件验证通过。
- `node --experimental-websocket tests/browser/verify-screen-space-depth.cjs`：44 个原生 GPU 用例通过，最终资源 0。
- `node --experimental-websocket tests/browser/verify-stencil-depth.cjs`：30 个模板专项、普通/联合附件各 44 个屏幕空间用例、各 27 个合成用例通过，最终资源均为 0。
- `npx tsc --noEmit`、`npm test`、`npm run build`：类型与生产构建通过，44 文件 / 475 项测试通过。
- `npm run check:deps`：313 个 TS 文件，无依赖违规。
- `npm run check:bundle`：JS gzip 187.19 KiB / 350，CSS 5.39 KiB / 15，通过；见 [包体报告](./s1-render-graph-imports/bundle-report.json)。当前主应用尚未引用新增图路径，包体与前次相同，不能据此估算后续完整效果成本。

剩余 S1 工作包括 Globe 主渲染图与持续附件的生产接线、真实场景运动向量、完整 L0 特效帧契约、EP5、历史失效及设备恢复。本次没有更新 S1 的整阶段完成状态。
