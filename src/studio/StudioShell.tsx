/**
 * @file GIS-Forge 统一门户顶栏壳组件（StudioShell）。
 * 采用光子玻璃态轨道指挥栏设计：
 * - 保留无障碍 Skip Link 与语义化 `<a href="#...">` 导航；
 * - 激活页签提供光子发光胶囊与底部光谱指示线；
 * - 集成实时 WebGPU 引擎状态脉动徽标、⌘K 命令检索、中英切换、深浅主题、GitHub 仓库跳转与 30 秒操作指南。
 */

import * as React from 'react';
import {
  Activity,
  Compass,
  FileCode2,
  FlaskConical,
  HelpCircle,
  Home,
  Languages,
  Moon,
  Search,
  Sun,
} from 'lucide-react';
import { getStudioMessages } from './i18n.ts';
import type { StudioLocale, StudioPageId, ThemeMode } from './types.ts';

/** GIS-Forge 官方 GitHub 开源仓库地址（与当前仓库 origin 保持一致）。 */
export const GITHUB_REPO_URL = 'https://github.com/TQtong/gis-forge';

/**
 * 渲染标准 GitHub Octocat 矢量图标，避免依赖已废弃的第三方品牌图标导出。
 *
 * @param props - 自定义尺寸与颜色类名
 * @returns 矢量 SVG 元素
 */
function GitHubMarkIcon({ className }: { readonly className?: string }): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d="M12 1.5C6.2 1.5 1.5 6.2 1.5 12c0 4.64 3.01 8.58 7.18 9.97.52.1.72-.23.72-.5 0-.25-.01-1.07-.01-1.94-2.92.63-3.54-1.24-3.54-1.24-.48-1.22-1.17-1.54-1.17-1.54-.95-.65.07-.64.07-.64 1.06.07 1.61 1.08 1.61 1.08.94 1.61 2.46 1.15 3.06.88.09-.68.37-1.15.67-1.41-2.33-.27-4.78-1.17-4.78-5.19 0-1.15.41-2.09 1.08-2.82-.11-.27-.47-1.34.1-2.78 0 0 .88-.28 2.89 1.08a10.08 10.08 0 0 1 2.63-.35c.89 0 1.79.12 2.63.35 2.01-1.36 2.89-1.08 2.89-1.08.57 1.44.21 2.51.1 2.78.67.73 1.08 1.67 1.08 2.82 0 4.03-2.45 4.92-4.79 5.18.38.33.71.97.71 1.96 0 1.41-.01 2.55-.01 2.9 0 .28.19.61.72.5A10.504 10.504 0 0 0 22.5 12C22.5 6.2 17.8 1.5 12 1.5Z" />
    </svg>
  );
}

/** 顶栏壳组件属性。 */
export interface StudioShellProps {
  /** 当前激活的一级页面。 */
  readonly page: StudioPageId;
  /** 当前界面主题。 */
  readonly theme: ThemeMode;
  /** 当前界面语言。 */
  readonly locale: StudioLocale;
  /** 切换一级页面回调。 */
  readonly onPageChange: (page: StudioPageId) => void;
  /** 切换主题回调。 */
  readonly onToggleTheme: () => void;
  /** 切换中英文回调。 */
  readonly onToggleLocale: () => void;
  /** 打开 ⌘K 命令面板回调。 */
  readonly onOpenCommandPalette: () => void;
  /** 打开操作指南回调。 */
  readonly onOpenGuide: () => void;
  /** 主体页面内容。 */
  readonly children: React.ReactNode;
}

/**
 * 判断点击是否应交由浏览器原生处理（如按住 Cmd/Ctrl/Shift 或中键新开标签）。
 *
 * @param event - 鼠标点击事件
 * @returns 是否放行浏览器默认导航
 */
function isModifiedLinkClick(event: React.MouseEvent<HTMLAnchorElement>): boolean {
  return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0;
}

/**
 * 门户统一外框：56px 光子玻璃态顶栏 + 全视口内容宿主。
 *
 * @param props - 路由、主题、语言及弹窗回调
 * @returns 完整页面外壳
 * @example <StudioShell page="home" ...>{content}</StudioShell>
 * @stability internal
 */
