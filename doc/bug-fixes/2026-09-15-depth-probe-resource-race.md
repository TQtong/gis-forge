# 深度回归资源检查与后台影像上传竞态

## 1. 问题概述

2026-09-15，状态：已修复并验证。执行 S1 渲染统计的深度回归时，阴影测试的 `resourceDelta === 0` 断言得到 524288。该检查使用生产 Globe 的共享资源计量，将测试期间新到达的影像算作阴影资源泄漏。

## 2. 复现环境与前置条件

代码基线 `6e94364` 加当前渲染统计工作区；Windows，Edge 153.0.4234.32，Intel gen-12lp 原生 WebGPU。开发服务 3011、CDP 9223，入口 `tests/browser/globe-depth.html`，物理尺寸 1280×720、DPR 1。场景为北京上空 20000000 米、bearing 0°、pitch −90°，固定 UTC `2026-06-21T04:00:00Z`，本地 Natural Earth 影像。

## 3. 复现步骤与证据

1. 设置 `TEST_BASE_URL=http://127.0.0.1:3011`，运行 `node --experimental-websocket tests/browser/verify-globe-depth.cjs`。
2. 原脚本只等待 Globe ready 和十帧后开始资源探测；首次本次运行在阴影资源差值断言失败，实际 524288，期望 0。暖缓存诊断再次运行得到 0，提示存在时序依赖。
3. 为确定原因，在新页面中暂缓真实 Natural Earth fetch 响应的交付；等待上述 ready 条件，开始 `probeShadowDepth()` 后释放响应。GPU 编码、图片内容和上传均使用真实实现。
4. 再次得到差值 524288；比较资源条目，新增项恰为 `Globe3D:tileTex:0/1/0` 和 `Globe3D:tileTex:0/0/0`，各 262144 字节，没有其他新增项和 GPU 错误。[诊断数据](../3d-effects/validation/s1-render-statistics/shadow-delayed-imagery.json) 保存前后完整条目。

## 4. 定位过程与根因

`ready()` 表示基础 GPU 管线就绪，不保证异步底图上传完成。`probeShadowDepth` 在共享 tracker 上比较总字节数，异步读回期间 RAF 继续运行，底图可同时进入缓存。十帧等待不能作为资源稳定条件。问题属于测试前置条件，不能通过放宽零泄漏断言处理。

## 5. 修复过程

执行各资源探测前复用已有 `beginGlobeVisualCapture`：所有底图就绪、状态稳定 500 ms 后再完成 64 次真实提交并暂停 RAF。明确检查图像加载状态、64 帧和 RAF 已暂停，并等待原生队列完成。随后保持原有全部深度、阴影、拾取和零资源差值断言。后续七个场景截图和交互按既有入口恢复渲染。

## 6. 修复验证与回归

修改后的 `node --experimental-websocket tests/browser/verify-globe-depth.cjs` 完整通过。[原始结果](../3d-effects/validation/s1-render-statistics/globe-depth.json) 保存 initialCapture 的资源稳定状态与 64 帧记录；阴影与拾取 resourceDelta 为 0，最终 buffers/tracker/entries 全部为 0。近远深度、极小正深度、阴影级联与偏置、读回取消、鼠标交互及 Resize 均保留原断言并通过。

七个固定场景均成功拾取与反投影，误差低于 0.1 像素；[截图哈希比较](../3d-effects/validation/s1-render-statistics/visual-comparison.json) 与前一份生产 EP5 基线全部一致。类型和生产构建通过；未修改生产深度或资源代码。

## 7. 结论与后续状态

已通过受控响应延迟确认后台影像上传导致原误报，修复后完整回归通过。修复只收紧测试启动条件，生产资源释放语义和零泄漏要求保持不变。
