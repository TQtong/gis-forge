# 体积云与参考场景视觉不一致

## 1. 问题概述

- 发现日期：2026-09-18
- 当前状态：分层积分、参考相位、云历史重投影、远景步长上限、半分辨率主射线解析和太阳空间 Beer 云影中间图已验证；参考项目的多级级联和通用 caster 仍在继续实现。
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
6. 已完成：将自定义高增益相位替换为参考默认的 `g=0.7/-0.2` 等权 HG 混合，加入八阶多重散射、powder 边缘项，并以不透明度权重计算云前沿距离。
7. 已完成：历史颜色/透射/距离按当前云前沿投影到上一帧 VP，并加入当前/上一帧风位移差；相机移动与时钟推进不再固定复用同一屏幕像素。
8. 已完成：主射线段限制为最长 200 km，详细采样步长限制为最长 1 km；避免掠射云壳用少量样本退化成平面，同时保留空域跳步。
9. 已完成：增加半分辨率 `r16float` Beer 云影中间图。独立 shadow render pass 沿太阳方向积分云层透射，再由主云 pass 采样并调制地表日照；云主 pass 不再对每个全分辨率像素重复执行同一段云影积分。
10. 已完成：主云射线改为半分辨率目标（medium=0.5 edge scale），全分辨率解析 pass 使用云透射和带符号的散射残差恢复到底图；带符号残差保留主 pass 的地表云影调制，解析输出最终钳制到非负 HDR。云历史直接接收半分辨率颜色/透射/距离，避免先全分辨率积分再无效下采样。
11. 已完成：Beer 云影 pass 改为局部太阳空间正交 footprint。shadow texel 由太阳切平面上的世界点生成，接收像素按同一切平面投影回采样；纹理采样使用硬件线性过滤，避免半分辨率阴影块状化。
12. 待完成：将单个局部 footprint 扩展为参考项目的三级级联 sun-space Beer shadow map，并继续补齐完整体积阴影和通用地形 caster。

## 6. 修复验证与回归

本步已执行：

- `npm test -- tests/effects/globe-cloud-pass.test.ts tests/components/effects-presets.test.ts tests/preset-3d/globe-demo.test.ts`：3 个文件、11 个测试通过。
- `npx tsc --noEmit`：通过。
- `git diff --check`：通过。
- 真实 WebGPU 浏览器：建筑阴影预设在覆盖率 0.2 下保留建筑与地表；覆盖率 0.5 不再出现此前由重复积分造成的完全均匀白幕，但仍有过度发白，证明还存在后续光学模型问题；日落预设仍呈二维铺片。
- 浏览器控制台：本步观察无持续 GPU/Shader 错误。
- 参考相位修改后的真实 WebGPU 浏览器：覆盖率 0.5 的整屏白幕进一步变为可见的灰白云体与内部边缘，建筑轮廓保持可见；日落场景仍受近水平视角和缺少 Beer 云影影响，不能视为参考 Fuji 画面等价。
- 历史重投影后的真实 WebGPU 浏览器：建筑阴影场景在覆盖率 0.2 下云体稀疏、地表阴影和建筑保持稳定；覆盖率 0.5 下云体出现连续体积边缘且建筑仍可见；浏览器日志无 error/warn。
- 步长上限后的真实 WebGPU 浏览器：日落和建筑阴影中的云边缘不再是连续平面带；部分掠射视角云 pass GPU 时间明显升高，说明还需要独立 Beer shadow map 降低重复光线积分成本。
- `node tests/browser/verify-globe-physical-atmosphere.cjs`：通过，输出 `PASS: native physical atmosphere scenes and disposal`；GPU 错误为空，低/中/高质量和零覆盖率路径均完成。
- 半分辨率主云真实 WebGPU 回归：云 pass 实际为 4 个 draw/render pass（shadow、primary、resolve、history）；`effectDrawCalls=7`（含物理大气、光学和 TAA），质量成本低/中/高的云 GPU 中位数为 `0.277504/0.564224/1.0496 ms`（同一原生 Chromium/adapter，受驱动时间量化影响）。
- Beer 云影通道验证：云 pass 实际统计为 3 个 draw/render pass（shadow、主云、history），日间云影差异 `shadowDifference=0.2008056640625`、平均地表暗化 `shadowMeanDarkening=0.008504423129337805`；低/中/高质量中位 GPU 时间分别为 `4.678656/4.831232/11.727872 ms`。
- Beer 云影真实画面：建筑阴影预设显示了随云体移动的地表暗斑，云体边缘不再只依赖主 pass 内的全分辨率光线积分；控制台无持续 GPU/Shader 错误。
- 太阳空间 Beer 云影真实画面：建筑阴影预设的暗斑随太阳方向固定在地表世界位置，半分辨率边界经线性采样后连续；控制台无持续 GPU/Shader 错误，云 pass 仍受阴影积分成本限制。

## 7. 结论与后续状态

当前不能宣称已达到参考项目完整视觉效果。本步解决了重叠层重复积分、过强相位白幕、固定屏幕历史拖影、掠射段过大步长、全分辨率重复云影积分、低分辨率主云只做历史下采样以及屏幕空间云影漂移；当前 Beer 图仍是单 footprint 的半分辨率近似，参考项目的三级级联、PCF/时域阴影和通用地形 caster 仍按 `doc/3d-effects/04-clouds-and-shadows.md` 继续实现。
