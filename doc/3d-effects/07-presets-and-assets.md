# 07 — 场景预设、质量档位与资产

[返回总目录](./README.md) · [前一篇：接口与面板](./06-api-and-controls.md) · [下一篇：实施与验收](./08-implementation-and-validation.md)

> 设计基线：2026-09-14
>
> 实施状态：部分实现（默认入口、六预设、固定时钟、确定性解析地表/建筑示例、云天气/体噪声/轨道覆盖资产、云半分辨率颜色历史和 Hald CLUT 加载已接入；完整 DEM 地表与云透射/距离重投影历史待实现）
>
> 对应阶段：S3 提供几何与所需资产，S5 接入全部预设

## 1. 目标、范围与已锁定决策

提供开箱即用且可重复验证的三维画面，并给所有效果确定的默认值、质量预算与资产来源。本篇是应用默认值、档位和场景预设的唯一来源，字段及输入单位以 [06](./06-api-and-controls.md) 为准。

默认模式为三维，默认预设为“多云”，展开“三维特效”面板，使用 medium 画质。各预设有固定 UTC 时间和噪声种子，初次进入时钟暂停，便于重现。相机控制和日照仍可以交互修改，不用随机时间导致每次打开画面不同。

## 2. 当前实现与需要修正的问题

[App](../../src/App.tsx) 默认打开 3D，Globe 从北京上空约 2000 万米显示地球，时钟固定为 `2026-06-21T04:00:00Z` 且暂停，多云预设和中文特效面板默认可见。底图已有 [Natural Earth 本地资源](../../public/NaturalEarthII/tilemapresource.xml)，可以作为无需外部凭据的演示基础。

当前内置 `globe-demo.ts` 提供固定解析高程、ENU/RTC 变换和真实 GPU 顶点/外向法线/深度的 17×17 起伏地表及四栋建筑，可用于接触阴影和雾效验收。它不是 DEM 驱动的 TerrainLayer，也不开放参考库模型加载或外部地图 API key 依赖。

## 3. 实现方案、接口与数据流

### 3.1 基础效果默认值

以下为 `GlobeEffectsOptions` 的基础默认配置；预设仅覆盖明确列出的字段。没有显式 `effects` 的引擎用户获得这套效果基础值，时间与相机仍由既有构造/API 控制；应用再应用默认多云预设。

完整默认值已由 [L4 默认值工厂](../../src/packages/scene/src/globe-effects-state.ts) 统一提供并验证。生产 Globe 与面板直接消费这份状态；运行时 identity 3D LUT 由光学 pass 创建，不代表自定义 Hald 资产已经交付。

| 分组 | 默认值 |
| --- | --- |
| 总配置 | `enabled=true`，`quality='medium'` |
| atmosphere | `enabled=true`，`densityScale=1`，`aerialPerspective=true` |
| sky | `enabled=true`，`sun=true`，`moon=true`，`stars=true` |
| clouds | `enabled=true`，`coverage=0.4`，`windDirection=π/2`，`windSpeed=10`，`lightShafts=false`；layers 见下表 |
| fog | `enabled=false`，`density=0.00002` |
| shadows | `enabled=true`，`objects=true`，`clouds=true`，`contact=true` |
| postprocessing.taa | true |
| postprocessing.bloom | `enabled=true`，`strength=0.15`，`threshold=1`，`radius=0.5` |
| postprocessing.lensFlare | `enabled=true`，`ghosts=true`，`halo=true`，`glare=true`，`strength=0.15` |
| 曝光 / 色调映射 | `exposureEV=0`，`toneMapping='aces'` |
| postprocessing.colorGrading | `enabled=false`，`lutUrl=null`，`strength=1` |
| postprocessing.dithering | true |
| postprocessing.filter | `mode='none'`，`radius=4`，`threshold=1` |
| debug | `view='none'`，`depthMode='linear'`，`shadowSource='objects'`，`cascadeIndex=0`，`lutTexture='transmittance'`，`lutSlice=0.5` |

