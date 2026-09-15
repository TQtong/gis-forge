# 06 — 公共接口与中文控制面板

[返回总目录](./README.md) · [前一篇：后处理](./05-postprocessing.md) · [下一篇：预设与资产](./07-presets-and-assets.md)

> 设计基线：2026-09-14
>
> 实施状态：部分实现；共享配置/统计契约、L4 原子更新、effects facade、中文面板、六预设和 Hald CLUT 加载已接入，状态持久化与未完成通道仍待实现
>
> 对应阶段：S1 定义共享契约，S2—S4 随能力接入，S5 完成应用闭环

## 1. 目标、范围与已锁定决策

为全部效果提供一套可查询、可分组更新、与实际渲染状态一致的 API 和中文面板。本篇是接口名称、字段、输入单位、更新和兼容语义的唯一来源；默认配置和场景值只在 [07](./07-presets-and-assets.md) 维护。

共享类型在 L0 定义一次，由 preset-3d 公开入口重导出；L4 管理状态，L6 的 Globe3D 负责外观接口。API 不暴露 GPU 资源的所有权，不要求调用者了解内部通道。新增接口标记 experimental 并提供完整字段注释。

## 2. 当前实现与需要修正的问题

[Globe3DOptions](../../src/packages/preset-3d/src/globe-types.ts) 已支持 `effects`、`fog` 和时间/倍率初始化；对象级阴影、地形和其他未接入能力仍显式报错。扩展选项必须基于真实渲染闭环逐项开放。

完整 `GlobeEffectsOptions`、`GlobeEffectsUpdate`、`GlobeEffectsStats` 和相关枚举已在 [L0 共享类型](../../src/packages/core/src/types/globe-effects.ts) 定义，由 core/types、core 和 preset-3d 公开入口导出。[L4 GlobeEffectsState](../../src/packages/scene/src/globe-effects-state.ts) 负责完整默认值、原子验证、递归更新、数组替换、只读快照和目标版本；现有天空/大气构造选项与 setter、实际生产绘制和帧历史已消费该状态，见 [配置基础验收](./validation/s1-effects-target-state.md)。

L4 状态保存的是用户目标，不能把其中尚未接入的字段当作已渲染。Globe3D 的 `effects` 构造选项、`setEffects/getEffects/setDemoScene` 已接通真实云、雾、TAA、光学、调试和示例资源；`getEffectsStats()` 已接通真实 EP5、物理大气所有者与提交数据。CSM、天气资产、Hald CLUT 和完整地形仍不在已接入范围。

[App](../../src/App.tsx) 在 effect 内创建引擎，模式切换重建实例并持有当前 Globe 引用；[RightPanel](../../src/components/layout/RightPanel.tsx) 已提供中文特效面板、六个预设、总开关、三档、天空/云/雾/阴影/TAA/光学/调试控件。当前仍需补充会话持久化和完整 ready/teardown 状态提示。

现有日期 API 已改为复制输入值和查询结果，内部使用 L3 时间戳时钟；日期跳转通知历史失效，连续推进与暂停不重置历史。Globe3DOptions 已接通 dateTime、clockMultiplier，getClockMultiplier 查询实际倍率；非法输入原子拒绝，推进溢出暂停并报告 error。验证见 [时钟记录](../bug-fixes/2026-09-15-globe-simulation-clock.md)。时间和时钟仍复用现有 API，不在 effects 配置内另建一套时钟；应用预设取值遵守 [07](./07-presets-and-assets.md)。

现有 `globe.renderer` 已提供真实 drawCalls、effectDrawCalls、逐通道 CPU/GPU 耗时和计时可用性，失败编码不会替换最后提交的统计；[原生验证](./validation/s1-render-statistics.md) 已通过。`getEffectsStats()` 现汇总实际所有者状态、独立显存和最后提交测量，预算开关、恢复和设备重建已通过 [专项验收](./validation/s1-performance-budget.md)。

## 3. 实现方案、接口与数据流

### 3.1 类型与方法

