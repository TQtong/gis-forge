# GeoJSON 解析任务对合法点返回未实现

## 问题概述

2026-12-15 排查用户报告中的 GeoJSON 数据链路。L3 Worker 接受 `geojson-parse` 任务后应向图层提供 L0 要素和点坐标索引。修复前合法点触发解码错误，2D、2.5D 圆点图层均无法通过该任务获得几何。解析与消息分发已修复并验证。

## 复现环境与前置条件

Windows 11，Node.js 22.23.2，仓库已安装开发依赖。基线 `fd48a5c` 的 Worker 分发函数。内存点坐标为 [116.3974, 39.9093] 度。直接调用消息入口，无网络、缓存、浏览器、视口或 GPU 前置要求。

## 复现步骤与证据

1. 在仓库根目录用 PowerShell 运行下列命令。
2. 检查返回消息的 `ok`、`error` 和 `code`，以及正常结果的要素与点索引。

```powershell
node --require tsx/cjs -e 'const {handleWorkerMessage}=require("./src/packages/runtime/src/worker-entry.ts"); globalThis.__DEV__=false;console.log(handleWorkerMessage({id:"geo-1",type:"geojson-parse",payload:{type:"Point",coordinates:[116.3974,39.9093]}}));'
```

实测返回 `ok: false`、`code: 'DATA_TILE_DECODE'`，错误信息为 `Worker task "geojson-parse" is not implemented in L0 worker-entry (MVP).`。预期返回成功消息，含一个要素及三元组 [0, 116.3974, 39.9093]。

## 定位过程与根因

输入是内联点，直接调用分发函数已经失败，排除网络和图层样式。检查 `src/packages/runtime/src/worker-entry.ts` 发现 `geojson-parse` 与其他未实现任务共用抛错分支，未解析输入，未产生索引。

## 修复过程

1. 在 `src/packages/runtime/src/geojson-parser.ts` 实现 `parseGeoJSON`。UTF-8 字节使用严格解码，文本支持开头的 BOM，三种输入形式随后共用一套校验。解析失败通过 `GEOJSON_PARSE_FAILED` 返回首个错误的字段路径，避免向图层交付部分数据。
2. 按 L0 规范读取七种几何，检查经纬度范围、有限海拔、折线长度、内外环闭合。集合和属性限制为 64 层嵌套，防止循环引用或过深输入耗尽栈空间。空要素集合有效，跳过空几何的要素，缺省或 null 属性转为空对象，保留数字 0 和空字符串 ID。
3. 逐个要素按输入顺序生成独立副本。仅 Point 和 MultiPoint 贡献点索引，嵌套几何集合中的点关联其所属要素在输出数组中的下标。三元组使用 Float64Array，保留双精度经纬度，原始海拔留在几何中。这样图层无需再次展开多重集合。
4. 在 `worker-entry.ts` 的 `handleWorkerMessage` 分发解析任务，将点索引缓冲区列入可转移对象，并从运行时包入口导出 `ParsedGeoJSON` 类型。

## 修复验证与回归

`npm test -- tests/runtime/geojson-parser.test.ts --maxWorkers=1` 通过 8 项。覆盖 UTF-8、文本、内联输入、精度、七种几何、嵌套集合、空数据、属性隔离和索引映射。非法字节、稀疏数组、越界坐标、非有限数、错误 ID、未闭合内外环及过深或循环输入均得到结构化错误。

重跑原复现命令，实测返回 `ok: true`、一条 Feature、`Float64Array(3) [0, 116.3974, 39.9093]` 和一个 24 字节可转移缓冲区。将纬度改为 91 度，实测返回 `ok: false`、`code: 'DATA_GEOJSON_PARSE'`，错误指出 `$.coordinates[1]`。

## 结论与后续状态

合法点可经 Worker 消息入口完成解析，非法坐标能定位到具体分量。此处在 Node.js 中验证解析和消息分发，未启动浏览器或验证 WebGPU 像素。图层绘制另见[圆点图层记录](2026-12-15-geojson-circle-render.md)。

主 Agent 复验了 `npm test -- tests/runtime/worker-dispatch.test.ts tests/runtime/geojson-parser.test.ts --maxWorkers=1 --no-isolate`，13 项全部通过，含 UTF-8、多点索引、非法输入和缓冲身份验证。类型检查、分层检查和生产构建通过。Node worker_threads 加载生产线程入口并转接消息，原始北京点返回与上述分发相同的结果，移交 24 字节缓冲。
