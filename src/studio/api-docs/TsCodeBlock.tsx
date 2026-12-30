/**
 * @file 面向 API 文档的零依赖 TypeScript 签名高亮与类型交叉引用渲染组件。
 * 支持自动识别源码中属于 GIS-Forge 公共 API 的类型名，渲染为可点击站内跳转链接。
 */

import { useState, type ReactElement } from 'react';
import { Check, Copy } from 'lucide-react';
import { resolveTypeLink } from './catalog.ts';
import type { StudioLocale } from '../types.ts';

/** TypeScript 词法切分正则（注释、字符串、关键字、内置类型、标识符、数字）。 */
const TS_LEX_RE =
  /(\/\/[^\n]*|'[^']*'|"[^"]*"|`[^`]*`|\b(?:export|import|from|class|interface|type|enum|function|async|const|let|readonly|extends|implements|static|get|set|abstract|new|return|await|as|constructor|void|boolean|number|string|unknown|never|null|undefined|this|true|false)\b|\b(?:Promise|Float32Array|Float64Array|Uint32Array|Uint16Array|Uint8Array|Record|Readonly|ReadonlyArray|Partial|Required|Map|Set|HTMLElement|HTMLCanvasElement|GPUDevice|GPUBuffer|GPUTexture|GPURenderPassEncoder|GPUBufferUsageFlags|ArrayLike|Date|Error|AbortSignal)\b|\b[A-Z][A-Za-z0-9_]*\b|\b\d+(?:[._]\d+)*\b)/g;

const TS_KEYWORDS = new Set([
  'export',
  'import',
  'from',
  'class',
  'interface',
  'type',
  'enum',
  'function',
  'async',
  'const',
  'let',
  'readonly',
  'extends',
  'implements',
  'static',
  'get',
  'set',
  'abstract',
  'new',
  'return',
  'await',
  'as',
  'constructor',
]);

const TS_PRIMITIVES = new Set([
  'void',
  'boolean',
  'number',
  'string',
  'unknown',
  'never',
  'null',
  'undefined',
  'this',
  'true',
  'false',
]);

const TS_BUILTINS = new Set([
  'Promise',
  'Float32Array',
  'Float64Array',
  'Uint32Array',
  'Uint16Array',
  'Uint8Array',
  'Record',
  'Readonly',
  'ReadonlyArray',
  'Partial',
  'Required',
  'Map',
  'Set',
  'HTMLElement',
  'HTMLCanvasElement',
  'GPUDevice',
  'GPUBuffer',
  'GPUTexture',
  'GPURenderPassEncoder',
  'GPUBufferUsageFlags',
  'ArrayLike',
  'Date',
  'Error',
  'AbortSignal',
]);

/** 内联类型表达式渲染属性。 */
export interface LinkedTypeTextProps {
  /** TypeScript 类型或签名源码片段。 */
  readonly code: string;
  /** 当前所在包 ID（用于优先解析同包类型）。 */
  readonly currentPkg: string;
  /** 当前正在查看的符号名（避免自身指向自身形成无效点击）。 */
  readonly currentSymbol?: string;
  /** 点击交叉引用符号时的跳转回调。 */
  readonly onNavigateSymbol?: (pkg: string, symbol: string) => void;
}

/**
 * 将单行或内联 TypeScript 类型/签名渲染为带语法着色的代码片段，并将已知的
 * GIS-Forge 公共类型名称转为可点击跳转按钮。
 *
 * @param props - 类型代码与导航上下文
 * @returns 着色后的内联节点
 * @example <LinkedTypeText code="Promise<Feature[]>" currentPkg="preset-full" onNavigateSymbol={...} />
 * @stability internal
 */
