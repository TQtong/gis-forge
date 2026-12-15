# 工具栏搜索返回虚构地名，无法识别常用坐标

## 问题概述

2026-12-15，模块修复及回归通过，真实浏览器交互未验证。[开发工作台设计 §2.2](../architecture/GeoForge_DevPlayground_Part1.md) 要求搜索地点或输入坐标后能选择真实目标，最多展示 8 条。原搜索框为任意关键词生成北京附近的 5 个假地点，真实地点、未命中和网络失败没有数据依据。缺少地图回调时仍显示可用的输入框。

## 复现环境与前置条件

修复前提交 `44570c1`，Windows 11，仓库根目录下用 Node 与项目已有的 TypeScript 加载 [SearchBox.tsx](../../src/components/toolbar/SearchBox.tsx) 中的纯函数。2D、2.5D、Globe 共用输入组件，本次在地图定位之前复现，不需要特定相机、视口、缓存、网络或 GPU。

## 复现步骤与证据

1. 在原文件中截取从 `function parseDecimalCoordinatePair` 到 `export interface SearchBoxProps` 之前的纯函数，用项目 TypeScript 的 `transpile` 转译后调用。
2. 向 decimal 解析器传入 `116.4，39.9`，向 DMS 解析器传入 `39°54′N 116°23′E`。两次实测都返回 null，预期分别为 [116.4, 39.9] 和约 [116.383333, 39.9]。
3. 输入非法的 `116°90′00″E 39°90′00″N`，实测被折算为 [117.5, 40.5]，应拒绝分钟越界。
4. 对 `无此虚构地名` 调用 mockCandidates，首条为 `mock-0`、`示例地点 · 无此虚构地名`、`北京市`、[116.46000000000001, 39.91]，缩放 14。

## 定位过程与根因

坐标正则只允许英文逗号或经度在先且度、分、秒全部存在的形式，未检查每轴的分、秒范围。地点候选从字符串长度生成，420 毫秒计时器以 error 和 empty 两个固定关键词模拟网络状态。组件把缺失的定位回调替换成空函数，选择完成后只输出日志。

## 修复过程

1. 在 [place-search.ts](../../src/components/toolbar/place-search.ts) 归一化中英文标点，按轴解析十进制、度分和度分秒。裸数字按经度、纬度读取，标注方向时接受两种轴序。分秒范围为 [0, 60)，禁止把超出 90° 的裸纬度自动换到经度轴。坐标跳转保留原精度和 zoom 15。
2. [SearchBox.tsx](../../src/components/toolbar/SearchBox.tsx) 接入 [本地地名索引](../../src/components/toolbar/local-places.ts)。默认在本地匹配，站点地名文件的请求 URL 不携带关键词。仅在显式配置 `VITE_GEOCODER_URL` 时，向该 HTTP(S) 地址提交 `q` 与 `limit=8`，不携带凭据或页面引用，不自动跟随重定向。
3. 服务需返回 GeoJSON FeatureCollection。读取具有有效 Point、名称和经纬度的记录，支持 name、label、display_name 或 title，附加区域与可选 zoom。重复或无效记录跳过，按服务排序最多展示 8 项。空响应和空列表显示无匹配，HTTP、解析或索引加载失败显示可重试错误，不再以输入词模拟状态。
4. 输入变更、关闭、卸载或地图回调失效时中止旧查询。请求代次和结果关键词共同阻止旧结果覆盖新输入。输入法组合时暂停检索与按键选择。搜索框在地图不可用时禁用，可用时使用组合框、活动选项和状态播报。方向键循环选择，Enter 确认或重试，Escape 关闭。定位由宿主提供的 onFlyTo 执行。

## 修复验证与回归

2026-12-15 在 Windows 11 仓库根目录执行以下命令。

```powershell
npm test -- tests/app/place-search.test.ts --maxWorkers=1 --no-isolate
npx tsc --noEmit --pretty false --strict --skipLibCheck --target ES2023 --module ESNext --moduleResolution bundler --allowImportingTsExtensions --jsx react-jsx --lib 'ES2023,DOM,DOM.Iterable' --types 'vite/client,@webgpu/types' src/components/toolbar/SearchBox.tsx src/components/toolbar/place-search.ts tests/app/place-search.test.ts
git diff --check -- src/components/toolbar/SearchBox.tsx
```

[专项测试](../../tests/app/place-search.test.ts) 42 项通过，模块严格类型检查和已跟踪文件差异检查通过。原中文逗号和纬度在先的度分输入分别返回 [116.4, 39.9] 和约 [116.383333, 39.9]，90 分与超界经纬度被拒绝。未配置服务时仅调用注入的离线查询。真实空集合产生空结果，过期成功、失败与关闭后的响应均不发布。React 服务端渲染验证了组合框标签及缺失定位回调时的禁用属性。

