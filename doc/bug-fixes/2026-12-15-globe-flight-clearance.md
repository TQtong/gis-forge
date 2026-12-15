# 3D 城市间低空飞行穿入椭球

## 问题概述

2026-12-15 复核模式切换后的城市间飞行。3D 地球相机应沿地表方向过渡，在独立的高度曲线上保持安全净空。修复前从北京飞往上海的中段进入椭球内部，正俯视的目标还会遗留错误方位和滚转。相机数值与生命周期回归已通过，浏览器画面未验证。

## 复现环境与前置条件

基线 `659c80c`，Windows 11，Node 22，1200 × 800 CSS 像素，设备像素比 1。参考平面 zoom 15，对应低空飞行的起点为北京 [116.3974, 39.9093] 度、高度 1769 米，终点为上海 [121.4737, 31.2304] 度、高度 1972 米。方位均为 0°，俯仰均为 -90°。直接驱动 Globe3D 使用的 Camera3D，无 DEM、影像网络或 GPU 前置要求。

## 复现步骤与证据

1. 在仓库根目录执行下列 PowerShell 命令，以受控的单调时钟在 1200 毫秒飞行中每 300 毫秒更新一次。

```powershell
node --require tsx/cjs -e 'globalThis.__DEV__=false; const {createCamera3D}=require("./src/packages/camera-3d/src/index.ts"); let now=0; globalThis.performance={now:()=>now}; const c=createCamera3D({position:{lon:116.3974,lat:39.9093,alt:1769},pitch:-Math.PI/2,minimumZoomDistance:100}); const a=c.flyToPosition({lon:121.4737,lat:31.2304,alt:1972,pitch:-Math.PI/2,duration:1200}); for(now=0;now<=1200;now+=300){c.update(300,{width:1200,height:800,physicalWidth:1200,physicalHeight:800,pixelRatio:1}); console.log(now,c.getPosition(),c.getOrientation(),a.state)}'
```

2. 检查每帧眼点的 WGS84 高度、相机朝向和动画状态。预期至少保留 100 米净空，并在结束时水平滚转为零、方位为零。
3. 实测高度依次为 1769、-9974.067、-20480.037、-9838.138、1972 米。结束状态为 finished，最终方位和滚转均约为 -0.27153 弧度。

## 定位过程与根因

`Globe3D.flyTo` 已将目标位置和角度传入 `Camera3D.flyToPosition`。隔离相机后仍稳定出现负高度。检查 `Camera3D.ts` 中的 `_tickAnim`，发现原代码对两端 ECEF 位置做直线插值，地球弦线中段位于地表下方。视线与上向量也直接在固定世界空间插值，中段偏离当地法线，导致正俯视退化时保留错误方位。原路径未逐帧检查有效净空。

## 修复过程

1. 在 `src/packages/camera-3d/src/Camera3D.ts` 为飞行起点和终点建立大地法向。用叉积长度与点积求短弧圆心角，绕大圆平面转动法向和切向。短途和越过日期线都遵循短弧。精确对跖点有多条等长航线，选起点正东作确定的初始切向。同点保留原位置，只过渡高度和方向。
2. 以缓动后的弧长比例 s 插值端点高度，叠加 `4s(1-s)` 倍的抬升量。抬升量按 WGS84 长半轴对应的大圆弓高计算，再按两端剩余限高约束整条曲线。每帧应用现有碰撞开关、最小高度、最新地表净空及最大高度，再转回双精度 ECEF 眼点。
3. 按大圆切向平行移动局部参考方向，方位偏角走最短路径，俯仰和滚转在局部基中插值。用东、北、天重建视线和屏幕方向，避免正俯视时叉积退化和跨极点时翻转。终帧使用目标经纬度和方向。
4. 启动前检验经纬度、姿态、高度和时长，非法目标不替换正在进行的飞行。立即飞行、替换、取消、停止、销毁均结算对应句柄。自定义缓动返回非法值时取消该飞行并返回结构化错误。移除原先为计算终点额外构造的临时相机。

## 修复验证与回归

重跑原 PowerShell 命令，实测 0、300、600、900、1200 毫秒高度为 1769、13613.034、24270.149、13752.596、1972 米。中点经纬度为 [119.0733761710, 35.5963846789] 度，终点方位为 0，滚转约 5.55 × 10⁻¹⁷ 弧度，句柄状态为 finished。

`npm test -- tests/camera/globe-flight-clearance.test.ts tests/camera/camera-3d.test.ts tests/preset-3d/globe-imagery-zoom.test.ts tests/app/view-transfer.test.ts --maxWorkers=1 --no-isolate` 通过 4 文件 45 项。

- 用独立的大圆中点公式核实航线，每 10 毫秒检查北京至上海的高度、视线与地表法向、正交基和矩阵有限性。
- 检查跨日期线的短弧、相反方向间的最短转角与抛物线高度比例。南北极前后相邻向量点积大于 0.99999，精确和近似对跖点均能到达。
- 检查动态抬升最低净空、最高限高、原地旋转、垂直升降、零时长、替换、取消、停止、销毁及非法输入。

## 结论与后续状态

相机在原场景的穿地及终帧姿态错误已消除。净空验证通过相机现有的最低高度接口动态输入。此次未接入新的 DEM 数据提供方，未在浏览器实测在线地形或 WebGPU 画面。

## 集成复验

2026-12-15，独立运行相机飞行、应用换算、影像缩放与搜索目标共 4 个文件 31 项通过。npx tsc --noEmit、npm run check:deps（378 个文件）、npm run build 通过，npm test -- --maxWorkers=3 共 100 个文件、1004 项通过。Chrome 扩展未连接（Browser is not available: chrome），真实 WebGPU 绘制和浏览器操作未验证。
