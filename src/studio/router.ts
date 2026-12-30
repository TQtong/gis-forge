/**
 * @file 门户与 Studio Hash 路由解析与序列化工具。
 * 默认入口 `#home`（第一界面：产品官网首页），二级界面 `#workbench` / `#examples` / `#api` / `#telemetry`
 * 支持携带 `scene`、`rail`、`example`、`pkg`、`symbol`、`member` 参数，保证页面刷新与分享链接不丢失上下文。
 */

import { DEFAULT_WORKBENCH_SCENE, STUDIO_SCENES } from './scenes.ts';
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
  'api',
  'telemetry',
]);

/** 允许的工作台左侧抽屉集合。 */
const VALID_RAILS: ReadonlySet<string> = new Set<WorkbenchRailId>([
  'scenes',
  'layers',
  'tools',
  'analysis',
  'effects',
]);

/** 默认路由状态：首屏永远进入产品官网首页，工作台默认指向纯净基础画布。 */
export const DEFAULT_STUDIO_ROUTE: StudioRouteState = {
  page: 'home',
  scene: DEFAULT_WORKBENCH_SCENE.id,
  rail: 'scenes',
};

/**
 * 判断传入的场景 ID 是否为已注册的有效场景。
 *
 * @param sceneId - 待校验的场景标识
 * @returns 合法时返回 true，否则返回 false
 */
function isRegisteredSceneId(sceneId: string): boolean {
  if (!sceneId) return false;
  if (sceneId === DEFAULT_WORKBENCH_SCENE.id) return true;
  return STUDIO_SCENES.some((scene) => scene.id === sceneId);
}

/**
 * 将浏览器 `location.hash` 解析为受校验的 {@link StudioRouteState}。
 * 非法、已移除或缺失字段会自动回退到默认值，避免无效路由导致白屏。
 *
 * @param rawHash - 原始哈希字符串（例如 `#workbench?rail=analysis` 或空串）
 * @returns 规范化后的路由状态对象
 * @example parseStudioHash('#workbench?rail=layers')
 * @stability internal
 */
export function parseStudioHash(rawHash: string): StudioRouteState {
  const cleaned = rawHash.replace(/^#\/?/, '').trim();
  if (!cleaned) {
    return { ...DEFAULT_STUDIO_ROUTE };
  }

  const [rawPath, rawQuery = ''] = cleaned.split('?');
  const rawCandidate = rawPath.toLowerCase();
  // 历史 `#docs` 书签平滑重定向至正式 API 文档页 `#api`
  const pageCandidate = rawCandidate === 'docs' ? 'api' : rawCandidate;
  const page: StudioPageId = VALID_PAGES.has(pageCandidate)
    ? (pageCandidate as StudioPageId)
    : 'home';

  const params = new URLSearchParams(rawQuery);
  const sceneParam = params.get('scene')?.trim() ?? '';
  const railParam = params.get('rail')?.trim() ?? '';
  const exampleParam = params.get('example')?.trim();
  const apiPkgParam = params.get('pkg')?.trim();
  const apiSymbolParam = params.get('symbol')?.trim();
  const apiMemberParam = params.get('member')?.trim();

  const scene: StudioSceneId = isRegisteredSceneId(sceneParam)
    ? sceneParam
    : DEFAULT_STUDIO_ROUTE.scene;
  const rail: WorkbenchRailId = VALID_RAILS.has(railParam)
    ? (railParam as WorkbenchRailId)
    : DEFAULT_STUDIO_ROUTE.rail;

  return {
    page,
    scene,
    rail,
    ...(exampleParam ? { exampleId: exampleParam } : {}),
    ...(page === 'api' && apiPkgParam ? { apiPkg: apiPkgParam } : {}),
    ...(page === 'api' && apiSymbolParam ? { apiSymbol: apiSymbolParam } : {}),
    ...(page === 'api' && apiMemberParam ? { apiMember: apiMemberParam } : {}),
  };
}

/**
 * 将 {@link StudioRouteState} 序列化为简洁、可读的 URL Hash。
 * 首页且无额外参数时返回 `#home`；工作台在默认场景下省略冗余 `scene` 参数。
 *
 * @param route - 目标路由状态
 * @returns 以 `#` 开头的规范化哈希字符串
 * @example formatStudioHash({ page: 'api', scene: 'default', rail: 'scenes', apiPkg: 'preset-full', apiSymbol: 'MapFull' })
 * @stability internal
 */
export function formatStudioHash(route: StudioRouteState): string {
  const params = new URLSearchParams();
  if (route.page === 'workbench') {
    if (route.scene && route.scene !== DEFAULT_STUDIO_ROUTE.scene) {
      params.set('scene', route.scene);
    }
    if (route.rail !== DEFAULT_STUDIO_ROUTE.rail) {
      params.set('rail', route.rail);
    }
  } else if (route.page === 'examples' && route.exampleId) {
    params.set('example', route.exampleId);
  } else if (route.page === 'api') {
    if (route.apiPkg) {
      params.set('pkg', route.apiPkg);
    }
    if (route.apiSymbol) {
      params.set('symbol', route.apiSymbol);
    }
    if (route.apiMember) {
      params.set('member', route.apiMember);
    }
  }

  const qs = params.toString();
  return qs ? `#${route.page}?${qs}` : `#${route.page}`;
}
