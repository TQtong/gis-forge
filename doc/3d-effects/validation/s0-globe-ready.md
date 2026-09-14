# S0：三维资源稳定后的固定帧视觉验证

2026-09-14，在真实 Intel gen-12lp WebGPU、Edge 153.0.4234.32 上完成七个固定视角。所有截图均为 1280×720、DPR 1，固定 2026-06-21T04:00:00Z、时钟暂停；采用项目本地 Natural Earth 地理瓦片、最大级别 2，并按其 TMS 元数据配置请求行号。

[验证脚本](../../../tests/browser/verify-globe-depth.cjs) 使用 [就绪控制器](../../../tests/browser/globe-visual.js) 观察实际生产渲染：缓存影像全部 ready、无加载或错误，源/相机/尺寸/瓦片状态持续不变超过 500ms 后，重新计数，保留第 64 次实际提交。停止下一次 RAF 后才读回与截图，不替换 Shader、几何或像素。七次静止等待实测为 502.7～504.1ms，计数均严格为 64。完整资源快照、GPU 结果、适配器与销毁记录见 [results.json](./s0-globe-ready/results.json)。

| 场景 | 相机经纬度；高度；pitch | 截图及检查结果 |
| --- | --- | --- |
| 太空 | 116.3974,39.9093；20000000m；-90° | [space.png](./s0-globe-ready/space.png)：完整地球与背景，地表覆盖约 15.958%，没有被天空覆盖 |
| 轨道 | 116.3974,39.9093；2000000m；-90° | [orbit.png](./s0-globe-ready/orbit.png)：连续陆地/海岸影像，视口全部由几何覆盖 |
| 低空俯视 | 116.3974,39.9093；1000m；-90° | [low.png](./s0-globe-ready/low.png)：陆地颜色，几何覆盖完整，实际深度及拾取有效 |
| 低空斜视 | 116.3974,39.9093；1000m；-30° | [tilted.png](./s0-globe-ready/tilted.png)：陆地颜色，图像与实际深度稳定 |
| 日期变更线 | 179.999,0；2000000m；-90° | [dateline.png](./s0-globe-ready/dateline.png)：连续海洋，无深度空洞 |
| 北极 | 0,89.99；2000000m；-90° | [north.png](./s0-globe-ready/north.png)：极点和邻域几何覆盖完整，无错误剔除 |
| 南极 | 0,-89.99；2000000m；-90° | [south.png](./s0-globe-ready/south.png)：极点和邻域几何覆盖完整，无错误剔除 |

以上图片均已逐张打开检查。资产最高级别 2、每瓦片 256² 像素，低空视口只覆盖很少的影像像素，因此接近单色；这不代表高精度地形或建筑展示。地球曲面网格有弦割近似，GPU 拾取返回真实三角形位置，不能把它与理想椭球面高度强制设为相同。S3 的示例几何及效果展示仍按 [资产方案](../07-presets-and-assets.md) 实施。

本次视觉检查发现并修复了 [Natural Earth 行号错误](../../bug-fixes/2026-09-14-globe-imagery-tms.md)。[修复前 15 秒稳定截图](./s0-globe-ready/tms-before.png) 和 [四次资源采样](./s0-globe-ready/tms-before.json) 表明，旧画面把北京映射到了南半球海域；正确 URL 为 `2/6/2.jpg`，不是内部网格键 `2/6/1` 直接替换。[八组真实请求及切换记录](./s0-globe-ready/tms-results.json) 验证了构造、TMS、XYZ、显式 `{-y}`、回退、延迟旧请求和清空源。

同次验证保留主链重叠几何、极小正深度、天空方向、DepthManager、CSM、PickingEngine、Resize、帧快照绑定、取消及销毁断言，全部通过。滚轮和中键见 [锚点修复记录](../../bug-fixes/2026-09-14-globe-wheel-anchor.md)，三档性能及全部效果开启后的场景验收仍属于后续阶段。本记录完成 S0 固定场景的视觉证据，不单独宣布 S0 退出；最终生产者/消费者审计现已完成，见 [S0 独立验收](./s0-acceptance.md)。

[返回三维特效总目录](../README.md)