export function LinkedTypeText({
  code,
  currentPkg,
  currentSymbol,
  onNavigateSymbol,
}: LinkedTypeTextProps): ReactElement {
  const parts = code.split(TS_LEX_RE);

  return (
    <>
      {parts.map((part, idx) => {
        if (!part) return null;
        if (part.startsWith('//')) {
          return (
            <span key={idx} className="text-slate-500 italic">
              {part}
            </span>
          );
        }
        if (part.startsWith("'") || part.startsWith('"') || part.startsWith('`')) {
          return (
            <span key={idx} className="text-emerald-300">
              {part}
            </span>
          );
        }
        if (TS_KEYWORDS.has(part)) {
          return (
            <span key={idx} className="font-medium text-indigo-400">
              {part}
            </span>
          );
        }
        if (TS_PRIMITIVES.has(part)) {
          return (
            <span key={idx} className="text-sky-300">
              {part}
            </span>
          );
        }
        if (TS_BUILTINS.has(part)) {
          return (
            <span key={idx} className="text-teal-300">
              {part}
            </span>
          );
        }
        if (/^\d/.test(part)) {
          return (
            <span key={idx} className="text-amber-300">
              {part}
            </span>
          );
        }
        if (/^[A-Z][A-Za-z0-9_]*$/.test(part)) {
          const target = onNavigateSymbol ? resolveTypeLink(part, currentPkg) : undefined;
          if (target && !(target.pkg === currentPkg && target.name === currentSymbol)) {
            return (
              <button
                key={idx}
                type="button"
                onClick={() => onNavigateSymbol?.(target.pkg, target.name)}
                title={`@gis-forge/${target.pkg} · ${target.name}`}
                className="inline cursor-pointer rounded-xs text-cyan-300 underline decoration-cyan-400/45 decoration-dotted underline-offset-3 transition-colors hover:bg-cyan-400/15 hover:text-cyan-200 hover:decoration-solid focus-visible:outline-2 focus-visible:outline-cyan-400"
              >
                {part}
              </button>
            );
          }
          return (
            <span key={idx} className="text-cyan-200">
              {part}
            </span>
          );
        }
        return <span key={idx}>{part}</span>;
      })}
    </>
  );
}

/** 带一键复制的多行 TypeScript 代码块属性。 */
export interface ApiCodeBlockProps {
  /** TypeScript 源码文本。 */
  readonly code: string;
  /** 可选顶部文件名或说明标签。 */
  readonly label?: string;
  /** 当前语言（控制复制按钮提示）。 */
  readonly locale: StudioLocale;
  /** 当前所在包 ID（启用类型交叉引用链接）。 */
  readonly currentPkg: string;
  /** 当前符号名。 */
  readonly currentSymbol?: string;
  /** 是否显示行号。 */
  readonly showLineNumbers?: boolean;
  /** 点击交叉引用符号时的跳转回调。 */
  readonly onNavigateSymbol?: (pkg: string, symbol: string) => void;
}

/**
 * 渲染暗色高对比 TypeScript 声明或示例代码块，内置剪贴板复制反馈与类型交叉跳转。
 *
 * @param props - 代码文本、标签、语言与交互回调
 * @returns 带头部工具条的语法高亮代码块
 * @example <ApiCodeBlock code="const map = new MapFull(...);" locale="zh" currentPkg="preset-full" />
 * @stability internal
 */
export function ApiCodeBlock({
  code,
  label,
  locale,
  currentPkg,
  currentSymbol,
  showLineNumbers = false,
  onNavigateSymbol,
}: ApiCodeBlockProps): ReactElement {
  const [copied, setCopied] = useState(false);
  const lines = code.split('\n');
  const isEn = locale === 'en';

  const handleCopy = (): void => {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return;
    void navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <div className="overflow-hidden rounded-lg border border-white/10 bg-[var(--bg-code)] text-slate-100">
      <div className="flex items-center justify-between gap-2 border-b border-white/8 bg-[#090f1d] px-3.5 py-2">
        <span translate="no" className="truncate font-mono text-[11.5px] text-slate-400">
          {label ?? 'TypeScript'}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-white/12 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition-colors hover:border-cyan-400/50 hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-400"
        >
          {copied ? (
            <Check aria-hidden="true" className="size-3 text-emerald-400" />
          ) : (
            <Copy aria-hidden="true" className="size-3" />
          )}
          <span aria-live="polite">
            {copied ? (isEn ? 'Copied' : '已复制') : isEn ? 'Copy' : '复制'}
          </span>
        </button>
      </div>
      <pre
        translate="no"
        className="overflow-x-auto px-4 py-3.5 font-mono text-[12.5px] leading-[1.7] text-slate-200"
      >
        <code>
          {lines.map((line, idx) => (
            <div key={idx} className="flex gap-3.5">
              {showLineNumbers && (
                <span
                  aria-hidden="true"
                  className="w-5 shrink-0 select-none text-right text-[11px] text-slate-600 tabular-nums"
                >
                  {idx + 1}
                </span>
              )}
              <span className="min-w-0 whitespace-pre">
                <LinkedTypeText
                  code={line}
                  currentPkg={currentPkg}
                  currentSymbol={currentSymbol}
                  onNavigateSymbol={onNavigateSymbol}
                />
              </span>
            </div>
          ))}
        </code>
      </pre>
    </div>
  );
}
