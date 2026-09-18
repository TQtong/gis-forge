# S3 云积分通道验证

> 验证日期：2026-09-18
>
> 当前范围：程序体积云 EP5、参考云资产、轨道云 LOD、独立半分辨率颜色/透射/距离历史，以及地表点到完整外层云壳的太阳方向遮蔽；不代表完整云 Beer shadow map、风位移重投影、完整体积阴影或通用地形/模型 caster 已完成。

## 环境与命令

- 浏览器：Chrome headless native WebGPU，`--enable-unsafe-webgpu`。
- 输出：640x360，device pixel ratio 1，`http://127.0.0.1:3010`。
- 命令：`npx tsc --noEmit`、`npm test -- tests/effects/globe-cloud-pass.test.ts`、`npm run build`。
- GPU 场景：`$env:TEST_BASE_URL='http://127.0.0.1:3010'; node --experimental-websocket tests/browser/verify-globe-effects-api.cjs`。

## 结果

- `globe-postprocess:globe-clouds` 通过 ShaderAssembler 编译并执行两个全屏 draw：第一个把当前云层写入全分辨率 HDR、transmission 和 front-distance 中间纹理，第二个把三者下采样写入该 pass 自己的半分辨率 `rgba16float`/`r16float`/`r16float` 历史；地表遮蔽分支按完整外层云壳执行 Beer-Lambert 采样，并由 `shadows.clouds` 开关控制；无 WebGPU uncaptured error 或 console error。
- 零覆盖路径输出与同帧物理大气 HDR 输入的最大差异为 `0`；关闭云层后 effect draw call 从 `2` 降为 `1`。
- 云积分 GPU timing 中位数：低质量 `3.823616 ms`，中质量 `4.401152 ms`，高质量 `6.459392 ms`；质量档位真实改变主步/光源步预算。
- 太阳方向、风向/风速、四层高度/厚度/覆盖率、地球/场景深度裁剪和额外薄雾均通过同一 uniform ABI 进入 WGSL；空层与覆盖率零会跳过散射。
- `globe-clouds` pass 的 scope 在 Globe 销毁和设备代次替换后释放，完整场景结束时 L1 显存读回为 `0`。
- 当前真实浏览器验收中 `globe-clouds` 状态为 `ready`，`drawCallCount=2`，`renderPassCount=2`，云历史由 EP5 `historyTextures` 声明，transmission/distance 由 `intermediateTextures` 提供全分辨率输入，并随 pass resize/release 生命周期管理。
- 同一真实浏览器夹具中，关闭/开启 `shadows.clouds` 的 HDR 最大差异为 `0.483642578125`，平均地表暗化为 `0.007763593434183686`，样本数为 `230400`；这证明遮蔽不是恒等分支，但不等价于独立 shadow map。

## 尚未覆盖

云影 Beer shadow map、风位移重投影、完整体积阴影和 DEM 驱动地表仍待 S3 后续提交；当前全外壳地表遮蔽只覆盖接收点方向积分，屏幕云积分中的近似前向光束及固定解析示例地表/建筑已由本次与阴影专项单独验证，S3 阶段任务因此保持未勾选。
