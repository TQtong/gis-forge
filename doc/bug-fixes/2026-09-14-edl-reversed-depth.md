# EDL 使用原始深度计算对数邻域差

2026-09-14，修复前基线 `c754ebc`。状态：已修复并验证（现有 L2 EDL 消费者）；完整特效及 S0 整体验收尚未完成。

## 1. 问题概述

旧 [EDL shader](../../src/packages/gpu/src/wgsl/compositor/edl.wgsl) 使用 `depth >= 0.9999` 判天空，并对原始反向深度计算 `log2(max(depth, 1e-5)*100+1)`，无法表达真实视距。接口没有 near/far 和投影类型，造成背景误判、近端邻居丢失及遮挡方向错误。全局 opacity 只缩放 alpha，破坏预乘颜色；多次编码共享同一 Uniform 地址。

## 2. 复现环境与前置条件

Windows、Node 20.19.1、Edge `153.0.4234.32`，真实 Intel `gen-12lp`、`fallback=false`。Vite `http://127.0.0.1:3010`，CDP `http://127.0.0.1:9223`；脚本支持环境变量覆盖。

[测试页面](../../tests/browser/screen-space-depth.html) 的控制场景为 3×3 像素，默认有限反向透视 near=1、far=101、垂直视场 π/2、宽高比 1；另测反向正交及不同 near/far。颜色为线性预乘 `[0.4,0.2,0.1,0.5]`，几何真实写入 depth32float，深度清屏 0、比较 greater，输出 rgba32float。无需地图瓦片、地理经纬度或网络影像。

## 3. 复现步骤与证据

1. 将中心表面放在视距 2，周围八个表面放在视距 1。设置 radius=1、strength=1/300、opacity=1。
2. 正确正视距的对数差为 1，归一化八方向响应为 1，预期中心 RGB 为原色乘 `exp(-1)`、alpha 保持 0.5。旧代码会把邻居 depth=1 跳过，不能得到该遮蔽。
3. 将邻居移到视距 3，中心不应被更远邻居遮蔽。将中心深度清为 0，背景颜色应保持；透明度更新应同时缩放预乘 RGB 和 alpha。
4. 同一 encoder 中编码两个不同 opacity 的输出后统一提交，二者必须保留各自 Uniform 快照。
5. 运行 `node --experimental-websocket tests/browser/verify-screen-space-depth.cjs`，读取真实输出并与上述几何关系核对。

完整 [GPU 数值与设备记录](../3d-effects/validation/s0-screen-space.json) 包含 16 个 EDL 像素用例、20 个 SSAO 像素用例、8 个共享生命周期/帧图用例，共 44 个。旧版结论来自源码与独立视距推导；没有声称执行过旧版 GPU 截图。

## 4. 定位过程与根因

有限透视原始深度与正视距方向相反，直接取其对数后再相减会反转邻域关系；固定 `1e-5` 下限还会抹平远景。原始像素深度也没有携带不同投影与裁剪区间的含义。

遮挡方向依据作者 [Kitware EDL 说明](https://www.kitware.com/eye-dome-lighting-a-non-photorealistic-shading-technique/) 核对：更靠近观察者的邻居降低当前表面的亮度。对数距离响应及既有 300 倍强度尺度参照 [Potree 的 EDL shader](https://github.com/potree/potree/blob/develop/src/materials/shaders/edl.fs) 核对；本项目仍输出和消费有限反向深度，不使用对数深度附件，也不引入其运行时依赖。

## 5. 修复过程

- 工厂移至 [edl-effect.ts](../../src/packages/gpu/src/l2/edl-effect.ts)，由原公共入口重导出。更新必须提供实际 `nearPlane`、`farPlane`、`depthProjection`，按 [统一深度契约](../3d-effects/01-reversed-z.md) 重建正视距后计算 log2。
- 八方向环保持原算法与强度尺度，使用正确的单位对角方向。只有有效且更近的邻居贡献响应；背景与屏幕外邻居不贡献，分母保持八方向，不通过重复边界像素放大响应。
- 精确按像素读取颜色/深度，保留小正深度。高强度先限制乘积，避免溢出；strength/radius 为零时保留原色。
- 输入和输出明确为线性预乘 RGBA；opacity 同时作用于四分量，EDL 只额外调制 RGB，不改变表面覆盖率。背景也遵守全局 opacity，而不被邻域遮挡。
- Uniform 为 32 字节：screenSize 占 8 字节，随后 strength/radius/opacity/near/far/orthographic 各 4 字节；orthographic 为精确的 f32 0/1。CPU 数据复用且原子更新。
- `execute` 接收实际 color/depth/output texture，验证尺寸、采样数、用途、格式与别名。新增 `warmup(format)`，管线经 ShaderAssembler 异步准备，不在 execute 内同步编译。
- 使用共享 L1 服务或完整的私有服务；每次编码持有独立 Uniform。直接使用者在 queue.submit 后调用返回对象的 `submitted()`，丢弃未提交编码时调用 `discard()`；FrameGraphBuilder 已联动 [图提交交接](./2026-09-14-render-graph-depth-resources.md)。

## 6. 修复验证与回归

EDL GPU 用例覆盖近邻遮蔽、共面、远邻不遮蔽、正交、不同裁剪比、非黑背景、背景 opacity、空邻域、近端、零强度/半径、预乘 opacity、零 opacity、极大强度、`1e-25` 有效深度和视口边缘。共享用例覆盖两次编码一次提交、Resize 后反序提交、私有服务销毁、原子错误、别名与丢弃、真实帧图、分配/编码/队列失败。

44 个 GPU 用例通过，10 次重复提交的资源占用保持 1560 字节（含测试输入输出与缓存 Uniform），最终释放后为 0；这不是整场景 GPU 时间测量。

`npm test` 的 36 文件 / 413 项通过；TypeScript、生产构建、307 个 TS 文件依赖边界和当前应用包体预算通过。构建 JS gzip 173.38 kB、CSS gzip 5.38 kB；独立预设包体仍未单独测量，原始 JS 单块超过 500 kB 的既有提醒仍在。

Globe 7 场景（附 CSM/DepthManager）、Fog 30 个 GPU 用例与 Compositor 27 个 GPU 用例回归通过。原始设计中的 283 项测试基线仍保留。

## 7. 结论与后续状态

现有 L2 EDL 的有限深度、颜色和提交资源链已修复并经真实硬件验证。它处理所提供的单层可见深度，不代表透明多层点云或完整多尺度 EDL 已实现。主场景效果接线、S1 资源复用和 S6 完整画面/性能/切换验收仍待继续，S0 不提前关闭。