| 名称 | 契约 |
| --- | --- |
| `GlobeEffectsQuality` | `'low' \| 'medium' \| 'high'` |
| `CloudLayerOptions` | `id: string`；`channel: 'r' \| 'g' \| 'b' \| 'a'`；`altitude: number` 米、非负；`height: number` 米、正数；`densityScale: number` 非负；`coverageScale: number`，范围 `[0,1]` |
| `GlobeEffectsOptions` | 下表中的完整归一化配置，所有分组存在；嵌套对象及数组对外只读 |
| `GlobeEffectsUpdate` | 对完整配置按对象递归可选；数组整体替换，不按下标合并；不能用未声明字段传内部参数 |
| `GlobeEffectsStats` | 请求与实际档位、效果生命周期、耗时、内存、通道状态的只读快照 |
| `Globe3DOptions.effects?: GlobeEffectsUpdate` | 初始化特效配置；与旧选项的优先级见兼容表 |
| `setEffects(update: GlobeEffectsUpdate): void` | 同步验证并保存有效更新；无需资源重建的更新在下一帧生效，资源型更新异步准备 |
| `getEffects(): GlobeEffectsOptions` | 返回独立只读快照，不能通过修改返回对象影响引擎；返回用户目标配置 |
| `getEffectsStats(): GlobeEffectsStats` | 返回实际状态；无 GPU 计时能力时 GPU 耗时为 null，不伪造为 0 |
| `setDemoScene(enabled: boolean): void` | 只管理内置地表/建筑效果验证场景，不替代通用实体 API |

### 3.2 配置字段

以下路径均相对 `GlobeEffectsOptions`，默认值见 07。所有数字必须有限，数组内 id 唯一，未知枚举和无效结构以统一配置错误拒绝。

| 字段 | 类型、单位与含义 |
| --- | --- |
| `enabled` | boolean，特效总开关，保留基础地球 |
| `quality` | GlobeEffectsQuality，用户请求档位 |
| `atmosphere.enabled` | boolean，大气散射总开关 |
| `atmosphere.densityScale` | number，`[0,5]`，物理密度倍率 |
| `atmosphere.aerialPerspective` | boolean，场景物体的空气透视 |
| `sky.enabled` | boolean，可见天空天体背景 |
| `sky.sun` / `sky.moon` / `sky.stars` | boolean，各天体可见性，不删除它们的照明计算输入 |
| `clouds.enabled` | boolean，体积云总开关 |
| `clouds.coverage` | number，`[0,1]`，全局覆盖率 |
| `clouds.windDirection` | number，弧度，从当地正北顺时针；规范化到 `[0,2π)` |
| `clouds.windSpeed` | number，`[0,200]` 米/秒 |
| `clouds.layers` | readonly CloudLayerOptions[]，0—4 层，整体替换 |
| `clouds.lightShafts` | boolean，沿云/物体遮挡积分光束 |
| `fog.enabled` | boolean，额外稀薄介质开关 |
| `fog.density` | number，`[0,0.01]` 每米，额外消光密度 |
| `shadows.enabled` | boolean，场景阴影总开关 |
| `shadows.objects` / `shadows.clouds` / `shadows.contact` | boolean，分别控制 CSM、云影、接触阴影 |
| `postprocessing.taa` | boolean，场景时域抗锯齿 |
| `postprocessing.bloom` | 对象：`enabled: boolean`、`strength: number [0,5]`、`threshold: number [0,20]` 线性亮度、`radius: number [0,2]` 相对半径 |
| `postprocessing.lensFlare` | 对象：`enabled/ghosts/halo/glare: boolean`，`strength: number [0,5]` |
| `postprocessing.exposureEV` | number，`[-10,10]` EV |
| `postprocessing.toneMapping` | `'aces' \| 'none'` |
| `postprocessing.colorGrading` | 对象：`enabled: boolean`、`lutUrl: string \| null`、`strength: number [0,1]`；null 使用 identity |
| `postprocessing.dithering` | boolean，最终去色带 |
| `postprocessing.filter` | 对象：`mode: 'none' \| 'threshold' \| 'gaussian' \| 'kawase' \| 'mipmap' \| 'surface'`、`radius: number [0,32]` 物理像素、`threshold: number [0,20]` |
| `debug.view` | `'none' \| 'color' \| 'depth' \| 'normal' \| 'velocity' \| 'shadow' \| 'atmosphere-lut'` |
| `debug.depthMode` | `'raw' \| 'linear'`，深度显示方式 |
| `debug.shadowSource` | `'objects' \| 'clouds' \| 'contact'` |
| `debug.cascadeIndex` | 非负整数；超出当前实际级联数时显示无该级数据，不采样越界纹理 |
| `debug.lutTexture` | `'transmittance' \| 'multipleScattering' \| 'irradiance' \| 'scattering' \| 'singleMieScattering' \| 'higherOrderScattering'` |
| `debug.lutSlice` | number，`[0,1]`，3D LUT 的归一化切片位置；2D LUT 忽略 |

