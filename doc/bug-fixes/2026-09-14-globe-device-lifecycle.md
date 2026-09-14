# 模式切换后 Globe3D 遗留 GPUDevice

## 1. 问题与状态

2026-09-14，基于 `4784bbe` 加本轮 2D/2.5D 附件改造的工作树。状态：已修复并验证。

真实 React StrictMode 主应用连续请求 50 次切换后只有一个地图实例，却遗留 18 个未销毁 GPUDevice，其中 17 个属于已卸载的 Globe。预期只保留当前地图拥有的设备；提前 remove 还应结束 pending ready，并释放稍后返回的设备。

## 2. 环境与复现

Windows、Edge 153.0.4234.32、Intel gen-12lp，真实 WebGPU，`fallback=false`。Vite 端口 3010，独立 Edge CDP 端口 9223；启动和数据要求见 [平面深度记录](./2026-09-14-planar-depth-format.md)。主应用使用其现有影像源，取消专项使用本地 NaturalEarthII 0 级影像和 128 × 128 容器。

1. 在真实主应用切换到 Globe，再按 2D → 2.5D → Globe 连续请求 50 次切换；其中第 1、11、21、31、41 次在新实例尚未完成稳定帧时继续切走。
2. 记录原生 `GPUAdapter.requestDevice` 返回的每个设备及其 `GPUDevice.destroy` 调用，不以 Canvas 或纹理数量代替设备所有权验证。
3. 最后等待当前实例渲染，断言只有一个设备存活。修复前实际失败为 `18 !== 1`；附件格式、清屏和 Canvas 数量已通过，排除了它们作为泄漏计数原因。
4. 单独延迟真实适配器/设备的交付、在 Canvas 配置处注入失败、对正常实例重复 remove，检查取消、错误和设备释放结果。

## 3. 根因与修改

Globe3D.remove 调用的通用 helper 只释放 buffer/texture，并最终清空 `refs.device`。该 helper 可以接收共享设备，因此不拥有设备销毁权；申请设备的 Globe 实例没有补上 `device.destroy()`。另外，`await requestDevice` 后若实例已销毁，旧代码直接返回，导致新设备遗留。尚未完成的 ready 也没有因 remove 而结束。

- Globe 在销毁 helper 清空引用之前保存自己拥有的 device/context，通过 finally 解除 Canvas 配置并销毁设备，保持通用 helper 可复用共享设备的契约。
- 适配器等待期间已取消则不继续申请设备；设备等待期间已取消则销毁刚返回的设备。
- remove 使用现有公共 `MAP_DESTROYED` 错误结束 pending ready，清空回调；初始化失败清理已经取得的资源并传播原错误。
- `device.lost` 忽略主动销毁、旧设备和已卸载实例，正常释放不会被报告为运行故障。

## 4. 实际验证

运行 `node --experimental-websocket tests/browser/verify-planar-depth.cjs` 和 `node --experimental-websocket tests/browser/verify-globe-lifecycle.cjs`；前者可设置 `TEST_PHASE=app` 单独执行实际应用切换，避免远程地形请求影响泄漏定位。

| 用例 | 结果 |
| --- | --- |
| 修复后完整 50 次切换 | 本轮共返回 50 个设备，结束时仅当前 2.5D 的 1 个设备存活；无 WebGPU 错误 |
| 适配器交付前取消 | ready 返回 MAP_DESTROYED，没有申请设备 |
| 真实设备分配后、交付前取消 | ready 返回 MAP_DESTROYED，设备 lost 原因为 destroyed |
| Canvas 配置失败 | ready 保留注入的原始错误，已分配设备释放 |
| 正常加载后重复 remove | 设备只销毁一次，0 个误报 device:lost 事件 |
| 专项最终状态 | 3 个真实设备各销毁一次，0 个 Canvas，0 个 WebGPU 错误 |

故障注入产生的两条预期控制台错误保留在证据中；测试拒绝其他错误。三维主深度/拾取/CSM 浏览器专项及 405 项测试、类型、依赖、生产构建和包体检查均通过，数值见关联平面深度记录。

初次泄漏检查只保存了失败前截图，随后补充失败状态落盘并重新复现 18 个存活设备；前后计数、设备明细和四个专项结果见 [原始生命周期证据](../3d-effects/validation/s0-globe-device-lifecycle.json)。实际主应用截图见 [50 次切换后](../3d-effects/validation/s0-planar/app-after-50.png)。

## 5. 结论与边界

已修复成功、取消及初始化失败路径中 Globe 自有设备未销毁的问题。这里验证的是主动销毁与错误清理；非主动设备丢失后的完整自动恢复仍属于 S1。基础引擎 50 次切换不代替 S6 特效启用后的生命周期验收，整体特效任务和 S0 阶段均未据此标记完成。
