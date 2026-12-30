/**
 * @file API 文档目录加载器、O(1) 符号索引、跨包类型引用解析器与毫秒级全文检索引擎。
 * 该模块被 `ApiDocsPage` 懒加载消费，不会进入首页门户与在线工作台的初始包体积。
 */

import catalogRaw from './api-catalog.generated.json';
import type {
  ApiCatalog,
  ApiGroupId,
  ApiLayerId,
  ApiMemberDoc,
  ApiPackageDoc,
  ApiStability,
  ApiSymbolDoc,
  ApiSymbolKind,
} from './types.ts';

/** 全量静态类型化 API 目录单实例。 */
export const API_CATALOG: ApiCatalog = catalogRaw as unknown as ApiCatalog;

/** 架构分层分组展示元数据（中英文标题与推荐顺序）。 */
export interface ApiGroupMeta {
  /** 分组 ID。 */
  readonly id: ApiGroupId;
  /** 中文标题。 */
  readonly titleZh: string;
  /** 英文标题。 */
  readonly titleEn: string;
  /** 包含的细粒度层标识。 */
  readonly layers: readonly ApiLayerId[];
}

/** 固定自顶向下的分组顺序（L6 业务预设 → L0 核心内核）。 */
export const API_GROUPS: readonly ApiGroupMeta[] = [
  { id: 'L6', titleZh: 'L6 预设入口', titleEn: 'L6 Presets', layers: ['L6'] },
  {
    id: 'L5',
    titleZh: 'L5 扩展、交互、后处理与数据源',
    titleEn: 'L5 Extensions, Post-Process & Sources',
    layers: ['L5'],
  },
  { id: 'L4', titleZh: 'L4 场景、地球与图层', titleEn: 'L4 Scene, Globe & Layers', layers: ['L4'] },
  { id: 'L3', titleZh: 'L3 调度、相机与变形', titleEn: 'L3 Runtime, Cameras & Morph', layers: ['L3'] },
  { id: 'L1-L2', titleZh: 'L1–L2 WebGPU 资源与管线', titleEn: 'L1–L2 WebGPU & Pipeline', layers: ['L1', 'L2'] },
  { id: 'L0', titleZh: 'L0 核心内核与空间分析', titleEn: 'L0 Core, Analysis & Compat', layers: ['L0'] },
];

/** 符号类型引用跳转目标。 */
export interface SymbolRefTarget {
  /** 目标所属包 ID。 */
  readonly pkg: string;
  /** 目标符号名称。 */
  readonly name: string;
  /** 目标符号分类。 */
  readonly kind: ApiSymbolKind;
}

/** 全文检索命中结果条目。 */
export interface ApiSearchHit {
  /** 命中符号所属包 ID。 */
  readonly pkg: string;
  /** 命中符号所属包全名（`@gis-forge/...`）。 */
  readonly pkgName: string;
  /** 命中符号完整文档对象。 */
  readonly symbol: ApiSymbolDoc;
  /** 若通过成员名命中，返回首个匹配成员。 */
  readonly matchedMember?: ApiMemberDoc;
  /** 相关性得分（越大越靠前）。 */
  readonly score: number;
}

/** 过滤条件集合。 */
export interface ApiSearchFilters {
  /** 关键词查询（空字符串表示不按词过滤）。 */
  readonly query: string;
  /** 按分组筛选（`'all'` 表示全部）。 */
  readonly group: ApiGroupId | 'all';
  /** 按符号类型筛选（`'all'` 表示全部）。 */
  readonly kind: ApiSymbolKind | 'all';
  /** 按稳定性筛选（`'all'` 表示全部）。 */
  readonly stability: ApiStability | 'all';
}

// --- 一次性构建 O(1) 哈希索引（只在 ApiDocsPage 懒加载 chunk 首次求值时执行一次） ---