`GlobeEffectsStats` 至少包含 `status`（initializing/ready/disabled/error）、`requestedQuality`、`effectiveQuality`、`disabledByBudget`、`cpuFrameTimeMs`、`gpuFrameTimeMs: number | null`、`effectsGpuMemoryBytes`、`effectDrawCalls`、`frameIndex`，以及 `passes` 列表。每项 pass 记录 id、生命周期状态、CPU 耗时、可用的 GPU 耗时及失败/降级原因。CPU 编码耗时不能标为 GPU 耗时。

实际内置资产通过 `assets: readonly GlobeEffectsAssetStats[]` 查询，每项有 `id`、`status`、`reason: string | null`、`gpuMemoryBytes`。月球项 id 为 `moon-color`；状态区分准备、就绪、禁用和失败，内存包括仍在退休队列中的纹理。查询返回独立冻结快照，不暴露 GPU 句柄。资产与通道状态共同决定总状态；资源就绪不能冒充已完成的通道测量。太阳/月球共用基础天空绘制，成本计入实际 `globe-lighting` 通道，不虚构额外 effect pass 或 draw。

星表项 id 为 `star-catalog`，使用同一资产状态契约；其内存包含顶点、Uniform 和尚未退休的所有者。就绪且启用的星表增加一次实际 draw，其 GPU 时间计入 `globe-lighting`。资产名不代表新增独立通道。

月球或星表加载失败发出 `DATA_EFFECT_ASSET_LOAD`，保留其具体原因以及其他可用画面；帧循环不会无限重试。当前已接通 `setSkyboxEnabled(true)` 对失败天体资产的显式重试，即使天空目标本来就是 true。关闭天空取消准备并释放资源，重新打开后按当前天体状态恢复；日期变化或 Resize 不重新加载资产。完整独立效果控制仍随 S2—S5 接通。

已落地的类型明确：`effectiveQuality` 在没有活跃效果配置时为 null；`disabledByBudget` 是 boolean；`frameIndex=-1` 表示尚未提交，CPU 时间在首帧之前为 0。整体同时提供 `gpuTimingStatus/gpuTimingError` 和 `reason`；每项 pass 继承 L0 `RenderPassStats`，增加效果 `status`、`disabledByBudget` 和 `reason`。GPU 未完整测量时必须为 null，不能把初始化中、暂停或失败映射成已测得的零耗时。

任意 EP5 未声明三档采样能力，因此它本身不报告实际采样档位；就绪的物理大气现提供 low/medium/high，实际采样数由 [07](./07-presets-and-assets.md) 维护，没有就绪的内置采样能力时为 null。`renderScale` 表示相对于请求 DPR 的实际 Surface 边长比例，与效果采样档位分开。`effectsGpuMemoryBytes` 累计 EP5、物理大气作用域、额外 HDR B、月球和星表所有者的实际显存；包括正在准备及尚未退休的资源，不重复计入基础 G-buffer。物理大气的 GPU 时间和一次实际 draw 位于 `globe-atmosphere`，天体背景成本仍在 `globe-lighting`。pass 的状态表示当前所有者，计数/时间表示 frameIndex 对应的最后提交；移除后未提交新帧时保留该帧的实际计数和已移除原因。

