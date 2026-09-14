# 模板附件浮点反向深度与 Resize 生命周期

发现日期：2026-09-14。状态：已修复并验证。对应 S0 的模板生产者及消费者联动，完整 S0 尚未验收。

## 1. 问题概述

基线 `408e2e7` 的 L2 StencilManager 使用 `depth24plus-stencil8`，无法保证反向深度的浮点精度；纹理绕过 L1 计量，Resize 提前销毁仍被未提交命令引用的附件，管理器没有销毁入口。三种已有预设分别是多边形遮罩、地形叠盖、反相分类。

当前主应用尚无实际模板 Pass 调用，本修复不代表开放真实三维地形、3D Tiles 或实体系统。预期是所有模板深度和已有消费者共享有限 Reversed-Z，且调用方能安全管理提交与释放。

## 2. 复现环境与前置条件

- Windows，Edge `153.0.4234.32`，Intel `gen-12lp`，非回退适配器，支持 `depth32float-stencil8`。
- Vite `http://127.0.0.1:3010`，独立 Edge 测试实例 CDP `http://127.0.0.1:9223`。
- 原故障为 L2 附件测试：2×2/3×3、采样数 1，无地理相机、瓦片、资产和 DPR 依赖。像素专项采用 4×2，MSAA 为 2×2；CSM 图测试使用 near=1、far=101、FOV=π/2、视图单位矩阵。
- [修复前实测](../3d-effects/validation/s0-stencil-before.json) 保存格式、设备能力和实际 validation 错误。

## 3. 复现步骤与证据

1. 在 Vite 测试页面导入生产 `createStencilManager`，创建未显式启用模板 feature 的设备。
2. `getStencilTexture(2,2)` 返回 `depth24plus-stencil8`；创建使用该附件的清屏 Pass，结束编码但不提交。
3. 调用 `getStencilTexture(3,3)`，然后提交旧命令。
4. 真实 GPU 返回 `Destroyed texture [Texture "GIS-Forge.stencil.2x2"] used in a submit.`。原管理器的 `destroy` 不存在。

修复后，旧、新两个附件均能编码，并按新命令先、旧命令后的顺序提交；两幅像素分别保持预期颜色。随后逐个释放，计量归零。

## 4. 定位过程与根因

旧管理器直接 `device.createTexture`，替换缓存前销毁旧纹理，且缺少显式所有权接口。单纯替换格式也不够：合成器、SSAO/EDL、RenderGraph 的格式校验只接受单独深度；SSAO/EDL 使用完整默认视图；FrameGraphBuilder 的三类深度输入又写死了格式，CSM 使用完整视图。