## 结论与后续状态

已验证解析、请求参数、异常与取消、方向键高亮及初始渲染。测试拦截了全部地名服务请求，未连接真实服务，未操作浏览器。实际键盘、触屏、地图飞行和临时标记联动未在本次模块验证中执行。对应提交可由本文件的 Git 历史追溯。

## 三模式集成和数据来源

地名索引来自 [Natural Earth Populated Places 5.1.2](https://www.naturalearthdata.com/downloads/10m-cultural-vectors/10m-populated-places/)，按其[公共领域使用条款](https://www.naturalearthdata.com/about/terms-of-use/)整理。源码保留生成工具和输入文件的 SHA-256。下载 [10m 完整数据](https://naturalearth.s3.amazonaws.com/10m_cultural/ne_10m_populated_places.zip) 后在仓库根目录执行 `python scripts/build-place-index.py path/to/ne_10m_populated_places.zip`，得到 public/search/places.json。构建只需已签入的静态文件，不需要 Python、远程数据或新 npm 依赖。

1. 索引使用源文件的 7342 个城镇点及多语种名称，按地图显示等级和人口排序。查询时优先精确匹配，随后匹配前缀及包含关系。离线检索不覆盖所有街道、门牌和兴趣点。
2. 默认只请求站内的静态文件。可选环境变量 VITE_GEOCODER_URL 指向自托管服务，GET 参数为 q 和 limit，响应为 GeoJSON FeatureCollection，其中 Point 提供经纬度，properties.name、region 和 zoom 提供地名、地区和可选缩放。检索不附带凭据，服务不可用、15 秒超时或索引损坏可在搜索框重试。
3. 初步复核发现带括号、数组、WKT 与中文轴名的坐标可能被当作关键词。修复后在本地解析，并拦截未完成及错误坐标。以测试替身确认这些请求没有发送到配置的远端。普通带门牌号的地址仍可查询。
4. 地图就绪后才开放定位。平面模式通过临时 circle 图层实现，地球模式使用点实体，五秒后自动移除。在前一次定位结束前重选地点会取消旧计时器。快速切换、失败或退出时只释放当前会话拥有的资源。超出 Mercator 纬度范围会提示切换地球模式。
5. 实测视口 1200 × 800 CSS 像素、DPR 2、北京 [116.3974°,39.9093°]、缩放 15。2D 为正俯视，2.5D 俯仰 45°、方位 30°。受控设备下验证真实点解析、飞行、命中、替换、过期与清理。3D 相机按实际视口和垂直视场换算目标高度，瓦片坐标系统按 512 CSS 像素的基础世界换算。

## 验证结果

- 搜索、定位、相机切换和地球实体点等 6 个测试文件共 119 项通过。全量 `npm test -- --maxWorkers=3` 共 100 个文件 1004 项通过。类型、分层、构建、体积统计和验收脚本语法检查通过。
- 运行 `npm run dev` 后在 Chrome 访问 [/tests/browser/planar-location.html](../../tests/browser/planar-location.html)。保持页面可见，自动检查 2D 和 2.5D 的点像素、查询、光照和五秒移除，再点击各画面保留的橙色原点检查真实事件。3D 通过 [/tests/browser/globe-frame-graph.html?points=1](../../tests/browser/globe-frame-graph.html?points=1) 检查实体点像素。Chrome 扩展未连接（Browser is not available: chrome），真实 WebGPU 绘制和浏览器操作未验证。未连接真实地名服务，未测实际设备帧率。

## 2026-12-15 带方向前缀的括号坐标复验

独立复验基线 5278ba4，配置模拟的远端地名服务。将 (N39.9093 E116.3974) 和 [东经116.3974, 北纬39.9093] 输入搜索框。预期仅本地解析，实际两条原文都会进入 q 参数。初版只检查左括号后的数字与符号，遗漏了以方向开头的坐标。没有对外发送真实请求。

修复将外层括号识别与单轴方向解析分开。左括号起始的输入即使尚未闭合也只在本地处理。匹配成功才允许飞行，格式错误时显示提示。未包裹的普通门牌地址仍可查询。运行 npm test -- tests/app/place-search.test.ts，修复前相关 5 项失败，修复后全部 54 项通过。npx tsc --noEmit、npm run check:deps、npm run build 通过，npm test -- --maxWorkers=3 通过 100 个文件 1008 项测试。未连接真实地名服务。
