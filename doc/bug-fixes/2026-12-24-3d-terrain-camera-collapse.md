# Bug 修复记录：3D 模式下高倾角/近景地形坍缩为模糊平面及相机穿地

## 1. 问题概述

- **问题标题**：3D 模式下（`MapFull` `mode: '3d'`）高倾角或近景山地区域地形坍缩为平坦模糊的远景瓦片，并伴随近景边缘瓦片缺失黑洞与相机穿地
- **发现日期**：2026-12-24
- **当前状态**：修复中（已完成第 1～3 步代码修复与模块验证，待执行全量回归、构建及真机 WebGPU 验证）
- **影响模块**：
  - `src/packages/layer-cesium-terrain/src/unified-terrain-cover.ts`
  - `src/packages/scene/src/unified-planar-cover.ts`
  - `src/packages/scene/src/unified-raster.ts`
  - `src/packages/view-morph/src/unified-view.ts`
  - `src/packages/preset-full/src/map-full.ts`
- **原始反馈**：用户继 2.5D 相机穿地修复后反馈「3D模式也要修复，」，并附带 `UnifiedWorkbench`（`Bing Maps Aerial`）3D 模式下的一张截图：整个视口下半部为平坦、极度模糊的橄榄绿地面延伸至笔直地平线，上半部为深蓝色天空，高精山地起伏和影像细节完全消失。
- **预期行为**：
  1. 在 3D 模式（`curvature = 1`）及弯曲过渡态（`0 < curvature < 1`）下，无论倾角升高到 `65°–89°`（视口出现天空与地平线），近景与中景山地地形和影像均应保持连续清晰的多级自适应细节（`Z14–Z19`），严禁整幅退化回 `z = 3` 全球粗网格。
  2. 在 3D 近景山地（`Z17–Z19.2`，`P0°–P89°`）中，受高差影响的坡面与深谷瓦片必须完整落入视锥，不出现边缘多边形黑洞。
  3. 在 3D 模式（含地形开启、地形尚未就绪、DEM 未覆盖海面/空洞区域及纯球体模式）下，相机视点与近裁剪面四角必须始终保持在真实渲染地形网格、DEM 源高程和 WGS84 椭球面之上，严禁钻入地下或裁剪穿模。
- **实际行为（修复前）**：
  1. 在 3D 模式中当倾角抬高使任意屏幕边界射线落入天空（`view.unproject(...) === null`）时，`UnifiedRaster.cover()` 因仅对 `curvature === 0` 启用自适应视锥覆盖，触发 `globe = true` 后回退到全球均匀 `z = 3` 网格（64 块 5,000 km 瓦片 + 16 块极冠瓦片 = 状态栏 `⬡ 80`），导致华山等山区瞬间坍缩成极度模糊的平坦橄榄绿表面。
  2. 在 `Z18` 近景（`P0°`、`P44.2°`）时，`cover()` 仅在 `h = 0` 处反投影 9 个点，忽略地形高差，导致边缘深谷/山脊瓦片漏选，出现黑色多边形缺口。
  3. 触发 `z = 3` 坍缩后，每块 156 km 网格间距在 WGS84 球面上产生约 477 m 弦高误差且缺失真实山地起伏，叠加 `Z19.2` 近距离与 `null` 采样跳过椭球底面检查，造成相机贴地穿模。

## 2. 复现环境与前置条件

- **修复前提交**：`7453ba6`（`master`，2.5D 穿地修复完成后工作区干净）
- **运行环境**：Windows 11，Node `v22.23.2`，Vite 开发服务器 `npm run dev`（监听 `http://localhost:3011/`），内置 WebGPU 浏览器
- **访问入口**：`http://localhost:3011/`（`UnifiedWorkbench`，默认 `mode: '3d'`，底图 `Bing Maps Aerial` + `Natural Earth II` 极冠，地形 `https://sooncps.xwbuilders.com/api/ugis-dataprocess/v1/terrain/NhBLlMx3/`，`terrain-exaggeration: 1.8`）
- **关键参数**：
  - 坐标：华山附近 `[110.08, 34.485]`、`[110.08, 34.50]`、`[110.08, 34.515]`（度）
  - 缩放：`Z15.12`、`Z17.10`、`Z18.00`、`Z19.20`
  - 倾角：`P0°`、`P44.2°`、`P70°`、`P89.0°`；方位角：`B0°`、`B90°`、`B180°`、`B270°`
  - 视口：`1440×900` CSS 像素（地图画布约 `890×780`）

