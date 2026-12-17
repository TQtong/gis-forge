# 统一工作台模式切换期间三维特效误用平面帧

## 1. 问题概述

- 发现日期：2026-12-17
- 状态：已修复并验证
- 影响模块：`MapFull.renderWorld`、统一工作台三维特效接入
- 用户可见影响：从 2.5D 点击 3D 后，画面会进入“地图渲染中断”，错误为 `Expected a perspective WGS84 orbit frame.`。
- 预期行为：三种模式通过按钮切换，共用同一个场景。过渡期间不应提交不完整投影给三维后处理，过渡结束后应恢复地球渲染。

## 2. 复现环境与前置条件

- 代码版本：修复前的统一工作台接入工作区
- 启动命令：`npm run dev -- --host 127.0.0.1 --port 3010`
- 入口：`http://127.0.0.1:3010/`
- 环境：Windows、支持 WebGPU 的 Chrome、1280 × 720 视口、设备像素比 1
- 初始视图：WGS84 `[116.3974, 39.9093]`，zoom `2.25`，初始模式 3D
- 图层：Bing Maps Aerial 在线栅格、Natural Earth 地理栅格、Cesium quantized-mesh 地形

## 3. 复现步骤与证据

1. 打开统一工作台，等待右侧“三维特效”面板和 Bing Maps Aerial 出现。
2. 点击顶部 `2D`，等待平面影像显示。
3. 点击顶部 `2.5D`，等待状态栏变为 `P45.0°`。
4. 点击顶部 `3D`。

修复前实际结果是全屏错误面板，文本为 `Expected a perspective WGS84 orbit frame.`。2D 和 2.5D 单独显示正常。

## 4. 定位过程与根因

`MapFull.setMode` 会立即把目标模式写入 `this.mode`，随后由 `UnifiedView` 在约 700 ms 内逐帧把 `pose.perspective` 和 `pose.curvature` 从平面值插值到完整地球值。`renderWorld` 原先只检查 `this.mode === '3d'`，因此在过渡第一帧就把仍为平面/混合投影的 `CameraState` 和 `UnifiedOrbit` 传入 `UnifiedEffects.render`。三维效果管线要求完整的透视 WGS84 轨道，遂按契约抛出错误。

该错误发生在异步世界帧完成回调中，错误被统一错误处理器传播到工作台，所以用户看到的是渲染中断。

## 5. 修复过程

在 `src/packages/preset-full/src/map-full.ts` 增加完整地球帧门槛。只有同时满足目标模式为 3D、ViewMorph 已停止、`pose.perspective === 1` 和 `pose.curvature === 1` 时，才提交 `UnifiedEffects.render`。过渡帧继续由统一世界渲染器绘制，过渡完成后 `redraw` 会触发完整地球帧，三维特效正常接管。

该判断还覆盖 3D 切回 2D 或 2.5D 的反向过渡，避免旧的异步帧在模式改变后再次提交。

## 6. 修复验证与回归

- `npx tsc --noEmit`：通过
- `npm run check:deps`：通过，扫描 402 个 TypeScript 文件，无层级违规
- `npm run build`：通过
- 浏览器真实操作：3D → 2D、2D → 2.5D、2.5D → 3D，三次按钮切换均恢复画面，错误面板未出现
- 修复后的状态栏：2.5D 显示 `P45.0°`，3D 显示 `P0.0°`
- 修复后的三维画面：同一 Bing Maps Aerial 图层继续显示在球体上，右侧特效面板保持可操作

## 7. 结论与后续状态

问题已解决。统一场景的按钮切换和三维后处理现在遵循同一投影生命周期。浏览器验证未覆盖低端 GPU 降级路径，现有 `UnifiedEffects` 的自适应策略仍按项目原有配置执行。
