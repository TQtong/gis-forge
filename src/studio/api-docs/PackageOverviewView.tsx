/**
 * @file 单个子包的 API 目录总览视图。
 * 展示包级导入语句、架构层定位、入口源码链接以及按符号类型分组的高密度索引表。
 */

import { ArrowUpRight, ChevronRight, Package } from 'lucide-react';
import type { ReactElement, RefObject } from 'react';
import { GITHUB_REPO_URL } from '../StudioShell.tsx';
import type { StudioLocale } from '../types.ts';
import { SYMBOL_KIND_META, SYMBOL_KIND_ORDER } from './badges.ts';
import { ApiCodeBlock } from './TsCodeBlock.tsx';
import type { ApiPackageDoc, ApiSymbolDoc, ApiSymbolKind } from './types.ts';

/** 包目录视图属性。 */
export interface PackageOverviewViewProps {
  /** 当前选中的包文档对象。 */
  readonly pkg: ApiPackageDoc;
  /** 当前界面语言。 */
  readonly locale: StudioLocale;
  /** 中央阅读列滚动容器引用。 */
  readonly scrollContainerRef?: RefObject<HTMLElement | null>;
  /** 点击符号行时的导航回调。 */
  readonly onSelectSymbol: (pkgId: string, symbolName: string) => void;
}

/**
 * 为当前包生成真实可用的导入示例语句（优先挑选非纯类型的入口类/函数，否则生成 `import type`）。
 *
 * @param pkg - 包文档对象
 * @returns 可直接粘贴运行的 TypeScript import 片段
 */
function buildPackageImportSnippet(pkg: ApiPackageDoc): string {
  const valueSyms = pkg.symbols.filter((s) => !s.isTypeOnly && s.kind !== 'namespace').slice(0, 4);
  const nsSyms = pkg.symbols.filter((s) => s.kind === 'namespace').slice(0, 3);
  const typeSyms = pkg.symbols.filter((s) => s.isTypeOnly).slice(0, 3);

  const lines: string[] = [];
  if (valueSyms.length > 0) {
    lines.push(`import { ${valueSyms.map((s) => s.name).join(', ')} } from '${pkg.name}';`);
  } else if (nsSyms.length > 0) {
    lines.push(`import { ${nsSyms.map((s) => s.name).join(', ')} } from '${pkg.name}';`);
  }
  if (typeSyms.length > 0) {
    lines.push(`import type { ${typeSyms.map((s) => s.name).join(', ')} } from '${pkg.name}';`);
  }
  if (lines.length === 0) {
    lines.push(`import * as mod from '${pkg.name}';`);
  }
  return lines.join('\n');
}

/**
 * 渲染包级 API 目录页：顶部元数据与导入示例 + 按分类组织的符号规范索引表。
 *
 * @param props - 包文档与导航回调
 * @returns 包级参考视图
 * @example <PackageOverviewView pkg={pkg} locale="zh" onSelectSymbol={...} />
 * @stability internal
 */
