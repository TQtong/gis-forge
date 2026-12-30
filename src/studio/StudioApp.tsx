/**
 * @file GIS-Forge 门户与 Studio 根应用组件（StudioApp）。
 * 负责将第一界面（产品官网首页 `#home`）与第二界面（在线体验 `#workbench`、
 * 功能实验室 `#examples`、API 文档 `#api`、引擎监控台 `#telemetry`）通过
 * Hash 路由、全局主题/语言状态、⌘K 命令搜索和 30 秒操作指南无缝串联。
 */

import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useState,
  type ReactElement,
} from 'react';
import { LoaderCircle } from 'lucide-react';
import { CommandPalette } from './CommandPalette.tsx';
import { GuideModal } from './GuideModal.tsx';
import { HomePage } from './HomePage.tsx';
import { formatStudioHash, parseStudioHash } from './router.ts';
import { DEFAULT_WORKBENCH_SCENE, getStudioScene } from './scenes.ts';
import { StudioShell } from './StudioShell.tsx';
import { probeWebGPUAdapterInfo } from './telemetry-store.ts';
import type {
  StudioLocale,
  StudioPageId,
  StudioRouteState,
  StudioSceneId,
  ThemeMode,
  WorkbenchRailId,
} from './types.ts';
import type { PendingFlyTarget } from './WorkbenchPage.tsx';

// 二级重交互工作台与示例页按需懒加载，保证首屏首页（Home Portal）极速首绘
const LazyWorkbenchPage = lazy(() =>
  import('./WorkbenchPage.tsx').then((m) => ({ default: m.WorkbenchPage })),
);
const LazyExamplesPage = lazy(() =>
  import('./ExamplesPage.tsx').then((m) => ({ default: m.ExamplesPage })),
);
const LazyApiDocsPage = lazy(() =>
  import('./ApiDocsPage.tsx').then((m) => ({ default: m.ApiDocsPage })),
);
const LazyTelemetryPage = lazy(() =>
  import('./TelemetryPage.tsx').then((m) => ({ default: m.TelemetryPage })),
);

const THEME_STORAGE_KEY = 'gis-forge.studio.theme';
const LOCALE_STORAGE_KEY = 'gis-forge.studio.locale';

/**
 * 安全读取持久化主题设置（默认深色暗黑科技风）。
 *
 * @returns 合法主题标识
 */
function readInitialTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // 隐私模式或禁用存储时回退默认深色
  }
  return 'dark';
}

/**
 * 安全读取持久化界面语言设置（默认简体中文）。
 *
 * @returns 合法语言代码
 */
function readInitialLocale(): StudioLocale {
  try {
    const saved = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (saved === 'en' || saved === 'zh') return saved;
  } catch {
    // 隐私模式回退中文
  }
  return 'zh';
}

/**
 * 渲染二级页面按需加载时的轻量过渡占位视图。
 *
 * @param props - 语言设置
 * @returns 居中加载提示
 */
function RouteFallback({ locale }: { readonly locale: StudioLocale }): ReactElement {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex h-full w-full items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
    >
      <div className="flex items-center gap-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg-panel)] px-4 py-2.5 text-[13px]">
        <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin text-[var(--accent)]" />
        <span>{locale === 'en' ? 'Loading GIS-Forge workspace…' : '正在载入 GIS-Forge 模块…'}</span>
      </div>
    </div>
  );
}

/**
 * GIS-Forge 统一门户与 Studio 根组件。
 * 默认首屏进入 `#home` 产品官网首页，点击任一入口平滑进入第二界面工作台与开发者工具。
 *
 * @returns 完整门户与工作台应用树
 * @example <StudioApp />
 * @stability experimental
 */
