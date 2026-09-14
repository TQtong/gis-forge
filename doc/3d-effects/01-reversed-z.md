# 01 — 强制反向深度改造

[返回总目录](./README.md) · [下一篇：渲染管线](./02-rendering-pipeline.md)

> 设计基线：2026-09-14
>
> 实施状态：已实现并独立验收；见 [S0 验收记录](./validation/s0-acceptance.md)
>
> 对应阶段：S0；通过本篇独立验收后才能进入特效实现

## 1. 目标、范围与已锁定决策

将项目实际场景深度统一到 Reversed-Z。本篇是深度生产、消费和重建的唯一约定来源；修改必须贯通公开 Camera3D、Globe 相机、图元、天空射线、瓦片覆盖、拾取、视锥和阴影。

| 项目 | 强制约定 |
| --- | --- |
| 裁剪空间 | WebGPU NDC 深度范围 `[0, 1]` |
| 近平面 / 远平面 | 分别映射到 `1` / `0` |
| 场景及阴影深度附件 | `depth32float` |
| 需要联合模板的场景附件 | 原生 `depth32float-stencil8`，仅在设备启用同名 feature 时分配；不回退到 D24 格式 |
| 清屏 | `depthClearValue: 0` |
| 不透明几何 | 写深度，`depthCompare: 'greater'` |
| 同深度覆盖 / 接收面 | 仅在确有覆盖语义时采用 `greater-equal`，不能作为解决精度问题的全局替代 |
| 严格共面模板叠盖 | 地形写入采用 `greater`；叠盖采用深度 `equal` 且模板 `equal`，不接受更近或更远的非共面片段 |
| 天空 / 全屏合成 | 不写深度；可用 `always` 或不挂深度附件，不能遮盖后绘制几何 |
| 配置 | `reversedZ` 固定为 `true`；运行时拒绝 `false`，不静默回退 |
| 矩阵和精度 | Column-Major；CPU ECEF / 反投影使用 Float64，相机相对数据再上传 GPU |

本次使用**有限远平面的反向透视投影**，维持现有可见距离策略，取消旧的普通对数深度顶点写入。现行规则已同步，历史资料中的“无限远 + 对数深度”已注明适用范围，见 [规范同步记录](../bug-fixes/2026-09-14-depth-document-contract.md)。通用普通透视和无限远数学函数不改语义，但不能再用于当前场景深度渲染。阴影正交投影也必须反向。

## 2. 当前实现与需要修正的问题

下表保留设计基线的原始审计，已完成的修复及实际证据见 [总目录进度](./README.md)。当前生产者、消费者和跨模式检查已通过，范围与证据汇总于 [独立验收](./validation/s0-acceptance.md)。

| 已核对入口 | 规划基线问题（修复前） | 改造要求 |
| --- | --- | --- |
| [Camera3D](../../src/packages/camera-3d/src/Camera3D.ts) | 使用普通透视，公开相机矩阵与反向深度约定不符 | 改为反向透视，保持公开姿态语义 |
| [Globe 相机](../../src/packages/preset-3d/src/globe-camera.ts) | 独立计算普通透视矩阵 | 与公开相机统一投影规则、视距和用于重建的参数 |
| [Globe GPU 管线](../../src/packages/preset-3d/src/globe-gpu.ts) | 瓦片和地形管线采用 `less-equal` | 修正比较，并核对极区复用的管线 |
| [Globe 常量](../../src/packages/preset-3d/src/globe-constants.ts) | 清屏值为 `1` | 改为统一清屏值 |
| [Globe 着色器](../../src/packages/preset-3d/src/globe-shaders.ts) | 天空反投影使用普通深度端点，保留旧对数深度实现和注释 | 修正射线，去掉普通深度输出路径 |
| [瓦片几何与可见性](../../src/packages/globe/src/globe-tile-mesh.ts) | `screenToGlobe` 用 `z=0` 作为近端 | 对调端点，核对全部调用和视锥平面命名 |
| [Globe 主类](../../src/packages/preset-3d/src/globe-3d.ts) | 深度读回把 `<= 0.0001` 当作背景 | 不能把有效远景小深度误判为空 |
| [DepthManager](../../src/packages/gpu/src/l2/depth-manager.ts) / [配置](../../src/packages/core/src/infra/config.ts) | 仍接受关闭反向深度的配置 | 收敛类型和运行时验证，删除普通深度分支 |
| [阴影通道](../../src/packages/gpu/src/l2/shadow-map-pass.ts) / [级联计算](../../src/packages/gpu/src/l2/csm-cascades.ts) | 阴影清屏为 `1`，矩阵与采样需整体核对 | 连同光源投影、矩阵布局、偏移和比较修改 |

