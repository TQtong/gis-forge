/**
 * @file GIS-Forge 统一门户顶栏壳组件。
 * 承载品牌回首页入口、5 大一级导航（首页 / 在线体验 / 功能实验室 / 开发者中心 / 引擎监控台）、
 * ⌘K 全局命令搜索、浅/深色主题切换、中英文切换与 30 秒操作指南弹窗。
 */

import * as React from 'react';
import {
  Activity,
  BookOpen,
  Compass,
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
 * 门户统一外框：固定 52px 顶部导航栏 + 自适应主体视口。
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
    id: StudioPageId;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: string;
  }> = [
    { id: 'home', label: t.nav.home, icon: Home },
    { id: 'workbench', label: t.nav.workbench, icon: Compass },
    { id: 'examples', label: t.nav.examples, icon: FlaskConical, badge: '10' },
    { id: 'docs', label: t.nav.docs, icon: BookOpen },
    { id: 'telemetry', label: t.nav.telemetry, icon: Activity },
  ];

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg-primary)] text-[var(--text-primary)]">
      <header
        role="banner"
        className="z-30 flex h-[52px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-panel)] px-3 sm:px-4"
      >
        {/* 左侧品牌 + 5 大主导航 */}
        <div className="flex min-w-0 items-center gap-2 sm:gap-4">
          <button
            type="button"
            onClick={() => onPageChange('home')}
            className="flex shrink-0 items-center gap-2 rounded-lg py-1 text-left transition-opacity hover:opacity-90"
            aria-label="GIS-Forge 首页"
          >
            <span className="inline-flex size-7 items-center justify-center rounded-lg bg-[var(--accent)] font-mono text-xs font-bold text-white shadow-xs">
              GF
            </span>
            <span className="hidden items-center gap-1.5 sm:flex">
              <span className="text-sm font-bold tracking-tight text-[var(--text-primary)]">
                GIS-Forge
              </span>
              <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--accent)]">
                v1.0
              </span>
            </span>
          </button>

          <nav
            aria-label={locale === 'en' ? 'Primary navigation' : '主导航'}
            className="flex min-w-0 items-center gap-1 overflow-x-auto py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = page === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => onPageChange(item.id)}
                  className={`flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium whitespace-nowrap transition-colors sm:gap-1.5 sm:px-2.5 sm:py-1.5 sm:text-xs ${
                    active
                      ? 'bg-[var(--accent)] text-white shadow-xs'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-panel-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="size-3 shrink-0 sm:size-3.5" />
                  <span>{item.label}</span>
                  {item.badge ? (
                    <span
                      className={`hidden rounded px-1 font-mono text-[10px] sm:inline ${
                        active ? 'bg-white/20 text-white' : 'bg-[var(--bg-input)] text-[var(--text-muted)]'
                      }`}
                    >
                      {item.badge}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </nav>
        </div>

        {/* 右侧工具：⌘K 搜索、语言、主题、指南 */}
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={onOpenCommandPalette}
            className="hidden items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text-primary)] md:flex"
          >
            <Search className="size-3.5 text-[var(--text-muted)]" />
            <span>{t.nav.searchPlaceholder}</span>
            <kbd className="rounded border border-[var(--border-active)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-[10px]">
              ⌘K
            </kbd>
          </button>

          <button
            type="button"
            onClick={onOpenCommandPalette}
            aria-label={t.nav.searchPlaceholder}
            className="rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-panel-hover)] hover:text-[var(--text-primary)] md:hidden"
          >
            <Search className="size-4" />
          </button>

          <button
            type="button"
            onClick={onToggleLocale}
            title={locale === 'en' ? '切换为中文' : 'Switch to English'}
            aria-label={locale === 'en' ? '切换为中文' : 'Switch to English'}
            className="flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--bg-input)] px-2 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
          >
            <Languages className="size-3.5" />
            <span className="font-mono">{t.nav.switchLocale}</span>
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            title={theme === 'dark' ? t.nav.themeToLight : t.nav.themeToDark}
            aria-label={theme === 'dark' ? t.nav.themeToLight : t.nav.themeToDark}
            className="rounded-lg border border-[var(--border)] bg-[var(--bg-input)] p-1.5 text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
          >
            {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
          </button>

          <button
            type="button"
            onClick={onOpenGuide}
            className="hidden items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent)] sm:flex"
          >
            <HelpCircle className="size-3.5 text-[var(--accent)]" />
            <span>{t.nav.guide}</span>
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </div>
  );
}
