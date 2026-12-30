/**
 * @file GIS-Forge 源码级 TypeScript API 文档生成器。
 *
 * 使用仓库已安装的 TypeScript Compiler API（零外部新增依赖）扫描 `src/packages/*` 下全部
 * 公共入口 `src/index.ts`，通过 `TypeChecker` 与 AST 精准提取真实导出的类、函数、接口、
 * 类型别名、枚举、命名空间与对象常量（如 `BufferOps`、`GeoForgeErrorCode`），输出：
 * 1. `src/studio/api-docs/api-catalog.generated.json` — Studio 交互式 API 文档完整目录
 * 2. `src/studio/api-docs/api-search-index.generated.json` — 供 `⌘K` 命令面板秒级检索的轻量索引
 * 3. `doc/api/README.md` 与按架构层拆分的 `doc/api/*.md` — 仓库内可直接浏览的 Markdown API 参考
 *
 * 所有输出严格确定性（无时间戳），重复执行在源码未变时产生零 Git 差异。
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import type {
  ApiCatalog,
  ApiGroupId,
  ApiLayerId,
  ApiMemberDoc,
  ApiMemberKind,
  ApiPackageDoc,
  ApiParamDoc,
  ApiReturnDoc,
  ApiSearchIndexEntry,
  ApiStability,
  ApiSymbolDoc,
  ApiSymbolKind,
} from '../src/studio/api-docs/types.ts';

/** 仓库根目录绝对路径。 */
const PROJECT_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
/** 引擎包根目录。 */
const PACKAGES_ROOT = join(PROJECT_ROOT, 'src', 'packages');
/** Studio 生成 JSON 输出目录。 */
const STUDIO_OUTPUT_DIR = join(PROJECT_ROOT, 'src', 'studio', 'api-docs');
/** Markdown API 参考文档输出目录。 */
const DOC_API_DIR = join(PROJECT_ROOT, 'doc', 'api');
/** API 文档中文到英文静态词典分片目录。 */
const API_I18N_DIR = join(PROJECT_ROOT, 'scripts', 'api-docs-i18n');
/** 匹配需要英文译文的 CJK 汉字范围。 */
const CJK_CHAR_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

/** 类型字符串打印上限，防止极端展开联合类型撑爆单行签名与 JSON 体积。 */
const MAX_TYPE_STRING_LENGTH = 260;
/** 声明签名最大字符数。 */
const MAX_SIGNATURE_LENGTH = 480;
/** 常量字面量值最大预览长度。 */
const MAX_LITERAL_VALUE_LENGTH = 120;
/** 搜索索引单条摘要最大字符数。 */
const MAX_INDEX_SUMMARY_LENGTH = 140;
/** 搜索索引单符号保留的最大成员名数量。 */
const MAX_INDEX_MEMBERS = 24;

/** 符号分类展示排序权重（优先展示核心入口类与工厂函数）。 */
const KIND_SORT_ORDER: Record<ApiSymbolKind, number> = {
  class: 0,
  function: 1,
  namespace: 2,
  const: 3,
  interface: 4,
  type: 5,
  enum: 6,
};

/** 包元数据配置（层归属、排序优先级与中英文职责描述）。 */
interface PackageMeta {
  /** 侧边栏分层分组。 */
  readonly group: ApiGroupId;
  /** 主架构层。 */
  readonly layer: ApiLayerId;
  /** 同分组内的排序权重（越小越靠前）。 */
  readonly order: number;
  /** 中文职责简介。 */
  readonly summaryZh: string;
  /** 英文职责简介。 */
  readonly summaryEn: string;
}

/** 分组排序权重（从面向业务开发的 L6 预设层自顶向下至 L0 基础内核）。 */
const GROUP_SORT_ORDER: Record<ApiGroupId, number> = {
  L6: 0,
  L5: 1,
  L4: 2,
  L3: 3,
  'L1-L2': 4,
  L0: 5,
};

/** 全部 49 个官方子包的权威元数据表。 */
const PACKAGE_METADATA: Record<string, PackageMeta> = {
  // --- L6 预设组合根 ---
  'preset-full': {
    group: 'L6',
    layer: 'L6',
    order: 0,
    summaryZh: '统一 2D / 2.5D / 3D 单画布全量预设入口（MapFull 与全套预设类）',
    summaryEn: 'Unified 2D / 2.5D / 3D single-canvas preset entry (MapFull & full preset bundle)',
  },
  'preset-2d': {
    group: 'L6',
    layer: 'L6',
    order: 1,
    summaryZh: '轻量 2D 平面正交地图预设、内置控件工厂与引擎初始化编排器',
    summaryEn: 'Lightweight 2D orthographic map preset, built-in controls, and engine initializer',
  },
  'preset-25d': {
    group: 'L6',
    layer: 'L6',
    order: 2,
    summaryZh: '2.5D 透视倾斜与光照阴影建筑白模地图预设（Map25D）',
    summaryEn: '2.5D perspective tilt & building extrusion map preset (Map25D)',
  },
  'preset-3d': {
    group: 'L6',
    layer: 'L6',
    order: 3,
    summaryZh: 'WGS84 真实椭球数字地球、大气散射与后处理特效预设（Globe3D）',
    summaryEn: 'WGS84 true-ellipsoid 3D digital globe, atmosphere, and effects preset (Globe3D)',
  },

  // --- L5 扩展、交互、后处理与数据源 ---
  extensions: {
    group: 'L5',
    layer: 'L5',
    order: 0,
    summaryZh: 'EP1–EP6 扩展点注册表、生命周期沙箱、错误隔离与后处理链',
    summaryEn: 'EP1–EP6 extension registry, lifecycle sandbox, fault isolation, and post-process chain',
  },
  'interaction-draw': {
    group: 'L5',
    layer: 'L5',
    order: 10,
    summaryZh: '矢量要素交互绘制工具（点、折线、多边形与吸附预览）',
    summaryEn: 'Interactive vector drawing tools for points, polylines, polygons, and previews',
  },
  'interaction-edit': {
    group: 'L5',
    layer: 'L5',
    order: 11,
    summaryZh: '几何顶点拖拽编辑、增删节点与撤销重做交互工具',
    summaryEn: 'Interactive geometry vertex editing, node insertion/deletion, and undo/redo',
  },
  'interaction-measure': {
    group: 'L5',
    layer: 'L5',
    order: 12,
    summaryZh: '基于 WGS84 椭球测地线的距离与面积交互量测工具',
    summaryEn: 'Interactive WGS84 geodesic distance and area measurement tools',
  },
  'interaction-select': {
    group: 'L5',
    layer: 'L5',
    order: 13,
    summaryZh: '点选、框选与套索要素选择交互工具',
    summaryEn: 'Point, box, and lasso feature selection interaction tools',
  },
  'interaction-split': {
    group: 'L5',
    layer: 'L5',
    order: 14,
    summaryZh: '多视图卷帘对比与双屏联动分屏交互组件',
    summaryEn: 'Swipe curtain comparison and synchronized split-view interaction utilities',
  },
  'postprocess-bloom': {
    group: 'L5',
    layer: 'L5',
    order: 20,
    summaryZh: 'HDR 泛光（Bloom）WebGPU 后处理渲染通道',
    summaryEn: 'HDR Bloom WebGPU post-processing render pass',
  },
  'postprocess-ssao': {
    group: 'L5',
    layer: 'L5',
    order: 21,
    summaryZh: '屏幕空间环境光遮蔽（SSAO）WebGPU 后处理通道',
    summaryEn: 'Screen-space ambient occlusion (SSAO) WebGPU post-processing pass',
  },
  'postprocess-shadow': {
    group: 'L5',
    layer: 'L5',
    order: 22,
    summaryZh: '级联阴影贴图（CSM）与 PCF 软阴影后处理通道',
    summaryEn: 'Cascaded Shadow Maps (CSM) and PCF soft shadow post-processing pass',
  },
  'postprocess-fog': {
    group: 'L5',
    layer: 'L5',
    order: 23,
    summaryZh: '基于 Reversed-Z 深度的距离雾与高度雾后处理通道',
    summaryEn: 'Reversed-Z depth-aware distance and height fog post-processing pass',
  },
  'postprocess-dof': {
    group: 'L5',
    layer: 'L5',
    order: 24,
    summaryZh: '景深虚化（Depth of Field）WebGPU 后处理通道',
    summaryEn: 'Depth of Field (DoF) WebGPU post-processing pass',
  },
  'postprocess-outline': {
    group: 'L5',
    layer: 'L5',
    order: 25,
    summaryZh: '要素高亮描边（Outline）后处理通道',
    summaryEn: 'Feature highlight outline post-processing pass',
  },
  'source-wmts': {
    group: 'L5',
    layer: 'L5',
    order: 30,
    summaryZh: 'OGC WMTS 瓦片地图服务数据源适配器',
    summaryEn: 'OGC WMTS tile map service data source adapter',
  },
  'source-wms': {
    group: 'L5',
    layer: 'L5',
    order: 31,
    summaryZh: 'OGC WMS 动态出图服务数据源适配器',
    summaryEn: 'OGC WMS dynamic map image service data source adapter',
  },
  'source-wfs': {
    group: 'L5',
    layer: 'L5',
    order: 32,
    summaryZh: 'OGC WFS 矢量要素查询与分页加载数据源',
    summaryEn: 'OGC WFS vector feature query and paging data source',
  },
  'source-pmtiles': {
    group: 'L5',
    layer: 'L5',
    order: 33,
    summaryZh: '单文件云原生 PMTiles HTTP Range 瓦片数据源',
    summaryEn: 'Single-file cloud-native PMTiles HTTP Range tile source',
  },
  'source-cog': {
    group: 'L5',
    layer: 'L5',
    order: 34,
    summaryZh: '云优化 GeoTIFF（COG）流式影像与高程数据源',
    summaryEn: 'Cloud Optimized GeoTIFF (COG) streaming imagery and elevation source',
  },
  'source-realtime': {
    group: 'L5',
    layer: 'L5',
    order: 35,
    summaryZh: 'WebSocket / SSE 实时流式动态目标数据源',
    summaryEn: 'WebSocket / SSE real-time streaming dynamic feature source',
  },

  // --- L4 场景、地球模型与图层 ---
  scene: {
    group: 'L4',
    layer: 'L4',
    order: 0,
    summaryZh: '场景图、图层/数据源管理器、样式编译、注记避让、统一地形与空间查询',
    summaryEn: 'SceneGraph, Layer/Source managers, style compiler, label collision, terrain, and queries',
  },
  globe: {
    group: 'L4',
    layer: 'L4',
    order: 1,
    summaryZh: 'WGS84 椭球瓦片网格、太阳/月球天体光照、大气与星空渲染模块',
    summaryEn: 'WGS84 ellipsoid tile mesh, celestial sun/moon lighting, atmosphere, and starfield',
  },
  'layer-tile-raster': {
    group: 'L4',
    layer: 'L4',
    order: 10,
    summaryZh: '栅格瓦片图层（XYZ/TMS/WMTS 异步纹理上传与渐进回退）',
    summaryEn: 'Raster tile layer with async GPU texture upload and progressive parent fallback',
  },
  'layer-tile-vector': {
    group: 'L4',
    layer: 'L4',
    order: 11,
    summaryZh: 'MVT 矢量瓦片解码与多维度统一渲染图层',
    summaryEn: 'MVT vector tile decoding and unified multi-dimensional rendering layer',
  },
  'layer-geojson': {
    group: 'L4',
    layer: 'L4',
    order: 12,
    summaryZh: 'GeoJSON 矢量图层（面/线/点三角剖分、表达式过滤与要素状态）',
    summaryEn: 'GeoJSON vector layer with earcut triangulation, expression filtering, and feature state',
  },
  'layer-extrusion': {
    group: 'L4',
    layer: 'L4',
    order: 13,
    summaryZh: '3D 建筑拉伸白模图层（带法线照明与楼顶/立面样式）',
    summaryEn: '3D extruded building layer with normal lighting and roof/facade styling',
  },
  'layer-terrain': {
    group: 'L4',
    layer: 'L4',
    order: 14,
    summaryZh: 'DEM 高程地形网格图层与夸张系数控制',
    summaryEn: 'DEM elevation terrain mesh layer with vertical exaggeration',
  },
  'layer-cesium-terrain': {
    group: 'L4',
    layer: 'L4',
    order: 15,
    summaryZh: 'Quantized-Mesh（Cesium Terrain）高精度流式地形解码与渲染图层',
    summaryEn: 'Quantized-Mesh (Cesium Terrain) streaming elevation decoder and renderer',
  },
  'layer-terrain-drape': {
    group: 'L4',
    layer: 'L4',
    order: 16,
    summaryZh: '矢量要素贴合地形起伏的贴地渲染（Terrain Drape）图层',
    summaryEn: 'Vector feature terrain draping layer conforming to elevation relief',
  },
  'layer-3dtiles': {
    group: 'L4',
    layer: 'L4',
    order: 17,
    summaryZh: 'OGC 3D Tiles 倾斜摄影 / BIM 瓦片集 SSE 调度与渲染图层',
    summaryEn: 'OGC 3D Tiles SSE LOD scheduling and rendering layer for photogrammetry/BIM',
  },
  'layer-pointcloud': {
    group: 'L4',
    layer: 'L4',
    order: 18,
    summaryZh: '大规模激光雷达点云 WebGPU 实例化渲染图层',
    summaryEn: 'Large-scale LiDAR point cloud WebGPU instanced rendering layer',
  },
  'layer-heatmap': {
    group: 'L4',
    layer: 'L4',
    order: 19,
    summaryZh: 'GPU 核密度热力图与色带映射图层',
    summaryEn: 'GPU kernel-density heatmap and color-ramp rendering layer',
  },
  'layer-marker': {
    group: 'L4',
    layer: 'L4',
    order: 20,
    summaryZh: '实例化图标点标与动态聚合标记图层',
    summaryEn: 'Instanced icon marker and clustered point symbol layer',
  },
  'layer-trajectory': {
    group: 'L4',
    layer: 'L4',
    order: 21,
    summaryZh: '时空轨迹流光尾迹与动态回放图层',
    summaryEn: 'Spatiotemporal trajectory trail and animated playback layer',
  },
  'layer-wind': {
    group: 'L4',
    layer: 'L4',
    order: 22,
    summaryZh: '基于 GPU Compute 粒子平流的风场/洋流可视化图层',
    summaryEn: 'GPU Compute particle-advection wind and ocean current flow layer',
  },
  'layer-flatgeobuf': {
    group: 'L4',
    layer: 'L4',
    order: 23,
    summaryZh: 'FlatGeobuf 流式二进制矢量空间索引图层',
    summaryEn: 'FlatGeobuf streaming binary vector layer with HTTP spatial indexing',
  },
  'layer-video': {
    group: 'L4',
    layer: 'L4',
    order: 24,
    summaryZh: '地理配准实时视频纹理投影图层',
    summaryEn: 'Georeferenced real-time video texture projection layer',
  },

  // --- L3 调度、相机与视图变形 ---
  runtime: {
    group: 'L3',
    layer: 'L3',
    order: 0,
    summaryZh: '帧循环、瓦片/请求调度、Worker 任务池、内存预算、性能降级与设备恢复',
    summaryEn: 'Frame loop, tile/request schedulers, WorkerPool, memory budget, and device recovery',
  },
  'camera-2d': {
    group: 'L3',
    layer: 'L3',
    order: 1,
    summaryZh: '2D 平面正交投影相机与视口坐标逆变换',
    summaryEn: '2D planar orthographic camera and screen-to-world inverse projection',
  },
  'camera-25d': {
    group: 'L3',
    layer: 'L3',
    order: 2,
    summaryZh: '2.5D 透视倾斜相机（Pitch 0–85° / Bearing 旋转 / 视锥计算）',
    summaryEn: '2.5D tilted perspective camera (pitch 0–85°, bearing, and frustum math)',
  },
  'camera-3d': {
    group: 'L3',
    layer: 'L3',
    order: 3,
    summaryZh: '3D 椭球轨道与飞行相机（有限 Reversed-Z 与近地面碰撞保护）',
    summaryEn: '3D ellipsoid orbit and fly-to camera with finite Reversed-Z and ground collision',
  },
  'view-morph': {
    group: 'L3',
    layer: 'L3',
    order: 4,
    summaryZh: '2D ↔ 2.5D ↔ 3D 连续无跳变视图变形相机与锚点拖拽求解器',
    summaryEn: 'Seamless 2D ↔ 2.5D ↔ 3D continuous view morphing camera and drag anchor solver',
  },

  // --- L1–L2 WebGPU 资源与渲染管线 ---
  gpu: {
    group: 'L1-L2',
    layer: 'L2',
    order: 0,
    summaryZh: 'L1 WebGPU 设备/显存/缓冲/纹理管理 与 L2 Shader 组装/帧图/Reversed-Z/拾取引擎',
    summaryEn: 'L1 WebGPU device/buffer/texture management & L2 ShaderAssembler/RenderGraph/Picking',
  },

  // --- L0 基础内核、空间分析与兼容层 ---
  core: {
    group: 'L0',
    layer: 'L0',
    order: 0,
    summaryZh: '全局共享类型、零分配向量矩阵数学、WGS84/Mercator、算法、R-Tree、Split-Double 与事件总线',
    summaryEn: 'Shared types, zero-alloc math, WGS84/Mercator geo, algorithms, R-Tree, Split-Double, and infra',
  },
  analysis: {
    group: 'L0',
    layer: 'L0',
    order: 1,
    summaryZh: '9 大纯浏览器端空间分析模块（缓冲、布尔、插值、分类、网格、栅格、变换、聚合、拓扑）',
    summaryEn: '9 browser-side spatial analysis modules (buffer, boolean, interpolation, grid, raster, topology)',
  },
  'compat-mobile': {
    group: 'L0',
    layer: 'L0',
    order: 2,
    summaryZh: '移动端 WebGPU 能力探测、触控适配与自动画质降级策略',
    summaryEn: 'Mobile WebGPU capability detection, touch tuning, and adaptive quality downgrade',
  },
  'compat-hidpi': {
    group: 'L0',
    layer: 'L0',
    order: 3,
    summaryZh: '高 DPI / Retina 屏幕像素比检测与画布缩放适配',
    summaryEn: 'HiDPI / Retina devicePixelRatio detection and canvas scaling utilities',
  },
};

