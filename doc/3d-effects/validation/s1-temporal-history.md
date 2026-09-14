# S1 — 独立时域历史与实际提交验收

[返回总目录](../README.md) · [管线与唯一契约](../02-rendering-pipeline.md) · [阶段验收](../08-implementation-and-validation.md)

2026-09-15，父提交 `ee0686b`。本次完成独立历史资源的生产接线：L0 契约 → L3 资源作用域 → L5 EP5 Context/生命周期 → L2 RenderGraph 实际提交 → L1 纹理释放。对应提交从本报告的 Git 历史追溯。

## 完成范围

每个声明历史的扩展拥有独立的具名双缓冲和有效状态。首帧、局部失效、共享帧失效、断帧、Resize、禁用与重启均有明确行为。历史仅在整帧实际提交成功后交换；后续通道失败、更新期间失效、提交抛错时不发布。已提交但仍在途的旧资源等最后一次使用完成再释放；设备销毁取消所有所属代次。纹理通过 L1 分配计量，常态帧复用纹理和对象池 token，不增加独立编码器或提交循环。

旧四参数 execute 和未声明历史的 EP5 保持兼容。扩展仅获取读写视图和局部 invalidate，不接收 submitted/seal 权限。完整接口、缓冲规则和调用顺序以 [02](../02-rendering-pipeline.md) 为准。Resize 回调失败后回到原尺寸的缺陷已复现并修复，过程见 [独立记录](../../bug-fixes/2026-09-15-temporal-history-resize-retry.md)。

## 原生验证

Windows、Edge 153.0.4234.32、Intel gen-12lp、原生 WebGPU，fallback=false。北京 `[116.3974,39.9093]`、高度 20000000 米、默认俯视方向、UTC 2026-06-21T04:00:00Z、时钟暂停，初始物理输出 257 × 191、DPR 1。测试通过同一个生产 Globe 图执行 ShaderAssembler/PipelineCache 编译的 EP5 Shader，并由 GPUUploader 读回实际纹理。

原生探针建立全尺寸两通道组和半尺寸四通道组。它们分别称 scene/cloud，用于验证将来两类算法所需的独立资源；不把测试递推公式当作 TAA 或体积云算法。探针 distance 数值通道写入实际几何原始反向深度，验证 r32float 存储和采样，不代表已计算云代表距离。

| 原生用例 | 观察结果 |
| --- | --- |
| 首帧/格式 | 两组均拒绝旧历史，颜色分别为 0.25/0.5；半尺寸 129 × 96；四种格式实际写入与读回 |
| 上一缓冲采样 | 次帧颜色 0.375/0.75、透射探针 0.375；由真实前帧递推得到 |
| 局部失效 | cloud 重新从 0.5 开始，scene 继续累积到 0.5 |
| 全帧失效 | camera-cut、time-jump、hidden、scene 均使两组重新开始 |
| 后序通道失败 | 前序已编码的 token 一起丢弃；实际提交数 0，原历史句柄与已提交帧号保持 |
| 编码中失效 | 已 seal 的前序历史没有被发布 |
| queue.submit 抛错 | 不交换历史，下帧重新开始 |
| Resize 失败后恢复原尺寸 | 重建资源，重新执行 onResize，首帧无效 |
| 奇数尺寸 | 259 × 193 对应 130 × 97，尺寸与历史失效一致 |
| 禁用/在途释放/重启 | 最后一次 GPU 使用前保留旧组，完成后组计数归零；重启拒绝旧值 |
| 实际设备重建 | 旧设备资源计量为 0、旧 Context 被拒绝，新设备首帧无效而次帧有效 |

全尺寸中心读回深度为 `0.03645283728837967`。半尺寸中心对应原图 `(128,96)`，其深度为 `0.03645225614309311`，分别与正确源像素在 1e-8 容差内一致。奇数尺寸下不能误用同一个原图中心像素作为两组的期望值。

稳定探针帧只提交一次、没有新纹理，共 11 个实际 draw，其中探针占 8 个；记录 CPU 编码约 2.70 ms、GPU render/compute 总计 0.524288 ms。该单帧样本证明统计接线和基本成本，不是 S6 的性能结论；GPU 计时存在驱动量化，零值不代表通道没有成本。完整统计见 [原始结果](./temporal-history/history.json)。最终未捕获 GPU 错误为 0、显存计量为 0、待调度 RAF 为 0；两个预期扩展错误为注入的后序执行错误及 Resize 错误，设备发出 lost/restored 各一次。

## 工程与回归

浏览器前置条件为 Vite `3011`、支持 WebGPU 的 Edge CDP `9223`。使用仓库现有构建依赖打包测试入口，避免开发模块请求链；没有新增 npm 依赖。

```powershell
node tests/browser/build-globe-recovery-fixtures.cjs
$env:TEST_BASE_URL='http://127.0.0.1:3011/artifacts/device-recovery-native.local/site'
$historyNode='C:\Users\WIN11\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe'
& $historyNode tests/browser/verify-globe-temporal-history.cjs
& $historyNode tests/browser/verify-globe-postprocess.cjs
& $historyNode tests/browser/verify-globe-clock.cjs
& $historyNode tests/browser/verify-globe-device-recovery.cjs
```

| 检查 | 最终结果 |
| --- | --- |
| 新历史单元测试 | 18 项通过，涵盖提交/丢弃、独立失效、分配回滚、设备尺寸上限、在途回收、迟到失败、非法声明与销毁 |
| `npm test` | 52 文件、550 项通过，保留最初 283 项基线 |
| `npm run build` | 类型和生产构建通过，1850 模块，index-BWRqOqju.js |
| `npm run check:deps` | 335 个 TypeScript 文件，无依赖违规 |
| `npm run check:bundle` | [报告](./temporal-history/bundle.json)：JS gzip 252508 字节 / 246.59 KiB，CSS gzip 5519 字节 / 5.39 KiB；350/15 KiB 门禁通过 |
| 原生历史专项 | [11 项](./temporal-history/history.json)通过 |
| 原生 EP5 回归 | [16 项](./temporal-history/postprocess.json)通过 |
| 原生时钟回归 | [9 项](./temporal-history/clock.json)通过 |
| 原生设备回归 | [9 项](./temporal-history/recovery.json)通过 |

源码和实际测试构建产物哈希见 [清单](./temporal-history/source-manifest.json)。验证过程中先后修正了运行 Node 缺少全局 WebSocket、半尺寸深度期望像素错误，以及把 device:lost 当作普通 error 的探针断言错误。另有一次 Vite 清理 dist 的 `ENOTEMPTY` 失败，原命令重试通过；最后的设备回归曾因被测页面导航/关闭中断，保持代码及产物不变单独重跑通过。未关闭清理、未放宽断言或预算。以上失败和中断运行不计入通过结果。

## 阶段状态

S1.3 的 EP5 Context、独立历史、取消、设备恢复和扩展错误状态已验收；S1 仍须完成真实效果状态与预算汇总。场景 TAA/云重建算法、物理效果、正式 API/面板/预设，以及 S6 的固定截图、50 次全特效模式切换和三档性能均继续按文档实施。本次不提前勾选这些任务。
