# 高倾角拖动穿过地平线导致视图跳变

## 现象与环境

2026-12-15，报告 3.2 节。Windows，基线 5b74ac1，当前复测 f8d3987。北京 [116.3974°, 39.9093°]，zoom 10，pitch 85°、bearing 0°，1200 × 800 CSS px，DPR 1。无地形或底图，模拟 DOM 和 GPU 启动，使用真实透视相机与地面射线求交。

## 复现

1. 用 npm run dev 建立上述 Map25D，等 ready 完成。
2. 左键在 (600,296) 按下，移至 (600,295)。
3. 地面交点消失时应暂停平移。反馈显示基线中心纬度从 39.9093° 跳到 78.349854°。
4. 继续在天空移动，回到地面后再平移，检查恢复时没有累积位移。

## 定位与修复

用例重现纬度 78.34985409277202°。地面求交函数确实返回 null，Map25D.unproject 将它替换成中心，Map2D 再把这个替代值用于锚点差值。保留公开元组签名，内部 _unprojectGround 传递空交点。每次拖动都推进指针起点，仅两个端点均有地面交点时才平移和发出地图移动事件。滚轮和双击使用同一个钩子，无交点时只改变缩放。

## 验证和结论

`npm test -- tests/preset-25d/horizon.test.ts tests/preset-25d/interaction.test.ts tests/camera/planar-pointer.test.ts tests/camera/raster-world-copies.test.ts` 25 项通过，`npx tsc --noEmit` 通过。跨界后中心保持原值，返回地面时未累计位移，再拖 10 px 恢复正常，天空缩放未平移。独立排查中的同帧正投影和透视范围用例在此前目录测试中仍失败，分开修复。Chrome 扩展未连接（Browser is not available: chrome），真实 WebGPU 绘制和浏览器操作未验证。