/**
 * 将绝对路径转为相对仓库根目录的 POSIX 路径。
 *
 * @param absPath - 绝对路径
 * @returns POSIX 相对路径
 * @example toPosixRel('d:/my/code/gis-forge/src/index.ts')
 */
function toPosixRel(absPath: string): string {
  return relative(PROJECT_ROOT, absPath).replace(/\\/g, '/');
}

/**
 * 将字符串裁剪并规范化空白字符，避免多行签名混乱。
 *
 * @param text - 原始字符串
 * @param maxLen - 最大保留长度
 * @returns 规范化后的单行或紧凑文本
 * @example compactText('foo  \n  bar', 60)
 */
function compactText(text: string, maxLen: number): string {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLen) {
    return normalized;
  }
  return `${normalized.slice(0, maxLen - 1).trimEnd()}…`;
}

/**
 * 清理 JSDoc 描述文本中的多余首尾空行并保留分段换行。
 *
 * @param raw - TypeScript API 提取的原始注释文本
 * @returns 规整后的 Markdown/纯文本说明
 * @example cleanDocText('  Line 1\r\n  Line 2  ')
 */
function cleanDocText(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .trim();
}

/**
 * 将 TypeScript JSDoc 标签文本安全拼合为纯字符串。
 *
 * @param comment - JSDoc 节点 `comment` 字段
 * @returns 合并后的纯文本
 * @example getJsDocCommentText(tag.comment)
 */
function getJsDocCommentText(
  comment: string | ts.NodeArray<ts.JSDocComment> | undefined,
): string {
  if (!comment) {
    return '';
  }
  if (typeof comment === 'string') {
    return cleanDocText(comment);
  }
  return cleanDocText(
    comment
      .map((part) => {
        if (part.kind === ts.SyntaxKind.JSDocText) {
          return part.text;
        }
        if (
          part.kind === ts.SyntaxKind.JSDocLink ||
          part.kind === ts.SyntaxKind.JSDocLinkCode ||
          part.kind === ts.SyntaxKind.JSDocLinkPlain
        ) {
          const target = part.name ? part.name.getText() : '';
          const label = part.text.trim();
          return label ? `${target} ${label}`.trim() : target;
        }
        return '';
      })
      .join(''),
  );
}

/**
 * 将 JSDoc `@example` 文本中的 Markdown 代码围栏剥离，返回纯净示例代码。
 *
 * @param raw - 原始 `@example` 文本
 * @returns 去除外层 ```ts 围栏后的代码
 * @example stripExampleFence('```ts\nconst x = 1;\n```')
 */
function stripExampleFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:[a-zA-Z0-9_-]+)?\n([\s\S]*?)\n?```$/);
  if (fenced && fenced[1] !== undefined) {
    return fenced[1].trim();
  }
  return trimmed;
}

/** 解析后的 JSDoc 结构。 */
interface ParsedJsDoc {
  /** 主描述。 */
  readonly summary: string;
  /** `@param` 说明映射（参数名 → 说明）。 */
  readonly params: ReadonlyMap<string, string>;
  /** `@returns` 说明。 */
  readonly returns?: string;
  /** `@example` 代码块列表。 */
  readonly examples: readonly string[];
  /** `@stability` 标签值。 */
  readonly stability: ApiStability;
  /** `@deprecated` 说明文本。 */
  readonly deprecated?: string;
}

/**
 * 从符号与 AST 声明节点联合提取完整 JSDoc 信息（描述、参数、返回值、示例、稳定性与废弃标记）。
 *
 * @param checker - TypeScript TypeChecker
 * @param symbol - 目标符号（可选）
 * @param node - 目标 AST 声明节点（可选）
 * @returns 解析后的 JSDoc 结构
 * @example extractJsDoc(checker, symbol, decl)
 */
function extractJsDoc(
  checker: ts.TypeChecker,
  symbol: ts.Symbol | undefined,
  node: ts.Node | undefined,
): ParsedJsDoc {
  const params = new Map<string, string>();
  const examples: string[] = [];
  let returnsText: string | undefined;
  let stability: ApiStability = 'unspecified';
  let deprecatedText: string | undefined;

  // 优先读取 TypeChecker 的符号文档摘要（能正确穿透别名与接口合并）
  let summary = symbol
    ? cleanDocText(ts.displayPartsToString(symbol.getDocumentationComment(checker)))
    : '';

  // 再从 AST 节点上的 JSDoc 块收集详细标签（支持多个 @example 与精确的 @param）
  const tagNodes: ts.JSDocTag[] = [];
  const docTarget = node
    ? ts.isVariableDeclaration(node) && node.parent && ts.isVariableDeclarationList(node.parent)
      ? node.parent.parent
      : node
    : undefined;

  if (docTarget) {
    const jsDocs = ts.getJSDocCommentsAndTags(docTarget);
    for (const item of jsDocs) {
      if (ts.isJSDoc(item)) {
        if (!summary && item.comment) {
          summary = getJsDocCommentText(item.comment);
        }
        if (item.tags) {
          tagNodes.push(...item.tags);
        }
      } else {
        tagNodes.push(item);
      }
    }
  }

  for (const tag of tagNodes) {
    const tagName = tag.tagName.text.toLowerCase();
    if (tagName === 'param' && ts.isJSDocParameterTag(tag)) {
      const pName = tag.name.getText();
      const desc = getJsDocCommentText(tag.comment).replace(/^[-–—]\s*/, '');
      if (pName && desc) {
        params.set(pName, desc);
      }
    } else if ((tagName === 'returns' || tagName === 'return') && !returnsText) {
      const desc = getJsDocCommentText(tag.comment).replace(/^[-–—]\s*/, '');
      if (desc) {
        returnsText = desc;
      }
    } else if (tagName === 'example') {
      const code = stripExampleFence(getJsDocCommentText(tag.comment));
      if (code) {
        examples.push(code);
      }
    } else if (tagName === 'stability') {
      const val = getJsDocCommentText(tag.comment).toLowerCase().split(/\s+/)[0];
      if (val === 'stable' || val === 'experimental' || val === 'internal') {
        stability = val;
      }
    } else if (tagName === 'deprecated') {
      deprecatedText = getJsDocCommentText(tag.comment) || 'Deprecated';
    } else if (tagName === 'description' && !summary) {
      summary = getJsDocCommentText(tag.comment);
    }
  }

  // 回退使用 symbol.getJsDocTags 补全别名导出上附加的标签（如 preset-3d 桶文件里的 @deprecated）
  if (symbol) {
    for (const tag of symbol.getJsDocTags(checker)) {
      const name = tag.name.toLowerCase();
      const text = cleanDocText(ts.displayPartsToString(tag.text));
      if (name === 'stability' && stability === 'unspecified') {
        const val = text.toLowerCase().split(/\s+/)[0];
        if (val === 'stable' || val === 'experimental' || val === 'internal') {
          stability = val;
        }
      } else if (name === 'deprecated' && !deprecatedText) {
        deprecatedText = text || 'Deprecated';
      } else if (name === 'example' && examples.length === 0 && text) {
        const code = stripExampleFence(text);
        if (code) {
          examples.push(code);
        }
      } else if ((name === 'returns' || name === 'return') && !returnsText && text) {
        returnsText = text.replace(/^[-–—]\s*/, '');
      }
    }
  }

  return {
    summary,
    params,
    returns: returnsText,
    examples,
    stability,
    deprecated: deprecatedText,
  };
}

/**
 * 读取源码入口文件顶部的 `@packageDocumentation`、JSDoc 或头部 `//` 注释摘要。
 *
 * @param sf - 入口 `SourceFile`
 * @returns 提取后的模块级注释说明（若存在）
 * @example extractPackageDocComment(sourceFile)
 */
