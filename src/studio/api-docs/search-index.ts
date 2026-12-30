/**
 * @file 面向 `⌘K` 全局命令面板的轻量 API 符号检索模块。
 * 与全量 `api-catalog.generated.json` 彻底隔离，并通过按需动态 `import()` 延迟加载压缩索引，
 * 确保首页门户与在线工作台的首屏初始 JS 体积零增长。
 */

import type { ApiSearchIndexEntry } from './types.ts';

/** 轻量 API 索引命中结果。 */
export interface LightweightApiHit {
  /** 索引条目。 */
  readonly entry: ApiSearchIndexEntry;
  /** 若由成员名命中，记录命中的方法/属性名以便直达锚点。 */
  readonly matchedMember?: string;
}

let cachedIndexPromise: Promise<readonly ApiSearchIndexEntry[]> | null = null;

/**
 * 懒加载并缓存全仓库 API 轻量检索索引（仅首次打开命令面板时加载独立 chunk）。
 *
 * @returns 全量轻量索引数组 Promise
 * @example const index = await loadApiSearchIndex();
 * @stability internal
 */
export function loadApiSearchIndex(): Promise<readonly ApiSearchIndexEntry[]> {
  if (!cachedIndexPromise) {
    cachedIndexPromise = import('./api-search-index.generated.json').then(
      (mod) => mod.default as unknown as readonly ApiSearchIndexEntry[],
    );
  }
  return cachedIndexPromise;
}

/**
 * 在轻量 API 索引中执行相关性排序检索，支持符号名、`Class.method`、包名与摘要匹配。
 *
 * @param entries - 轻量 API 索引数组
 * @param query - 用户输入检索词
 * @param limit - 最大返回数量，默认 8
 * @returns 去重并按相关性降序排列的命中列表
 * @example searchLightweightApiIndex(entries, 'BufferOps', 6)
 * @stability internal
 */
export function searchLightweightApiIndex(
  entries: readonly ApiSearchIndexEntry[],
  query: string,
  limit = 8,
): LightweightApiHit[] {
  const raw = query.trim().toLowerCase();
  if (!raw) {
    return [];
  }
  const tokens = raw
    .split(/[\s./:]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  if (tokens.length === 0) {
    return [];
  }

  const scored: Array<{ entry: ApiSearchIndexEntry; matchedMember?: string; score: number }> = [];

  for (const entry of entries) {
    const nameLower = entry.name.toLowerCase();
    const pkgLower = entry.pkgName.toLowerCase();
    const sumLower = entry.summary.toLowerCase();
    const sumEnLower = entry.summaryEn ? entry.summaryEn.toLowerCase() : '';

    let score = 0;
    let matchedMember: string | undefined;

    if (nameLower === raw) {
      score += 220;
    } else if (nameLower.startsWith(raw)) {
      score += 130;
    } else if (nameLower.includes(raw)) {
      score += 80;
    }

    let ok = true;
    for (const token of tokens) {
      if (nameLower.includes(token)) {
        score += 40;
      } else if (entry.memberNames?.some((m) => m.toLowerCase().includes(token))) {
        const hit = entry.memberNames.find((m) => m.toLowerCase().includes(token));
        matchedMember = matchedMember ?? hit;
        score += hit && hit.toLowerCase() === token ? 105 : 50;
      } else if (pkgLower.includes(token)) {
        score += 20;
      } else if (sumLower.includes(token) || sumEnLower.includes(token)) {
        score += 14;
      } else {
        ok = false;
        break;
      }
    }

    if (!ok) {
      continue;
    }
    if (entry.pkg === 'preset-full') {
      score += 8;
    }
    scored.push({ entry, matchedMember, score });
  }

  scored.sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name));

  // 对同名再导出符号去重，优先保留高优先级入口包
  const seenName = new Set<string>();
  const deduped: LightweightApiHit[] = [];
  for (const item of scored) {
    const key = `${item.entry.name}:${item.matchedMember ?? ''}`;
    if (seenName.has(key)) continue;
    seenName.add(key);
    deduped.push({ entry: item.entry, matchedMember: item.matchedMember });
    if (deduped.length >= limit) break;
  }
  return deduped;
}
