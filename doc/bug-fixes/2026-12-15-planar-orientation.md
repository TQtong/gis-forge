# 正交地图状态记录了画面不支持的方向

## 环境与现象

2026-12-15，项目分析 2.2 节，基线 2286a75，Windows，Map2D / Map25D，1200 × 800 CSS px，DPR 1，中心 [0°, 0°]，zoom 4。无需底图或地形，DOM 与 WebGPU 启动使用测试桩。

## 复现

1. 创建地图等待 ready 并执行 jumpTo({bearing: 1, pitch: 0.5})，角度为弧度。
2. 对照 camera.getBearing()、camera.getPitch() 与正交画面，预期均为 0。
3. 继续检查 easeTo、flyTo、非法输入、二维半上限以及日期线附近的动画。

## 定位和修复

在预设事件回归中，jumpTo 后方位读数为 1，非法 pitch 也能更新中心。旧的状态写入绕过相机模式约束，动画又会把未约束的终点写回。Map2D 现在在更新前完整验证方向，正交视图固定为 0，Map25D 覆盖最大俯仰角，继承的跳转和动画遵守同一上限。投影中心限制在墨卡托范围，零时长动画在调用内完成。

## 验证与结论

`npm test -- tests/camera/planar-orientation.test.ts tests/preset-25d/interaction.test.ts tests/preset-25d/projection.test.ts tests/preset-25d/horizon.test.ts tests/camera/planar-bounds.test.ts` 15 项通过。正交方位和俯仰保持 0，透视模式仍可旋转，60° 上限和非法输入原子性通过。Chrome 扩展未连接（Browser is not available: chrome），真实 WebGPU 绘制和浏览器操作未验证。
