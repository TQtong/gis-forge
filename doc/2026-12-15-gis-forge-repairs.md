# GIS-Forge 修复与验收记录

基线 `5b74ac1`，代码截至 `3133715`。本表收录 42 次本地提交，关联 39 份问题记录。下表区分已接入的调用链、尚缺的能力与真实设备未验证项。

## 八阶段进展

| 阶段 | 已接入并通过自动测试 | 未完成或未验证 |
| --- | --- | --- |
| 一　相机和坐标 | 平面投影、鼠标锚点、交互开关、范围适配、日期线、地平线、椭球背面遮挡、地球飞行 | 实机拖动、滚轮和高倾角画面仍须核验 |
| 二　瓦片和地形 | 跨世界副本、高程接缝、共用网格预算、影像与几何层级分离、祖先回退、过期和超时处理 | 各来源尚未统一调度。未测真实网络与显存 |
| 三　GIS 图层 | GeoJSON 解析、源查询、圆点渲染、筛选与命中、共享源释放、图层事件 | 圆点查询按屏幕几何计算。完整线面、矢量瓦片、建筑、标注与深度拾取尚缺 |
| 四　三维数据 | Globe3D 点实体添加、实例化绘制、椭球遮挡、移除和设备资源重建 | 未覆盖起伏地形和模型遮挡、三维 DEM、3D Tiles、模型、文字实体及其拾取 |
| 五　模式切换 | 按地表视线交点、水平地面尺度及切面朝向交接视图 | 主页仍重建实例。未实现共享整个场景、资源复用和连续变形 |
| 六　运行时 | 真实模块 Worker、输入快照、队列调度、请求取消、异步启动、错误传递和主页重试 | 未完成全引擎资源管理、所有 Worker 任务和全模式自动恢复。未测 GPU 帧时间 |
| 七　应用工具 | 离线地名检索、可选远端服务、坐标定位、临时标记及切换清理 | 图层管理面板、绘制、量测、分析、导出、分屏、历史和设置仍有未接入项 |
| 八　视觉效果 | 对象式样式和 setLight 驱动 2.5D 地形光照，新增光照及地球显示阶段验收入口 | 大气、云、通用阴影与后处理尚未完整验收。URL 样式加载未覆盖 |

## 可复查结果

- `npx tsc --noEmit` 通过，`npm run check:deps` 检查 378 个文件，无违规。
- `npm test -- --maxWorkers=3` 使用默认测试隔离，100 个测试文件、1008 项全部通过。
- `npm run build` 通过。Vite 仍有单个分块超过 500 kB 的非阻断提示。
- `npm run check:bundle` 逐文件测量，主程序与 Worker 合计 gzip 361.7 KiB，CSS gzip 5.5 KiB。命令不再按大小告警或判失败。构建或测量失败仍返回错误。
- 低空北京至上海的数值复现中，600 毫秒时相机高度由 −20480.037 米改为 24270.149 米。精确对跖点采用起点向东的切线。净空依赖外部提供的有效最低高度。
- 2.5D 地形在 200 块冷启动瓦片的测试中，首帧由 845000 次采样降到 25350 次。两图层共用同一帧额度。此值是测试中的取样次数，不能推算设备帧率。

## Chrome 验收入口

当前 Chrome 扩展未连接，未执行以下页面，也没有真实 GPU 编译、像素、帧率、显存或硬件恢复结论。已静态检查页面脚本及导入路径。启动命令为 `npm run dev`。

| 路径 | 核对行为 |
| --- | --- |
| `/` | 搜索北京、上海和经纬度，在三种模式间切换，检查目标、尺度和标记清理 |
| [/tests/browser/planar-location.html](../tests/browser/planar-location.html) | 观察 2D 和 2.5D 圆点、光照、自动移除和手动点击的独立结果 |
| [/tests/browser/globe-frame-graph.html?points=1](../tests/browser/globe-frame-graph.html?points=1) | 检查点实体的实际像素和资源释放 |
| [/tests/browser/globe-async-pipelines.html](../tests/browser/globe-async-pipelines.html) | 核对异步编译、失败与取消场景 |

地名查询默认读取站内的 [Natural Earth 城镇索引](../public/search/places.json)，覆盖 7342 个城镇。可选 `VITE_GEOCODER_URL` 会把地名查询发送到指定服务。[数据来源、检索字段与重建方法](./bug-fixes/2026-12-15-place-search.md)列出了适用范围。地球影像默认使用在线街道底图，离线或连续失败后使用 Natural Earth II。[影像配置和回退策略](./bug-fixes/2026-12-15-home-globe-imagery.md)列出了环境变量与重试条件。

## 提交与问题记录

