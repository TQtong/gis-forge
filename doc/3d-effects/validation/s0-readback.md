# S0 — 托管深度读回与帧绑定

日期：2026-09-14。状态：Globe 生产读回专项通过；S0 整体尚未完成。本记录与修复一起提交，精确版本按 Git 历史追溯。前置主绘制改造为 `2f8e180`。

## 实际环境与复现

Windows、Edge 153.0.4234.32、Intel gen-12lp 硬件 WebGPU。Vite 地址为 `http://127.0.0.1:3010`，测试浏览器配置位于 `artifacts/depth-browser.local`，与构建输出隔离。运行 `node --experimental-websocket tests/browser/verify-globe-depth.cjs`，输入及七场景沿用 [主绘制记录](./s0-globe-main-path.md)。

脚本在 error scope 内重放旧 1×1 深度复制，真实设备拒绝并报告未覆盖整个 depth32float 子资源。新生产路径使用 TextureManager / BufferPool / GPUUploader，无 L6 暂存分配。源附件先提交复制，再异步映射并截取所需像素。原始证据见 [s0-readback.json](./s0-readback.json)。

## 已执行断言

| 检查 | 实际结果 |
| --- | --- |
| 同一附件的两条读取路径 | 生产 uploader 的单像素结果与完整附件直接读回完全一致 |
| 极小深度 | `0.000009999999747378752` 保留为有效几何 |
| 五类非法矩形 | 负坐标、小数坐标、零宽度、NaN、越界均为 `GPU_READBACK_FAILED` |
| 颜色矩形及行填充 | 3×2 已知输入提取 2×2 区域，返回的 16 字节逐项一致 |
| 读取中取消 | 返回 `GPU_READBACK_CANCELLED`；缓冲分配量恢复到读取前 |
| 七场景 GPU 拾取 | 经纬高均有限，投影回到实际采样的半像素中心，误差小于 0.1 px |
| 读取中切相机 | 先复制旧帧，再渲染新相机，完成后的经纬高与原帧结果一致 |
| 读取中 Resize | 新附件宽度 840，挂起拾取仍与旧帧结果一致 |
| Surface 获取失败 | 注入获取失败后未提交新帧，拾取仍使用旧帧矩阵与深度，结果逐项相同 |
| 销毁中取消 | Promise 以取消码拒绝，BufferPool 分配量、MemoryTracker 字节和条目均为 0 |
| 运行异常 | 无未捕获 WebGPU 验证错误及浏览器异常 |

Resize 用例最初检查用于“下一帧重建”的 `depthW` 缓存标记，ResizeObserver 会在异步等待期间把它置 0。测试改为检查实际 `depthTexture.width`，并继续验证旧帧拾取与 GPU 错误，避免把调度标记等同于资源尺寸。相机与 Resize 的精确时序测试停止自动 RAF 后显式推进生产 `_renderFrame`，没有替换渲染实现。

## 工程检查与适用边界

`npx tsc --noEmit`、`npm test`（31 文件 / 330 项）、`npm run check:deps`、`npm run build` 和 `npm run check:bundle` 已通过。构建全 JS gzip 约 169.9 kB，应用预算 350；CSS gzip 约 5.4 kB，预算 15。既有压缩前 500 kB chunk 提示仍在，未放宽阈值。独立预设分包预算仍未由当前脚本单独验证。

这是按请求触发的异步读取，不在帧循环中复制整个深度附件；每次调用拥有独立暂存资源。当前先确保 WebGPU 复制合法性和生命周期，尚未测量高频拾取性能；后续 HDR/时域管线可通过受控 GPU 像素提取减少拷贝量，不能改变这里的背景、精度、帧绑定与错误契约。

S0 仍需核对通用 PickingEngine 的普通射线端点和错误处理、阴影投影/比较/偏移、其他模式深度及规范同步。本记录不能替代这些检查，也不作为大气、云或后处理已完成的证据。