默认云层的高度/厚度单位为米，密度缩放是相对于云算法内基础密度的无量纲倍率：

| id | channel | altitude | height | densityScale | coverageScale | shapeAmount | shapeDetailAmount | weatherExponent | shapeAlteringBias | coverageFilterWidth | densityProfile |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| low | r | 750 | 650 | 0.2 | 1 | 1 | 1 | 1 | 0.35 | 0.6 | `{0, 0, 0.75, 0.25}` |
| middle | g | 1000 | 1200 | 0.2 | 1 | 1 | 1 | 1 | 0.35 | 0.6 | `{0, 0, 0.75, 0.25}` |
| high | b | 7500 | 500 | 0.003 | 1 | 0.4 | 0 | 1 | 0.35 | 0.5 | `{0, 0, 0.75, 0.25}` |

这组配置定义应用外观，不声称等同于参考库所有默认材质常数；散射模型与物理常数由 [03](./03-atmosphere-and-celestial.md) 和 [04](./04-clouds-and-shadows.md) 管理。修改默认值必须更新对应截图基线。

### 3.2 三档质量

| 预算项 | low | medium | high |
| --- | ---: | ---: | ---: |
| 云目标边长比例 | 0.25 | 0.5 | 1 |
| 云主射线最大步数 | 48 | 96 | 192 |
| 云到光源最大采样数 | 4 | 8 | 16 |
| 云影最大步数 | 16 | 32 | 64 |
| 空气透视/光束最大步数 | 8 | 16 | 32 |
| 物体/云影级联数 | 2 | 3 | 4 |
| 物体阴影单级边长 | 512 | 1024 | 2048 |
| 云影单级边长 | 256 | 512 | 1024 |
| TAA Halton 周期 | 8 | 8 | 8 |

最大步数是上限，仍应使用空间跳跃与透射提前终止；采样预算变化不得改变世界尺度或云层高度。低档同样可以开启所有已实现效果，不用质量档位隐式删除用户开启的功能。默认关闭的光束可由用户或日落预设开启。

物理 LUT 与静态噪声不随档位反复加载；如果某档确需不同精度资源，必须显式登记成本和失效依赖。改变尺寸、采样模式或级联时重建必要资源、清空相关历史，保留用户的艺术参数。

按仓库要求注册 PerformanceManager 的超预算降级和恢复。自动降级先遵循已有策略调节实际渲染，不改变 `quality` 请求值；`effectiveQuality` 和 `disabledByBudget` 显示实际状态。性能目标参考既有 60 FPS、GPU 12 ms、JS 4 ms 预算，必须以真实设备报告为准，不能只用 CPU 编码耗时断言 GPU 达标。

S1 已接通真实预算门与输出缩放；具体规则及验证由 [02](./02-rendering-pipeline.md) 维护。当前 EP5 未声明采样档位时报告 effectiveQuality=null，Surface 缩放以 renderScale 单独表达，不能将输出缩放冒充上表尚未实现的云采样档位。

### 3.3 六个场景预设

预设是应用级协调操作：一次设置效果更新、时间、相机及示例开关，使用现有相机 API 和 `setDemoScene()`，不增加第二套引擎时钟。所有预设应用时先恢复基础配置，再应用下表覆盖，避免上一预设残留参数。

表中中心为经纬度、海拔为米、bearing/pitch 为面板显示的度值。现有 Globe facade 以度接收的入口保持其契约，在进入内部相机前转换为弧度；内部新增数学与帧接口统一弧度。`pitch=-90°` 是当前三维相机的正俯视语义，不沿用其他模式的 pitch 定义。

