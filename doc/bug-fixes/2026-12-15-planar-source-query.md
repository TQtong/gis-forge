# 平面地图始终查不到 GeoJSON 源要素

## 复现

2026-12-15，用户报告第二节，基线 a002152，Windows、Node 22、Vitest。使用 1024 × 512 CSS px 模拟画布、DPR 1，2D [0°, 0°]、zoom 1、pitch 和 bearing 为零。网络和设备由测试替身隔离。

1. 在构造地图后用 addSource 注册含一个点的 GeoJSON，id 为 0，坐标 [116.3974°, 39.9093°]。
2. 等待 ready，调用 querySourceFeatures。预期返回此要素，不受视口、渲染图层和可见性影响。报告实测为空列表。
3. 换用指向同一数据的 URL，检查请求次数、状态更新、删除重建及解析失败处理。

## 定位和修复

首次运行 `npm test -- tests/layer-geojson/planar-source.test.ts` 三项失败。源查询得到 0 条，URL 请求计数为 0，没有动态源就绪通知。addSource 只存入配置，querySourceFeatures 固定返回空列表。

1. 在 [L4 GeoJSON 源](../../src/packages/scene/src/geojson-source.ts) 使用 RequestScheduler 下载字节，WorkerPool 解析 URL 响应或内联对象。每个源只保存一份已完整解析的数据，独立加载号避免旧源覆盖新源。
2. [Map2D](../../src/packages/preset-2d/src/map-2d.ts) 在初始 ready 前等待所有已注册的源。动态源提供 whenSourceReady 与 sourcedata，失败发一次 error。移除时终止下载与解析，拒绝删除仍被引用的数据源。图层、Worker 和请求随地图一起释放。
3. 读取全量源要素时采用公共过滤器并复制坐标、属性和状态，避免调用方污染原数据。区分字符串和数值 ID。删除源后清除相应状态。
4. 首次测试将构造放入异步测试前置钩子，钩子返回时地图可能已经就绪，导致初始注册变为动态注册。改成同一调用栈注册初始源，并为动态路径单独等待 whenSourceReady。

## 验证与结论

`npm test -- tests/layer-geojson/planar-source.test.ts tests/camera/planar-bootstrap.test.ts tests/runtime/worker-dispatch.test.ts --maxWorkers=1` 通过 3 个文件的 31 项。源查询返回 id 为 0 的要素，移除重建的两代 URL 分别仅加载一次，失效回包不发布。非法纬度阻止初始 load，运行时失败保留其他已就绪内容。类型、依赖和生产构建通过。Chrome 扩展未连接（Browser is not available: chrome），真实 WebGPU 绘制和浏览器操作未验证。 URL 请求由本地测试替身处理，没有访问在线服务。
