# 极区资源创建、替换与取消生命周期

## 1. 问题概述

2026-09-14，已修复并验证。极区网格和纹理原先未纳入 L1 管理，程序纹理及 URL 纹理的绑定组创建失败会留下未回收纹理。独立请求控制器没有保存在极区状态中，销毁也无法立即取消加载。修复后创建失败完整回滚，替换失败保留旧图，销毁后旧请求不再发布资源。

## 2. 环境与前置条件

修复前提交 `b7c5e4f`，Windows、Edge 153.0.4234.32、Intel gen-12lp 原生 WebGPU（非 fallback）。Vite 地址为 `http://127.0.0.1:3010`，浏览器 CDP 为 `http://127.0.0.1:9223`。通过现有 `tests/browser/globe-depth.html`，等待真实 Globe ready，再暂停 RAF。参考纹理使用项目内 `NaturalEarthII/0/0/0.jpg`。

新增生命周期入口为 [globe-polar-resources.html](../../tests/browser/globe-polar-resources.html)，使用默认北京上空 2000 万米相机、256 × 256 视口、pixelRatio=1，首先关闭极区，再通过实际 facade 延迟启用。创建、上传、绑定、队列和解码均为真实浏览器实现；仅注入指定失败或延迟 Promise 交付，以覆盖不易稳定触发的边界。

## 3. 复现步骤与证据

1. 观察真实 device.createBuffer/createTexture 及对应资源 destroy 调用。
2. 用空 PolarCapState 调用实际 createPolarCapResources，只在北极程序纹理的 bind group 创建处注入异常。
3. 捕获异常后调用实际 destroyPolarCapResources。两个已发布到状态的缓冲各销毁一次，但未发布的纹理没有销毁，跟踪器前后均为 2691516 字节。
4. 对已有极区调用实际 URL 加载，以项目本地真实影像解码并上传，仅在 URL bind group 创建处注入异常。旧纹理得到保留，但新纹理未回收。

修复前原始结果已保存到 [before.json](../3d-effects/validation/s1-polar-resources/before.json)。两条失败路径的未发布纹理 `destroyCalls` 都为 0，排除了“只是跟踪标签缺失”的解释。

## 4. 根因

程序与 URL 纹理先直接创建 GPUTexture，再上传和绑定，成功前没有临时资源所有权。失败之后 destroy 函数只查 state，无法找到尚未发布的纹理。网格索引与顶点也直接创建，不能统一计量；北极和南极分阶段发布到正式状态，第二极失败会留下半套状态。

URL 加载控制器是函数局部变量；timeout 只在 fetch 成功返回时清理，未覆盖请求 body 与解码的完整生命周期。加载标志没有请求身份，旧请求的 finally 可能影响销毁后重新创建的状态。首次延迟启用极区还需与启动路径统一应用已配置的 URL。

## 5. 修复过程

1. [globe-types.ts](../../src/packages/preset-3d/src/globe-types.ts) 为两极保存四个 BufferHandle、两个 TextureHandle、请求控制器和预分配 RTE 数组。
2. [globe-polar-cap.ts](../../src/packages/preset-3d/src/globe-polar-cap.ts) 在临时组中准备两极，先保存句柄再上传；只有全部成功才发布。任何失败通过 L1 释放临时组，并传播 `GPU_RESOURCE_CREATE` 及原始 cause。
3. URL 纹理在完成解码、上传和绑定后才替换旧纹理；异常释放未发布句柄、关闭 bitmap，保留原绑定并传播 `DATA_TILE_LOAD`。请求去重、设备服务身份和控制器身份共同阻止过期结果写回。
4. 原有 15 秒超时扩展到 body/解码阶段；AbortSignal 同时立即清除计时器。原生解码不能强制中断，晚到结果关闭后丢弃；旧 finally 只清理自己的请求标志。
5. [Globe3D](../../src/packages/preset-3d/src/globe-3d.ts) 启动和首次延迟启用共享自定义 URL 加载逻辑。销毁通过原有所有者路径取消并释放极区资源；普通可见性开关继续复用资源。渲染使用 `meshToRTEInto` 和 GPUUploader，程序纹理和几何算法不变。

第一次 GPU 全流程通过后，审查补上了“销毁时立即清 timer，无须等待原生解码”的处理。随后一次 CDP 运行在页面重载时中断，未计为通过；保持源码稳定后串行重跑全部极区用例，通过结果如下。

## 6. 修复验证与回归

执行 `node --experimental-websocket tests/browser/verify-globe-polar-resources.cjs`，原生结果见 [results.json](../3d-effects/validation/s1-polar-resources/results.json)：

