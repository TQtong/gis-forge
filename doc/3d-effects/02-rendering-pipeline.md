# 02 — 离屏渲染与特效管线

[返回总目录](./README.md) · [前一篇：反向深度](./01-reversed-z.md) · [下一篇：大气与天体](./03-atmosphere-and-celestial.md)

> 设计基线：2026-09-14
>
> 实施状态：S1 基础已验收；完整特效算法继续按 S2—S4 实施
>
> 对应阶段：S1；依赖 S0 独立验收

## 1. 目标、范围与已锁定决策

将三维直接输出画布的链路改为可组合、可追踪资源的离屏渲染，给全部特效提供一致的颜色、深度、法线、运动向量和时间。深度严格遵守 [01](./01-reversed-z.md)；本篇唯一负责层次、缓冲格式、颜色空间、逐帧上下文及资源生命周期。

| 层 | 新增职责 | 依赖要求 |
| --- | --- | --- |
| L0 | 共享效果配置、帧数据契约、坐标与采样数学 | 不导入引擎上层；已有 CameraState/Viewport 直接复用 |
| L1 | 附件、3D 纹理、Uniform、暂存上传、资源计量 | 通过 BufferPool、TextureManager、GPUUploader 分配和释放 |
| L2 | WGSL 模块、LUT 生成、几何/阴影/体积/后处理通道、渲染图 | 不直接创建 Buffer/Texture，不导入 L4/L5 配置管理实现 |
| L3 | 时间推进、帧调度、Worker、预算和降级恢复 | 提供生命周期协调；不执行 UI 逻辑 |
| L4 | 效果参数与示例几何的场景生命周期、运行状态 | 通过注入的公共服务请求渲染能力，不跨层导入 L2 |
| L5 | 后处理扩展注册、类型化 Context、错误隔离 | 所有扩展回调走 safeExecute |
| L6 | Globe3D 组装、公开接口和应用接线 | 通过各包公开入口组装，避免新增底层算法 |

按现有 `gpu/src/l1`、`gpu/src/l2`、`gpu/src/wgsl` 目录增加实现；场景控制留在现有 scene/globe 功能边界。更新依赖检查的分类时不得扩大层间允许范围。

## 2. 当前实现与需要修正的问题

[Globe3D](../../src/packages/preset-3d/src/globe-3d.ts) 已通过 [生产离屏图](./validation/s1-globe-frame-graph.md) 写入真实 albedo、法线、速度、反向深度和 HDR，再输出到 swapchain。持续附件与独立历史由 L2 协调、L1 分配，完整效果服务仍需接入；不能因基础 HDR 路径完成而提前宣布完整后处理可用。

S1 首步已将 `globe-gpu.ts` 中七个常驻缓冲及基础白纹理改为 L1 所有权句柄；相机、天空、极区参数及大气数据上传经过 GPUUploader，销毁通过所属服务统一释放。[原生验证](./validation/s1-managed-resources.md) 已覆盖显存计量、尺寸变化和部分初始化失败。后续 [瓦片缓存迁移](../bug-fixes/2026-09-14-globe-cache-resources.md) 已把影像与网格接入同一服务，覆盖失败回滚、同 key 过期结果、提交后淘汰及销毁。[极区迁移](../bug-fixes/2026-09-14-globe-polar-resources.md) 也已完成四个缓冲、两张纹理及可取消 URL 替换，渲染复用 RTE 数组；原生失败注入、真实超时、十次显隐和七场景回归已通过。[主表面模块化](../bug-fixes/2026-09-14-globe-shader-assembly.md) 已接通可注册渲染模板、RTC 投影、几何和影像样式，纹理绑定统一为 group(3)；模块替换与 Hook 已通过真实像素验证。[天空与基础大气模块化](../bug-fixes/2026-09-14-globe-environment-shader-assembly.md) 已接入该服务，保留原有射线插值、RTC 顶点、颜色和不写深度的背景约定；14 组原生像素及 11 张固定截图回归通过。[异步管线缓存生命周期](../bug-fixes/2026-09-14-pipeline-cache-async-lifecycle.md) 已修复同 key 请求去重、clear 取消及旧代次回写，渲染/计算原生编译与重试像素验证通过。[Globe 异步初始化与输入布局](../bug-fixes/2026-09-14-globe-async-pipelines.md) 已接通原生缓存，最初验证三条前向管线的成功、部分完成、三个失败位置及 remove；后续生产离屏图已扩展为五条管线全部成功后才发布并 ready，覆盖五个失败位置的八个初始化场景，证据见本节开头的生产离屏图记录。默认启动不再编译或分配未使用的地形原型，现有常驻资源为五缓冲加一白纹理。基础离屏主场景已在本次接线中完成，独立历史和设备恢复现已接入，完整特效图仍需继续，S1 基础已按完整退出条件验收，物理效果按 S2—S4 接入。

