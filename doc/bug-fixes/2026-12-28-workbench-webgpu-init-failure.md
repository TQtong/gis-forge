# `#workbench` 在线工作台偶发出现笼统 `"WebGPU 初始化失败"` 且无法恢复

## 1. 问题概述

- **问题标题**：`#workbench` 在线工作台在 WebGPU 设备申请/初始化失败时直接显示笼统的 `"WebGPU 初始化提示 / WebGPU 初始化失败"`，缺乏低功耗设备降级、根因透传、对侧取消错误保护与界面重试入口。
- **发现日期**：2026-12-28
- **当前状态**：已修复并完成回归验证（代码级根因已通过单元测试与真实 WebGPU 浏览器回归验证；硬件/多标签压力下的实机复现受本地单窗口环境限制，详见第 3.2 与第 6 节）
- **影响模块**：
  - L6 `src/packages/preset-2d/src/map-2d.ts`（`Map2D` / `MapFull` 启动引导与错误包装）
  - L4 `src/packages/scene/src/unified-raster.ts`（首屏影像/网格/管线三路并行加载错误处理）
  - Studio `src/studio/home/WebGPUHeroFX.tsx`（首页 WebGPU 画布卸载生命周期）
  - Studio `src/studio/WorkbenchPage.tsx`（工作台引擎初始化依赖、错误展示与恢复）
- **原始反馈**：用户于冷启动优化（提交 `95621b9`、`52cfa0c`、`aa23509`、`78d108c`）后提供 `#workbench` 截图：界面中央弹出红色提示框 `WebGPU 初始化提示 / WebGPU 初始化失败`，底部状态栏显示 `Natural Earth II · WebGPU · 0 tiles · 0.0 MB`，顶栏 `3D` 处于激活状态，用户无法得知失败阶段与原因，也无法在页面内重试初始化。
- **预期行为**：
  1. 当 `high-performance` 适配器在双显卡或多标签 WebGPU 压力下无法创建逻辑设备（`requestDevice()` 拒绝）时，自动降级尝试 `low-power` 和默认选项，尽可能恢复可用设备。
  2. 首屏三路并行加载（影像下载 + Worker 网格生成 + 管线编译）任一分支失败时，立即中止其余挂起任务，并准确上报真正的根因错误，不把连带取消的 `AbortError` 误包装为 `TILE_LOAD_FAILED`。
  3. `#home` 切换至 `#workbench` 时正确 `unconfigure()` 旧画布上下文后再销毁设备；在 `#workbench` 切换中英文时不重建整个 WebGPU 设备。
  4. 若硬件/浏览器确实无法初始化，弹窗与开发控制台明确输出失败阶段（`adapter` / `device` / `context` / `configure` / `sources` / `layers` / `frame`）、错误码与底层原因，并提供一键“重新初始化”按钮。
- **实际行为**：
  1. `requestGpuAdapterWithFallback()` 拿到第一个非空适配器即停止，若其 `requestDevice()` 抛错直接失败，不再尝试 `low-power` 或 `{}` 适配器。
  2. `Map2D._bootstrapAsync()` 的 `catch` 将所有非本文件 `GeoForgeError` 实例（包括 L0 `core/src/infra/errors.ts` 的 `GeoForgeError` 与浏览器原生 `DOMException`）统一改写成无上下文的 `'WebGPU 初始化失败'`。
  3. `UnifiedRaster.load()` 在 Worker 失败触发 `imageController.abort()` 后误将 `AbortError` 包装成 `TILE_LOAD_FAILED` 并覆盖真正的 Worker 错误；且 `pipelinePromise` 拒绝时未取消影像与网格任务。
  4. `WebGPUHeroFX` 卸载未调用 `context.unconfigure()`；`WorkbenchPage` 将 `locale` 放进引擎初始化 `useEffect` 依赖导致切换语言触发全量 WebGPU 重建；错误卡片无重试按钮。

## 2. 复现环境与前置条件

- **修复前提交**：`78d108c`（`perf(studio): code-split Globe3D and analysis runner from WorkbenchPage and remove boot delay`）
- **操作系统与浏览器**：Windows 11；用户侧为多标签页 Chrome（同时打开多个 3D/WebGL/WebGPU 标签页）；本机自动化验证环境为 Windows 11 + Node `v22.23.2` + Vite dev server + 内置 Chromium WebGPU 浏览器。
- **访问入口与模式**：`http://localhost:<port>/#workbench`（默认场景 `default`：`MapFull`，模式 `3D`，中心 `[104, 34]`，zoom `2.60`，pitch `0°`，bearing `0°`，底图源 `Natural Earth II` `z=0` 根瓦片 `public/NaturalEarthII/0/0/0.jpg` 与 `0/1/0.jpg`）。