function extractPackageDocComment(sf: ts.SourceFile): string | undefined {
  const fullText = sf.getFullText();
  const ranges = ts.getLeadingCommentRanges(fullText, 0);
  if (!ranges || ranges.length === 0) {
    return undefined;
  }
  const first = fullText.slice(ranges[0].pos, ranges[0].end);
  if (first.startsWith('/**')) {
    const stripped = first
      .replace(/^\/\*\*/, '')
      .replace(/\*\/$/, '')
      .split('\n')
      .map((line) => line.replace(/^\s*\*\s?/, ''))
      .filter((line) => !/^\s*@(?:packageDocumentation|module|example|file)\b/i.test(line))
      .join('\n')
      .replace(/@description\s*/i, '')
      .replace(/```[\s\S]*?```/g, '')
      .trim();
    return stripped.length > 0 ? stripped : undefined;
  }
  // 兼容仓库中 `// ===` + `// math/vec3.ts — ...` 风格的模块头部注释
  const lineComments: string[] = [];
  for (const r of ranges) {
    const raw = fullText.slice(r.pos, r.end);
    if (!raw.startsWith('//')) break;
    const cleaned = raw.replace(/^\/\/\s?/, '').trim();
    if (!cleaned || /^[=-]{4,}$/.test(cleaned)) continue;
    lineComments.push(cleaned);
    if (lineComments.length >= 3) break;
  }
  return lineComments.length > 0 ? lineComments.join('\n') : undefined;
}

/**
 * 将 TypeScript 类型对象格式化为可读、紧凑的类型字符串。
 *
 * @param checker - TypeChecker
 * @param type - 目标 TypeScript Type
 * @param enclosing - 所在声明上下文节点
 * @returns 截断保护后的类型文本
 * @example formatType(checker, type, node)
 */
function formatType(
  checker: ts.TypeChecker,
  type: ts.Type,
  enclosing?: ts.Node,
): string {
  const raw = checker.typeToString(
    type,
    enclosing,
    ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope,
  );
  return compactText(raw, MAX_TYPE_STRING_LENGTH);
}

/**
 * 清理显式类型节点源码中夹带的块注释与行注释，使参数与返回值签名紧凑可读。
 *
 * @param text - 原始 TypeScript 类型源码
 * @returns 去除注释并合并空白后的类型文本
 * @example stripTypeComments('{ /** doc *\/ url: string }')
 */
function stripTypeComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ');
}

/**
 * 优先直接读取声明节点上显式书写的类型标注（保留语义别名如 `WorldMode`、`Vec3f`），
 * 若未显式标注再回退到 TypeChecker 推断类型。
 *
 * @param checker - TypeChecker
 * @param typeNode - 显式类型 AST 节点
 * @param fallbackNode - 推断目标节点
 * @returns 可读类型文本
 * @example formatTypeNodeOrInferred(checker, param.type, param)
 */
function formatTypeNodeOrInferred(
  checker: ts.TypeChecker,
  typeNode: ts.TypeNode | undefined,
  fallbackNode: ts.Node,
): string {
  if (typeNode) {
    return compactText(stripTypeComments(typeNode.getText()), MAX_TYPE_STRING_LENGTH);
  }
  const inferred = checker.getTypeAtLocation(fallbackNode);
  return formatType(checker, inferred, fallbackNode);
}

/**
 * 从函数/方法/构造函数的参数列表提取参数文档数组。
 *
 * @param checker - TypeChecker
 * @param params - AST 参数列表
 * @param paramDocs - JSDoc `@param` 说明表
 * @returns 结构化参数文档数组
 * @example extractParams(checker, decl.parameters, jsDoc.params)
 */
function extractParams(
  checker: ts.TypeChecker,
  params: ts.NodeArray<ts.ParameterDeclaration>,
  paramDocs: ReadonlyMap<string, string>,
): ApiParamDoc[] {
  const out: ApiParamDoc[] = [];
  for (const param of params) {
    // 跳过 TypeScript 的伪 `this` 类型参数
    if (ts.isIdentifier(param.name) && param.name.text === 'this') {
      continue;
    }
    const name = compactText(param.name.getText(), 60);
    const type = formatTypeNodeOrInferred(checker, param.type, param);
    const optional = Boolean(param.questionToken || param.initializer);
    const rest = Boolean(param.dotDotDotToken);
    const defaultValue = param.initializer
      ? compactText(param.initializer.getText(), 80)
      : undefined;
    const description = paramDocs.get(name);
    const entry: ApiParamDoc = {
      name,
      type,
      ...(optional ? { optional: true } : {}),
      ...(rest ? { rest: true } : {}),
      ...(defaultValue ? { defaultValue } : {}),
      ...(description ? { description } : {}),
    };
    out.push(entry);
  }
  return out;
}

/**
 * 将参数数组拼装为简洁的参数列表字符串。
 *
 * @param params - 参数文档数组
 * @returns 例如 `mode: WorldMode, options?: WorldTarget`
 * @example formatParamList(params)
 */
function formatParamList(params: readonly ApiParamDoc[]): string {
  return params
    .map((p) => {
      const prefix = p.rest ? '...' : '';
      const opt = p.optional && !p.defaultValue ? '?' : '';
      const def = p.defaultValue ? ` = ${p.defaultValue}` : '';
      return `${prefix}${p.name}${opt}: ${p.type}${def}`;
    })
    .join(', ');
}

/**
 * 提取泛型参数列表源码文本（如 `<T extends Geometry>`）。
 *
 * @param typeParameters - AST 泛型参数节点数组
 * @returns 带尖括号的泛型参数文本，无泛型则返回 undefined
 * @example formatTypeParams(decl.typeParameters)
 */
function formatTypeParams(
  typeParameters: ts.NodeArray<ts.TypeParameterDeclaration> | undefined,
): string | undefined {
  if (!typeParameters || typeParameters.length === 0) {
    return undefined;
  }
  const text = typeParameters.map((tp) => compactText(tp.getText(), 80)).join(', ');
  return `<${text}>`;
}

/**
 * 获取 AST 节点在源文件中的 1-indexed 行号。
 *
 * @param node - AST 节点
 * @returns 1-indexed 起始行号
 * @example getLineNumber(decl)
 */
function getLineNumber(node: ts.Node): number {
  const sf = node.getSourceFile();
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

/**
 * 检查类成员是否带有 `private` 或 `protected` 修饰符或 `#` 私有标识符，
 * API 文档仅公开对外可见的公共成员。
 *
 * @param node - 类成员节点
 * @returns 为真表示应跳过非公开成员
 * @example isNonPublicMember(member)
 */
function isNonPublicMember(node: ts.ClassElement): boolean {
  if (node.name && ts.isPrivateIdentifier(node.name)) {
    return true;
  }
  const mods = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  if (!mods) {
    return false;
  }
  return mods.some(
    (m) =>
      m.kind === ts.SyntaxKind.PrivateKeyword || m.kind === ts.SyntaxKind.ProtectedKeyword,
  );
}

/**
 * 检查节点是否带有指定修饰符关键字。
 *
 * @param node - AST 节点
 * @param kind - 目标修饰符 SyntaxKind
 * @returns 是否包含该修饰符
 * @example hasModifier(member, ts.SyntaxKind.StaticKeyword)
 */
function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  const mods = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  return Boolean(mods?.some((m) => m.kind === kind));
}

/**
 * 从符号在源文件的位置解析所属架构层（区分 `gpu/src/l1/` 与 `gpu/src/l2/`）。
 *
 * @param pkgId - 包目录 ID
 * @param sourceRelPath - 声明源文件的相对路径
 * @param defaultLayer - 包默认层级
 * @returns 精确架构层 ID
 * @example resolveSymbolLayer('gpu', 'src/packages/gpu/src/l1/device-manager.ts', 'L2')
 */
function resolveSymbolLayer(
  pkgId: string,
  sourceRelPath: string,
  defaultLayer: ApiLayerId,
): ApiLayerId {
  if (pkgId === 'gpu') {
    if (sourceRelPath.includes('/gpu/src/l1/')) {
      return 'L1';
    }
    if (sourceRelPath.includes('/gpu/src/l2/')) {
      return 'L2';
    }
  }
  return defaultLayer;
}

/**
 * 从路径推导所属包目录名（如 `src/packages/preset-2d/src/map-2d.ts` → `preset-2d`）。
 *
 * @param sourceRelPath - 相对路径
 * @returns 包目录名，不属于 `src/packages/` 时返回 undefined
 * @example getOwningPackageFromPath('src/packages/core/src/math/vec3.ts')
 */