[RenderGraph](../../src/packages/gpu/src/l2/render-graph.ts) 和 [FrameGraphBuilder](../../src/packages/gpu/src/l2/frame-graph-builder.ts) 已存在，但不能假定其资源描述、逐帧绑定和复用方式已经满足体积与时域需求。改造时扩展同一渲染图体系，不建立第二个独立提交循环。

[EP5 后处理接口](../../src/packages/extensions/src/custom-postprocess.ts) 已注入类型化资源服务，异步 setup、中间纹理和生产 HDR 接线已通过 [原生验收](./validation/s1-globe-postprocess.md)。旧 execute 四参数签名保持；[共享帧上下文与可选 update](./validation/s1-frame-context.md) 已接入同一生产图并通过真实附件采样验证。

[生产渲染统计](./validation/s1-render-statistics.md) 已接入同一图的编码与提交点，包含扩展实际绘制和逐节点 CPU/GPU 时间。[实际所有者状态与预算](./validation/s1-performance-budget.md) 现已通过同一生产链验证，不将尚未接入的效果配置视为真实通道。

## 3. 实现方案、接口与数据流

### 3.1 缓冲与颜色空间

| 资源 | 格式 / 尺寸 | 内容与用途 |
| --- | --- | --- |
| 场景基础颜色 | `rgba8unorm`，物理视口 | 线性 albedo 与影像覆盖信息；sRGB 影像在采样时正确解码 |
| 场景法线 | `rgba16float`，物理视口 | RGB 为相机相对 ECEF 轴下的单位法线，解码后重归一化；A 为前帧重投影有效标记，背景/无效为 0、有效为 1 |
| 场景运动向量 | `rg16float`，物理视口 | 上一帧未抖动 UV 减当前帧未抖动 UV；历史采样位置为当前 UV 加运动向量 |
| 几何深度 | 物理视口，格式由 [01](./01-reversed-z.md) 定义 | 区分完整渲染附件与深度采样 aspect；支持采样和必要读回 |
| HDR 颜色 A/B | `rgba16float`，物理视口 | 照明、体积、TAA 和镜头的读写交替目标 |
| 云颜色与透射 | `rgba16float`，按质量缩放 | RGB 辐亮度与 A 透射率，附属云距离用于重投影 |
| 历史资源 | 与对应效果目标兼容 | TAA 颜色/深度与云历史分开管理，不共用有效标记 |
| 阴影、LUT、噪声与滤镜中间纹理 | 按专题声明 | 通过渲染图声明读写、大小和存活期 |
| 最终输出 | Surface 格式 | 色调映射、显示编码、去色带后输出 |

线性颜色空间贯穿照明与 HDR 合成；只在输入素材解码和最终显示处进行颜色空间转换。LUT、法线、噪声、阴影等数据纹理不能按 sRGB 解码。透明影像混合与几何有效性分开，不用影像 alpha 猜测天空深度。需要延续当前透明影像覆盖时，单独声明覆盖/前向通道，不通过混合法线来模拟透明。

单层表面颜色进入 L2 Compositor 时明确声明 straight/premultiplied alpha，默认采用预乘表示，合成输出统一为预乘线性 RGBA。云颜色中的 A 是透射率，须使用体积合成规则，不能直接当作这里的覆盖 alpha。S0 已修复的 L2 合成器及实际像素验证见 [合成器记录](../bug-fixes/2026-09-14-compositor-reversed-depth.md)，基础 Globe HDR 照明与显示已接入，完整体积/后处理链仍需继续。

