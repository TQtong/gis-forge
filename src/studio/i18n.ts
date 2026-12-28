/**
 * @file GIS-Forge 门户与 Studio 中英文双语国际化词典。
 * 遵循清晰、克制、主动语态的界面写作规范：避免营销堆砌词与模板化装饰标签，让每条文案承担单一信息职责。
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
    readonly github: string;
    readonly githubAria: string;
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
    searchPlaceholder: '搜索地点、场景或 API…',
    guide: '操作指南',
    github: 'GitHub',
    githubAria: '在 GitHub 查看 GIS-Forge 源码仓库',
    themeToLight: '切换至浅色主题',
    themeToDark: '切换至深色主题',
    switchLocale: 'EN',
  },
  home: {
    badge: 'WebGPU 原生渲染引擎',
    headlineLine1: '统一二维与三维的',
    headlineLine2: '原生 WebGPU 地理空间引擎',
    subtitle:
      '单一渲染管线同时驱动正交二维地图、倾斜城市模型与 WGS84 三维地球。零外部引擎依赖，内置 GPU 顶点位移地形与九类纯前端空间分析。',
    ctaWorkbench: '打开在线工作台',
    ctaExamples: '浏览功能实验室',
    ctaDocs: '阅读开发文档',
    previewTitle: '实时 WebGPU 视口',
    previewFullscreen: '全屏打开工作台',
    previewBadge: '直接拖拽旋转地球，点击底部按钮切换维度',
    whyEyebrow: '架构动机',
    whyTitle: '一套引擎贯通平面制图与三维地球',
    whyTagline: '共享同一套场景图、样式规范与瓦片缓存，免去双栈维护成本',
    advEyebrow: '核心能力',
    advTitle: '为浏览器硬件算力从零设计的地理管线',
    showcaseEyebrow: '在线实景',
    showcaseTitle: '纯净原生 WebGPU 在线工作台，即刻进入第二屏体验',
    showcaseAll: '打开完整工作台',
    showcaseEnter: '进入场景',
    useCaseEyebrow: '应用领域',
    useCaseTitle: '覆盖城市孪生、地形测绘与全球态势',
    compareEyebrow: '技术对照',
    compareTitle: '与传统 WebGL 地图及地球引擎的架构差异',
    quickstartEyebrow: '开发接入',
    quickstartTitle: '简洁的 TypeScript API，按需引入零依赖模块',
    copyCode: '复制代码',
    copied: '已复制',
    runInLab: '在实验室运行',
  },
  workbench: {
    railScenes: '精选场景',
    railLayers: '图层与数据',
    railTools: '标绘与量测',
    railAnalysis: '空间分析',
    railEffects: '三维特效',
    viewCode: '查看代码',
    tabAttributes: '属性',
    tabStyle: '样式',
    tabCode: '实时代码',
    resetNorth: '重置正北视角',
    onboardingHint: '左键拖拽平移旋转，滚轮或右键拖拽缩放，中键或 Ctrl+拖拽倾斜视角，顶部胶囊切换 2D、2.5D 与 3D',
    dismiss: '收起',
    dragDropHint: '拖放本地 .geojson 文件到画布即可直接叠加渲染',
    runAnalysis: '运行空间分析',
    clearOverlay: '清空临时图层',
  },
  guide: {
    title: '操作指南',
    subtitle: '快速掌握三维视口手势、在线分析工具与实时 SDK 代码联动',
    gotIt: '开始使用',
  },
};

const EN_MESSAGES: StudioMessages = {
  nav: {
    home: 'Home',
    workbench: 'Live Studio',
    examples: 'Examples Lab',
    docs: 'Developers',
    telemetry: 'GPU Monitor',
    searchPlaceholder: 'Search places, scenes, or APIs…',
    guide: 'Guide',
    github: 'GitHub',
    githubAria: 'View GIS-Forge repository on GitHub',
    themeToLight: 'Switch to light theme',
    themeToDark: 'Switch to dark theme',
    switchLocale: '中文',
  },
  home: {
    badge: 'Native WebGPU Engine',
    headlineLine1: 'One WebGPU Engine for',
    headlineLine2: 'Planar Maps and 3D Globes',
    subtitle:
      'Drive orthographic 2D maps, tilted city extrusions, and full WGS84 globes from one rendering pipeline. Zero external engine dependencies, with GPU vertex-displacement terrain and nine built-in spatial analysis modules.',
    ctaWorkbench: 'Open Live Studio',
    ctaExamples: 'Browse Examples',
    ctaDocs: 'Read Documentation',
    previewTitle: 'Live WebGPU Viewport',
    previewFullscreen: 'Open Full Studio',
    previewBadge: 'Drag to orbit the globe or switch projections below',
    whyEyebrow: 'Architecture',
    whyTitle: 'One Scene Graph From Street Scale to Orbit',
    whyTagline: 'Share layers, styles, and tile caches across 2D, 2.5D, and 3D without rebuilding',
    advEyebrow: 'Capabilities',
    advTitle: 'Built From Scratch for Native WebGPU Hardware',
    showcaseEyebrow: 'Live Scenes',
    showcaseTitle: 'Clean Native WebGPU Live Studio Ready to Explore',
    showcaseAll: 'Open Live Studio',
    showcaseEnter: 'Open Scene',
    useCaseEyebrow: 'Applications',
    useCaseTitle: 'Built for Urban Twins, Terrain Surveying & Planetary Views',
    compareEyebrow: 'Comparison',
    compareTitle: 'How GIS-Forge Compares to WebGL Map and Globe Stacks',
    quickstartEyebrow: 'Quickstart',
    quickstartTitle: 'Clean TypeScript API With Tree-Shakable Presets',
    copyCode: 'Copy Code',
    copied: 'Copied',
    runInLab: 'Run in Lab',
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
    onboardingHint: 'Left-drag to pan, scroll or right-drag to zoom, middle-drag or Ctrl+drag to tilt, or switch 2D, 2.5D, and 3D above',
    dismiss: 'Dismiss',
    dragDropHint: 'Drop a local .geojson file onto the viewport to render it immediately',
    runAnalysis: 'Run Analysis',
    clearOverlay: 'Clear Overlays',
  },
  guide: {
    title: 'Quick Guide',
    subtitle: 'Viewport navigation, online spatial analysis, and live SDK code generation',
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