export function StudioApp(): ReactElement {
  const [route, setRoute] = useState<StudioRouteState>(() =>
    typeof window === 'undefined'
      ? parseStudioHash('')
      : parseStudioHash(window.location.hash),
  );
  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);
  const [locale, setLocale] = useState<StudioLocale>(readInitialLocale);
  const [commandOpen, setCommandOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [pendingFlyTarget, setPendingFlyTarget] = useState<PendingFlyTarget | null>(null);

  // 启动后异步探测 WebGPU 适配器信息（供监控台使用）
  useEffect(() => {
    void probeWebGPUAdapterInfo();
  }, []);

  // 将主题状态同步至根节点 data-theme 及浏览器 theme-color 元标签
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'light' ? '#f4f7fc' : '#050811');
    }
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // 忽略存储限制
    }
  }, [theme]);

  // 持久化语言选择并同步文档语言与标题
  useEffect(() => {
    document.documentElement.lang = locale === 'en' ? 'en' : 'zh-CN';
    document.title =
      locale === 'en'
        ? 'GIS-Forge — Unified 2D/2.5D/3D Native WebGPU GIS Engine'
        : 'GIS-Forge — 统一 2D/2.5D/3D 原生 WebGPU 地理空间引擎';
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
      // 忽略存储限制
    }
  }, [locale]);

  // 监听浏览器前进/后退 hashchange 事件
  useEffect(() => {
    const onHashChange = (): void => {
      setRoute(parseStudioHash(window.location.hash));
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  // 注册全局 ⌘K / Ctrl+K 命令面板快捷键
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent): void => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'k') {
        ev.preventDefault();
        setCommandOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // 统一路由跳转辅助（同步更新状态与 URL Hash，支持浏览器历史回退）
  const commitRoute = useCallback((next: StudioRouteState): void => {
    setRoute(next);
    const nextHash = formatStudioHash(next);
    if (typeof window !== 'undefined' && window.location.hash !== nextHash) {
      window.history.pushState(null, '', nextHash);
    }
  }, []);

  const handleNavigate = useCallback(
    (
      page: StudioPageId,
      options?: {
        scene?: StudioSceneId;
        rail?: WorkbenchRailId;
        exampleId?: string;
        apiPkg?: string;
        apiSymbol?: string;
        apiMember?: string;
        flyTo?: [number, number];
        zoom?: number;
      },
    ): void => {
      const nextScene = options?.scene ?? route.scene;
      // 显式切换场景且未指定抽屉时，自动展开该场景最契合的默认抽屉
      const nextRail =
        options?.rail ??
        (options?.scene ? getStudioScene(options.scene).defaultRail : route.rail);

      if (options?.flyTo) {
        setPendingFlyTarget({
          lon: options.flyTo[0],
          lat: options.flyTo[1],
          zoom: options.zoom ?? 11.5,
          label: `${options.flyTo[0].toFixed(3)}, ${options.flyTo[1].toFixed(3)}`,
        });
      }

      commitRoute({
        page,
        scene: nextScene,
        rail: nextRail,
        ...(options?.exampleId ? { exampleId: options.exampleId } : {}),
        ...(page === 'api' && options?.apiPkg ? { apiPkg: options.apiPkg } : {}),
        ...(page === 'api' && options?.apiSymbol ? { apiSymbol: options.apiSymbol } : {}),
        ...(page === 'api' && options?.apiMember ? { apiMember: options.apiMember } : {}),
      });
    },
    [commitRoute, route.rail, route.scene],
  );

  const handleConsumeFlyTarget = useCallback((): void => {
    setPendingFlyTarget(null);
  }, []);

  return (
    <StudioShell
      page={route.page}
      theme={theme}
      locale={locale}
      onPageChange={(page) => handleNavigate(page)}
      onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
      onToggleLocale={() => setLocale((l) => (l === 'zh' ? 'en' : 'zh'))}
      onOpenCommandPalette={() => setCommandOpen(true)}
      onOpenGuide={() => setGuideOpen(true)}
    >
      {route.page === 'home' && (
        <HomePage
          locale={locale}
          onNavigate={(page, opts) => handleNavigate(page, opts)}
        />
      )}

      {route.page === 'workbench' && (
        <Suspense fallback={<RouteFallback locale={locale} />}>
          <LazyWorkbenchPage
            locale={locale}
            sceneId={route.scene}
            rail={route.rail}
            onChangeScene={(sceneId) =>
              handleNavigate('workbench', {
                scene: sceneId,
                rail: getStudioScene(sceneId).defaultRail,
              })
            }
            onChangeRail={(rail) => handleNavigate('workbench', { rail })}
            onOpenExamples={() => handleNavigate('examples')}
            pendingFlyTarget={pendingFlyTarget}
            onConsumeFlyTarget={handleConsumeFlyTarget}
          />
        </Suspense>
      )}

      {route.page === 'examples' && (
        <Suspense fallback={<RouteFallback locale={locale} />}>
          <LazyExamplesPage
            locale={locale}
            initialExampleId={route.exampleId}
            onSelectExampleId={(exampleId) =>
              commitRoute({ ...route, page: 'examples', exampleId })
            }
            onOpenInWorkbench={(sceneId) => {
              const targetScene = sceneId ?? DEFAULT_WORKBENCH_SCENE.id;
              handleNavigate('workbench', {
                scene: targetScene,
                rail: getStudioScene(targetScene).defaultRail,
              });
            }}
          />
        </Suspense>
      )}

      {route.page === 'api' && (
        <Suspense fallback={<RouteFallback locale={locale} />}>
          <LazyApiDocsPage
            locale={locale}
            initialPkg={route.apiPkg}
            initialSymbol={route.apiSymbol}
            initialMember={route.apiMember}
            onRouteSync={(apiPkg, apiSymbol, apiMember) =>
              commitRoute({
                ...route,
                page: 'api',
                apiPkg,
                ...(apiSymbol ? { apiSymbol } : { apiSymbol: undefined }),
                ...(apiMember ? { apiMember } : { apiMember: undefined }),
              })
            }
          />
        </Suspense>
      )}

      {route.page === 'telemetry' && (
        <Suspense fallback={<RouteFallback locale={locale} />}>
          <LazyTelemetryPage
            locale={locale}
            onOpenWorkbench={(sceneId) => {
              const targetScene = sceneId ?? DEFAULT_WORKBENCH_SCENE.id;
              handleNavigate('workbench', {
                scene: targetScene,
                rail: getStudioScene(targetScene).defaultRail,
              });
            }}
          />
        </Suspense>
      )}

      {/* 全局 ⌘K 命令与地名跳转面板 */}
      <CommandPalette
        open={commandOpen}
        locale={locale}
        onClose={() => setCommandOpen(false)}
        onNavigate={(page, opts) => {
          setCommandOpen(false);
          handleNavigate(page, opts);
        }}
      />

      {/* 30 秒交互操作指南弹窗 */}
      <GuideModal
        open={guideOpen}
        locale={locale}
        onClose={() => setGuideOpen(false)}
      />
    </StudioShell>
  );
}
