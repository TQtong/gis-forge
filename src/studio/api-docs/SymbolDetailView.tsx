/**
 * @file 单个导出符号的完整 API 规范详情页与右侧成员大纲。
 * 展示符号签名（支持点击类型交叉跳转）、导入语句、GitHub 源码行链接、继承关系、
 * 参数表、返回值说明、代码示例以及可实时筛选的完整公开成员列表。
 */

import { useEffect, useMemo, useState, type ReactElement, type RefObject } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  ChevronRight,
  Copy,
  Hash,
  Search,
} from 'lucide-react';
import { GITHUB_REPO_URL } from '../StudioShell.tsx';
import type { StudioLocale } from '../types.ts';
import { getMemberKindLabel, getStabilityMeta, SYMBOL_KIND_META } from './badges.ts';
import { resolveTypeLink } from './catalog.ts';
import { ApiCodeBlock, LinkedTypeText } from './TsCodeBlock.tsx';
import type { ApiMemberDoc, ApiMemberKind, ApiPackageDoc, ApiParamDoc, ApiSymbolDoc } from './types.ts';

/** 符号详情页属性。 */
export interface SymbolDetailViewProps {
  /** 所属包文档。 */
  readonly pkg: ApiPackageDoc;
  /** 目标符号文档。 */
  readonly symbol: ApiSymbolDoc;
  /** 可选高亮定位的成员名称（来自搜索跳转或 URL 参数）。 */
  readonly activeMember?: string;
  /** 当前界面语言。 */
  readonly locale: StudioLocale;
  /** 中央阅读列滚动容器引用（避免 `scrollIntoView` 牵动外层全局顶栏偏移）。 */
  readonly scrollContainerRef?: RefObject<HTMLElement | null>;
  /** 返回当前包总览页回调。 */
  readonly onSelectPackage: (pkgId: string) => void;
  /** 跳转到任意包或符号的回调（用于交叉引用类型链接与继承基类跳转）。 */
  readonly onSelectSymbol: (pkgId: string, symbolName: string, memberName?: string) => void;
}

/**
 * 仅在指定的阅读列容器内平滑滚动到目标元素，绝不牵动页面顶栏与外层窗口滚动。
 *
 * @param container - 阅读列滚动容器
 * @param targetId - 目标元素 DOM ID
 * @param offsetPx - 顶部留白像素
 */
function scrollAnchorInsideContainer(
  container: HTMLElement | null | undefined,
  targetId: string,
  offsetPx = 24,
): void {
  const el = document.getElementById(targetId);
  if (!el) return;
  if (!container) {
    el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    return;
  }
  const cRect = container.getBoundingClientRect();
  const eRect = el.getBoundingClientRect();
  const nextTop = container.scrollTop + (eRect.top - cRect.top) - offsetPx;
  container.scrollTo({ top: Math.max(0, nextTop), behavior: 'smooth' });
}

