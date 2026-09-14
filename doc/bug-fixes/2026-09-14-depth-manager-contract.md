# DepthManager 的反向深度兼容入口与资源生命周期

## 1. 问题与状态

2026-09-14，基于 `6be5c6b` 检查 S0 剩余消费者。状态：已修复并验证。影响 L2 DepthManager、WGSLTemplates 的旧 logDepth 特性以及使用这些公开入口的通道。完整 S0 尚未验收。

有限反向投影已确定，旧兼容入口却仍维护第二套非线性编码。DepthManager 纹理直接创建，缺少配套释放/销毁；配置 getter 每次分配快照，注释仍推荐对数深度。

## 2. 环境和复现入口

Windows 11、Edge 153.0.4234.32、真实 Intel gen-12lp WebGPU，fallback=false。Vite 为 `http://127.0.0.1:3010`，独立 Edge 调试端口 9223。真实 GPU 用例见 [测试页面](../../tests/browser/globe-depth.html) 与 [DepthManager fixture](../../tests/browser/depth-manager.js)。Globe 使用本地 NaturalEarthII、北京中心、固定 `2026-06-21T04:00:00Z`、暂停时钟、1280×720、DPR=1；数值测试在隔离的 16×16 附件上执行。

## 3. 复现与证据

1. 用 `createDepthManager(device, { antialias: false, reversedZ: true })` 取得旧顶点/线性化片段，并检查 WGSLTemplates 的 `featureModules.logDepth`。旧顶点函数把 clip.z 当作视距并重新计算深度，模板又混合对数值，不能保持反向投影结果。
2. 旧线性化 `max(denom, 1e-6)` 在 near=`1e-8`、far=`1`、depth=`0` 时按公式得到 `0.01`，应为 `1`；near=`1e20`、far=`1e30` 的乘积超出 f32 范围。这些旧值由修复前源码和公式确认，没有冒充旧版 GPU 实测。
3. 修复过程中，真实 GPU 检出正交插值仍丢失近平面：near=`1e-8`、far=`1`、depth=`1` 得到 `0`；far=`1e20`、near=`1` 也得到 `0`。显式处理端点前后的实际数据保存在 [原始验证记录](../3d-effects/validation/s0-depth-manager.json)。
4. 启动 Vite 与上述浏览器后运行 `node --experimental-websocket tests/browser/verify-globe-depth.cjs`，验证实际纹理、片元深度、距离、MSAA 和资源归零。

## 4. 根因

旧顶点、模板与线性化之间没有共同编码契约；固定 epsilon 改变合法小尺度投影。正交表达式即使写成加权形式，当前 GPU 执行中端点仍出现抵消，不能仅凭 CPU 公式等价断言 GPU 数值正确。L0 的 `far-depth*(far-near)` 在极端比例下同样可能丢失 near，透视 near/far 则可能下溢。

## 5. 修复过程

- 保留旧函数名、参数与布局，顶点入口恒等传递全部 clip 分量，负 w 不被改成正数。旧对数解码名成为有限反向透视的兼容别名。
- 分开定义齐次 clip 除法与片元 builtin(position).z，避免把片元 reciprocal w 再除一次。增加明确的正交重建和有效几何判断。
- 透视除法避免 near×far 溢出；CPU/WGSL 对近、远端点显式返回 near/far，消除实际 GPU 验证发现的端点问题。有效小正深度不使用 epsilon 筛除。
- 配置快照冻结并复用，修改前验证有限、正数、大小关系及 WGSL 可表示性；无效更新保留旧快照。
- DepthManager 经注入或懒创建的 L1 TextureManager 管理附件；initializeL2 注入共享服务。提供 releaseDepthTexture/destroy，重复销毁安全，不释放共享服务的其他纹理。单样本支持 COPY_SRC，多样本由 shader 读取。
- 测试初次传入了 GPUTexture 而非 GPUUploader 所需的 TextureHandle，真实读回按契约拒绝；修正 fixture 参数后继续验证，没有放宽读回校验。

## 6. 实际验证

- `npm test`：34 个文件、397 项测试通过。新增资源边界、失败回滚与极端重建测试；实际 WGSL 编译由浏览器验证。
- 浏览器：7 组 clip/深度绘制（包括 `1e-25` 有效正深度、`1e-8` 的 w、负 w 和背景）；9 组透视/正交/兼容重建；4 个 MSAA 样本均为 `0.75`。16×16 深度单样本 1024 字节、四样本 4096 字节；销毁后计量与条目均为零，共享管理器仍可用。
- 原有七个地球场景、拾取/Resize/帧绑定和 25 项实际 CSM GPU 用例全部通过，GPU 与运行时错误列表为空。
- `npx tsc --noEmit`、`npm run check:deps`（304 个文件）、`npm run build`、`npm run check:bundle` 通过；应用 JS gzip 170.34 kB，CSS gzip 5.38 kB。构建仍报告既有的 500 kB 原始 chunk 提示；独立 preset 包体尚未生成，预算脚本对此标 NOTE。
- 数值和环境证据：[s0-depth-manager.json](../3d-effects/validation/s0-depth-manager.json)。生成截图位于忽略目录 `artifacts/globe-depth.local/`；本次数值修复不替换已有固定视觉基线。

## 7. 结论与限制

本次有限反向深度辅助函数和托管附件生命周期已验证。L1 计量/回滚问题另见 [独立记录](./2026-09-14-texture-depth-accounting.md)。合成、其他旧深度消费者、2D/2.5D 格式、规则同步和跨模式专项仍需继续，不能将本次结果作为 S0 整体完成证据。

数值范围处理参考 [WGSL 浮点规则](https://www.w3.org/TR/WGSL/#floating-point-evaluation)：验证 GPU 可表示性不能仅依靠 JavaScript 的有限数值判断。