## 3. 复现步骤与证据

### 3.1 用户侧真实故障证据

1. 用户在多标签页 Chrome 中访问本地开发服务 `#workbench`。
2. `MapFull` 启动进入 `3D` 模式初始化，在首帧完成前失败并触发 `map.ready()` 拒绝。
3. 实际现象：工作台中心显示 `WebGPU 初始化提示 / WebGPU 初始化失败`，无阶段、无错误码、无重试按钮；底部 HUD 停留在 `0 tiles 0.0 MB`。

### 3.2 本机排查与自动化复现状态

- **本机无多标签压力的直接访问**：在本机独立浏览器窗口中打开 `#home` 并跳转至 `#workbench`（`861eac73-cc3e-4ec2-9ec0-a17bd81bf371`），`Natural Earth II` 3D 地球正常出图，未直接复现硬件/多标签压力下的 `requestDevice()` 拒绝；该环境差异如实记录，不伪称为本地实机已复现硬件故障。
- **代码与单元测试确定性复现**：
  1. 在 `tests/camera/planar-bootstrap.test.ts` 中模拟 `high-performance` 适配器 `requestDevice()` 抛出 `DOMException('Discrete GPU busy', 'OperationError')`、`low-power` 正常返回设备：修复前 `Map2D` / `Map25D` 直接拒绝并报错 `'WebGPU 初始化失败'`，不会尝试 `low-power`。
  2. 在 `tests/camera/planar-bootstrap.test.ts` 中模拟 `requestDevice()` 拒绝并检查报错文案：修复前 `error.message` 仅为 `'WebGPU 初始化失败'`，完全丢失 `stage`、`causeCode` 和 `causeMessage`。
  3. 在 `tests/scene/unified-raster.test.ts` 中模拟 `workers.submit` 抛出 `GeoForgeError(WORKER_CRASH)` 而 `fetch` 仍在挂起：修复前 `imagePromise` 被 `imageController.abort()` 中止后误抛出 `TILE_LOAD_FAILED`，覆盖了真实的 `WORKER_CRASH`；模拟 `pipeline` 拒绝时挂起的 `fetch` 和 `worker` 信号未被中止。

## 4. 定位过程与根因

通过全仓检索字符串 `'WebGPU 初始化失败'`（全仓唯一出处为 `src/packages/preset-2d/src/map-2d.ts`）并沿 `WorkbenchPage -> MapFull -> Map2D._bootstrapAsync -> UnifiedRaster.load` 全链路审计，确认了 4 项代码级缺陷：

1. **错误类分叉与根因掩盖（已证实）**：`src/packages/preset-2d/src/map-2d.ts` 声明了独立于 L0 `src/packages/core/src/infra/errors.ts` 的 `class GeoForgeError extends Error`。`_bootstrapAsync()` 末尾 `if (cause instanceof GeoForgeError) throw cause;` 对所有 L0 `GeoForgeError`（`TILE_LOAD_FAILED`、`WORKER_CRASH`、`SHADER_COMPILE_FAILED` 等）以及浏览器 `DOMException` 恒为 `false`，一律覆盖成 `'WebGPU 初始化失败'`，并且 `WorkbenchPage` 未将 `context.stage` 与 `cause` 输出至控制台或 UI。
2. **适配器降级未覆盖 `requestDevice()`（已证实）**：`requestGpuAdapterWithFallback()` 仅在 `requestAdapter()` 返回 `null` 时继续下一档；当 `high-performance` 返回非空适配器但 `adapter.requestDevice()` 因双显卡切换、驱动重置或多标签显存紧张失败时，直接中止，未尝试 `low-power` 和 `{}` 选项。
3. **三路并行加载的连带取消误判（已证实，引入于 `aa23509`）**：`UnifiedRaster.load()` 并行等待 `imagePromise`、`gridPromise`、`pipelinePromise`。`gridPromise` 失败调用 `imageController.abort()` 后，`imagePromise` 的 `.catch()` 只检查外层 `signal.throwIfAborted()`，于是把连带取消的 `AbortError` 包装成 `TILE_LOAD_FAILED`，且结果汇总优先检查 `imageOutcome` 导致根因被覆盖；同时 `pipelinePromise` 失败未取消对侧两个控制器。
4. **宿主页生命周期与可恢复性缺陷（已证实）**：
   - `src/studio/home/WebGPUHeroFX.tsx` 的 `GPUCanvasContext` 为局部变量，组件卸载直接 `device.destroy()` 而未先 `context.unconfigure()`。
   - `src/studio/WorkbenchPage.tsx` 将 `locale` 列入 WebGPU 引擎创建 `useEffect` 依赖，切换中英文会销毁并重建 `MapFull`；`onError` 用 `msg.includes('GPU_DEVICE_LOST')` 判断设备丢失（但 `error.message` 是中文 `'WebGPU 设备已丢失'`，`GPU_DEVICE_LOST` 在 `error.code` 上）；错误卡片无重试按钮。

