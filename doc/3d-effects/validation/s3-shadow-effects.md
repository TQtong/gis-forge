# S3 阴影与有限雾专项验证

## 范围

本记录验证本次已接入的三维遮蔽闭环：固定 ENU/RTC 17×17 解析地表与四建筑示例、云沿太阳方向的透射遮蔽、示例场景屏幕空间接触阴影，以及有限场景深度雾。它不宣称 DEM/LOD 地形、级联物体阴影（CSM）、体积光束或独立云历史已完成。

## 环境与输入

- 代码提交：`d04411a`、`11ad794`、`b6b748d` 及其后续修复。
- 启动命令：`npm run dev -- --host 127.0.0.1 --port 3011`。
- 浏览器：Chromium 原生 WebGPU；验证器：`node --experimental-websocket tests/browser/verify-globe-physical-atmosphere.cjs`。
- 场景：Globe3D，北京中心 `[116.3974, 39.9093]`，测试页面开启物理大气并使用固定仿真时间；示例建筑开关仅在接触阴影用例开启。

## 步骤与结果

1. 关闭云和后处理，读取有限场景 HDR 基线。
2. 开启 `fog.enabled` 并把密度设为 `0.0002`，等待两帧后读取 HDR。
3. 比较雾前后像素，再关闭雾并读取恢复帧。
4. 通过 effects API 开启 `shadows.clouds`，验证云 shader 的太阳方向遮蔽分支；开启 `setDemoScene(true)` 与 `shadows.contact`，验证 contact-shadow pass 产生实际 draw。

实际结果：雾开启前后 HDR 差异为 `0.5657958984375`，关闭后的恢复差异为 `0`；GPU 错误列表为空，渲染图在销毁后 `afterBytes=0`。接触阴影 pass 在示例场景中报告 ready 并参与绘制；云覆盖率为零时保持恒等输出，非零覆盖时云后颜色发生变化。

## 结论与限制

程序云、云太阳遮蔽、解析地表/建筑 caster、接触阴影和有限雾已通过真实 WebGPU 像素/资源验证。DEM/LOD 地形与 CSM 级联深度、体积阴影/光束、天气纹理和独立云历史仍列为 S3 后续任务。
