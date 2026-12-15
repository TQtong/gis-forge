# 无效 moveLayer 破坏原图层顺序

## 复现与环境

2026-12-15，独立验收发现。基线 475efb2，Windows、Node 22、Vitest，Map2D 和 Map25D 使用模拟 DOM 和 GPU、1200 × 800 CSS px、DPR 1、中心 [116.3974°, 39.9093°]，zoom 10。正交视角 pitch、bearing 均为 0°，透视视角分别为 45°、30°。无需网络。

1. 等待地图 ready 后添加两个无源 background 层 poi 和 other。
2. 调用 `moveLayer('poi', 'missing')` 或 `moveLayer('poi', 'poi')`，预期分别抛出 CONFIG_NOT_FOUND 和 CONFIG_INVALID_ID，不改变现有顺序。
3. 此时 getLayer('poi') 仍有配置，执行合法的 `moveLayer('poi', 'other')` 却报图层顺序表损坏。

`npm test -- tests/layer-geojson/move-layer-atomicity.test.ts --maxWorkers=1` 首次运行四项均失败。

## 根因、修复与回归

[Map2D.moveLayer](../../src/packages/preset-2d/src/map-2d.ts) 先移除原下标才检查目标。现在检查原层和目标均有效后再调整顺序。目标位于原位置之后时补偿少掉的一项，置顶沿用相同规则。

按上述命令复测四项全部通过，类型检查通过。两种模式在异常后都可以继续合法移动、置顶和反向移动。已验证图层顺序状态。Chrome 扩展未连接（Browser is not available: chrome），真实 WebGPU 绘制和浏览器操作未验证。
