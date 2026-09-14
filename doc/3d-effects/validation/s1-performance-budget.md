# S1 — 生产效果状态、资源计量与性能预算验收

[返回总目录](../README.md) · [管线契约](../02-rendering-pipeline.md) · [接口契约](../06-api-and-controls.md)

日期：2026-09-15。实现基线为 `9513823`，本次父提交为文档复核 `0400d47`；实际源码、测试与构建哈希见 [清单](./performance-budget/source-manifest.json)。本次完成 S1.4，并结合已有 S1 验收及本次模式回归关闭 S1 管线基础阶段。S2—S6 的物理效果、内置几何、面板和最终性能验收仍待实现。

## 实际调用链与边界

Globe 每帧从同一个 L2 RenderStats 历史环读取最新已提交且计时已结算的样本，写入复用的 PerformanceSample。L3 PerformanceManager 按提交帧号去重，CPU 编码与 GPU timestamp 分别检查，不相减，也不把在途瓦片数当成新请求数。CPU 当前覆盖图的编码区间；GPU 覆盖已观测的非重叠原生 pass，不包含 copy/resolve 或显示等待，不据此推导实际 FPS。

默认预算保持 CPU 4 ms、GPU 12 ms、帧编码 1000/60 ms、draw 200、triangle 2000000、每帧新请求 6。后两类只能消费实际提供的数据；已知计数是不完整总量时可用作超限的下界，但恢复触发该类降级需要完整计数。pending 不参与判定，busy/incomplete/error 不能证明可以恢复。由 GPU 超限触发的动作不能使用缺失 GPU 时间的样本恢复。

生产只注册实际支持的能力：关闭 EP5 组 → 输出边长缩放至 0.75 → 缩放至 0.5；分别在连续 30 个超预算样本时执行，连续 60 个可验证达标样本后反序恢复。未接通的 MSAA、标注、SSE 和阴影能力不会产生虚假的动作记录。保留旧 PerformanceManager 无 capabilities 参数的动作规划用法；生产明确提供真实回调。回调失败保留真实栈状态，移除较早能力时先撤销依赖它的后续动作。错误来自 L0 集中错误码。

EP5 的预算门独立于用户 enabled 和 Uniform。暂停停止原生通道、断开 HDR B、释放历史和声明的中间纹理；提交仍在途时等待实际完成。恢复时重新分配尺寸相关资源并从无效历史开始。GPU 设备重建前撤销旧代次的预算状态，新代次继续使用用户最新目标。Canvas 物理尺寸与 MRT/HDR 同时缩放，CSS 尺寸和地理坐标不改变，拾取使用实际输出尺寸。

`getEffectsStats()` 由 L4 合并实际 EP5 所有者、L1 字节计量与最后成功提交的通道统计，包含初始化、失败、禁用和预算原因。当前统计对象为实际注册的 EP5；既有基础天空/大气仍与主照明共用节点，其成本留在整帧统计中。尚未实现的物理大气、云等不会被目标配置冒充为 ready。任意 EP5 没有声明三档采样能力，因此 `effectiveQuality=null`；`requestedQuality` 保持 scene 中的 medium，实际 Surface 缩放另用 `renderScale` 表示。后续内置算法须提供其真实执行档位。

作用域显存来自实际所属资源 id 在共享 L1 tracker 中的记录，包括池内缓冲和正在退休的纹理；不使用 TextureManager 的全局 totalBytes 冒充自身占用。总量再加共享 HDR B 的去重字节数，不重复计入基础附件、共享管线或查询集。无查询能力时 GPU 时间为 null；禁用/移除后尚未产生新帧时保留最后提交的实际 draw 数，状态与帧号明确区分。

## 原生专项

环境为 Windows、Edge 153.0.4234.32、Intel gen-12lp，原生 WebGPU，非 fallback。北京 `[116.3974,39.9093]`，海拔 20000000 米，UTC `2026-06-21T04:00:00Z`，时钟暂停，257 × 191 物理像素、DPR 1，关闭基础天空/大气，影像最大层级 0。

[测试入口](../../../tests/browser/globe-performance.html) 注册一个真实着色通道：托管 Uniform、全尺寸中间纹理、半尺寸双历史，共发出 10 次原生 draw 并输出线性 HDR 0.25。另有一个禁用的独立作用域。测试以构造选项将 draw 预算分别设为 5 和 1，时间预算设为 1000 ms，明确以真实命令数量触发降级，不注入伪造性能样本。此配置用于确定性功能测试，不代表默认性能目标或三档画质。

