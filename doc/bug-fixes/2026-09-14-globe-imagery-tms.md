# 本地 Natural Earth 影像行号与地理位置不一致

## 1. 问题概述

发现日期：2026-09-14。状态：已修复并验证。影响示例 App 和 Globe GPU 验收页使用的 Natural Earth 底图。北京低空斜视画面呈单色海洋；预期采样中国北部的陆地影像。与滚轮锚点修复独立，稳定后的图像仍复现。

## 2. 复现环境与前置条件

提交 `773f727`；Windows、Edge 153.0.4234.32、真实 Intel gen-12lp WebGPU。Vite 3010、CDP 9223，入口 `tests/browser/globe-depth.html`，1280×720、DPR 1。地理瓦片最大级别 2，固定 2026-06-21T04:00Z、暂停时钟；相机经纬度 (116.3974,39.9093)、海拔 1000m、pitch -30°、bearing/roll 0°。

## 3. 复现步骤与证据

1. 进入页面并设置上述相机。
2. 在 0.5、2、5、15 秒观察纹理就绪状态，截图并读回中心深度和经纬度。
3. 检查本地 `public/NaturalEarthII/2/6/1.jpg` 与 `tilemapresource.xml`。

四次观察的 6 个缓存瓦片均已就绪、loading=false、无加载/GPU/浏览器错误；中心 GPU 拾取在 (116.3974223,39.9351451)、深度 0.01486880891。画面持续为蓝色。实际请求的 `2/6/1.jpg` 内容是澳洲及周边海域，而本地 XML 声明 EPSG:4326、Origin 的纬度为 -90°。证据：[四次采样](../3d-effects/validation/s0-globe-ready/tms-before.json)、[稳定后截图](../3d-effects/validation/s0-globe-ready/tms-before.png)、[源元数据](../../public/NaturalEarthII/tilemapresource.xml)。

## 4. 定位过程与根因

内部 Geographic 网格按北至南编号；本地 TMS 资产按南至北编号。`globe-tiles.loadTileTexture` 直接把内部 y 替换进 URL，没有使用 L0 已有的 `tileUrl` 翻转约定；构造参数 `imagery.tmsFlipY=true` 还被显式拒绝。第 2 级共有 4 行，内部 (2,6,1) 应请求资产 (2,6,2)。第 0 级只有一行，太空初始画面正常，无法暴露错误。

## 5. 修复过程

L6 使用现有 L0 `createTileSource` 保存当前不可变数据源，替代单独的 URL 字符串；[loadTileTexture](../../src/packages/preset-3d/src/globe-tiles.ts) 调用 L0 `tileUrl`，不在预设层另写行号算法。内部缓存、祖先 UV 与网格坐标不变，只有请求 URL 根据数据源转换。保留空 URL/空源时不发请求的行为。

`Globe3DOptions.imagery.tmsFlipY` 和 `addImageryLayer({tmsFlipY})` 贯通构造、添加及移除后回退；默认 false 保持 XYZ 行为。`{-y}` 始终翻转一次，与 true 同用不会翻转两次。非布尔值在修改状态或初始化 GPU 前以 `CONFIG_INVALID_LAYER` 拒绝。删除此前针对 true 的不支持拦截，旧断言替换为接受和实际行为验证。App、深度及设备生命周期测试页的本地 Natural Earth 均明确配置 true。

保持既有请求代际检查：URL 在提交请求前计算，切源递增 generation；旧响应返回时关闭 bitmap，不写入新缓存。没有新 GPU 资源或依赖。新增测试就绪控制器等待资源和相机静止后，截取实际第 64 次提交；修复了旧截图仅按时间/帧数等待、未核对影像的问题。

验证中两次调整仅涉及测试条件：初始使用 2000000m 相机实际只加载 0 级瓦片，无法区分 TMS，因此改为原复现的 1000m；首次延迟全部旧响应占满既有 fetch 并发槽，改为延迟一个真实响应，保留其余槽位供替换源加载，并在新图像就绪后释放旧响应。正式请求和图像断言未降低。

## 6. 修复验证与回归

- `npx vitest run tests/camera/globe-capabilities.test.ts`：17 项通过，覆盖新支持的布尔标记、非法 JavaScript 输入及其余不支持接口的结构化错误。
- `node --experimental-websocket tests/browser/verify-globe-tms.cjs`：8 次资源稳定后的 GPU 截图通过，验证真实请求的 `2/6/2` 与 `2/6/1`、显式 `{-y}`、TMS/XYZ 两向回退、非法配置的原子性、旧响应延迟完成后截图逐字节不变、移除全部源后 cache=0 且不再发请求。[原始结果](../3d-effects/validation/s0-globe-ready/tms-results.json)。
- `node --experimental-websocket tests/browser/verify-globe-depth.cjs`：七个固定场景及既有真实深度、遮挡、拾取、阴影、Resize、取消、销毁回归全部通过。七张截图均已人工打开检查，源状态与实际第 64 帧计数见 [固定帧视觉记录](../3d-effects/validation/s0-globe-ready.md)。北京低空恢复陆地颜色，地球深度与几何位置保持原值。
- `node --experimental-websocket tests/browser/verify-planar-depth.cjs`：三张平面固定帧截图、Resize 和 50 次 App 模式切换通过，最后仅保留当前模式的一个设备，[本次记录](../3d-effects/validation/s0-globe-ready/mode-switches.json)。`node --experimental-websocket tests/browser/verify-globe-interaction.cjs`：TMS 源下 204 次滚轮和 80 次中键步骤、光标换位和天空回退全部通过，[本次交互记录](../3d-effects/validation/s0-globe-ready/interaction.json)。曾与模式切换脚本并行运行时，交互页等待首 30 帧超时；保持原断言，改为单页串行取证后完整通过，未将该次超时结果记为通过。
- `npm test`：38 个文件、440 项通过；`npm run build` 包含 TypeScript，通过；`npm run check:deps` 扫描 308 个 TS 文件无违规。
- `npm run check:bundle`：JS gzip 174.11kB / 350kB、CSS 5.38kB / 15kB，通过。单 chunk 仍有压缩前 500kB 提示；独立 preset 预算仍未单独计量。

本地底图最高级别 2，不提供米级影像细节；低空仍会接近单色，但现在采样的是正确地理位置。这一限制与 S3 内置示例几何分开验收。

## 7. 结论与后续状态

行号错配已解决并验证，资源稳定后的三维固定帧视觉证据已完成。S0 保持实施中，仍需完成最后的生产者/消费者一致性审计；后续全部效果、示例场景和性能验收未因此标记完成。
