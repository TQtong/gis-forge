# Globe3D 无法添加或移除定位点实体

## 1. 问题概述

2026-12-15，项目分析报告第四阶段列出 Globe3D 实体缺失。三维定位需要按经纬高添加、显示、移除点。当前公开的 `addEntity` 和 `removeEntity` 一律返回未实现错误。调查范围为地球上的屏幕点标记。

## 2. 复现环境与前置条件

Windows，修复前提交 `24a5e77`，仓库内 Vitest。先隔离公开接口，使用存活的 Globe3D 原型，不依赖 GPU、网络、图层、缓存、相机或帧循环，排除影像与加载状态影响。

## 3. 复现步骤与证据

1. 在仓库运行 `npm test -- tests/preset-3d/globe-entity-points.test.ts`。
2. 添加 `{id:'location', position:[116.39,39.91,0], point:{pixelSize:16,color:'#1479ff',outlineColor:'#fff',outlineWidth:2}}`。期望返回 `location`，随后可按该 ID 移除。
3. 修复前执行一次，1 个测试失败。首个添加直接得到 `GeoForgeError: Globe3D.addEntity is not implemented in the stable Globe3D render path.`。调用栈为 `globe-3d.ts:1265` → `throwUnsupportedGlobeFeature`（第 136 行）。

## 4. 定位过程与根因

`EntitySpec` 只有位置及模型、标牌和标签选项。两个 API 在存活检查后直接抛错，既无点集合，也没有设备预热和帧编码入口。Globe 已有 WGS84 有限线段遮挡判断、未抖动的眼相对矩阵以及最终显示 Pass，可供定位点复用。

## 5. 修复过程

1. `preset-3d` 导出 `GlobePointStyle`，扩展 `EntitySpec.point`。添加返回唯一 ID，移除释放 ID。自动编号避开业务 ID，空值、重复 ID 与未知移除目标均有结构化错误。仍拒绝模型、标牌、标签和其他未知图形，与点同时提供也整项拒绝。
2. `globe-entity-points.ts` 在添加时复制坐标和样式。经度可跨日期线，纬度限于 ±90°，高度为米且大于负 WGS84 短半轴，可表示为有限 f32。负高程按地表脚点判断遮挡，投影仍用真实高程。与 `globeToScreen` 共用 `globe-tile-mesh.ts` 的有限视线遮挡算法，保留切线和越过地平线的高空点。每帧用未抖动矩阵和有限 Reversed-Z 视锥筛选，屏幕边缘留出半径、描边与滤波空间。
3. `globe-entity-pipeline.ts` 经 ShaderAssembler 拼装投影、几何和圆形覆盖率，点和相机均拆成 ECEF 高低位。默认填充直径 12 CSS 像素、颜色 `#1479ff`，外描边宽 2 CSS 像素、颜色 `#fff`。支持 3、4、6、8 位十六进制色。填充半径须为正且 f32 不下溢，描边非负，外半径小于 2²³ CSS 像素以保留半像素精度。
4. `globe-frame-renderer.ts` 在最终显示转换后调用可选的 overlay，复用同一个画布 Pass。一个可见点两个三角形、64 字节实例，所有可见点共一次 draw，每帧更新 96 字节相机常量。仅可见槽位或缓冲改变时重传实例。L1 池负责缓冲分配和释放，上传经 GPUUploader。定位点按插入顺序叠放，只做椭球和视锥遮挡，既不测试地形或模型深度，也不写场景深度。
5. `globe-3d.ts` 的五个主绘制管线完成后并行预热阴影和点管线，准备成功才发布就绪。已有连续帧循环在下一可用帧反映增删。初始化前可以添加，设备恢复保留 CPU 数据并重建 GPU 绑定，旧代预热结果失效，退出清空集合。浏览器测试按真实管线描述分别核对主绘制、阴影和定位点，按 DeviceRecovery 的错误事件和三次重试核对失败生命周期。

## 6. 修复验证与回归

- 执行 `npm test -- tests/preset-3d/globe-entity-points.test.ts tests/preset-3d/globe-projection.test.ts tests/gpu/globe-frame-state.test.ts tests/runtime/device-recovery.test.ts`，4 个文件、44 个测试通过。原输入返回 `location`，移除后可重复使用该 ID。覆盖输入边界、复杂类型拒绝、切线和正背面、高低高程、100 米近地视角与亚米移动、设备替换、取消、点管线失败和资源释放。
- 测试使用 1280×720 CSS 视口、DPR 2，俯视 pitch 为 −π/2，bearing 和 roll 为 0，轨道高度 2000 万米。使用真实相机、着色器组装器和异步缓存，模拟 WebGPU 设备。1025 点用真实 GPUUploader 和模拟队列验证超过 64 KiB 的数据和帧常量在一次实例 draw 前写入，没有额外提交。
- `npx tsc --noEmit` 和 `npm run check:deps` 通过，后者检查 378 个 TS 文件。两份 HTML 的模块脚本及 `tests/browser/verify-globe-async-pipelines.cjs` 通过 Node 语法检查。主 Agent 在共享工作区另行完成全量 994 个测试和构建。
- 原生验收入口为 `npm run dev` 对应站点的 [globe-frame-graph.html?points=1](../../tests/browser/globe-frame-graph.html?points=1)。使用原生 WebGPU 和无网络瓦片的 4×4 CSS 视口、DPR 2、经纬 0°、轨道高度 2000 万米、正俯视。检查背面点与空画面一致，前侧点的 8×8 物理画面中心为蓝色、外圈为白色，移除后恢复原像素，深度不变，全帧一次提交，退出计量归零。另有 [异步管线验收](../../tests/browser/globe-async-pipelines.html) 的就绪、失败和退出用例。当前 Chrome 扩展未连接，真实像素、原生编译、实际设备恢复、交互及帧时间均未验证。

## 7. 结论与后续状态

定位点公开接口、设备生命周期和 WebGPU 显示路径已接通，自动化回归通过。保留真实 GPU 验收待核实状态。范围仅为点实体，模型、标牌、文字、通用实体拾取及地形深度遮挡不在本次交付中。