## 5. 修复过程

1. **`src/packages/preset-2d/src/map-2d.ts`**：
   - 引入 L0 `GeoForgeError as CoreGeoForgeError`。
   - 将 `requestGpuAdapterWithFallback` 升级为 `requestGpuDeviceWithFallback(gpu, isDestroyed)`，按 `{ powerPreference: 'high-performance' }` → `{ powerPreference: 'low-power' }` → `{}` 联合执行 `requestAdapter` + `requestDevice` 降级；对已销毁实例及时 `device.destroy()` 并中断，避免延迟设备泄漏；同时完整保留无可用适配器时重试 3 次 `requestAdapter` 的既有契约。
   - 新增 `buildBootstrapErrorDetail(stage, cause)`，在保留 `GeoForgeErrorCode.GPU_INIT_FAILED`、`context.stage` 与原始 `cause` 的前提下，将阶段、L0/DOM 错误码与底层错误摘要写入 `message` 和 `context`（`causeCode`、`causeMessage`），并在开发模式输出完整 `devError` 日志。
2. **`src/packages/scene/src/unified-raster.ts`**：
   - 在 `load()` 中引入局部独占哨兵 `siblingAbort`，`pipelinePromise` 拒绝时同步中止 `imageController` 与 `gridController`。
   - `imagePromise` 与 `gridPromise` 在检测到自身子控制器被对侧中止（且外层 `signal` 未中止）时直接抛出 `siblingAbort`，严禁包装成 `TILE_LOAD_FAILED`。
   - 汇总 `[pipelineOutcome, gridOutcome, imageOutcome]` 拒绝原因时优先返回非 `siblingAbort` 的真正根因，确保 `decodedBitmap` 仍在 `finally` 中无条件关闭。
3. **`src/studio/home/WebGPUHeroFX.tsx`**：
   - 在 effect 作用域保存 `gpuContext`，为其 `boot()` 同步补齐 `high-performance` → `low-power` → `{}` 适配器与设备降级，为 `configureSize()` 补充卸载保护，并在 cleanup 中先 `try { gpuContext?.unconfigure(); } catch {}` 再 `device?.destroy()`。
4. **`src/studio/WorkbenchPage.tsx`**：
   - 新增并导出 `formatWebGPUInitError(err, locale)`，在 `MapFull`、`Globe3D` 初始化异常及运行时 `GPU_DEVICE_LOST`（同时判断 `error.code` 与 `message`）路径统一展示阶段/错误码/原因，并在 DEV 模式写入 `console.error`。
   - 通过 `localeRef` 读取最新语言，将 `locale` 移出 WebGPU 初始化 `useEffect` 依赖，消除切换语言触发引擎全量重建。
   - 新增 `retryNonce` 状态与错误卡片内的“重新初始化 / Retry Initialization”按钮，支持不刷新整页直接重试 WebGPU 初始化。
5. **回归测试**：
   - `tests/camera/planar-bootstrap.test.ts`：新增 `high-performance` `requestDevice()` 失败后自动降级到 `low-power` 成功初始化，以及失败消息保留 `stage` / `causeCode` / `causeMessage` 的回归用例（同时覆盖 `Map2D` 与 `Map25D`）。
   - `tests/scene/unified-raster.test.ts`：新增 Worker 崩溃与渲染管线失败时正确中止对侧任务并保留根因错误（不误报 `TILE_LOAD_FAILED`）的回归用例。
   - `tests/app/studio-router-i18n.test.ts`：新增 `formatWebGPUInitError` 中英文诊断格式化测试。

## 6. 修复验证与回归

### 6.1 自动化测试、类型检查、分层依赖与生产构建

执行环境：Windows 11、Node `v22.23.2`、Vitest `v4.1.3`、Vite `v8.1.5`。