大气所有者以 `globe-atmosphere` 进入公共 passes，准备时 reason 报告实际 compute 阶段和完成块数。更新密度时保留上一套完整 LUT，但状态保持 initializing；失败显示 error 和原因，保留可用旧画面。`setAtmosphereEnabled(true)` 可显式重试失败的最新参数，即使目标已经启用；关闭取消准备并释放所有者。大气预算暂停独立于 EP5，恢复按当前目标重建，不修改用户开关、密度或质量。完整读取、重试、实际显存与恢复证据见 [专项](./validation/s2-physical-atmosphere.md)。

`Globe3DOptions.performanceBudget?: Partial<PerformanceBudget>` 与 `adaptivePerformance?: boolean` 已接通，后者默认 true。`globe.performance` 提供只读 budget、renderScale、isAdaptiveEnabled、activeDowngrades 和 `setAdaptiveEnabled(enabled)`；关闭自动预算会撤销已应用动作，保留用户最新目标。它不改动效果 quality 或仿真时间。预算、采样和恢复规则由 [02](./02-rendering-pipeline.md) 维护。

### 3.3 更新、失败与兼容

- 初始化顺序为基础默认 → 旧选项映射 → `effects` 显式字段。只覆盖显式字段，旧 `atmosphere:false` 与新配置中无关的云字段不能互相覆盖。
- `setEffects` 按对象递归合并；`clouds.layers` 整体替换。`undefined` 不覆盖，只有 `lutUrl` 允许 null。先验证完整候选配置，失败不改变原状态。
- 枚举、非有限数值、非法层结构和范围错误通过 L0 集中定义的效果配置错误上报；不得静默钳制所有坏输入以掩盖调用错误。合法风向允许规范化。
- 总开关关闭保留各子组目标配置；重新启用恢复它们。修改子组不会偷偷开启总开关。质量档位只改变采样预算，不清空艺术参数。
- 异步准备期间 `getEffects` 返回最新目标配置，`getEffectsStats` 报 initializing 或 error；失败时仍可查询明确原因，不能用最后有效画面掩盖新配置尚未生效。

| 既有入口 | 兼容策略 |
| --- | --- |
| `atmosphere` / `setAtmosphereEnabled()` | 映射到 `atmosphere.enabled` |
| `skybox` / `setSkyboxEnabled()` | 映射到 `sky.enabled` |
| `fog` / `setFogEnabled()` | 实现闭环后映射到 `fog.enabled` |
| `shadows` / `setShadowsEnabled()` | 实现闭环后映射到 `shadows.enabled`；子阴影选择保留 |
| `setDateTime()` / `getDateTime()` | 复用 UTC 时间语义，复制 Date，日期跳变通知历史失效 |
| `setClockMultiplier()` / `getClockMultiplier()` | 设置/查询有限非负倍率；零暂停，非法输入保持原状态，时间溢出通过 error 事件反馈；不另设冲突的 effects 时钟 |
| `antialias` | 保留 MSAA 原含义，不将 TAA 冒充 MSAA；尚未实现的 true 继续显式报错 |
| `reversedZ` | 固定 true，false 按 01 拒绝；此项是强制约束收敛，不保留普通深度兼容模式 |
| `pickGlobe()` / `screenToCartographic()` | 前者维持异步经纬高返回类型并读取实际几何深度，高程反映渲染网格；后者保留同步椭球求交、表面高程 0 的交互语义 |
| L2 `PickingEngine` | 保留工厂二参数和原拾取方法；可选注入 TextureManager 和 CSS 视口尺寸，新增帧绑定的 `readWorldAt` 与幂等 `destroy`。通用 `raycast` 明确拒绝未支持操作；[实际验证](../bug-fixes/2026-09-14-picking-engine-readback.md) |
| 真实地形、3D Tiles、模型/通用实体 | 继续保持未实现能力的明确错误，示例几何不能改变其状态 |
| EP5 后处理 | 旧 execute 签名保持；生产注册与 HDR 接线已通过验证，完整逐帧 update 已接入且与 execute 共用错误隔离；真实附件、失败/注销与历史验证见 [共享帧验收](./validation/s1-frame-context.md)。独立历史声明及 Context 借用接口按 [02](./02-rendering-pipeline.md) 统一维护 |
| `createNoOpPostProcessPass` | 保留工厂名称、导入路径、默认禁用和四参数 execute；启用时真实复制 RGBA。宿主须注入 shaderAssembler/pipelineCache 并等待 setup；非法尺寸、销毁后访问、未知 Uniform 和缺失服务明确报错 |

