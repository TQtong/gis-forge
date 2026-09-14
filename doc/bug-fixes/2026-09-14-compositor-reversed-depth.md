# 合成器深度编码、遮挡和命令资源生命周期

## 1. 问题与状态

2026-09-14，基线 `3b55d58`。状态：L2 合成器已修复并通过专项验证。

S0 审计发现 Compositor 仍接收普通/对数场景深度，用同一组透视 near/far 解释全部输入，并将真实 depth32float 绑定到 texture_2d<f32>。透明路径不读取不透明深度，不能正确剔除后方透明层。主合成把 uv 乘以尺寸减一，也会错取相邻像素。

资源方面，合成器直接创建 buffer/texture，编码后、提交前就销毁占位纹理；多次合成又在提交前覆盖同一 Uniform 地址。没有公开 destroy 或提交完成后的资源退还机制。

## 2. 环境与复现

Windows、Edge 153.0.4234.32、Intel gen-12lp，真实 WebGPU，`fallback=false`，设备单阶段最多采样 16 个纹理。Vite 地址 `http://127.0.0.1:3010`，独立浏览器 CDP 地址 `http://127.0.0.1:9223`。测试无远程影像依赖，真实绘制 1 × 1 和 3 × 2 的颜色/深度附件，再调用生产 Compositor 并读回实际输出。

1. 使用两个 depth32float 输入：透视深度 0.5 与正交深度 0.9，near/far 都为 1/101。实际视距前者约 1.98，后者 11，应该选择前者；旧统一透视解码会选后者。
2. 将近/远输入反序、给背景更高优先级、使用深度 `1e-25`，检查最近几何仍被选择。旧实现没有明确几何/背景优先关系，且固定视距 epsilon 会错误合并极近距离。
3. 将透明面放在不透明面后方。旧透明阶段只有背景颜色，没有不透明距离，不能剔除后方透明面；原来的排序加权又改变了实际覆盖率。
4. 在一个 encoder 中调用两次合成再 submit。旧代码对同一 Uniform 执行两次 queue.writeBuffer，第一次绘制也读取最后一次参数；同时占位纹理在 submit 前就被销毁。
5. 使用三个横向像素或两行颜色。旧 `uv * (size-1)` 取整遗漏最终行列，不能逐像素对应。

上述根因来自基线源码及调用/资源数据流审计。修复后的可重复入口为 [浏览器 fixture](../../tests/browser/compositor-depth.html)，验证脚本为 [verify-compositor-depth.cjs](../../tests/browser/verify-compositor-depth.cjs)。

## 3. 修改与接口

