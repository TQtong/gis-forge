# 2.5D 地形光照只更新地图属性

## 问题概述

2026-12-15，已修复参数传递与地形管线，真实设备画面未验证。Map25D.setLight 应使已有和后续新增的影像地形表面使用同一光照。修复前 getLight 已反映新值，统一地表继续使用源提供的方向和默认白光，超过 1 的强度也被接受。

## 复现环境与前置条件

Windows 11，提交 `ad9a199`，在仓库根目录使用 Vitest。2.5D 视口为 1200 × 800 CSS 像素，像素比例 1，中心 [116.3974, 39.9093] 度，zoom 10，pitch 45°，bearing 0°。使用真实 Map25D 与 RasterTileLayer，模拟 DOM 与设备启动，直接登记无网络请求的 imagery 图层。此步针对参数传递，未加载网络影像或 DEM。

## 复现步骤与证据

1. 执行 `npm test -- tests/camera/terrain-global-light.test.ts --maxWorkers=1 --no-isolate`，等待 map.ready()。
2. 在影像层登记后调用 `map.setLight({ anchor: 'map', color: '#f00', intensity: 0.8, position: [1.15, 90, 90] })`。getLight 读回红色，但地表同步计数为 0。断言报告 `expected "setTerrainSource" to be called once, but got 0 times`。
3. 在新地图调用 `map.setLight({ intensity: 1.5 })`，预期拒绝并保留旧状态，实际没有抛错。首次运行 2 项失败。

## 定位过程与根因

Map25D 只合并参数并请求重绘，未把光照同步到影像地表。RasterTerrainSurface.encode 写入的只有 source.lightDirection 和 source.hillshade，片元阶段使用单一标量调制影像，不具备颜色输入。强度只检查了下界，光照位置也未按 L0 LightSpec 完整校验。

## 修复过程

1. 在 [terrain-light.ts](../../src/packages/layer-tile-raster/src/terrain-light.ts) 按 L0 LightSpec 校验锚点、颜色、强度与极坐标范围。支持 CSS 命名色、十六进制、rgb(a) 和 hsl(a)，透明度与强度相乘。方向光只取单位向量，径向距离须至少为 1，单位化后不产生点光源的距离衰减。
2. [Map25D](../../src/packages/preset-25d/src/map-25d.ts) 在挂载前处理对象形式的 style.light，setLight 合并部分配置并在验证后分发给已有及后续加入的影像层。空补丁不改变原有山影，非法输入不覆盖上次有效快照。
3. [统一地表](../../src/packages/layer-tile-raster/src/raster-terrain-surface.ts) 的世界轴为东、南、上，方位角从北顺时针计算。地图锚定保持世界方向，视口锚定叠加本帧相机 bearing。每瓦片沿用原先的 64 字节动态 Uniform，将颜色和强度存入同一 L1 缓冲的对齐尾段。仅在光照配置变化时写入尾段，上传失败保留上一次提交标记。
4. [地表着色器](../../src/packages/layer-tile-raster/src/terrain-pipeline.ts) 拆为投影、几何、样式模块。未配置全局光照时沿用数据源方向与相对山影，显式光照按强度混合原始影像和带颜色的 Lambert 漫反射，强度为 0 时只保留环境光。不改变地形采样、层级、裙边、纹理透明度或反向深度契约。
5. [影像层](../../src/packages/layer-tile-raster/src/RasterTileLayer.ts) 在设备和地表配置齐备时预热管线，whenReady 将编译失败传给地图。优先使用共享拼装器和缓存，独立调用使用 [L3 私有服务](../../src/packages/runtime/src/render-resources.ts)。原生 WebGPU 使用异步编译，缺少异步设备方法的同步宿主使用同一缓存的同步入口。卸载时清理本实例的资源，编译竞态不得复活已卸载地表或清理其他实例借用的缓存。

## 修复验证与回归

2026-12-15，Windows 11，执行以下命令。6 个测试文件共 67 项通过，其中 [全局光照专项](../../tests/camera/terrain-global-light.test.ts) 9 项，类型及分层检查通过。

```powershell
npm test -- tests/camera/terrain-global-light.test.ts tests/camera/terrain-mesh-budget.test.ts tests/camera/terrain-world-copies.test.ts tests/camera/terrain-stability.test.ts tests/camera/raster-world-copies.test.ts tests/layer-geojson/planar-integration.test.ts --maxWorkers=1 --no-isolate
npx tsc --noEmit --pretty false
npm run check:deps
git diff --check -- src/packages/preset-25d/src/map-25d.ts src/packages/layer-tile-raster/src src/packages/runtime/src/render-resources.ts src/packages/runtime/src/index.ts
```

- 原两项失败回归均通过。setLight 更新地表一次，强度 1.5 被拒绝，旧配置保持不变。非法初始光照未触发画布挂载或设备请求。
- 同尺寸的独立地表用中心 [0, 0]、zoom 10、pitch 45° 和合成斜坡高程采样，捕获真实 L1 上传参数。视口锚定下相机转动 90° 后光线由北转至东，地图锚定保持向北。强度 0.8 和颜色 alpha 0.5 产生 0.4 的有效强度。该过程中管线只编译一次，几何采样次数与缓冲分配次数未增加。
- 共享缓存的两个地表并发初始化只产生一次编译。先卸载一层仍可完成另一层的绘制。释放资源作用域后计量为 0 字节。拒绝编译、卸载先于编译、颜色写入失败并重试均有断言。

## 结论与后续状态

已验证参数传递、模块拼装、设备边界的绘制命令与释放行为。当前 Node 环境无原生 WebGPU，独立验证未连接浏览器，驱动编译、真实 DEM 画面、旋转时视觉效果和设备帧耗时未验证。对象式初始光照与运行时 setLight 已接入，URL 样式加载不在本次图层修复范围。提交信息可由本文件 Git 历史追溯。

## 集成复验

以 02c8868 和本次光照相关文件独立验证。npx tsc --noEmit、npm run check:deps（376 个文件）、npm run build 均通过。npm test -- --maxWorkers=3 共 93 个文件 887 项全部通过。Chrome 扩展未连接（Browser is not available: chrome），真实 WebGPU 绘制和浏览器操作未验证。
