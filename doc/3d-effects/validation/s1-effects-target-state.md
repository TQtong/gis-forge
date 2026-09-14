# S1 — 完整配置契约与 L4 目标状态验收

[返回总目录](../README.md) · [公共接口](../06-api-and-controls.md) · [默认值](../07-presets-and-assets.md)

2026-09-15，基线 `b460485`，对应提交由此文档的 Git 历史追溯。本次完成 S1.1 中剩余的配置/统计类型和公开入口，以及 L4 原子目标状态。Globe3D 的实际天空/大气开关已经消费这份状态；完整效果 facade 和状态汇总仍待真实通道接入。

## 实现与实际接入

- [L0 类型](../../../src/packages/core/src/types/globe-effects.ts) 完整定义质量、云层、全部效果配置、递归更新和效果/通道统计；core/types、core、preset-3d 重导出同一契约。配置错误统一为 `CONFIG_INVALID_EFFECTS`，包含字段路径和预期值。
- [L4 状态](../../../src/packages/scene/src/globe-effects-state.ts) 维护完整默认值与不可变目标。对象递归更新、undefined 跳过、数组整体替换；最多四个完整云层，id 唯一，未知字段/枚举/非有限值/非法范围整体拒绝。只有 LUT URL 允许 null。
- 有限风向归一化到 `[0,2π)`，处理负零和微小负值舍入到整圈的边界。相同归一化配置保留当前对象与版本，不重复清空历史。调用者数组与条目不能修改已保存配置，snapshot 返回独立的深层只读副本。
- Globe 构造在挂载 canvas 前验证已有环境选项。两个 setter 通过 L4 严格验证布尔值；当前天空/大气绘制直接借用目标状态。配置版本纳入共享帧 sceneVersion，只有有效变化才同步使历史失效，拒绝更新不影响像素或历史。修复过程见 [环境入口记录](../../bug-fixes/2026-09-15-globe-effects-target-state.md)。

## 执行与证据

Windows、Edge 153.0.4234.32、Intel gen-12lp，原生 WebGPU、非 fallback；GPU timestamp-query 可用。原生命令使用 `$env:TEST_BASE_URL='http://127.0.0.1:3011'`，CDP 为 9223。

| 检查 | 实际结果 |
| --- | --- |
| `npm test -- tests/scene/globe-effects-state.test.ts` | 新增 9 项配置契约测试通过 |
| `npm test` | 50 文件、521 项通过 |
| `npm run check:deps` | 330 个 TypeScript 文件，无层级违规 |
| `npm run build` | TypeScript 和生产构建通过，1848 个模块，`index-Cyg2RkV6.js` |
| `npm run check:bundle` | [报告](./effects-target-state/bundle.json)：JS gzip 247491 字节 / 241.69 KiB，CSS 5519 字节 / 5.39 KiB；350/15 KiB 门禁通过 |
| `node --experimental-websocket tests/browser/verify-globe-postprocess.cjs` | [16 项原生结果](./effects-target-state/postprocess.json)，既有 14 项全部保留，新增构造验证和实际环境状态/像素验证 |
| `node --experimental-websocket tests/browser/verify-globe-clock.cjs` | [9 项时钟回归](./effects-target-state/clock.json)，包含构造验证、RAF、日期/倍率、历史、天体照明、视差及释放 |

新增原生测试拒绝 8 组非法构造输入且没有遗留 canvas；拒绝 12 组非法 setter 输入，目标对象、版本、完整 HDR 图像和历史有效位保持。启用天空及大气均改变实际 HDR，并清除本帧历史有效位；下一稳定帧恢复。重复设置相同值不重置历史。关闭后 257 × 191 HDR 的全部字节恢复为原始值，旧快照不随状态变化。

环境专项位于北京 `[116.3974,39.9093]`、250000 米，bearing 0° / pitch -30°，UTC 2026-06-22T04:00:00Z、时钟暂停、DPR 1。初次选择 2000 万米的太空视角，天空开关没有像素差异；检查现有 shader 和清屏常量，确认两者在该高度颜色相同，随后改用同时可见地平线、天空和大气壳的场景验证，没有更改渲染算法或放宽断言。结果中的 changedBytes 是变化字节数，不是像素数。

最终未捕获 GPU 错误为 0，销毁后共享资源计量为 0。基础生产帧与已存在 EP5 的单 encoder/单 submit 行为继续受原断言覆盖；本次没有新增绘制通道、纹理或 Uniform，帧循环只读取不可变目标引用与版本。完整默认值和更新解析只发生在构造/配置调用阶段。

开发页冷启动较慢，先观察模块加载就绪再执行原生断言；[最终启动记录](./effects-target-state/startup.json) 有 246 个模块且 postReady 为 true。源码和验证输入的归一化 LF SHA-256 见 [清单](./effects-target-state/source-manifest.json)。

## 保留范围

完成类型和保存目标不会让对应效果就绪。本次没有公开 `Globe3DOptions.effects` 或 `setEffects/getEffects/getEffectsStats/setDemoScene` 空方法；完整 facade 随 S2—S4 的物理通道、加载状态和资源拥有者接入。GPU 统计类型已经定义，但生命周期/预算/请求与实际档位汇总、独立时域历史和设备恢复仍需继续。六预设、中文面板、完整 50 次模式切换与三档性能仍按设计执行。

生产构建仍有既有的大 chunk 提示，2D 尚未独立打包；本次未修改预算。原始 283 项规划测试基线保持历史记录，当前测试数为 521。