function getOwningPackageFromPath(sourceRelPath: string): string | undefined {
  const m = sourceRelPath.match(/^src\/packages\/([^/]+)\//);
  return m?.[1];
}

/**
 * 提取类声明的全部公开成员（构造函数、属性、getter/setter、方法）。
 *
 * @param checker - TypeChecker
 * @param decl - `ClassDeclaration` 节点
 * @returns 公开成员文档数组
 * @example extractClassMembers(checker, classDecl)
 */
function extractClassMembers(
  checker: ts.TypeChecker,
  decl: ts.ClassDeclaration,
): ApiMemberDoc[] {
  const members: ApiMemberDoc[] = [];
  const seenSignatures = new Set<string>();

  for (const member of decl.members) {
    if (isNonPublicMember(member)) {
      continue;
    }

    const isStatic = hasModifier(member, ts.SyntaxKind.StaticKeyword);
    const isReadonly = hasModifier(member, ts.SyntaxKind.ReadonlyKeyword);
    const isAsync = hasModifier(member, ts.SyntaxKind.AsyncKeyword);
    const sourceLine = getLineNumber(member);

    if (ts.isConstructorDeclaration(member)) {
      // 跳过无实现体的重载实现重复项
      if (!member.body && decl.members.some((m) => ts.isConstructorDeclaration(m) && m.body)) {
        // 有重载签名时优先保留重载签名；这里通过去重键避免重复
      }
      const jsDoc = extractJsDoc(checker, undefined, member);
      const params = extractParams(checker, member.parameters, jsDoc.params);
      const signature = compactText(`constructor(${formatParamList(params)})`, MAX_SIGNATURE_LENGTH);
      if (seenSignatures.has(`ctor:${signature}`)) continue;
      seenSignatures.add(`ctor:${signature}`);
      members.push({
        name: 'constructor',
        kind: 'constructor',
        signature,
        ...(jsDoc.summary ? { summary: jsDoc.summary } : {}),
        ...(params.length > 0 ? { params } : {}),
        ...(jsDoc.examples.length > 0 ? { examples: jsDoc.examples } : {}),
        ...(jsDoc.stability !== 'unspecified' ? { stability: jsDoc.stability } : {}),
        ...(jsDoc.deprecated ? { deprecated: jsDoc.deprecated } : {}),
        sourceLine,
      });
      continue;
    }

    const memberName = member.name ? compactText(member.name.getText(), 80) : '';
    if (!memberName || memberName.startsWith('_')) {
      // 下划线前缀的内部方法（如 `_ensureAlive`）不作为公开 API 暴露
      continue;
    }

    const memberSym = member.name ? checker.getSymbolAtLocation(member.name) : undefined;
    const jsDoc = extractJsDoc(checker, memberSym, member);

    if (ts.isMethodDeclaration(member)) {
      // 若存在多个重载，仅保留带文档或实现体的清晰签名
      const tp = formatTypeParams(member.typeParameters) ?? '';
      const params = extractParams(checker, member.parameters, jsDoc.params);
      const sigObj = checker.getSignatureFromDeclaration(member);
      const retType = member.type
        ? compactText(stripTypeComments(member.type.getText()), MAX_TYPE_STRING_LENGTH)
        : sigObj
          ? formatType(checker, checker.getReturnTypeOfSignature(sigObj), member)
          : 'void';
      const prefix = `${isStatic ? 'static ' : ''}${isAsync ? 'async ' : ''}`;
      const signature = compactText(
        `${prefix}${memberName}${tp}(${formatParamList(params)}): ${retType}`,
        MAX_SIGNATURE_LENGTH,
      );
      if (seenSignatures.has(`m:${memberName}`)) continue;
      seenSignatures.add(`m:${memberName}`);
      members.push({
        name: memberName,
        kind: 'method',
        signature,
        ...(jsDoc.summary ? { summary: jsDoc.summary } : {}),
        ...(params.length > 0 ? { params } : {}),
        returns: {
          type: retType,
          ...(jsDoc.returns ? { description: jsDoc.returns } : {}),
        },
        ...(jsDoc.examples.length > 0 ? { examples: jsDoc.examples } : {}),
        ...(jsDoc.stability !== 'unspecified' ? { stability: jsDoc.stability } : {}),
        ...(jsDoc.deprecated ? { deprecated: jsDoc.deprecated } : {}),
        ...(member.questionToken ? { optional: true } : {}),
        ...(isStatic ? { isStatic: true } : {}),
        ...(isAsync ? { isAsync: true } : {}),
        sourceLine,
      });
    } else if (ts.isGetAccessorDeclaration(member)) {
      const propType = formatTypeNodeOrInferred(checker, member.type, member);
      const signature = compactText(
        `${isStatic ? 'static ' : ''}get ${memberName}(): ${propType}`,
        MAX_SIGNATURE_LENGTH,
      );
      if (seenSignatures.has(`g:${memberName}`)) continue;
      seenSignatures.add(`g:${memberName}`);
      members.push({
        name: memberName,
        kind: 'getter',
        signature,
        type: propType,
        ...(jsDoc.summary ? { summary: jsDoc.summary } : {}),
        ...(jsDoc.examples.length > 0 ? { examples: jsDoc.examples } : {}),
        ...(jsDoc.stability !== 'unspecified' ? { stability: jsDoc.stability } : {}),
        ...(jsDoc.deprecated ? { deprecated: jsDoc.deprecated } : {}),
        ...(isStatic ? { isStatic: true } : {}),
        isReadonly: true,
        sourceLine,
      });
    } else if (ts.isSetAccessorDeclaration(member)) {
      const params = extractParams(checker, member.parameters, jsDoc.params);
      const signature = compactText(
        `${isStatic ? 'static ' : ''}set ${memberName}(${formatParamList(params)})`,
        MAX_SIGNATURE_LENGTH,
      );
      if (seenSignatures.has(`s:${memberName}`)) continue;
      seenSignatures.add(`s:${memberName}`);
      members.push({
        name: memberName,
        kind: 'setter',
        signature,
        ...(jsDoc.summary ? { summary: jsDoc.summary } : {}),
        ...(params.length > 0 ? { params } : {}),
        ...(jsDoc.deprecated ? { deprecated: jsDoc.deprecated } : {}),
        ...(isStatic ? { isStatic: true } : {}),
        sourceLine,
      });
    } else if (ts.isPropertyDeclaration(member)) {
      const propType = formatTypeNodeOrInferred(checker, member.type, member);
      const opt = member.questionToken ? '?' : '';
      const signature = compactText(
        `${isStatic ? 'static ' : ''}${isReadonly ? 'readonly ' : ''}${memberName}${opt}: ${propType}`,
        MAX_SIGNATURE_LENGTH,
      );
      if (seenSignatures.has(`p:${memberName}`)) continue;
      seenSignatures.add(`p:${memberName}`);
      members.push({
        name: memberName,
        kind: 'property',
        signature,
        type: propType,
        ...(jsDoc.summary ? { summary: jsDoc.summary } : {}),
        ...(jsDoc.examples.length > 0 ? { examples: jsDoc.examples } : {}),
        ...(jsDoc.stability !== 'unspecified' ? { stability: jsDoc.stability } : {}),
        ...(jsDoc.deprecated ? { deprecated: jsDoc.deprecated } : {}),
        ...(member.questionToken ? { optional: true } : {}),
        ...(isStatic ? { isStatic: true } : {}),
        ...(isReadonly ? { isReadonly: true } : {}),
        sourceLine,
      });
    }
  }

  return members;
}

/**
 * 提取接口声明或对象字面量类型节点（`TypeLiteralNode`）的全部字段与方法签名。
 *
 * @param checker - TypeChecker
 * @param typeElements - AST 成员数组
 * @returns 成员文档数组
 * @example extractTypeMembers(checker, iface.members)
 */
function extractTypeMembers(
  checker: ts.TypeChecker,
  typeElements: ts.NodeArray<ts.TypeElement>,
): ApiMemberDoc[] {
  const members: ApiMemberDoc[] = [];

  for (const el of typeElements) {
    const sourceLine = getLineNumber(el);
    if (ts.isPropertySignature(el)) {
      const name = compactText(el.name.getText(), 80);
      const isReadonly = hasModifier(el, ts.SyntaxKind.ReadonlyKeyword);
      const optional = Boolean(el.questionToken);
      const typeStr = formatTypeNodeOrInferred(checker, el.type, el);
      const sym = checker.getSymbolAtLocation(el.name);
      const jsDoc = extractJsDoc(checker, sym, el);
      const signature = compactText(
        `${isReadonly ? 'readonly ' : ''}${name}${optional ? '?' : ''}: ${typeStr}`,
        MAX_SIGNATURE_LENGTH,
      );
      members.push({
        name,
        kind: 'property',
        signature,
        type: typeStr,
        ...(jsDoc.summary ? { summary: jsDoc.summary } : {}),
        ...(jsDoc.deprecated ? { deprecated: jsDoc.deprecated } : {}),
        ...(optional ? { optional: true } : {}),
        ...(isReadonly ? { isReadonly: true } : {}),
        sourceLine,
      });
    } else if (ts.isMethodSignature(el)) {
      const name = compactText(el.name.getText(), 80);
      const optional = Boolean(el.questionToken);
      const sym = checker.getSymbolAtLocation(el.name);
      const jsDoc = extractJsDoc(checker, sym, el);
      const tp = formatTypeParams(el.typeParameters) ?? '';
      const params = extractParams(checker, el.parameters, jsDoc.params);
      const retType = el.type ? compactText(stripTypeComments(el.type.getText()), MAX_TYPE_STRING_LENGTH) : 'void';
      const signature = compactText(
        `${name}${optional ? '?' : ''}${tp}(${formatParamList(params)}): ${retType}`,
        MAX_SIGNATURE_LENGTH,
      );
      members.push({
        name,
        kind: 'method',
        signature,
        ...(jsDoc.summary ? { summary: jsDoc.summary } : {}),
        ...(params.length > 0 ? { params } : {}),
        returns: {
          type: retType,
          ...(jsDoc.returns ? { description: jsDoc.returns } : {}),
        },
        ...(jsDoc.examples.length > 0 ? { examples: jsDoc.examples } : {}),
        ...(jsDoc.stability !== 'unspecified' ? { stability: jsDoc.stability } : {}),
        ...(jsDoc.deprecated ? { deprecated: jsDoc.deprecated } : {}),
        ...(optional ? { optional: true } : {}),
        sourceLine,
      });
    } else if (ts.isIndexSignatureDeclaration(el)) {
      const jsDoc = extractJsDoc(checker, undefined, el);
      const signature = compactText(el.getText().replace(/;$/, ''), MAX_SIGNATURE_LENGTH);
      members.push({
        name: '[index]',
        kind: 'property',
        signature,
        type: el.type ? compactText(stripTypeComments(el.type.getText()), MAX_TYPE_STRING_LENGTH) : 'unknown',
        ...(jsDoc.summary ? { summary: jsDoc.summary } : {}),
        sourceLine,
      });
    }
  }

  return members;
}

/**
 * 提取枚举声明的成员列表。
 *
 * @param checker - TypeChecker
 * @param decl - `EnumDeclaration` 节点
 * @returns 枚举成员文档数组
 * @example extractEnumMembers(checker, enumDecl)
 */
function extractEnumMembers(
  checker: ts.TypeChecker,
  decl: ts.EnumDeclaration,
): ApiMemberDoc[] {
  const members: ApiMemberDoc[] = [];
  for (const m of decl.members) {
    const name = compactText(m.name.getText(), 80);
    const sym = checker.getSymbolAtLocation(m.name);
    const jsDoc = extractJsDoc(checker, sym, m);
    const constVal = checker.getConstantValue(m);
    const valStr =
      constVal !== undefined
        ? JSON.stringify(constVal)
        : m.initializer
          ? compactText(m.initializer.getText(), MAX_LITERAL_VALUE_LENGTH)
          : undefined;
    members.push({
      name,
      kind: 'enum-member',
      signature: valStr !== undefined ? `${name} = ${valStr}` : name,
      ...(valStr !== undefined ? { value: valStr } : {}),
      ...(jsDoc.summary ? { summary: jsDoc.summary } : {}),
      ...(jsDoc.deprecated ? { deprecated: jsDoc.deprecated } : {}),
      sourceLine: getLineNumber(m),
    });
  }
  return members;
}

/**
 * 解包 `as const` / `satisfies` / 括号表达式，识别对象字面量常量（如 `BufferOps`、`GeoForgeErrorCode`）。
 *
 * @param expr - 变量初始化表达式
 * @returns 内部的 `ObjectLiteralExpression`（若存在）
 * @example unwrapObjectLiteral(varDecl.initializer)
 */
function unwrapObjectLiteral(expr: ts.Expression | undefined): ts.ObjectLiteralExpression | undefined {
  let cur = expr;
  while (cur) {
    if (ts.isObjectLiteralExpression(cur)) {
      return cur;
    }
    if (
      ts.isAsExpression(cur) ||
      ts.isSatisfiesExpression(cur) ||
      ts.isParenthesizedExpression(cur)
    ) {
      cur = cur.expression;
    } else {
      return undefined;
    }
  }
  return undefined;
}

/**
 * 从对象字面量导出常量提取方法与键值属性（如 `BufferOps.point`、`GeoForgeErrorCode.DEVICE_LOST`）。
 *
 * @param checker - TypeChecker
 * @param obj - `ObjectLiteralExpression` 节点
 * @returns 对象成员文档数组
 * @example extractObjectLiteralMembers(checker, objLiteral)
 */
function extractObjectLiteralMembers(
  checker: ts.TypeChecker,
  obj: ts.ObjectLiteralExpression,
): ApiMemberDoc[] {
  const members: ApiMemberDoc[] = [];

  for (const prop of obj.properties) {
    const sourceLine = getLineNumber(prop);
    if (ts.isMethodDeclaration(prop)) {
      const name = compactText(prop.name.getText(), 80);
      const sym = checker.getSymbolAtLocation(prop.name);
      const jsDoc = extractJsDoc(checker, sym, prop);
      const tp = formatTypeParams(prop.typeParameters) ?? '';
      const params = extractParams(checker, prop.parameters, jsDoc.params);
      const sig = checker.getSignatureFromDeclaration(prop);
      const retType = prop.type
        ? compactText(stripTypeComments(prop.type.getText()), MAX_TYPE_STRING_LENGTH)
        : sig
          ? formatType(checker, checker.getReturnTypeOfSignature(sig), prop)
          : 'void';
      const isAsync = hasModifier(prop, ts.SyntaxKind.AsyncKeyword);
      const signature = compactText(
        `${isAsync ? 'async ' : ''}${name}${tp}(${formatParamList(params)}): ${retType}`,
        MAX_SIGNATURE_LENGTH,
      );
      members.push({
        name,
        kind: 'method',
        signature,
        ...(jsDoc.summary ? { summary: jsDoc.summary } : {}),
        ...(params.length > 0 ? { params } : {}),
        returns: {
          type: retType,
          ...(jsDoc.returns ? { description: jsDoc.returns } : {}),
        },
        ...(jsDoc.examples.length > 0 ? { examples: jsDoc.examples } : {}),
        ...(jsDoc.stability !== 'unspecified' ? { stability: jsDoc.stability } : {}),
        ...(jsDoc.deprecated ? { deprecated: jsDoc.deprecated } : {}),
        ...(isAsync ? { isAsync: true } : {}),
        sourceLine,
      });
    } else if (ts.isPropertyAssignment(prop)) {
      const name = compactText(prop.name.getText(), 80);
      const sym = checker.getSymbolAtLocation(prop.name);
      const jsDoc = extractJsDoc(checker, sym, prop);
      const init = prop.initializer;
      if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) {
        const tp = formatTypeParams(init.typeParameters) ?? '';
        const params = extractParams(checker, init.parameters, jsDoc.params);
        const sig = checker.getSignatureFromDeclaration(init);
        const retType = init.type
          ? compactText(stripTypeComments(init.type.getText()), MAX_TYPE_STRING_LENGTH)
          : sig
            ? formatType(checker, checker.getReturnTypeOfSignature(sig), init)
            : 'void';
        const isAsync = hasModifier(init, ts.SyntaxKind.AsyncKeyword);
        const signature = compactText(
          `${isAsync ? 'async ' : ''}${name}${tp}(${formatParamList(params)}): ${retType}`,
          MAX_SIGNATURE_LENGTH,
        );
        members.push({
          name,
          kind: 'method',
          signature,
          ...(jsDoc.summary ? { summary: jsDoc.summary } : {}),
          ...(params.length > 0 ? { params } : {}),
          returns: {
            type: retType,
            ...(jsDoc.returns ? { description: jsDoc.returns } : {}),
          },
          ...(jsDoc.examples.length > 0 ? { examples: jsDoc.examples } : {}),
          ...(jsDoc.stability !== 'unspecified' ? { stability: jsDoc.stability } : {}),
          ...(jsDoc.deprecated ? { deprecated: jsDoc.deprecated } : {}),
          ...(isAsync ? { isAsync: true } : {}),
          sourceLine,
        });
      } else {
        const valType = formatType(checker, checker.getTypeAtLocation(init), prop);
        const literalVal =
          ts.isStringLiteral(init) ||
          ts.isNumericLiteral(init) ||
          ts.isNoSubstitutionTemplateLiteral(init) ||
          init.kind === ts.SyntaxKind.TrueKeyword ||
          init.kind === ts.SyntaxKind.FalseKeyword
            ? compactText(init.getText(), MAX_LITERAL_VALUE_LENGTH)
            : undefined;
        const signature = compactText(
          literalVal !== undefined ? `${name}: ${literalVal}` : `${name}: ${valType}`,
          MAX_SIGNATURE_LENGTH,
        );
        members.push({
          name,
          kind: 'property',
          signature,
          type: valType,
          ...(literalVal !== undefined ? { value: literalVal } : {}),
          ...(jsDoc.summary ? { summary: jsDoc.summary } : {}),
          ...(jsDoc.deprecated ? { deprecated: jsDoc.deprecated } : {}),
          isReadonly: true,
          sourceLine,
        });
      }
    } else if (ts.isShorthandPropertyAssignment(prop)) {
      const name = prop.name.text;
      const sym = checker.getSymbolAtLocation(prop.name);
      const valSym = checker.getShorthandAssignmentValueSymbol(prop);
      const targetDecl = valSym?.valueDeclaration ?? valSym?.declarations?.[0];
      const jsDoc = extractJsDoc(checker, valSym ?? sym, targetDecl ?? prop);
      if (
        targetDecl &&
        (ts.isFunctionDeclaration(targetDecl) ||
          (ts.isVariableDeclaration(targetDecl) &&
            targetDecl.initializer &&
            (ts.isArrowFunction(targetDecl.initializer) ||
              ts.isFunctionExpression(targetDecl.initializer))))
      ) {
        const fnNode = ts.isFunctionDeclaration(targetDecl)
          ? targetDecl
          : (targetDecl.initializer as ts.ArrowFunction | ts.FunctionExpression);
        const tp = formatTypeParams(fnNode.typeParameters) ?? '';
        const params = extractParams(checker, fnNode.parameters, jsDoc.params);
        const sig = checker.getSignatureFromDeclaration(fnNode);
        const retType = fnNode.type
          ? compactText(stripTypeComments(fnNode.type.getText()), MAX_TYPE_STRING_LENGTH)
          : sig
            ? formatType(checker, checker.getReturnTypeOfSignature(sig), fnNode)
            : 'void';
        const isAsync = hasModifier(fnNode, ts.SyntaxKind.AsyncKeyword);
        members.push({
          name,
          kind: 'method',
          signature: compactText(
            `${isAsync ? 'async ' : ''}${name}${tp}(${formatParamList(params)}): ${retType}`,
            MAX_SIGNATURE_LENGTH,
          ),
          ...(jsDoc.summary ? { summary: jsDoc.summary } : {}),
          ...(params.length > 0 ? { params } : {}),
          returns: {
            type: retType,
            ...(jsDoc.returns ? { description: jsDoc.returns } : {}),
          },
          ...(jsDoc.examples.length > 0 ? { examples: jsDoc.examples } : {}),
          ...(jsDoc.stability !== 'unspecified' ? { stability: jsDoc.stability } : {}),
          ...(isAsync ? { isAsync: true } : {}),
          sourceLine: getLineNumber(targetDecl),
        });
      } else {
        const valType = formatType(checker, checker.getTypeAtLocation(prop), prop);
        members.push({
          name,
          kind: 'property',
          signature: compactText(`${name}: ${valType}`, MAX_SIGNATURE_LENGTH),
          type: valType,
          ...(jsDoc.summary ? { summary: jsDoc.summary } : {}),
          isReadonly: true,
          sourceLine,
        });
      }
    }
  }

  return members;
}

