# S1 — 生产地球 EP5 后处理接线

[返回总目录](../README.md) · [管线契约](../02-rendering-pipeline.md)

日期：2026-09-15；基础提交 `13c3046`，本次实现与本文同次提交。已把注册的后处理扩展接入实际 Globe HDR 渲染图。S1 仍在实施中，完整帧上下文、时域历史及设备恢复尚未完成。

## 实现与公共入口

`globe.extensions.registerPostProcess(id, factory)` 支持在 ready 前后注册；`globe.postprocessing` 在基础初始化后提供 getStatus、setEnabled、setUniform、getUniform 和 reenable。注册表注销会移除对应通道。工厂、setup、onResize、execute、参数回调及 destroy 经 ExtensionLifecycle 隔离；连续五次执行失败后跳过该扩展，手动重新启用可恢复。

setup 接受原有同步返回值，也可返回 Promise；初始化期间基础地球继续绘制。PostProcessContext 注入线性 `rgba16float` 颜色格式、场景深度格式、BufferPool、TextureManager、GPUUploader、ShaderAssembler、PipelineCache 和取消信号。旧手工 Context 仍允许缺省新增服务字段，旧 l2Services 字段保留并标记废弃。execute 的四参数签名保持。

[资源作用域](../../../src/packages/runtime/src/render-resources.ts) 给每个扩展独立的 L1 分配器，共享实际显存计量和设备管线服务；L4 对外转交类型化场景服务，L5 不导入 GPU 内部实现。移除后，旧 Context 拒绝新的分配和上传；迟到的 finally/destroy 可以重复释放已回收资源。未完成 setup 被取消后不能把旧实例发布回渲染链。公开注册表/生命周期类型提取到 [contracts.ts](../../../src/packages/extensions/src/contracts.ts)，避免链管理器与 barrel 实现循环依赖。

`intermediateTextures` 声明由宿主通过 L1 分配，`context.getIntermediateTexture(name)` 借用本次尺寸的视图。完整新集合准备后执行 onResize，旧视图等提交完成后回收；扩展也可通过注入的 TextureManager 管理自有目标。

[PostProcessChain](../../../src/packages/extensions/src/postprocess-chain.ts) 按 order 排序，在 [GlobeFrameRenderer](../../../src/packages/gpu/src/l2/globe-frame-renderer.ts) 的照明与显示之间编码。通道使用 HDR A/B 交替输出；至少一个扩展就绪且启用时才分配 HDR B。成员变化复用原有几何附件，当前与退休渲染图持有独立使用计数，最后一份使用结束后才交回 L1。编码抛错或回调中修改注册表时丢弃整帧，避免提交引用已销毁资源的命令。

## 原生 WebGPU 验证

[浏览器测试页](../../../tests/browser/globe-postprocess.html) 与 [执行脚本](../../../tests/browser/verify-globe-postprocess.cjs) 在 Edge 153.0.4234.32 / Intel gen-12lp 非 fallback 设备运行。根目录执行时设置 `TEST_BASE_URL=http://127.0.0.1:3011`，然后运行 `node --experimental-websocket tests/browser/verify-globe-postprocess.cjs`。开发服务使用 `npm run dev -- --host 127.0.0.1 --port 3011 --strictPort`，CDP 端口 9223。

| 用例 | 实际结果 |
| --- | --- |
| 延迟 setup | 基础地球继续提交；状态 initializing，未分配 HDR B |
| 真实 HDR 运算和中间纹理 | 输入约 0.299805，经 ×0.5 再 +0.1 得约 0.249878；独立公式验证。扩展实际采样几何深度，使用声明的中间目标 |
| 开关和 Uniform | 关闭加法得到约 0.149902；全部关闭恢复 0.299805；把倍率改为 0.25 得约 0.0749512 |
| 稳态成本 | 每帧新增纹理 0、编码器 1、提交 1；深度/albedo 句柄不因开关替换 |
| 挂起完成信号后关闭 | 基础附件仍可用；旧提交完成后准确回收 524288 字节 HDR B |
| 连续编码失败 | 五次失败均未提交，第六帧跳过坏扩展；重新启用后恢复真实像素 |
| Resize 和初始化失败 | 257×191 附件及中间目标正常；部分 setup 失败清理一次，重试成功 |
| 取消和回调重入移除 | 旧信号 aborted，旧作用域分配被拒绝；迟到 setup 不复活；编码内注销不会提交失效资源 |
| 整体销毁 | L1 显存计量归零，WebGPU 验证错误为空 |