const PACKAGE_BY_ID = new Map<string, ApiPackageDoc>();
const SYMBOL_BY_KEY = new Map<string, ApiSymbolDoc>();
const SYMBOL_TARGETS_BY_NAME = new Map<string, SymbolRefTarget[]>();

for (const pkg of API_CATALOG.packages) {
  PACKAGE_BY_ID.set(pkg.id, pkg);
  for (const sym of pkg.symbols) {
    SYMBOL_BY_KEY.set(`${pkg.id}:${sym.name}`, sym);
    const list = SYMBOL_TARGETS_BY_NAME.get(sym.name) ?? [];
    list.push({ pkg: pkg.id, name: sym.name, kind: sym.kind });
    SYMBOL_TARGETS_BY_NAME.set(sym.name, list);
  }
}

/**
 * 按目录 ID 查找包文档。
 *
 * @param pkgId - 包 ID（例如 `'preset-full'`）
 * @returns 包文档对象，未找到返回 undefined
 * @example getPackageById('preset-full')
 * @stability internal
 */
export function getPackageById(pkgId: string): ApiPackageDoc | undefined {
  return PACKAGE_BY_ID.get(pkgId);
}

/**
 * 按包 ID 与符号名精确查找公共符号文档。
 *
 * @param pkgId - 包 ID
 * @param symbolName - 导出符号名称
 * @returns 符号文档对象，未找到返回 undefined
 * @example getSymbolDoc('preset-full', 'MapFull')
 * @stability internal
 */
export function getSymbolDoc(pkgId: string, symbolName: string): ApiSymbolDoc | undefined {
  return SYMBOL_BY_KEY.get(`${pkgId}:${symbolName}`);
}

/**
 * 将 TypeScript 类型名称解析为站内可点击的 API 文档目标。
 * 优先级：当前包原生定义 > 当前包导出 > `@gis-forge/core` 共享类型 > 全局首个原生定义。
 *
 * @param typeName - 标识符名称（例如 `'MapFullOptions'`、`'CameraState'`）
 * @param currentPkgId - 当前浏览的包 ID
 * @returns 跳转目标，非仓库公开符号返回 undefined
 * @example resolveTypeLink('MapFullOptions', 'preset-full')
 * @stability internal
 */
export function resolveTypeLink(
  typeName: string,
  currentPkgId: string,
): SymbolRefTarget | undefined {
  const candidates = SYMBOL_TARGETS_BY_NAME.get(typeName);
  if (!candidates || candidates.length === 0) {
    return undefined;
  }
  const samePkg = candidates.find((c) => c.pkg === currentPkgId);
  if (samePkg) {
    return samePkg;
  }
  const coreDef = candidates.find((c) => c.pkg === 'core');
  if (coreDef) {
    return coreDef;
  }
  // 优先选择非再导出的真实归属包
  const canonical = candidates.find((c) => !SYMBOL_BY_KEY.get(`${c.pkg}:${c.name}`)?.reexportedFrom);
  return canonical ?? candidates[0];
}

/**
 * 计算单条符号与检索关键词的相关性得分，支持同时按符号名、成员名、包名与 JSDoc 描述匹配。
 *
 * @param pkg - 所属包
 * @param sym - 符号文档
 * @param tokens - 小写分词数组
 * @param rawQuery - 原始小写查询串
 * @returns 命中结果（未命中返回 null）
 */
