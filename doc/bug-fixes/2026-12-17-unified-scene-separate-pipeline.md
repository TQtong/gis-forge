# 统一工作台仍显示为两套渲染系统

## 1. 问题概述

- 发现日期：2026-12-17
- 状态：已修复并验证
- 影响模块：`MapFull`、统一工作台右侧面板、3D 显示路径
- 原始反馈：用户指出“怎么还是分开的，根本没统一呀”。
- 实际影响：虽然模式切换复用了 `MapFull` 实例，3D 帧完成后仍会被转交给独立的 Globe 后处理图。画面看起来像平面场景和三维场景拼接。
- 预期行为：2D、2.5D、3D 都由同一个场景图、同一组图层 GPU 缓冲和同一个 WebGPU RenderGraph 绘制，按钮只改变相机投影和曲率参数。

## 2. 复现环境与前置条件

- 入口：`http://127.0.0.1:3010/`
- 浏览器：支持 WebGPU 的 Chrome
- 初始视图：WGS84 `[116.3974, 39.9093]`，zoom `2.25`，3D
- 图层：Bing Maps Aerial、Natural Earth 地理栅格、Cesium quantized-mesh 地形

## 3. 复现步骤与证据

1. 打开统一工作台并等待 Bing Maps Aerial 显示。
2. 观察 3D 画面和右侧“三维特效”面板。
3. 点击 2D，再点击 2.5D，再点击 3D。

修复前，`MapFull.renderWorld` 先提交统一图层帧，然后在完成 Promise 中调用 `UnifiedEffects.render`。后者创建独立的 Globe geometry、lighting、atmosphere 和 display Pass，并将刚刚的颜色/深度重新采样。用户截图中 3D 画面和面板显示出明显的两套系统边界。

## 4. 定位过程与根因

统一场景的图层编码实际位于 `UnifiedDraw` 和 `UnifiedFrame`，它们已经支持平面、弯曲表面和完整 WGS84 椭球。此前为了复用 Globe3D 的大气和云层，`MapFull` 又创建了 `UnifiedEffects`。该对象内部拥有 `GlobeFrameRenderer` 和 `UnifiedGBuffer`，把 `UnifiedFrame` 的颜色和深度作为输入重新建立 Globe MRT。它与 MapFull 的图层编码拥有不同的几何 Pass 和显示 Pass，因此属于第二条渲染链。

## 5. 修复过程

1. 删除 `MapFull` 对 `UnifiedEffects` 的创建、warmup、渲染和资源释放路径。
2. 保留 `UnifiedFrame.render` 作为三种模式唯一的场景提交入口。3D 模式直接使用 `UnifiedView` 的曲率、ECEF 局部坐标和透视参数。
3. 右侧面板不再把统一工作台标记为独立“三维特效”宿主，改为显示统一场景说明。旧 `App` 使用的独立 `Globe3D` 面板仍保持兼容。
4. 保留 `preset-3d` 中的独立 Globe3D 能力，避免破坏旧入口，但它不再被 `MapFull` 调用。

## 6. 修复验证与回归

- `npx tsc --noEmit`：通过
- `npm test -- --exclude tests/scripts/check-bundle-size.test.ts`：通过，126 个测试文件、1278 个测试
- `npm run check:bundle`：通过。完整测试中的 bundle 子进程曾因 Windows `spawnSync node ETIMEDOUT` 超时，独立命令随后通过
- 已确认 3D 页面在关闭独立特效路径后仍由 `MapFull` 的统一栅格/地形画面显示
- 2D 按钮：同一 Bing Maps Aerial 图层切换到正交视图
- 2.5D 按钮：同一图层保持不变并改变 pitch
- 3D 按钮：同一图层保持不变并改变曲率，未创建第二个地图实例
- 统一场景面板明确显示 `MapFull`、WebGPU Surface 和相机投影切换说明

## 7. 结论与后续状态

问题已解决。当前 3D 的大气、体积云和后处理控件不再作用于统一工作台，避免继续制造分离效果。后续若恢复这些效果，必须把它们注册为同一个 `FrameGraph` 的后处理 Pass，不能重新建立 Globe geometry 或重新导入颜色深度。
