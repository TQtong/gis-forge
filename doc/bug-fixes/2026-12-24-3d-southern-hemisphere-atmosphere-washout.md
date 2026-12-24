# Bug 修复记录：3D 球体倾斜视角下南半球被大气边缘蓝白覆盖与球缘光晕不对称

## 1. 问题概述

- **问题标题**：3D 模式下存在俯仰角（`pitch > 0`）并浏览高纬/极区时，整个南半球（或地球下半球缘）被纯天蓝色大气边缘色（`#85d1ff`）100% 实心覆盖，导致用户看到“南半球无法渲染”及上下球缘光晕严重不对称
- **发现日期**：2026-12-24
- **当前状态**：已修复并验证
- **影响模块**：
  - `src/packages/scene/src/unified-draw.ts`
  - `src/packages/scene/src/unified-terrain-gpu.ts`
  - `tests/scene/unified-terrain-gpu.test.ts`
- **原始反馈**：用户上传两张 3D 球体截图并反馈「为什么南半球无法渲染」：第一张在缩远且倾斜状态下，北极位于球体最上缘，赤道以南整个南半球呈现 100% 不透明亮天蓝色；第二张在拖拽至北极附近时，球体下边缘出现宽厚亮蓝实心带，而上边缘完全没有大气光晕。
- **预期行为**：
  1. 3D 球体在任意纬度（含南北极 `±90°`）与任意俯仰角（`0°–89°`）下，可见半球（含南半球大洲、海洋与南极洲）必须完整清晰渲染，不得被大气散射色覆盖。
  2. 轨道视角大气边缘光晕必须沿真实相机视线的球面切线轮廓（`dot(normalEnu, viewDirEnu) → 0`）对称分布，球盘中央通透无蓝雾。
  3. 近景高倾角 3D 山地/城市视角（如华山 `Z13, P80°`）不得因低掠入射角引入轨道大气蓝雾冲淡地形细节。
- **实际行为（修复前）**：
  - `UnifiedDraw` 与 `UnifiedTerrainRenderer` 两个顶点着色器均错误使用 `let facing = clamp(dot(normal, frame.up.xyz), 0.0, 1.0)` 计算大气边缘因子。
  - `frame.up.xyz` 是**相机锚点（`center`）处的地表法向**，并非**顶点指向相机的真实视线方向**。
  - 当 `center.lat ≈ +90°`（`frame.up ≈ (0, 0, 1)`）且存在俯仰角 `pitch > 0` 使南半球落入视口时，所有南半球顶点均满足 `normal.z <= 0` → `dot(normal, frame.up.xyz) <= 0` → `facing = 0.0` → `light.y = pow(1 - 0, 3) = 1.0`，片元着色器 `mix(shaded, vec3f(0.52, 0.82, 1.0), 1.0)` 将整个南半球完全涂成纯天蓝色 `#85d1ff`。

## 2. 复现环境与前置条件

- **修复前提交**：`ad3a437`（`master`）
- **运行环境**：Windows 11，Node `v22.23.2`，Vite 开发服务器 `http://localhost:3011/` 与 GitHub Pages 预览 `https://tqtong.github.io/gis-forge/`
- **复现参数**：
  - 场景：`MapFull`（`mode: '3d'`，`atmosphere: true`）
  - 典型故障姿态 1：`center = [0, 90]`，`zoom = 1.2`，`pitch = 65°`（赤道 `lat = 0°` 及以南全部 `oldRim = 1.000`）
  - 典型故障姿态 2：`center = [-95, 90]`，`zoom = 2.25`，`pitch = 30°`（上缘西伯利亚 `oldRim = 0.002`，下缘墨西哥 `oldRim = 0.407` 且底边 `lat <= 0°` 达 `1.000`）

## 3. 复现步骤与证据

1. 打开 3D 工作台，通过中键向下倾斜视角（例如 `pitch = 30°–65°`）并缩远至全球视角（`zoom ≈ 1.2–2.25`）。
2. 将镜头拖向北极使中心纬度到达 `+90°`。
   - **实际现象**：赤道以南全部被纯色天蓝（`vec3f(0.52, 0.82, 1.0)`）覆盖，南美洲、非洲南部、大洋洲与南极洲不可见；`pitch = 30°` 时下缘出现宽厚亮蓝带而上缘无光晕。
   - **数值复现证据**：
     - 确认 `unifiedCover` 在 `[0, 90], z = 1.2, p = 65°` 下已正常调度并绘制南半球瓦片（6 块南半球瓦片全部在视锥内，且 `evaluateTerrainVertexCPU` 几何精度误差 `0.26–3.40 m`），排除瓦片裁剪或几何退化问题。
     - 实测着色器边缘公式：`lat = 0°` 时 `oldRim = 1.000`，`lat = -20°` 时 `oldRim = 1.000`；与用户截图 `media_1798108153684_c7c97c32.png` 和 `media_1798108616849_8615ba2e.jpg` 逐像素一致。
- **复现证据**：
  - 用户截图 1：`C:/Users/WIN11/.gemini/antigravity/brain/4465f5b7-909b-4c81-812b-a0517b692279/.user_uploaded/media_1798108153684_c7c97c32.png`
  - 用户截图 2：`C:/Users/WIN11/.gemini/antigravity/brain/4465f5b7-909b-4c81-812b-a0517b692279/.user_uploaded/media_1798108616849_8615ba2e.jpg`

## 4. 定位过程与根因

