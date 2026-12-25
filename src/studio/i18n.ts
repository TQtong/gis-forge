/**
 * @file GIS-Forge 门户与 Studio 中英文双语国际化词典。
 * 覆盖顶栏导航、首页文案、在线体验工作台、功能实验室、开发者中心、引擎监控台与通用交互提示。
 */

import type { StudioLocale } from './types.ts';

/** 词典键值集合定义，确保中英文翻译键严格对齐。 */
export interface StudioMessages {
  /** 顶栏与全局操作文案。 */
  readonly nav: {
    readonly home: string;
    readonly workbench: string;
    readonly examples: string;
    readonly docs: string;
    readonly telemetry: string;
    readonly searchPlaceholder: string;
    readonly guide: string;
    readonly themeToLight: string;
    readonly themeToDark: string;
    readonly switchLocale: string;
  };
  /** 首页门户核心区块文案。 */
  readonly home: {
    readonly badge: string;
    readonly headlineLine1: string;
    readonly headlineLine2: string;
    readonly subtitle: string;
    readonly ctaWorkbench: string;
    readonly ctaExamples: string;
    readonly ctaDocs: string;
    readonly previewTitle: string;
    readonly previewFullscreen: string;
    readonly previewBadge: string;
    readonly whyEyebrow: string;
    readonly whyTitle: string;
    readonly whyTagline: string;
    readonly advEyebrow: string;
    readonly advTitle: string;
    readonly showcaseEyebrow: string;
    readonly showcaseTitle: string;
    readonly showcaseAll: string;
    readonly showcaseEnter: string;
    readonly useCaseEyebrow: string;
    readonly useCaseTitle: string;
    readonly compareEyebrow: string;
    readonly compareTitle: string;
    readonly quickstartEyebrow: string;
    readonly quickstartTitle: string;
    readonly copyCode: string;
    readonly copied: string;
    readonly runInLab: string;
  };
  /** 在线体验工作台通用标签。 */
  readonly workbench: {
    readonly railScenes: string;
    readonly railLayers: string;
    readonly railTools: string;
    readonly railAnalysis: string;
    readonly railEffects: string;
    readonly viewCode: string;
    readonly tabAttributes: string;
    readonly tabStyle: string;
    readonly tabCode: string;
    readonly resetNorth: string;
    readonly onboardingHint: string;
    readonly dismiss: string;
    readonly dragDropHint: string;
    readonly runAnalysis: string;
    readonly clearOverlay: string;
  };
  /** 操作指南弹窗文案。 */
  readonly guide: {
    readonly title: string;
    readonly subtitle: string;
    readonly gotIt: string;
  };
}

const ZH_MESSAGES: StudioMessages = {
  nav: {
    home: '首页',
    workbench: '在线体验',
    examples: '功能实验室',
    docs: '开发者中心',
    telemetry: '引擎监控台',
    searchPlaceholder: '搜索地点 / 场景 / API…',
    guide: '操作指南',
    themeToLight: '切换至浅色主题',
    themeToDark: '切换至深色主题',
    switchLocale: 'EN',
  },
  home: {
    badge: 'GIS-Forge v1.0 · 原生 WebGPU · 零外部引擎依赖',
    headlineLine1: '统一 2D / 2.5D / 3D 的',
    headlineLine2: '原生 WebGPU GIS 引擎',
    subtitle:
      'GIS-Forge 是面向新一代浏览器的全自研地理空间渲染与分析引擎。无需在 2D 地图库与 3D 地球引擎之间维护两套技术栈，通过单一 WebGPU 渲染管线即可实现平面、倾斜透视与 WGS84 真三维地球的无缝变形、全 GPU 顶点位移地形与纯自研前端空间分析。',
    ctaWorkbench: '进入在线体验',
    ctaExamples: '功能实验室',
    ctaDocs: '开发者文档',
    previewTitle: '实时 WebGPU 预览',
    previewFullscreen: '全屏交互体验',
    previewBadge: '单画布无缝切换 · 图层零重建',
    whyEyebrow: 'WHY GIS-FORGE',
    whyTitle: '为什么重新构想浏览器 GIS 引擎？',
    whyTagline: '原生 WebGPU 架构 · 彻底打破 2D 与 3D 割裂',
    advEyebrow: 'CORE ADVANTAGES',
    advTitle: '核心特点与技术优势',
    showcaseEyebrow: 'LIVE ONLINE SHOWCASE',
    showcaseTitle: '所有 GIS 能力，点击进入第二界面在线体验',
    showcaseAll: '打开完整在线体验',
    showcaseEnter: '在线体验此场景',
    useCaseEyebrow: 'USE CASES',
    useCaseTitle: '典型适用场景与行业方案',
    compareEyebrow: 'TECHNICAL COMPARISON',
    compareTitle: '与传统 Web GIS 引擎的能力对比',
    quickstartEyebrow: 'DEVELOPER QUICKSTART',
    quickstartTitle: '面向开发者：极简 API，三步接入',
    copyCode: '复制代码',
    copied: '已复制',
    runInLab: '在功能实验室运行',
  },
  workbench: {
    railScenes: '精选场景',
    railLayers: '图层与数据',
    railTools: '标绘与量测',
    railAnalysis: '空间分析',
    railEffects: '三维特效',
    viewCode: '查看当前代码',
    tabAttributes: '属性',
    tabStyle: '样式',
    tabCode: '实时代码',
    resetNorth: '重置正北视角',
    onboardingHint: '左键拖拽平移 · 滚轮缩放 · 右键/中键倾斜旋转 · 顶部随时无缝切换 2D / 2.5D / 3D',
    dismiss: '知道了',
    dragDropHint: '支持拖拽本地 .geojson 文件至地图画布直接叠加渲染',
    runAnalysis: '运行并叠加结果图层',
    clearOverlay: '清除临时图形',
  },
  guide: {
    title: '30 秒上手 GIS-Forge',
    subtitle: '从在线交互体验到 SDK 集成开发，一页掌握核心操作',
    gotIt: '开始探索',
  },
};

