# S1 — 共享帧上下文与 EP5 update 验收

[返回总目录](../README.md) · [渲染管线](../02-rendering-pipeline.md)

2026-09-15；基线 `f2e9c53`，本次实现提交通过 Git 历史追溯。主场景现已提供完整 `GlobeEffectsFrameContext`，EP5 的 update/execute 消费同一成功提交历史；此报告不代表 S1 或 S2—S6 全部完成。

## 实现与接口

[共享类型](../../../src/packages/core/src/types/globe-effects-frame.ts) 定义时间、公共相机/视口、前后未抖动 RTE 矩阵和投影/裁剪/抖动、Float64 ECEF 原点与 high/low、天体、实际 A/B 输入和 G-buffer 视图/格式、场景和 Surface 版本及失效原因。

[L2 提交状态](../../../src/packages/gpu/src/l2/globe-frame-state.ts) 同时写入现有运动 Uniform 和 EP5 上下文；失败不提交、不推进前帧。生产相机复用两个槽，异步拾取继续捕获小型 CPU 快照。历史失效覆盖当前链的影像与极区纹理发布、环境/影像源变化、扩展配置、CSS/DPR、隐藏、日期/相机跳转和失败。旧四参数 execute 保持；声明 update 的扩展需要支持完整上下文的宿主。

完整修复过程见 [场景历史与 EP5](../../bug-fixes/2026-09-15-globe-scene-history.md)；原生回归发现并修复的初始化负 RAF 间隔另见 [首帧记录](../../bug-fixes/2026-09-15-globe-raf-first-frame.md)。

## 命令与实际结果

在仓库根目录执行，原生验证设置 `$env:TEST_BASE_URL='http://127.0.0.1:3011'`，CDP 使用本机 9223 端口。Windows、Edge 153.0.4234.32、Intel gen-12lp，原生 WebGPU，非 fallback，GPU timestamp-query 可用。

| 检查 | 结果 / 证据 |
| --- | --- |
| `npm test` | 49 个测试文件、512 项通过；新增 8 项 [帧状态测试](../../../tests/gpu/globe-frame-state.test.ts) |
| `npm run check:deps` | 327 个 TypeScript 文件，无层级违规 |
| `npm run build` | TypeScript 和生产构建通过；1834 个模块，`index-Dfozj9Fi.js` |
| `npm run check:bundle` | [原始报告](./frame-context/bundle.json)：JS gzip 245299 字节，239.55 KiB；CSS gzip 5519 字节，5.39 KiB；350/15 KiB 门禁通过 |
| `node --experimental-websocket tests/browser/verify-globe-postprocess.cjs` | [12 项结果](./frame-context/postprocess.json)，真实附件采样、A/B、setup、update/execute 连续错误、恢复、Resize/零尺寸恢复、延迟影像、更新期间失效/注销和资源释放 |
| `node --experimental-websocket tests/browser/verify-globe-clock.cjs` | [9 项结果](./frame-context/clock.json)，含新增首帧早到、实际生产 RAF、时钟、天体与 HDR 照明 |
| `node --experimental-websocket tests/browser/verify-globe-frame-graph.cjs` | [原帧图结果](./frame-context/frame-graph.json)，兼容未提供完整上下文的旧 L2 宿主、颜色、运动、失败/尺寸历史与拾取 |
| `node --experimental-websocket tests/browser/verify-globe-depth.cjs` | [七场景及交互结果](./frame-context/depth.json)、[DepthManager](./frame-context/depth-manager.json)，反向深度、阴影、拾取、读回和操作均通过 |

新 EP5 原生用例直接让 WGSL 采样上下文的法线、速度、深度，并将历史有效位写到真实 HDR 附件，随后读回比较。测试覆盖成功 update 后 execute 连续失败 5 次，以及 update 自身连续失败 5 次；均自动禁用，后者没有 execute 或 submit。销毁后共享 GPU 计量为 0，未捕获 GPU 错误为 0。稳定后处理帧保持一个 encoder、一次 submit、零纹理分配。

开发页首次加载有数次超过原有初始化等待限制，均在确认进程终止后继续诊断，没有将其当作 GPU 断言通过。最终 [启动观察](./frame-context/startup.json) 显示模块加载推进，随后 renderer ready 并已提交 147 帧；原生验证再执行通过。首次深度测试输出量化断言也已按半精度存储的真实语义修正，详见场景历史记录。

## 固定画面

1280 × 720、DPR 1、固定 UTC 时间；沿用必要影像 ready、资源稳定 500 毫秒后第 64 帧截图规则。七张图均已实际查看，与 `cfae5ff` 的七张基线逐像素及 SHA-256 相同，见 [比较数据](./frame-context/visual-comparison.json)。屏幕往返误差均在 0.1 像素内。

[太空](./frame-context/space.png)、[轨道](./frame-context/orbit.png)、[低空](./frame-context/low.png)、[倾斜](./frame-context/tilted.png)、[日期变更线](./frame-context/dateline.png)、[北极](./frame-context/north.png)、[南极](./frame-context/south.png)。这些是既有基础渲染回归，低分辨率底图的放大外观保持一致；没有将它们当作尚未实现的六个全特效预设验收。

## 剩余范围

本次只完成 S1 中共享帧契约、EP5 update 和当前场景的全帧历史版本。抖动输入真实为零，尚未实现 TAA；云/TAA 独立历史、局部反遮挡拒绝、完整配置与效果状态/预算汇总、设备自动恢复仍需继续。大气 LUT、云、阴影接入、光学滤镜、中文面板、六预设与最终 50 次模式切换及三档性能仍按设计实施。

生产构建仍有既有的大 chunk 提示；2D 尚未单独打包，本次未修改预算。源码及验证输入的 SHA-256 见 [清单](./frame-context/source-manifest.json)。
