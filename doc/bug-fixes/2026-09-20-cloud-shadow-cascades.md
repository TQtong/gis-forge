# 云 Beer 阴影缺少级联投射范围

## 1. 问题概述

- 发现日期：2026-09-20
- 当前状态：已修复并完成类型、测试、构建和真实 WebGPU 画面回归。
- 影响模块：`src/packages/extensions/src/globe-cloud-pass.ts`、`src/packages/gpu/src/wgsl/feature/cloud-frame.wgsl`、`src/packages/gpu/src/wgsl/style/globe-clouds.wgsl`。
- 用户反馈：GIS-Forge 的三维效果与 `D:\my\explore\three-geospatial` 完全不一致。
- 预期行为：云阴影应沿太阳方向写入多个尺度的 Beer 透射图，接收点按距离选择有效级联，避免地平线和远距离地表只使用一个相机局部贴图。
- 修复前行为：云 pass 只有一张半分辨率 `r16float` 阴影中间纹理，中心和范围随当前相机变化；远处接收点只能被钳制到同一张图的边缘，阴影出现范围错误和明显块状变化。

## 2. 复现环境与前置条件

- 入口：`http://localhost:3010/`。
- 模式：Globe 3D；“多云”或“建筑阴影”预设；启用“体积云”和“阴影”。
- 参考：本地 `D:\my\explore\three-geospatial\packages\clouds` 的渲染路径，包含 cascade array 的 Beer shadow pass、resolve 和历史资源。
- 修复前代码基线：`dbf1753` 之后的工作区版本。

## 3. 复现步骤与证据

1. 启动 `npm run dev -- --host 0.0.0.0 --port 3010` 并打开页面。
2. 选择 Globe 和“建筑阴影”，保持体积云与阴影开启。
3. 拖动相机从近地表移动到较远视距，再观察地表云影的覆盖范围和边缘。
4. 修复前的资源契约只暴露一个名为 `shadow` 的半分辨率纹理；参考项目文档图明确显示了多级 cascade array。

实际问题是阴影投影范围随相机整体缩放，远近接收点没有独立的采样尺度；预期是近处细节和远处覆盖同时稳定。

## 4. 定位过程与根因

1. `createGlobeCloudPass()` 的 `intermediateTextures` 只有一个 `shadow`，主 pass 的 bind group 只有一个 `cloudShadow`。
2. `updateUniforms()` 只写入一个 `shadowCenter` 和一个 extent，`cloudShadowSample()` 对所有接收点执行同一投影。
3. 参考项目的 shadow pass 使用 cascade array；因此单图方案无法表达近、中、远三种投影尺度，也无法满足远距离地表和局部建筑同时采样的要求。

## 5. 修复过程

1. 将 `CloudFrame` 的单个 `shadowCenter` 替换为三个 `shadowCascades` 行，每行存储太阳空间中心和方形范围。
2. 将云 pass 的中间纹理扩展为 `shadow0`、`shadow1`、`shadow2`，shadow render pass 一次写入三个 `r16float` color attachment；主云 pass 绑定三个阴影输入。
3. 以当前地理中心生成近、中、远三种范围，接收点按距级联中心的距离选择最细的有效级联，并对每张图保持硬件线性过滤。
4. 三张图使用同一帧、同一太阳方向和不同抖动偏移执行完整云层外壳 Beer 积分，保持三个级联之间的时间和天气一致性。
5. 将 uniform 大小、资源生命周期清理和 CPU 契约测试同步到新的 ABI。

## 6. 修复验证与回归

- `npx tsc --noEmit`：通过。
- `npm test -- tests/effects/globe-cloud-pass.test.ts`：通过，4 个测试通过。
- `npm run build`：通过，Vite 完成生产构建。
- `git diff --check`：通过；仅有 Git 报告工作区换行格式提示。
- 真实 WebGPU 浏览器（`http://localhost:3010/`）：通过。默认“多云”预设显示地球轨道云层；“建筑阴影”预设显示体积云、建筑和地表阴影；修复前出现的 `cloudSunUp` WGSL 参数错误已消失。控制台剩余的 404 是未提供 favicon，不影响效果 pass。

另外，在级联 shader 接入时发现 `cloudShadowCascadeOrigin()` 遗留了旧的 `cloudSunUp(sun)` 调用；该调用缺少太阳空间右轴参数，会使整个云管线编译失败。已同步改为 `cloudSunUp(sun, right)`，并在上述真实 WebGPU 回归中验证无 shader 编译错误。

## 7. 结论与后续状态

当前改动解决的是云 Beer shadow 的单图投影结构，尚不能代表完整三维特效套件已经完成。云历史风场重投影、完整体积阴影、真实多尺度后处理和最终六预设验收仍需继续按设计文档推进。
