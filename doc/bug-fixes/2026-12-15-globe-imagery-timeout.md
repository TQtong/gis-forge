# 三维影像下载长期挂起导致共享请求槽耗尽

## 问题概述

2026-12-15，独立复审发现主页在线底图遇到无响应服务时不能回退。Globe3D 实例共用四个下载槽，一组悬挂请求会使其他实例也无法加载。预期已启动的下载有时限，排队时间不计入，超时触发活动源的错误处理，主动切换图层则保持静默。

## 复现环境与前置条件

基线 `a002152`，Windows、Node.js 22。沿用[冷启动用例](2026-12-15-globe-cold-ancestor.md)的相机、视口和外部边界。模拟 `navigator.onLine = true`，使用 Geographic 影像，最高 z4。测试使用 Vitest 定时器和可控响应，无外部请求。

## 复现步骤与证据

1. 运行 `npm test -- tests/preset-3d/globe-cold-imagery.test.ts -t "globe imagery deadlines"`。提交 y=6、x=24～30 的七块 z4 网格和一张公共根影像，返回的 fetch Promise 仅在收到中止信号时拒绝。
2. 确认四个请求在途，四个等待。将模拟时间推进一小时。基线断言得到 `{ loading: 8, aborted: 0, calls: 4 }`，没有请求结束，因而也没有失败通知。

## 定位过程与根因

`scheduleTileFetch` 在任务的 Promise 结算后释放并发槽。原调用仅传入切源和淘汰使用的业务信号，正常网络等待没有截止时间。此时 `loading` 保持为真，既不会进入指数退避，也不会触发主页[连续失败回退](2026-12-15-home-globe-imagery.md)。只中止 fetch 也不足以照顾不响应中止的响应体或解码过程。

## 修复过程

1. 在 `globe-tiles.ts` 中给获得槽位的请求设置 30 秒时限，与 L3 RequestScheduler 的默认配置一致。等待调度的任务不计时。fetch、响应体读取和图像解码共用这一时限。
2. 使用独立传输信号，让超时中止下载并结束调度等待，同时保留有效条目的失败上报和退避。活动源收到 `DATA_TILE_LOAD`，错误上下文含 `timeoutMs`，原因是 `TimeoutError`。
3. [主动取消](2026-12-15-globe-imagery-source-events.md)也立即结束等待，失效条目不发布错误。每次成功、失败、超时或取消均清理定时器与监听器。迟到位图直接关闭，不上传、不覆盖新源，也不会再次释放并发槽。

## 修复验证与回归

- 重新执行原场景，第 29,999 毫秒还没有失败，第 30 秒首批四个超时并启动第二批。第 59,999 毫秒仍只有四个失败，推进至一小时后得到 `{ loading: 0, aborted: 8, calls: 8 }`。另一个 Globe3D 实例也能在首批超时后加载完成。
- 分别挂起 fetch、响应体和解码，并让底层实现忽略中止。三种情形下，三次有效超时都会触发主页本地影像恢复。未放行旧请求前本地图已就绪。迟到位图全部关闭，当前源不受影响。主动切源无需等待 30 秒即可使用四个槽位，无误报、无残留定时器。
- `npm test -- tests/preset-3d/globe-cold-imagery.test.ts tests/preset-3d/app-imagery.test.ts` 通过 2 文件的 30 项测试。`npx tsc --noEmit`、`npm run check:deps`、`git diff --check` 通过。

## 结论与后续状态

时限、队列、跨实例恢复与图源切换已通过模拟时钟回归。Chrome 扩展未连接，真实网络中止、浏览器后台计时器限频以及 WebGPU 画面未验证。
