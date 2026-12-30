/**
 * @file GIS-Forge 交互式 API 参考文档页面（ApiDocsPage）。
 *
 * 直接基于 TypeScript 源码 AST 提取的 49 个子包、1000+ 公共导出符号与 4500+ 成员构建，
 * 提供分层包导航树（L6→L0）、实时跨包检索、类型/层级/稳定性多维筛选、可点击类型交叉引用、
 * 成员级直达锚点与 GitHub 源码行跳转。取代原有的静态「开发者中心」页面。
 */

import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Menu,
  Package,
  Search,
  X,
} from 'lucide-react';
import { SYMBOL_KIND_META, SYMBOL_KIND_ORDER } from './api-docs/badges.ts';
import {
  API_CATALOG,
  API_GROUPS,
  getPackageById,
  getSymbolDoc,
  searchApiCatalog,
} from './api-docs/catalog.ts';
import { PackageOverviewView } from './api-docs/PackageOverviewView.tsx';
import { SymbolDetailView } from './api-docs/SymbolDetailView.tsx';
import type {
  ApiGroupId,
  ApiStability,
  ApiSymbolKind,
} from './api-docs/types.ts';
import type { StudioLocale } from './types.ts';

/** API 文档页 Props 契约。 */
export interface ApiDocsPageProps {
  /** 当前界面语言。 */
  readonly locale: StudioLocale;
  /** URL 深链指定的包 ID（如 `preset-full`、`analysis`）。 */
  readonly initialPkg?: string;
  /** URL 深链指定的导出符号名（如 `MapFull`、`BufferOps`）。 */
  readonly initialSymbol?: string;
  /** URL 深链指定的成员名（如 `setMode`、`pointBuffer`）。 */
  readonly initialMember?: string;
  /** 选中包/符号/成员变化时同步更新浏览器 URL Hash 的回调。 */
  readonly onRouteSync: (pkg: string, symbol?: string, member?: string) => void;
}

/**
 * 渲染三栏式源码级 GIS-Forge API 文档浏览器。
 *
 * @param props - 语言、初始深链目标与路由同步回调
 * @returns 完整交互式 API 参考界面
 * @example <ApiDocsPage locale="zh" initialPkg="preset-full" initialSymbol="MapFull" onRouteSync={...} />
 * @stability internal
 */
