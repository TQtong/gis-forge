# 三维影像冷启动缺少祖先请求

## 问题概述

2026-12-15，核对项目现状分析中第二阶段的影像连续性。Globe3D 在空缓存直接进入近景时，即使低分辨率祖先可用，仍要等待目标瓦片才能离开纯色兜底。预期应先补充可覆盖整个可见分支的最低有效层，在目标加载期间正确采样。

## 复现环境与前置条件

Windows、Node.js 22、基线 `dc90256`。使用 Geographic XYZ 矩阵，TMS 请求行反转，最大 z2，空缓存。Camera3D 位于 [100°, 20°] 上空 100 米，pitch −90°、bearing 0、1280 × 720 CSS 像素、DPR 1。测试调用真实网格生成、影像加载和绘制编码逻辑，网络与 GPU 边界使用可控测试替身。

## 复现步骤与证据

1. 运行 `npm test -- tests/preset-3d/globe-cold-imagery.test.ts`，输入相邻网格 4/24/6、4/25/6，延迟最高原生层的响应。
2. 观察首帧请求序列及后续 group(3) 与 UV 写入。修复前断言失败，实际仅有 `/2/6/2.jpg`，缺少预期先请求的 `/0/1/0.jpg`。两块网格在等待原生层期间没有可用祖先。

## 定位过程与根因

`globe-render.ts` 会从原生层逐级搜索就绪影像，但只有原生层能够触发加载。直接进入近景时上层缓存为空，等待期间即使存在公共祖先也无法显示。单独核对了网格参数上传，每个 `CachedMesh` 已拥有独立的参数缓冲和 group(2)，无需改变绑定布局。

## 修复过程

1. 保存待请求目标的坐标值，查找最近可用祖先。若沿途都未命中，则先补源允许的最低层，再调度目标影像。中间层保持按需复用，不枚举请求。祖先与目标相同或多个网格共用一个祖先时复用同一缓存项。
2. 在 `globe-tiles.ts` 保留四槽并发限制，先安排覆盖范围大的根请求。带抖动的指数退避避免同帧失败的请求集中重试，沿用三次重试和 30 秒上限。
3. 加载器仍按值接收原生坐标，使用已有源代次与条目标识防止切换后的旧响应写入。每次编码仍按实际选中的纹理计算 UV，异步任务不保留网格节点。

## 修复验证与回归

- 复现用例修复后首帧依次请求 `/0/1/0.jpg` 和 `/2/6/2.jpg`。原生层等待时两块网格的 U 偏移分别为 0.5 和 0.5625，原生层到达后分别为 0 和 0.25。对应两个不同的参数缓冲，加载期间无重复请求。
- `npm test -- tests/preset-3d/globe-cold-imagery.test.ts tests/camera/globe-lod.test.ts tests/preset-3d/globe-imagery-zoom.test.ts tests/preset-3d/globe-projection.test.ts tests/camera/globe-geometry.test.ts tests/camera/globe-depth.test.ts` 初次回归通过 6 个文件的 70 项测试。另在补充第二分支队列优先级用例后重新运行 `npm test -- tests/preset-3d/globe-cold-imagery.test.ts`，8 项通过。覆盖已有中间层、源上下限、无影像、源切换、延迟回包和失败重试。
- `npx tsc --noEmit`、`npm run check:deps` 与 `git diff --check` 通过。

## 结论与后续状态

冷启动祖先补请求、原生层替换与绘制调用参数已通过自动化回归。Chrome 扩展未连接，真实 WebGPU 画面、网络延迟及 GPU 驱动下的纹理过渡未验证。