| 提交 | 对应记录 |
| --- | --- |
| `182d053` | [2.5D 关闭交互后中键仍能旋转](./bug-fixes/2026-12-15-map25d-disabled-rotation.md) |
| `a146f81` | [背面地标穿过地球投影到可见面](./bug-fixes/2026-12-15-globe-projection-occlusion.md) |
| `f8d3987` | [跨日期线拖动产生超范围中心](./bug-fixes/2026-12-15-planar-center-wrap.md)、[平面地图在高纬度拖动、双击和滚轮缩放时丢失锚点](./bug-fixes/2026-12-15-planar-pointer-anchor.md) |
| `315bb2c` | [2D 与 2.5D 栅格跨日期线时覆盖中断](./bug-fixes/2026-12-15-raster-world-copies.md) |
| `d4000c4` | [高倾角拖动穿过地平线导致视图跳变](./bug-fixes/2026-12-15-map25d-sky-drag.md) |
| `299b32d` | [2.5D 统一地表的日期线另一侧缺少高程](./bug-fixes/2026-12-15-terrain-world-copies.md) |
| `2286a75` | [Map2D 可见范围与视口不一致](./bug-fixes/2026-12-15-map2d-visible-bounds.md) |
| `e9c806e` | [低层级影像导致低空滚轮放大时相机升高](./bug-fixes/2026-12-15-globe-imagery-wheel-floor.md) |
| `1cf4d96` | [2.5D 同一视图的投影和地形求交使用不同相机](./bug-fixes/2026-12-15-map25d-camera-snapshot.md) |
| `d120825` | 统一正交地图的跳转与动画姿态。[跨日期线拖动产生超范围中心](./bug-fixes/2026-12-15-planar-center-wrap.md)、[正交地图状态记录了画面不支持的方向](./bug-fixes/2026-12-15-planar-orientation.md) |
| `a08d92d` | [2.5D 地表首次建立网格绕过每帧预算](./bug-fixes/2026-12-15-terrain-mesh-budget.md) |
| `c549ead` | [倾斜视角下 2.5D 范围适配与可视范围不一致](./bug-fixes/2026-12-15-map25d-perspective-bounds.md) |
| `dc90256` | [三维低空影像层级过低，极区覆盖超预算或为空](./bug-fixes/2026-12-15-globe-screen-error-coverage.md) |
| `7d0f0f0` | [WebGPU 初始化失败时预设和主页误报就绪](./bug-fixes/2026-12-15-webgpu-false-ready.md) |
| `ad138f1` | [2.5D 地形动画暂停后查询高程领先于画面](./bug-fixes/2026-12-15-terrain-paused-query.md) |
| `d721fbb` | [2.5D 地平线附近两个有效交点仍会造成手势跳变](./bug-fixes/2026-12-15-map25d-grazing-anchor.md) |
| `f70c4f4` | 允许连续经度进入平面相机 API。[跨日期线拖动产生超范围中心](./bug-fixes/2026-12-15-planar-center-wrap.md) |
| `abacfce` | [三维影像冷启动缺少祖先请求](./bug-fixes/2026-12-15-globe-cold-ancestor.md) |
| `fd48a5c` | [2.5D 多个栅格图层分别消耗整帧地形预算](./bug-fixes/2026-12-15-map-terrain-budget.md) |
| `e0cd5e7` | [三维影像切换缺少请求取消与按源通知](./bug-fixes/2026-12-15-globe-imagery-source-events.md) |
| `4ec15dc` | [2.5D 负高程地形与临时平地交界出现竖缝](./bug-fixes/2026-12-15-negative-terrain-skirt.md) |
| `1f281a7` | [WorkerPool 返回原始输入，未运行已注册算法](./bug-fixes/2026-12-15-worker-input-echo.md) |
| `3738aa4` | [GeoJSON 解析任务对合法点返回未实现](./bug-fixes/2026-12-15-geojson-parse.md) |
| `a002152` | [主页三维底图局限在全球低分辨率影像](./bug-fixes/2026-12-15-home-globe-imagery.md) |
| `8b5685a` | 为排队及重试的 Worker 任务保留独立输入。[WorkerPool 返回原始输入，未运行已注册算法](./bug-fixes/2026-12-15-worker-input-echo.md) |
| `475efb2` | [GeoJSON 圆点图层在平面地图没有提交绘制](./bug-fixes/2026-12-15-geojson-circle-render.md) |
| `bfb357c` | [平面地图始终查不到 GeoJSON 源要素](./bug-fixes/2026-12-15-planar-source-query.md) |
| `d94def7` | [三维影像下载长期挂起导致共享请求槽耗尽](./bug-fixes/2026-12-15-globe-imagery-timeout.md) |
| `77e4922` | [无效 moveLayer 破坏原图层顺序](./bug-fixes/2026-12-15-move-layer-atomicity.md) |
| `ad9a199` | 保持空闲线程可调度，区分执行容量与队列容量。[Worker 亲和调度闲置线程并误拒绝零等待队列任务](./bug-fixes/2026-12-15-worker-slots.md) |
| `65d4bcf` | [已添加的 GeoJSON 圆点没有图层实例或要素交互](./bug-fixes/2026-12-15-planar-circle-layer.md) |
| `02c8868` | 从生产文件统计实际大小，移除所有体积判定。[包体检查漏计主页主脚本与样式](./bug-fixes/2026-12-15-bundle-size-accounting.md) |
| `bf81f23` | [2.5D 地形光照只更新地图属性](./bug-fixes/2026-12-15-map-terrain-light.md) |
| `44570c1` | [初始化中后加的图层没有阻止地图提前就绪](./bug-fixes/2026-12-15-planar-startup-race.md) |
| `24a5e77` | [点击圆点可修改其他图层读取的共享源](./bug-fixes/2026-12-15-circle-click-mutation.md) |
| `a35e5c2` | 将 CLI 测试外层等待时间与子进程时限对齐。[包体检查漏计主页主脚本与样式](./bug-fixes/2026-12-15-bundle-size-accounting.md) |
| `374a68b` | [移除 GeoJSON 数据源后退避中的请求仍会重发](./bug-fixes/2026-12-15-request-retry-cancellation.md) |
| `659c80c` | [主页切换地图模式后丢失中心、尺度和方向](./bug-fixes/2026-12-15-app-view-transfer.md) |
| `2a2db76` | [Globe3D 无法添加或移除定位点实体](./bug-fixes/2026-12-15-globe-entity-points.md) |
| `69452f7` | [3D 城市间低空飞行穿入椭球](./bug-fixes/2026-12-15-globe-flight-clearance.md) |
| `5278ba4` | [工具栏搜索返回虚构地名，无法识别常用坐标](./bug-fixes/2026-12-15-place-search.md) |
| `3133715` | [带方向前缀的括号坐标保持本地解析](./bug-fixes/2026-12-15-place-search.md) |