## 3. 复现步骤与证据

1. 启动 `npm run dev`，在支持 WebGPU 的浏览器中打开 `http://localhost:3011/`，保持顶部切换为 `3D` 模式。
2. 等待 `Bing Maps Aerial` 与 `ugis-terrain` 就绪后，飞至华山 `[110.08, 34.485]` 并缩放至 `Z15–Z17.10`。
3. 按住鼠标中键向下拖动增大倾角至 `P70°–P89°`（天空进入视口顶部）。
   - **实际现象**：状态栏瓦片数突变为 `⬡ 80`，整个华山山区与高清航空影像瞬间消失，变成与用户截图一致的平坦模糊橄榄绿地平线。
   - **预期结果**：近景山地保持 `Z15–Z17` 清晰起伏与高清影像，远景向地平线平滑降级，瓦片数不超过 64 块地形瓦片预算。
4. 保持 `3D` 模式，在 `[110.08, 34.50]` 缩放至 `Z18.00`、`P0°` / `P44.2°` 观察视口边缘，再缩放至 `Z19.20` 增大倾角至 `P89.0°`。
   - **实际现象**：`Z18` 边缘因未计入高差包围盒出现黑色多边形空洞；`Z19.20`、`P89.0°` 再次退化为 `⬡ 80` 并在近距山地出现地形穿切。
- **复现证据**：
  - 用户原始截图：`C:/Users/WIN11/.gemini/antigravity/brain/4465f5b7-909b-4c81-812b-a0517b692279/.user_uploaded/media_1798095297877_b60c4dea.jpg`
  - 同场景实机 WebGPU 复现截图（`Z17.10 P89.0° B90.0° | ⬡ 80`，与用户截图完全一致）：`C:/Users/WIN11/.gemini/antigravity/brain/4465f5b7-909b-4c81-812b-a0517b692279/browser_evidence/ebedc0fe-889d-4d36-9dbf-ce762f44907f/final_step_50.png`

## 4. 定位过程与根因

通过源码审查与实时 WebGPU 状态核对，已证实 4 个叠加根因（并排除了经典 `Globe3D`——当前工作台与截图均运行 `MapFull` 的 `mode: '3d'`）：

1. **根因 1（主因）：`UnifiedRaster.cover()` 未对 3D/弯曲投影启用自适应视锥覆盖**（`src/packages/scene/src/unified-raster.ts`、`src/packages/scene/src/unified-planar-cover.ts`）
   - `cover()` 仅在 `style.curvature === 0`（2.5D 平面）时调用 `planarCover()`；在 3D（`curvature = 1`）或弯曲过渡（`0 < curvature < 1`）时跳过该分支。
   - 一旦倾角升高使 9 个反投影采样点之一命中天空，`globe` 置为 `true`，均匀网格因 `4^z > 64` 逐级退化至全球 `z = 3`（64 块主瓦片 + 16 块极冠 = `⬡ 80`），导致近景精度与地形起伏彻底丢失。
   - 即使 `globe === false`，9 点反投影仅在 `local.z = 0` 采样，未按地形高差区间测试 3D 视锥，近景深谷/峭壁在视口边缘被漏选形成黑洞。
2. **根因 2：`computeUnifiedTerrainCover()` 未还原 `camera.targetElevation` 局部偏移**（`src/packages/layer-cesium-terrain/src/unified-terrain-cover.ts`）
   - `UnifiedDraw` 顶点着色器将全部地形顶点扣除 `local.z -= targetShift`，`camera.position[2]` 是相对聚焦高程的局部 `ez`。
   - `computeUnifiedTerrainCover()` 直接拿未还原的 `ez` 计算地平线剔除（在 4140 m 山顶 `Z18` 误以为视点仅在海拔 30 m，将真实 230 km 地平线错算成 ~20 km），且视锥包围盒的竖向区间未扣除 `targetShift`，导致高海拔山峰与下方深谷的视锥相交判断偏移。
3. **根因 3：3D 模式下 `UnifiedRaster.updateTerrain()` 跳过流式等待**（`src/packages/scene/src/unified-raster.ts`）
   - `waiting` 条件被限定为 `style.curvature === 0`，在 3D 模式飞入尚未解码完成的山区 DEM 瓦片时，不会等待焦点/近边 DEM 到达，直接发布海平面 `0 m` 网格闪烁。