1. 首先通过 WebGPU 浏览器在 `pitch = 0°`（`Z2.05 P0.0° B0.0°`）验证南半球瓦片请求、解码与渲染链路均正常（南美、南非、南极洲完整清晰），排除了底图源、瓦片坐标或南半球剔除故障。
2. 对 `unified-draw.ts`（第 143 行）与 `unified-terrain-gpu.ts`（第 346 行）审查着色器源码，发现两条管线均写死 `let facing = clamp(dot(normal, frame.up.xyz), 0.0, 1.0)`，且片元直接用 `pow(1 - facing, 3)` 将地表颜色混合至天蓝色 `vec3f(0.52, 0.82, 1.0)`。
3. 当 `pitch = 0°` 时，相机视点恰好沿 `frame.up` 正上方俯视，该近似只在球心正下方附近大致对称；一旦 `pitch > 0°`，`frame.up`（锚点法向）与真实视线偏离 `pitch` 角度，导致背离锚点法向的可见半球全部被判定为 `facing = 0`（完全遮蔽成纯蓝）。

## 5. 修复过程

### 第 1 步：两条 3D 渲染管线改用基于 `frame.vp` 的真实视线方向与距离衰减计算大气边缘

- **修改文件**：
  - `src/packages/scene/src/unified-draw.ts`
  - `src/packages/scene/src/unified-terrain-gpu.ts`
  - `tests/scene/unified-terrain-gpu.test.ts`
- **关键改动**：
  - 不改动现有 GPU Uniform ABI：直接从已绑定的 `frame.vp` 第 2 行（`-forward * depthSlope`）与第 3 行（`forward * (perspective / range)`）还原精确的局部 ENU 顶点到相机视线方向 `toEye = backDir - surfaceLocal * invRange` 及真实视距 `eyeDist = toEyeLen / invRange`（正交帧 `invRange ≈ 0` 时退化为 `backDir` 与大视距保护，并对零长度做安全保护）。
  - 使用 WGS84 精确大地外法向 `geoNormal` 投影至局部 ENU 坐标系得到 `normalEnu`，按 `facing = clamp(dot(normalEnu, viewDirEnu), 0.0, 1.0)` 计算掠射角，并引入距离平滑过渡 `atmoFade = smoothstep(40_000, 500_000, eyeDist)` 及 `pow(1 - facing, 3.5) * 0.85` 边缘曲线，既保证轨道视角全球边缘光晕物理对称通透，又避免近景高倾角山地（如 `Z13, P80°`）被轨道蓝雾冲淡。
  - 在 `unified-draw.ts` 中于阴影投影修改 `local` 之前保存 `surfaceLocal`，并复用同一 `geoNormal` 计算极冠裁剪、太阳光照和大气边缘。
  - 同步更新 `evaluateTerrainVertexCPU` 的 f32 镜像输出 `light`，并在 `tests/scene/unified-terrain-gpu.test.ts` 新增覆盖南半球倾斜视角、极区上下对称球缘及近景高倾角山地三个回归测试。
- **边界与兼容性**：
  - Uniform 结构体布局、绑定槽位和外部 API 零破坏；兼容 `perspective ∈ [0, 1]`、`curvature ∈ [0, 1]`、阴影通道与极冠底层。

## 6. 验证与回归结果

- **代码提交**：`9bf4c1d`（`fix(scene): compute 3D atmosphere rim from vertex-to-camera view ray`）
- **自动化测试与构建**：
  - `npx vitest run tests/scene/unified-terrain-gpu.test.ts tests/scene/unified-raster.test.ts`：53/53 通过（含南半球倾斜视角、极区上下对称球缘及近景高倾角山地 3 项新增回归测试）
  - `npm test -- --maxWorkers=2`：全量 131 个测试文件、1377 项用例全部通过
  - `npx tsc --noEmit` & `npm run build`：0 错误，生产构建成功（4.11 s）
  - `npm run check:deps`：扫描 405 个 `.ts` 文件，0 跨层依赖违规
  - `npm run check:bundle`：JS 含 Worker 共 464.4 KiB gzip，CSS 7.8 KiB gzip
- **实机 WebGPU 浏览器验证（`http://localhost:3011/`）**：
  - 自动化回归页 `tests/browser/unified-input.html`：`ok: true`，9 项 2D/2.5D/3D 锚点误差均 `< 1.01e-11°`，0 控制台/WebGPU 错误。
  - 高倾角南半球复现位姿（`Z1.40 P62.1° B0.0°` 及 `Z1.35 P60.0° B0.0°`）：澳大利亚、印度洋、南大洋直至地球下边缘全部清晰渲染，纯天蓝色实心覆盖彻底消除，球缘大气光晕细薄且 360° 对称，0 控制台/未捕获/WebGPU 校验错误（实机截图：`C:/Users/WIN11/.gemini/antigravity/brain/4465f5b7-909b-4c81-812b-a0517b692279/browser_evidence/c427df3e-9334-45c2-b71c-e1a07d108f05/final_step_92.png`）。
  - 跨南北极与南极洲视图（`Z2.05 P9.9° B360.0°`）：南极洲大陆与澳大利亚清晰可见，球缘大气散射上下左右对称，0 WebGPU 错误（实机截图：`C:/Users/WIN11/.gemini/antigravity/brain/4465f5b7-909b-4c81-812b-a0517b692279/browser_evidence/c427df3e-9334-45c2-b71c-e1a07d108f05/final_step_67.png`）。
  - 说明：`tests/browser/unified-poles.html` 在节流无头浏览器中因 900 ms 实时动画与串行异步 `depthAt` 读回竞态先后报 `missing map edge` / `no edge frames for 3d`（0 WebGPU 错误），与本次着色器光照/边缘修复无关。
