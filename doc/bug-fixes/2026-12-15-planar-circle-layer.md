# 已添加的 GeoJSON 圆点没有图层实例或要素交互

## 复现

2026-12-15，分析报告第二节和第三节，基线 a002152，Windows、Node 22、Vitest。地图使用 Map2D 或 Map25D，网络与硬件边界由测试独立控制。

1. 将真实坐标点作为 GeoJSON 源注册，添加引用该源的 circle 图层，等待地图就绪并绘制。
2. 用 getLayer 和 scene.layers 分别检查图层配置和渲染实例，在屏幕坐标进行点选、框选、点击。
3. 预期圆点出现在底图上，实际只有配置，真实图层缺失，queryRenderedFeatures 恒为空，指定图层的 click 事件无法触发。

## 根因与处理

Map2D 的图层工厂没有 circle 分支，场景查询没有读取图层的绘制状态，事件也没有按图层分发。2.5D 继承了这条路径。修复后两个预设共用同一份 Worker 解析结果，用 L1 资源、L2 组装器和管线建立图层。初始化等待有效图层的异步准备，加载失败归还资源。2.5D 注入实际地形取样。

屏幕点和框按绘制逆序查询，点击命中 MultiPoint 中的实际子点。查询使用圆点渲染器的屏幕几何命中，没有进行深度缓冲读回。源的生命周期延续到最后一个引用被移除。派发监听时保留本次快照，避免 once 回调中重新注册导致单击重复执行。

## 回归与状态

- 中心 [116.3974°, 39.9093°]，zoom 10，1200×800 CSS 像素，DPR 2，2D 俯仰和旋转为 0°，2.5D 分别为 45° 和 30°。测试入口为 tests/layer-geojson/planar-integration.test.ts。运行 npm test -- tests/layer-geojson/planar-integration.test.ts tests/layer-geojson/move-layer-atomicity.test.ts，共 28 项通过。
- 接入后首测发现深度格式来源错误，改为读取 DepthManager.config.depthFormat。新增边界测试曾有 6 项失败，覆盖引用中源移除、共享源回收和一次性事件重订阅，修复后全部通过。另覆盖就绪前移除、首次管线失败、动态失败重试和同名重建。
- 以 ad9a199 加本改动独立验证，npx tsc --noEmit、npm run check:deps（374 个文件）、npm run build 通过，npm test -- --maxWorkers=3 共 91 个文件 872 项通过。
- 测试使用受控 GPU 端口和真实地图帧调用。Chrome 扩展未连接（Browser is not available: chrome），真实 WebGPU 绘制和浏览器操作未验证。可用 npm run dev 启动应用，在 Chrome 加载同一组点后验证实际像素、点击及资源释放。
