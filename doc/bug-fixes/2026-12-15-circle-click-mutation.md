# 点击圆点可修改其他图层读取的共享源

## 问题与复现

2026-12-15，Windows、Node 22，基线 02c8868。使用 tests/layer-geojson/planar-integration.test.ts 的 Map2D 和 Map25D、中心 [116.3974°, 39.9093°]，zoom 10，1200 × 800 CSS 像素，DPR 2，2D 俯仰和旋转为 0°，2.5D 分别为 45° 和 30°，受控设备，无网络。

1. 两个 circle 图层共用具有嵌套对象和数组属性的 GeoJSON 源。
2. 一个图层在点击回调中更改 event.features 中的嵌套属性。
3. 期望其他图层的点击事件和源查询独立。实测 pickCircles([600,400]) 返回的 properties.name.city 更改为 mutated 时，原解析结果也从 Beijing 变为 mutated。

## 根因与修复

pickCircles 用对象展开生成属性副本，只隔离了第一层。现在对命中要素的 JSON 属性使用 structuredClone，按图层在点击时生成独立结果，未命中时没有额外复制。源数据、其他图层事件与后续查询不会共用可写的对象和数组。

## 回归与状态

npm test -- tests/layer-geojson/planar-integration.test.ts 先在两个模式各复现一次。顶层回调修改 district.name 并向 tags 追加值时，底层回调、源查询和后续渲染查询均被污染。修复后 npm test -- tests/layer-geojson --maxWorkers=2 4 个文件 53 项全部通过，npx tsc --noEmit 与 npm run check:deps 通过。Chrome 扩展未连接（Browser is not available: chrome），真实 WebGPU 绘制和浏览器操作未验证。