| 检查 | 实际结果 |
| --- | --- |
| 北极/南极绑定、南极顶点分配、索引上传、程序纹理上传失败 | 5 条路径全部回滚，每个已创建资源恰好销毁一次；跟踪器回到 735140 字节 / 12 项基线 |
| 两极正常程序资源 | 6 个句柄全部计量；共 33610304 字节，其中两张 2048² RGBA8 纹理合计 33554432 字节 |
| 首次延迟启用配置 URL | 两极都替换为实际解码的 256² 纹理，旧程序纹理各释放一次 |
| 10 次关闭/开启及重复创建 | 句柄身份不变，无重复分配；随后实际提交 10 帧，RTE 数组身份保持不变 |
| URL 绑定/上传、HTTP 503、解码失败 | 4 条路径都保留旧纹理和绑定，结构化错误可观察，临时资源释放 |
| 实际 15 秒超时 | 15024 ms 后完成观测，晚到 bitmap 关闭一次且不发布，保留旧纹理 |
| 销毁后重建同一 state | 旧 finally 未清掉新控制器或 loading；重复请求未新增 timer；新请求正常发布 |
| 实际 Globe.remove() 两次、南极解码晚到 | 请求取消，无晚到分配；总计 34 个捕获的原生资源、8 个 bitmap 均恰好释放一次，10 个 timer 恰好清除一次，最终跟踪量为 0；无 GPU validation error |

相邻原生回归串行执行：

- `node --experimental-websocket tests/browser/verify-globe-managed-resources.cjs`：八项常驻资源、五种尺寸和三条部分启动失败路径通过；[结果](../3d-effects/validation/s1-polar-resources/persistent-resources.json)。
- `node --experimental-websocket tests/browser/verify-globe-cache-resources.cjs`：纹理与网格回滚、同 key 替换、301 个网格淘汰和销毁取消通过；[结果](../3d-effects/validation/s1-polar-resources/cache-resources.json)。
- `node --experimental-websocket tests/browser/verify-globe-depth.cjs`：七个固定场景、反向深度、拾取、尺寸变化和资源销毁通过；[结果](../3d-effects/validation/s1-polar-resources/globe-depth.json)。七张 PNG 与 [S0 固定帧基线](../3d-effects/validation/s0-globe-ready.md) SHA256 全部一致，见 [比较记录](../3d-effects/validation/s1-polar-resources/visual-comparison.json)。
- `node --experimental-websocket tests/browser/verify-globe-polar-visual.cjs`：单独启用程序化极区，在南北纬 ±89.99°、2000000 米高度、1280 × 720、固定 UTC 时间下，分别保留开启/关闭后的第 64 个稳定帧；[结果](../3d-effects/validation/s1-polar-resources/polar-visual.json)。实际深度有效、开关产生可见像素差异，句柄身份不变，无 GPU 错误。已逐张检查 [北极开启](../3d-effects/validation/s1-polar-resources/north-enabled.png)、[北极关闭](../3d-effects/validation/s1-polar-resources/north-disabled.png)、[南极开启](../3d-effects/validation/s1-polar-resources/south-enabled.png)、[南极关闭](../3d-effects/validation/s1-polar-resources/south-disabled.png)。程序化纹理仍有明显圆形边界及局部环状交叠；这组图片验证资源接线和显隐，不作为最终特效外观验收。
- `node --experimental-websocket tests/browser/verify-globe-lifecycle.cjs`：adapter/device 初始化取消、部分启动失败和所属设备释放通过；[结果](../3d-effects/validation/s1-polar-resources/lifecycle.json)。

工程检查：`npx tsc --noEmit` 通过；`npm test` 为 38 个文件 / 440 项测试通过，保留规划时的 283 项基线；`npm run check:deps` 扫描 308 个 TS 文件，无依赖边界违规；最终 `npm run build` 再次运行 TypeScript 并构建通过；`npm run check:bundle` 通过，JS gzip 175.12 KiB / 350 KiB，CSS gzip 5.38 KiB / 15 KiB，见 [包体报告](../3d-effects/validation/s1-polar-resources/bundle-report.json)。现有单 chunk 超过 500 kB 的构建提示仍在，预算未放宽。各 preset 尚未独立打包计量，完整效果三档性能仍属于 S6。

## 7. 结论与后续状态

极区创建、替换与取消生命周期已修复并通过真实 GPU 回归。改动属于 S1 资源基础，不代表整阶段完成；ShaderAssembler、HDR/MRT、帧上下文和完整特效图仍需继续实施。三档性能和 50 次完整特效模式切换未在本次资源迁移中验收，继续由 [08](../3d-effects/08-implementation-and-validation.md) 跟踪。
