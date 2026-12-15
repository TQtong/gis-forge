# 初始化中后加的图层没有阻止地图提前就绪

## 复现与影响

2026-12-15，Windows、Node 22、基线 02c8868，Map2D 和继承相同启动流程的 Map25D。使用 tests/layer-geojson/planar-integration.test.ts 的受控 GPU 设备、延时 Worker、中心 [116.3974°, 39.9093°]，zoom 10，CSS 1200 × 800，DPR 2，2D 为零俯仰零旋转，2.5D 俯仰 45°、旋转 30°。

1. 注册初始 GeoJSON 源。在 sourcedata 回调中 await map.whenSourceReady('data') 后添加该源的 circle 图层。
2. 让数据返回并保持异步管线编译挂起，观察 load、ready 和图层加载标志。
3. 预期地图应等待该层，失败要传播。实际日志先出现编译开始、图层添加，随后 layer.isLoaded 为 false 时触发 load、ready，最后才是管线编译完成。

## 根因与修复

原流程只遍历一次图层，最后一次等待源数据的回调仍可添加图层，新增管线没有进入等待集合。源与图层挂载现在都维护注册代次，初始化并行等待当前源与管线。当增删、同名替换、设备释放或销毁发生时，唤醒等待并重新取当前集合。最后核对代次到启动帧循环之间保持同步。未挂载的旧代次不再阻塞新实例，当前代次失败继续交给 ready 和 error。

## 回归与状态

先在原代码上运行 npm test -- tests/layer-geojson/planar-integration.test.ts，2D、2.5D 各有 4 个启动竞态用例失败。改动后挂起、拒绝、同名替换与销毁 8 项全部通过。包含地图启动、图层、光照与应用视图的 9 文件联测共 102 项通过，npx tsc --noEmit 和 npm run check:deps 通过。Chrome 扩展未连接（Browser is not available: chrome），真实 WebGPU 绘制和浏览器操作未验证。
