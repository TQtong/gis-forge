# PickingEngine 深度、区域拾取与资源生命周期

发现日期：2026-09-14。状态：本记录所述通用拾取问题已修复并验证，S0 整体仍在实施。修复前版本 `c1c502c`。影响 L2 通用 PickingEngine；Globe 自有读回的前置修复见 [反向深度记录](./2026-09-14-globe-reversed-depth.md)。

## 复现环境与步骤

Windows / Edge 153 / Intel gen-12lp 硬件 WebGPU；Vite `http://127.0.0.1:3010`。在真实拾取附件绘制已知颜色 ID 与反向深度，再调用 `pickAt`、`pickRegion`、`pickInRect`、`readDepthAt`，对照同一图案。继续覆盖读取期间提交下一帧、Resize 和销毁。

CPU 检查使用有限 Reversed-Z 逆 VP，从赤道及极区相机向 WGS84 椭球构造射线，并检查非法矩阵、深度、零长射线及有限远裁剪。执行命令为 `node --experimental-websocket tests/browser/verify-globe-depth.cjs` 和 `npm test`；浏览器需要以端口 9223 开启远程调试。

修复前实测：单点 `featureId=7`、深度 `0.75`，同区域 `pickRegion=[0,0,0,0]`、`pickInRect=[]`。另在 GPU error scope 中读已销毁附件，GPU 报 `Destroyed texture ... used in a submit`，读取 Promise 却成功返回 `[0]`。这些是实际硬件观察，非模拟错误结果。

## 已确认的代码根因

- `readDepthAt` 在复制前等待队列，允许相机/附件推进；失败及非有限数据被改写为背景零。
- `pickRegion` 和 `pickInRect` 用字节长度创建全零 Uint32Array，没有读取 GPU 返回的字节内容。
- `screenToGeodetic` 使用普通深度端点、Float32 ECEF，以及优先与世界赤道平面求交的错误地理语义；反投影还会钳制非法深度并掩盖齐次零值。
- 附件和暂存绕过 L1，实例无销毁接口，读取没有生命周期取消。屏幕坐标被钳到边缘像素，CSS/物理像素未区分。
- `mapAsync` 成功不足以证明复制成功：无效提交后仍可能映射零填充缓冲。必须检查命令编码与提交的 GPU validation scope。

## 修复过程

所有读回复用 GPUUploader，补齐 rgba32uint 16 字节格式，并解析实际返回缓冲；附件由 TextureManager 持有。移除复制前的队列等待，同步提交复制后再等待验证和映射。validation scope 在首次 await 前弹出，避免并发请求的 scope 交叉。错误报告及取消均为 L0 结构化错误。

新增 L0 `unprojectNormalized`、`intersectWGS84Segment`，保留很小的有限齐次 w 和正深度，拒绝无效反投影，WGS84 求交限制在有限近远线段。相切测试首次偏差约 0.0575 米；将主分量的平方减一先因式分解、再加小分量，并按浮点误差界处理判别式后通过，未放宽测试容差。

保留现有工厂二参数调用；第三参数可注入共享 L1 TextureManager。`resizePickingTarget` 增加可选 CSS 尺寸，旧两参数仍为 DPR 1。`readWorldAt` 捕获逆 VP 与源像素中心，返回该矩阵坐标空间的 Float64 位置。`destroy` 幂等取消读回并释放附件，须先于共享 L1 销毁。通用实体射线 `raycast` 明确拒绝未支持操作，不再用空数组伪装已执行；本次没有开放通用实体能力。

## 修复验证

- 真实 GPU：区域返回 `[7,7,7,7]`，框选去重得到 ID 7；跨分区返回 `[7,9]`。深度 `0.75`、约 `1e-5` 及背景 `0` 均正确。
- 64×64 物理附件 / 32×32 CSS 视口拾取正确；越界不吸附边缘，非法深度读取拒绝。
- 挂起读回期间修改原矩阵、提交空帧及 Resize，旧结果仍为 `[100.015625,-0.015625,0.75]`，旧深度 `0.75`；清屏后的新读取为 `0`。
- 赤道、北京、日期变更线及两极的椭球交点经纬度误差 < 1e-6 度，高程误差 < 1 mm；21 项新增数学测试通过。
- 已销毁附件读取返回 `GPU_READBACK_FAILED`；实例销毁期间和销毁后的请求均为取消码，重复销毁安全，托管资源增量归零。
- 七个 Globe 真实渲染视角及中键、滚轮、Resize 原回归全部通过；无未捕获 GPU 错误及浏览器异常。

原始硬件数据见 [通用拾取结果](../3d-effects/validation/s0-picking.json)。完整 `npm test` 为 32 文件 / 351 项通过；类型、依赖边界、生产构建和包体检查通过。全 JS gzip 169.96 kB，CSS gzip 5.37 kB，既有 500 kB chunk 提示保留。

## 结论及边界

此处完成通用拾取的反向深度、区域解析与托管生命周期；尚未完成 S0 阴影/其他模式专项，也未完成大气和后处理等后续阶段。未执行设备丢失恢复和高频拾取性能专项；这些仍归后续管线与最终验收。
