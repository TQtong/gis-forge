# S1 — 三维常驻 GPU 资源托管

[返回总目录](../README.md) · [返回渲染管线](../02-rendering-pipeline.md) · [返回实施与验收](../08-implementation-and-validation.md)

2026-09-14。代码与本报告同一提交，父提交为 `c0c69bd`。本步完成真实 Globe 主链的常驻资源迁移；S1 整体仍在实施中。

## 变更与所有权

`globe-gpu.ts` 的相机、天空、极区 UV、大气索引、大气顶点、DrapingParams、TerrainParams 共七个缓冲改用 BufferPool/GPUUploader，保留明确的 BufferHandle；基础白纹理使用 TextureHandle。绑定与 draw 只借用底层资源，Uniform 更新通过 GPUUploader；销毁交给本设备代次的 L1 服务，不再单独对这些 GPUBuffer/GPUTexture 调用 destroy。

完整初始化后的这八个资源共 233764 字节。128 × 128 深度附件加入后，当前跟踪器为 299300 字节 / 9 项；这是本步托管范围的计量，不能当作完整 Globe 的实际显存。瓦片、极区缓存及既有其他资源仍须继续迁移和核对，HDR/MRT 附件尚未接入。旧地形参数缓冲的托管也不表示真实三维地形接口已经开放。

## 原生 GPU 验证

设备：Intel gen-12lp，非回退适配器；Edge 153.0.4234.32。使用现有 Vite 服务和 CDP 浏览器，执行：

```powershell
node --experimental-websocket tests/browser/verify-globe-managed-resources.cjs
node --experimental-websocket tests/browser/verify-globe-depth.cjs
```

新增验证调用实际 Globe3D 创建、帧渲染和销毁，只观察原生分配/释放，并在指定分配或绑定操作注入失败。结果见 [资源与失败记录](./s1-managed-resources/results.json)：

- 八个句柄 ID、实际 GPU 分配字节数、跟踪器记录和标签一致，存活期间未被销毁。
- 实际渲染 128 × 128、191 × 97、320 × 180、97 × 191、128 × 128；每段至少推进八个生产帧。常驻句柄保持相同，回到初始尺寸后托管计量恢复原值。
- 正常销毁后跟踪器、缓冲池和纹理管理器计量均为零；连续两次 remove 后每个常驻资源只销毁一次，句柄清空。
- 天空缓冲分配、基础纹理分配、地形参数绑定三处初始化失败均传播至 ready，已经分配的资源完整回收；所有已捕获分配的 destroy 次数均为一。
- 纹理创建失败按 TextureManager 的结构化 `GPU_TEXTURE_CREATE` 错误传播，并保留原始 cause。首轮测试错误地期待最外层直接返回注入消息；已修正断言为完整错误码、消息及 cause，未修改生产错误处理来迎合测试。
- 无 GPU 验证错误、悬挂 canvas 或非预期浏览器异常；预期的故障日志保留在记录中。

七个固定场景沿用 S0 的资源稳定与第 64 帧条件，完整结果见 [三维主链回归](./s1-managed-resources/globe-depth.json)。太空、轨道、低空、倾斜、日期变更线及两极 PNG 均与 [S0 固定场景](./s0-globe-ready.md) 的原图 SHA-256 一致，详见 [逐图比较](./s1-managed-resources/visual-comparison.json)，因此未重复存储相同图片。原生深度生产/读回、重建、遮挡与交互断言也通过。

## 工程门禁及后续

- `npx tsc --noEmit` 与 `npm run build` 通过。
- `npm test`：38 个文件 / 440 项通过。
- `npm run check:deps`：308 个 TS 文件，无违规。
- `npm run check:bundle`：JS gzip 174.16 kB / 350 kB、CSS 5.38 kB / 15 kB，通过。已有单 chunk 超过 500 kB 的构建提示仍在，独立 preset 包体尚未分开计量。

S1.2 尚不能勾选：还需完成缓存所有权、MRT/HDR、图读写与颜色空间；S1.1 帧/配置/统计契约以及 S1.3 扩展和恢复链也仍未完成。本次未声明全套特效、最终 50 次切换或三档性能已经验收。
