# 跨日期线拖动产生超范围中心

## 现象与环境

2026-12-15，项目现状分析，基线 5b74ac1，Windows，2D 1024 × 512 CSS px，DPR 1，俯仰和方位角为零。验证坐标时不依赖网络。

## 复现

1. npm run dev 启动后建立 Map2D，等 ready，中心 [179°, 0°]，zoom 4。
2. 从 (900, 256) 向左拖到 (100, 256)，读取中心并尝试 jumpTo 到该中心。
3. 预期经度 -145.84375° 且可继续操作，原报告观察 214.15625°，随后无可见瓦片。瓦片副本调度与绘制另行跟踪。

## 定位和处理

原始鼠标事件用例实测 214.15625°。Map2D 在累加经度位移后未规范化中心，投影也没有选择最近世界副本，因而跨线地标可能相差一个世界宽度。L3 PlanarProjection 在地面锚点校正后调用 L0 wrapLongitude，正投影只使用最近的经度差，反投影仍返回连续经度供范围计算。

## 验证和结论

`npm test -- tests/camera/planar-pointer.test.ts` 4 项通过。向左拖动后中心 -145.84375°，沿原路径返回 179°，-179° 地标在 x=557.511111 px。`npx tsc --noEmit` 和 `npm run check:deps` 通过。中心环绕逻辑已修正，另需独立验证瓦片请求与绘制。Chrome 扩展未连接（Browser is not available: chrome），真实 WebGPU 绘制和浏览器操作未验证。

## 2026-12-15 补充检查动画路径

2286a75 版本下创建中心 [179°, 0°] 的 Map2D，flyTo 目标 [−179°, 0°]，100 ms 动画运行至 50 ms 时中心经度为 0°。直接插值两个规范化经度跨过了 358°。改用最短经度差逐帧插值后再规范化中心。`npm test -- tests/camera/planar-orientation.test.ts` 中点为 ±180°，终点为 −179°。浏览器验收仍未验证。

## 2026-12-15 补充回归，跨日期线的坐标回写

独立复审基于 7d0f0f0，Windows、Node 22、Vitest 模拟 DOM 与设备，DPR 1，无底图。使用实际 Map2D 相机，视口 1024 × 512 CSS px，zoom 4，pitch、bearing 为零。

1. 以 [179°, 0°] 为中心，调用 `unproject([612, 256])` 得到连续经度 183.39453125°。
2. 将坐标传回 setCenter、jumpTo 和 flyTo。预期中心等于相邻世界的同一位置，经度 −176.60546875°。原校验会拒绝回写。
3. 镜像到西经 179° 并在 Map25D 和多世界输入下交叉检查。

修复前 [回写回归](../../tests/camera/planar-center-roundtrip.test.ts) 的 6 项测试均失败。反投影保留副本有助于区分视口范围，问题出在相机将经度按单世界校验。现在构造、setCenter、jumpTo、flyTo 和 easeTo 接受有限经度，写入时统一用 L0 wrapLongitude 归一化，仍拒绝非有限值和超范围纬度。动画的目标与终点采用同一份规范化坐标。

`npm test -- tests/camera/planar-center-roundtrip.test.ts tests/camera/planar-pointer.test.ts tests/camera/planar-orientation.test.ts tests/camera/planar-bounds.test.ts tests/preset-25d --maxWorkers=2` 通过 9 文件 44 项。相邻世界回写后原地标回到视口中央，多绕两周仍落在同一中心，初始 725° 归一化为 5°，纬度非法时原中心不变。`npx tsc --noEmit` 通过。Chrome 扩展未连接（Browser is not available: chrome），真实 WebGPU 绘制和浏览器操作未验证。
