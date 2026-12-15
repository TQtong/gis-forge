# 主页三维底图局限在全球低分辨率影像

## 问题概述

2026-12-15，项目现状分析第 4 节的近景影像问题。主页默认 Globe3D 使用 Natural Earth II，城市尺度放大后仍只有全球底图。预期在线时能显示街道级地图，服务失效或关闭时保留本地全球影像。应用切换不应影响地球姿态和特效设置。

## 复现环境与前置条件

Windows、Node.js 22、基线 `e0cd5e7`。主页入口为 `npm run dev` 后的 `/`。初始视角为北京 [116.3974°, 39.9093°] 上空 20,000,000 米，pitch −90°、bearing 0。复现场景使用 1280 × 720 CSS 像素、DPR 1。无需请求外部服务即可核查原生影像层级。

## 复现步骤与证据

1. 核对 `src/App.tsx` 的 3D 初始化和 `public/NaturalEarthII/tilemapresource.xml`。本地 Geographic 瓦片为 EPSG:4326、TMS 行号、256 像素，只有 0、1、2 级。最高级别每像素跨越 0.17578125°。
2. 通过 Camera3D 将相机降至 100 米，使用 `computeGlobeCamera`、`coveringTilesGlobe` 和 `writeGlobeImageryRegion` 解析实际坐标。基线的 18 个网格全部指向同一个 2/6/1，TMS URL 为 `/NaturalEarthII/2/6/2.jpg`。同样视角用 2D、2.5D 既有的 WebMercator z19 配置计算，24 个网格可解析到 8 个独立 z19 坐标。

## 定位过程与根因

`Globe3D` 的屏幕误差选择与[原生影像回退](2026-12-15-globe-cold-ancestor.md)已经可用。问题发生在主页选源。即使网格达到 z19，单独配置 z2 的 Natural Earth II 仍然只能采样同一张祖先纹理。仅调高该源的 `maximumLevel` 会请求不存在的文件。

## 修复过程

1. `src/App.tsx` 沿用已有启动处理，在本轮 `ready()` 完成后才调用 `connectGlobeImagery`。加载中离开时不会注册网络监听。三种模式共用原有 OpenStreetMap XYZ 地址和 z19 上限，在地图区域显示当前来源署名及版权链接。
2. `src/globe-imagery.ts` 先注册本地 Geographic/TMS z2 图层，在线时再叠放 WebMercator 图层。当前引擎显示最后注册的图层。掉线或当前图源当前代次连续三次加载尝试失败，就移除上层恢复本地图源。任一当前代次成功均重置计数。恢复联网自动重试，联网但服务失败时也可手动重试。
3. 新尝试使用独立图层 ID，结合[影像事件和取消](2026-12-15-globe-imagery-source-events.md)区分历史请求。退出时解除浏览器和引擎事件，过期重试按钮失效，原有引擎销毁流程释放资源。切换不重建相机或特效面板。
4. 支持 Vite 构建时环境配置。未设置 `VITE_GLOBE_IMAGERY_URL` 时使用原在线底图，空字符串或 `off` 仅保留本地底图。自有地址可使用 `/tiles/{z}/{x}/{y}.webp`，需符合 WebMercator 矩阵。`VITE_GLOBE_IMAGERY_MAX_ZOOM` 接受 0～24 的整数，默认为 19，内置 OSM 地址最高 19。`VITE_GLOBE_IMAGERY_ATTRIBUTION` 提供自有来源署名，缺省显示主机名。无效模板或层级会保留本地源并在页面说明。以上配置对浏览器公开，不应填写私有凭据。

## 修复验证与回归

- `npm test -- tests/preset-3d/app-imagery.test.ts tests/preset-3d/globe-cold-imagery.test.ts tests/camera/globe-lod.test.ts tests/camera/planar-bootstrap.test.ts` 通过 4 文件的 62 项测试。`npx tsc --noEmit`、`npm run check:deps` 和 `git diff --check` 通过。
- 首页用例通过真实影像图层栈、相机和网格选择复算原视角，得到 8 个独立的 z19 URL。切至离线时正常解析本地 `2/6/2.jpg`。测试只核对 URL 和状态，未请求外部服务。
- 覆盖离线启动、重复联网、手动重试、连续失败、成功重置、过期图层和代次、重复解绑、安装中断、子路径部署、禁用与无效配置。

## 结论与后续状态

默认近景影像选源和自动回退已通过本地回归。在线层是街道地图，实际细节取决于可用服务。离线回退要求应用自身的 Natural Earth II 文件仍可访问，未新增全站离线缓存。Chrome 扩展未连接，真实 WebGPU 画面、署名布局、跨域响应和在线服务可用性未验证。