七个顶层用例通过，[完整数值与错误来源](./s1-globe-postprocess/results.json) 留存。最终测试明确只允许五次主动注入的编码错误和一次 setup 错误，不能以“GPU 错误为空”掩盖清理异常。

首次尝试在 Page.navigate 超时后已退出；单独 HTTP 检查确认原 3010 服务不响应，改用本次 3011 服务。随后发现 runtime 公共入口引用了未解析的包名，已按 [解析修复记录](../../bug-fixes/2026-09-14-runtime-core-resolution.md) 修复。强化错误来源检查又发现已释放缓冲池被再次 release，现由作用域保证释放幂等；保留并加强断言后重新通过。

## 既有路径回归与截图

- [MRT/HDR/运动向量](./s1-globe-postprocess/frame-graph.json)：既有七个用例通过，包括线性颜色、相机原点差、失败、Resize 和生产拾取。
- [五条异步管线](./s1-globe-postprocess/async-pipelines.json)：八个初始化/取消场景通过。
- [常驻资源](./s1-globe-postprocess/managed-resources.json)：六项句柄、五个尺寸、三个部分初始化失败及销毁通过。
- [深度与场景](./s1-globe-postprocess/globe-depth.json)、[DepthManager/阴影/拾取](./s1-globe-postprocess/depth-manager.json)：原生回归通过。

七张固定场景截图均与上一份 MRT 基线字节一致，见 [哈希比较](./s1-globe-postprocess/visual-comparison.json)：[太空](./s1-globe-postprocess/space.png)、[轨道](./s1-globe-postprocess/orbit.png)、[低空](./s1-globe-postprocess/low.png)、[斜视](./s1-globe-postprocess/tilted.png)、[变更线](./s1-globe-postprocess/dateline.png)、[北极](./s1-globe-postprocess/north.png)、[南极](./s1-globe-postprocess/south.png)。已目视检查太空与斜视图；低空的低分辨率底图和既有极区外观继续按前份记录的限制处理，不计为 S6 最终效果外观验收。

## 工程门禁与剩余范围

`npm test` 通过：45 个文件 / 484 项；`npx tsc --noEmit`、`npm run build`、`npm run check:deps`（318 个 TS 文件）通过。`npm run check:bundle` 通过，现有门禁报告 JS gzip 199.71 KiB、CSS 5.39 KiB，预算仍为 350/15 KiB；[包体报告](./s1-globe-postprocess/bundle-report.json) 留存。保留既有大 chunk 提示，独立预设分包仍未生成。最终变更源文件的 [哈希清单](./s1-globe-postprocess/source-manifest.json) 可用于复核。

此步完成 S1.2 的 L1 附件、MRT/HDR A/B、图接线与颜色验证，并推进 EP5 生命周期。L0 完整 GlobeEffectsFrameContext、EP5 update、独立时域历史、场景版本、设备恢复及完整效果统计仍待完成。现有 Globe renderer.drawCalls 只累计内置绘制；扩展实际 draw calls 与分通道耗时还须纳入完整统计，不能用通道数代替绘制次数。大气、天体、云、阴影、光学、中文面板、六预设和 S6 验收继续属于全部目标。

2026-09-15 后续进展：上段描述的是此份 EP5 验收时的状态。扩展实际绘制和逐通道 CPU/GPU 时间现已通过 [渲染统计专项](./s1-render-statistics.md)，该报告保存更新后的生产断言与证据；完整效果状态、质量和预算汇总仍待实现。