L2 PipelineCache 已支持 `PipelineDescriptor.colorTargets`：数组位置对应片元输出 location，每个目标独立声明 format、blend、writeMask；显式 null 保留空位置，空数组用于仅深度通道。省略时继续使用必填的旧 colorFormat 和可选 blendState；提供数组时这两个旧字段不影响原生目标。`depthFormat: null` 表示无深度附件，要求 depthWriteEnabled=false。输入快照、缓存与预热恢复、HDR 和带符号附件的原生数值已通过 [专项验收](./validation/s1-pipeline-targets.md)；Globe 主场景已采用该描述完成 MRT/HDR 接线。

### 3.2 帧上下文

共享 [GlobeEffectsFrameContext](../../src/packages/core/src/types/globe-effects-frame.ts) 已在 L0 定义，由 core、preset-3d 和 EP5 公开入口导出，不复制 CameraState 和 Viewport。

| 数据组 | 必须提供的内容 |
| --- | --- |
| 帧与时间 | frameIndex、deltaTimeSeconds、simulationTimeMs、统一的时钟倍率 |
| 相机 | 当前与上一帧的未抖动 RTE VP、逆 VP、投影、near/far 和抖动偏移 |
| 精度 | Float64 相机 ECEF 原点，GPU 使用的 high/low 与前后帧原点差 |
| Surface | 复用 Viewport，显式区分 CSS 和物理尺寸、像素比 |
| 天体 | 同一时刻计算的 ECEF 太阳/月球方向及星空旋转 |
| 场景附件 | 颜色、深度、法线、运动向量及其格式和有效尺寸 |
| 时域状态 | historyValid、sceneVersion、cameraCut、surfaceVersion 等失效信息 |

当前基础路径已使用 192 字节相机 Uniform：0—95 字节保留既有当前 VP、相机位置/高度、太阳方向；96—159 字节为 previousVP；160—171 字节为 currentOrigin−previousOrigin；172—175 字节为 historyValid；176—183 字节为物理视口；184—191 字节为 padding。差值在 CPU Float64 中计算后转为 GPU float，前帧数据仅在提交成功后推进。首帧、显式相机跳转、Resize、隐藏恢复和失败使历史失效；旧投影 w 非正或 UV 越界时输出零速度并清除法线 A。该布局仍是主场景的 GPU 输入 ABI；新增共享上下文与它由同一个 L2 提交状态生成，不能独立推进前帧数据。

时间基础已接入 L3 SimulationClock：保存 UTC 毫秒、非负倍率和显式跳转版本，连续推进不分配 Date；日期跳转已连接生产历史失效，见 [时钟原生验收](../bug-fixes/2026-09-15-globe-simulation-clock.md)。这些时间值已与天体、附件和场景版本一起进入 EP5 上下文。首次 RAF 时间戳早于初始化时按零间隔处理，避免负时间暂停时钟，见 [首帧修复](../bug-fixes/2026-09-15-globe-raf-first-frame.md)。

天体输入现由 L0 `GlobeCelestialState` 提供，Globe3D 持有复用缓冲，暂停时只更新观察者几何关系；太阳 Uniform 已使用该状态。太阳/月球/星表使用同一时间和旋转，模型与限制见 [天体来源](./validation/celestial-sources.md)。该子状态现通过 `frame.celestial` 借用；写运动 Uniform 前核对观察者原点与本帧相机一致。

生产调用顺序为附件准备 → `prepareEffectsFrame(camera, viewport, frameIndex, input)` → 相机 Uniform 上传 → 同一图中的 update/execute → 成功提交后推进历史。`frame.color` 随当前 pass 的 HDR A/B 输入变化，其他附件在本帧保持一致。投影抖动单位为物理像素，X 向右、Y 向下；TAA 就绪且启用时使用固定 Halton `(2,3)` 序列，否则保持 `[0,0]`。