4. **根因 4：3D 模式缺少海平面 WGS84 椭球底面保底约束**（`src/packages/view-morph/src/unified-view.ts`、`src/packages/preset-full/src/map-full.ts`）
   - `UnifiedView.requiredEyeZ()` 在 `sample()` 返回 `null`（DEM 覆盖外海面或瓦片未到，实际仍按 `h = 0` 渲染椭球面）时直接跳过检查；`MapFull.synchronize()` 在 3D 无地形或 `provider.ready` 前未启用约束，在 `Z20–Z22, P89°` 下相机与近裁剪面可贴近或穿透椭球面。

## 5. 修复过程

### 第 1 步：`layer-cesium-terrain` 修复 `computeUnifiedTerrainCover` 高程偏移与地平线计算

- **修改文件**：
  - `src/packages/layer-cesium-terrain/src/unified-terrain-cover.ts`
  - `tests/layer-cesium-terrain/unified-terrain-cover.test.ts`
- **关键改动**：
  - 从 `camera.targetElevation` 读取有限的 `targetShift`，在 WGS84 单位球地平线剔除中使用 `eyeUp = ez + targetShift` 还原真实海拔，修复高海拔近景被误判为低空近地平线的问题；同时保证负海拔盆地（`eye2 <= 1`）安全跳过地平线剔除。
  - 按瓦片经纬区间计算 WGS84 法向与局部天向点积区间 `[dMin, dMax]`，结合 `perspective = 1 - orthographic` 求得与 `UnifiedDraw` 着色器完全一致的局部天向高程区间 `[zLow, zHigh]`（扣除 `targetShift`），并在调用方省略 `minElevation/maxElevation` 时确保覆盖焦点自身高程 `targetHeight`。
  - 保持 SSE 距离计算锚定在目标高度参考面 `[z0, z1]`，避免高差包围盒包住相机引发近景瓦片细分爆炸。
- **边界与兼容性**：
  - 保持 `targetElevation` 为 `0` 或未设置时与原有行为完全一致；覆盖正/负海拔、近景高倾角、日界线、极区及 `NaN`/`Infinity` 非法高程输入。
- **对应提交**：`2d6d9c7`

### 第 2 步：`scene` 新增 3D/弯曲自适应视锥与地平线覆盖，并补齐 3D DEM 流式等待

- **修改文件**：
  - `src/packages/scene/src/unified-planar-cover.ts`
  - `src/packages/scene/src/unified-raster.ts`
  - `tests/scene/unified-raster.test.ts`
- **关键改动**：
  - 将 `unified-planar-cover.ts` 扩展为通用 `unifiedCover()`（保留 `planarCover()` 兼容导出）：在 `curvature > 0`（3D 球体与弯曲过渡）分支中，使用精确的 Float64 大地纬度 `atan2(origin[4], rho * (1 - e²))` 与从 `view.vp` 第 3 行还原的视点局部 ENU 位置，按 WGS84 单位球地平线剔除背面半球（先还原 `targetShift`），以经纬区间法向点积 `[dMin, dMax]` 计算扣除 `targetShift` 后的局部天向包围盒 `[zLow, zHigh]` 与横向高程余量，逐片（跨 `±π` 对跖经线自动拆片）通过 WebGPU 6 面反向深度视锥及单屏外框余量测试，并在目标高度参考面上以 `ratio²` 透视透视压缩比贪心细分至 64 块预算上限。
  - 在 `UnifiedRaster.cover()` 中：对 3D/弯曲带地形视图（`perspective > 0 && terrain && curvature > 0`）始终调用 `unifiedCover()`，同时消除高倾角 `z = 3`（`⬡ 80`）坍缩与 `Z18` 近景边缘深谷漏选黑洞；对 3D/弯曲无地形视图在 `globe || z < ideal - 1` 时同样调用 `unifiedCover()`，避免无地形高倾角退化。
  - 在 `UnifiedRaster.update()` 中取消 `curvature === 0` 限制，确保 3D 地形请求也优先拉取焦点瓦片；在 `UnifiedRaster.updateTerrain()` 中对 3D 模式同样启用 `terrain.pendingAt()` 焦点与近边等待，防止首次飞入山区 DEM 尚未到达时闪烁海平面 `0 m` 平面网格。
