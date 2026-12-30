# 切换英文（EN）模式后 API 文档正文与多处工作台文案仍显示中文

## 1. 问题概述

- **问题标题**：切换英文（`EN`）模式后，API 文档 JSDoc 正文与工作台多处动态文案/代码注释仍显示中文
- **发现日期**：2026-12-30
- **当前状态**：修复中
- **影响模块**：
  - `scripts/generate-api-docs.ts`、`src/studio/api-docs/*`（API 目录生成、搜索索引、详情页与包总览页）
  - `src/studio/CommandPalette.tsx`、`src/studio/HomePage.tsx`、`src/studio/ExamplesPage.tsx`、`src/studio/TelemetryPage.tsx`、`src/studio/telemetry-store.ts`、`src/studio/StudioShell.tsx`、`src/studio/StudioApp.tsx`
  - `src/studio/WorkbenchPage.tsx`、`src/studio/WorkbenchLeftDrawer.tsx`、`src/studio/analysis-catalog.ts`、`src/studio/analysis-runner.ts`、`src/studio/codegen.ts`、`src/studio/workbench-tools.ts`
  - `src/components/layout/effects-presets.ts`、`src/main.tsx`
- **用户反馈与现象**：
  - 用户切换顶部语言按钮至英文（`EN`）后，在 `#api` 页面查看 `@gis-forge/core` → `ecefToGeodetic` 时，虽然导航栏、按钮、标题（`API Docs`、`Signature`、`Parameters`、`Outline`）已切换为英文，但函数说明正文（`将 ECEF 地心笛卡尔坐标转换回大地坐标（经度、纬度、高程）...`）及参数/返回值说明仍为中文。
  - 预期行为：切换为英文模式后，全站所有界面页面（首页、在线工作台、功能实验室、API 文档、引擎监控台、`⌘K` 命令面板、操作指南）及其动态提示、代码注释、分析输出、图层/预设标签与全部 49 个子包的 API 文档内容均应完整呈现为英文，除语言切换按钮本身（`中文`）外不出现残留中文字符。

## 2. 复现环境与前置条件

- **修复前提交**：`3d26520`（前序 API 文档最后提交为 `9512422`）
- **操作系统 / 运行环境**：Windows 11，Node.js v22.23.2（Vite 开发服务器 `npm run dev`）
- **访问入口**：`http://localhost:3018/#api?pkg=core&symbol=ecefToGeodetic`（以及其他 Studio 路由 `#home`、`#workbench`、`#examples`、`#telemetry`）
- **前置条件**：点击顶栏语言切换按钮将 `locale` 切换为 `'en'`。

## 3. 复现步骤与证据

1. 启动开发服务器并打开门户首页，点击顶部栏 `EN` 按钮切换为英文模式。
2. 导航至 `API Docs`（`#api`），展开 `L0 Core, Analysis & Compat` → `core` → `ecefToGeodetic`。
   - **实际结果**：页面外壳为英文，但 JSDoc 概述、参数说明与返回值说明全部为中文（用户上传截图 `media_1798616015667_906a69ac.jpg` 红框区域）。
   - **预期结果**：概述、参数说明、返回值说明与示例代码注释均为准确英文。
3. 使用 TypeScript AST 审计全仓库 `src/studio/**` 与生成的 `api-catalog.generated.json`、`api-search-index.generated.json`，确认存在以下全项目残留中文：
   - **API 文档数据层**：`api-catalog.generated.json` 中共 7,086 个字段包含中文（去重后 5,552 条，其中非示例 JSDoc 5,344 条、含中文注释的 `@example` 208 条）；`api-search-index.generated.json` 中 816 / 1,054 条摘要为中文，导致 `#api` 详情/包总览/搜索与 `⌘K` 命令面板在英文模式下直接展示中文。
   - **首页（`HomePage.tsx`）**：`QUICK_CODE_SNIPPETS` 示例代码包含中文注释，切换 `EN` 后未切换为英文注释。
   - **工作台（`WorkbenchPage.tsx`、`WorkbenchLeftDrawer.tsx`、`codegen.ts`、`analysis-catalog.ts`、`analysis-runner.ts`、`workbench-tools.ts`、`effects-presets.ts`）**：
     - 底部底图状态条直接显示 `workbench-imagery.ts` 返回的中文提示（如 `正在加载在线影像`、`当前离线`、`在线底图不可用`）；
     - 实时代码生成器 `generateLiveWorkbenchCode` 未接收 `locale`，英文模式下全部注释仍为中文；
     - Jenks 空间分析参数单位固定 `'类'`（英文模式显示 `4类`）；
     - 标绘点/折线/面域默认名称、拾取默认标题 `'空间要素'`、本地 GeoJSON 解析错误提示及分析生成要素名称未区分语言；
     - `GLOBE_PRESETS`（`太空地球`、`晴空`、`多云`、`日落`、`夜景`、`建筑阴影`）缺少 `labelEn`，英文模式下仍显示中文；
     - `publishTelemetry` 的 `sourceName` 使用了 `scene.nameZh`，在英文监控台页头泄露中文。
   - **引擎监控台（`telemetry-store.ts`、`TelemetryPage.tsx`）**：`adapterLabel` 初始及错误文案固定中文（`检测中…`、`WebGPU 不可用…`、`未检测到可用 GPU 适配器`）。
   - **功能实验室（`ExamplesPage.tsx`）**：运行日志（`启动示例 [...]`、`初始化完成`、`运行异常`）固定中文，且搜索过滤未检索 `descEn`。
   - **全局命令面板与顶栏（`CommandPalette.tsx`、`StudioShell.tsx`、`StudioApp.tsx`、`main.tsx`）**：
     - 经纬度跳转候选固定显示 `'飞行到此坐标'`，API 符号搜索命中摘要固定显示中文 `entry.summary`；
     - 顶栏语言切换按钮 `title`/`aria-label` 在英文模式为 `'切换为中文'`；
     - `main.tsx` 初始 `Suspense` 回退文案固定 `'正在载入 GIS-Forge'`，未感知已持久化的英文语言偏好。

