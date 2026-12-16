# 2.5D 轻微平移后全视野地形反复采样

## 现象和复现环境

2026-12-16，用户反馈停稳后稍作移动，场景像是重新加载。相机变化需要重新投影已有几何，但不应因远处少量数据到达而重新生成整个视野。基线 `db4a7ee`，Windows，应用使用 `npm run dev` 的 2.5D 入口。以下为用生产相机、地理调度、栅格覆盖和地表编码器做的独立 CPU 复现，替换网络与设备命令边界。

## 复现步骤与证据

1. 视口 1200 × 800 CSS 像素，DPR 1，中心 [116.3974°, 39.9093°]、zoom 10、pitch 80°、bearing 0°。地形最高 14 级，恒高 1000 米，夸张 1.8，裁剪范围 [−21600, 16200] 米。
2. 等待高程源就绪，将 118 个可见地形网格采样到队列清空，随后中心经度增加 360 / (512 × 2¹⁰) 度，向东移动一个墨卡托世界像素。
3. 影像位置和顺序不变，仅新增两块 TMS 高程数据 12/6746/2942 和 12/6746/2943。为新增地块也提供 1000 米时，旧实现用 20 帧重采 498550 点，顶点上传 0 次。改为提供 1400 米时，实际仅需更新墨卡托 11/1686/779 和 11/1686/780。

## 定位

每次向 `TerrainElevationLayer` 缓存加入一块数据都会递增全局版本。原先 `RasterTerrainSurface.prepare` 将所有版本落后的网格重新排队，每块做 65 × 65 次查询，得到相同结果后才省略 GPU 上传。没有新数据且可见集合不变时，移动本身只需重新绘制。问题与[单帧工作量限制](2026-12-15-terrain-mesh-budget.md)分别涉及需要做多少工作和何时执行工作。

## 处理过程

高程源记录最近 512 次加入和淘汰，16 KiB 的定长环形数组随源释放。记录时将地理 TMS 范围按现行 1/8 混合宽度扩展并投影到墨卡托。各图层按各自的网格版本独立查询闭区间，处理日期线两侧和离屏回访。无交集时直接沿用网格和插值时间。未提供范围查询的源、超出历史、卸载、真实夸张变化及可采样状态切换仍全量失效。

## 验证与结论

- [移动回归](../../tests/camera/terrain-regional-refresh.test.ts)在 `dd7dccd` 测得 498550 次，修复后移动帧 0 次、数据到达后 8450 次，减少约 98.3%。118 个顶点缓冲句柄全部复用。仅两个受影响的网格上传，变化点为 2520 米，相机中心仍为 1800 米。改变夸张后全部 118 个位置均重新排队。
- [范围回归](../../tests/camera/terrain-coverage-changes.test.ts)覆盖跨行、日期线、多个世界、不同版本、历史回绕和全局失效。`npm test -- tests/camera/terrain-regional-refresh.test.ts tests/camera/terrain-coverage-changes.test.ts tests/camera/terrain-elevation-layer.test.ts tests/camera/terrain-mesh-budget.test.ts tests/camera/terrain-loading-gaps.test.ts tests/camera/terrain-world-copies.test.ts --maxWorkers=2` 共 6 个文件 31 项通过。增加全局样式断言后再次单跑移动回归通过。`npx tsc --noEmit` 和 `npm run check:deps` 通过。
- 数字仅衡量重复采样，不代表帧率提高了相同比例。移动仍需用当前矩阵绘制完整视野。Chrome 扩展读取测试页时断开，原现场的交互观感未验证。
