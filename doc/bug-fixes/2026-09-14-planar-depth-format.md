# 2D/2.5D 主附件与地形管线的 depth32float 一致性

## 1. 问题与状态

2026-09-14，基线 `4784bbe`。状态：深度附件格式问题已修复并验证。Map2D（Map25D 复用）的深度附件仍为 `depth24plus`，四个图层管线也固定该格式，与三维主链及 [S0 契约](../3d-effects/01-reversed-z.md) 不一致。此前绘制可以运行，但没有遵守统一的浮点反向深度要求；只替换附件则会导致管线与附件不兼容。

## 2. 环境与复现

Windows、Edge 153.0.4234.32、Intel gen-12lp，真实 WebGPU，`fallback=false`。Vite 运行于 `http://127.0.0.1:3010`，独立 Edge 调试端口为 9223；测试只创建、关闭自己的页面。启动 Vite 使用 `npm run dev -- --port 3010`，浏览器 runner 支持通过 `CDP_ENDPOINT`、`TEST_BASE_URL` 更改地址。

1. 打开 [2.5D 地形入口](../../tests/browser/terrain25d.html)。它使用现有 OSM 影像和入口中配置的远程 Cesium Terrain 数据，地形夸张为 1.8；需要网络可达。
2. 设置中心 `[115.96, 40.46]`，视口 1280 × 720、DPR 1。分别使用 `(zoom, pitch, bearing)` 为 `(13,65°,0°)`、`(13,85°,180°)`、`(15,0°,270°)` 的三个视图。等待至少 64 帧且地形 `loadingCount=0`。
3. 检查 Map2D 附件及 RasterTileLayer、RasterTerrainSurface、TerrainDrapeLayer、CesiumTerrainLayer 的管线描述。修复前均固定 `depth24plus`；预期统一为 `depth32float`、清屏 0。
4. Resize 至 960 × 600，再执行 remove；在真实主应用中从 Globe 开始按 2D → 2.5D → Globe 请求 50 次切换，检查所有实际创建的深度附件和管线。

## 3. 定位与修复

根因是 Map2D 在 L6 直接创建深度纹理，各图层又分别固定格式，未共享已经修复的 DepthManager 策略。Map25D 继承该路径，因此必须同步修改附件生产者和所有使用该附件的管线。

- Map2D 通过 GPU 包公开入口创建 DepthManager，附件交给 L1 管理，统一格式、清屏值和缓存 view。
- Resize 先创建新附件，再释放已经提交的旧帧附件。设备丢失、初始化失败和 remove 清理深度所有权；remove 解除 Canvas 配置。
- 四个图层管线引用 L0 场景深度格式，保留平面叠加不写深度以及同地表影像使用 `greater-equal` 的覆盖语义。
- 当前颜色目标是单采样，深度保持相同采样数；没有通过改变采样数掩盖格式问题。

## 4. 实际验证

运行 `node --experimental-websocket tests/browser/verify-planar-depth.cjs`。该 runner 包装浏览器原生 GPU 方法收集描述，仍由真实 GPU 分配、绘制和读回；未替换实际渲染。

| 用例 | 结果 |
| --- | --- |
| pitch 65°、85°、0° | 中心实际深度分别为 0.009685264900326729、0.00999413337558508、0.009242232888936996，均来自 `depth32float` 读回 |
| Resize | 附件更新为 960 × 600，格式正确 |
| 地形实例 remove | 0 个 Canvas，记录到的所有深度纹理均已销毁，无 WebGPU 错误 |
| 50 次实际应用切换 | 包含 5 次提前切走，所有稳定帧附件和全部管线格式正确、清屏 0，无 WebGPU 错误 |
| 相邻三维链路 | `verify-globe-depth.cjs` 通过主绘制、拾取、帧绑定、DepthManager 和 CSM 专项 |
| 工程检查 | 35 个测试文件 / 405 项测试、`npx tsc --noEmit`、`npm run check:deps`（304 个 TS 文件）、生产构建和包体检查均通过 |

生产 JS gzip 为 173.33 kB，CSS gzip 为 5.38 kB，低于当前总预算 350/15 kB。构建仍提示单个原始 JS chunk 超过 500 kB；独立预设没有分别分包，当前包体脚本不能证明其各自预算。

原始数据见 [S0 平面深度记录](../3d-effects/validation/s0-planar-depth.json)。截图：[65°](../3d-effects/validation/s0-planar/terrain65.png)、[85°](../3d-effects/validation/s0-planar/terrain85.png)、[俯视](../3d-effects/validation/s0-planar/terrain-low.png)、[50 次切换后](../3d-effects/validation/s0-planar/app-after-50.png)。

## 5. 验证过程与限制

跨模式检查实际发现了 Globe 设备未释放，已另行记录并修复，见 [设备生命周期记录](./2026-09-14-globe-device-lifecycle.md)。测试脚本最初使用错误的 2D Canvas 标签造成等待超时，修正为实际标签后继续验证；远程地形等待也出现过一次超时，保留原等待条件重跑后完整通过。

截图时影像仍有 6 个请求在加载；65° 视图远处可见未覆盖区域，因此这些截图证明深度管线确实运行，不能视为影像稳定后的完整视觉验收。该现象尚需进一步定位并在资源稳定后复核。本次 50 次切换属于 S0 基础引擎回归，不替代 S6 全部特效开启后的模式切换。S0 整体验收、其他深度消费者及设备恢复仍未完成。

## 6. 2026-09-14 后续视觉复核

保留上述最初截图及其限制。后续确认空白来自截图时影像尚未加载完成，已修正就绪条件，逐张检查地形和影像共同稳定后的第 64 帧；三场景均恢复完整覆盖，见 [视觉就绪修复记录](./2026-09-14-planar-visual-readiness.md)。这项平面视觉缺口已关闭，完整三维及后续特效验收仍按总方案推进。