## 4. 定位过程与根因

1. **API 文档缺少双语数据契约与英文译文管线（主根因）**：
   - `scripts/generate-api-docs.ts` 仅将源码中的原始 JSDoc（多数编写为中文）原样提取写入 `summary`、`docComment`、`deprecated`、`params[].description`、`returns.description` 与 `examples`，`src/studio/api-docs/types.ts` 未定义对应的 `*En` 双语字段。
   - `SymbolDetailView.tsx`、`PackageOverviewView.tsx`、`ApiDocsPage.tsx` 与 `CommandPalette.tsx` 因此只能无条件展示单语种字段。
2. **部分 Studio 辅助模块未接入 `locale` 或直接引用 `*Zh` 字段（次根因）**：
   - `codegen.ts`、`workbench-tools.ts`、`analysis-runner.ts`、`telemetry-store.ts`、`effects-presets.ts`、`analysis-catalog.ts` 等辅助模块最初仅面向中文编写，部分组件虽已国际化外壳，但直接消费了这些辅助模块返回的中文字符串或 `scene.nameZh`。

## 5. 修复过程

### 阶段一：全站 Studio UI 与辅助模块英文国际化补全（已完成）
- `src/studio/types.ts`、`src/studio/telemetry-store.ts`、`src/studio/TelemetryPage.tsx`：为 `EngineTelemetrySnapshot` 增加 `sourceNameEn` 与 `adapterLabelEn`，新增 `formatTelemetryAdapterLabel` / `formatTelemetrySourceName` 按当前语言实时格式化 WebGPU 适配器状态（`检测中…` → `Detecting…` 等）与数据来源名称。
- `src/studio/StudioShell.tsx`、`src/studio/StudioApp.tsx`、`src/main.tsx`：修复顶栏语言切换按钮在英文模式下的 `title`/`aria-label`（`Switch to Chinese`），在 `StudioApp` 同步双语 `document.title`，在 `main.tsx` 初始 `Suspense` 回退按已持久化的 `gis-forge.studio.locale` 展示对应语言加载提示。
- `src/studio/HomePage.tsx`：为 `QUICK_CODE_SNIPPETS` 补充英文注释版本 `codeEn`，确保英文模式下首页代码展示与复制按钮均无中文注释。
- `src/components/layout/effects-presets.ts`、`src/studio/WorkbenchLeftDrawer.tsx`：为 `GlobePresetDefinition` 增加 `labelEn`（`Space Earth`、`Clear Sky`、`Cloudy`、`Sunset`、`Night`、`Building Shadows`），并在工作台三维特效抽屉按 `locale` 展示；同时支持 `analysis-catalog.ts` 的 `paramUnitEn`（解决 Jenks 分类参数在英文模式下显示 `4类` 的问题）。
- `src/studio/analysis-catalog.ts`、`src/studio/analysis-runner.ts`、`src/studio/codegen.ts`、`src/studio/workbench-tools.ts`、`src/studio/WorkbenchPage.tsx`：
  - `generateLiveWorkbenchCode(state, locale)` 新增 `locale` 参数，实时同步代码面板在英文模式下全部输出英文注释；
  - `runSpatialAnalysis`、`buildSketchOverlayCollections` 与 `parseUploadedGeoJSON` 支持 `locale`，英文模式下输出要素名、标绘名称与 GeoJSON 解析错误均为英文；
  - `WorkbenchPage.tsx` 新增 `localizeBasemapNotice(notice, locale)` 映射 `workbench-imagery.ts` / `globe-imagery.ts` 的全部中文状态提示，实现中英文即时切换零刷新；同时本地化拾取默认标题、标绘点/线/面名称、遥测来源名与画布无障碍标题。
- `src/studio/CommandPalette.tsx`、`src/studio/ExamplesPage.tsx`：修复 `⌘K` 经纬度候选文案（`Fly to Coordinates`）、功能实验室运行日志双语输出及 `descEn` 检索覆盖。
- 回归测试：`tests/app/studio-router-i18n.test.ts` 与 `tests/app/studio-analysis-codegen.test.ts` 新增英文模式零 CJK 字符断言；执行 `npx vitest run tests/app/` 全部 11 文件 108 项测试通过，`npx tsc --noEmit` 零错误。

### 阶段二：49 个子包 API 文档全量英文翻译与双语渲染（待执行）
- 待记录双语 schema、翻译字典生成与校验、双语搜索与渲染接入细节。

## 6. 修复验证与回归

- 待完成修复后执行单元测试、类型检查、依赖边界检查、生产构建与真实浏览器英文模式全页巡检并记录真实结果。

## 7. 结论与后续状态

- 当前状态：已完成全项目 AST 与 API 目录审计，开始按小步提交顺序实施修复。
