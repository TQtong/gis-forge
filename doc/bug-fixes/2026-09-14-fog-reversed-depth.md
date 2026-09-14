# Fog 使用原始反向深度的补数作为距离

2026-09-14，修复前基线 `cc7e030`。状态：已修复并验证（现有 L2 FogManager/WGSL 消费者）；完整三维特效和 S0 整体验收尚未完成。

## 1. 问题概述

[旧 Fog WGSL](../../src/packages/gpu/src/wgsl/fog.wgsl) 把 `1 - rawDepth` 当作距离，用于计算透视相机下的雾量。它不区分深度 `0` 的天空，也没有接收是否启用雾效的配置。配置声明颜色为线性 RGB，实际上传的仍是 CSS sRGB；混合还忽略雾色透明度，并可能破坏输入颜色的预乘关系。

[FogManager](../../src/packages/gpu/src/l2/fog-config.ts) 原来的 `computeUniforms(zoom)` 缺少产生深度的投影和裁剪参数；Canvas 分支则以屏幕 Y 位置模拟深度，不符合本项目原生 WebGPU 约束。此次修复针对仍可调用的 L2 helper；原应用没有接入这一完整距离雾链路，不把本记录描述成已经完成主场景大气或空气透视。

## 2. 复现环境与前置条件

- Windows，Node 20.19.1，Edge `153.0.4234.32`；真实 Intel `gen-12lp`，`fallback=false`。
- Vite 服务 `http://127.0.0.1:3010`，独立测试浏览器 CDP `http://127.0.0.1:9223`。可通过 `TEST_BASE_URL` / `CDP_ENDPOINT` 覆盖。
- [专用页面](../../tests/browser/fog-depth.html) 以 ShaderAssembler 组合生产 Fog shader；L1 管理所有 Uniform、输入数据和纹理。
- 控制场景采用透视/正交相机元数据，默认 near=1、far=101、zoom=5；1×1 或 3×2 像素，输入线性预乘 RGBA `[0.4,0.2,0.1,0.5]`、雾色红色。片元实际写入 `depth32float`，清屏为 0，比较为 greater；输出到 `rgba32float` 并由 GPUUploader 读回。
- 此用例验证视空间距离函数，不依赖地理坐标、地图瓦片或网络影像；没有用 CPU 图像替换 GPU 输出。

## 3. 复现步骤与证据

1. 检查旧 `computeUniforms(5)` 的输出：没有 near/far、投影种类或 enabled，无法表达产生深度的帧。
2. 设透视 near=1、far=101、rawDepth=0.5，雾范围 `[0.25,0.75]`。实际视距约为 1.98039，归一化距离约为 0.00980392，应在雾起点之前；旧代码使用 0.5，会得到一半雾量。
3. 将表面放在视距 51，即 near/far 区间的中点，实际反向深度为 `50/5100`。旧补数约 0.990196，接近全雾；使用真实距离应得到一半雾量。正交投影中同一中点写入 0.5，也应得到相同颜色。
4. 原 Canvas 接口根据相同的屏幕行生成相同雾量；没有实际深度信息，不能修复透视距离的歧义。
5. 修复后运行 `node --experimental-websocket tests/browser/verify-fog-depth.cjs`。实际 GPU 中透视/正交中点均读回约 `[0.45,0.1,0.05,0.5]`，透视 raw=0.5 的起雾前用例保持原色。

第 1～4 步是对修复前源码与独立点投影的核对，没有声称执行过旧版 GPU 截图；第 5 步的数值来自真实运行，完整输出见 [s0-fog.json](../3d-effects/validation/s0-fog.json)。

## 4. 定位过程与根因

根因在深度生产者与消费者之间缺失投影契约。有限反向深度在透视投影下不是线性距离，不能通过取补数替代重建；深度 0 也不能直接当成需要雾化的几何体。旧接口缺字段，即使单独修改 WGSL 公式也无法正确计算。

同时核对到配置更新会静默接受未知雾类型、负密度或损坏范围，禁用标志未上传；旧 `hexToRGBA` 没有执行颜色空间转换。这些问题位于同一条配置→Uniform→颜色输出链，必须联动修正，不能只替换一行深度表达式。

## 5. 修复过程

