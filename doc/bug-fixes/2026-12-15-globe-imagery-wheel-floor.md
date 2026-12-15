# 低层级影像导致低空滚轮放大时相机升高

## 问题概述

2026-12-15，项目现状分析第 4 节反馈 3D 下切换影像精度会改变最近可视高度。相机处于允许下限时，向前滚轮应维持位置，向后滚轮仍应可用。

## 复现环境与前置条件

报告基线 `5b74ac1`，投影遮挡修复 `a146f81` 后继续复测。Windows，视口 1280 × 720 CSS 像素，DPR 1。使用北京 [116.3974°, 39.9093°]，初始高度 100 米，pitch −90°，bearing 和 roll 均为 0°，最近允许高度 100 米。

## 复现步骤与证据

1. 启动 `npm run dev`，进入 `/tests/browser/globe-depth.html`，等待地球初始化完成。本地 NaturalEarthII 采用 Geographic 方案，TMS 翻转 Y，最高影像层级 2。
2. 通过 `globe.setCameraPosition({lon:116.3974,lat:39.9093,alt:100,bearing:0,pitch:-90,roll:0})` 设置相机。等待一帧后记录 `globe.camera.effectiveMinAltitude`。
3. 在视口中心 [640, 360] 输入一次 deltaY 为 −120 的滚轮事件，读取 `globe.getCameraPosition().alt`。原始反馈中有效下限为 720.39 米，滚轮后高度升至约 721.39 米。

修复前在 Vitest 中串联 Camera3D、影像层级上限、`coveringTilesGlobe`、`computeMinSafeAltitudeFromTiles` 和真实滚轮处理器，复现最高影像层级 0、2、17 时的高度分别为 2882.447703 米、721.389048 米、100 米，3 项中 2 项失败。纯 Node 探针不能直接加载 Vite 的 WGSL 资源，故改用仓库的 Vitest 执行生产模块。

## 定位过程与根因

[预设](../../src/packages/preset-3d/src/globe-3d.ts) 在算可见网格前按影像最高层级截断 zoom。随后把最细可见网格的弦高乘以 1.5，逐帧覆写相机地表净空。弦高是曲面向内的几何逼近误差，不能推导相机最低海拔。当已处于这个动态下限以下，[滚轮](../../src/packages/preset-3d/src/globe-interaction.ts) 的步长经额外 1 米退让变成负值，造成反向移动。另有 Camera3D 内部初始 10 米约束使显式小于 10 米的配置不生效。

## 修复过程

1. 直接按实际相机计算几何网格，移除重复影像层级字段和地表净空回写。默认净空增量设为零，保留 `minimumZoomDistance` 与显式净空的共同约束。
2. [几何层](../../src/packages/globe/src/globe-tile-mesh.ts) 的 `writeGlobeImageryRegion` 解析显示网格对应的原生影像坐标和子区域。绘制时只请求源允许的原生层级，未就绪则继续向上查找已加载纹理。即使多级回退也直接从几何坐标计算 UV，TMS 仅在构建 URL 时翻转。共用祖先的网格复用原生缓存条目，每个网格仍使用自己的 Uniform。
3. 滚轮放大先检查剩余净空，已达下限时跳过整个姿态恢复过程。步长只消耗可用净空，去除负步长和 1 米停滞区。保留偏心锚点跟踪与反向缩小，过滤非法滚动和视口参数。

## 修复验证与回归

- `npm test -- tests/preset-3d/globe-imagery-zoom.test.ts tests/preset-3d/globe-projection.test.ts tests/camera/globe-geometry.test.ts tests/camera/camera-3d.test.ts tests/camera/camera-anchor.test.ts tests/camera/globe-depth.test.ts` 通过 72 项。三种影像上限下相机均保持 100 米，反向滚轮可拉远。层级 2 解析到唯一的 `/2/6/2.jpg`，另覆盖低于 10 米的配置、更新下限后的旧姿态、40 次连续倾斜偏心缩放、高层级坐标及多级祖先 UV。
- `npx tsc --noEmit`、`npm run check:deps` 通过，依赖检查扫描 365 个文件，无违规。
- [浏览器交互回归](../../tests/browser/verify-globe-interaction.cjs) 新增 100 米滚轮、最大影像级别、实际几何细分和深度读回检查。Chrome 扩展未连接，真实 WebGPU 画面和交互未验证。

## 结论与后续状态

低层级影像引起的反向缩放已通过 CPU 回归。原始影像的像素分辨率仍由数据源决定，几何细分不会补出高分辨率内容。真实设备验收未验证。
