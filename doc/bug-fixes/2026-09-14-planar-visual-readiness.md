# 平面场景截图未等待影像就绪

日期：2026-09-14。状态：已修复并验证。影响 `verify-planar-depth.cjs` 的 S0 视觉验收，未发现需要修改生产深度的故障。

## 1. 问题与环境

基线 `200f99f`，Windows、Edge `153.0.4234.32`、Intel `gen-12lp` 真实 WebGPU，非回退适配器。Vite 3010、专用 Edge CDP 9223，测试仅创建和关闭自己的页面。

场景入口为 [terrain25d.html](../../tests/browser/terrain25d.html)，中心 `[115.96,40.46]`、zoom 13、pitch 65°、bearing 0°、1280×720、DPR 1。数据为入口中的 OSM 和 Cesium Terrain，地形夸张 1.8，需要远端网络可达。本次只验证已有 2.5D 地形路径，不扩大本项目三维地形范围。

## 2. 复现步骤与证据

1. 启动 Vite 和专用 WebGPU 浏览器，执行 `node --experimental-websocket tests/browser/verify-planar-depth.cjs`。
2. 旧 runner 等待地形 `loadingCount=0` 和至少 64 帧，却没有等待影像。在实际截图时，影像仍有 6 个请求在途，远处出现未覆盖区域。旧图保留在 [先前 65° 截图](../3d-effects/validation/s0-planar/terrain65.png)。
3. 保持同一中心、zoom、pitch、bearing 不变，另开独立页面观察 60 秒，记录真实 fetch 与生产图层状态，不改变请求或 GPU 输出。
4. 第 4 秒地形和影像 loadingCount 均为 0，网络无在途请求，远景覆盖恢复；到第 60 秒的 15 次观察中资源计数保持稳定，无请求失败或浏览器异常。见 [观察数据](../3d-effects/validation/s0-planar-ready/readiness-polls.json)。

## 3. 定位与根因

深度专项原先只验证实际附件、管线和读回，截图等待条件只涉及地形；该条件不能证明影像已经准备完成。等待影像后，未修改生产几何或深度实现，远景纹理即恢复，因此不能将旧图的空白判为反向投影或剔除错误。

影像淡入和地形高度过渡还需要时间。只增加一次 `loadingCount=0` 读取也不足以建立稳定图像，必须同时观察资源和相机高度，稳定后再开始固定帧序列。

## 4. 修复过程

- 新增测试辅助 [planar-visual.js](../../tests/browser/planar-visual.js)，在真实 `postrender` 事件上检查地形 ready、地形/影像加载数为零以及可见影像存在。
- 资源统计、目标高程及相机高度连续 500 ms 不变后开始计数，覆盖当前 300 ms 影像淡入和 250 ms 高度过渡；任何变化重新等待并清零序列。
- 在稳定后的第 64 个实际提交帧，调用同一 Map 的测试可访问 `_stopFrameLoop` 取消下一帧，保存当前 GPU 输出。截图时断言 `captureFrame=64`、两类 loadingCount 均为零。
- 后续场景通过 `_startFrameLoop` 恢复同一生产循环，Resize 前也恢复；没有替换 Shader、几何、纹理、深度或绘制结果。
- 保留旧深度记录及截图，新证据单独保存。该修复没有修改生产渲染代码，也没有添加依赖。

## 5. 验证与视觉检查

已执行原 runner，全流程通过。真实 [运行结果](../3d-effects/validation/s0-planar-ready/results.json) 包含：

| 场景 | 深度中心值 | 地形 / 影像在途数 | 固定帧 | 视觉检查 |
| --- | --- | --- | --- | --- |
| zoom 13、pitch 65°、bearing 0° | 0.009663637727499008 | 0 / 0 | 64 | 远景影像覆盖恢复，山地与近处道路连续 |
| zoom 13、pitch 85°、bearing 180° | 0.00999413337558508 | 0 / 0 | 64 | 地形轮廓连续，背景位于地形之后 |
| zoom 15、pitch 0°、bearing 270° | 0.009242232888936996 | 0 / 0 | 64 | 俯视地表完整，无错误深度覆盖 |

三张 1280×720 截图均已逐张查看：[65°](../3d-effects/validation/s0-planar-ready/terrain65.png)、[85°](../3d-effects/validation/s0-planar-ready/terrain85.png)、[俯视](../3d-effects/validation/s0-planar-ready/terrain-low.png)。每个场景准备后的安静时间至少 500 ms，截帧序列约 400 ms；不是仅延迟固定秒数后碰巧截图。

Resize 至 960×600、实例移除、50 次真实主应用模式切换继续通过；结束时仅当前设备和附件存活，无 WebGPU 或浏览器异常。深度值和可见资源来自实际生产调用，未使用模拟像素。`git diff --check` 和文档链接检查通过。

本次仅修改测试辅助及记录，未重复无关生产构建或数学单测；生产门禁最近一次结果见 [模板修复记录](./2026-09-14-stencil-reversed-depth.md)。本地远程资源响应会影响等待时长，等待超时仍作为失败报告，不降低就绪条件。

## 6. 结论

原先尚未确认的平面远景空白已确定为截图过早，并已补齐稳定视觉证据。此记录关闭 S0 的该项平面视觉缺口；S0 整体还需三维固定场景、交互及最终审计，S1–S6 不因此提前完成。