export function PackageOverviewView({
  pkg,
  locale,
  scrollContainerRef,
  onSelectSymbol,
}: PackageOverviewViewProps): ReactElement {
  const isEn = locale === 'en';
  const entryGithubUrl = `${GITHUB_REPO_URL}/blob/master/${pkg.entryPath}`;

  // 按符号分类聚合，跳过数量为 0 的分类
  const grouped = SYMBOL_KIND_ORDER.map((kind) => ({
    kind,
    items: pkg.symbols.filter((s) => s.kind === kind),
  })).filter((g) => g.items.length > 0);

  const totalMembers = pkg.symbols.reduce((acc, s) => acc + (s.members?.length ?? 0), 0);

  return (
    <div className="min-w-0 space-y-8">
      {/* 包头部信息 */}
      <header className="space-y-4 border-b border-[var(--border)] pb-6">
        <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
          <span
            translate="no"
            className="inline-flex items-center rounded border border-[var(--border-active)] bg-[var(--bg-elevated)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent)]"
          >
            {pkg.group}
          </span>
          <ChevronRight aria-hidden="true" className="size-3.5" />
          <span translate="no" className="font-mono text-[var(--text-secondary)]">
            {pkg.entryPath}
          </span>
        </div>

        <div className="flex flex-wrap items-baseline justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-[var(--border-active)] bg-[var(--accent-soft)] text-[var(--accent)]">
              <Package aria-hidden="true" className="size-4.5" />
            </span>
            <h1
              translate="no"
              className="font-display text-2xl font-bold tracking-tight text-[var(--text-primary)] sm:text-3xl"
            >
              {pkg.name}
            </h1>
          </div>

          <a
            href={entryGithubUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--bg-panel)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          >
            <span>{isEn ? 'View source on GitHub' : '在 GitHub 查看入口源码'}</span>
            <ArrowUpRight aria-hidden="true" className="size-3.5" />
          </a>
        </div>

        <p className="max-w-[74ch] text-[14.5px] leading-relaxed text-[var(--text-secondary)]">
          {isEn ? pkg.summaryEn : pkg.summaryZh}
        </p>

        {pkg.docComment && (
          <p className="max-w-[74ch] whitespace-pre-line border-l-2 border-[var(--border-active)] pl-3.5 text-[13px] leading-relaxed text-[var(--text-muted)]">
            {isEn ? (pkg.docCommentEn ?? pkg.docComment) : pkg.docComment}
          </p>
        )}

        {/* 精简指标条 */}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-1 text-xs text-[var(--text-secondary)] tabular-nums">
          <span>
            <strong className="font-semibold text-[var(--text-primary)]">{pkg.symbols.length}</strong>{' '}
            {isEn ? 'exported symbols' : '个公共导出符号'}
          </span>
          <span>
            <strong className="font-semibold text-[var(--text-primary)]">{totalMembers}</strong>{' '}
            {isEn ? 'documented members' : '个公开方法与字段'}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {grouped.map(({ kind, items }) => {
              const meta = SYMBOL_KIND_META[kind];
              return (
                <a
                  key={kind}
                  href={`#pkg-kind-${kind}`}
                  onClick={(ev) => {
                    ev.preventDefault();
                    const el = document.getElementById(`pkg-kind-${kind}`);
                    const container = scrollContainerRef?.current;
                    if (el && container) {
                      const cRect = container.getBoundingClientRect();
                      const eRect = el.getBoundingClientRect();
                      container.scrollTo({
                        top: Math.max(0, container.scrollTop + (eRect.top - cRect.top) - 24),
                        behavior: 'smooth',
                      });
                    } else {
                      el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                >
                  <span translate="no" className={`font-mono font-bold ${meta.glyphClass}`}>
                    {meta.glyph}
                  </span>
                  <span>{isEn ? meta.labelEn : meta.labelZh}</span>
                  <span className="font-mono text-[var(--text-muted)]">{items.length}</span>
                </a>
              );
            })}
          </div>
        </div>
      </header>

      {/* 导入方式 */}
      <section className="space-y-2.5">
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">
          {isEn ? 'Import' : '导入方式'}
        </h2>
        <ApiCodeBlock
          code={buildPackageImportSnippet(pkg)}
          label={`${pkg.name} — import`}
          locale={locale}
          currentPkg={pkg.id}
          onNavigateSymbol={onSelectSymbol}
        />
      </section>

      {/* 按分类组织的符号索引表 */}
      <div className="space-y-8">
        {grouped.map(({ kind, items }) => (
          <PackageKindSection
            key={kind}
            kind={kind}
            items={items}
            pkgId={pkg.id}
            locale={locale}
            onSelectSymbol={onSelectSymbol}
          />
        ))}
      </div>
    </div>
  );
}

/** 单个符号分类区块。 */
function PackageKindSection({
  kind,
  items,
  pkgId,
  locale,
  onSelectSymbol,
}: {
  readonly kind: ApiSymbolKind;
  readonly items: readonly ApiSymbolDoc[];
  readonly pkgId: string;
  readonly locale: StudioLocale;
  readonly onSelectSymbol: (pkgId: string, symbolName: string) => void;
}): ReactElement {
  const isEn = locale === 'en';
  const meta = SYMBOL_KIND_META[kind];

  return (
    <section id={`pkg-kind-${kind}`} className="scroll-mt-6 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold text-[var(--text-primary)]">
          <span
            translate="no"
            className={`inline-flex size-5 items-center justify-center rounded border border-[var(--border)] bg-[var(--bg-elevated)] font-mono text-[11px] font-bold ${meta.glyphClass}`}
          >
            {meta.glyph}
          </span>
          <span>{isEn ? meta.groupEn : meta.groupZh}</span>
        </h2>
        <span className="font-mono text-xs text-[var(--text-muted)] tabular-nums">
          {items.length}
        </span>
      </div>

      <div className="divide-y divide-[var(--border)] overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg-panel)]/75">
        {items.map((sym) => {
          const localizedSummary = isEn ? (sym.summaryEn ?? sym.summary) : sym.summary;
          const firstLine = localizedSummary.split('\n')[0] ?? '';
          return (
            <button
              key={sym.name}
              type="button"
              onClick={() => onSelectSymbol(pkgId, sym.name)}
              className="group flex w-full flex-col gap-1 px-4 py-3 text-left transition-colors hover:bg-[var(--bg-hover)]/70 focus-visible:bg-[var(--bg-hover)] focus-visible:outline-none sm:flex-row sm:items-baseline sm:justify-between sm:gap-6"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2 sm:w-64 sm:shrink-0">
                <span
                  translate="no"
                  className="truncate font-mono text-[13px] font-semibold text-[var(--accent)] group-hover:underline"
                >
                  {sym.name}
                </span>
                {sym.deprecated && (
                  <span className="rounded border border-[var(--error)]/35 bg-[var(--error)]/12 px-1.5 py-0.5 text-[10px] font-medium text-[var(--error)]">
                    {isEn ? 'Deprecated' : '已废弃'}
                  </span>
                )}
                {sym.reexportedFrom && (
                  <span
                    translate="no"
                    className="truncate font-mono text-[10.5px] text-[var(--text-muted)]"
                  >
                    ← {sym.reexportedFrom.replace('@gis-forge/', '')}
                  </span>
                )}
              </div>

              <div className="flex min-w-0 flex-1 items-baseline justify-between gap-3">
                <p className="line-clamp-2 text-[13px] leading-relaxed text-[var(--text-secondary)]">
                  {firstLine || (
                    <span translate="no" className="font-mono text-[12px] text-[var(--text-muted)]">
                      {sym.signature}
                    </span>
                  )}
                </p>
                {sym.members && sym.members.length > 0 && (
                  <span className="shrink-0 font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                    {sym.members.length} {isEn ? 'members' : '成员'}
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}
