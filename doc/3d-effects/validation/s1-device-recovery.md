# S1 — 原生设备恢复验收

[返回总目录](../README.md) · [渲染管线](../02-rendering-pipeline.md) · [接口](../06-api-and-controls.md)

2026-09-15，代码基线 `b0a1dec`，对应改动由本报告 Git 历史追溯。生产 Globe 已在设备丢失后停止 RAF、释放旧代次并重新创建适配器、设备、Surface、L1 服务、五条基础管线、帧图附件和 EP5。基础设备就绪与可选效果初始化保持独立。

## 行为与边界

[L3 DeviceRecovery](../../../src/packages/runtime/src/device-recovery.ts) 管理初始化、恢复、错误和销毁，复用现有重试策略：首次构建失败后最多重试 3 次，退避为 1/2/4 秒并带既有抖动，上限 30 秒。达到上限保留真实错误，停止提交；Globe `retryDevice()` 返回当前构建完成的 Promise，允许不更换 CPU 宿主而重试。`deviceStatus` 是独立只读快照，包含 state、generation、attempt、reason。

代次取消发生在释放之前。requestAdapter、requestDevice、管线 warmup 后都检查取消；不可取消的旧驱动操作仍被观察，迟到设备主动销毁，迟到管线不能覆盖新引用。释放逐一执行各拥有者，即使其中失败，也处理其余资源并上报原因。正常 `remove()` 不发 device:lost/restored；通过所有权识别主动退出，外部对活跃设备调用 destroy 仍触发恢复。

保留相机、仿真时间与倍率、L4 效果目标、影像源、极区选项和扩展注册表。重建 EP5 使用新错误边界，旧 setup 的迟到失败不污染当前代次。成功设置的 scalar/vector Uniform 和 enabled 状态按同一个注册工厂恢复；显式注销后重新注册开始新状态。纹理/管线/时域历史从不跨设备保留。首个恢复帧历史无效，下一稳定帧恢复。

`ready()` 仍表示首次初始化，已兑现的 Promise 不因后续丢失倒退；首次最终失败后该 Promise 保持拒绝，手动恢复须等待 `retryDevice()`。load 只发一次，后续成功恢复通过 InternalBus 发 device:restored。设备状态 ready 表示基础资源可绘制；EP5 的异步状态继续由 postprocessing.getStatus() 反映。

## 实际验证

Windows、Edge 153.0.4234.32、Intel gen-12lp，原生 WebGPU、非 fallback。核心场景为北京 `[116.3974,39.9093]`、250000 米、bearing 0° / pitch -30°、UTC 2026-06-22T04:00:00Z、暂停时钟、257 × 191、DPR 1。资产场景在 2000 万米使用本地 NaturalEarthII 图片，影像最高层级 0，并同时加载两极 URL。

开发模块加载曾超过原来的 30 秒就绪窗口，因此通过 [构建脚本](../../../tests/browser/build-globe-recovery-fixtures.cjs) 将同一批原生测试入口及生产模块打包，再运行原断言；没有放宽就绪超时或图像/资源断言。构建测试入口不替代应用生产构建。运行时仅销毁测试自己创建的原生设备，没有制造系统 GPU/驱动崩溃。该机制及资源要求可参见 [GPUDevice.lost 文档](https://developer.mozilla.org/en-US/docs/Web/API/GPUDevice/lost)。

```powershell
node tests/browser/build-globe-recovery-fixtures.cjs
$env:TEST_BASE_URL='http://127.0.0.1:3011/artifacts/device-recovery-native.local/site'
node --experimental-websocket tests/browser/verify-globe-device-recovery.cjs
node --experimental-websocket tests/browser/verify-globe-clock.cjs
node --experimental-websocket tests/browser/verify-globe-postprocess.cjs
```

| 检查 | 结果 |
| --- | --- |
| 设备调度测试 | 11 项：并发启动去重、取消、迟到结果、有界重试、销毁、清理失败和回调重入 |
| `npm test` | 51 文件、532 项通过 |
| `npm run check:deps` | 332 个 TypeScript 文件，无层级违规 |
| `npm run build` | TypeScript/生产构建通过，1849 模块，index-CQG1nV4h.js |
| `npm run check:bundle` | [包体报告](./device-recovery/bundle.json)：JS gzip 250368 字节 / 244.50 KiB，CSS gzip 5519 字节 / 5.39 KiB，350/15 KiB 门禁通过 |
| 原生恢复专项 | [9 项结果](./device-recovery/recovery.json)：连续三次重建；重新注册；请求失败重试；旧 EP5 迟到失败；影像/极区在途重建；首次 ready 前丢失；设备请求中移除；重试耗尽后手动恢复；退避中移除 |
| 原生时钟回归 | [9 项结果](./device-recovery/clock.json)通过 |
| 原生 EP5 回归 | [16 项结果](./device-recovery/postprocess.json)通过 |

连续三次恢复的 392696 字节 HDR 与原始场景逐字节一致，拾取正常，CPU 配置与日期未替换；每次首帧历史无效、下一帧有效。同名重新注册的 EP5 实际执行 1 次 draw，输出保持 HDR。影像/极区专项共 9 个请求，其中 3 个旧请求跨越丢失；旧极区信号已取消，迟到结果不发布，场景经历三个设备代次，后两个代次完成加载后的 392696 字节 HDR 保持一致。旧资源计量和移除后计量均为 0。

受控 requestDevice 失败、初始化丢失等共上报 7 条预期 GPU_DEVICE_LOST；未捕获 GPU 错误为 0，最终待调度 RAF 为 0。旧异步 EP5 拒绝不增加当前错误数。恢复期间没有帧提交，基础恢复后沿用同一生产帧循环；普通帧仅增加无分配的 ready 判断，没有新增渲染通道。

源码、测试输入及测试构建产物哈希见 [清单](./device-recovery/source-manifest.json)。测试过程中修正了用例计数、局部变量重名及在构建未成功时误启动旧产物的问题；失败和中断运行不计入本报告，以上结果来自最终成功打包后的完整运行。

## 阶段状态

设备恢复闭环已完成；S1 仍需独立历史资源与完整效果状态/预算汇总。S2—S6 的物理效果、完整面板、50 次全特效模式切换及三档性能仍按设计推进。本次原生设备销毁测试不声称覆盖所有物理驱动故障。现有大 chunk 提示及 2D 尚未独立打包的限制仍保留，预算未调整。
