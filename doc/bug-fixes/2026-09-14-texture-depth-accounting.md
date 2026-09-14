# 深度及浮点纹理计量与创建回滚

## 1. 问题与状态

2026-09-14，基线 `6be5c6b` 的 L1 TextureManager。状态：已修复并验证。影响场景深度、CSM、HDR/体积资源预算，以及默认视图创建失败后的资源回收。

## 2. 环境与复现

在仓库根目录检查 `src/packages/gpu/src/l1/texture-manager.ts`，创建 8×4 的 depth32float、rgba16float、rg32float 纹理，并比较计量。旧函数将单样本 depth32float 算成 512 字节（应为 128）；四样本与单样本计量相同。向 createTexture 返回的纹理注入 createView 异常，旧 create 没有回收已经创建的 texture；将一个管理器的句柄传给另一个管理器的 release，旧代码会销毁外来资源。

这是源码和资源边界复现，GPU 原生 view 验证错误并非都同步抛出，测试中的注入异常没有冒充驱动故障。真实 GPU 环境为 Windows 11 / Edge 153.0.4234.32 / Intel gen-12lp，深度绘制条件见 [DepthManager 记录](./2026-09-14-depth-manager-contract.md)。

## 3. 根因

格式匹配先检查 32float，使 depth32float 被归类为四通道颜色；颜色前缀又先检查 r，使 rg/rgba 被当成单通道。估算没有数组层、3D 深度或样本数。create 的资源分配和 view 创建之间没有异常回滚，release 没有验证句柄身份与归属。

## 4. 修复

深度/模板与颜色通道位数分别计算，累加 mip、数组/体积层和样本数。3D 深度随 mip 缩小，2D 数组层数不变。可迭代尺寸先归一化，避免一次性迭代器被重复消费。

创建 texture 和 view 后才登记资源；同步失败释放已分配纹理，传播带 cause 的 GPU_TEXTURE_CREATE。release 按句柄身份验证，重复释放、父级先销毁及外来/伪造句柄不影响其他资源。DepthManager 因此可以在共享 L1 服务上安全管理自己的所有权集合。

## 5. 验证

`npm test -- tests/gpu/depth-resources.test.ts tests/core/math/depth.test.ts` 定向通过，随后完整 `npm test` 为 34 文件 / 397 项通过。覆盖 13 种相关未压缩格式、多 mip、数组与 3D 的不同深度缩减、MSAA、一次性尺寸迭代器、外来句柄、view 失败和父级销毁。

实际 WebGPU 创建并绘制 16×16 depth32float：单样本跟踪 1024 字节，四样本跟踪 4096 字节，4 个样本读回均为 0.75；销毁后计量和资源条目为零。原始数据在 [s0-depth-manager.json](../3d-effects/validation/s0-depth-manager.json)。25 个 CSM 用例与原有 Globe/拾取用例同时回归通过。

类型、依赖、生产构建和包体预算均通过，命令与具体结果见关联 DepthManager 记录。

## 6. 结论与边界

相关深度/HDR 格式和生命周期问题已解决。计量为逻辑资源字节估计，不宣称等于驱动分配粒度；压缩纹理既有估算策略不在本次深度修复范围。异步 GPU validation/device loss 仍由设备与通道的错误处理接收，不能以同步 try/catch 代替实际 GPU 验证。