| id / 中文名称 | 中心；海拔；bearing / pitch | UTC 时间 | 对基础配置的覆盖 | 示例 |
| --- | --- | --- | --- | --- |
| space / 太空地球 | `[116.3974,39.9093]`；20000000；`0 / -90` | `2026-06-21T04:00:00Z` | clouds.coverage=0.25 | 关闭 |
| clear / 晴空 | `[116.3974,39.9093]`；8000；`0 / -10` | `2026-06-21T04:00:00Z` | clouds.enabled=false | 关闭 |
| cloudy / 多云 | `[116.3974,39.9093]`；20000000；`0 / -90` | `2026-06-21T04:00:00Z` | 使用基础配置 | 关闭 |
| sunset / 日落 | `[116.3974,39.9093]`；8000；`300 / -5` | `2026-06-21T11:35:00Z` | clouds.coverage=0.3，clouds.lightShafts=true | 关闭 |
| night / 夜景 | `[116.3974,39.9093]`；8000；`0 / -5` | `2026-06-21T16:00:00Z` | clouds.coverage=0.15，postprocessing.exposureEV=1 | 关闭 |
| building-shadow / 建筑阴影 | `[116.3974,39.9093]`；1500；`30 / -30` | `2026-06-21T08:00:00Z` | clouds.coverage=0.2，clouds.lightShafts=true，fog.enabled=true | 开启 |

所有预设共用固定种子 `20260914`、clockMultiplier=0、初始 medium 档位；用户选定其他档位后切预设保留其请求档位，只有“恢复默认”回到 medium。月球和太阳必须服从真实方位及地球遮挡，夜景不强制在相机前方插入月球。

初次启动使用默认相机立即定位；用户切预设使用现有 flyTo 动画，动画开始及结束按时域规则管理历史。自动截图直接定位并固定帧序列，避免相机动画造成不可重复结果。

### 3.4 内置地表与建筑

使用北京锚点 `[116.3974,39.9093,0]` 建立 ENU 坐标。效果验收示例使用固定解析高程覆盖 14 km × 14 km、17 × 17 顶点（不声明 DEM 数据加载能力），提供可重复的 0—约 240 米起伏和解析法线。四栋确定性建筑以米为单位布置在地表锚点高度上，作为真实深度与接触阴影 caster；完整 DEM、5×5 建筑阵列、边缘裙边和 LOD/morphing 仍由 TerrainLayer 负责。

几何生成与法线计算在 WorkerPool 中完成，CPU 用 Float64 转换 ENU 到 ECEF，上传时采用现有 Split-Double/RTC 路径。建筑使用简单实体表面材质，正确背面剔除；地表和建筑均写入主 G-buffer、运动向量和阴影通道。无透明玻璃或模型导入扩展。

`setDemoScene(false)` 从场景移除示例并释放引用；可缓存已生成 CPU 数据，但不能泄漏 GPU 资源。示例启用不会让 `addEntity()` 或 terrain 选项自动变成支持状态。

### 3.5 资产与来源

项目资产统一放入 `public/3d-effects/`，实际运行只使用项目相对 URL，不引用本机 `D:\my\explore` 路径或远程 CDN。优先复用已有本地 Natural Earth 底图。该目录当前已包含共享天体算法的 [ERFA 许可证](../../public/3d-effects/licenses/ERFA.txt)、天体渲染参考的 [MIT 许可证](../../public/3d-effects/licenses/three-geospatial-MIT.txt)、NASA 月面颜色、真实星表、云天气/噪声/轨道覆盖资产和 [已交付来源清单](../../public/3d-effects/ATTRIBUTION.md)。[资产清单](../../public/3d-effects/manifest.json) 记录已交付文件，星表的官方源存档与离线构建说明在 [scripts/data](../../scripts/data/README.md)；自定义 CLUT 资产仍按需加载。

本地 `NaturalEarthII/tilemapresource.xml` 声明地理 TMS、南端原点，配置 `scheme: 'geographic'` 与 `tmsFlipY: true`。内部网格仍按北至南编号，仅请求 URL 翻转行号；无需翻转图像像素。实现和真实请求验证见 [影像行号修复](../bug-fixes/2026-09-14-globe-imagery-tms.md)。

