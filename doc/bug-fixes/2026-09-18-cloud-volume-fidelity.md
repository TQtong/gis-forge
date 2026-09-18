# 体积云与参考场景视觉不一致

## 1. 问题概述

- 发现日期：2026-09-18
- 当前状态：分层积分修复已验证；光照、云影和风位移仍在继续实现。
- 影响模块：`src/packages/gpu/src/wgsl/style/globe-clouds.wgsl`、`globe-clouds` EP5。
- 用户可见影响：云层虽然能显示，但主要呈现为白色薄片/条带，缺少参考项目中的厚度、内部阴影、银边和云前沿深度；建筑阴影场景与 `D:\my\explore\three-geospatial` 的 Fuji 参考画面差异明显。
- 预期行为：云层应由天气、形状和细节纹理形成连续体积，并用太阳光、天空光、Beer--Lambert 消光和能量守恒积分形成有层次的云体。

## 2. 复现环境与前置条件

- 修复前提交：`faa7e39`。
- 启动命令：`npm run dev -- --host 0.0.0.0 --port 3010`。
- 浏览器：Codex 内置 Chromium，原生 WebGPU。
- 入口：`http://localhost:3010/`。
- 模式：Globe 3D；建筑阴影预设为 `alt=1500 m`、`bearing=30°`、`pitch=-30°`；中档质量。
- 参考项目：`D:\my\explore\three-geospatial\packages\clouds`，参考图像为其 `packages/clouds/docs/fuji.jpg`。

## 3. 复现步骤与证据

1. 打开本地 GIS-Forge 页面并等待 Globe 初始化。
2. 点击“三维特效 → 建筑阴影”。
3. 保持体积云、物理大气和光束开启，观察主视口。
4. 对比参考项目 Fuji 画面。

修复前浏览器截图显示：建筑和地形可以出现，但云层主要是顶部和地平线附近的高亮白片，缺少参考画面的深色底部、云内衰减和多层体积边界。控制台无持续 GPU 错误，因此问题是着色器积分模型而不是资源加载失败。

## 4. 定位过程与根因

1. 对照参考 `clouds.frag`，确认参考实现包含 `MediaSample`（密度权重、散射、消光）、Heney--Greenstein/Draine 相位、多重散射近似、太阳/天空辐照度、空域跳步和能量守恒解析积分。
2. GIS-Forge 原实现虽然使用相同天气/shape/detail/turbulence 资产，但 `cloudMarchSegment()` 使用固定步长，命中密度后用固定 RGB 和经验相位直接累加，未使用介质散射/消光分离，也未计算加权云前沿距离。
3. 固定步长在低覆盖区域仍消耗完整预算，并将稀疏样本累积成白色薄层；固定颜色无法表达太阳方向、云高和天空光差异。
4. 诊断同时确认相机相对光学球中心已经在 CPU 侧校正，云积分需要继续保持公里单位和反向深度契约，不能改回绝对 ECEF 单精度。

## 5. 修复过程

本次修复沿现有 ShaderAssembler/EP5 链路分步完成：

1. 已完成：将云密度采样转换为介质样本，显式产生散射系数、消光系数和层权重。
2. 已完成：增加 HG 相位、高度相关太阳/天空辐照度；太阳遮蔽仍复用现有沿光线 Beer 透射。
3. 已完成：在空域按覆盖/形状结果扩大步长，命中云体后恢复受控步长；命中云体的样本使用 `(radiance - radiance * transmittance) / extinction` 解析积分，保持能量守恒。
4. 已完成：按有限云层外壳分别积分，并把主射线介质限制到当前层，避免低层/中层重叠区在每个 shell pass 中重复累加。
5. 已完成：保持 `coverage=0`、空层、地球/场景深度裁剪、NaN/负区间和质量预算边界。
6. 待完成：参考实现的多重散射八阶近似、Beer 云影图、风位移重投影及完整体积阴影。

## 6. 修复验证与回归

本步已执行：

- `npm test -- tests/effects/globe-cloud-pass.test.ts tests/components/effects-presets.test.ts tests/preset-3d/globe-demo.test.ts`：3 个文件、11 个测试通过。
- `npx tsc --noEmit`：通过。
- `git diff --check`：通过。
- 真实 WebGPU 浏览器：建筑阴影预设在覆盖率 0.2 下保留建筑与地表；覆盖率 0.5 不再出现此前由重复积分造成的完全均匀白幕，但仍有过度发白，证明还存在后续光学模型问题；日落预设仍呈二维铺片。
- 浏览器控制台：本步观察无持续 GPU/Shader 错误。
- `node tests/browser/verify-globe-physical-atmosphere.cjs`：需在本步提交后再次执行，作为下一步的联动回归。

## 7. 结论与后续状态

当前不能宣称已达到参考项目完整视觉效果。本步只解决了重叠层的重复积分；覆盖率 0.5 的过度发白和高空铺片仍未解决。独立云 Beer shadow map、风位移重投影、参考多重散射及通用地形 caster 仍按 `doc/3d-effects/04-clouds-and-shadows.md` 继续实现。