`sceneVersion` 纳入当前生产链的影像/极区纹理成功发布、环境与影像源改变、扩展链和 Uniform 改变。采用保守的全帧历史失效；请求等待期间不反复失效，真正上传后才产生新的内容版本。`surfaceVersion` 同时跟踪 CSS 尺寸、物理尺寸和 DPR；`cameraCut` 只指显式相机跳转，其他原因由 `historyInvalidation` 说明。无有效历史时前帧矩阵/裁剪/原点/抖动回退为当前值，原点差为零。完整行为与局部失效的后续范围见 [验收记录](./validation/s1-frame-context.md)。

上下文是帧级借用对象，不能由扩展跨帧持有 GPU view。只为确需异步读回的任务保存小型 CPU 快照。热路径复用对象和 TypedArray，禁止每帧重新创建大数组。

生产天空的 Uniform 现为 224 字节，由 L2 `GLOBE_SKY_UNIFORM_BYTES` 唯一定义，经现有 L1 缓冲上传；旧独立渐变 Shader 仍可读取前 96 字节。

| 字节 | 内容 |
| --- | --- |
| 0—95 | 兼容的背景 ABI；80—83 字节为旧渐变启用标记，生产 Globe 固定为 0，其余原布局不变 |
| 96—107 / 108—111 | 观察者到太阳的 ECEF 单位方向 / 角半径对应弦长平方 |
| 112—123 / 124—127 | 线性 HDR 太阳辐亮度 / 太阳启用标记 |
| 128—139 / 140—143 | 观察者到月球的 ECEF 单位方向 / sin(月球角半径) |
| 144—155 / 156—159 | 月球到太阳的 ECEF 单位方向 / 月球边缘弦长平方 |
| 160—207 | 月面坐标到 ECEF 的 mat3x3，每列 16 字节，含 padding |
| 208—219 / 220—223 | 月球表面辐亮度标定 / 月球纹理就绪且启用标记 |

太阳和月球共用生产天空绘制，见 [太阳验收](./validation/s2-solar-disc.md) 与 [月球验收](./validation/s2-lunar-disc.md)。月面纹理绑定在 group 3 的 filtering sampler 与 float texture；未就绪时绑定已有安全回退纹理，并关闭月球源项。月球不增加场景 draw 或深度写入。月面颜色使用 rgba8unorm-srgb，异步缓存管线在加载时生成完整 11 级 mipmap；逐级平均在线性颜色空间执行，再由 sRGB 附件编码。该准备提交独立于逐帧渲染，整套完成并检查 GPU 错误后才发布纹理。

恒星在同一背景通道内通过一次实例化四边形 draw 加算到 HDR，在不透明地球照明前完成；不写几何深度。共享天空 block 作为 group 0 供日/月盘遮挡使用，group 1 为恒星 128 字节 Uniform：0—63 为 RTE VP，64—111 为带 16 字节列步长的 `eciToECEF`，112—127 为物理宽、高、零星等源通量乘中心像素立体角倒数、padding。顶点格式由 [本地资产 manifest](../../public/3d-effects/manifest.json) 定义；实际辐射、滚转与遮挡见 [星空验收](./validation/s2-stars.md)。太阳/月球继续共用原背景 draw，只有就绪且启用的星表增加一次绘制；统计来自实际命令。

物理大气单独使用两个 group 0 Uniform：binding 0 是 320 字节物理模型，binding 1 是 144 字节逐帧输入。320 字节布局依次为八个 vec4（半径/相函数、Rayleigh/密度倍率、Mie/最小太阳余弦、Mie 消光、吸收、太阳辐照、地面反照率、保留），再加六个 32 字节密度层。每层保存公里宽度、指数幅度、每公里指数斜率、每公里线性斜率、常量及 padding；物理含义由 [03](./03-atmosphere-and-celestial.md) 定义。

| 逐帧字节 | 大气输入 |
| --- | --- |
| 0—63 | 同一帧的反向深度 RTE inverseVP |
| 64—79 | Float64 完成中心修正后转换的相机位置，GPU 单位公里；padding |
| 80—95 | ECEF 太阳方向；padding |
| 96—111 | 空气透视开关、天体背景开关、实际采样数、保留 |
| 112—127 / 128—143 | 太阳 / 天空 RGB 辐射转换系数，各含 padding |

