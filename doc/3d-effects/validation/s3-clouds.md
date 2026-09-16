# S3 云积分通道验证

> 验证日期：2026-09-15
>
> 当前范围：程序体积云 EP5；不代表 S3 阴影、示例几何或云历史已完成。

## 环境与命令

- 浏览器：Chrome headless native WebGPU，`--enable-unsafe-webgpu`。
- 输出：1280x720，device pixel ratio 1，`http://127.0.0.1:3011`。
- 命令：`npx tsc --noEmit`、`npm test`、`npm run build`、`npm run check:deps`。
- GPU 场景：`$env:TEST_BASE_URL='http://127.0.0.1:3011'; node --experimental-websocket tests/browser/verify-globe-physical-atmosphere.cjs`。

## 结果

- `globe-postprocess:globe-clouds` 通过 ShaderAssembler 编译并以一个全屏 draw 执行；无 WebGPU uncaptured error 或 console error。
- 零覆盖路径输出与同帧物理大气 HDR 输入的最大差异为 `0`；关闭云层后 effect draw call 从 `2` 降为 `1`。
- 云积分 GPU timing 中位数：低质量约 `2.32 ms`，中质量约 `4.35 ms`，高质量约 `10.85 ms`；质量档位真实改变主步/光源步预算。
- 太阳方向、风向/风速、四层高度/厚度/覆盖率、地球/场景深度裁剪和额外薄雾均通过同一 uniform ABI 进入 WGSL；空层与覆盖率零会跳过散射。
- `globe-clouds` pass 的 scope 在 Globe 销毁和设备代次替换后释放，完整场景结束时 L1 显存读回为 `0`。

## 尚未覆盖

云影 Beer shadow map、物体 CSM、独立半分辨率云历史和 DEM 驱动地表仍待 S3 后续提交；屏幕云积分中的近似前向光束及固定解析示例地表/建筑已由本次与阴影专项单独验证，S3 阶段任务因此保持未勾选。