- 输入固定 `depthSpace: 'reversed-z'`，JavaScript 中的普通、对数及未知值抛出结构化错误。`depthProjection` 显式区分透视/正交；`nearPlane`、`farPlane` 必须成对给出并能安全上传为 f32。原调用未提供新字段时使用透视和 DepthManager 的当前有限裁剪快照。
- 输入都必须属于同一相机视空间和距离单位；投影标签只用于识别，不能据此猜测编码。重建复用已验证的有限深度函数。`depth32float` 使用真正的 depth 绑定，清屏样本不参与几何距离竞争，精确距离相等时才比较优先级。
- 输入颜色支持场景使用的 rgba8/bgra8（含 sRGB）和 rgba16float。新增 `alphaMode`，默认 premultiplied，也接受 straight；输出为预乘线性 RGBA。sRGB 素材由纹理格式解码。云的透射率通道不等于这里的覆盖 alpha，不能直接作为透明面输入。
- 不透明阶段最多八个输入，按像素选择颜色。OIT 保留最多八个不透明加八个透明输入：先输出 rgba16float 颜色和 rg32float 视距/优先级，再按不透明遮挡累积透明颜色与 revealage，最后合成。单次透明绘制只采样三个纹理，不要求超过 WebGPU 的默认纹理槽位数量。
- 透明算法采用 [McGuire/Bavoil 的 weighted blended OIT](https://casual-effects.blogspot.com/2015/03/implemented-weighted-blended-order.html) 的累积/透射合成结构。本实现的权重使用公共米制距离尺度，统一除以八以限制 HDR 累积范围；它是针对当前八层上限选择的权重，未照搬作者示例中的普通深度公式。覆盖率使用各层透射率乘积，不再随距离任意降低 alpha。
- 所有 Buffer/Texture 经 L1，Shader 经 ShaderAssembler。工厂保留三个原参数，可选注入 L1 和 ShaderAssembler；`initializeL2` 已注入共享服务。颜色、深度的采样数、用途、尺寸、格式及读写别名在编码前检查。

### 提交和资源所有权

`compose` / `composeWithOIT` 现在返回 `CompositorSubmission`。原方法名和参数仍可用，但调用方必须在提交后退还资源；忽略返回值会保留资源到 destroy，不能用于长期帧循环。

```typescript
const encoder = device.createCommandEncoder();
const work = compositor.composeWithOIT(encoder, opaqueInputs, transparentInputs, outputTexture);
device.queue.submit([encoder.finish()]);
await work.submitted();
```

不提交的 encoder/command buffer 必须丢弃，并调用 `work.discard()`。`submitted()` 不负责 submit，必须在实际 queue.submit 之后调用；它返回同一个完成 Promise。编码发生异常时应丢弃该 encoder，不能继续提交部分命令。队列完成失败产生 `GPU_SUBMISSION_FAILED` 并终止本合成器，避免复用可能失效的资源。

不同编码持有独立 Uniform 和 scratch，完成后才复用。Resize 不销毁仍被未提交编码引用的旧附件；空闲旧尺寸附件及时释放。`destroy` 幂等，仅销毁本组件资源，保留调用方设备及共享 L1 的其他使用者。`pendingSubmissionCount` 可用于检查未退还编码。`oitMethod` 只报告实际的 none/weighted-blended，不再声明尚无实现的 depth-peeling。

## 4. 实际验证

执行 `node --experimental-websocket tests/browser/verify-compositor-depth.cjs`，27 个真实 GPU 用例通过。原始像素和资源证据见 [S0 合成器记录](../3d-effects/validation/s0-compositor.json)。

| 范围 | 已验证行为 |
| --- | --- |
| 不透明深度 | 最近面、输入反序、优先级、背景、`1e-25` 有效深度、透视/正交混合、不同裁剪范围、极小近端无 epsilon 误判 |
| 像素与颜色 | 3 × 2 最终行列精确对应、LDR 输出、sRGB 解码、八层 60000 级 HDR 颜色无 Inf/NaN |
| 透明遮挡 | 不透明后方剔除、前方混合、无不透明输入、零 alpha、背景、正交透明面及同深度优先级 |
| OIT | 两种输入顺序保持同一结果到 f16 容差；八加八输入有效，coverage 为 `1 - 0.875^8` |
| 提交生命周期 | 同一 encoder 两次不同参数、两个不同尺寸 encoder 反序提交、重复提交确认/丢弃、非法元数据及附件拒绝 |
| 失败与兼容 | 第二张 scratch 分配失败时回滚、三参数工厂和共享设备保留、完成 Promise 失败时结构化错误及终止清理 |
| 内存 | 连续 12 次提交保持 7198 bytes；Compositor 销毁后仅余 fixture 自有 2564 bytes；全部清理后 0 bytes |

1 × 1 微型场景记录了 CPU 编码与队列等待耗时，仅用于复现开销和复用行为，不代表完整场景 GPU 帧时间或三档性能达标。

工程检查：35 个测试文件 / 405 项测试通过；`npx tsc --noEmit`、`npm run check:deps`（304 个 TS 文件）、生产构建及包体检查通过。JS gzip 173.34 kB、CSS gzip 5.38 kB，当前总预算通过；独立预设未单独构建，原始单 chunk 超过 500 kB 的提示仍在。

相邻 `verify-globe-depth.cjs` 首轮在 orbit 后遇到 `ReferenceError: globe is not defined`，当时生产构建也在运行，原因尚未单独确认。构建完成后沿用同一 Vite 和浏览器重新执行，七个 Globe 场景、拾取、DepthManager 和 CSM 检查完整通过；未修改断言或重启环境以绕过失败。

## 5. 结论与剩余状态

L2 合成器的深度、透明遮挡和资源生命周期专项已经形成可运行闭环。它尚未作为完整特效链接入 Globe 主场景；S1 仍需统一帧上下文、渲染图调度和管线预热。SSAO/EDL/Fog 等旧深度消费者与稳定影像后的视觉检查仍未完成，S0 及完整特效目标继续保持未完成。
