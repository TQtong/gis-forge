# 示例场景地形与建筑法线方向错误

[返回规范](./README.md) · [S3 阴影验证](../3d-effects/validation/s3-shadow-effects.md)

## 1. 问题概述

发现日期：2026-09-16。状态：已修复并验证。影响 `preset-3d` 的效果验收示例几何；不影响用户提供的地形或模型数据。

示例场景预期提供有真实深度和外向法线的遮蔽几何，供云影、接触阴影和照明验证。原实现只有四栋平面 ENU 建筑，且建筑面角点顺序与声明的面法线不一致；扩展地形时还把地形法线提前转成 ECEF，随后在顶点写入阶段再次旋转。实际结果是部分建筑三角形背面朝向、地形法线方向错误，可能导致背面剔除、照明和阴影结果不可信。

## 2. 复现环境与前置条件

基线代码版本：`2c79342`。Windows、支持原生 WebGPU 的浏览器，Vite 入口 `http://127.0.0.1:3011`，CDP `http://127.0.0.1:9223`。

测试场景为 Globe3D，北京 `[116.3974, 39.9093]`，相机高度 1500 m、bearing 30°、pitch -30°、视口 640×360、DPR 1；开启 `setDemoScene(true)` 和接触阴影。示例几何不依赖外部 DEM 或网络数据。

## 3. 复现步骤与证据

1. 在 `createGlobeDemoMesh()` 中生成示例网格。
2. 遍历索引三角形，计算几何叉积并与首顶点法线点积。
3. 修复前首个建筑面索引 `1536: [289, 290, 291]` 的点积为 `-461999.9956803916`，预期应为正值。
4. 扩展地形时检查 `terrainNormal()` 的输出：它返回了 ECEF 分量，而 `pushVertex()` 仍按 ENU 分量再次旋转，预期是只执行一次坐标变换。

## 4. 定位过程与根因

几何单测首先通过了地形规模和有限值检查，但外向 winding 检查在第一个建筑三角形失败。根因一是六组 `faceCorners` 只声明了法线方向，却没有按右手规则排列角点；根因二是地形法线函数与顶点写入函数的坐标空间契约不清晰，导致 ECEF 法线被重复旋转。两者都会直接进入主 G-buffer，因此不是仅影响调试数据的 CPU 问题。

## 5. 修复过程

在 `src/packages/preset-3d/src/globe-demo.ts` 中：

- 用固定 17×17 的解析 ENU 高程场构成有起伏的地表，并保留四栋确定性建筑作为 caster；地形不冒充 DEM 加载能力。
- 将 `terrainNormal()` 明确限定为归一化 ENU 导数法线，由 `pushVertex()` 统一执行一次 ENU→ECEF 旋转。
- 按六个外向面重排建筑角点，索引基准从当前顶点数组长度计算，删除失效的旧 `addPoint()` 路径。
- 把波长、振幅和网格尺寸提取为具名常量，保持 ECEF Float64 位置与 GPU Float32 法线的既有精度策略。

## 6. 修复验证与回归

已执行：

- `npx tsc --noEmit`：通过。
- `npm test -- tests/preset-3d/globe-demo.test.ts`：3 项通过，覆盖固定顶点/索引规模、有限且单位化法线、全部三角形外向 winding。

浏览器 WebGPU fixture 已增加对启用后实际 mesh 的顶点和索引规模断言；`node --experimental-websocket tests/browser/verify-globe-effects-api.cjs` 通过，实际启用的 mesh 为 385 顶点、1680 个索引，示例 draw 与接触阴影 draw 均通过，CDP GPU 错误列表为空。完整 `npm test` 通过 65 个文件、632 项测试。

## 7. 结论与后续状态

CPU 几何根因已修复并通过单测及原生 WebGPU 回归。该示例仍是效果验收用的固定解析地形和建筑，不等同于完整 DEM、TerrainLayer LOD/morphing 或 CSM caster 管线。