/** 匹配 JSDoc `{@link ...}` 与 Markdown 内联反引号 `` `code` `` 的词法正则。 */
const DOC_INLINE_TOKEN_RE = /(\{@link(?:code|plain)?\s+[^}]+\}|`[^`]+`)/g;

/**
 * 格式化 JSDoc 描述正文：将 `{@link Symbol}` / `{@link import('...').Symbol}` 渲染为
 * 可点击站内类型链接，并将反引号 `` `code` `` 渲染为等宽内联代码胶囊。
 *
 * @param props - 原始注释文本与导航上下文
 * @returns 富文本节点
 */
function FormattedDocText({
  text,
  currentPkg,
  currentSymbol,
  onNavigateSymbol,
}: {
  readonly text: string;
  readonly currentPkg: string;
  readonly currentSymbol: string;
  readonly onNavigateSymbol: (pkg: string, sym: string) => void;
}): ReactElement {
  const parts = text.split(DOC_INLINE_TOKEN_RE);

  return (
    <>
      {parts.map((part, idx) => {
        if (!part) return null;
        if (part.startsWith('{@link')) {
          const inner = part.replace(/^\{@link(?:code|plain)?\s+/, '').replace(/\}$/, '').trim();
          // 支持 `{@link import('./globe-3d.ts').Globe3D}` 与 `{@link Map2D label}`
          const importMatch = inner.match(/^import\s*\([^)]+\)\.([A-Za-z0-9_]+)/);
          const rawTarget = importMatch ? importMatch[1]! : (inner.split(/[\s|]+/)[0] ?? inner);
          const cleanName = rawTarget.replace(/^file:\/\/\.\//, '');
          const resolved = resolveTypeLink(cleanName, currentPkg);
          if (resolved && !(resolved.pkg === currentPkg && resolved.name === currentSymbol)) {
            return (
              <button
                key={idx}
                type="button"
                onClick={() => onNavigateSymbol(resolved.pkg, resolved.name)}
                translate="no"
                className="inline cursor-pointer rounded-xs font-mono text-[0.92em] text-[var(--accent)] underline decoration-[var(--accent)]/45 decoration-dotted underline-offset-3 hover:decoration-solid"
              >
                {cleanName}
              </button>
            );
          }
          return (
            <code
              key={idx}
              translate="no"
              className="rounded border border-[var(--border)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[0.88em] text-[var(--text-primary)]"
            >
              {cleanName}
            </code>
          );
        }
        if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
          const codeText = part.slice(1, -1);
          return (
            <code
              key={idx}
              translate="no"
              className="rounded border border-[var(--border)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[0.88em] text-[var(--text-primary)]"
            >
              {codeText}
            </code>
          );
        }
        return <span key={idx}>{part}</span>;
      })}
    </>
  );
}

/**
 * 渲染参数规格表格（支持参数名、类型交叉引用、可选/默认值与说明）。
 *
 * @param props - 参数数组与导航上下文
 * @returns 响应式参数表
 */
function ParamsTable({
  params,
  currentPkg,
  currentSymbol,
  locale,
  onNavigateSymbol,
}: {
  readonly params: readonly ApiParamDoc[];
  readonly currentPkg: string;
  readonly currentSymbol: string;
  readonly locale: StudioLocale;
  readonly onNavigateSymbol: (pkg: string, sym: string) => void;
}): ReactElement {
  const isEn = locale === 'en';
  return (
    <div className="overflow-x-auto rounded-lg border border-[var(--border)] bg-[var(--bg-panel)]/70">
      <table className="w-full min-w-[460px] border-collapse text-left text-[13px]">
        <thead>
          <tr className="border-b border-[var(--border)] bg-[var(--bg-elevated)]/70 text-[11.5px] font-semibold text-[var(--text-muted)]">
            <th className="px-3.5 py-2">{isEn ? 'Parameter' : '参数'}</th>
            <th className="px-3.5 py-2">{isEn ? 'Type' : '类型'}</th>
            <th className="px-3.5 py-2">{isEn ? 'Description' : '说明'}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]">
          {params.map((p) => (
            <tr key={p.name} className="align-top">
              <td className="px-3.5 py-2.5 whitespace-nowrap">
                <code translate="no" className="font-mono text-[12.5px] font-semibold text-[var(--text-primary)]">
                  {p.rest ? '...' : ''}
                  {p.name}
                  {p.optional ? '?' : ''}
                </code>
                {p.defaultValue && (
                  <div translate="no" className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                    = {p.defaultValue}
                  </div>
                )}
              </td>
              <td className="px-3.5 py-2.5">
                <code
                  translate="no"
                  className="inline-block rounded bg-[var(--bg-code)] px-2 py-0.5 font-mono text-[12px] text-slate-200"
                >
                  <LinkedTypeText
                    code={p.type}
                    currentPkg={currentPkg}
                    currentSymbol={currentSymbol}
                    onNavigateSymbol={onNavigateSymbol}
                  />
                </code>
              </td>
              <td className="px-3.5 py-2.5 leading-relaxed text-[var(--text-secondary)]">
                {(isEn ? (p.descriptionEn ?? p.description) : p.description) || (
                  <span className="text-[var(--text-muted)]">
                    {p.optional ? (isEn ? 'Optional' : '可选参数') : '—'}
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * 构造成员锚点 DOM ID，保证安全字符且在符号内唯一。
 *
 * @param member - 成员对象
 * @param index - 序号兜底
 * @returns DOM id 字符串
 */
function memberAnchorId(member: ApiMemberDoc, index: number): string {
  const safe = member.name.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `api-member-${safe}-${index}`;
}

/**
 * 渲染符号完整 API 规范文档，附带成员实时筛选与桌面端右侧目录大纲。
 *
 * @param props - 符号数据、语言与导航回调
 * @returns 带主阅读列与大纲列的详情视图
 * @example <SymbolDetailView pkg={pkg} symbol={sym} locale="zh" onSelectPackage={...} onSelectSymbol={...} />
 * @stability internal
 */
export function SymbolDetailView({
  pkg,
  symbol,
  activeMember,
  locale,
  scrollContainerRef,
  onSelectPackage,
  onSelectSymbol,
}: SymbolDetailViewProps): ReactElement {
  const isEn = locale === 'en';
  const [memberFilter, setMemberFilter] = useState('');
  const [memberKindFilter, setMemberKindFilter] = useState<ApiMemberKind | 'all'>('all');
  const [copiedImport, setCopiedImport] = useState(false);
  const [copiedMember, setCopiedMember] = useState<string | null>(null);

  // 切换符号时重置局部成员过滤条件，若携带 activeMember 则仅在阅读容器内平滑滚动到目标成员
  useEffect(() => {
    setMemberFilter('');
    setMemberKindFilter('all');
    if (activeMember && symbol.members) {
      const idx = symbol.members.findIndex((m) => m.name === activeMember);
      if (idx >= 0) {
        const id = memberAnchorId(symbol.members[idx]!, idx);
        window.requestAnimationFrame(() => {
          scrollAnchorInsideContainer(scrollContainerRef?.current, id, 28);
        });
      }
    }
  }, [pkg.id, symbol.name, activeMember, symbol.members, scrollContainerRef]);

  const kindMeta = SYMBOL_KIND_META[symbol.kind];
  const stabilityMeta = getStabilityMeta(symbol.stability, locale);
  const importLine = symbol.isTypeOnly
    ? `import type { ${symbol.name} } from '${pkg.name}';`
    : `import { ${symbol.name} } from '${pkg.name}';`;
  const githubSourceUrl = `${GITHUB_REPO_URL}/blob/master/${symbol.sourcePath}#L${symbol.sourceLine}`;

  const allMembers = symbol.members ?? [];

  // 统计当前符号内存在哪些成员分类，供筛选药丸按需展示
  const availableMemberKinds = useMemo(() => {
    const counts = new Map<ApiMemberKind, number>();
    for (const m of allMembers) {
      counts.set(m.kind, (counts.get(m.kind) ?? 0) + 1);
    }
    return [...counts.entries()];
  }, [allMembers]);

  const filteredMembers = useMemo(() => {
    const q = memberFilter.trim().toLowerCase();
    return allMembers
      .map((member, index) => ({ member, index }))
      .filter(({ member }) => {
        if (memberKindFilter !== 'all' && member.kind !== memberKindFilter) {
          return false;
        }
        if (!q) return true;
        return (
          member.name.toLowerCase().includes(q) ||
          member.signature.toLowerCase().includes(q) ||
          (member.summary ? member.summary.toLowerCase().includes(q) : false) ||
          (member.summaryEn ? member.summaryEn.toLowerCase().includes(q) : false)
        );
      });
  }, [allMembers, memberFilter, memberKindFilter]);

  const handleCopyImport = (): void => {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return;
    void navigator.clipboard.writeText(importLine).then(() => {
      setCopiedImport(true);
      window.setTimeout(() => setCopiedImport(false), 1600);
    });
  };

  const handleCopyMemberLink = (memberName: string): void => {
    if (typeof window === 'undefined' || !navigator.clipboard) return;
    const hash = `#api?pkg=${encodeURIComponent(pkg.id)}&symbol=${encodeURIComponent(symbol.name)}&member=${encodeURIComponent(memberName)}`;
    const fullUrl = `${window.location.origin}${window.location.pathname}${hash}`;
    void navigator.clipboard.writeText(fullUrl).then(() => {
      setCopiedMember(memberName);
      window.setTimeout(() => setCopiedMember(null), 1500);
    });
  };

  /** 解析父类/接口名基础标识符（去除泛型参数），支持一键跳转基类文档。 */
  const renderHeritageLink = (rawName: string): ReactElement => {
    const baseName = rawName.split(/[<(\s]/)[0] ?? rawName;
    const target = resolveTypeLink(baseName, pkg.id);
    if (target) {
      return (
        <button
          key={rawName}
          type="button"
          onClick={() => onSelectSymbol(target.pkg, target.name)}
          translate="no"
          className="font-mono text-xs text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-3 hover:decoration-solid"
        >
          {rawName}
        </button>
      );
    }
    return (
      <code key={rawName} translate="no" className="font-mono text-xs text-[var(--text-primary)]">
        {rawName}
      </code>
    );
  };

  return (
    <div className="grid grid-cols-1 gap-8 xl:grid-cols-[minmax(0,1fr)_220px]">
      {/* 主阅读列 */}
      <article className="min-w-0 space-y-8">
        {/* 面包屑 + 符号标题区 */}
        <header className="space-y-4 border-b border-[var(--border)] pb-6">
          <nav
            aria-label={isEn ? 'API breadcrumb' : 'API 路径导航'}
            className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--text-muted)]"
          >
            <span
              translate="no"
              className="rounded border border-[var(--border)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent)]"
            >
              {symbol.layer}
            </span>
            <ChevronRight aria-hidden="true" className="size-3.5" />
            <button
              type="button"
              onClick={() => onSelectPackage(pkg.id)}
              translate="no"
              className="font-mono text-[var(--text-secondary)] transition-colors hover:text-[var(--accent)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            >
              {pkg.name}
            </button>
            <ChevronRight aria-hidden="true" className="size-3.5" />
            <span translate="no" className="font-mono text-[var(--text-primary)]">
              {symbol.name}
            </span>
          </nav>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1
                translate="no"
                className="font-display text-2xl font-bold tracking-tight text-[var(--text-primary)] sm:text-3xl"
              >
                {symbol.name}
                {symbol.typeParams && (
                  <span className="font-mono text-lg font-normal text-[var(--text-muted)]">
                    {symbol.typeParams}
                  </span>
                )}
              </h1>
              <span
                className={`inline-flex items-center rounded border px-2 py-0.5 text-[11.5px] font-medium ${kindMeta.badgeClass}`}
              >
                {isEn ? kindMeta.labelEn : kindMeta.labelZh}
              </span>
              {stabilityMeta && (
                <span
                  className={`inline-flex items-center rounded border px-2 py-0.5 text-[11.5px] font-medium ${stabilityMeta.className}`}
                >
                  {stabilityMeta.label}
                </span>
              )}
              {symbol.reexportedFrom && (
                <button
                  type="button"
                  onClick={() =>
                    onSelectSymbol(symbol.reexportedFrom!.replace('@gis-forge/', ''), symbol.name)
                  }
                  translate="no"
                  className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--bg-elevated)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
                >
                  <span>from {symbol.reexportedFrom}</span>
                </button>
              )}
            </div>

            <a
              href={githubSourceUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--bg-panel)] px-2.5 py-1.5 font-mono text-[11.5px] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            >
              <span translate="no" className="max-w-[240px] truncate">
                {symbol.sourcePath.replace(/^src\/packages\//, '')}:{symbol.sourceLine}
              </span>
              <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0" />
            </a>
          </div>

          {/* 继承 / 实现链 */}
          {((symbol.extendsList && symbol.extendsList.length > 0) ||
            (symbol.implementsList && symbol.implementsList.length > 0)) && (
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-[var(--text-secondary)]">
              {symbol.extendsList && symbol.extendsList.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[var(--text-muted)]">extends</span>
                  {symbol.extendsList.map((ext, i) => (
                    <span key={ext} className="inline-flex items-center gap-1.5">
                      {i > 0 && <span className="text-[var(--text-muted)]">,</span>}
                      {renderHeritageLink(ext)}
                    </span>
                  ))}
                </div>
              )}
              {symbol.implementsList && symbol.implementsList.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[var(--text-muted)]">implements</span>
                  {symbol.implementsList.map((imp, i) => (
                    <span key={imp} className="inline-flex items-center gap-1.5">
                      {i > 0 && <span className="text-[var(--text-muted)]">,</span>}
                      {renderHeritageLink(imp)}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 废弃警示 */}
          {symbol.deprecated && (
            <div
              role="note"
              className="flex items-start gap-2.5 rounded-lg border border-[var(--error)]/35 bg-[var(--error)]/10 px-3.5 py-2.5 text-[13px] text-[var(--error)]"
            >
              <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-[var(--error)]" />
              <div>
                <strong className="font-semibold">
                  {isEn ? 'Deprecated: ' : '已废弃：'}
                </strong>
                <span>{isEn ? (symbol.deprecatedEn ?? symbol.deprecated) : symbol.deprecated}</span>
              </div>
            </div>
          )}

          {/* 单行可复制导入栏 */}
          <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--bg-code)] px-3.5 py-2 text-slate-200">
            <code translate="no" className="overflow-x-auto whitespace-nowrap font-mono text-[12px]">
              <LinkedTypeText
                code={importLine}
                currentPkg={pkg.id}
                currentSymbol={symbol.name}
                onNavigateSymbol={onSelectSymbol}
              />
            </code>
            <button
              type="button"
              onClick={handleCopyImport}
              className="inline-flex shrink-0 items-center gap-1.5 rounded border border-white/12 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition-colors hover:border-cyan-400/50 hover:text-white"
            >
              {copiedImport ? (
                <Check aria-hidden="true" className="size-3 text-emerald-400" />
              ) : (
                <Copy aria-hidden="true" className="size-3" />
              )}
              <span aria-live="polite">
                {copiedImport ? (isEn ? 'Copied' : '已复制') : isEn ? 'Copy import' : '复制导入'}
              </span>
            </button>
          </div>
        </header>

        {/* 描述正文 */}
        {symbol.summary && (
          <section id="api-section-overview" className="scroll-mt-6 space-y-2">
            <p className="max-w-[74ch] whitespace-pre-line text-[14.5px] leading-[1.75] text-[var(--text-primary)]/90">
              <FormattedDocText
                text={isEn ? (symbol.summaryEn ?? symbol.summary) : symbol.summary}
                currentPkg={pkg.id}
                currentSymbol={symbol.name}
                onNavigateSymbol={onSelectSymbol}
              />
            </p>
          </section>
        )}

        {/* TypeScript 完整声明签名（支持交互式类型跳转） */}
        <section id="api-section-signature" className="scroll-mt-6 space-y-2.5">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
              {isEn ? 'Signature' : '类型签名'}
            </h2>
            <span className="text-[11.5px] text-[var(--text-muted)]">
              {isEn
                ? 'Click underlined types to jump to their definition'
                : '点击虚线下划线类型名可直接跳转至定义'}
            </span>
          </div>
          <ApiCodeBlock
            code={symbol.signature}
            label={`${symbol.name} — declaration`}
            locale={locale}
            currentPkg={pkg.id}
            currentSymbol={symbol.name}
            onNavigateSymbol={onSelectSymbol}
          />
        </section>

        {/* 顶层函数参数与返回值 */}
        {symbol.params && symbol.params.length > 0 && (
          <section id="api-section-params" className="scroll-mt-6 space-y-2.5">
            <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
              {isEn ? 'Parameters' : '参数说明'}
            </h2>
            <ParamsTable
              params={symbol.params}
              currentPkg={pkg.id}
              currentSymbol={symbol.name}
              locale={locale}
              onNavigateSymbol={onSelectSymbol}
            />
          </section>
        )}

        {symbol.returns && (
          <section id="api-section-returns" className="scroll-mt-6 space-y-2">
            <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
              {isEn ? 'Returns' : '返回值'}
            </h2>
            <div className="flex flex-wrap items-baseline gap-3 rounded-lg border border-[var(--border)] bg-[var(--bg-panel)]/75 px-4 py-3 text-[13.5px]">
              <code
                translate="no"
                className="rounded bg-[var(--bg-code)] px-2 py-0.5 font-mono text-[12.5px] text-slate-200"
              >
                <LinkedTypeText
                  code={symbol.returns.type}
                  currentPkg={pkg.id}
                  currentSymbol={symbol.name}
                  onNavigateSymbol={onSelectSymbol}
                />
              </code>
              {symbol.returns.description && (
                <span className="text-[var(--text-secondary)]">
                  {isEn
                    ? (symbol.returns.descriptionEn ?? symbol.returns.description)
                    : symbol.returns.description}
                </span>
              )}
            </div>
          </section>
        )}

        {/* 顶层代码示例 */}
        {symbol.examples && symbol.examples.length > 0 && (
          <section id="api-section-examples" className="scroll-mt-6 space-y-3">
            <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
              {isEn ? 'Examples' : '使用示例'}
            </h2>
            <div className="space-y-3">
              {(isEn ? (symbol.examplesEn ?? symbol.examples) : symbol.examples).map((ex, idx) => (
                <ApiCodeBlock
                  key={idx}
                  code={ex}
                  label={
                    symbol.examples!.length > 1
                      ? `${isEn ? 'Example' : '示例'} ${idx + 1}`
                      : isEn
                        ? 'Example'
                        : '代码示例'
                  }
                  locale={locale}
                  currentPkg={pkg.id}
                  currentSymbol={symbol.name}
                  showLineNumbers={ex.includes('\n')}
                  onNavigateSymbol={onSelectSymbol}
                />
              ))}
            </div>
          </section>
        )}

        {/* 公开成员规格列表 */}
        {allMembers.length > 0 && (
          <section id="api-section-members" className="scroll-mt-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-3">
              <div className="flex items-baseline gap-2.5">
                <h2 className="text-[16px] font-semibold text-[var(--text-primary)]">
                  {symbol.kind === 'interface' || symbol.kind === 'type'
                    ? isEn
                      ? 'Fields & Methods'
                      : '字段与方法'
                    : symbol.kind === 'enum'
                      ? isEn
                        ? 'Enum Members'
                        : '枚举成员'
                      : symbol.kind === 'namespace'
                        ? isEn
                          ? 'Module Exports'
                          : '模块导出'
                        : isEn
                          ? 'Public Members'
                          : '公开成员'}
                </h2>
                <span className="font-mono text-xs text-[var(--text-muted)] tabular-nums">
                  {filteredMembers.length} / {allMembers.length}
                </span>
              </div>

              {/* 超过 6 个成员时提供内置成员筛选栏，快速定位大型类如 MapFull / Globe3D 的方法 */}
              {allMembers.length > 6 && (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search
                      aria-hidden="true"
                      className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--text-muted)]"
                    />
                    <input
                      type="text"
                      value={memberFilter}
                      onChange={(e) => setMemberFilter(e.target.value)}
                      placeholder={isEn ? 'Filter members…' : '筛选成员名或描述…'}
                      aria-label={isEn ? 'Filter members' : '筛选成员'}
                      className="h-8 w-44 rounded-md border border-[var(--border)] bg-[var(--bg-elevated)] pr-2.5 pl-8 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:w-52"
                    />
                  </div>
                  {availableMemberKinds.length > 1 && (
                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setMemberKindFilter('all')}
                        className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                          memberKindFilter === 'all'
                            ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                            : 'border border-[var(--border)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {isEn ? 'All' : '全部'}
                      </button>
                      {availableMemberKinds.map(([mk, count]) => (
                        <button
                          key={mk}
                          type="button"
                          onClick={() => setMemberKindFilter(mk)}
                          className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                            memberKindFilter === mk
                              ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                              : 'border border-[var(--border)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {getMemberKindLabel(mk, locale)}{' '}
                          <span className="font-mono opacity-75">{count}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {filteredMembers.length === 0 ? (
              <div className="rounded-lg border border-dashed border-[var(--border)] px-5 py-8 text-center text-sm text-[var(--text-secondary)]">
                {isEn
                  ? 'No members match this filter. Clear the input to inspect all members.'
                  : '没有匹配的成员，请清空筛选关键词查看全部成员。'}
              </div>
            ) : (
              <div className="divide-y divide-[var(--border)] border-b border-[var(--border)]">
                {filteredMembers.map(({ member, index }) => {
                  const anchorId = memberAnchorId(member, index);
                  const isHighlighted = activeMember === member.name;
                  const memberStability = member.stability
                    ? getStabilityMeta(member.stability, locale)
                    : null;
                  const memberGithubUrl = member.sourceLine
                    ? `${GITHUB_REPO_URL}/blob/master/${symbol.sourcePath}#L${member.sourceLine}`
                    : undefined;

                  return (
                    <section
                      key={anchorId}
                      id={anchorId}
                      className={`scroll-mt-6 py-5 transition-colors ${
                        isHighlighted
                          ? 'border-l-2 border-l-[var(--accent)] bg-[var(--accent-soft)]/35 pl-4 -ml-4 pr-2 rounded-r-lg'
                          : ''
                      }`}
                    >
                      {/* 成员标题与操作行 */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3
                            translate="no"
                            className="font-mono text-[14.5px] font-semibold text-[var(--text-primary)]"
                          >
                            {member.name}
                            {member.optional ? '?' : ''}
                          </h3>
                          <span className="rounded border border-[var(--border)] bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)]">
                            {getMemberKindLabel(member.kind, locale)}
                          </span>
                          {member.isStatic && (
                            <span
                              translate="no"
                              className="rounded border border-[var(--border)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-muted)]"
                            >
                              static
                            </span>
                          )}
                          {member.isReadonly && member.kind !== 'getter' && (
                            <span
                              translate="no"
                              className="rounded border border-[var(--border)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-muted)]"
                            >
                              readonly
                            </span>
                          )}
                          {member.isAsync && (
                            <span
                              translate="no"
                              className="rounded border border-[var(--accent-2)]/30 bg-[var(--accent-2)]/10 px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--accent-2)]"
                            >
                              async
                            </span>
                          )}
                          {memberStability && (
                            <span
                              className={`rounded border px-1.5 py-0.5 text-[10.5px] font-medium ${memberStability.className}`}
                            >
                              {memberStability.label}
                            </span>
                          )}
                          {member.deprecated && (
                            <span className="rounded border border-[var(--error)]/35 bg-[var(--error)]/12 px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--error)]">
                              {isEn ? 'Deprecated' : '已废弃'}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleCopyMemberLink(member.name)}
                            title={isEn ? 'Copy permalink' : '复制成员直达链接'}
                            className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                          >
                            {copiedMember === member.name ? (
                              <Check aria-hidden="true" className="size-3 text-emerald-400" />
                            ) : (
                              <Hash aria-hidden="true" className="size-3" />
                            )}
                            <span className="sr-only">
                              {isEn ? `Copy link to ${member.name}` : `复制 ${member.name} 链接`}
                            </span>
                          </button>
                          {memberGithubUrl && (
                            <a
                              href={memberGithubUrl}
                              target="_blank"
                              rel="noreferrer"
                              translate="no"
                              title={isEn ? 'View line on GitHub' : '在 GitHub 查看对应行'}
                              className="inline-flex items-center gap-0.5 rounded px-1.5 py-1 font-mono text-[11px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                            >
                              <span>L{member.sourceLine}</span>
                              <ArrowUpRight aria-hidden="true" className="size-3" />
                            </a>
                          )}
                        </div>
                      </div>

                      {/* 成员签名条 */}
                      <div className="mt-2.5 overflow-x-auto rounded-md border border-white/8 bg-[var(--bg-code)] px-3.5 py-2.5 font-mono text-[12.5px] leading-relaxed text-slate-200">
                        <code translate="no" className="whitespace-pre-wrap break-words">
                          <LinkedTypeText
                            code={member.signature}
                            currentPkg={pkg.id}
                            currentSymbol={symbol.name}
                            onNavigateSymbol={onSelectSymbol}
                          />
                        </code>
                      </div>

                      {/* 成员描述 */}
                      {member.summary && (
                        <p className="mt-2.5 max-w-[74ch] whitespace-pre-line text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
                          <FormattedDocText
                            text={isEn ? (member.summaryEn ?? member.summary) : member.summary}
                            currentPkg={pkg.id}
                            currentSymbol={symbol.name}
                            onNavigateSymbol={onSelectSymbol}
                          />
                        </p>
                      )}

                      {member.deprecated && (
                        <p className="mt-2 text-xs text-[var(--error)]">
                          {isEn ? 'Deprecated: ' : '已废弃：'}
                          {isEn ? (member.deprecatedEn ?? member.deprecated) : member.deprecated}
                        </p>
                      )}

                      {/* 成员参数表 */}
                      {member.params && member.params.length > 0 && (
                        <div className="mt-3">
                          <ParamsTable
                            params={member.params}
                            currentPkg={pkg.id}
                            currentSymbol={symbol.name}
                            locale={locale}
                            onNavigateSymbol={onSelectSymbol}
                          />
                        </div>
                      )}

                      {/* 成员返回值 */}
                      {member.returns && member.returns.type !== 'void' && (
                        <div className="mt-2.5 flex flex-wrap items-baseline gap-2 text-[12.5px] text-[var(--text-secondary)]">
                          <span className="font-medium text-[var(--text-muted)]">
                            {isEn ? 'Returns:' : '返回：'}
                          </span>
                          <code
                            translate="no"
                            className="rounded bg-[var(--bg-code)] px-1.5 py-0.5 font-mono text-[12px] text-slate-200"
                          >
                            <LinkedTypeText
                              code={member.returns.type}
                              currentPkg={pkg.id}
                              currentSymbol={symbol.name}
                              onNavigateSymbol={onSelectSymbol}
                            />
                          </code>
                          {member.returns.description && (
                            <span>
                              {isEn
                                ? (member.returns.descriptionEn ?? member.returns.description)
                                : member.returns.description}
                            </span>
                          )}
                        </div>
                      )}

                      {/* 成员示例 */}
                      {member.examples && member.examples.length > 0 && (
                        <div className="mt-3 space-y-2">
                          {(isEn ? (member.examplesEn ?? member.examples) : member.examples).map(
                            (ex, exIdx) => (
                              <ApiCodeBlock
                                key={exIdx}
                                code={ex}
                                label={isEn ? 'Example' : '示例'}
                                locale={locale}
                                currentPkg={pkg.id}
                                currentSymbol={symbol.name}
                                onNavigateSymbol={onSelectSymbol}
                              />
                            ),
                          )}
                        </div>
                      )}
                    </section>
                  );
                })}
              </div>
            )}
          </section>
        )}
      </article>

      {/* 右侧大纲目录（xl 及以上视口常驻） */}
      <aside
        aria-label={isEn ? 'Symbol outline' : '本页目录'}
        className="hidden xl:block"
      >
        <div className="sticky top-6 max-h-[calc(100vh-9rem)] overflow-y-auto border-l border-[var(--border)] pl-4 text-xs">
          <div className="mb-2.5 font-semibold text-[var(--text-primary)]">
            {isEn ? 'Outline' : '本页目录'}
          </div>
          <ul className="space-y-1.5 text-[var(--text-secondary)]">
            <li>
              <a
                href="#api-section-signature"
                onClick={(ev) => {
                  ev.preventDefault();
                  scrollAnchorInsideContainer(scrollContainerRef?.current, 'api-section-signature');
                }}
                className="block truncate py-0.5 transition-colors hover:text-[var(--accent)]"
              >
                {isEn ? 'Signature' : '类型签名'}
              </a>
            </li>
            {symbol.params && symbol.params.length > 0 && (
              <li>
                <a
                  href="#api-section-params"
                  onClick={(ev) => {
                    ev.preventDefault();
                    scrollAnchorInsideContainer(scrollContainerRef?.current, 'api-section-params');
                  }}
                  className="block truncate py-0.5 transition-colors hover:text-[var(--accent)]"
                >
                  {isEn ? 'Parameters' : '参数说明'}
                </a>
              </li>
            )}
            {symbol.examples && symbol.examples.length > 0 && (
              <li>
                <a
                  href="#api-section-examples"
                  onClick={(ev) => {
                    ev.preventDefault();
                    scrollAnchorInsideContainer(scrollContainerRef?.current, 'api-section-examples');
                  }}
                  className="block truncate py-0.5 transition-colors hover:text-[var(--accent)]"
                >
                  {isEn ? 'Examples' : '使用示例'}
                </a>
              </li>
            )}
            {allMembers.length > 0 && (
              <li className="pt-2">
                <div className="mb-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                  {isEn ? `Members (${filteredMembers.length})` : `成员 (${filteredMembers.length})`}
                </div>
                <ul className="space-y-1">
                  {filteredMembers.slice(0, 60).map(({ member, index }) => {
                    const anchorId = memberAnchorId(member, index);
                    return (
                      <li key={anchorId}>
                        <a
                          href={`#${anchorId}`}
                          onClick={(ev) => {
                            ev.preventDefault();
                            scrollAnchorInsideContainer(scrollContainerRef?.current, anchorId, 28);
                          }}
                          translate="no"
                          className={`block truncate py-0.5 font-mono text-[11.5px] transition-colors hover:text-[var(--accent)] ${
                            activeMember === member.name
                              ? 'font-semibold text-[var(--accent)]'
                              : 'text-[var(--text-secondary)]'
                          }`}
                        >
                          {member.name}
                        </a>
                      </li>
                    );
                  })}
                  {filteredMembers.length > 60 && (
                    <li className="pt-1 text-[11px] text-[var(--text-muted)]">
                      {isEn
                        ? `+${filteredMembers.length - 60} more (use filter)`
                        : `其余 ${filteredMembers.length - 60} 项请使用筛选`}
                    </li>
                  )}
                </ul>
              </li>
            )}
          </ul>
        </div>
      </aside>
    </div>
  );
}