const EN_MESSAGES: StudioMessages = {
  nav: {
    home: 'Home',
    workbench: 'Live Studio',
    examples: 'Examples Lab',
    docs: 'Developers',
    telemetry: 'GPU Monitor',
    searchPlaceholder: 'Search places, scenes, APIs…',
    guide: 'Guide',
    themeToLight: 'Switch to light theme',
    themeToDark: 'Switch to dark theme',
    switchLocale: '中文',
  },
  home: {
    badge: 'GIS-Forge v1.0 · Native WebGPU · Zero Engine Deps',
    headlineLine1: 'Unified 2D / 2.5D / 3D',
    headlineLine2: 'Native WebGPU GIS Engine',
    subtitle:
      'GIS-Forge is a ground-up geospatial rendering and spatial analysis engine built natively for WebGPU. Unify planar 2D maps, tilted 2.5D cityscapes, and full WGS84 3D globes inside one persistent scene with GPU vertex-displacement terrain and zero external runtime engine dependencies.',
    ctaWorkbench: 'Launch Live Studio',
    ctaExamples: 'Explore Examples',
    ctaDocs: 'Developer Docs',
    previewTitle: 'Live WebGPU Preview',
    previewFullscreen: 'Open Full Studio',
    previewBadge: 'Single Surface Morph · Zero Layer Rebuild',
    whyEyebrow: 'WHY GIS-FORGE',
    whyTitle: 'Why a Unified WebGPU GIS Engine?',
    whyTagline: 'Native WebGPU Pipeline · One Stack for 2D, 2.5D & 3D',
    advEyebrow: 'CORE ADVANTAGES',
    advTitle: 'Core Highlights & Technical Advantages',
    showcaseEyebrow: 'LIVE ONLINE SHOWCASE',
    showcaseTitle: 'Click Any Scene to Experience Full GIS Capabilities Online',
    showcaseAll: 'Open Full Live Studio',
    showcaseEnter: 'Launch Scene',
    useCaseEyebrow: 'USE CASES',
    useCaseTitle: 'Industry Solutions & Scenarios',
    compareEyebrow: 'TECHNICAL COMPARISON',
    compareTitle: 'How GIS-Forge Compares to Legacy Web GIS Engines',
    quickstartEyebrow: 'DEVELOPER QUICKSTART',
    quickstartTitle: 'Built for Developers: Clean TypeScript API in Minutes',
    copyCode: 'Copy Code',
    copied: 'Copied',
    runInLab: 'Run in Examples Lab',
  },
  workbench: {
    railScenes: 'Scenes',
    railLayers: 'Layers & Data',
    railTools: 'Draw & Measure',
    railAnalysis: 'Spatial Analysis',
    railEffects: '3D Effects',
    viewCode: 'Live Code',
    tabAttributes: 'Attributes',
    tabStyle: 'Style',
    tabCode: 'Live Code',
    resetNorth: 'Reset North',
    onboardingHint: 'Left-drag pan · Scroll zoom · Right/middle-drag tilt & rotate · Seamless 2D / 2.5D / 3D morph',
    dismiss: 'Got it',
    dragDropHint: 'Drag and drop local .geojson files onto the canvas to overlay immediately',
    runAnalysis: 'Run & Overlay Layer',
    clearOverlay: 'Clear Overlays',
  },
  guide: {
    title: '30-Second GIS-Forge Guide',
    subtitle: 'Everything users and developers need to navigate and build with GIS-Forge',
    gotIt: 'Start Exploring',
  },
};

/**
 * 获取指定语言对应的完整门户词典。
 *
 * @param locale - 目标语言（`'zh'` 或 `'en'`）
 * @returns 只读多语种文案集合
 * @example const t = getStudioMessages('zh')
 * @stability internal
 */
export function getStudioMessages(locale: StudioLocale): StudioMessages {
  return locale === 'en' ? EN_MESSAGES : ZH_MESSAGES;
}