审计也需覆盖通用深度线性化、PickingEngine、合成深度、2D/2.5D 地形附件和仍可调用的旧路径。合法的不写深度覆盖通道不因出现 `always` 而被误改。不存在普通比较字符串不等于反向深度行为已正确。

## 3. 实现方案、接口与数据流

### 3.1 投影与数学

在 Float64 数学库增加与 Float32 对等的 `perspectiveReversedZ(out, fovY, aspect, near, far)`，返回 `out`。参数必须有限，满足 `0 < fovY < π`、`aspect > 0`、`0 < near < far`；测试和运行时验证使用项目结构化错误。

令 `s = 1 / tan(fovY / 2)`，列主序非零元素为：`m[0]=s/aspect`、`m[5]=s`、`m[10]=near/(far-near)`、`m[11]=-1`、`m[14]=near*far/(far-near)`。其余元素为零。用独立点投影验证公式，不把同一矩阵生成函数用作测试期望值。

公开 Camera3D 与 Globe 渲染器共享视距计算结果，不能出现两套 near/far 供绘制和拾取分别使用。保留地平线覆盖和相机安全高度机制；删除仅为避免普通深度远端挤压而抬高 near 的逻辑前，必须证明低空三角形裁剪与俯视地面仍正确。

`EngineConfig.reversedZ` 和深度管理器入口只允许 `true`。JavaScript 调用及反序列化输入中的 `false` 要产生结构化配置错误。新增错误码在 L0 错误表定义，不复用含义不符的图层错误码。

### 3.2 屏幕射线、视锥与深度读回

- 屏幕坐标转换为 NDC 后，逆 VP 分别变换 `(x,y,1,1)` 和 `(x,y,0,1)`，射线从近端指向远端。CPU 拾取和 GPU 天空采用同一方向定义。
- 视锥内侧仍满足 `0 <= clip.z <= clip.w`。反向投影下，物理近平面对应 `row3-row2`，物理远平面对应 `row2`；侧面不变。已有“遍历六平面”的剔除集合无需机械翻符号，但依赖 near/far 下标的逻辑必须同步。
- 深度读回中的 `0` 是背景；非有限值或越界数据报告读取失败。`0 < d <= 1` 必须保留，不能设一个固定正阈值删除远景。
- 优先用渲染时的逆投影重建位置。有限远透视下，正视距为 `near*far / (near + d*(far-near))`；正交视距为 `far - d*(far-near)`。二者不能混用。
- 读回结果与产生它的帧矩阵绑定；异步完成时不能改用后续帧相机。读取接口维持异步，不阻塞渲染线程。

### 3.3 几何、天空与阴影

地球、极区及已有地形原型输出真实反向投影的裁剪坐标，不能用片元颜色变化掩盖错误深度。天空采用远背景且不写入几何深度，避免旧的 `0.9999` 近似远端压住地表。

阴影投射者和接收者必须共享反向光源 VP。深度比较采样采用 `greater-equal`，空阴影图为受光；通过正向增加接收端比较深度降低自阴影，若使用光栅偏移，其方向应将投射深度推向远端。固定一处偏移策略，不能在两端无意叠加。阴影图范围外视为无该级遮挡，并按级联选择规则处理。

当前 L2 CSM 使用接收端深度偏移及可选米制法线偏移，投射端不叠加光栅偏移。级联拟合显式接收完整相机 near/far；`resolution` 启用稳定范围与纹素对齐，`depthPadding` 沿光向扩展投射者覆盖，场景接线时必须依据真实投射者范围设置。每级投射矩阵须上传到独立 Uniform 切片，不能在同一提交前覆盖相同缓冲地址。现有工厂保持可用，新增共享 L1 服务参数及可复用输出，详见 [CSM 修复与验证](../bug-fixes/2026-09-14-csm-reversed-depth.md)。

所有后续效果只消费 [帧上下文](./02-rendering-pipeline.md) 中的投影及深度参数，不自行猜测普通深度、对数深度或远平面。影像透明度及同深度覆盖次序属于渲染策略，不能借此更换深度方向。

DepthManager 已统一有限反向深度辅助函数，旧 logDepth 名称仅保留兼容入口；其纹理经 L1 托管，并提供 `releaseDepthTexture` / `destroy`。CPU/WGSL 重建显式处理近远端点，真实 GPU 与多采样结果见 [DepthManager 修复记录](../bug-fixes/2026-09-14-depth-manager-contract.md)。