| 用例 | 真实结果 |
| --- | --- |
| 状态、归属与绘制 | 初始化中仅计所属 16 字节；启用后两作用域加 HDR B 共 983568 字节，效果 draw 为 10；两个作用域不重复计全局显存 |
| 第 30 个超限样本 | 效果 draw 10 → 0、总 draw 13 → 3；效果字节 983568 → 32；HDR B 移除，基础输出恢复，用户 enabled 仍为 true |
| 第 60 个达标样本 | 效果 draw 恢复为 10，字节恢复为 983568，输出仍为 0.25；onResize 再次执行，历史无效后重新收敛 |
| 用户目标更新 | 暂停期间用户关闭通道，撤销预算后仍关闭，未覆盖最新目标 |
| 初始化失败与重试 | 失败作用域为 0 字节并报告 error；修正后重试得到真实禁用状态及 16 字节 Uniform |
| 编码途中改变预算门 | 整帧丢弃、没有提交，保留上次帧号；恢复后拒绝旧历史 |
| 实际分辨率与拾取 | 附件依次 257×191 → 193×143 → 129×96；CSS 保持 257×191，中心地理拾取仍命中 |
| 设备代次恢复 | 旧资源为 0 字节，旧 Context 拒绝分配；恢复用户目标与原尺寸，首帧历史无效 |

29 个稳定帧恰好提交 29 次且没有新增纹理。单帧观察：恢复后的 CPU 编码约 0.30 ms、GPU 0.327680 ms；禁用后约 0.30 ms、GPU 0.065536 ms。这是小尺寸探针的样本，不是 1080p、600 帧或全效果性能结论。完整结果见 [8 项专项数据](./performance-budget/performance.json)。两个预期扩展失败均被捕获，未捕获 GPU 错误为 0，最终显存和待执行 RAF 为 0。

## 回归与工程门禁

```powershell
$performanceNode='C:\Users\WIN11\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe'
& $performanceNode tests/browser/build-globe-recovery-fixtures.cjs
$env:TEST_BASE_URL='http://127.0.0.1:3011/artifacts/device-recovery-native.local/site'
& $performanceNode tests/browser/verify-globe-performance.cjs
& $performanceNode tests/browser/verify-globe-temporal-history.cjs
& $performanceNode tests/browser/verify-globe-postprocess.cjs
& $performanceNode tests/browser/verify-globe-clock.cjs
& $performanceNode tests/browser/verify-globe-device-recovery.cjs
$env:TEST_BASE_URL='http://127.0.0.1:3011'
$env:TEST_PHASE='app'
& $performanceNode tests/browser/verify-planar-depth.cjs
```

| 检查 | 结果 |
| --- | --- |
| 新预算/汇总及统计回归 | 20 项通过，含 16 项新增：CPU/GPU 独立性、去重、不可用测量、部分计数、失败回滚、依赖撤销、用户目标和快照 |
| `npm test` | 54 文件、566 项通过，保留初始 283 项基线 |
| 类型/生产构建 | `npx tsc --noEmit` 与 `npm run build` 通过，1853 模块 |
| 依赖边界 | `npm run check:deps` 通过，338 个 TypeScript 文件 |
| 包体 | [报告](./performance-budget/bundle.json)：JS gzip 256184 字节 / 250.18 KiB，CSS 5519 字节 / 5.39 KiB；350/15 KiB 门禁通过 |
| 原生回归 | [历史 11 项](./performance-budget/history.json)、[EP5 16 项](./performance-budget/postprocess.json)、[时钟 9 项](./performance-budget/clock.json)、[设备恢复 9 项](./performance-budget/recovery.json)通过，连同新专项共 53 项 |
| 实际应用模式切换 | [50 次记录](./performance-budget/mode-switches.json)通过；含 5 次仍在 requestDevice 的快速切换，最终只有 1 个存活设备、1 张主深度附件，无 GPU 错误 |

已检查 [切换后的实际画面](./performance-budget/app-after-50.png)：最终模式为 2.5D，地图片段和面板正常，无加载遮罩或黑屏。此项验证当前管线基础与 React StrictMode 生命周期；S6 仍须在完整特效和新面板接入后重做其固定场景及 50 次切换，不能复用本次截图作为完整效果验收。

验证过程中，首批旧脚本未统一 TEST_BASE_URL，时钟开发入口未在就绪窗口内加载；随后统一使用本次打包入口，另遇一次 CDP Runtime.enable 超时。上述失败运行未计入结论。保持源码、构建和断言不变，单独重跑时钟及设备恢复通过，未放宽超时、移除断言或使用旧构建结果。现有大 chunk 提示与 2D 尚未独立打包的限制保留，预算未放宽。