/**
 * 提取命名空间再导出（例如 `export * as vec3 from './math/vec3.ts'`）中的所有成员。
 *
 * @param checker - TypeChecker
 * @param moduleSym - 命名空间对应的模块符号
 * @returns 命名空间导出成员文档列表
 * @example extractNamespaceMembers(checker, vec3Symbol)
 */
function extractNamespaceMembers(
  checker: ts.TypeChecker,
  moduleSym: ts.Symbol,
): ApiMemberDoc[] {
  const members: ApiMemberDoc[] = [];
  const subExports = checker.getExportsOfModule(moduleSym);

  for (const rawSym of subExports) {
    const name = rawSym.getName();
    if (name === 'default' || name.startsWith('_')) {
      continue;
    }
    const sym =
      rawSym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(rawSym) : rawSym;
    const decl = sym.valueDeclaration ?? sym.declarations?.[0];
    if (!decl) {
      continue;
    }
    const jsDoc = extractJsDoc(checker, sym, decl);
    const sourceLine = getLineNumber(decl);

    if (ts.isFunctionDeclaration(decl)) {
      const tp = formatTypeParams(decl.typeParameters) ?? '';
      const params = extractParams(checker, decl.parameters, jsDoc.params);
      const sig = checker.getSignatureFromDeclaration(decl);
      const retType = decl.type
        ? compactText(stripTypeComments(decl.type.getText()), MAX_TYPE_STRING_LENGTH)
        : sig
          ? formatType(checker, checker.getReturnTypeOfSignature(sig), decl)
          : 'void';
      const isAsync = hasModifier(decl, ts.SyntaxKind.AsyncKeyword);
      members.push({
        name,
        kind: 'function',
        signature: compactText(
          `${isAsync ? 'async ' : ''}function ${name}${tp}(${formatParamList(params)}): ${retType}`,
          MAX_SIGNATURE_LENGTH,
        ),
        ...(jsDoc.summary ? { summary: jsDoc.summary } : {}),
        ...(params.length > 0 ? { params } : {}),
        returns: {
          type: retType,
          ...(jsDoc.returns ? { description: jsDoc.returns } : {}),
        },
        ...(jsDoc.examples.length > 0 ? { examples: jsDoc.examples } : {}),
        ...(jsDoc.stability !== 'unspecified' ? { stability: jsDoc.stability } : {}),
        ...(jsDoc.deprecated ? { deprecated: jsDoc.deprecated } : {}),
        ...(isAsync ? { isAsync: true } : {}),
        sourceLine,
      });
    } else if (ts.isVariableDeclaration(decl)) {
      const valType = formatTypeNodeOrInferred(checker, decl.type, decl);
      const literalVal =
        decl.initializer &&
        (ts.isNumericLiteral(decl.initializer) ||
          ts.isStringLiteral(decl.initializer) ||
          ts.isPrefixUnaryExpression(decl.initializer))
          ? compactText(decl.initializer.getText(), MAX_LITERAL_VALUE_LENGTH)
          : undefined;
      members.push({
        name,
        kind: 'const',
        signature: compactText(
          literalVal !== undefined
            ? `const ${name}: ${valType} = ${literalVal}`
            : `const ${name}: ${valType}`,
          MAX_SIGNATURE_LENGTH,
        ),
        type: valType,
        ...(literalVal !== undefined ? { value: literalVal } : {}),
        ...(jsDoc.summary ? { summary: jsDoc.summary } : {}),
        ...(jsDoc.deprecated ? { deprecated: jsDoc.deprecated } : {}),
        isReadonly: true,
        sourceLine,
      });
    } else if (ts.isTypeAliasDeclaration(decl) || ts.isInterfaceDeclaration(decl)) {
      const kindWord = ts.isInterfaceDeclaration(decl) ? 'interface' : 'type';
      const rhs = ts.isTypeAliasDeclaration(decl)
        ? ` = ${compactText(stripTypeComments(decl.type.getText()), MAX_TYPE_STRING_LENGTH)}`
        : '';
      members.push({
        name,
        kind: 'type',
        signature: compactText(`${kindWord} ${name}${rhs}`, MAX_SIGNATURE_LENGTH),
        ...(jsDoc.summary ? { summary: jsDoc.summary } : {}),
        sourceLine,
      });
    }
  }

  const memberOrder: Record<ApiMemberKind, number> = {
    constructor: 0,
    function: 1,
    method: 2,
    getter: 3,
    setter: 4,
    property: 5,
    const: 6,
    'enum-member': 7,
    type: 8,
  };
  members.sort((a, b) => {
    const diff = memberOrder[a.kind] - memberOrder[b.kind];
    return diff !== 0 ? diff : a.name.localeCompare(b.name);
  });
  return members;
}

/**
 * 提取单个包级导出符号的完整 API 文档记录。
 *
 * @param checker - TypeChecker
 * @param pkgId - 当前包目录 ID
 * @param defaultLayer - 当前包默认架构层
 * @param expSym - 入口模块导出的符号
 * @returns 完整 `ApiSymbolDoc`，无法解析时返回 null
 * @example extractSymbolDoc(checker, 'preset-full', 'L6', sym)
 */