function scoreSymbolMatch(
  pkg: ApiPackageDoc,
  sym: ApiSymbolDoc,
  tokens: readonly string[],
  rawQuery: string,
): ApiSearchHit | null {
  const nameLower = sym.name.toLowerCase();
  const pkgLower = pkg.name.toLowerCase();
  const summaryLower = sym.summary.toLowerCase();
  const summaryEnLower = sym.summaryEn ? sym.summaryEn.toLowerCase() : '';
  const sigLower = sym.signature.toLowerCase();

  let score = 0;
  let matchedMember: ApiMemberDoc | undefined;

  // 整词精确匹配与前缀匹配拥有最高权重，确保输入 `MapFull` 或 `BufferOps` 永远排第一
  if (nameLower === rawQuery) {
    score += 240;
  } else if (nameLower.startsWith(rawQuery)) {
    score += 140;
  } else if (nameLower.includes(rawQuery)) {
    score += 90;
  }

  // 支持 `Class.method` 形式的点号查询（如 `MapFull.setMode`、`vec3.add`）
  if (rawQuery.includes('.')) {
    const [clsPart, memberPart] = rawQuery.split('.', 2);
    if (clsPart && memberPart && nameLower.includes(clsPart) && sym.members) {
      const m = sym.members.find((item) => item.name.toLowerCase().includes(memberPart));
      if (m) {
        score += 260;
        matchedMember = m;
      }
    }
  }

  // 逐词验证：全部 token 必须在符号名、包名、签名、描述或成员中命中
  for (const token of tokens) {
    if (nameLower.includes(token)) {
      score += 45;
      continue;
    }
    const memberHit = sym.members?.find(
      (m) =>
        m.name.toLowerCase().includes(token) ||
        (m.summary ? m.summary.toLowerCase().includes(token) : false) ||
        (m.summaryEn ? m.summaryEn.toLowerCase().includes(token) : false),
    );
    if (memberHit) {
      score += memberHit.name.toLowerCase() === token ? 110 : 55;
      if (!matchedMember) {
        matchedMember = memberHit;
      }
      continue;
    }
    if (pkgLower.includes(token)) {
      score += 24;
      continue;
    }
    if (summaryLower.includes(token) || summaryEnLower.includes(token) || sigLower.includes(token)) {
      score += 18;
      continue;
    }
    // 任一 token 完全未命中则淘汰
    return null;
  }

  // 原生包定义略高于再导出，避免同名符号重复霸屏时混淆源包
  if (!sym.reexportedFrom) {
    score += 12;
  }
  // 业务层 L6 核心类在平分时略微靠前
  if (pkg.id === 'preset-full') {
    score += 6;
  }

  return {
    pkg: pkg.id,
    pkgName: pkg.name,
    symbol: sym,
    ...(matchedMember ? { matchedMember } : {}),
    score,
  };
}

/**
 * 在全量 API 目录中执行多维度过滤与相关性排序检索。
 *
 * @param filters - 检索关键词与分组/类型/稳定性过滤条件
 * @param limit - 最大返回条数，默认 80
 * @returns 按相关性降序排列的命中列表
 * @example searchApiCatalog({ query: 'setMode', group: 'all', kind: 'all', stability: 'all' })
 * @stability internal
 */
export function searchApiCatalog(
  filters: ApiSearchFilters,
  limit = 80,
): ApiSearchHit[] {
  const rawQuery = filters.query.trim().toLowerCase();
  const tokens = rawQuery
    .split(/[\s./:]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);

  const hits: ApiSearchHit[] = [];

  for (const pkg of API_CATALOG.packages) {
    if (filters.group !== 'all' && pkg.group !== filters.group) {
      continue;
    }
    for (const sym of pkg.symbols) {
      if (filters.kind !== 'all' && sym.kind !== filters.kind) {
        continue;
      }
      if (filters.stability !== 'all' && sym.stability !== filters.stability) {
        continue;
      }

      if (tokens.length === 0) {
        hits.push({
          pkg: pkg.id,
          pkgName: pkg.name,
          symbol: sym,
          score: sym.reexportedFrom ? 1 : 10,
        });
        continue;
      }

      const hit = scoreSymbolMatch(pkg, sym, tokens, rawQuery);
      if (hit) {
        hits.push(hit);
      }
    }
  }

  hits.sort((a, b) => {
    const sDiff = b.score - a.score;
    if (sDiff !== 0) return sDiff;
    return a.symbol.name.localeCompare(b.symbol.name);
  });

  return hits.slice(0, limit);
}