- `computeUniforms(zoom, depth, out?)` 必须接收 `FogDepthParameters`，包括 `nearPlane`、`farPlane`、`depthProjection`（perspective/orthographic）。该实验接口不猜测默认投影或裁剪参数，旧单参数调用会明确报错。检查仓库调用处后，除被移除的 Canvas 内部分支外没有生产调用需要迁移。
- 保留已有归一化雾范围与 zoom 密度缩放规则，明确范围作用于实际正视距在 near/far 区间中的比例。深度公式唯一来源为 [01 反向深度](../3d-effects/01-reversed-z.md) 及共享 WGSL helper。
- 使用统一背景判定，保留所有有效正深度；`1e-25` 几何用例仍参与雾计算。处理指数平方的大密度，计算平方之前对已必然趋零的透射率分支截断，避免数值溢出。
- 严格验证配置，完整候选验证成功才更新配置和缓存颜色；拒绝 NaN/Infinity、未知字段、无效颜色、无效范围/投影。near 和裁剪区间、雾区间必须在 GPU f32 下保持正且不退化，避免 subnormal 被设备冲零后出现零除。
- CSS `#rgb/#rgba/#rrggbb/#rrggbbaa` 解析为线性 RGB，保留 alpha；天空颜色同步比较实际 RGBA。雾化保持表面 alpha 与预乘关系，雾色 alpha 控制雾不透明度，透明表面不产生多余 RGB。
- 新增可复用 `writeUniforms(DataView, zoom, depth)`，打包真正的 f32/u32；`computeUniforms` 的 `out` 可复用，默认返回独立快照。缓存颜色只在配置变更时重新解析。
- `getWGSLSource()` 返回共享深度函数和 Fog helper，调用者仍经 ShaderAssembler 添加绑定及片元入口；该服务不自行创建 GPU 资源。
- 旧 `applyToCanvas2D` 保留名称并标记废弃，立即抛出 `CONFIG_UNSUPPORTED_OPERATION`，不访问 Canvas、不静默吞错。其他配置错误使用新增 `CONFIG_INVALID_FOG`；基础裁剪参数错误继续使用 `CONFIG_INVALID_PROJECTION`。

Uniform ABI 为 48 字节、16 字节结构对齐：

| 偏移 | 字段 | GPU 类型 |
| --- | --- | --- |
| 0 | fogColor | vec4f |
| 16 / 20 / 24 | fogStart / fogEnd / fogDensity | f32 |
| 28 | fogType | u32（0/1/2） |
| 32 / 36 | nearPlane / farPlane | f32 |
| 40 | depthProjection | u32（0/1） |
| 44 | enabled | u32（0/1） |

调用者负责把快照上传到正确帧的 L1 Uniform 切片；同一 GPU 提交前的多个不同快照不能覆写同一缓冲地址。服务本身没有需要销毁的 GPU 资源。此次测试每帧等待 GPU 读回完成后才复用 Uniform，未借助计时器推测 GPU 完成。

## 6. 修复验证与回归

| 实际执行检查 | 结果 |
| --- | --- |
| `npm test -- tests/gpu/fog-config.test.ts` | 8 项通过：默认配置、原子更新、快照复用、裁剪与 f32 区间、颜色、ABI、失败不写出及 Canvas 拒绝 |
| `npx tsc --noEmit` | 通过 |
| `npm test` | 36 个文件 / 413 项通过；原始规划基线 283 项保留 |
| `npm run check:deps` | 304 个 TS 文件，无层级违规 |
| `npm run build` | 通过；JS gzip 173.35 kB、CSS gzip 5.38 kB |
| `npm run check:bundle` | 当前应用 JS/CSS 预算通过；独立预设预算仍未独立测量 |
| `node --experimental-websocket tests/browser/verify-fog-depth.cjs` | 30 个真实 GPU 用例通过（22 个行为用例加 8 次重复帧）；无 GPU/页面错误 |
| `node --experimental-websocket tests/browser/verify-compositor-depth.cjs` | 27 个真实 GPU 用例通过，最终管理资源 0 字节 |
| `node --experimental-websocket tests/browser/verify-globe-depth.cjs` | 太空、轨道、低空、倾斜、日期变更线、南北极共 7 个真实场景通过，屏幕往返误差小于 0.1 像素；附带 CSM 和 DepthManager 回归通过 |
| Markdown 相对链接和 `git diff --check` | 9 篇方案文件共 132 处相对链接有效；差异空白检查通过 |

Fog GPU 覆盖透视补数误差、透视/正交/不同裁剪中点、近端、天空、极小正深度、大裁剪值乘积溢出、小 near、指数和指数平方、密度溢出、零密度、zoom、禁用、雾色透明度、表面透明度、sRGB、HDR，以及 3×2 最后一行/列。8 次重复帧之间管理资源保持 48 字节（调用者持有的 Uniform），全部销毁后为 0。

生产构建仍有单块压缩后原始 JS 大于 500 kB 的既有提醒；包体脚本的应用预算通过不代表独立 2D/3D 预设预算或完整特效性能已经通过。上述小尺寸 GPU 核对不替代 S6 三档整场景性能、截图和 50 次带特效模式切换。

## 7. 结论与后续状态

L2 FogManager→Uniform→WGSL 的有限反向深度及颜色链已修复并经实际硬件验证。该服务尚未作为完整空气透视接入主场景，`postprocess-fog/FogPass` 的原型不计为功能完成；接线和完整效果仍按 S1～S6 推进。SSAO/EDL、其他深度消费者与资源加载稳定后的三维视觉验收仍未完成，S0 不提前关闭。
