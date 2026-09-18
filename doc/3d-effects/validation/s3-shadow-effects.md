# S3 阴影与有限雾专项验证

## 范围

本记录验证本次已接入的三维遮蔽闭环：固定 ENU/RTC 17×17 解析地表与四建筑示例、云沿太阳方向的全外壳积分遮蔽、示例场景四级 CSM 与屏幕空间接触阴影，以及有限场景深度雾。它不宣称 DEM/LOD 地形、通用模型 caster、完整体积阴影、云 Beer shadow map 或风位移重投影历史已完成。

## 环境与输入

- 代码提交：`d04411a`、`11ad794`、`b6b748d` 及其后续修复。
- 启动命令：`npm run dev -- --host 0.0.0.0 --port 3010`。
- 浏览器：Codex 内置 Chromium 原生 WebGPU；交互夹具：`tests/browser/globe-effects-api.html`。
- 场景：Globe3D，北京中心 `[116.3974, 39.9093]`，测试页面开启物理大气并使用固定仿真时间；示例建筑开关仅在接触阴影用例开启。

## 步骤与结果

1. 关闭云和后处理，读取有限场景 HDR 基线。
2. 开启 `fog.enabled` 并把密度设为 `0.0002`，等待两帧后读取 HDR。
3. 比较雾前后像素，再关闭雾并读取恢复帧。
4. 通过 effects API 先读取关闭云影的 HDR，再开启 `shadows.clouds`，验证云 shader 从地表点穿过完整外层云壳的太阳方向 Beer-Lambert 遮蔽分支，并比较前后像素；开启 `setDemoScene(true)`、`shadows.objects` 与 `shadows.contact`，验证 CSM 深度/接收和 contact-shadow pass 产生实际 draw。
5. 在内置浏览器依次观察默认地球、关闭全部后处理的局部示例和“建筑阴影”预设，确认相机状态、解析地形/建筑材质以及效果恢复后的可辨识度；同时检查浏览器日志。

实际结果：雾开启前后 HDR 差异为 `0.5657958984375`，关闭后的恢复差异为 `0`；云影开启前后差异为 `0.483642578125`，平均地表暗化为 `0.007863642280852352`；既有 GPU 错误列表为空，渲染图在销毁后 `afterBytes=0`。最新 effects fixture 返回 `baseDraws=7`、`demoDraws=13`、`restoredDraws=10`、`contactDraws=1`、`csmDraws=2`、`csmPasses=2`、`demoVertexCount=385`、`demoIndexCount=1680` 和 `snapshotFrozen=true`，浏览器控制台无 `error` 或 `warn`。局部画面可清楚区分绿色解析地表和浅蓝建筑；建筑阴影预设状态栏已更新为约 `Alt2km / P-30° / B30°`。

## 结论与限制

程序云、云太阳遮蔽、解析地表/建筑 caster、四级 CSM 命令闭环、接触阴影和有限雾已通过真实 WebGPU 画面/资源验证。固定截图中的最终投影阴影对比仍需进入 S6 截图矩阵；当前云影是屏幕云积分中的全外壳地表遮蔽，还不是参考项目那样独立的深度/光学厚度 shadow map。DEM/LOD 地形、通用模型 caster、完整体积阴影/光束、云 Beer shadow map 和风位移重投影仍列为 S3 后续任务。