大气 group 2 绑定当前 HDR 背景、albedo、normal、depth；group 3 绑定 filtering sampler 和六张 LUT，三个散射表明确使用 3D view。逐帧复用 CPU 数组和 pass 描述，只有附件变化时重建输入绑定。

### 3.3 通道依赖

RenderGraph 已增加逐次执行的 `RenderGraphFrameBinding`，接收复用的 CameraState/Viewport、当前帧号、可选 Surface 及按逻辑名组织的 L1 TextureHandle。`ResourceReference.imported=true` 的纹理由该帧绑定提供，图不再分配或释放；调用方保持资源至 execute 完成后再回收。不同名称的导入不可指向同一原生纹理，输入映射在编码前捕获。尺寸变化须重编译，零物理尺寸暂停执行。旧单参数 execute 和临时附件行为保持；完整接口、限制及真实两通道证据见 [持续附件验收](./validation/s1-render-graph-imports.md)。它不是上方完整 GlobeEffectsFrameContext 的替代品，完整上下文已另外接入前后相机和时域信息。

1. UPDATE：统一时钟、相机、天体、可见瓦片与示例几何；判断历史是否失效。物理参数变化时调度 LUT，噪声资源变更时调度生成。
2. 几何缓冲：输出 albedo、法线、运动向量和深度；阴影投射者使用相同场景位置。
3. 阴影：生成光源级联深度、云透射阴影和接触阴影。接触阴影消费本帧几何深度，因此不能插到几何缓冲前。
4. 照明及背景：线性地表照明组合阴影与天空光；背景提供太阳、月球与星空。地球昼夜遮挡在此生效。
5. 体积合成：沿观察射线按距离段组合大气、云和薄雾的散射/透射，避免把完整大气后处理重复作用于已积分云段。
6. TAA：消费完整 HDR 场景及几何运动信息，云历史先独立重建；可见性改变区域拒绝旧历史。
7. 光学与显示：Bloom、镜头、展示滤镜、曝光、色调映射、显示编码、颜色查找表及去色带。精确顺序见 [05](./05-postprocessing.md)。
8. POST_FRAME：一次提交后更新统计，安全回收失效资源并交还预算；UI 低频读取汇总数据。

读写同一纹理子资源的冲突必须通过 A/B 或独立目标消除。通道关闭时重连有效输入输出，不能依赖“禁用 pass 返回但下游仍读取未写入纹理”。

当前生产链为 `globe-geometry → globe-lighting（天体背景） → globe-atmosphere → globe-clouds → globe-contact-shadow（示例场景） → globe-taa → globe-optics → globe-display`。物理通道就绪时负责完整地表照明与大气合成，后续 EP5 从其 HDR 结果继续 A/B 交替；禁用通道会重连有效输入输出。TAA 仅在历史 pass ready 且目标开启时抖动并推进历史；光学 pass 现在包含曝光、ACES/none、滤镜、dithering 和运行时身份 3D LUT。CSM、完整地形和自定义 CLUT 尚未接入。真实物理通道、云段和历史结果见各专项验证记录。

### 3.4 扩展与资源服务

EP5 保留 `setup(context)`、`execute(encoder, inputColor, inputDepth, outputColor)`、`onResize`、`destroy` 等入口，已增加可选 `update(frame: GlobeEffectsFrameContext): void`。执行顺序为 setup → resize → 每帧 update/execute → destroy；所有扩展回调经生命周期隔离。

Context 增加类型化资源、上传、着色器和管线服务，禁止新通道使用 `any` 或私自导入内部模块。旧 `l2Services` 仅保留兼容入口并标记废弃，新实现统一使用明确服务字段。注入 GPUDevice 不代表允许绕开 L1 创建资源。

