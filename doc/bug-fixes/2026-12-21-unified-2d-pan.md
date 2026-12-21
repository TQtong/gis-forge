# 统一工作台 2D 横拖时底图整列跳动

## 现象与环境

2026-12-21 收到用户截图和左右拖拽时闪烁、地图来回切换的反馈。默认工作台的 MapFull 应当让画面随指针连续移动。旧版 Map2D 的[日期线修复](2026-12-15-raster-world-copies.md)使用不同的瓦片渲染路径。

基线 `efd1e7e`，Windows 11，Edge 159.0.4402.72，Intel gen-12lp 原生 WebGPU，DPR 1。通过 `npm run dev` 提供的本地资源加载 MapFull，使用 Natural Earth II 地理 TMS，最高 2 级。等 32 张本地影像全部就绪，排除网络与切换数据源的影响。

## 复现

1. 设置 1640 × 800 CSS 像素视口、2D、中心 [22°, 0°]、zoom 1、pitch 和 bearing 均为 0°。
2. 鼠标从 (820, 400) 拖到 (818, 400)，再拖回。读取 WebGPU 拾取附件第 400 行的有效像素。预期整行覆盖，画面向左移动 2 px 再复位。
3. 实测覆盖区间 [245, 1268] → [371, 1394] → [245, 1268]。只有 1024 个像素有地面，左边缘反向跳 126 px。中心经度正常从 22° 增至 22.703125° 后返回。另从 (12, 400) 向右拖到 (44, 400)，反投影返回 null，中心停在 22°。

## 定位

UnifiedRaster 对同一坐标只提交一份几何。UnifiedDraw 的顶点着色器按瓦片中心选最近的世界副本，中心越过 22.5° 时整列从左端移到右端。该级地理矩阵有八列，每列宽 128 px，扣掉拖动的 2 px 刚好是 126 px。UnifiedView 同时把中心左右半个世界之外的点都当成天空。

## 修复过程

1. 对照 [MapLibre 的世界覆盖](https://github.com/maplibre/maplibre-gl-js/blob/main/src/geo/projection/covering_tiles.ts#L314-L341)、[副本与规范坐标](https://github.com/maplibre/maplibre-gl-js/blob/main/src/tile/tile_id.ts#L74-L110)和 [OpenLayers 请求坐标转换](https://github.com/openlayers/openlayers/blob/main/src/ol/source/Tile.js#L241-L274)，将显示位置和资源键分开。
2. [UnifiedView](../../src/packages/view-morph/src/unified-view.ts) 按正交视口宽和缩放计算世界跨度，允许屏内副本反投影，仍返回规范经度。南北裁到墨卡托边界。[MapFull](../../src/packages/preset-full/src/map-full.ts) 和 [UnifiedRaster](../../src/packages/scene/src/unified-raster.ts) 共用连续范围，避免两端折回同一经度时漏列。
3. [UnifiedDraw](../../src/packages/scene/src/unified-draw.ts) 求出与视口相交的整数偏移范围。在同一条 WebGPU draw 命令内实例化瓦片，复用网格和纹理，用帧参数空槽与实例序号确定各副本的偏移。世界宽度按高低位拆分，避免相机靠近日界线时丢失相对位置精度。要素共用原拾取 ID。透视和弯曲帧沿用原来的投影。

## 验证与结论

- 另在 zoom 0、中心 [179°, 0°] 放置点要素，在 x=308、820、1332 三处均拾取到同一要素一次。独立数值复核覆盖 1694 组列区间和 528 个日期线样本，后者最大偏差小于 0.000004 CSS 像素。
- 启动开发服务后打开 [二维平移回归页](../../tests/browser/unified-2d-pan.html)，路径为 `/tests/browser/unified-2d-pan.html`。基线在第 0 帧 x=0 检出地面空洞。修改后 1640 × 800 和 880 × 480 视口、zoom 0、1 和 1.25 共 15 次逐行回读均无空洞，包含左右折返和双向跨日期线。缓存始终为 24,475,085 字节。原步骤中三次覆盖均为 [0, 1639]，左侧向右拖 32 px 后中心经度从 22° 降至 10.75°。
- 在首页等待 Bing Maps Aerial，点击 2D，滚轮缩至 1.25，以 1445 × 918 CSS 像素地图视口分别向右、左、右拖动 320、640、320 px。航拍图横向连续，模式、来源和缩放均保持不变，无页面告警。Edge 的 unified-input、unified-scene、unified-terrain 页通过。
- Node 22.23.2 下 `npm test -- --maxWorkers=2` 通过 128 文件 1314 项，包含[正交反投影](../../tests/view-morph/unified-view.test.ts)和[调度与缓存](../../tests/scene/unified-raster.test.ts)。`npx tsc --noEmit`、`npm run check:deps`、`npm run build`、`npm run check:bundle` 通过。构建仍提示大于 500 kB 的分块。
- 二维整列跳动已修复并验证。相邻测试的限制独立于本次复现。Edge 的 unified-poles 页从 2.5D 变到 3D 时报告 `missing map edge at 3d,744`，基线和当前版本在曲率 0.000008324074 均可复现。Node 24.24.0 下三组 3D 影像、月球纹理和雾配置测试有 15 项失败，与[已有记录](2026-12-21-unified-terrain-coverage.md)一致。