L2 Compositor 已按每个输入的有限裁剪参数及透视/正交类型重建距离，并修正真实深度纹理绑定、透明遮挡和提交资源生命周期；27 个真实 GPU 用例见 [合成器修复记录](../bug-fixes/2026-09-14-compositor-reversed-depth.md)。L2 FogManager 也已强制接收实际投影和裁剪参数，移除原始深度补数近似，保留天空和预乘颜色；接口迁移与 30 个真实 GPU 用例见 [Fog 修复记录](../bug-fixes/2026-09-14-fog-reversed-depth.md)。[SSAO](../bug-fixes/2026-09-14-ssao-reversed-depth.md) 与 [EDL](../bug-fixes/2026-09-14-edl-reversed-depth.md) 也已修正背景、距离/采样和独立 Uniform 快照，并通过真实 FrameGraphBuilder 路径验证；合计 44 个 GPU 用例见关联记录。模板附件已完成浮点格式、预设、Resize 所有权以及消费者联动，详见 [模板修复记录](../bug-fixes/2026-09-14-stencil-reversed-depth.md)。联合附件的渲染视图包含两个 aspect，所有深度采样和读回显式选择 `depth-only`；L1 读回返回每像素 4 字节浮点深度，不包含模板值。设备未启用所需 feature 时允许创建惰性管理器，但实际申请联合附件报结构化不支持错误。[三维连续滚轮锚点](../bug-fixes/2026-09-14-globe-wheel-anchor.md) 已通过真实 GPU 交互专项；[三维资源稳定后的视觉专项](./validation/s0-globe-ready.md) 已完成，[最终一致性审计](./validation/s0-acceptance.md) 也已通过，S0 独立验收完成。

有限视锥提取已统一到 L0 `writeReversedFrustumPlanes`，Globe 使用同一函数；修正物理近远顺序、有效小法线归一化和输出复用，见 [视锥修复记录](../bug-fixes/2026-09-14-reversed-frustum.md)。

Map2D/Map25D 的主深度附件已交给 DepthManager，相关影像和地形管线同步使用场景格式；实际地形读回、Resize、50 次基础模式切换以及期间发现的 Globe 设备泄漏，见 [平面附件记录](../bug-fixes/2026-09-14-planar-depth-format.md) 和 [设备生命周期记录](../bug-fixes/2026-09-14-globe-device-lifecycle.md)。历史截图的就绪等待已修正，[平面固定帧视觉验证](../bug-fixes/2026-09-14-planar-visual-readiness.md) 已通过；[三维视觉专项](./validation/s0-globe-ready.md) 也已通过；[S0 最终一致性审计](./validation/s0-acceptance.md) 已完成。

## 4. 边界处理与资源生命周期

- 处理零尺寸视口、非有限矩阵、齐次 `w` 接近零、射线未命中地球和相机近端交叉三角形；未命中返回空结果，不生成 NaN 坐标。
- 深度附件与读回缓冲经 L1 管理；读回成功、失败和取消都释放暂存资源。设备丢失或实例销毁后，异步回调不能恢复旧对象。
- Resize 使依赖旧深度尺寸的绑定组失效；与 GPU 提交关联的资源按安全生命周期回收，不在命令提交前销毁。
- 修改深度附件格式时，同时更新引用它的 render pipeline、绑定类型、拷贝布局和测试；不能只改清屏常量。
- 此阶段不开放真实三维地形、实体或 3D Tiles 功能，仍按 [接口边界](./06-api-and-controls.md) 报告未实现。

## 5. 实施清单与专项验收

- [x] 已完成：共享反向投影、视距和深度重建，拒绝关闭 Reversed-Z。
- [x] 已完成：联动修改公开相机、Globe 管线、天空、极区、原型着色器和阴影。
- [x] 已完成：修复 CPU/GPU 射线、裁剪、读回帧绑定和小深度误判。
- [x] 已完成：统一文档及旧注释，补充公共配置兼容性说明。
- [x] 已完成：通过以下数学、真实 GPU 和交互验收，保存 S0 记录。

| 用例 | 验收要求 |
| --- | --- |
| 近、中、远距离与极端 near/far 比 | 近端约为 1、远端约为 0，内部点严格随距离减小；Float32/Float64 在容差内一致 |
| 两个重叠几何体交换绘制顺序 | 最近几何稳定可见；背景不覆盖任何地表 |
| 有效深度 `0.00001` 与背景 `0` | 前者可重建，后者判为空；不保留旧正阈值 |
| 北京正俯视、低空倾斜、轨道和太空 | 屏幕往返、地平线、近面裁剪和瓦片覆盖正确 |
| 日期变更线与两极 | 无空洞、地球变形或错误剔除；旋转和缩放方向正确 |
| 中键旋转与连续滚轮缩放 | 地表锚点稳定，不因射线反向出现跳转 |
| 空阴影图、前后遮挡物及接收面 | 空图受光、遮挡方向正确、偏移不造成系统性自阴影 |
| 三种模式切换及 Resize | 2D/2.5D 行为无回归，无深度附件不兼容错误 |

S0 的实际命令、截图证据和退出条件统一记录在 [实施与验收](./08-implementation-and-validation.md)。
