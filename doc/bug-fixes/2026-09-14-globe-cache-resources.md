# 三维瓦片缓存的资源所有权与失败回滚

## 1. 问题概述

2026-09-14，已修复并验证。S1 缓存迁移审计发现，Globe 瓦片纹理及网格直接分配 GPU 资源；绑定组创建失败后，临时资源既没有发布到缓存，也没有释放。预期失败应完整回滚，原实现会在实例继续存活期间留下无法由缓存回收的资源。

## 2. 环境与前置条件

修复前提交 `98c2932`，Windows / Edge 153.0.4234.32，原生 WebGPU。以 `npm run dev` 启动，浏览器访问 `tests/browser/globe-depth.html`；使用该页面固定的北京三维地球与本地 geographic/TMS Natural Earth 底图。复现针对缓存装配过程，与相机方向无关；暂停已就绪实例的 RAF 后调用实际缓存函数，避免背景加载影响分配计数。

## 3. 复现步骤与证据

1. 等待实际 Globe3D ready，保留当前 L1 跟踪器值，并观察设备 createTexture/createBuffer 及返回资源的 destroy。
2. 调用 `loadTileTexture('probe-failure',0,0,0,...)`，从本地真实影像生成纹理；只在 `Globe3D:tileBG:probe-failure` 的 createBindGroup 注入异常。
3. 等待缓存条目报告 loadError。纹理的 destroy 调用仍为零。
4. 用独立空 Map 调用实际 `getOrCreateTileMesh`，只在 `Globe3D:tileParamsBG:` 绑定组处注入异常。三个原生缓冲已创建，Map 仍为空，各 destroy 调用仍为零。

实际结果：跟踪器前后均为 1688764 字节；新增一张纹理及三个缓冲均未计量、未回滚。原始数据见 [修复前记录](../3d-effects/validation/s1-cache-resources/before.json)。修复后测试采用固定的 256 × 256 场景，创建前基线为 1498660 字节 / 17 项；每个失败用例比较其自身运行的创建前后值，不将不同视口的绝对值之差当作修复效果。

## 4. 根因

`globe-tiles.ts` 的加载链和网格装配直接创建 GPUTexture/GPUBuffer，成功前没有明确的临时所有者。catch 只更新瓦片错误标志；网格绑定失败直接抛出，尚未进入 Map 的缓冲无法由 clearMeshCache 找到。正常淘汰也持有原生资源并手动销毁，不能统一计量或检查所有权。

原异步加载只检查数据源代次与 key 是否存在，同一代次内淘汰后重新请求相同 key 时，旧结果仍可能写入新条目。修复后检查具体条目身份及所属设备服务，实际延迟解码结果测试见下文。

## 5. 修复过程

将 CachedTile.texture 改为 TextureHandle，将 CachedMesh 的索引、顶点和参数改为 BufferHandle；三维绘制、祖先影像回退、影像图层切换和销毁链全部接通。纹理创建、上传及绑定完成后原子发布；失败在 finally 交还临时句柄并关闭 ImageBitmap。网格先取得句柄再上传，后续分配或绑定失败通过 BufferPool.destroy 回滚，返回含 cause 的 `GPU_RESOURCE_CREATE` 错误。

异步请求绑定实际条目对象、数据源代次与设备服务代次。缓存保留上限保持 200 个影像条目 / 300 个网格；新网格完整就绪后才淘汰旧项，待提交资源可短暂额外存活。淘汰只移出缓存并保留待释放句柄，命令提交后通过 L1 真正销毁，不将仍在途的资源放回可复用池。WebGPU 保留已提交工作所需的底层存储，因此该过程不等待 GPU 阻塞主线程，也不提前销毁未提交命令的资源。

常驻资源专项现在也等待影像就绪后建立 Resize 计量基线：本次迁移后影像已进入同一跟踪器，后台首次上传不应被误判为 Resize 泄漏。原专项的资源身份、失败回滚及销毁断言保持。

## 6. 修复验证与回归

实际执行下列浏览器专项；无新增 npm 依赖，测试调用实际生产缓存和原生 WebGPU，只在指定步骤注入失败或延迟真实解码结果。

```powershell
node --experimental-websocket tests/browser/verify-globe-cache-resources.cjs
node --experimental-websocket tests/browser/verify-globe-managed-resources.cjs
node --experimental-websocket tests/browser/verify-globe-depth.cjs
node --experimental-websocket tests/browser/verify-globe-tms.cjs
```

- [缓存专项](../3d-effects/validation/s1-cache-resources/results.json)：纹理绑定、图像上传、网格绑定、顶点分配四种失败均回滚，相关资源恰好释放一次，缓存无部分发布，回到创建前计量。
- 成功加载的真实 256 × 256 影像计量为 262144 字节。在原生 Globe 管线编码一次使用该影像的 draw，触发实际影像 LRU 上限后，纹理在提交前仍有效、提交后从 L1 计量移除。
- 延迟一个真实 ImageBitmap，先通过 LRU 淘汰其请求，再重新加载相同 key；释放旧结果后，新条目及纹理句柄保持不变，只为新结果分配一次纹理，旧 bitmap 关闭一次。
- 生成 301 个真实网格，缓存只保留 300 个；三个旧缓冲在已编码命令提交前仍有效，提交后释放；清理后回到基线。
- 实际 Globe remove 期间仍有延迟结果时，不再创建纹理，晚到 bitmap 被关闭，所属 L1 总计量为零。整个专项捕获的 916 个分配最终均只销毁一次，六个 bitmap 均按对应生命周期处理，无 GPU 验证错误。
- [常驻资源回归](../3d-effects/validation/s1-cache-resources/persistent-resources.json)：八个常驻资源、五种尺寸、三种部分初始化失败及幂等销毁通过。
- [七场景回归](../3d-effects/validation/s1-cache-resources/globe-depth.json)：原有深度、读回和交互断言通过；[七张截图 SHA-256](../3d-effects/validation/s1-cache-resources/visual-comparison.json) 均与 S0 固定场景相同，无需重复存储相同 PNG。
- [影像切换回归](../3d-effects/validation/s1-cache-resources/tms.json)：八个资源稳定后的原生截图、URL 行号、图层恢复、非法输入、过期响应及空数据源清理通过。

`npm test` 的 38 个文件 / 440 项通过；`npm run build` 含 TypeScript 检查通过；`npm run check:deps` 检查 308 个 TS 文件无违规；`npm run check:bundle` 的 JS gzip 174.71 kB / 350 kB、CSS 5.38 kB / 15 kB 通过。既有单 chunk 超过 500 kB 的提示仍存在，未放宽预算。

## 7. 当前结论

失败回滚及缓存所有权问题已修复并通过真实 GPU 与工程回归。S1 仍需迁移极区资源、接入 ShaderAssembler 和 HDR/MRT、帧上下文及完整渲染图；本次没有开放真实地形或模型接口，也不替代全部特效开启后的最终验收。
