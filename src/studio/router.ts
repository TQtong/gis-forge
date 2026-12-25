/**
 * @file 门户与 Studio Hash 路由解析与序列化工具。
 * 默认入口 `#home`（第一界面：产品官网首页），二级界面 `#workbench` / `#examples` / `#docs` / `#telemetry`
 * 支持携带 `scene`、`rail`、`example` 参数，保证页面刷新与分享链接不丢失上下文。
 */

import type {
  StudioPageId,
  StudioRouteState,
  StudioSceneId,
  WorkbenchRailId,
} from './types.ts';

/** 允许的页面集合，用于防御非法 URL Hash 注入。 */
const VALID_PAGES: ReadonlySet<string> = new Set<StudioPageId>([
  'home',
  'workbench',
  'examples',
  'docs',
  'telemetry',
]);

/** 允许的精选场景集合。 */
const VALID_SCENES: ReadonlySet<string> = new Set<StudioSceneId>([
  'huashan',
  'harbor',
  'globe',
  'analysis',
]);

/** 允许的工作台左侧抽屉集合。 */
const VALID_RAILS: ReadonlySet<string> = new Set<WorkbenchRailId>([
  'scenes',
  'layers',
  'tools',
  'analysis',
  'effects',
]);

/** 默认路由状态：首屏永远进入产品官网首页。 */
export const DEFAULT_STUDIO_ROUTE: StudioRouteState = {
  page: 'home',
  scene: 'huashan',
  rail: 'scenes',
};

/**
 * 将浏览器 `location.hash` 解析为受校验的 {@link StudioRouteState}。
 * 非法或缺失字段会自动回退到默认值，避免无效路由导致白屏。
 *
 * @param rawHash - 原始哈希字符串（例如 `#workbench?scene=harbor&rail=analysis` 或空串）
 * @returns 规范化后的路由状态对象
 * @example parseStudioHash('#workbench?scene=harbor')
 * @stability internal
 */
export function parseStudioHash(rawHash: string): StudioRouteState {
  const cleaned = rawHash.replace(/^#\/?/, '').trim();
  if (!cleaned) {
    return { ...DEFAULT_STUDIO_ROUTE };
  }

  const [rawPath, rawQuery = ''] = cleaned.split('?');
  const pageCandidate = rawPath.toLowerCase();
  const page: StudioPageId = VALID_PAGES.has(pageCandidate)
    ? (pageCandidate as StudioPageId)
    : 'home';

  const params = new URLSearchParams(rawQuery);
  const sceneParam = params.get('scene') ?? '';
  const railParam = params.get('rail') ?? '';
  const exampleParam = params.get('example')?.trim();

  const scene: StudioSceneId = VALID_SCENES.has(sceneParam)
    ? (sceneParam as StudioSceneId)
    : DEFAULT_STUDIO_ROUTE.scene;
  const rail: WorkbenchRailId = VALID_RAILS.has(railParam)
    ? (railParam as WorkbenchRailId)
    : DEFAULT_STUDIO_ROUTE.rail;

  return {
    page,
    scene,
    rail,
    ...(exampleParam ? { exampleId: exampleParam } : {}),
  };
}

/**
 * 将 {@link StudioRouteState} 序列化为简洁、可读的 URL Hash。
 * 首页且无额外参数时返回 `#home`；工作台与实验室保留必要上下文参数。
 *
 * @param route - 目标路由状态
 * @returns 以 `#` 开头的规范化哈希字符串
 * @example formatStudioHash({ page: 'workbench', scene: 'harbor', rail: 'layers' })
 * @stability internal
 */
export function formatStudioHash(route: StudioRouteState): string {
  const params = new URLSearchParams();
  if (route.page === 'workbench') {
    if (route.scene !== DEFAULT_STUDIO_ROUTE.scene) {
      params.set('scene', route.scene);
    }
    if (route.rail !== DEFAULT_STUDIO_ROUTE.rail) {
      params.set('rail', route.rail);
    }
  } else if (route.page === 'examples' && route.exampleId) {
    params.set('example', route.exampleId);
  }

  const qs = params.toString();
  return qs ? `#${route.page}?${qs}` : `#${route.page}`;
}
