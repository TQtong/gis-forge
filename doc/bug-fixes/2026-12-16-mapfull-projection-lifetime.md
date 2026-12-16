# MapFull 在地球视图往返时丢失同一场景

## 问题与环境

2026-12-16，依据用户对 2D、2.5D、3D 共用场景的反馈排查。基线为 `00d3e9a`，影响 `preset-full` 的 `setMode` 和依赖图层状态的应用。预期一次注册的数据、选择状态及设备跨视图可用。旧路径切到另一张画布，返回调用了不支持的过渡方法。

复验环境为 Windows、Headless Chrome 158、NVIDIA Lovelace WebGPU，使用 `npm run dev`，本机端口 3010。回归页初始为 920 × 640 CSS 像素、DPR 1，另有 12 × 12、DPR 1 和 2 的深度测试。所有回归数据在页内构造，无外部瓦片服务或缓存要求。

## 复现与定位

1. 在基线代码用 `new MapFull({container, mode:'2d', center:[121.495,31.24], zoom:15.45})`，注册带 ID 的 GeoJSON 建筑，设为选中，等待资源就绪。记录 canvas、设备、图层、源引用。
2. 调用 `setMode('3d', {duration:550})`，检查容器内 canvas 数量和原建筑。再调用 `setMode('2d', {duration:450})`。预期仍用原画布并可点中原建筑。
3. 基线证据来自静态追踪，未在旧版复跑页面。旧 `map-full.ts` 创建 `_globeShell`、懒建独立 `Globe3D`，以 `visibility` 切换。旧 `globe-3d.ts` 的 `morphTo2D` 和 `morphTo25D` 调用 `throwUnsupportedGlobeFeature`。定时器结束不会把两个图层集合变成同一个场景，根因在生命周期和投影路径。

## 修复

- 保留父类的设备、Canvas、帧时钟、源记录、状态和输入监听。通过帧编码及释放钩子接入一个 SceneGraph 与一个 UnifiedFrame。MapFull 不再为球面创建第二张地图。
- Worker 一次打包墨卡托和 WGS84 顶点，WorldCamera 为 CPU 正反投影和 WGSL 提供同一个连续姿态。正交锁定方向，倾斜和曲率可中断。手动缩放在计算第二次地面交点前更新投影。
- 同一几何通道写入颜色、有限反向深度及要素编号。每帧按可见批次分配 24 位编号，用提交时的批次快照解析异步结果，避免瓦片替换后串号或长期耗尽编号。选择位图保留所有同 ID 片段，远景仅绘制已选标记。
- 取消请求、回收绘制资源、延后释放仍在使用的附件。针对独立预设保留旧入口，统一路径仅从 MapFull 进入。

## 修复验证与回归

- [统一场景回归](../../tests/browser/unified-scene.html) 在开发服务器打开 `/tests/browser/unified-scene.html`。测量 274 米楼顶，2.5D 目标俯仰 53°、方位 24°，局部 3D 俯仰 46°，远景缩放 2.25。一次实测 PASS，221 帧，160 次过渡取样，GPU 错误 0。连续切换 30 次、停止、滚轮往返、缩放、宽度变为 680、隐藏再显示，原对象与选择一致。首轮手动缩放未弯曲，补齐缩放钩子后复验通过。
- 同页生成二进制 MVT 点和带显式根节点的 GLB 屋顶。即使调整图层顺序，屋顶依然遮挡点，移除后点恢复，内联源释放。重复 remove 后画布数为 0。
- [深度及资源回归](../../tests/browser/unified-frame.html) 的中心深度 0.8、ID、越界和尺寸变化断言通过，释放后跟踪字节为 0。
- `npm test -- tests/view-morph/world-camera.test.ts` 七项通过，覆盖日期变更线、反向切换、中断和矩阵互逆。`npx tsc --noEmit`、`npm run check:deps`、`npm run build` 通过。

## 结论

MapFull 的同场景往返已修复并验证。独立 Globe3D 的旧过渡入口不在本次调用链内。实测使用原生 WebGPU，本次未模拟设备意外丢失，也未连接大规模第三方瓦片服务。