export function StudioShell({
  page,
  theme,
  locale,
  onPageChange,
  onToggleTheme,
  onToggleLocale,
  onOpenCommandPalette,
  onOpenGuide,
  children,
}: StudioShellProps): React.ReactElement {
  const t = getStudioMessages(locale);

  const navItems: ReadonlyArray<{
    readonly id: StudioPageId;
    readonly href: string;
    readonly label: string;
    readonly icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  }> = [
    { id: 'home', href: '#home', label: t.nav.home, icon: Home },
    { id: 'workbench', href: '#workbench', label: t.nav.workbench, icon: Compass },
    { id: 'examples', href: '#examples', label: t.nav.examples, icon: FlaskConical },
    { id: 'api', href: '#api', label: t.nav.api, icon: FileCode2 },
    { id: 'telemetry', href: '#telemetry', label: t.nav.telemetry, icon: Activity },
  ];

  const handleLinkClick = (
    event: React.MouseEvent<HTMLAnchorElement>,
    targetPage: StudioPageId,
  ): void => {
    if (isModifiedLinkClick(event)) return;
    event.preventDefault();
    onPageChange(targetPage);
  };

  return (
    <div className="flex h-screen w-screen flex-col overflow-clip bg-[var(--bg-primary)] text-[var(--text-primary)]">
      <a href="#studio-main" className="skip-link">
        {locale === 'en' ? 'Skip to main content' : '跳至主内容'}
      </a>

      <header
        role="banner"
        className="relative z-30 flex h-[56px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-toolbar)]/85 px-3 backdrop-blur-xl sm:px-5"
        style={{
          paddingLeft: 'max(0.75rem, env(safe-area-inset-left))',
          paddingRight: 'max(0.75rem, env(safe-area-inset-right))',
        }}
      >
        {/* 顶栏微弱光谱底缘线 */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-gradient-to-r from-transparent via-[var(--accent)]/40 to-transparent"
        />

        {/* 左侧品牌徽标与一级轨道导航 */}
        <div className="flex min-w-0 items-center gap-3 sm:gap-5">
          <a
            href="#home"
            onClick={(ev) => handleLinkClick(ev, 'home')}
            className="group flex shrink-0 items-center gap-2.5 rounded-lg py-1 text-left transition-opacity hover:opacity-90"
            aria-label={locale === 'en' ? 'GIS-Forge Home' : 'GIS-Forge 首页'}
          >
            {/* 发光轨道地球 SVG 徽标 */}
            <span
              aria-hidden="true"
              className="relative inline-flex size-8 items-center justify-center rounded-lg border border-[var(--accent)]/45 bg-gradient-to-br from-[var(--accent)]/20 via-[var(--accent-2)]/15 to-transparent shadow-[0_0_18px_-4px_var(--accent-glow)]"
            >
              <svg viewBox="0 0 24 24" className="size-4.5 text-[var(--accent)]" fill="none">
                <circle cx="12" cy="12" r="7.5" stroke="currentColor" strokeWidth="1.5" />
                <ellipse
                  cx="12"
                  cy="12"
                  rx="3.4"
                  ry="7.5"
                  stroke="currentColor"
                  strokeWidth="1.2"
                  strokeOpacity="0.8"
                />
                <ellipse
                  cx="12"
                  cy="12"
                  rx="9.5"
                  ry="3.2"
                  transform="rotate(-24 12 12)"
                  stroke="currentColor"
                  strokeWidth="1.2"
                  strokeDasharray="2 2"
                />
                <circle cx="19.6" cy="8.6" r="1.6" fill="currentColor" />
              </svg>
            </span>

            <span className="hidden items-center gap-2 sm:flex">
              <span
                translate="no"
                className="font-display text-[15px] font-bold tracking-tight text-[var(--text-primary)]"
              >
                GIS-Forge
              </span>
              <span
                translate="no"
                className="inline-flex items-center gap-1 rounded-full border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--accent)]"
              >
                <span aria-hidden="true" className="size-1.5 rounded-full bg-[var(--accent)] animate-pulse" />
                WebGPU
              </span>
            </span>
          </a>

          <nav
            aria-label={locale === 'en' ? 'Primary navigation' : '主导航'}
            className="flex min-w-0 items-center gap-1 overflow-x-auto rounded-full border border-[var(--border)] bg-[var(--bg-panel)]/70 p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = page === item.id;
              return (
                <a
                  key={item.id}
                  href={item.href}
                  aria-current={active ? 'page' : undefined}
                  onClick={(ev) => handleLinkClick(ev, item.id)}
                  className={`relative flex h-8 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium whitespace-nowrap transition-colors xl:px-3 xl:text-[12.5px] ${
                    active
                      ? 'bg-[var(--accent)] font-semibold text-[var(--accent-ink)] shadow-[0_0_20px_-4px_var(--accent-glow)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon
                    aria-hidden={true}
                    className={`size-3.5 shrink-0 ${
                      active ? 'text-[var(--accent-ink)]' : 'text-[var(--text-muted)]'
                    }`}
                  />
                  <span>{item.label}</span>
                </a>
              );
            })}
          </nav>
        </div>

        {/* 右侧控制区：⌘K 全局命令、中英双语、深浅主题、GitHub 仓库与操作指南 */}
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={onOpenCommandPalette}
            className="hidden h-8 items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--bg-input)]/90 px-3 text-xs text-[var(--text-secondary)] transition-colors hover:border-[var(--border-active)] hover:text-[var(--text-primary)] md:flex"
          >
            <Search aria-hidden="true" className="size-3.5 shrink-0 text-[var(--accent)]" />
            <span className="max-w-[128px] truncate xl:max-w-[180px] 2xl:max-w-none">
              {t.nav.searchPlaceholder}
            </span>
            <kbd
              translate="no"
              className="shrink-0 rounded-full border border-[var(--border)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]"
            >
              ⌘&nbsp;K
            </kbd>
          </button>

          <button
            type="button"
            onClick={onOpenCommandPalette}
            aria-label={t.nav.searchPlaceholder}
            className="flex size-8 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--bg-input)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-active)] hover:text-[var(--text-primary)] md:hidden"
          >
            <Search aria-hidden="true" className="size-3.5" />
          </button>

          <button
            type="button"
            onClick={onToggleLocale}
            title={locale === 'en' ? 'Switch to Chinese' : '切换为英文'}
            aria-label={locale === 'en' ? 'Switch to Chinese' : '切换为英文'}
            className="flex h-8 items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg-input)] px-2.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-active)] hover:text-[var(--text-primary)]"
          >
            <Languages aria-hidden="true" className="size-3.5 text-[var(--text-muted)]" />
            <span className="font-mono text-[11px]">{t.nav.switchLocale}</span>
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            title={theme === 'dark' ? t.nav.themeToLight : t.nav.themeToDark}
            aria-label={theme === 'dark' ? t.nav.themeToLight : t.nav.themeToDark}
            className="flex size-8 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--bg-input)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-active)] hover:text-[var(--text-primary)]"
          >
            {theme === 'dark' ? (
              <Sun aria-hidden="true" className="size-3.5" />
            ) : (
              <Moon aria-hidden="true" className="size-3.5" />
            )}
          </button>

          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            title={t.nav.githubAria}
            aria-label={t.nav.githubAria}
            className="flex h-8 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-input)] px-2.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-active)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          >
            <GitHubMarkIcon className="size-3.5 shrink-0" />
            <span translate="no" className="hidden lg:inline">
              {t.nav.github}
            </span>
          </a>

          <button
            type="button"
            onClick={onOpenGuide}
            className="hidden h-8 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-input)] px-3 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-active)] hover:text-[var(--text-primary)] sm:flex"
          >
            <HelpCircle aria-hidden="true" className="size-3.5 text-[var(--accent)]" />
            <span>{t.nav.guide}</span>
          </button>
        </div>
      </header>

      <div id="studio-main" className="flex min-h-0 flex-1 flex-col">
        {children}
      </div>
    </div>
  );
}
