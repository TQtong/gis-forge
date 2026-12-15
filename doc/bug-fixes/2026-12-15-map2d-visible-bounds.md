# Map2D 可见范围与视口不一致

## 现象与环境

2026-12-15，问题来自现状分析 2.2 节。Windows，5b74ac1，2D 视口 1200 × 800 CSS px，DPR 1，中心 [0°, 0°]，zoom 4，bearing 和 pitch 均为 0。无需地形或底图，测试使用 DOM 和 GPU 启动桩。

## 复现

1. 运行 npm run dev 并创建上述地图，等待就绪。
2. 比较 getBounds 与左右上下屏幕边缘的反投影，报告纬度 ±5.595°，期望约 ±17.309°。
3. 对高纬度跨日期线范围配置不对称边距，调用 fitBounds、setBounds 并检查实际屏幕位置。

## 定位与处理

旧算法对经度跨度额外除以纬度余弦，纬度用线性估算，适配时从最大级别逐级减一。用例重现北界 5.595290968°，跨线范围被拒绝，零级宽屏报告了 843.75° 经度跨度。

PlanarProjection 从视口两角的墨卡托反投影求真实范围，跨线维持经度连续，全球视图封顶一周。fit 使用投影后的零级世界像素跨度求连续缩放，按最终级别将不对称边距换算为中心偏移。Map2D 初始 bounds、setBounds、fitBounds 共用同一路径，拒绝无效边距、无效上限及退化范围，受 minZoom 限制时取允许的最小缩放。

## 验证和结论

`npm test -- tests/camera/planar-bounds.test.ts tests/camera/planar-pointer.test.ts` 通过 7 项，`npx tsc --noEmit` 通过。北界和南界分别约为 17.308688° 和 −17.308688°。南北高纬、跨线、边距、maxZoom 和非法输入均有回归断言。Chrome 扩展未连接（Browser is not available: chrome），真实 WebGPU 绘制和浏览器操作未验证。
