# 地球交互的椭球射线求交错误

## 1. 问题概述

- 标题：相机位于椭球内部时中键倾斜和屏幕地球拾取失效
- 发现日期：2026-09-20
- 当前状态：已修复并验证
- 影响模块：`src/packages/preset-3d/src/globe-interaction.ts`
- 用户可见影响：地球交互使用的射线求交只取二次方程近端根。相机位于椭球内部或刚好在表面时，近端根可能为负数，代码会错误地报告“未命中”，导致中键倾斜枢轴回退到相机正下方，出现视图跳动、倾斜中心漂移和拖拽行为不连续。

预期行为是像 Cesium `IntersectionTests.rayEllipsoid` 一样，根据射线起点相对于椭球的位置选择前向交点：椭球外取最近前向交点，椭球内取离开椭球的交点，表面向内时取当前点，表面向外时无交点。

## 2. 复现环境与前置条件

- 代码基线：提交 `ab6899e`（`fix(camera-3d): derive globe center from view ray`）
- 启动命令：`npm run dev -- --host 0.0.0.0 --port 3010`
- 访问入口：`http://127.0.0.1:3010/`
- 浏览器：Chrome，启用 WebGPU；视口约 `758x482` CSS 像素
- 模式：3D Globe；WGS84 椭球；交互启用 rotate、zoom、tilt

## 3. 复现步骤与证据

1. 启动开发服务器并打开 Globe 3D 页面。
2. 将相机高度压到椭球表面附近，再执行中键拖拽倾斜。
3. 观察 `tilt3DCore` 调用 `_rayEllipsoidIntersect64`。修复前函数只计算 `(-B - sqrt(discriminant)) / (2A)`；当射线起点在椭球内，该根为负数，函数返回 `null`。
4. 预期中键倾斜仍围绕当前屏幕中心的前向椭球交点连续旋转；实际会进入备用的相机正下方枢轴，造成交互中心跳变。

与 Cesium 源码对照：`packages/engine/Source/Core/IntersectionTests.js` 的射线椭球求交会区分外部、内部和表面起点，并选择有效的前向根；不会把内部相机的离开交点误判为未命中。

## 4. 定位过程与根因

1. 对照 `ScreenSpaceCameraController.tilt3DOnEllipsoid`，确认倾斜枢轴依赖射线与椭球的前向交点。
2. 检查本项目 `_rayEllipsoidIntersect64`，发现始终取近端根，且仅以 `t < 0` 判断未命中。
3. 对椭球内部起点，近端根位于射线反方向，远端根才是有效的离开交点，因此该判断错误地丢弃了可用交点。

## 5. 修复过程

- 将求交改为 WGS84 缩放空间的二次方程，显式计算起点的缩放平方范数、方向范数和点积。
- 椭球外选择最近的非负根；椭球内选择离开椭球的正根；表面向内返回 `t=0`，表面向外返回无交点。
- 对零方向、负判别式和浮点舍入产生的轻微负根进行边界处理，保持 Float64 输出，不引入每帧分配。

## 6. 修复验证与回归

已执行：

- `npm test -- --run tests/camera/globe-geometry.test.ts`：通过，5 个测试通过。
- `npx tsc --noEmit`：通过。
- `git diff --check`：通过。
- `TEST_BASE_URL=http://127.0.0.1:3010 node --experimental-websocket tests/browser/verify-globe-interaction.cjs`：真实 Chrome/WebGPU 通过 10 个场景（orbit、low、tilted、space、north、south、dateline、dateline-west、minimum、maximum）；16/48 次滚轮和 8 次中键拖拽均完成，最大锚点漂移约 `0.0000016513px`。

新增单测还覆盖了椭球外进入、椭球内离开、表面向内、表面向外和表面切线五种射线边界。

## 7. 结论与后续状态

射线求交根选择已修复并通过单元、类型和真实 WebGPU 交互回归。该记录只覆盖这一几何根因；Cesium 掠射点回退、极点约束和其他鼠标路径仍需独立验证，不在本步宣称全部交互问题已解决。
