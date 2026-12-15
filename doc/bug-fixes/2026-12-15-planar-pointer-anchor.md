# 平面地图在高纬度拖动、双击和滚轮缩放时丢失锚点

## 现象与环境

2026-12-15，根据项目现状分析调查。基线 `5b74ac1`，Windows、Map2D，视口 1024 × 512 CSS px，DPR 1，无地形或网络数据依赖。预期锚点随拖动跟随鼠标，缩放时固定在原屏幕位置。

## 复现

1. 执行 `npm run dev`，在本地页面创建中心 [0°, 60°]、zoom 3 的 Map2D，等 ready 完成。
2. 反投影 (512, 56) 并保存地理点，派发双击后将同一点投回屏幕。
3. 报告实测 y 约为 28.67 px，偏离预期 56 px。重复滚轮及垂直拖动检查同一问题。

## 定位和处理

在 `tests/camera/planar-pointer.test.ts` 中通过实际画布监听器复现。双击返回 y=28.666274，十次 deltaY=-100 的滚轮返回 19.585533。南纬 60° 从 (200,120) 拖到 (350,400) 后 y=359.208471。三条路径都直接对纬度做线性加减，未处理纬度方向的非线性。

Map2D 现在通过 Camera2D 包的 PlanarProjection 使用 L0 双精度世界像素投影和逆投影。双击和滚轮共用一次缩放修正，平移与缩放都将前后交点投到相同尺度再修正中心。非有限滚轮输入被忽略，缩放已到边界时无需重新定位。与[锚点设计](../architecture/GeoForge_MouseAnchorZoom_Fix.md)一致。

## 验证和结论

`npm test -- tests/camera/planar-pointer.test.ts` 4 项通过。北纬两条路径均回到 y=56，南纬拖动回到 y=400，误差小于 0.000001 CSS px。`npx tsc --noEmit`、`npm run check:deps` 通过。事件逻辑已修正。Chrome 扩展未连接（Browser is not available: chrome），真实 WebGPU 绘制和浏览器操作未验证。