生产宿主已提供 bufferPool、textureManager、uploader、shaderAssembler、pipelineCache 和 signal；资源作用域在移除后拒绝分配，允许幂等释放。setup 兼容同步返回和 Promise，全部就绪后才进入链。声明的 intermediateTextures 由宿主管理，通过 getIntermediateTexture(name) 借用当前视图。每个扩展经 order 排序后进入同一渲染图，HDR A/B 交替使用；注销、禁用或失败会更新有效链，编码失败时不提交该帧。完整接口和验证见 [生产 EP5 记录](./validation/s1-globe-postprocess.md)。

`createNoOpPostProcessPass` 保留默认禁用；启用后执行完整 RGBA 直通，不能把未写入的 HDR 附件当作输出。工厂使用宿主注入的 ShaderAssembler/PipelineCache 并异步准备，空顶点布局、无深度附件、逐 texel 读取和替换写入共同保证不改变 HDR 或 alpha。多实例共享固定管线键，未定义的 Uniform 明确报错，见 [直通修复与原生验证](../bug-fixes/2026-09-15-noop-postprocess-output.md)。

WGSL 按投影、几何、样式和共享功能模块组织；compute 与 fullscreen pass 的组装也经过 ShaderAssembler。Uniform 对齐、矩阵布局与绑定组定义共享，管线异步编译与预热不放入每帧热路径。

ShaderAssembler 现提供 `registerComputeTemplate/unregisterComputeTemplate/assembleCompute`，compute shell 必须有 `cs_main` 和特性占位符，特性依赖、Hook 与最终未解析占位符统一校验；不会误用同名 style 模块。L3 `GlobeAtmosphere` 通过隔离的 RenderResourceScope 准备六表和物理管线，所有结果检查成功后才发布。参数变化取消旧候选，保留上一套完整物理状态；失败显式报告，不按帧无限重试。Resize/日期/视角/查询档位不重建 LUT；设备恢复重建全部 GPU 数据，退役资源等队列完成后释放。

### 3.5 逐通道统计与计时资源

RenderStats 观察实际原生 draw、间接绘制、bundle 执行和 compute dispatch；逻辑图节点与原生 pass 分别计数。CPU 回调区间和原生 timestampWrites 分别给出 CPU/GPU 耗时；GPU 帧值累计非重叠的 render/compute 区间，不包含 copy 和查询解析，也不表示实际显示帧率。GPU 能力缺失或样本未完成时必须返回明确状态，不能用 CPU 时间或固定零值替代。

查询解析与复制使用图的同一个编码器，保持一次提交。读回资源通过 L1 分配，查询集进入共享资源计量；最多三组在途，每组 512 槽，忙碌时跳过计时并继续场景绘制。外部 timestampWrites 保持原有所有权，容量或所有权造成的部分计时标记 incomplete。映射失败保留已提交场景，报告原因并允许重试。

CPU 历史最多 120 帧，仅在提交成功后发布；独立冻结快照不随异步读回变化。代次检查防止迟到结果修改已经复用的历史槽；取消、分配失败、销毁和设备丢失均回收所属资源。外部不透明 bundle 和缺少注解的几何计数分别标明不完整，不能作为已验证的完整预算数据。接口和真实验证见 [统计报告](./validation/s1-render-statistics.md)；对外效果状态按 [06](./06-api-and-controls.md) 定义。

`readPerformanceSample(out)` 已接入生产帧循环，读取最新计时已结算的已提交样本，复用输出，不在热路径创建冻结快照。L3 按提交帧号去重；CPU 编码与 GPU 时间独立判断，不以二者相减估算 JS。未测量的新瓦片请求保持缺省，不能填写在途数量。恢复需要对应触发指标的有效数据；不完整计数可证明超限，不能证明达标。

`PerformanceBudget` 由 L0 唯一定义：targetFPS 默认 60，maxFrameTimeMs 默认 1000/60，maxGPUTimeMs 默认 12，maxJSTimeMs 默认 4，maxDrawCallsPerFrame 默认 200，maxTrianglesPerFrame 默认 2000000，maxTileLoadsPerFrame 默认 6。时间单位为毫秒；CPU/帧编码不表示显示周期。所有限额须为有限正数，未知字段拒绝；仅修改 targetFPS 且省略 maxFrameTimeMs 时派生后者。未提供某类实际测量时不伪造其数值。对外构造和控制入口由 [06](./06-api-and-controls.md) 维护。