function extractSymbolDoc(
  checker: ts.TypeChecker,
  pkgId: string,
  defaultLayer: ApiLayerId,
  expSym: ts.Symbol,
): ApiSymbolDoc | null {
  const exportName = expSym.getName();
  if (exportName === 'default' || exportName.startsWith('_')) {
    return null;
  }

  // 解析别名并同时保留导出语句上的 JSDoc（如 preset-3d 桶注释中的 @deprecated）
  const isAlias = Boolean(expSym.flags & ts.SymbolFlags.Alias);
  const resolved = isAlias ? checker.getAliasedSymbol(expSym) : expSym;
  const exportAliasDecl = expSym.declarations?.[0];
  const aliasJsDoc = isAlias ? extractJsDoc(checker, expSym, exportAliasDecl) : undefined;

  // 1. 命名空间模块导出（`export * as vec3 from './math/vec3.ts'`）
  if (
    resolved.flags & ts.SymbolFlags.ValueModule ||
    (resolved.valueDeclaration && ts.isSourceFile(resolved.valueDeclaration))
  ) {
    const sf = (resolved.valueDeclaration ?? resolved.declarations?.[0])?.getSourceFile();
    if (!sf) return null;
    const sourcePath = toPosixRel(sf.fileName);
    const owningPkg = getOwningPackageFromPath(sourcePath);
    const members = extractNamespaceMembers(checker, resolved);
    const headerComment = extractPackageDocComment(sf);
    const summary =
      aliasJsDoc?.summary ||
      headerComment ||
      `${exportName} namespace module (${members.length} exports)`;
    return {
      name: exportName,
      kind: 'namespace',
      pkg: pkgId,
      layer: resolveSymbolLayer(pkgId, sourcePath, defaultLayer),
      signature: `export * as ${exportName} from '@gis-forge/${pkgId}'`,
      summary,
      stability: aliasJsDoc?.stability ?? 'stable',
      ...(aliasJsDoc?.deprecated ? { deprecated: aliasJsDoc.deprecated } : {}),
      ...(members.length > 0 ? { members } : {}),
      sourcePath,
      sourceLine: 1,
      ...(owningPkg && owningPkg !== pkgId ? { reexportedFrom: `@gis-forge/${owningPkg}` } : {}),
    };
  }

  const decl =
    resolved.valueDeclaration ??
    resolved.declarations?.find(
      (d) =>
        ts.isClassDeclaration(d) ||
        ts.isInterfaceDeclaration(d) ||
        ts.isTypeAliasDeclaration(d) ||
        ts.isFunctionDeclaration(d) ||
        ts.isEnumDeclaration(d) ||
        ts.isVariableDeclaration(d),
    ) ??
    resolved.declarations?.[0];

  if (!decl) {
    return null;
  }

  const sf = decl.getSourceFile();
  const sourcePath = toPosixRel(sf.fileName);
  const sourceLine = getLineNumber(decl);
  const owningPkg = getOwningPackageFromPath(sourcePath);
  const layer = resolveSymbolLayer(pkgId, sourcePath, defaultLayer);
  const jsDoc = extractJsDoc(checker, resolved, decl);
  const summary = jsDoc.summary || aliasJsDoc?.summary || '';
  const stability: ApiStability =
    jsDoc.stability !== 'unspecified'
      ? jsDoc.stability
      : (aliasJsDoc?.stability ?? 'unspecified');
  const deprecated = jsDoc.deprecated ?? aliasJsDoc?.deprecated;
  const examples = jsDoc.examples.length > 0 ? jsDoc.examples : (aliasJsDoc?.examples ?? []);

  // 判断是否为显式 `export type`
  const isExportTypeOnly = Boolean(
    exportAliasDecl &&
      ts.isExportSpecifier(exportAliasDecl) &&
      (exportAliasDecl.isTypeOnly ||
        (exportAliasDecl.parent?.parent &&
          ts.isExportDeclaration(exportAliasDecl.parent.parent) &&
          exportAliasDecl.parent.parent.isTypeOnly)),
  );

  // 2. Class 声明
  if (ts.isClassDeclaration(decl)) {
    const tp = formatTypeParams(decl.typeParameters);
    const extendsList: string[] = [];
    const implementsList: string[] = [];
    if (decl.heritageClauses) {
      for (const hc of decl.heritageClauses) {
        const names = hc.types.map((t) => compactText(t.getText(), 100));
        if (hc.token === ts.SyntaxKind.ExtendsKeyword) {
          extendsList.push(...names);
        } else if (hc.token === ts.SyntaxKind.ImplementsKeyword) {
          implementsList.push(...names);
        }
      }
    }
    const isAbstract = hasModifier(decl, ts.SyntaxKind.AbstractKeyword);
    const extPart = extendsList.length > 0 ? ` extends ${extendsList.join(', ')}` : '';
    const impPart = implementsList.length > 0 ? ` implements ${implementsList.join(', ')}` : '';
    const signature = compactText(
      `${isAbstract ? 'abstract ' : ''}class ${exportName}${tp ?? ''}${extPart}${impPart}`,
      MAX_SIGNATURE_LENGTH,
    );
    const members = extractClassMembers(checker, decl);
    return {
      name: exportName,
      kind: 'class',
      pkg: pkgId,
      layer,
      signature,
      summary,
      stability,
      ...(deprecated ? { deprecated } : {}),
      ...(tp ? { typeParams: tp } : {}),
      ...(extendsList.length > 0 ? { extendsList } : {}),
      ...(implementsList.length > 0 ? { implementsList } : {}),
      ...(examples.length > 0 ? { examples } : {}),
      ...(members.length > 0 ? { members } : {}),
      sourcePath,
      sourceLine,
      ...(owningPkg && owningPkg !== pkgId ? { reexportedFrom: `@gis-forge/${owningPkg}` } : {}),
    };
  }

  // 3. Interface 声明（支持跨多个 declaration merging）
  if (ts.isInterfaceDeclaration(decl)) {
    const allIfaces = (resolved.declarations ?? [decl]).filter(ts.isInterfaceDeclaration);
    const tp = formatTypeParams(decl.typeParameters);
    const extendsList: string[] = [];
    const members: ApiMemberDoc[] = [];
    for (const iface of allIfaces) {
      if (iface.heritageClauses) {
        for (const hc of iface.heritageClauses) {
          if (hc.token === ts.SyntaxKind.ExtendsKeyword) {
            extendsList.push(...hc.types.map((t) => compactText(t.getText(), 100)));
          }
        }
      }
      members.push(...extractTypeMembers(checker, iface.members));
    }
    const extPart = extendsList.length > 0 ? ` extends ${extendsList.join(', ')}` : '';
    const signature = compactText(
      `interface ${exportName}${tp ?? ''}${extPart}`,
      MAX_SIGNATURE_LENGTH,
    );
    return {
      name: exportName,
      kind: 'interface',
      pkg: pkgId,
      layer,
      signature,
      summary,
      stability,
      ...(deprecated ? { deprecated } : {}),
      ...(tp ? { typeParams: tp } : {}),
      ...(extendsList.length > 0 ? { extendsList } : {}),
      ...(examples.length > 0 ? { examples } : {}),
      ...(members.length > 0 ? { members } : {}),
      sourcePath,
      sourceLine,
      ...(owningPkg && owningPkg !== pkgId ? { reexportedFrom: `@gis-forge/${owningPkg}` } : {}),
      isTypeOnly: true,
    };
  }

  // 4. Type Alias 声明
  if (ts.isTypeAliasDeclaration(decl)) {
    const tp = formatTypeParams(decl.typeParameters);
    const rhs = compactText(stripTypeComments(decl.type.getText()), MAX_TYPE_STRING_LENGTH);
    const signature = compactText(
      `type ${exportName}${tp ?? ''} = ${rhs}`,
      MAX_SIGNATURE_LENGTH,
    );
    // 若类型别名右侧为对象字面量类型，进一步提取属性表格
    const members = ts.isTypeLiteralNode(decl.type)
      ? extractTypeMembers(checker, decl.type.members)
      : undefined;
    return {
      name: exportName,
      kind: 'type',
      pkg: pkgId,
      layer,
      signature,
      summary,
      stability,
      ...(deprecated ? { deprecated } : {}),
      ...(tp ? { typeParams: tp } : {}),
      ...(examples.length > 0 ? { examples } : {}),
      ...(members && members.length > 0 ? { members } : {}),
      sourcePath,
      sourceLine,
      ...(owningPkg && owningPkg !== pkgId ? { reexportedFrom: `@gis-forge/${owningPkg}` } : {}),
      isTypeOnly: true,
    };
  }

  // 5. Enum 声明
  if (ts.isEnumDeclaration(decl)) {
    const isConst = hasModifier(decl, ts.SyntaxKind.ConstKeyword);
    const members = extractEnumMembers(checker, decl);
    return {
      name: exportName,
      kind: 'enum',
      pkg: pkgId,
      layer,
      signature: `${isConst ? 'const ' : ''}enum ${exportName}`,
      summary,
      stability,
      ...(deprecated ? { deprecated } : {}),
      ...(examples.length > 0 ? { examples } : {}),
      ...(members.length > 0 ? { members } : {}),
      sourcePath,
      sourceLine,
      ...(owningPkg && owningPkg !== pkgId ? { reexportedFrom: `@gis-forge/${owningPkg}` } : {}),
    };
  }

  // 6. Function 声明
  if (ts.isFunctionDeclaration(decl)) {
    const tp = formatTypeParams(decl.typeParameters);
    const params = extractParams(checker, decl.parameters, jsDoc.params);
    const sig = checker.getSignatureFromDeclaration(decl);
    const retType = decl.type
      ? compactText(decl.type.getText(), MAX_TYPE_STRING_LENGTH)
      : sig
        ? formatType(checker, checker.getReturnTypeOfSignature(sig), decl)
        : 'void';
    const isAsync = hasModifier(decl, ts.SyntaxKind.AsyncKeyword);
    const signature = compactText(
      `${isAsync ? 'async ' : ''}function ${exportName}${tp ?? ''}(${formatParamList(params)}): ${retType}`,
      MAX_SIGNATURE_LENGTH,
    );
    return {
      name: exportName,
      kind: 'function',
      pkg: pkgId,
      layer,
      signature,
      summary,
      stability,
      ...(deprecated ? { deprecated } : {}),
      ...(tp ? { typeParams: tp } : {}),
      ...(params.length > 0 ? { params } : {}),
      returns: {
        type: retType,
        ...(jsDoc.returns ? { description: jsDoc.returns } : {}),
      },
      ...(examples.length > 0 ? { examples } : {}),
      sourcePath,
      sourceLine,
      ...(owningPkg && owningPkg !== pkgId ? { reexportedFrom: `@gis-forge/${owningPkg}` } : {}),
    };
  }

  // 7. Variable / Const 声明（区分函数式 const、对象常量命名空间、纯常量）
  if (ts.isVariableDeclaration(decl)) {
    const init = decl.initializer;
    if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
      const tp = formatTypeParams(init.typeParameters);
      const params = extractParams(checker, init.parameters, jsDoc.params);
      const sig = checker.getSignatureFromDeclaration(init);
      const retType = init.type
        ? compactText(stripTypeComments(init.type.getText()), MAX_TYPE_STRING_LENGTH)
        : sig
          ? formatType(checker, checker.getReturnTypeOfSignature(sig), init)
          : 'void';
      const isAsync = hasModifier(init, ts.SyntaxKind.AsyncKeyword);
      const signature = compactText(
        `${isAsync ? 'async ' : ''}function ${exportName}${tp ?? ''}(${formatParamList(params)}): ${retType}`,
        MAX_SIGNATURE_LENGTH,
      );
      return {
        name: exportName,
        kind: 'function',
        pkg: pkgId,
        layer,
        signature,
        summary,
        stability,
        ...(deprecated ? { deprecated } : {}),
        ...(tp ? { typeParams: tp } : {}),
        ...(params.length > 0 ? { params } : {}),
        returns: {
          type: retType,
          ...(jsDoc.returns ? { description: jsDoc.returns } : {}),
        },
        ...(examples.length > 0 ? { examples } : {}),
        sourcePath,
        sourceLine,
        ...(owningPkg && owningPkg !== pkgId ? { reexportedFrom: `@gis-forge/${owningPkg}` } : {}),
      };
    }

    const objLiteral = unwrapObjectLiteral(init);
    const members = objLiteral ? extractObjectLiteralMembers(checker, objLiteral) : undefined;
    const typeStr = members
      ? `{ ${members
          .slice(0, 5)
          .map((m) => m.name)
          .join(', ')}${members.length > 5 ? `, …+${members.length - 5}` : ''} }`
      : formatTypeNodeOrInferred(checker, decl.type, decl);
    const literalVal =
      init &&
      !objLiteral &&
      (ts.isNumericLiteral(init) ||
        ts.isStringLiteral(init) ||
        ts.isPrefixUnaryExpression(init) ||
        init.kind === ts.SyntaxKind.TrueKeyword ||
        init.kind === ts.SyntaxKind.FalseKeyword)
        ? compactText(init.getText(), MAX_LITERAL_VALUE_LENGTH)
        : undefined;
    const signature = compactText(
      literalVal !== undefined
        ? `const ${exportName}: ${typeStr} = ${literalVal}`
        : `const ${exportName}: ${typeStr}`,
      MAX_SIGNATURE_LENGTH,
    );

    return {
      name: exportName,
      kind: 'const',
      pkg: pkgId,
      layer,
      signature,
      summary,
      stability,
      ...(deprecated ? { deprecated } : {}),
      ...(examples.length > 0 ? { examples } : {}),
      ...(members && members.length > 0 ? { members } : {}),
      sourcePath,
      sourceLine,
      ...(owningPkg && owningPkg !== pkgId ? { reexportedFrom: `@gis-forge/${owningPkg}` } : {}),
      ...(isExportTypeOnly ? { isTypeOnly: true } : {}),
    };
  }

  return null;
}