- **边界与兼容性**：
  - `curvature === 0` 平面 2.5D 路径逻辑完全不变；覆盖 `WebMercator` 与 `Geographic` 双瓦片矩阵、南北极冠、日界线跨片、全球总览背面剔除及 `curvature = 0.5` 过渡态。
- **对应提交**：`3628680`

### 第 3 步：`view-morph` 与 `preset-full` 加固 3D 椭球底面保底与高海拔远裁剪面

- **修改文件**：
  - `src/packages/view-morph/src/unified-view.ts`
  - `src/packages/preset-full/src/map-full.ts`
  - `tests/view-morph/world-camera.test.ts`
  - `tests/preset-full/terrain-camera.test.ts`
- **关键改动**：
  - 在 `UnifiedView.requiredEyeZ()` 中，将 DEM 未覆盖区域（`sample()` 返回 `null`，渲染层仍按海平面 `0 m` 绘制）作为 `0 m` 地面参与碰撞检测；同时明确保留有限负海拔（如死海 `-430 m`）并继续忽略 `NaN`/`Infinity` 非法值。
  - 在 `UnifiedView.update()` 中按真实海拔 `horizonHeight = this.range + Math.max(0, terrain?.targetShift ?? 0)` 计算地平线远面，防止在 4140 m 等高山峰顶近景（`Z18–Z19.2`）高倾角时远方 100–235 km 真实山脉被远裁剪面截断。
  - 在 `MapFull.synchronize()` 中对 `v[5] > 0 && (active || this.sample || v[6] > 0)` 启用碰撞约束，确保无地形图层或 `terrain.provider.ready` 前的纯 3D 球体在 `Z20–Z22, P89°` 下同样不会穿透 WGS84 椭球面，同时不影响 `1500 m` 建筑阴影、`8000 m` 日落等全部球体预设。

## 6. 修复验证与回归

### 第 1 步验证（已通过）

- 执行命令（Node `v22.23.2`）：
  - `npx tsc --noEmit` → 通过（0 错误）
  - `npm run check:deps` → 通过（403 `.ts` 文件，0 违规）
  - `npx vitest run tests/layer-cesium-terrain/ --maxWorkers=2` → 通过（1 文件，12/12 用例通过，含新增高海拔 `targetElevation = 4140 m` 3D 地平线与视锥偏移、省略高程区间及死海 `-430 m` 盆地回归用例）

### 第 2 步验证（已通过）

- 执行命令（Node `v22.23.2`）：
  - `npx tsc --noEmit` → 通过（0 错误）
  - `npm run check:deps` → 通过（403 `.ts` 文件，0 违规）
  - `npx vitest run tests/scene/ --maxWorkers=2` → 通过（4 文件，57/57 用例通过；`tests/scene/unified-raster.test.ts` 31/31 通过，含 3D 华山 `Z17.1 P88° B90°` 高倾角焦点保持 `z >= 16`、`Z18 P0°` 山顶/深谷边缘单层全覆盖、日界线 3D 高倾角、全球总览背面剔除、极区、弯曲过渡态及 3D 流式 DEM 等待回归用例）
### 第 3 步验证（已通过）

- 执行命令（Node `v22.23.2`）：
  - `npx tsc --noEmit` → 通过（0 错误）
  - `npm run check:deps` → 通过（403 `.ts` 文件，0 违规）
  - `npx vitest run tests/view-morph/ tests/preset-full/ --maxWorkers=2` → 通过（5 文件，89/89 用例通过；其中 `tests/view-morph/world-camera.test.ts` 28/28 通过、`tests/preset-full/terrain-camera.test.ts` 6/6 通过，覆盖 3D 近景 `Z19.2 P89°` 4140 m 山顶与 4600 m 邻峰视点/近面四角穿地防护、远裁剪面覆盖 `> 235 km` 真实地平线、DEM 未覆盖区域 `null` 与纯 3D 球体 `Z22 P89°` 椭球底面保底、3D 陡脊中键拖拽无蓄压及 `1500 m` / `8000 m` 球体预设精确性）
- 全量单元测试、构建、Bundle 体积与真机 WebGPU 3D 渲染验证待随后统一执行并记录。

## 7. 结论与后续状态

- 已完成全部 4 项根因的代码修复与分步模块回归验证；下一步执行全仓库测试、构建、Bundle 检查与真机 WebGPU 实测。