| 资产 | 本地参考入口 | 用途与要求 |
| --- | --- | --- |
| 星表 | 参考 `packages/atmosphere/assets/stars.bin` 的用途；实际从官方 CDS/VizieR V/50 数据重建 | 已交付 GFSC v1，9096 颗恒星；修正参考生成脚本的南天符号与颜色索引偏差。运行时校验完整哈希，GPU 直接读取顶点布局；[专项证据](./validation/s2-stars.md) |
| 云天气/噪声 | `packages/clouds/assets/local_weather.png`、`shape.bin`、`shape_detail.bin`、`turbulence.png`；轨道覆盖 `storybook-webgpu/assets/blue_marble/clouds.webp` | 已复制或降采样到 `public/3d-effects/clouds/` 并记录 manifest；近地体积云使用 weather/shape/detail/turbulence，轨道距离 LOD 使用 2048×1024 Blue Marble coverage 作为同一体积层积分的低频天气输入 |
| 月球纹理 | `storybook-webgpu/assets/moon/color.webp` | 使用参考 assets README 中的 NASA 来源及署名说明 |
| 大气 LUT | 由本项目 GPU 按参数生成 | 六表生成与替换已接入；[算法许可](../../public/3d-effects/licenses/atmosphere-BSD.txt) 和 [专项](./validation/s2-physical-atmosphere.md) 记录来源；不依赖在线下载的固定物理参数 LUT |
| 颜色查找表 | 本项目生成 identity Hald CLUT | 默认关闭调色；验证允许加载的本地 Hald 图像 |
| 示例几何 | 本项目确定性生成 | 不使用参考示例的外部模型或地图凭据 |

在项目资产目录维护资产清单和 `ATTRIBUTION.md`，记录文件、原始来源、许可证/使用说明、修改情况、尺寸/格式、字节数及校验值；移植算法记录参考仓库 commit 和源文件。参考仓库 MIT 声明不能自动覆盖所有示例资产，逐项依据其素材说明记录。复制前确认不是 Git LFS 指针；缺少真实文件时作为缺失依赖明确报告，不用占位文件冒充纹理。

## 4. 边界处理与资源生命周期

- 资产请求按需加载、缓存原始数据，取消和设备重建以版本区分；缺失纹理只影响相关效果并在 UI 报错。
- 参考目录不成为运行时依赖，生产构建与离线演示不要求用户机器存在相同路径。
- 自定义 CLUT 路径失败保留有效旧状态并报告；相机/日期预设没有外部服务依赖。
- 示例几何先完成计算与上传再报告启用成功，快速关闭时取消未完成结果，不留下隐藏 caster。
- 低档、小视口和高 DPR 下限制资源尺寸，检查设备最大纹理维度及预算；降级结果由状态接口反映。
- 所有预设都是演示配置；不把天气覆盖当成真实气象数据，也不把程序地表当成真实地形高程。

## 5. 实施清单与验收标准

- [ ] 待实现：单一默认配置、三档质量表和预设注册表。
- [x] 已完成：默认三维启动、多云固定时间、暂停时钟与面板展开。
- [x] 已完成：确定性 17×17 解析地表、四建筑、ENU/RTC、外向法线、真实深度、示例 CSM caster 和接触阴影已接入；DEM/5×5 TerrainLayer、通用 caster 和完整移除仍待实现。
- [x] 已完成：天体本地资产、云天气/噪声/轨道覆盖资产、manifest、许可证、署名清单和 Hald CLUT 数据解码/校验已接入。
- [x] 已完成：六预设、质量切换、默认恢复和确定性示例开关；完整离线资产截图矩阵待 S6。

验收要求：相同种子和时间产生相同几何/天气；切预设不残留上一场景参数；恢复默认与首次启动一致；禁用示例后主画面及阴影均不再包含它；浏览器不请求参考仓库磁盘路径、远程地图 key 或无关模型。性能报告和截图归入 [08](./08-implementation-and-validation.md)。
