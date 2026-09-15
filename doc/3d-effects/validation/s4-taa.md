# S4 TAA、LUT 与中间视图专项验证

## 范围

本记录验证生产 `globe-taa` 和 `globe-optics` EP5 的投影抖动、历史路由、HDR 光学、运行时 identity/Hald 3D LUT 以及颜色/深度/法线/运动向量调试视图。真实级联阴影/LUT 切片源和完整多尺度滤镜不在本次结论内。

## 环境与输入

- 代码提交：`7c9fcb9`、`76b3796`、`1a291d8`、`d6d58c2` 及其后续修复。
- 启动命令：`npm run dev -- --host 127.0.0.1 --port 3011`。
- 浏览器：Chromium 原生 WebGPU；验证器：`node --experimental-websocket tests/browser/verify-globe-physical-atmosphere.cjs`。
- 生产画布使用测试页面固定物理尺寸和 pixel ratio；TAA 用固定 Halton `(2,3)` 序列，调试视图一次只选择一个。

## 步骤与结果

1. 在 `postprocessing.taa=true` 下等待历史 pass ready，读取静止场景连续帧；确认投影抖动只进入渲染相机，查询/瓦片仍使用未抖动矩阵。
2. 切换 TAA、改变场景版本并恢复，比较关闭、开启和历史失效后的 draw/像素结果。
3. 开启曝光、ACES、滤镜和 identity LUT，读取光学输出；关闭调色后确认 identity LUT 不改变像素。
4. 选择 `depth` 调试视图并读取输出，确认视图来自当前帧实际中间附件而非上一帧缓存。

实际结果：静态 TAA 差异为 `0.00390625`，非有限像素数为 `0`；TAA 关闭/恢复的 draw 计数为 `1/2`，首个历史资源约 `36864064` bytes。调试深度视图与正常输出差异为 `0.6444168090820312`，说明选择真实附件；内嵌 level-2 Hald PNG 的 `lutDifference=2`，证明异步解码和 3D 纹理替换已发生。物理大气/后处理专项最终 `gpuErrors=[]`，销毁后的 `afterBytes=0`。

## 结论与限制

TAA 历史、HDR 光学、运行时 identity/Hald 3D LUT 和生产中间视图已通过真实 WebGPU 验证。`colorGrading.lutUrl` 加载失败会保留上一份有效纹理并经 EP5 生命周期报告；debug 的 `shadow`/`atmosphere-lut` 是当前深度/诊断显示，不等同于真实 CSM 或物理 LUT 切片，后续需单独接入真实源。
