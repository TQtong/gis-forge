# GeoJSON 圆点图层在平面地图没有提交绘制

## 问题概述

2026-12-15，已修复图层编码，真实 WebGPU 画面未验证。2D 和 2.5D 的 GeoJSON circle 图层应绘制 Point 与 MultiPoint，已经加载的点实际在图层编码阶段消失，查询也没有结果。

## 复现环境与前置条件

修复前提交 `f70c4f4`，Windows 11，在仓库根目录使用 `npx tsx -e` 调用 L4 图层。使用内嵌 GeoJSON，无网络和缓存依赖。2D 视口 1200 × 800 CSS 像素，设备比例 1，中心 [116.3974, 39.9093] 度，zoom 10，pitch 与 bearing 均为 0，无 DEM。此复现只检查编码器调用，未连接浏览器或 GPU。

## 复现步骤与证据

1. 从 `src/packages/layer-geojson/src/GeoJSONLayer.ts` 导入 `createGeoJSONLayer`，设置 `globalThis.__DEV__=true`。
2. 创建 id 为 places、renderType 为 circle 的图层，data 为单个 Feature，Point 坐标等于地图中心，properties 为空对象。
3. 使用 canvasSize 为 [1200, 800] 的上下文调用 onAdd，以上述相机调用 onUpdate 和 encode，传入记录 draw 调用次数的编码器，在 [600, 400] 处查询。
4. 实测日志为 `encode stub: 1 features, 0 clusters, renderType=circle` 和 `{ draws: 0, visible: 1, hit: [] }`。预期在提供完整资源服务后至少绘制一次，中心命中一个要素。

## 定位过程与根因

内存数据已进入 rawFeatures，visibleFeatureCount 为 1，排除了网络加载失败。onAdd 只保存上下文，encode 只输出开发日志，未生成管线、缓冲区或绘制调用，图层屏幕查询固定返回空数组。该问题在独立图层即可触发。

## 修复过程

1. 在 [GeoJSONLayer.ts](../../src/packages/layer-geojson/src/GeoJSONLayer.ts) 接入源 ID、过滤、图层的装载与释放。复用源管理器的 Worker 三元组索引，直接创建的内嵌点也可进入同一绘制批次。缺失几何不会在 [0, 0] 生成虚假点。
2. 在 [circle-pipeline.ts](../../src/packages/layer-geojson/src/circle-pipeline.ts) 注册投影、四边形、圆形距离场样式模块，通过 ShaderAssembler 和 PipelineCache 异步编译。每个点生成两个三角形，按画布 CSS 像素扩张，利用片元导数抗锯齿，并按预乘 alpha 混合。圆点按图层顺序覆盖，不写深度，保留有限反向深度齐次裁剪。
3. 在 [circle-renderer.ts](../../src/packages/layer-geojson/src/circle-renderer.ts) 将零级墨卡托坐标拆成高低位，在着色器内先减中心再乘缩放。按视锥宽度补足世界副本，2.5D 使用实际 VP 及高程。L1 租借帧及实例缓冲，平移时只更新帧参数，样式、数据、依赖缩放的表达式或高程变动时才上传新实例。卸载与异步初始化竞态通过资源所属实例的生命周期隔离。
4. [circle-style.ts](../../src/packages/layer-geojson/src/circle-style.ts) 共用源、渲染和查询过滤语义。屏幕命中读取已编码帧的矩阵、位置、独立透明度和描边宽度，按绘制次序倒序去重。MultiPoint 事件保留命中的实际点，深度由该位置的 clip.z / clip.w 计算。该路径不读取 GPU 深度缓冲。
5. 初始编译或绑定失败时，whenReady 拒绝并通知地图。编码或上传失败时清空本帧命中，下一次编码重新尝试。卸载调用 L1 归还图层持有的句柄，不销毁宿主共享缓存。

## 修复验证与回归

2026-12-15 在 Windows 11 仓库根目录执行以下回归命令。

```powershell
npm test -- tests/layer-geojson/circle-render.test.ts tests/camera/terrain-camera.test.ts tests/gpu/pipeline-cache-lifecycle.test.ts --maxWorkers=1 --no-isolate
npx tsc --noEmit --pretty false
npm run check:deps
git diff --check -- src/packages/layer-geojson/src
```

3 个测试文件共 42 项通过，类型检查、分层检查及已跟踪差异检查通过。[圆点专项](../../tests/layer-geojson/circle-render.test.ts) 覆盖其中 11 项。测试使用项目的着色器拼装器、管线缓存和倾斜相机，在 WebGPU 设备边界记录原生调用。

- 以原中心、zoom 和 CSS 尺寸重测，并将 DPR 设为 2。单点从无绘制变为一次 `draw(6, 1)`，在 [600, 400] 命中 1 个要素，默认半径外的 [606, 400] 不命中。
- MultiPoint 的第二个子点 [116.4474, 39.9093] 在 [675, 401] 被选中，事件保留输入屏幕位置，2D 深度为 0.5。半径 8、描边 4 的空心圆在中心不命中，距中心 10 像素命中，13 像素不命中。
- zoom 0 可查询左右两个额外世界，zoom 22 在 ±180° 两侧以世界像素差命中。zoom 13、pitch 1 弧度、bearing 0.8 弧度的透视相机使用测试高程 400 米再降至 0 米，命中随投影变化，后续清空相机矩阵不影响已编码帧。
- 编译拒绝、帧缓冲申请失败、绑定失败、上传失败及重试、提前卸载、重复卸载、源替换和空数据均有回归断言。

## 结论与后续状态

独立图层编码和对应命中回归通过。该环境的 Node 未提供 `navigator.gpu`，本次独立验证未连接浏览器，驱动实际编译 WGSL、像素输出、真实点击和大数据帧耗时均未验证。地图工厂、数据源加载和事件的集成验证由预设接入任务负责。对应提交可通过本文件 Git 历史追溯。