export function ApiDocsPage({
  locale,
  initialPkg,
  initialSymbol,
  initialMember,
  onRouteSync,
}: ApiDocsPageProps): ReactElement {
  const isEn = locale === 'en';
  const defaultPkg = API_CATALOG.packages[0]?.id ?? 'preset-full';
  const resolvedInitialPkg = initialPkg && getPackageById(initialPkg) ? initialPkg : defaultPkg;
  const resolvedInitialSymbol =
    initialSymbol && getSymbolDoc(resolvedInitialPkg, initialSymbol)
      ? initialSymbol
      : initialPkg
        ? undefined
        : getPackageById(resolvedInitialPkg)?.symbols[0]?.name;

  const [selectedPkg, setSelectedPkg] = useState<string>(resolvedInitialPkg);
  const [selectedSymbol, setSelectedSymbol] = useState<string | undefined>(resolvedInitialSymbol);
  const [selectedMember, setSelectedMember] = useState<string | undefined>(initialMember);

  const [searchQuery, setSearchQuery] = useState('');
  const [groupFilter, setGroupFilter] = useState<ApiGroupId | 'all'>('all');
  const [kindFilter, setKindFilter] = useState<ApiSymbolKind | 'all'>('all');
  const [stabilityFilter, setStabilityFilter] = useState<ApiStability | 'all'>('all');

  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(() => {
    const initialGroup = getPackageById(resolvedInitialPkg)?.group ?? 'L6';
    return { L6: true, [initialGroup]: true };
  });
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const mainScrollRef = useRef<HTMLElement | null>(null);

  // 响应外部深链（浏览器前进后退、⌘K 命令面板直跳）同步选中状态
  useEffect(() => {
    const targetPkg = initialPkg && getPackageById(initialPkg) ? initialPkg : defaultPkg;
    const targetSym =
      initialSymbol && getSymbolDoc(targetPkg, initialSymbol)
        ? initialSymbol
        : initialPkg
          ? undefined
          : getPackageById(targetPkg)?.symbols[0]?.name;

    setSelectedPkg(targetPkg);
    setSelectedSymbol(targetSym);
    setSelectedMember(initialMember);

    const group = getPackageById(targetPkg)?.group;
    if (group) {
      setExpandedGroups((prev) => (prev[group] ? prev : { ...prev, [group]: true }));
    }
    if (!initialMember) {
      mainScrollRef.current?.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [initialPkg, initialSymbol, initialMember, defaultPkg]);

  // 绑定 `/` 快捷键快速聚焦 API 搜索框，`Escape` 关闭移动端抽屉或清空搜索
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      const isEditing =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);

      if (event.key === '/' && !isEditing && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        searchInputRef.current?.focus();
      } else if (event.key === 'Escape' && mobileNavOpen) {
        event.preventDefault();
        setMobileNavOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileNavOpen]);

  const activePkg = getPackageById(selectedPkg) ?? API_CATALOG.packages[0]!;
  const activeSymbol = selectedSymbol ? getSymbolDoc(activePkg.id, selectedSymbol) : undefined;

  const isFiltering =
    searchQuery.trim().length > 0 ||
    groupFilter !== 'all' ||
    kindFilter !== 'all' ||
    stabilityFilter !== 'all';

  const searchHits = useMemo(() => {
    if (!isFiltering) return [];
    return searchApiCatalog(
      {
        query: searchQuery,
        group: groupFilter,
        kind: kindFilter,
        stability: stabilityFilter,
      },
      100,
    );
  }, [isFiltering, searchQuery, groupFilter, kindFilter, stabilityFilter]);

  const navigateToPackage = (pkgId: string): void => {
    setSelectedPkg(pkgId);
    setSelectedSymbol(undefined);
    setSelectedMember(undefined);
    setSearchQuery('');
    setGroupFilter('all');
    setKindFilter('all');
    setStabilityFilter('all');
    setMobileNavOpen(false);
    const group = getPackageById(pkgId)?.group;
    if (group) {
      setExpandedGroups((prev) => ({ ...prev, [group]: true }));
    }
    onRouteSync(pkgId);
    mainScrollRef.current?.scrollTo({ top: 0, behavior: 'auto' });
  };

  const navigateToSymbol = (pkgId: string, symbolName: string, memberName?: string): void => {
    setSelectedPkg(pkgId);
    setSelectedSymbol(symbolName);
    setSelectedMember(memberName);
    setSearchQuery('');
    setGroupFilter('all');
    setKindFilter('all');
    setStabilityFilter('all');
    setMobileNavOpen(false);
    const group = getPackageById(pkgId)?.group;
    if (group) {
      setExpandedGroups((prev) => ({ ...prev, [group]: true }));
    }
    onRouteSync(pkgId, symbolName, memberName);
    if (!memberName) {
      mainScrollRef.current?.scrollTo({ top: 0, behavior: 'auto' });
    }
  };

  const toggleGroup = (groupId: ApiGroupId): void => {
    setExpandedGroups((prev) => ({ ...prev, [groupId]: !prev[groupId] }));
  };

  const clearFilters = (): void => {
    setSearchQuery('');
    setGroupFilter('all');
    setKindFilter('all');
    setStabilityFilter('all');
  };

  /** 左侧层级导航树（复用于桌面常驻侧栏与移动端滑出抽屉）。 */
  const renderSidebarTree = (): ReactElement => (
    <div className="space-y-3">
      {/* 全库覆盖统计 */}
      <div className="flex items-center justify-between border-b border-[var(--border)] pb-3 text-[11.5px] text-[var(--text-muted)] tabular-nums">
        <span>
          <strong className="font-semibold text-[var(--text-primary)]">{API_CATALOG.packageCount}</strong>{' '}
          {isEn ? 'packages' : '个包'}
        </span>
        <span>
          <strong className="font-semibold text-[var(--text-primary)]">{API_CATALOG.symbolCount}</strong>{' '}
          {isEn ? 'symbols' : '个符号'}
        </span>
        <span>
          <strong className="font-semibold text-[var(--text-primary)]">{API_CATALOG.memberCount}</strong>{' '}
          {isEn ? 'members' : '成员'}
        </span>
      </div>

      {/* 按 L6 → L0 架构分组展开 */}
      <nav aria-label={isEn ? 'API packages navigation' : 'API 包与符号目录'} className="space-y-1.5">
        {API_GROUPS.map((group) => {
          const groupPackages = API_CATALOG.packages.filter((p) => p.group === group.id);
          const isOpen = Boolean(expandedGroups[group.id]);

          return (
            <div key={group.id}>
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => toggleGroup(group.id)}
                className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  {isOpen ? (
                    <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 text-[var(--text-muted)]" />
                  ) : (
                    <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-[var(--text-muted)]" />
                  )}
                  <span className="truncate">{isEn ? group.titleEn : group.titleZh}</span>
                </span>
                <span className="shrink-0 font-mono text-[11px] font-normal text-[var(--text-muted)] tabular-nums">
                  {groupPackages.length}
                </span>
              </button>

              {isOpen && (
                <ul className="mt-0.5 space-y-0.5 border-l border-[var(--border)] ml-3.5 pl-2">
                  {groupPackages.map((pkg) => {
                    const isPkgActive = pkg.id === activePkg.id;
                    return (
                      <li key={pkg.id}>
                        <button
                          type="button"
                          onClick={() => navigateToPackage(pkg.id)}
                          aria-current={isPkgActive && !activeSymbol ? 'page' : undefined}
                          className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] transition-colors focus-visible:outline-2 focus-visible:outline-[var(--accent)] ${
                            isPkgActive && !activeSymbol
                              ? 'bg-[var(--accent-soft)] font-semibold text-[var(--accent)]'
                              : isPkgActive
                                ? 'font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          <span translate="no" className="truncate font-mono text-[12px]">
                            {pkg.id}
                          </span>
                          <span className="shrink-0 font-mono text-[10.5px] text-[var(--text-muted)] tabular-nums">
                            {pkg.symbols.length}
                          </span>
                        </button>

                        {/* 仅展开当前激活包的符号树，保持 49 包目录始终清爽可扫 */}
                        {isPkgActive && pkg.symbols.length > 0 && (
                          <ul className="my-1 ml-2 space-y-0.5 border-l border-[var(--border-active)]/50 pl-2">
                            {pkg.symbols.map((sym) => {
                              const isSymActive = activeSymbol?.name === sym.name;
                              const meta = SYMBOL_KIND_META[sym.kind];
                              return (
                                <li key={sym.name}>
                                  <button
                                    type="button"
                                    onClick={() => navigateToSymbol(pkg.id, sym.name)}
                                    aria-current={isSymActive ? 'page' : undefined}
                                    className={`flex w-full items-center gap-2 rounded px-2 py-1 text-left text-[12px] transition-colors focus-visible:outline-2 focus-visible:outline-[var(--accent)] ${
                                      isSymActive
                                        ? 'bg-[var(--accent-soft)] font-semibold text-[var(--accent)]'
                                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                                    }`}
                                  >
                                    <span
                                      translate="no"
                                      title={isEn ? meta.labelEn : meta.labelZh}
                                      className={`w-3 shrink-0 text-center font-mono text-[10.5px] font-bold ${meta.glyphClass}`}
                                    >
                                      {meta.glyph}
                                    </span>
                                    <span
                                      translate="no"
                                      className={`truncate font-mono ${sym.deprecated ? 'line-through opacity-60' : ''}`}
                                    >
                                      {sym.name}
                                    </span>
                                  </button>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
      </nav>
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-primary)] text-[var(--text-primary)]">
      {/* 顶部固定检索引擎与多维过滤栏 */}
      <div className="shrink-0 border-b border-[var(--border)] bg-[var(--bg-panel)]/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1480px] flex-wrap items-center gap-2.5 px-4 py-2.5 sm:px-6">
          {/* 移动端包目录抽屉开关 */}
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            aria-label={isEn ? 'Open package navigation' : '打开包与符号目录'}
            className="inline-flex h-8.5 items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--bg-elevated)] px-2.5 text-xs font-medium text-[var(--text-primary)] lg:hidden"
          >
            <Menu aria-hidden="true" className="size-3.5" />
            <span>{isEn ? 'Packages' : '目录'}</span>
          </button>

          {/* 全库 API 符号与成员实时搜索框 */}
          <div className="relative min-w-[220px] flex-1 max-w-md">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-[var(--text-muted)]"
            />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={
                isEn
                  ? `Search ${API_CATALOG.symbolCount.toLocaleString()} symbols & methods (e.g. MapFull, setMode, BufferOps)…`
                  : `检索全部 ${API_CATALOG.symbolCount.toLocaleString()} 个符号与方法（如 MapFull、setMode、BufferOps、vec3）…`
              }
              aria-label={isEn ? 'Search API documentation' : '搜索 API 文档'}
              className="h-8.5 w-full rounded-md border border-[var(--border)] bg-[var(--bg-elevated)] pr-9 pl-8.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
            {searchQuery ? (
              <button
                type="button"
                aria-label={isEn ? 'Clear search' : '清空搜索'}
                onClick={() => setSearchQuery('')}
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X aria-hidden="true" className="size-3.5" />
              </button>
            ) : (
              <kbd
                aria-hidden="true"
                translate="no"
                className="pointer-events-none absolute top-1/2 right-2.5 hidden -translate-y-1/2 rounded border border-[var(--border)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)] sm:inline"
              >
                /
              </kbd>
            )}
          </div>

          {/* 架构层级过滤 */}
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label={isEn ? 'Filter by layer' : '按架构层筛选'}>
            <button
              type="button"
              onClick={() => setGroupFilter('all')}
              className={`h-7.5 rounded-md px-2 text-[11.5px] font-medium transition-colors ${
                groupFilter === 'all'
                  ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                  : 'border border-[var(--border)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {isEn ? 'All layers' : '全部层'}
            </button>
            {API_GROUPS.map((g) => (
              <button
                key={g.id}
                type="button"
                translate="no"
                onClick={() => setGroupFilter(groupFilter === g.id ? 'all' : g.id)}
                className={`h-7.5 rounded-md px-2 font-mono text-[11px] font-medium transition-colors ${
                  groupFilter === g.id
                    ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                    : 'border border-[var(--border)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {g.id}
              </button>
            ))}
          </div>

          {/* 符号类型与稳定性精简下拉 */}
          <div className="flex shrink-0 items-center gap-2">
            <select
              aria-label={isEn ? 'Filter by symbol kind' : '按符号类型筛选'}
              value={kindFilter}
              onChange={(e) => setKindFilter(e.target.value as ApiSymbolKind | 'all')}
              className="h-8 shrink-0 whitespace-nowrap rounded-md border border-[var(--border)] bg-[var(--bg-elevated)] px-2.5 text-[11.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
            >
              <option value="all">{isEn ? 'All kinds' : '全部类型'}</option>
              {SYMBOL_KIND_ORDER.map((k) => (
                <option key={k} value={k}>
                  {isEn ? SYMBOL_KIND_META[k].labelEn : SYMBOL_KIND_META[k].labelZh}
                </option>
              ))}
            </select>

            <div className="hidden shrink-0 sm:flex">
              <select
                aria-label={isEn ? 'Filter by stability' : '按稳定性筛选'}
                value={stabilityFilter}
                onChange={(e) => setStabilityFilter(e.target.value as ApiStability | 'all')}
                className="h-8 shrink-0 whitespace-nowrap rounded-md border border-[var(--border)] bg-[var(--bg-elevated)] px-2.5 text-[11.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              >
                <option value="all">{isEn ? 'All stability' : '全部稳定性'}</option>
                <option value="stable">{isEn ? 'Stable' : '稳定 API'}</option>
                <option value="experimental">{isEn ? 'Experimental' : '实验性'}</option>
                <option value="internal">{isEn ? 'Internal' : '内部'}</option>
              </select>
            </div>

            {isFiltering && (
              <button
                type="button"
                onClick={clearFilters}
                className="h-7.5 rounded-md border border-[var(--border)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
              >
                {isEn ? 'Reset' : '重置'}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 移动端滑出包导航抽屉 */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-50 flex lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label={isEn ? 'API navigation' : 'API 导航目录'}
        >
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-xs"
            onClick={() => setMobileNavOpen(false)}
          />
          <div className="relative z-10 flex h-full w-80 max-w-[85vw] flex-col border-r border-[var(--border)] bg-[var(--bg-panel)] p-4">
            <div className="mb-3 flex items-center justify-between border-b border-[var(--border)] pb-3">
              <span className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                <Package aria-hidden="true" className="size-4 text-[var(--accent)]" />
                <span>{isEn ? 'API Packages' : 'API 包目录'}</span>
              </span>
              <button
                type="button"
                aria-label={isEn ? 'Close navigation' : '关闭目录'}
                onClick={() => setMobileNavOpen(false)}
                className="rounded-md p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X aria-hidden="true" className="size-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto overscroll-contain pr-1">
              {renderSidebarTree()}
            </div>
          </div>
        </div>
      )}

      {/* 主体两栏/三栏独立滚动工作区 */}
      <div className="mx-auto flex min-h-0 w-full max-w-[1480px] flex-1 overflow-hidden">
        {/* 桌面左侧包与符号目录树 */}
        <aside className="hidden w-[276px] shrink-0 overflow-y-auto overscroll-contain border-r border-[var(--border)] bg-[var(--bg-panel)]/45 px-4 py-5 lg:block">
          {renderSidebarTree()}
        </aside>

        {/* 中央内容与可选右侧大纲 */}
        <main
          ref={mainScrollRef}
          className="min-w-0 flex-1 overflow-y-auto overscroll-contain px-4 py-7 sm:px-8 lg:px-10"
        >
          {isFiltering ? (
            /* 跨包实时检索结果面板 */
            <section className="space-y-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border)] pb-4">
                <div>
                  <h1 className="font-display text-xl font-bold text-[var(--text-primary)]">
                    {isEn ? 'API Search Results' : 'API 检索结果'}
                  </h1>
                  <p className="mt-1 text-xs text-[var(--text-secondary)]">
                    {isEn
                      ? `Showing ${searchHits.length} matches across ${API_CATALOG.packageCount} packages.`
                      : `在全部 ${API_CATALOG.packageCount} 个包中共匹配到 ${searchHits.length} 项结果${searchHits.length === 100 ? '（仅显示前 100 条高相关项）' : ''}。`}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={clearFilters}
                  className="text-xs font-medium text-[var(--accent)] hover:underline"
                >
                  {isEn ? 'Back to current symbol' : '返回当前文档'}
                </button>
              </div>

              {searchHits.length === 0 ? (
                <div className="rounded-lg border border-dashed border-[var(--border)] px-6 py-12 text-center">
                  <p className="text-sm font-medium text-[var(--text-primary)]">
                    {isEn ? 'No matching API symbols found.' : '未找到匹配的 API 符号或成员。'}
                  </p>
                  <p className="mt-1.5 text-xs text-[var(--text-secondary)]">
                    {isEn
                      ? 'Try searching by class name (MapFull, Globe3D), method name (setMode, pointBuffer), or package (core, analysis).'
                      : '可尝试输入类名（如 MapFull、Globe3D）、方法名（如 setMode、pointBuffer）或包名（如 core、analysis）。'}
                  </p>
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="mt-4 rounded-md bg-[var(--accent)] px-4 py-1.5 text-xs font-semibold text-[var(--accent-ink)]"
                  >
                    {isEn ? 'Reset filters' : '重置全部筛选条件'}
                  </button>
                </div>
              ) : (
                <div className="divide-y divide-[var(--border)] overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg-panel)]/75">
                  {searchHits.map((hit) => {
                    const meta = SYMBOL_KIND_META[hit.symbol.kind];
                    const memberSummary = isEn
                      ? (hit.matchedMember?.summaryEn ?? hit.matchedMember?.summary)
                      : hit.matchedMember?.summary;
                    const symSummary = isEn
                      ? (hit.symbol.summaryEn ?? hit.symbol.summary)
                      : hit.symbol.summary;
                    const desc =
                      memberSummary?.split('\n')[0] ||
                      symSummary.split('\n')[0] ||
                      hit.symbol.signature;
                    return (
                      <button
                        key={`${hit.pkg}:${hit.symbol.name}`}
                        type="button"
                        onClick={() =>
                          navigateToSymbol(hit.pkg, hit.symbol.name, hit.matchedMember?.name)
                        }
                        className="group flex w-full flex-col gap-1.5 px-4 py-3.5 text-left transition-colors hover:bg-[var(--bg-hover)]/75 focus-visible:bg-[var(--bg-hover)] focus-visible:outline-none"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              translate="no"
                              className={`inline-flex size-5 items-center justify-center rounded border border-[var(--border)] bg-[var(--bg-elevated)] font-mono text-[11px] font-bold ${meta.glyphClass}`}
                            >
                              {meta.glyph}
                            </span>
                            <span
                              translate="no"
                              className="font-mono text-[13.5px] font-semibold text-[var(--accent)] group-hover:underline"
                            >
                              {hit.symbol.name}
                              {hit.matchedMember ? `.${hit.matchedMember.name}` : ''}
                            </span>
                            <span className="rounded border border-[var(--border)] bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-secondary)]">
                              {isEn ? meta.labelEn : meta.labelZh}
                            </span>
                          </div>

                          <div className="flex items-center gap-2">
                            <span
                              translate="no"
                              className="font-mono text-[11px] text-[var(--text-muted)]"
                            >
                              {hit.pkgName}
                            </span>
                            <span
                              translate="no"
                              className="rounded border border-[var(--border)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--accent)]"
                            >
                              {hit.symbol.layer}
                            </span>
                          </div>
                        </div>

                        <p className="line-clamp-2 max-w-[78ch] text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                          {desc}
                        </p>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          ) : activeSymbol ? (
            <SymbolDetailView
              pkg={activePkg}
              symbol={activeSymbol}
              activeMember={selectedMember}
              locale={locale}
              scrollContainerRef={mainScrollRef}
              onSelectPackage={navigateToPackage}
              onSelectSymbol={navigateToSymbol}
            />
          ) : (
            <PackageOverviewView
              pkg={activePkg}
              locale={locale}
              scrollContainerRef={mainScrollRef}
              onSelectSymbol={navigateToSymbol}
            />
          )}
        </main>
      </div>
    </div>
  );
}
