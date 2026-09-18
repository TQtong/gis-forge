# Globe 云层与参考项目效果不一致

## 1. 问题概述

- 发现日期：2026-09-17
- 当前状态：阶段修复完成并已通过真实浏览器验证；后续云颜色历史和地表完整云层区间遮光已接入，完整云透射/距离重投影、云 Beer shadow map、云阴影历史 resolve 与参考级低空体积质感仍待后续阶段完成
- 影响模块：`src/packages/extensions/src/globe-cloud-pass.ts`、`src/packages/gpu/src/wgsl/style/globe-clouds.wgsl`、`src/packages/scene/src/globe-effects-state.ts`、`src/packages/scene/src/globe-effects-stats.ts`
- 用户可见影响：`http://localhost:3010/` 中的三维云效果与 `D:\my\explore\three-geospatial` 参考项目明显不一致，云层缺少参考实现的天气贴图、形状纹理和多层密度结构；公开统计中云 pass 已加载资源但单 pass `gpuMemoryBytes` 显示为 0，导致验收判断被误导。

预期行为：Globe3D 的云 pass 应使用本地复制的参考天气、shape、detail 和 turbulence 资产，按参考项目的 layer 参数、天气通道、形状侵蚀和密度剖面生成体积云，并在 `getEffectsStats().passes` 中报告该 pass 的真实资源占用。

实际行为：云 shader 仍保留程序 FBM 噪声路径和错误的精简 layer ABI，只上传高度、厚度、密度、覆盖四个数；`CloudLayerOptions.channel` 没有参与 GPU uniform，默认 layer 也缺少参考实现的 `shapeAmount`、`shapeDetailAmount`、`weatherExponent`、`shapeAlteringBias`、`coverageFilterWidth` 和 `densityProfile`。`collectGlobeEffectsStats()` 累加了 pass 资源字节数，但 `passSnapshot()` 没有把它复制到单 pass 快照。

## 2. 复现环境与前置条件

- 工作区：`D:\my\code\gis-forge`
- 参考项目：`D:\my\explore\three-geospatial`
- 入口：`http://localhost:3010/`
- 场景：默认 Globe3D，多云 preset，北京上空，固定时间 `2026-06-21T04:00:00Z`
- 浏览器：Codex 内置浏览器，WebGPU 可用
- 相关资源：`public/3d-effects/clouds/local_weather.png`、`shape.bin`、`shape_detail.bin`、`turbulence.png`、`orbital_clouds.webp`

## 3. 复现步骤与证据

1. 启动开发服务器并打开 `http://localhost:3010/`。
2. 观察默认三维场景的地球云层。
3. 对照参考项目 `packages/clouds/src/CloudLayer.ts`、`CloudLayers.ts`、`uniforms.ts` 与 `shaders/clouds.glsl`。
4. 运行 `tests/browser/globe-effects-api.html` 的效果 API fixture。

已确认的证据：

- 内置浏览器截图显示云层不明显，画面不像参考项目的体积云。
- 旧 fixture 只等待两帧，云资源加载较慢时会报 `status initializing, drawCallCount 0`。
- 当前 `GlobeEffectsPassStats` 类型没有 `gpuMemoryBytes` 字段，`tests/browser/globe-effects-api.html` 读取 `cloud?.gpuMemoryBytes` 得到 0。
- 参考项目默认云层包含四个 RGBA 天气通道、shape/detail/weather 参数和密度剖面；本项目此前只保留四个基础 float。

## 4. 定位过程与根因

排查从浏览器现象反向检查 GPU pass 状态和参考项目源码：

- `src/packages/extensions/src/globe-cloud-pass.ts` 已加载云资产，但 uniform ABI 仍只有 52 个 float，无法表达参考项目的完整 layer 模型。
- `src/packages/gpu/src/wgsl/style/globe-clouds.wgsl` 仍保留程序 FBM 噪声代码，天气贴图只按 layer index 读取 RGBA 分量，忽略 `CloudLayerOptions.channel`。
- 默认状态 `src/packages/scene/src/globe-effects-state.ts` 使用精简 layer 参数，且低/中云密度与参考默认不一致。
- `src/packages/scene/src/globe-effects-stats.ts` 的 `passSnapshot()` 漏掉 `state.gpuMemoryBytes`，所以总资源占用和单 pass 资源占用不一致。

根因是参考项目的多层云密度模型在移植时被压缩成了不可表达参考效果的最小 ABI，同时公开统计快照漏字段，导致画面与验收数据同时偏离真实状态。

## 5. 修复过程

已完成的改动：