1. **回归单元测试**：
   - 命令：`npx vitest run tests/camera/planar-bootstrap.test.ts tests/layer-geojson/planar-integration.test.ts tests/scene/unified-raster.test.ts tests/app/workbench-imagery.test.ts tests/app/studio-router-i18n.test.ts`
   - 结果：**5 个测试文件、115 项测试全部通过**（`planar-bootstrap.test.ts` 22 项、`planar-integration.test.ts` 42 项、`unified-raster.test.ts` 42 项、`workbench-imagery.test.ts` 3 项、`studio-router-i18n.test.ts` 6 项）。
   - 修复前后差异：
     - `high-performance` `requestDevice()` 抛错时，修复前直接以 `'WebGPU 初始化失败'` 拒绝；修复后自动回退至 `low-power` 并成功触发 `load` / `idle`。
     - 设备阶段失败时，修复前错误消息仅为 `'WebGPU 初始化失败'`；修复后明确包含 `阶段: device`、`OperationError` 与底层 `cause.message`，同时保持既有 `code: GPU_INIT_FAILED`、`context.stage` 和 `cause` 契约。
     - `UnifiedRaster.load()` 在 Worker 抛出 `WORKER_CRASH` 或管线编译抛出 `SHADER_COMPILE_FAILED` 时，修复前存在误报 `TILE_LOAD_FAILED` 或未取消对侧请求的问题；修复后对侧 `AbortSignal` 立即中止且精准抛出原始根因。
2. **静态类型与分层架构检查**：
   - 命令：`npx tsc --noEmit` → 通过（0 错误）。
   - 命令：`npm run check:deps` → 扫描 406 个 `.ts` 文件，无跨层依赖违规。
3. **生产构建与格式检查**：
   - 命令：`npm run build`（`tsc && vite build`）→ 2.46s 构建成功（0 错误）。
   - 命令：`git diff --check` → 通过（0 空白或冲突标记错误）。

### 6.2 真实 WebGPU 浏览器回归验证

- **验证入口**：临时本地 Vite 开发服务器 `http://localhost:3016/`，桌面视口 `1440×900`，原生 WebGPU 渲染。
- **验证链路与结果**：
  1. 从 `#home` 正常渲染 WebGPU Hero FX 并点击顶栏“在线体验”跳转至 `#workbench`（验证 `WebGPUHeroFX` 先 `unconfigure()` 再 `destroy()` 卸载衔接）：`#workbench` 正常完成 3D 地球渲染（`8 tiles`、`26.4 MB`、`0` 个 `[role="alert"]` 错误遮罩、`0` 条 console error、`0` 条 uncaught page error）。
  2. 在 `#workbench` 先将 3D 地球平移/缩放至非默认相机位姿（`-145.913, 89.427`，`3D Z3.60`），再点击顶栏 `EN` 切换英文与 `中文` 切回中文：界面文本正确切换，画布尺寸与实时 WebGPU 相机位姿及瓦片缓存（`8 tiles · 26.4 MB`）完整保持未重置，确认语言切换不再触发 WebGPU 引擎重建。
  3. 切换顶栏 `3D → 2D → 3D` 视图模式：均平滑切换且 `0` 报错。
  4. 未验证项说明：本机自动化单标签页 Chromium 环境未直接触发多标签页 GPU 进程压力导致的真实 `high-performance` `requestDevice()` 硬件拒绝，该分支通过 `tests/camera/planar-bootstrap.test.ts` 的双显卡故障注入回归用例验证。

## 7. 结论与后续状态

- **结论**：已修复并验证（所有 4 项已证实的代码级根因均已修复并通过 115 项单元测试、类型检查、分层依赖检查、生产构建及真实 WebGPU 浏览器回归验证）。
- **尚存真实限制**：若用户所在浏览器本身被系统策略禁用 WebGPU、显卡驱动崩溃尚未恢复或已打开过多高显存占用 3D 标签页导致 `high-performance`、`low-power` 和默认档 `requestDevice()` 全部失败，页面仍无法凭空恢复硬件能力；但修复后界面与控制台将精确暴露失败阶段、错误码和底层原因，并允许用户在关闭多余标签或驱动恢复后直接点击“重新初始化”按钮就地恢复。
- **提交追溯**：本修复随本记录文档一起提交至本地 `master` 分支（具体哈希可通过 `git log -- doc/bug-fixes/2026-12-28-workbench-webgpu-init-failure.md` 追溯）。