/**
 * 为指定架构分组生成可读的 Markdown API 参考文档。
 *
 * @param groupId - 分组标识
 * @param title - 文档主标题
 * @param subtitle - 文档说明
 * @param packages - 该分组包含的全部包文档
 * @returns 完整 Markdown 文本
 * @example renderGroupMarkdown('L6', 'L6 Presets API', '...', pkgs)
 */
function renderGroupMarkdown(
  groupId: ApiGroupId,
  title: string,
  subtitle: string,
  packages: readonly ApiPackageDoc[],
): string {
  const lines: string[] = [
    `# ${title}`,
    '',
    `> ${subtitle}`,
    '',
    `> 本文档由 \`npm run docs:api\`（\`scripts/generate-api-docs.ts\`）直接基于 TypeScript 源码 AST 自动生成，禁止手动篡改。`,
    '',
    '## 包索引',
    '',
    '| 包名 | 架构层 | 公共符号数 | 职责说明 |',
    '| --- | --- | ---: | --- |',
  ];

  for (const pkg of packages) {
    const anchor = pkg.name.replace(/[^a-zA-Z0-9-]/g, '').toLowerCase();
    lines.push(
      `| [\`${pkg.name}\`](#${anchor}) | \`${pkg.layer}\` | ${pkg.symbols.length} | ${pkg.summaryZh} |`,
    );
  }
  lines.push('');

  for (const pkg of packages) {
    lines.push(`---`, '', `## \`${pkg.name}\``, '');
    lines.push(`- **架构层**: \`${pkg.layer}\`（分组 \`${groupId}\`）`);
    lines.push(`- **入口文件**: [\`${pkg.entryPath}\`](../../${pkg.entryPath})`);
    lines.push(`- **职责**: ${pkg.summaryZh}`);
    lines.push('');

    if (pkg.symbols.length === 0) {
      lines.push('_此包当前无顶层公开导出符号。_', '');
      continue;
    }

    for (const sym of pkg.symbols) {
      const badges: string[] = [`\`${sym.kind}\``];
      if (sym.stability !== 'unspecified') {
        badges.push(`\`@${sym.stability}\``);
      }
      if (sym.deprecated) {
        badges.push('`@deprecated`');
      }
      if (sym.reexportedFrom) {
        badges.push(`re-exported from \`${sym.reexportedFrom}\``);
      }

      lines.push(`### \`${sym.name}\` ${badges.join(' ')}`, '');
      if (sym.summary) {
        lines.push(sym.summary, '');
      }
      if (sym.deprecated) {
        lines.push(`> **已废弃**: ${sym.deprecated}`, '');
      }
      lines.push('```ts', sym.signature, '```', '');
      lines.push(`源码定位: [\`${sym.sourcePath}#L${sym.sourceLine}\`](../../${sym.sourcePath}#L${sym.sourceLine})`, '');

      if (sym.params && sym.params.length > 0) {
        lines.push('**参数**:', '', '| 参数 | 类型 | 必填 | 说明 |', '| --- | --- | --- | --- |');
        for (const p of sym.params) {
          const safeType = p.type.replace(/\|/g, '\\|');
          const safeDesc = (p.description ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
          lines.push(
            `| \`${p.rest ? '...' : ''}${p.name}\` | \`${safeType}\` | ${p.optional ? '可选' : '必填'} | ${safeDesc} |`,
          );
        }
        lines.push('');
      }

      if (sym.returns) {
        lines.push(
          `**返回值**: \`${sym.returns.type}\`${sym.returns.description ? ` — ${sym.returns.description}` : ''}`,
          '',
        );
      }

      if (sym.members && sym.members.length > 0) {
        lines.push('**公开成员**:', '', '| 成员 | 类型 | 签名 | 说明 |', '| --- | --- | --- | --- |');
        for (const m of sym.members) {
          const safeSig = m.signature.replace(/\|/g, '\\|').replace(/`/g, '\\`');
          const safeDesc = (m.summary ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
          lines.push(`| \`${m.name}\` | \`${m.kind}\` | \`${safeSig}\` | ${safeDesc} |`);
        }
        lines.push('');
      }

      if (sym.examples && sym.examples.length > 0) {
        lines.push('**示例**:', '');
        for (const ex of sym.examples) {
          lines.push('```ts', ex, '```', '');
        }
      }
    }
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

/** 分组 Markdown 文件配置表。 */
const GROUP_MARKDOWN_SPEC: ReadonlyArray<{
  readonly group: ApiGroupId;
  readonly file: string;
  readonly title: string;
  readonly subtitle: string;
}> = [
  {
    group: 'L6',
    file: 'l6-presets.md',
    title: 'GIS-Forge API 参考 — L6 预设层（Presets）',
    subtitle: '面向业务应用的开箱即用地图入口：MapFull、Map2D、Map25D、Globe3D 与内置控件。',
  },
  {
    group: 'L5',
    file: 'l5-extensions.md',
    title: 'GIS-Forge API 参考 — L5 扩展、交互、后处理与数据源',
    subtitle: 'EP1–EP6 扩展注册表与生命周期、绘制/量测/编辑交互、WebGPU 后处理与 OGC/云原生数据源。',
  },
  {
    group: 'L4',
    file: 'l4-scene-layers.md',
    title: 'GIS-Forge API 参考 — L4 场景、地球模型与图层',
    subtitle: '场景图、样式编译、注记避让、WGS84 椭球模型以及 15 类原生 WebGPU 地图图层。',
  },
  {
    group: 'L3',
    file: 'l3-runtime-camera.md',
    title: 'GIS-Forge API 参考 — L3 调度、相机与视图变形',
    subtitle: '帧调度器、瓦片/请求调度、WorkerPool、内存预算、2D/2.5D/3D 相机与连续 ViewMorph。',
  },
  {
    group: 'L1-L2',
    file: 'l1-l2-gpu.md',
    title: 'GIS-Forge API 参考 — L1/L2 WebGPU 资源与渲染管线',
    subtitle: 'WebGPU 设备管理、显存缓冲池、纹理图集、ShaderAssembler、RenderGraph、Reversed-Z 与 GPU 拾取。',
  },
  {
    group: 'L0',
    file: 'l0-core-analysis.md',
    title: 'GIS-Forge API 参考 — L0 核心内核、空间分析与平台兼容',
    subtitle: '全局共享类型、零分配向量矩阵数学、WGS84/Mercator、算法、空间索引、9 类空间分析与移动端适配。',
  },
];

/**
 * 渲染 `doc/api/README.md` 总览入口文档。
 *
 * @param catalog - 完整 API 目录
 * @returns README Markdown 文本
 * @example renderApiReadme(catalog)
 */
function renderApiReadme(catalog: ApiCatalog): string {
  const lines: string[] = [
    '# GIS-Forge API 参考文档',
    '',
    `> 本目录覆盖 GIS-Forge 全部 **${catalog.packageCount}** 个官方子包、**${catalog.symbolCount}** 个公共导出符号及 **${catalog.memberCount}** 个公开成员。`,
    '> 所有文档均由 `npm run docs:api`（[`scripts/generate-api-docs.ts`](../../scripts/generate-api-docs.ts)）直接解析 TypeScript 源码 AST 自动生成，确保与代码签名 100% 同步。',
    '',
    '## 按架构层浏览',
    '',
    '| 架构层分组 | 文档链接 | 包含包数 | 公共符号数 | 说明 |',
    '| --- | --- | ---: | ---: | --- |',
  ];

  for (const spec of GROUP_MARKDOWN_SPEC) {
    const pkgs = catalog.packages.filter((p) => p.group === spec.group);
    const symTotal = pkgs.reduce((acc, p) => acc + p.symbols.length, 0);
    lines.push(
      `| \`${spec.group}\` | [${spec.title}](./${spec.file}) | ${pkgs.length} | ${symTotal} | ${spec.subtitle} |`,
    );
  }

  lines.push('', '## 全量包清单', '', '| 包名 | 层级 | 符号数 | 成员数 | 职责说明 |', '| --- | --- | ---: | ---: | --- |');

  for (const pkg of catalog.packages) {
    const spec = GROUP_MARKDOWN_SPEC.find((s) => s.group === pkg.group)!;
    const anchor = pkg.name.replace(/[^a-zA-Z0-9-]/g, '').toLowerCase();
    const memberCount = pkg.symbols.reduce((acc, s) => acc + (s.members?.length ?? 0), 0);
    lines.push(
      `| [\`${pkg.name}\`](./${spec.file}#${anchor}) | \`${pkg.layer}\` | ${pkg.symbols.length} | ${memberCount} | ${pkg.summaryZh} |`,
    );
  }

  lines.push(
    '',
    '## 重新生成命令',
    '',
    '```bash',
    'npm run docs:api',
    '```',
    '',
  );

  return lines.join('\n');
}

/**
 * 从 `scripts/api-docs-i18n/*.json` 按文件名顺序加载全部 API 文档英译词典。
 *
 * @returns 原文（精确匹配）到英文译文的只读映射表
 * @example loadEnglishTranslationMap()
 */
function loadEnglishTranslationMap(): Map<string, string> {
  const dict = new Map<string, string>();
  if (!existsSync(API_I18N_DIR)) {
    return dict;
  }
  const files = readdirSync(API_I18N_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort((a, b) => a.localeCompare(b));
  for (const file of files) {
    const raw = JSON.parse(readFileSync(join(API_I18N_DIR, file), 'utf8')) as Record<string, unknown>;
    for (const [zh, en] of Object.entries(raw)) {
      if (typeof en === 'string' && en.trim().length > 0) {
        dict.set(zh, en);
      }
    }
  }
  return dict;
}

/**
 * 为全量 API 包集合挂载英文译文字段（仅当原文包含 CJK 汉字时输出 `*En` 字段，
 * 英文原生注释直接复用主字段以控制 JSON 体积）。
 *
 * @param packages - 原始 AST 提取出的包文档数组
 * @param dict - 中英精确译文映射表
 * @returns 挂载译文后的新包数组与校验统计
 * @example applyEnglishTranslations(packages, dict)
 */
function applyEnglishTranslations(
  packages: readonly ApiPackageDoc[],
  dict: ReadonlyMap<string, string>,
): {
  readonly packages: ApiPackageDoc[];
  readonly translatedFields: number;
  readonly missingKeys: Set<string>;
  readonly invalidCjkValues: Set<string>;
} {
  let translatedFields = 0;
  const missingKeys = new Set<string>();
  const invalidCjkValues = new Set<string>();

  const lookupEn = (text: string | undefined): string | undefined => {
    if (!text || !CJK_CHAR_RE.test(text)) {
      return undefined;
    }
    const en = dict.get(text);
    if (!en) {
      missingKeys.add(text);
      return undefined;
    }
    if (CJK_CHAR_RE.test(en)) {
      invalidCjkValues.add(text);
      return undefined;
    }
    translatedFields += 1;
    return en;
  };

  const localizeParams = (
    params: readonly ApiParamDoc[] | undefined,
  ): ApiParamDoc[] | undefined => {
    if (!params) return undefined;
    return params.map((p) => {
      const descriptionEn = lookupEn(p.description);
      return descriptionEn ? { ...p, descriptionEn } : p;
    });
  };

  const localizeReturns = (ret: ApiReturnDoc | undefined): ApiReturnDoc | undefined => {
    if (!ret) return undefined;
    const descriptionEn = lookupEn(ret.description);
    return descriptionEn ? { ...ret, descriptionEn } : ret;
  };

  const localizeExamples = (
    examples: readonly string[] | undefined,
  ): string[] | undefined => {
    if (!examples || !examples.some((ex) => CJK_CHAR_RE.test(ex))) {
      return undefined;
    }
    return examples.map((ex) => lookupEn(ex) ?? ex);
  };

  const localizeMember = (m: ApiMemberDoc): ApiMemberDoc => {
    const summaryEn = lookupEn(m.summary);
    const deprecatedEn = lookupEn(m.deprecated);
    const params = localizeParams(m.params);
    const returns = localizeReturns(m.returns);
    const examplesEn = localizeExamples(m.examples);
    return {
      ...m,
      ...(summaryEn ? { summaryEn } : {}),
      ...(deprecatedEn ? { deprecatedEn } : {}),
      ...(params ? { params } : {}),
      ...(returns ? { returns } : {}),
      ...(examplesEn ? { examplesEn } : {}),
    };
  };

  const localizeSymbol = (sym: ApiSymbolDoc): ApiSymbolDoc => {
    const summaryEn = lookupEn(sym.summary);
    const deprecatedEn = lookupEn(sym.deprecated);
    const params = localizeParams(sym.params);
    const returns = localizeReturns(sym.returns);
    const examplesEn = localizeExamples(sym.examples);
    const members = sym.members ? sym.members.map(localizeMember) : undefined;
    return {
      ...sym,
      ...(summaryEn ? { summaryEn } : {}),
      ...(deprecatedEn ? { deprecatedEn } : {}),
      ...(params ? { params } : {}),
      ...(returns ? { returns } : {}),
      ...(examplesEn ? { examplesEn } : {}),
      ...(members ? { members } : {}),
    };
  };

  const localizedPackages = packages.map((pkg) => {
    const docCommentEn = lookupEn(pkg.docComment);
    return {
      ...pkg,
      ...(docCommentEn ? { docCommentEn } : {}),
      symbols: pkg.symbols.map(localizeSymbol),
    };
  });

  return {
    packages: localizedPackages,
    translatedFields,
    missingKeys,
    invalidCjkValues,
  };
}

/**
 * 构建完整 API 目录并写入 JSON 索引与 Markdown 参考文件。
 *
 * @returns 进程退出码（0 表示成功）
 * @example main()
 */
function main(): number {
  if (!existsSync(PACKAGES_ROOT)) {
    console.error(`Missing packages directory: ${PACKAGES_ROOT}`);
    return 1;
  }

  // 1. 发现 src/packages 下所有含 src/index.ts 的子包
  const pkgIds = readdirSync(PACKAGES_ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .filter((name) => existsSync(join(PACKAGES_ROOT, name, 'src', 'index.ts')));

  const entryPaths = pkgIds.map((id) => resolve(PACKAGES_ROOT, id, 'src', 'index.ts'));

  // 2. 读取 tsconfig.json 并构建单一 TypeScript Program，避免重复解析核心类型
  const tsconfigPath = join(PROJECT_ROOT, 'tsconfig.json');
  const configFile = ts.readConfigFile(tsconfigPath, (p) => readFileSync(p, 'utf8'));
  if (configFile.error) {
    console.error(ts.flattenDiagnosticMessageText(configFile.error.messageText, '\n'));
    return 1;
  }
  const parsedConfig = ts.parseJsonConfigFileContent(
    configFile.config,
    ts.sys,
    PROJECT_ROOT,
  );

  const program = ts.createProgram({
    rootNames: entryPaths,
    options: {
      ...parsedConfig.options,
      noEmit: true,
    },
  });
  const checker = program.getTypeChecker();

  // 3. 逐包提取公共导出符号
  const packages: ApiPackageDoc[] = [];

  for (const pkgId of pkgIds) {
    const meta: PackageMeta = PACKAGE_METADATA[pkgId] ?? {
      group: 'L4',
      layer: 'L4',
      order: 999,
      summaryZh: `@gis-forge/${pkgId} 子包公共 API`,
      summaryEn: `Public API for @gis-forge/${pkgId}`,
    };
    const entryAbs = resolve(PACKAGES_ROOT, pkgId, 'src', 'index.ts');
    const sf = program.getSourceFile(entryAbs);
    if (!sf) {
      console.warn(`Warning: unable to load source file for package ${pkgId}`);
      continue;
    }

    const moduleSym = checker.getSymbolAtLocation(sf);
    const symbols: ApiSymbolDoc[] = [];

    if (moduleSym) {
      const exportsList = checker.getExportsOfModule(moduleSym);
      for (const expSym of exportsList) {
        const doc = extractSymbolDoc(checker, pkgId, meta.layer, expSym);
        if (doc) {
          symbols.push(doc);
        }
      }
    }

    // 优先展示本包原生定义的符号，再展示从其他包再导出的聚合符号；同类按 class → function → namespace → const → interface → type → enum 排序
    symbols.sort((a, b) => {
      const ownDiff = Number(Boolean(a.reexportedFrom)) - Number(Boolean(b.reexportedFrom));
      if (ownDiff !== 0) return ownDiff;
      const kDiff = KIND_SORT_ORDER[a.kind] - KIND_SORT_ORDER[b.kind];
      if (kDiff !== 0) return kDiff;
      return a.name.localeCompare(b.name);
    });

    const docComment = extractPackageDocComment(sf);
    packages.push({
      id: pkgId,
      name: `@gis-forge/${pkgId}`,
      group: meta.group,
      layer: meta.layer,
      summaryZh: meta.summaryZh,
      summaryEn: meta.summaryEn,
      entryPath: toPosixRel(entryAbs),
      ...(docComment ? { docComment } : {}),
      symbols,
    });
  }

  // 按架构分层（L6 → L5 → L4 → L3 → L1-L2 → L0）与权重排序
  packages.sort((a, b) => {
    const gDiff = GROUP_SORT_ORDER[a.group] - GROUP_SORT_ORDER[b.group];
    if (gDiff !== 0) return gDiff;
    const oA = PACKAGE_METADATA[a.id]?.order ?? 999;
    const oB = PACKAGE_METADATA[b.id]?.order ?? 999;
    if (oA !== oB) return oA - oB;
    return a.id.localeCompare(b.id);
  });

  // 3.5 加载并挂载英文译文，默认严格校验 100% CJK 覆盖（传入 --allow-missing-i18n 时仅告警）
  const allowMissingI18n = process.argv.includes('--allow-missing-i18n');
  const enDict = loadEnglishTranslationMap();
  const i18nResult = applyEnglishTranslations(packages, enDict);
  const localizedPackages = i18nResult.packages;

  if (
    !allowMissingI18n &&
    (i18nResult.missingKeys.size > 0 || i18nResult.invalidCjkValues.size > 0)
  ) {
    console.error(
      `API docs English i18n validation failed: ${i18nResult.missingKeys.size} missing translations, ${i18nResult.invalidCjkValues.size} values still contain CJK.`,
    );
    for (const sample of [...i18nResult.missingKeys].slice(0, 10)) {
      console.error(`  [missing] ${JSON.stringify(sample)}`);
    }
    for (const sample of [...i18nResult.invalidCjkValues].slice(0, 10)) {
      console.error(`  [cjk-in-en] ${JSON.stringify(sample)}`);
    }
    return 1;
  }

  const symbolCount = localizedPackages.reduce((acc, p) => acc + p.symbols.length, 0);
  const memberCount = localizedPackages.reduce(
    (acc, p) => acc + p.symbols.reduce((mAcc, s) => mAcc + (s.members?.length ?? 0), 0),
    0,
  );

  const catalog: ApiCatalog = {
    schemaVersion: 1,
    packageCount: localizedPackages.length,
    symbolCount,
    memberCount,
    packages: localizedPackages,
  };

  // 4. 构建供 ⌘K 命令面板秒级检索的轻量索引（含中英双语摘要）
  const searchIndex: ApiSearchIndexEntry[] = [];
  for (const pkg of localizedPackages) {
    for (const sym of pkg.symbols) {
      const memberNames =
        sym.members && sym.members.length > 0
          ? sym.members
              .filter((m) => m.name !== 'constructor' && m.name !== '[index]')
              .slice(0, MAX_INDEX_MEMBERS)
              .map((m) => m.name)
          : undefined;
      const zhSummary = compactText(sym.summary || pkg.summaryZh, MAX_INDEX_SUMMARY_LENGTH);
      const enSummary = compactText(
        (sym.summaryEn ?? sym.summary) || pkg.summaryEn,
        MAX_INDEX_SUMMARY_LENGTH,
      );
      searchIndex.push({
        pkg: pkg.id,
        pkgName: pkg.name,
        name: sym.name,
        kind: sym.kind,
        layer: sym.layer,
        summary: zhSummary,
        ...(enSummary !== zhSummary ? { summaryEn: enSummary } : {}),
        ...(memberNames && memberNames.length > 0 ? { memberNames } : {}),
      });
    }
  }

  // 5. 写入 Studio JSON 产物与 doc/api Markdown 文档
  mkdirSync(STUDIO_OUTPUT_DIR, { recursive: true });
  mkdirSync(DOC_API_DIR, { recursive: true });

  const catalogPath = join(STUDIO_OUTPUT_DIR, 'api-catalog.generated.json');
  const indexPath = join(STUDIO_OUTPUT_DIR, 'api-search-index.generated.json');

  writeFileSync(catalogPath, `${JSON.stringify(catalog)}\n`, 'utf8');
  writeFileSync(indexPath, `${JSON.stringify(searchIndex)}\n`, 'utf8');

  writeFileSync(join(DOC_API_DIR, 'README.md'), renderApiReadme(catalog), 'utf8');
  for (const spec of GROUP_MARKDOWN_SPEC) {
    const groupPkgs = localizedPackages.filter((p) => p.group === spec.group);
    const md = renderGroupMarkdown(spec.group, spec.title, spec.subtitle, groupPkgs);
    writeFileSync(join(DOC_API_DIR, spec.file), md, 'utf8');
  }

  const catalogKb = (Buffer.byteLength(JSON.stringify(catalog), 'utf8') / 1024).toFixed(1);
  const indexKb = (Buffer.byteLength(JSON.stringify(searchIndex), 'utf8') / 1024).toFixed(1);
  console.log(
    `Generated GIS-Forge API docs: ${catalog.packageCount} packages, ${catalog.symbolCount} symbols, ${catalog.memberCount} members (${i18nResult.translatedFields} EN fields populated from ${enDict.size} translations).`,
  );
  console.log(`  - ${toPosixRel(catalogPath)} (${catalogKb} KB)`);
  console.log(`  - ${toPosixRel(indexPath)} (${indexKb} KB)`);
  console.log(`  - doc/api/README.md + ${GROUP_MARKDOWN_SPEC.length} layer reference files`);

  return 0;
}

process.exitCode = main();