实际可降级能力按既定顺序注册，当前为 EP5 预算门、Surface 边长 0.75、0.5；连续 30 个超限样本降级，连续 60 个有效达标样本反序恢复。预算门独立于用户目标，关闭时停通道并安全释放声明的中间纹理、历史和不再需要的 HDR B。设备重建先恢复旧预算，再重建新代次。后续新增能力须注册真实 apply/restore；未实现能力不产生假动作记录。

作用域内存由所属资源 id 与共享 L1 tracker 的实际条目统计，包括池内与在途资源；共享 HDR B 在当前和退休图之间按句柄去重。基本 G-buffer、共享管线和查询集不重复计入单个效果。真实字节数、绘制与降级验证见 [S1.4 验收](./validation/s1-performance-budget.md)。

### 3.6 独立时域历史资源

[L0 历史契约](../../src/packages/core/src/types/temporal-history.ts) 定义 `TemporalHistoryTextureSpec`、`TemporalHistoryAccess` 和宿主专用的 `TemporalHistoryController`。EP5 通过 `historyTextures` 声明具名通道、格式和可选 scale；宿主在 setup Context 注入 `temporalHistory`，在 onResize 前准备两套纹理。未声明或空数组的通道不分配历史。

每组历史独立维护 `valid`、`previousFrameIndex` 和 `invalidation`。扩展通过 `previous(name)` 借用上次已提交结果，通过 `current(name)` 写入本帧完整结果；两者始终属于不同纹理。`valid=false` 时旧纹理仍可绑定，Shader 必须拒绝其中内容。尺寸为 `max(1,ceil(物理尺寸×scale))`，分配前检查当前设备的 maxTextureDimension2D 上限；名称必须非空且组内唯一，scale 必须为有限正数，格式限于契约中的数值/深度附件；深度内容仍遵守 [01](./01-reversed-z.md)。通道必须完整写入所有声明的 current 附件，不能以一次清屏或 valid=true 假冒重建算法。

L3 RenderResourceScope 拥有历史控制器，L5 仅向扩展暴露借用接口。宿主在 update 前 begin、execute 成功后 seal，并把 token 交给同一个 RenderGraph 的 `trackSubmission`。只有实际 queue.submit 成功后 submitted 才交换读写缓冲并发布帧号；后续扩展失败、帧上下文失效或 submit 抛错均 discard，不能推进历史。token 由对象池借出，图只持有至其完成/丢弃；公共 execute 四参数保持不变。

相机跳变、时间跳变、隐藏、场景/表面版本变化、帧号不连续和整帧失败会拒绝不兼容历史；扩展自己的 `invalidate()` 只影响该组，不修改其他组。Resize 原子分配完整双缓冲，分配失败清理部分资源；禁用释放该组，重启从无效历史开始。旧双缓冲在最后一次提交完成后释放，设备/作用域销毁则取消并释放全部所属代次，旧 Context 不再可用。Resize 回调失败还会清除宿主的已就绪尺寸，避免回到原尺寸时跳过重建，见 [修复记录](../bug-fixes/2026-09-15-temporal-history-resize-retry.md)。

这套资源与提交基础已通过 [18 项生命周期测试和原生历史专项](./validation/s1-temporal-history.md)。场景 TAA 与云重建将分别声明独立组，其采样、反遮挡、风偏移和邻域约束仍由 [05](./05-postprocessing.md) 与 [04](./04-clouds-and-shadows.md) 实现；本项不代表两种算法完成。

## 4. 边界处理与资源生命周期

生产 Globe 的 [设备恢复闭环](./validation/s1-device-recovery.md) 已通过原生验证：L3 停止提交并取消旧代次，重建适配器/设备、Surface、L1 服务、基础管线、附件及 EP5；CPU 目标和成功的扩展控制保留，历史重新开始。旧管线、设备请求和 EP5 setup 的迟到结果不能发布到新代次。实际状态和手动重试入口见 [06](./06-api-and-controls.md)。