[WebGPU 深度格式与 aspect 规则](https://gpuweb.github.io/gpuweb/#depth-formats) 允许 D24 的深度分量由实现选择，不能依赖它提供浮点精度；原生联合浮点附件需要同名可选 feature，采样和深度读回须选择 `depth-only`。本项目将这些规则归入 [唯一深度契约](../3d-effects/01-reversed-z.md)。

首次联合附件回归已通过 22 个模板用例，但图编译报 `Conflicting render graph resource descriptions`。继续定位到 FrameGraphBuilder 的固定输入格式，改为继承生产者描述，并实际验证了该路径；没有放宽冲突校验或移除断言。

## 5. 修复过程与接口

- L0 定义联合浮点格式和共同格式判定；L1 DeviceManager 只申请适配器确实支持的可选 feature。未启用该 feature 的设备仍能创建惰性 StencilManager，但实际分配返回 `CONFIG_UNSUPPORTED_OPERATION`，不退回 D24。
- `createStencilManager(device, textureManager?, { sampleCount?: 1 | 4 })` 保留单参数工厂，默认单采样；`initializeL2` 注入共享 L1 分配器。sampleCount 必须匹配颜色附件。
- `createStencilTexture` 创建独立 L1 句柄；兼容 `getStencilTexture` 返回借用缓存纹理。Resize 分配成功才替换缓存，旧附件继续归管理器所有；调用方提交或放弃其全部命令后调用 `releaseStencilTexture`，不调用原生 texture.destroy。
- `getStencilAttachment(handleOrTexture, 'clear' | 'load')` 复用不可变描述，首次清除深度和模板至零，后续保留两个 aspect；附件视图包含完整深度/模板。
- `destroy` 幂等释放全部所属附件，不销毁借用设备或共享 TextureManager；重复释放、外来句柄和伪造句柄不损坏其他资源。分配或视图创建失败保留最后一个可用缓存，销毁后操作报结构化错误。
- 三种预设及前后表面状态在运行时冻结，并公开 reference 1/2/3。遮罩不写深度/颜色；地形写入为 greater；严格共面的 drape 保留 equal 深度及 equal 模板；反相分类为 greater 深度及 not-equal 模板。
- 合成器、SSAO/EDL 接受两种浮点深度附件，选择深度视图。FrameGraphBuilder 的 SSAO、EDL、CSM 输入继承生产者格式，CSM 显式创建深度视图。RenderGraph 验证联合功能是否启用，失败时回收此前已分配的附件。
- GPUUploader 联合附件读取只返回每像素 4 字节深度；仍先复制完整深度子资源，再裁出请求矩形。L1 纹理计量为每像素每样本 8 字节。MSAA 支持采样，拒绝直接复制到缓冲。

资源完整契约见 [02](../3d-effects/02-rendering-pipeline.md)。此次没有新增依赖，未将实验性独立效果视为已完成 Globe 主特效链。

## 6. 修复验证与回归

实际执行：

| 命令 / 检查 | 结果 |
| --- | --- |
| `npx vitest run tests/gpu/stencil-resources.test.ts` | 9 项通过，覆盖分配/视图失败、原子 Resize、所有权、非法输入、冻结状态、MSAA 计量和销毁 |
| `npm test` | 37 个文件 / 422 项通过，包含原 283 项基线 |
| `npm run build` | TypeScript 与生产构建通过 |
| `npm run check:deps` | 307 个 TS 文件，无依赖边界违规 |
| `npm run check:bundle` | JS gzip 173.40 kB、CSS gzip 5.38 kB，350/15 预算通过 |
| `node --experimental-websocket tests/browser/verify-stencil-depth.cjs` | 172 个真实 GPU 用例通过，全部测试资源释放后为 0 字节 |
| `node --experimental-websocket tests/browser/verify-planar-depth.cjs` | 地形 65°/85°/低空深度、Resize、50 次基础模式切换通过 |
| `node --experimental-websocket tests/browser/verify-globe-depth.cjs` | 太空、轨道、低空、倾斜、日期变更线、两极的屏幕往返均在 0.1 px 内，附带 CSM / DepthManager 回归通过 |

[完整 GPU 数据](../3d-effects/validation/s0-stencil.json) 包含：

- 30 个模板专项：近远交换顺序、背景零和 `1e-25` 正深度、前后表面遮罩、严格共面叠盖、失败深度保持模板、反相分类遮挡、Resize 后反序提交、load/clear、裁剪读回和取消、私有所有权、MSAA 四样本、未启用 feature 的管理器及图错误、普通/联合深度各两个 CSM 图结果。
- 44 个联合深度 SSAO/EDL/FrameGraphBuilder 用例，以及相同的 44 个普通深度回归。
- 27 个联合深度 Compositor/OIT 用例，以及相同的 27 个普通深度回归。
- 12 次附件分配/绘制/释放循环，存活附件均为 192 字节，释放后归零；MSAA 的四个实际深度样本分别验证清屏零和几何 0.75。没有以 CPU 像素代替 GPU 输出。

生产构建仍有单个压缩前 chunk 超过 500 kB 的提示，gzip 门禁通过；独立 preset 的包体及完整特效三档性能尚未测量。上述资源记录是组件计量，不是完整场景 GPU 帧时。既有平面截图仍不足以关闭资源稳定后的视觉专项。

文档检查：9 个方案文件、143 个相对链接、61 个清单项结构完整；README 导航和各专题返回链接均有效。

## 7. 结论与后续状态

模板浮点深度、提交前 Resize、释放与消费者兼容性已修复并验证。九篇方案文档保持独立归属，深度格式只由 01 定义，02 引用并维护所有权语义。S0 继续等待全局审计及资源稳定后的视觉验收，S1–S6 仍属于整体目标，尚未完成。