- 扩展 `CloudLayerOptions`，加入参考项目的 `shapeAmount`、`shapeDetailAmount`、`weatherExponent`、`shapeAlteringBias`、`coverageFilterWidth` 和 `densityProfile`。
- 默认云层改为参考项目三层参数：低云和中云 `densityScale=0.2`，高云 `densityScale=0.003`，并补齐 shape/detail/weather 和密度剖面默认值。
- 云 pass uniform ABI 从 52 个 float 扩展为 108 个 float，分离 layer、shape、density profile、weather/channel、frame 和高度修正六组数据。
- WGSL 改为使用本地天气、shape、detail、turbulence 资产和参考式 coverage remap、shape altering、detail erosion、density profile。
- 增加轨道距离云层 LOD：使用参考 storybook 的 Blue Marble `clouds.webp` 作为低频天气覆盖输入，并在 20,000 km 预设下切换为已解析的球面云贴图合成，避免缺少 STBN/history resolve 时把体积步进结构暴露为点阵或纬向条纹。
- 修正 Blue Marble 云图的 equirectangular V 轴方向，确保 north-up 图片不会把极区云带映射到错误纬度。
- 修正云消光单位：shader 使用公里坐标，参考积分常量按 metre-scale 步长换算，避免 pass ready 但最终贡献近似为 0。
- 追加修正地表云影采样距离：旧路径在地表点沿太阳方向只走很短的固定步长，低太阳或厚云时会漏掉大部分云体；新路径按云层外半径求完整相交区间，并在有限步数内积分整个云体区间的 Beer-Lambert 透射，同时用地表法线限制夜侧误投影。
- `collectGlobeEffectsStats()` 的单 pass 快照补充 `gpuMemoryBytes`。
- 浏览器 fixture 改为有超时的状态轮询，等云 pass 真正 ready、draw 和报告资源后再继续断言。

## 6. 修复验证与回归

已执行并通过：

- `npx tsc --noEmit`
- `npm test -- tests/effects/globe-cloud-pass.test.ts tests/scene/globe-effects-state.test.ts tests/scene/globe-effects-stats.test.ts tests/camera/globe-capabilities.test.ts`：4 个文件、35 个测试通过。
- `npm test`：67 个文件、641 个测试通过。
- `npm run build`：生产构建通过，输出 `dist/assets/index-Bfktl0-I.js`，gzip 297.35 KiB。
- `npm run check:deps`：364 个 TypeScript 文件扫描完成，无层级依赖违规。
- `npm run check:bundle`：TOTAL JS gzip 297.3 KiB / 350 KiB，通过；TOTAL CSS gzip 5.5 KiB / 15 KiB，通过。

- Codex 内置浏览器重新打开 `http://localhost:3010/` 并切换到“多云”预设：主视口云层不再出现规则点阵和纬向条纹，状态栏显示 `Alt20000km`，帧率约 `128 fps`。
- Codex 内置浏览器对照关闭 `体积云`：点阵/条纹随云 pass 消失，确认问题来源于云 shader 而不是底图瓦片。
- Codex 内置浏览器运行 `tests/browser/globe-effects-api.html` 并点击 `Run effects API`：当前返回 `{"version":2,"baseDraws":11,"demoDraws":14,"restoredDraws":11,"cloudStatus":"ready","cloudDraws":2,"cloudPasses":2,"cloudBytes":15722244,"contactDraws":1,"csmDraws":2,"csmPasses":2,"demoVertexCount":385,"demoIndexCount":1680,"snapshotFrozen":true}`，CDP 捕获错误为空。云 draw/pass 增加来自后续接入的半分辨率颜色历史写回。
- 追加云影回归：`$env:TEST_BASE_URL='http://127.0.0.1:3010'; node --experimental-websocket tests/browser/verify-globe-physical-atmosphere.cjs` 通过，`physicalClouds()` 返回 `shadowDifference=0.483642578125`、`shadowMeanDarkening=0.007763593434183686`，证明只切换 `shadows.clouds` 会让有限 HDR 场景产生可测的地表暗化；同次回归仍保持 `zeroMax=0`、`shaftDifference=0.5037841796875` 和 `PASS: native physical atmosphere scenes and disposal`。

## 7. 结论与后续状态

本记录对应的阶段修复已经完成：当前已修复数据模型、GPU ABI、shader 采样、轨道默认视角可见性、统计漏字段、远景点阵/纬向条纹问题和过短地表云影采样；真实浏览器已经证明云层不再“执行但无效果”，也不再把轨道视角渲染成错误采样结构，云影开关也会改变有限 HDR 地表亮度。剩余限制是完整云透射/距离重投影、完整云 Beer shadow map、云阴影历史 resolve、多重散射和近地参考级绒状体积云质感尚未完成，不能把当前状态宣称为完整云系统最终验收。
