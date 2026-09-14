# 反向视锥的物理平面与远平面归一化

## 1. 问题与状态

2026-09-14，基线 `058a1d9`。状态：已修复并验证。S0 审计发现 core/math/frustum 把 row2 命名为近面、row3-row2 命名为远面，与有限反向投影相反。通用 normalizePlane 在法线长度不超过 1e-8 时跳过归一化，Globe 的独立实现则在不超过 1e-10 时把整个平面置零。

近/远下标颠倒影响按物理平面读取的调用方；未归一化的远平面不能正确进行以世界单位计量的球体剔除，置零平面完全失去裁剪能力。已有遍历六平面的点/AABB 集合不因交换名字本身改变，但必须修正平面尺度和公开顺序。

## 2. 环境与复现

1. 在基线构造 near=2、far=10、FOV=π/2 的有限反向透视，调用 extractPlanes。第 4 个下标应为 `[0,0,-1,-2]`（近），第 5 个应为 `[0,0,1,10]`（远）；旧函数相反。
2. 构造 near=1、far=1e12 的有限反向透视，得到法线长度约 1e-12 的有效远平面。旧阈值分别跳过归一化或将它置零，球心在远面之外 1% 且半径 1e8 的球会失去正确的远面排除条件。
3. 将同一 VP 整体乘以正尺度 1e-250 或 1e250，几何半空间应保持不变；直接平方计算法线长度会下溢或溢出。

数值条件来自修复前源码并由 [独立数学用例](../../tests/core/math/frustum.test.ts) 固定。真实渲染使用 Windows 11、Edge 153.0.4234.32、Intel gen-12lp，fallback=false；页面和命令沿用 [Globe 验证入口](../../tests/browser/verify-globe-depth.cjs)。

## 3. 根因与修复

近面为 `w-z>=0`，远面为 `z>=0`。将提取集中到 L0 的 writeReversedFrustumPlanes；Globe 覆盖/裁剪实际调用该函数，删除重复归一化算法。extractPlanes 保留便捷入口并允许传入缓存输出。

归一化使用 Math.hypot，不以固定正阈值丢弃小法线。先验证全部矩阵和目标存储，再以两遍方式计算/发布全部平面；无效系数、退化平面和输出重叠产生结构化错误，旧结果不被部分覆盖。热路径使用已有六个 plane 缓冲，无新 TypedArray。

## 4. 验证

- 定向测试 `npm test -- tests/core/math/frustum.test.ts tests/camera/globe-depth.test.ts`：26 项通过，覆盖透视/正交物理平面、侧面、点/球/AABB、缩放不变性、存储复用与失败原子性。
- 完整 `npm test`：35 文件 / 405 项通过。
- `node --experimental-websocket tests/browser/verify-globe-depth.cjs`：北京太空、轨道、低空、倾斜、日期变更线与两极七个生产 Globe 场景通过；屏幕往返误差小于 0.1 像素，GPU/运行时错误为空。拾取、帧绑定、Resize、DepthManager 及 25 个 CSM 用例同时通过。常见相机条件不声称出现修复前可见画面变化。
- `npx tsc --noEmit`、`npm run check:deps`、`npm run build`、`npm run check:bundle` 通过。应用 JS gzip 170.60 kB；既有原始 chunk 大于 500 kB 提示仍在，独立 preset 包预算仍为 NOTE。
- 原始环境与场景结果：[s0-frustum.json](../3d-effects/validation/s0-frustum.json)。固定截图沿用同一浏览器运行产生的忽略目录 `artifacts/globe-depth.local/`。

## 5. 结论

有限反向视锥提取和 Globe 调用链已修复并验证。场景使用有限远平面，退化或无限远投影不进入此有限视锥 API；通用无限远数学函数未改变。本次不代表其他 S0 深度消费者或跨模式专项已完成。
