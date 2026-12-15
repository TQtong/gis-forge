# WebGPU 初始化失败时预设和主页误报就绪

## 问题及环境

2026-12-15，现状分析第 5.4 节。报告基线 5b74ac1，复测 d120825。Windows，Node 22，使用模拟 DOM 与设备边界，Map2D、Map25D 视口 1024 × 512 CSS px，DPR 1，中心 [0°, 0°]，zoom 1，pitch、bearing 为 0，不依赖底图或网络。主页的 3D 失败分支也在影响范围内。

## 复现步骤

1. `npm run dev` 进入首页。在 WebGPU 存在、所有适配器请求均返回 null 的环境中创建预设，订阅 load、idle、error 并等待 ready。
2. 检查 loaded、renderer.device、scheduler.isRunning。预期 ready 拒绝且不触发 load 或 idle。报告的实际值为成功、设备为空且帧循环未启动。
3. 检查 App 中三种模式的失败处理，预期显示可恢复的错误而非就绪或无限加载。

## 定位和处理

首次执行 `npm test -- tests/camera/planar-bootstrap.test.ts`，16 个用例中 14 个失败。Map2D 初始化在缺少适配器及异常分支设置了成功标记并发出 load，Map25D 继承了这一行为。App 的 Globe3D 失败分支设置了 ready，另外两个模式也没有处理失败。使用独立的设备、画布和帧回调故障排除了底图地址与网络的影响。

1. 在 [Map2D](../../src/packages/preset-2d/src/map-2d.ts) 延迟到微任务启动，确保调用方可订阅错误。只在配置画布并启动帧调度后发出 load。失败时统一回收交互、图层、深度、画布和设备，保留错误阶段和原因，拒绝 ready 并触发一次 error。
2. 对异步返回的适配器及设备检查实例存活状态。销毁后的迟到设备立即释放。已启动的设备丢失时停止帧循环并通知应用。
3. [主页](../../src/App.tsx) 三个模式共用启动、取消和失败处理。移除延迟遮罩和模拟进度，给失败页面增加重试按钮，清理同步配置失败的实例，忽略旧实例的异步结果。

## 验证及结论

- [启动回归](../../tests/camera/planar-bootstrap.test.ts) 覆盖 API 缺失、三次无适配器、设备请求失败、上下文缺失、画布配置失败、帧启动失败、启动中移除、设备丢失、成功事件顺序。两种预设共 18 项通过。故障均不会发送 load 或 idle，回收后设备和上下文为空。
- `npm test -- --maxWorkers=2` 共 81 个文件 763 项通过，`npx tsc --noEmit`、`npm run build` 通过。主包压缩前体积仍触发 Vite 大块提示。
- 预设的错误传播与生命周期通过模拟验证。Chrome 扩展未连接（Browser is not available: chrome），真实 WebGPU 绘制和浏览器操作未验证。 主页实际失败遮罩和重试按钮尚未在浏览器验证。此处页面重试会重建地图，设备透明恢复需另外验证。
