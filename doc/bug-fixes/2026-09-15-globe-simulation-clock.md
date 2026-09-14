# Globe 仿真时钟的可变日期与历史失效

## 1. 问题概述

2026-09-15，状态：已修复并验证。Globe 原先的日期设置和查询共用同一个 Date 对象；调用者可以在 setter 之外改变仿真时间，且显式时间跳转也未通知时域历史。RAF 每帧重新创建 Date，并丢失毫秒的小数累计。

## 2. 复现环境与前置条件

基础提交 `835b1eb`，Windows、Edge 153.0.4234.32、Intel gen-12lp 非 fallback WebGPU Globe3D。任一就绪场景均可通过现有日期 API 复现；验证场景为北京、海拔 20000000 米、256×256 物理视口、DPR 1，时间固定为 `2026-06-21T04:00:00Z`，时钟倍率 0。原生夹具关闭背景和大气，实际几何写入 MRT 并参与拾取。

## 3. 复现步骤与证据

1. 将 Date 传入 setDateTime，随后对该 Date 调用 setUTCFullYear；getDateTime 随之改变。
2. 对 getDateTime 的返回值调用 setTime，同样会改动 Globe 内部时间。
3. 将时间直接跳转一天；原 setter 只赋值，没有调用历史失效。非法 Date 也会进入状态，太阳数学静默回退 J2000。
4. 检查 RAF：每次以 new Date 累加小数毫秒，会在每一帧执行 Date 的整数毫秒截断。

## 4. 定位过程与根因

L6 同时负责时间对象、推进与输入约束，没有独立的 L3 仿真时钟。Date 可变引用泄漏和逐帧 TimeClip 破坏确定性；时间跳转缺少与生产历史状态的连接。

## 5. 修复过程

在 L3 引入 [SimulationClock](../../src/packages/runtime/src/simulation-clock.ts) 并接入 Globe；内部存储 UTC 毫秒，采用补偿求和保留大时间戳旁的小数步长。连续推进只改变时间，显式跳转才增加 revision；速率变化和暂停不重置时钟。时间戳、速率和调度间隔均在修改状态之前校验，超出 JavaScript Date 范围的推进保持原时间。

日期 API 只读取输入 Date 的内置值，兼容跨 realm Date，不信任被覆盖的 getTime。查询返回独立 Date。实际日期改变时通知生产历史失效，相同日期不产生无意义重置。RAF 不再分配 Date，太阳旧辅助函数暂时使用实例内复用的 Date 边界；未来完整天体数据仍从同一个时间戳计算。

Globe 构造选项新增 dateTime 和 clockMultiplier，并在挂载画布前验证；新增 getClockMultiplier 查询真实倍率。默认仍保持引擎既有实时语义，应用预设的固定日期与暂停值由场景显式传入。极端倍率导致推进溢出时，生产宿主暂停时钟、使历史失效并发送一次 error 事件；下一帧使用最后有效时间继续绘制。

## 6. 修复验证与回归

`npm test -- tests/runtime/simulation-clock.test.ts` 的 4 项通过：600 个 1/60 秒步长精确累计 10000 ms，0.001 倍再累计 10 ms；覆盖暂停、速率、跳转版本、Date 上下界、非法值、溢出后恢复和跨 realm Date。

原生执行命令：在根目录启动 `npm run dev -- --host 127.0.0.1 --port 3011 --strictPort` 和 CDP 9223 浏览器，再运行 `node --experimental-websocket tests/browser/verify-globe-clock.cjs`。7 个用例通过，见 [原始结果](../3d-effects/validation/s1-globe-clock/results.json)：

- 六种非法构造时间/倍率均在创建画布前拒绝；输入/输出 Date 修改均不影响内部时间。
- 真实 G-buffer 法线 A 在时间跳转帧为 0，下一稳定帧恢复 1；相同时间、暂停、连续推进和被拒绝的输入均保持有效历史。
- 驱动生产 RAF 回调的 0.05 秒间隔在 60 倍下推进 3000 ms；仅调度时间受控，GPU 编码与提交、纹理读回和拾取使用原生实现。复用的 Date 对象身份不变。
- 极端倍率只发出一次 `CONFIG_INVALID_SIMULATION_TIME`，自动暂停且保持上一个有效时间；后续帧可绘制并恢复历史。销毁后无 RAF、显存计量归零，四个时间 API 拒绝访问。

生产 [EP5](../3d-effects/validation/s1-globe-clock/globe-postprocess.json)、[MRT/历史/拾取](../3d-effects/validation/s1-globe-clock/frame-graph.json) 和 [深度专项](../3d-effects/validation/s1-globe-clock/globe-depth.json) 回归通过。七张固定场景截图与 `835b1eb` 基线 [哈希一致](../3d-effects/validation/s1-globe-clock/visual-comparison.json)，截图保存在该基线的 [验证目录](../3d-effects/validation/s1-render-statistics.md)。

完整 `npm test` 通过 47 文件 / 492 项；`npx tsc --noEmit`、`npm run build`、`npm run check:deps`（320 个 TS 文件）通过。`npm run check:bundle` 报告 JS gzip 204.28 KiB / CSS 5.39 KiB，350/15 KiB 预算通过，保留既有大 chunk 提示及未独立分包状态。[包体报告](../3d-effects/validation/s1-globe-clock/bundle-report.json) 和 [输入哈希清单](../3d-effects/validation/s1-globe-clock/source-manifest.json) 同次保存。

## 7. 结论与后续状态

时间引用泄漏、隐式修改和时域跳转缺口已修复。Date API 仍遵循 JavaScript 的整数毫秒表示；内部连续时间保留小数。此步只完成时间基础，完整帧上下文、天体计算与 EP5 update 的接入仍按 S1/S2 继续，阶段状态不提前完成。