### 3.4 面板与应用数据流

已提供实验性 `globe.deviceStatus` 和 `globe.retryDevice(): Promise<void>`，分别查询基础设备实际状态和重试当前初始化/恢复。状态包含 `state`（idle/initializing/ready/recovering/error/destroyed）、`generation`、`attempt`、`reason`，由 L0 `DeviceRecoveryStatus` 唯一定义并公开导出。`ready()` 保持首次初始化的结果；首次失败后重试应等待 `retryDevice()`。load 只发一次，后续设备恢复发 device:restored；正常移除不误报丢失。设备 ready 不代表异步效果全部 ready，见 [原生恢复验收](./validation/s1-device-recovery.md)。

App 保存模式、目标效果配置、仿真时间、预设选择及示例开关；当前实例用 ref 持有，ready 后读取最新状态。滑块只调用 `setEffects`，不能放入创建引擎 effect 的重建依赖。销毁时清空引用并取消订阅；异步 ready 必须确认仍是当前实例。

右侧增加“三维特效”标签，仅三维时显示并默认选中。分组为天空与时间、大气、云与天气、阴影、镜头与调色、质量、滤镜与调试。滑块配数字输入和单位，开关配中文名称；键盘操作和焦点状态沿用普通 HTML 控件，不以 DOM 绘制地图几何。

提供六个预设、低/中/高档、恢复默认和关闭全部。恢复默认重新应用默认预设，包括相机、时间和示例状态；关闭全部只改总开关，保留相机、时间及子组参数。修改预设参数后显示“自定义”，不将其错误保存为原预设。

时间 UI 显示明确时区，使用 Asia/Shanghai 展示并转为 UTC 时间戳；速度控制提供暂停、实时及加速值。实际档位低于请求档位时显示降级原因；参数加载失败显示受影响效果和可重试操作。

状态采样按低频 UI 更新，不每帧 setState。切换到 2D/2.5D 后保持配置；返回三维恢复参数和时间。默认只保存本次应用会话，不新增 localStorage 版本迁移或账户同步。

## 4. 边界处理与资源生命周期

- 未 ready 的有效更新进入最新目标状态，ready 后应用一次；销毁实例上的方法维持原有已销毁错误。
- 高频输入合并同一帧更新；资源型变化按版本取消旧构建。旧请求失败不能覆盖新请求成功的状态。
- 预设应用将参数、时间和相机作为一次协调操作，重置对应历史；不在画面中间短暂组合新云与旧时间。
- 非三维模式隐藏特效标签而保留其他面板标签；加载失败保持可操作的模式切换和重试。
- 本任务请求的中间缓冲查看在产品构建可用，内部 DevTools 遵守开发构建隔离要求。
- 界面只展示效果相关信息，管线、绑定组和内存布局等细节留在文档和开发诊断中。

## 5. 实施清单与验收标准

- [x] 已完成：共享配置/统计类型、公开导出、L4 原子更新和旧雾效入口映射；见 [配置基础验收](./validation/s1-effects-target-state.md) 与 [雾效兼容修复](../bug-fixes/2026-09-15-legacy-fog-api-mapping.md)。
- [ ] 部分完成：日期复制、未实现能力边界、实例生命周期和 Hald CLUT 失败保持已有覆盖；MSAA/对象阴影等仍显式不支持。
- [ ] 部分完成：实例 ref、中文面板和真实控件调用已接入；ready/teardown 状态和会话恢复待补。
- [x] 已完成：六预设、三档、恢复默认、关闭全部和真实效果开关；完整错误/降级展示待补。
- [x] 已完成：面板控件调用真实 effects 状态和生产通道；未实现 CSM/自定义 CLUT 仍显示为边界，不提供伪开关。

验收覆盖分组更新不丢兄弟字段、数组替换、无效配置不生效、克隆结果不可改内部状态、异步加载失败、快速切模式、StrictMode 二次挂载、键盘操作、恢复默认和关闭全部。所有 API 输入的效果变化必须在真实 GPU 画面中观察到；正式门禁见 [08](./08-implementation-and-validation.md)。
