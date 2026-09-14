# NoOp 后处理启用后丢失输出

## 1. 问题概述

2026-09-15，检查 S1 EP5 接口时发现 `createNoOpPostProcessPass` 启用后仍没有编码任何绘制。生产链会将下一个 HDR 附件当作其输出，因此直通效果会显示未写入或旧的颜色。当前状态：已修复并通过原生回归。

## 2. 复现环境与前置条件

基线 `59dd13b`。Windows、Edge 153.0.4234.32、Intel gen-12lp、原生 WebGPU、非 fallback，GPU timestamp-query 可用。开发入口 `http://127.0.0.1:3011/tests/browser/globe-postprocess.html`，验证脚本使用 CDP 9223。沿用生产 Globe 256 × 256 后调整至 257 × 191、DPR 1、北京上空和暂停时钟的测试场景；NoOp 用例在既有相机/时间回归后执行，位置已恢复为 `[116.3974, 39.9093, 20000000]`（度、度、米），默认正俯视，UTC 2026-06-22T04:00:00Z，无影像源、基础天空/大气/极区关闭。

## 3. 复现步骤与证据

1. 等待 Globe 和后处理链初始化，读取没有后处理的实际 HDR。
2. 通过公共工厂注册 NoOp，保持默认禁用，确认不会加入渲染图。
3. 启用 NoOp，提交一帧，比较其 HDR B 与原始 HDR。

源码确认 execute 的启用分支为空。修复前原生验证实际失败：输入 `[0.9697265625, 0.9697265625, 0.9697265625, 1]`，输出 `[0, 0, 0, 0]`，断言为 `Enabled NoOp must copy input RGBA`。

## 4. 定位过程与根因

后处理图按启用的 pass 数量切换 HDR A/B。工厂虽然提供可写 enabled 和 setEnabled，却将启用与禁用都实现为空操作，违反 execute 必须生成 outputColor 的契约。

## 5. 修复过程

实现位于 [noop-postprocess.ts](../../src/packages/extensions/src/noop-postprocess.ts)，原 custom-postprocess 导入路径和包入口通过重导出保留。默认禁用，启用后由 vertex_index 生成全屏三角形；独立投影/几何/样式通过注入的 ShaderAssembler 组装，PipelineCache 异步编译。逐 texel textureLoad 复制 RGBA，禁止过滤、混合或显示域变换，不读写场景深度。

首次实现仍输出黑色，检查管线构造发现：未提供 vertexBuffers 时，PipelineCache 使用普通几何的标准顶点布局。改为显式空数组后，程序化全屏几何无需绑定顶点缓冲，原像素断言通过。没有删除断言或放宽比较。

每个设备代次共享固定模块和管线键，不按注册 id 创建不同编译变体；移除只丢弃当前实例的绑定和借用引用，不能清空其他 pass 正在使用的共享缓存。没有新增 GPU 缓冲或中间纹理。尺寸和输入变化更新绑定，稳定帧复用描述对象。

setup 去重、编译失败后允许重试；取消或销毁期间返回的管线不发布。destroy 幂等，销毁后启用/调用明确报错。保留四参数 execute，零尺寸和禁用时暂停；输入输出同一视图、非法尺寸、未知 Uniform、缺失类型化服务均明确报错。由于原工厂没有实际绘制，新 setup 必须使用宿主的 shaderAssembler/pipelineCache 并等待 Promise；生产宿主已支持该契约。

## 6. 修复验证与回归

| 验证 | 实际结果 |
| --- | --- |
| `npm test` | 49 文件、512 项通过 |
| `npm run check:deps` | 328 个 TypeScript 文件，无层级违规 |
| `npm run build` | TypeScript 和生产构建通过，1835 个模块 |
| `npm run check:bundle` | JS gzip 245299 字节 / 239.55 KiB，CSS 5519 字节 / 5.39 KiB，350/15 KiB 门禁通过；[原始报告](../3d-effects/validation/noop-postprocess/bundle.json) |
| `$env:TEST_BASE_URL='http://127.0.0.1:3011'; node --experimental-websocket tests/browser/verify-globe-postprocess.cjs` | 原有 12 项加 2 项 NoOp 验证全部通过；[14 项原始结果](../3d-effects/validation/noop-postprocess/results.json) |

同一复现场景的输入和输出均为 `[0.9697265625, 0.9697265625, 0.9697265625, 1]`。257 × 191 的全部 49087 像素按字节相等，覆盖一、二、三个直通 pass 的 HDR A/B 路由、删除后余下通道及 10 次注册/移除；管线缓存条目数保持不变。独立 3 × 5、1 × 1、7 × 2 的半精度图案覆盖负值、超过 1 的高亮、非不透明 alpha、零 alpha 下的非零颜色，120 个分量全部按位相等。

额外覆盖零尺寸、禁用、非法尺寸、同视图读写拒绝、未知 Uniform、并发 setup、AbortSignal 取消、编译等待期间销毁、受控编译失败及重试、重复销毁。编译延迟/失败通过测试服务包装控制，绘制与最终编译继续使用真实 WebGPU。未捕获 GPU 错误为 0，销毁后共享 GPU 计量为 0。

两个直通 pass 的稳定帧为一个 encoder、一次 submit、零纹理分配，实际新增两次 draw。该帧总 CPU 编码 0.5 ms、GPU 0.393216 ms；两个直通节点各观测 0.065536 ms。GPU 时间具有量化，以上仅为 257 × 191 单帧成本证据，不能作为三档性能或目标帧率结论。

一次开发页初始化超过原有 30 秒等待。确认进程终止后使用启动观察脚本确认模块加载完成，再执行原断言；最终 [观察结果](../3d-effects/validation/noop-postprocess/startup.json) 有 233 个模块且 postReady 为 true。未把超时标成通过。源码与测试输入的归一化 LF 哈希见 [清单](../3d-effects/validation/noop-postprocess/source-manifest.json)。

生产主包仍为 `index-Dfozj9Fi.js`，未使用的工厂可被 Tree-Shaking 移除。既有大 chunk 提示及尚未独立打包的 2D 预算说明保持；本次没有改变预算。

## 7. 结论与后续状态

NoOp 现已提供真实输出，原复现及 EP5 相邻回归通过。此记录只跟踪直通绘制与生命周期；完整大气、云、时域效果及 S1 其余任务仍按设计推进。[返回三维方案](../3d-effects/README.md)。
