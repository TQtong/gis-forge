# 包体检查漏计主页主脚本与样式

## 问题概述

2026-12-15，集成复核发现 `npm run check:bundle` 将含主脚本、Worker 和 CSS 的主页报告为 JS gzip 5.6 KiB、CSS 0 KiB。所需行为是逐个测量实际构建产物、累加所有 JS 和 CSS 文件的 gzip 字节数，按用户要求取消体积阈值及相应警告和失败条件。

## 复现环境与前置条件

基线 `ad9a199`，Windows、Node.js 22、Vite 8.1.5。项目根目录已有开发依赖。构建运行于命令行，不涉及浏览器请求。

## 复现步骤与证据

1. 执行 `npm run check:bundle`。修复前退出码为 0，生成的 `dist/bundle-report.json` 只有 `index.html` 和 `worker-thread-C9HssE9A.js`。Worker 被记为 54,057 字节、gzip 5,775 字节。JS、CSS 总计均显示 PASS。
2. 核对 `dist/assets/` 并使用 Node 的 `gzipSync` 单独压缩实际文件。主脚本为 1,088,108 字节、gzip 339,760 字节，Worker 为 52,793 字节、gzip 18,822 字节，CSS 为 24,466 字节、gzip 5,607 字节。JS 合计 gzip 358,582 字节。
3. 执行 `npm run build` 验证构建输出。Worker 行显示 `52.79 kB` 且无 gzip，紧接的 CSS 行显示 `24.46 kB │ gzip: 5.64 kB`，主包行显示 `1,088.10 kB │ gzip: 342.48 kB`。

## 根因

脚本从 Vite 进度日志读取大小，主包的千位分隔符使匹配失败。Worker 行没有 gzip 字段，原正则又跨行读取下一行的 CSS 大小。获得一部分记录时不会再扫描磁盘，因而同时漏算主脚本和样式。

## 修复过程

构建成功后遍历 dist 中的实际文件，逐文件读取长度、执行 gzipSync 并按 JS 与 CSS 分组。HTML 仅列出，不纳入总量。保留构建失败、无有效 JS、无法读取产物和写入报告失败的非零退出码，构建失败时覆盖上次成功报告。

2026-12-15 按用户要求取消体积判定。命令行和 JSON 只报告大小，去除 JS、CSS 以及未独立构建的预设配额、告警和超限退出逻辑。旧报告的 budgets、budgetBytes 与成功行 status 字段已一并移除。仓库中未发现依赖这些字段的其他程序。

## 验证与状态

1. npm test -- tests/scripts/check-bundle-size.test.ts 共 6 项通过。覆盖含千位符和缺失字段的日志、子目录、独立 Worker、JS 与 CSS 大文件、缺少输出以及构建失败后残留的旧产物。大文件测试包括约 1.5 MiB 的非易压缩脚本，命令退出码为 0，无体积警告。
2. npx tsc --noEmit 和脚本及其测试的独立 TypeScript 严格检查通过。npm run check:deps 通过。
3. npm run check:bundle 实测开发中的工作区 JS gzip 361943 字节，CSS gzip 5607 字节，退出码 0。报告 dist/bundle-report.json 包含主脚本和 Worker，无预算字段。不同提交的产物字节数随代码变化。
4. 本次变更仅影响统计脚本和相应验收说明。Vite 自带的单个分块提示与本脚本相互独立。

## 2026-12-15 并行回归环境

运行 npm test -- --maxWorkers=3 时其他 94 个测试文件通过，脚本的 6 个进程测试全部触发 Vitest 默认的 5 秒超时。最慢一次启动独立 CLI、生成和校验临时项目共 11.5 秒，而子进程自身已有 20 秒强制期限，外层在子进程截止前就宣布失败。

仅为该测试组设置与子进程期限匹配的等待时间，并额外保留 5 秒用于临时目录准备、断言和清理。子进程期限、业务超时和所有断言保持不变。单独运行 6 项全部通过，独立脚本类型检查与 npm run check:bundle 均通过。