S0 的 StencilManager 已接入共享或私有 L1 TextureManager。`createStencilTexture` 返回独立句柄，兼容的 `getStencilTexture` 返回借用缓存纹理；Resize 成功后保留旧附件，直到调用方提交或放弃所有引用命令，再调用 `releaseStencilTexture`。`destroy` 释放全部所属附件，不销毁借用的设备和共享分配器。`getStencilAttachment` 提供缓存且不可变的 clear/load 描述，完整深度/模板视图仅用于 Render Pass。格式和 aspect 约定由 [01](./01-reversed-z.md) 维护，真实 GPU、MSAA 和异常路径见 [模板修复记录](../bug-fixes/2026-09-14-stencil-reversed-depth.md)。

已有 L2 Compositor 返回的 `CompositorSubmission` 由提交拥有者管理：queue.submit 之后调用 submitted，确认完成后才复用资源；丢弃未提交的编码时调用 discard。S1 的渲染图提交点须接通该生命周期，不得以计时器猜测完成或忽略返回值。相同提交中的多次合成、Resize 和失败清理已有专项记录，但不代表整条特效图已经接通。

S0 的现有 SSAO/EDL 消费者已使用同样的提交约定：`execute` 返回 `PostEffectSubmission`，FrameGraphBuilder 通过 `trackSubmission` 交给图；`CompiledRenderGraph.execute` 返回可观察完成/失败的 Promise。调用者须在使用前 `await effect.warmup(format)`。当前图附件已通过 L1 创建，storage 用途显式申请并验证，完成或失败后释放，详见 [帧图修复记录](../bug-fixes/2026-09-14-render-graph-depth-resources.md)。生产 Globe 现已复用持续附件并接通 HDR 三通道；共享帧上下文与 EP5 update 也已接通，独立历史服务已接入，多效果合成仍需继续。

- 初始化大气/LUT/云期间保留已经可用的地球画面，状态显示“加载中”；成功准备所需资源后才切换完整效果通道。
- CPU/GPU 分配、编译和资产加载失败以结构化错误上报。单个特效不可用时禁用相关节点并重连基础输出；不得把失败标成 ready。
- 按设备代次与请求版本判断异步结果，防止 StrictMode、设备重建、快速参数更新后复活旧资源。
- 尺寸变化重建依赖尺寸的目标和绑定组，清空时域历史；零尺寸暂停编码，不创建零宽高纹理。
- 关闭总效果开关保留基础地球，释放不再使用的体积、阴影和历史资源；重新启用异步重建。各子效果关闭即停止其通道。
- 配置更新保留一份目标状态，GPU 生效状态独立报告；新的 LUT 构建期间可继续使用上一份完整 LUT，构建成功后整体交换。
- GPU 内存和 CPU 缓存纳入既有预算；昂贵能力注册 PerformanceManager 降级/恢复，用户档位与实际执行档位分别报告，规则见 [07](./07-presets-and-assets.md)。

## 5. 实施清单与验收标准

- [x] 已完成：L0 共享帧契约、L1 托管附件、L2 渲染图接线及公开导出；见 [共享帧验收](./validation/s1-frame-context.md)。
- [x] 已完成：MRT 几何、HDR A/B、可采样深度和独立历史管理；见 [历史资源验收](./validation/s1-temporal-history.md)。
- [x] 已完成：类型化 EP5 Context 与可选 update，保持旧 execute 签名；原生验证覆盖连续失败和更新期间注销。
- [x] 已完成：模式切换、Resize、设备丢失、编译失败及取消闭环；本次 50 次实际应用切换见 [专项验收](./validation/s1-performance-budget.md)。
- [x] 已完成：颜色空间、资源读写依赖、统计与预算验证；当前基础与实际 EP5 已通过，新增物理通道须延续这些约定。

验收至少包括：已知线性颜色的输入/输出检查、无几何天空帧、不同尺寸的附件一致性、全部效果关闭、单 pass 关闭重连、GPU 编译错误隔离、销毁时仍有加载请求、同一帧没有纹理读写别名。真实 GPU 的命令和统计证据归入 [08](./08-implementation-and-validation.md)。
