# 切换英文（EN）模式后 API 文档正文与多处工作台文案仍显示中文

## 1. 问题概述

- **问题标题**：切换英文（`EN`）模式后，API 文档 JSDoc 正文与工作台多处动态文案/代码注释仍显示中文
- **发现日期**：2026-12-30
- **当前状态**：已修复并验证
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

### 阶段二：49 个子包 API 文档全量英文翻译与双语渲染（已完成）
- **双语数据契约（`src/studio/api-docs/types.ts`）**：为 `ApiPackageDoc`（`docCommentEn`）、`ApiSymbolDoc`（`summaryEn`、`deprecatedEn`、`examplesEn`）、`ApiMemberDoc`（`summaryEn`、`deprecatedEn`、`examplesEn`）、`ApiParamDoc`（`descriptionEn`）、`ApiReturnDoc`（`descriptionEn`）及 `ApiSearchIndexEntry`（`summaryEn`）补充可选英文译文字段；仅当原文本含 CJK 汉字时输出对应 `*En` 字段，英文原生注释直接复用主字段以控制包体大小。
- **全量英译词典与严格生成门禁（`scripts/api-docs-i18n/en-part-01.json` ～ `en-part-25.json`、`scripts/generate-api-docs.ts`）**：
  - 按分片词典完成当前全仓库 **49 个子包、1,160 个导出符号、4,822 个公开成员** 涉及的全部 **5,832 条** 去重中文 JSDoc / `@example` 注释的完整英文翻译，累计填充 **7,618 个** 英文文档字段，含 209 条含中文注释代码示例（保持 TypeScript 代码 100% 语法等价，仅翻译注释与中文示例标签），并覆盖同期合入的 `DamReservoirLayer` 水库仿真 API；
  - `scripts/generate-api-docs.ts` 自动按文件名序加载 `scripts/api-docs-i18n/*.json` 并启用严格校验门禁（默认若存在任何未翻译 CJK 条目或译文含 CJK 即以非零状态退出，防止日后中文回流）；同时生成双语 `api-catalog.generated.json` 与 `api-search-index.generated.json`。
- **双语前端展示与跨语种检索（`src/studio/api-docs/{SymbolDetailView.tsx,PackageOverviewView.tsx,catalog.ts,search-index.ts}`、`src/studio/ApiDocsPage.tsx`、`src/studio/CommandPalette.tsx`）**：
  - `SymbolDetailView` 与 `PackageOverviewView` 在 `locale === 'en'` 时全面消费 `*En ?? primary`（包头部说明、符号主描述、废弃警示、参数说明、返回值说明、示例代码与全部公开成员描述/参数/返回值/示例），成员实时筛选同时匹配中英文描述；
  - `ApiDocsPage` 搜索结果摘要切换双语显示，搜索框占位符动态使用 `API_CATALOG.symbolCount.toLocaleString()` 取代写死的 `1,054`；
  - `catalog.ts`、`search-index.ts` 与 `CommandPalette.tsx` 同步检索并按语言展示英文摘要，使英文关键词（如 `Bowring geodetic`）在 `#api` 与 `⌘K` 全局命令面板均可直接命中对应符号。
- **全量零中文回归测试（`tests/app/api-docs-catalog.test.ts`）**：新增自动化遍历校验，覆盖全部 49 个包、全部符号、全部成员、参数、返回值、废弃提示、示例与轻量搜索索引，断言英文模式解析结果 **0 个 CJK 字符**，并专项断言用户截图中的 `@gis-forge/core` → `ecefToGeodetic` 返回含 `Bowring` 的纯英文说明。

## 6. 修复验证与回归

- **阶段一提交**：`d03a510`（`fix(studio): eliminate remaining Chinese text leaks in English mode`）
- **阶段二提交**：`c854eb7`（`feat(docs): add complete English API documentation translations and bilingual UI`）
- **API 文档生成**：`npm run docs:api` 通过（严格模式退出码 0：49 packages, 1,160 symbols, 4,822 members, 7,618 EN fields populated from 5,832 translations，0 missing, 0 CJK in EN）。
- **自动化测试**：`npx vitest run tests/app/` 全部 **11 个测试文件、109 项测试通过**（含 Studio 英文 UI / 代码生成 / 空间分析 / 底图提示 / 遥测格式化零 CJK 断言，及全库 49 包 API 文档零 CJK 与英文搜索回归测试）。
- **类型检查与生产构建**：`npx tsc --noEmit` 0 错误；`npm run build`（`tsc && vite build`）成功（9.44s），`ApiDocsPage` 与 `api-search-index.generated` 维持独立懒加载 chunk，首页初始包体零膨胀。
- **真实浏览器英文模式全页巡检**（`http://localhost:3018/`，单标签实测，排除语言切换按钮 `中文`）：
  - `document.documentElement.lang === "en"`，`document.title === "GIS-Forge — Unified 2D/2.5D/3D Native WebGPU GIS Engine"`（0 CJK）；
  - `#home`（含全部 4 个 Quick Start 代码页签）：**0 CJK**，0 控制台错误；
  - `#workbench`（含左侧 Scenes / Layers & Data / Draw & Measure / Spatial Analysis（Jenks `4 classes`）/ 3D Effects、右侧 Attributes / Style / Live Code 英文注释及底部状态条）：**0 CJK**，0 控制台错误；
  - `#telemetry`（GPU 适配器标签 `intel · gen-12lp` 与数据来源标签 `Studio Workbench · Live Workbench`）：**0 CJK**，0 控制台错误；
  - `⌘K` 全局命令面板（空态、搜索 `ecefToGeodetic` 英文摘要、搜索 `116.40, 39.91` 显示 `Fly to Coordinates`）与 `Guide` 操作指南弹窗：**0 CJK**，0 控制台错误；
  - `#api`（`preset-full` 包总览、`BufferOps`、`ShaderAssembler`、英文检索 `Bowring` 及用户原反馈页面 `#api?pkg=core&symbol=ecefToGeodetic` 完整概述/签名/参数表/返回值/示例）：**0 CJK**，0 控制台错误；
  - `#examples`：页面外壳、侧栏与代码编辑器均为 **0 CJK**（巡检期间仅观测到同期并行任务引入的实验性水库着色器 `meta` 保留字触发的引擎底层中文错误串，该并行改动不属于本任务范围）。

## 7. 结论与后续状态

- 当前状态：已修复并验证。Studio 全站英文 UI、辅助工具/实时代码生成以及全部 49 个子包的 API 文档均已完成英文国际化并通过自动化测试、构建与真实浏览器巡检；严格校验门禁已内置于 `npm run docs:api` 与 `tests/app/api-docs-catalog.test.ts`，防止后续中文回流。
