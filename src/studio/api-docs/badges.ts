/**
 * @file API 符号类型、成员类型与稳定性等级的语义样式与双语标签表。
 * 统一用于侧边栏符号树、搜索结果、包目录表与符号详情页，确保全站视觉语汇一致。
 */

import type { StudioLocale } from '../types.ts';
import type { ApiMemberKind, ApiStability, ApiSymbolKind } from './types.ts';

/** 符号类型展示元数据。 */
export interface KindBadgeMeta {
  /** 单字符紧凑字形（用于侧边栏高密度扫描）。 */
  readonly glyph: string;
  /** 中文名称。 */
  readonly labelZh: string;
  /** 英文名称。 */
  readonly labelEn: string;
  /** 复数分组标题（中文）。 */
  readonly groupZh: string;
  /** 复数分组标题（英文）。 */
  readonly groupEn: string;
  /** 徽章前景色与边框/背景 Tailwind 类。 */
  readonly badgeClass: string;
  /** 侧边栏紧凑字形着色类。 */
  readonly glyphClass: string;
}

/** 7 类公共符号的语义样式与文案映射（全部使用 CSS 主题变量，自动适配深/浅双主题）。 */
export const SYMBOL_KIND_META: Record<ApiSymbolKind, KindBadgeMeta> = {
  class: {
    glyph: 'C',
    labelZh: '类',
    labelEn: 'Class',
    groupZh: '类（Classes）',
    groupEn: 'Classes',
    badgeClass: 'border-[var(--accent)]/35 bg-[var(--accent-soft)] text-[var(--accent)]',
    glyphClass: 'text-[var(--accent)]',
  },
  function: {
    glyph: 'ƒ',
    labelZh: '函数',
    labelEn: 'Function',
    groupZh: '函数（Functions）',
    groupEn: 'Functions',
    badgeClass: 'border-[var(--success)]/35 bg-[var(--success)]/12 text-[var(--success)]',
    glyphClass: 'text-[var(--success)]',
  },
  namespace: {
    glyph: 'N',
    labelZh: '命名空间',
    labelEn: 'Namespace',
    groupZh: '命名空间（Namespaces）',
    groupEn: 'Namespaces',
    badgeClass: 'border-[var(--amber)]/35 bg-[var(--amber)]/12 text-[var(--amber)]',
    glyphClass: 'text-[var(--amber)]',
  },
  const: {
    glyph: 'K',
    labelZh: '常量 / 工具集',
    labelEn: 'Const',
    groupZh: '常量与工具集（Constants）',
    groupEn: 'Constants & Utilities',
    badgeClass: 'border-[var(--amber)]/30 bg-[var(--amber)]/10 text-[var(--amber)]',
    glyphClass: 'text-[var(--amber)]',
  },
  interface: {
    glyph: 'I',
    labelZh: '接口',
    labelEn: 'Interface',
    groupZh: '接口（Interfaces）',
    groupEn: 'Interfaces',
    badgeClass: 'border-[var(--accent-2)]/35 bg-[var(--accent-2)]/12 text-[var(--accent-2)]',
    glyphClass: 'text-[var(--accent-2)]',
  },
  type: {
    glyph: 'T',
    labelZh: '类型',
    labelEn: 'Type',
    groupZh: '类型别名（Types）',
    groupEn: 'Type Aliases',
    badgeClass: 'border-[var(--accent-2)]/30 bg-[var(--accent-2)]/10 text-[var(--accent-2)]',
    glyphClass: 'text-[var(--accent-2)]',
  },
  enum: {
    glyph: 'E',
    labelZh: '枚举',
    labelEn: 'Enum',
    groupZh: '枚举（Enums）',
    groupEn: 'Enums',
    badgeClass: 'border-[var(--error)]/35 bg-[var(--error)]/12 text-[var(--error)]',
    glyphClass: 'text-[var(--error)]',
  },
};

/** 符号类型固定排序数组（与生成器排序保持一致）。 */
export const SYMBOL_KIND_ORDER: readonly ApiSymbolKind[] = [
  'class',
  'function',
  'namespace',
  'const',
  'interface',
  'type',
  'enum',
];

/**
 * 获取成员类型的双语标签文本。
 *
 * @param kind - 成员分类
 * @param locale - 当前语言
 * @returns 可读标签
 * @example getMemberKindLabel('method', 'zh')
 * @stability internal
 */
export function getMemberKindLabel(kind: ApiMemberKind, locale: StudioLocale): string {
  const isEn = locale === 'en';
  switch (kind) {
    case 'constructor':
      return isEn ? 'Constructor' : '构造函数';
    case 'method':
      return isEn ? 'Method' : '方法';
    case 'property':
      return isEn ? 'Property' : '属性';
    case 'getter':
      return isEn ? 'Getter' : '只读属性';
    case 'setter':
      return isEn ? 'Setter' : '写入属性';
    case 'enum-member':
      return isEn ? 'Enum value' : '枚举值';
    case 'function':
      return isEn ? 'Function' : '函数';
    case 'const':
      return isEn ? 'Constant' : '常量';
    case 'type':
      return isEn ? 'Type' : '类型';
  }
}

/**
 * 获取稳定性标注的双语文案与样式。
 *
 * @param stability - 稳定性值
 * @param locale - 当前语言
 * @returns 文案与 Tailwind 样式类
 * @example getStabilityMeta('stable', 'zh')
 * @stability internal
 */
export function getStabilityMeta(
  stability: ApiStability,
  locale: StudioLocale,
): { readonly label: string; readonly className: string } | null {
  const isEn = locale === 'en';
  if (stability === 'stable') {
    return {
      label: isEn ? 'Stable' : '稳定 API',
      className: 'border-[var(--success)]/35 bg-[var(--success)]/12 text-[var(--success)]',
    };
  }
  if (stability === 'experimental') {
    return {
      label: isEn ? 'Experimental' : '实验性',
      className: 'border-[var(--amber)]/35 bg-[var(--amber)]/12 text-[var(--amber)]',
    };
  }
  if (stability === 'internal') {
    return {
      label: isEn ? 'Internal' : '内部',
      className: 'border-[var(--border-active)] bg-[var(--bg-elevated)] text-[var(--text-muted)]',
    };
  }
  return null;
}
