# 三维影像切换缺少请求取消与按源通知

## 问题概述

2026-12-15，接入高清底图与离线回退时发现 Globe3D 的图层切换缺少请求级成功、失败通知。在途下载还会继续占用四个加载槽，拖延恢复后的本地影像。应用需要能区分源代次、图层和坐标，主动取消或旧源回包不能触发错误回退。

## 复现环境与前置条件

Windows、Node.js 22，基线 `abacfce`。采用[冷启动用例](2026-12-15-globe-cold-ancestor.md)的 Geographic 影像、相机、视口与测试边界。附加本地、远端两层以模拟切换，错误用 HTTP 503，延迟响应使用可控 Promise。

## 复现步骤与证据

1. 运行 `npm test -- tests/preset-3d/globe-cold-imagery.test.ts -t "cancels in-flight"`，请求根和原生两张瓦片，在同一轮事件循环清空源。
2. 预期请求信号均已中止。修复前 `init?.signal?.aborted` 为 `undefined`，断言失败。检查 `loadTileTexture` 的成功与错误分支，旧版仅递增场景版本或写开发警告，应用收不到对应图层的加载结果。

## 定位过程与根因

原逻辑通过 `requestGeneration` 和缓存对象身份阻止过期响应写回，但排队任务一直占用队列，已经发出的请求也不会被中止。移除后台影像时仍会重建当前源。加载结果没有接入场景总线，应用只知道图层是否注册，无法根据实际上传成功或失败来恢复本地影像。

## 修复过程

1. 让排队任务和下载共享请求级 `AbortSignal`。清缓存、淘汰条目或销毁资源时，撤销等待任务并中止下载。保留代次、实例销毁状态和条目身份校验，忽略无法及时取消的过期解码结果并关闭位图。
2. 保存动态图层 ID，经当前场景的 InternalBus 发布瓦片完成或错误。公开 `imageryTile:loaded` 和 `imageryTile:error` 事件，使用内部 XYZ 坐标和请求代次。成功事件在资源所有权交给缓存之后触发，失败事件包含结构化错误和重试次数，HTTP 错误不再附加可能含密钥的 URL。
3. 移除后台图层不改变活动请求代次。移除顶层时恢复最近的已注册图层。构造参数直接传入的影像没有动态 ID，事件提供 `layerId: null`。需要回退的本地底图应使用 `addImageryLayer` 在高清图层之前注册。

## 修复验证与回归

- `npm test -- tests/preset-3d/globe-cold-imagery.test.ts tests/camera/globe-lod.test.ts tests/preset-3d/globe-imagery-zoom.test.ts tests/preset-3d/globe-projection.test.ts tests/camera/globe-geometry.test.ts tests/camera/globe-depth.test.ts` 通过 6 文件的 75 项用例。`npx tsc --noEmit`、`npm run check:deps`、`git diff --check` 通过。
- 原场景的两个请求信号均标记中止。另一用例发出 9 个任务，移除图层时 4 个在途，剩余 5 个不发起下载。旧响应未发布成功或错误事件。模拟远端 HTTP 503 后，事件携带远端 ID 与 2/6/1 坐标。切换后仅收到本地源的两次成功通知，清理时释放两张纹理。
- 覆盖移除后台图层后活动请求继续、解除监听后不再收到通知。

## 结论与后续状态

按源通知和请求取消已通过 CPU 侧与模拟外部边界的集成测试。未验证浏览器真实 WebGPU 上传、操作系统上网络取消生效时间与外部服务可用性，Chrome 扩展未连接。应用层回退策略单独验收。
