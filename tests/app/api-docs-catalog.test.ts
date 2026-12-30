/**
 * @file 生成 API 文档目录与轻量检索索引的完整性回归测试。
 * 验证全部 49 个子包均已覆盖，核心公共 API 符号、成员、签名、源码定位与 Markdown 输出均真实有效。
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import catalogRaw from '../../src/studio/api-docs/api-catalog.generated.json';
import searchIndexRaw from '../../src/studio/api-docs/api-search-index.generated.json';
import { resolveTypeLink, searchApiCatalog } from '../../src/studio/api-docs/catalog.ts';
import { searchLightweightApiIndex } from '../../src/studio/api-docs/search-index.ts';
import type { ApiCatalog, ApiSearchIndexEntry } from '../../src/studio/api-docs/types.ts';

const catalog = catalogRaw as unknown as ApiCatalog;
const searchIndex = searchIndexRaw as unknown as readonly ApiSearchIndexEntry[];
const PROJECT_ROOT = process.cwd();

describe('generated API documentation catalog', () => {
  it('covers every package under src/packages/ that exposes src/index.ts', () => {
    const packagesRoot = join(PROJECT_ROOT, 'src', 'packages');
    const diskPackages = readdirSync(packagesRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(packagesRoot, d.name, 'src', 'index.ts')))
      .map((d) => d.name)
      .sort();

    const catalogPackages = catalog.packages.map((p) => p.id).sort();
    expect(catalogPackages).toEqual(diskPackages);
    expect(catalog.packageCount).toBe(diskPackages.length);
    expect(catalog.symbolCount).toBeGreaterThan(800);
    expect(catalog.memberCount).toBeGreaterThan(3000);
  });

  it('orders preset-full first and puts native symbols ahead of re-exports', () => {
    expect(catalog.packages[0]?.id).toBe('preset-full');
    const presetFull = catalog.packages[0]!;
    expect(presetFull.symbols[0]?.name).toBe('MapFull');
    expect(presetFull.symbols[0]?.kind).toBe('class');
    expect(presetFull.symbols[0]?.members?.some((m) => m.name === 'setMode')).toBe(true);
  });

  it('extracts real classes, object namespaces, math namespaces, interfaces, and GPU L1/L2 splits', () => {
    const byPkg = new Map(catalog.packages.map((p) => [p.id, p]));

    const globe3d = byPkg.get('preset-3d')?.symbols.find((s) => s.name === 'Globe3D');
    expect(globe3d?.kind).toBe('class');
    expect(globe3d?.members?.some((m) => m.name === 'addImageryLayer')).toBe(true);
    // Ensure inline JSDoc comments inside type literals are stripped from signatures
    const addImagery = globe3d?.members?.find((m) => m.name === 'addImageryLayer');
    expect(addImagery?.signature).not.toContain('/**');

    const bufferOps = byPkg.get('analysis')?.symbols.find((s) => s.name === 'BufferOps');
    expect(bufferOps?.kind).toBe('const');
    expect(bufferOps?.members?.some((m) => m.name === 'pointBuffer')).toBe(true);

    const vec3 = byPkg.get('core')?.symbols.find((s) => s.name === 'vec3');
    expect(vec3?.kind).toBe('namespace');
    expect(vec3?.members?.some((m) => m.name === 'add')).toBe(true);
    expect(vec3?.summary).toContain('向量');

    const gpuPkg = byPkg.get('gpu');
    const bufferPool = gpuPkg?.symbols.find((s) => s.name === 'BufferPool');
    const shaderAssembler = gpuPkg?.symbols.find((s) => s.name === 'ShaderAssembler');
    expect(bufferPool?.layer).toBe('L1');
    expect(shaderAssembler?.layer).toBe('L2');
  });

  it('keeps lightweight search index aligned with every symbol in the catalog', () => {
    expect(searchIndex.length).toBe(catalog.symbolCount);
    expect(searchIndex.some((e) => e.pkg === 'preset-full' && e.name === 'MapFull')).toBe(true);
    expect(searchIndex.some((e) => e.pkg === 'analysis' && e.name === 'BufferOps')).toBe(true);
  });

  it('supports cross-package search, member lookup, and clickable type resolution', () => {
    const mapFullHits = searchApiCatalog({
      query: 'MapFull.setMode',
      group: 'all',
      kind: 'all',
      stability: 'all',
    });
    expect(mapFullHits[0]?.symbol.name).toBe('MapFull');
    expect(mapFullHits[0]?.matchedMember?.name).toBe('setMode');

    const bufferHits = searchApiCatalog({
      query: 'pointBuffer',
      group: 'L0',
      kind: 'const',
      stability: 'all',
    });
    expect(bufferHits[0]?.pkg).toBe('analysis');
    expect(bufferHits[0]?.symbol.name).toBe('BufferOps');
    expect(bufferHits[0]?.matchedMember?.name).toBe('pointBuffer');

    expect(resolveTypeLink('MapFullOptions', 'preset-full')).toEqual({
      pkg: 'preset-full',
      name: 'MapFullOptions',
      kind: 'interface',
    });
    expect(resolveTypeLink('CameraState', 'preset-full')?.pkg).toBe('core');

    const cmdHits = searchLightweightApiIndex(searchIndex, 'BufferOps', 5);
    expect(cmdHits[0]?.entry.pkg).toBe('analysis');
    expect(cmdHits[0]?.entry.name).toBe('BufferOps');

    // English keyword queries must match translated English API documentation
    const enBowringHits = searchApiCatalog({
      query: 'Bowring geodetic',
      group: 'L0',
      kind: 'function',
      stability: 'all',
    });
    expect(enBowringHits.some((h) => h.symbol.name === 'ecefToGeodetic')).toBe(true);

    const enCmdHits = searchLightweightApiIndex(searchIndex, 'Bowring', 5);
    expect(enCmdHits.some((h) => h.entry.name === 'ecefToGeodetic')).toBe(true);
  });

  it('provides complete zero-CJK English translations across all packages, symbols, members, examples, and search index', () => {
    const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
    const leaks: string[] = [];

    const assertNoCjk = (label: string, text: string | undefined): void => {
      if (text && CJK_RE.test(text)) {
        leaks.push(`${label}: ${text.slice(0, 80)}`);
      }
    };

    for (const pkg of catalog.packages) {
      assertNoCjk(`${pkg.id}.summaryEn`, pkg.summaryEn);
      assertNoCjk(`${pkg.id}.docComment`, pkg.docCommentEn ?? pkg.docComment);

      for (const sym of pkg.symbols) {
        const sBase = `${pkg.id}.${sym.name}`;
        assertNoCjk(`${sBase}.summary`, sym.summaryEn ?? sym.summary);
        assertNoCjk(`${sBase}.deprecated`, sym.deprecatedEn ?? sym.deprecated);
        for (const p of sym.params ?? []) {
          assertNoCjk(`${sBase}(${p.name})`, p.descriptionEn ?? p.description);
        }
        if (sym.returns) {
          assertNoCjk(`${sBase}.returns`, sym.returns.descriptionEn ?? sym.returns.description);
        }
        for (const [i, ex] of (sym.examplesEn ?? sym.examples ?? []).entries()) {
          assertNoCjk(`${sBase}.examples[${i}]`, ex);
        }
        for (const m of sym.members ?? []) {
          const mBase = `${sBase}.${m.name}`;
          assertNoCjk(`${mBase}.summary`, m.summaryEn ?? m.summary);
          assertNoCjk(`${mBase}.deprecated`, m.deprecatedEn ?? m.deprecated);
          for (const p of m.params ?? []) {
            assertNoCjk(`${mBase}(${p.name})`, p.descriptionEn ?? p.description);
          }
          if (m.returns) {
            assertNoCjk(`${mBase}.returns`, m.returns.descriptionEn ?? m.returns.description);
          }
          for (const [i, ex] of (m.examplesEn ?? m.examples ?? []).entries()) {
            assertNoCjk(`${mBase}.examples[${i}]`, ex);
          }
        }
      }
    }

    for (const entry of searchIndex) {
      assertNoCjk(
        `searchIndex:${entry.pkg}.${entry.name}`,
        entry.summaryEn ?? entry.summary,
      );
    }

    expect(leaks.slice(0, 20)).toEqual([]);
    expect(leaks.length).toBe(0);

    // Spot-check the exact symbol from user report: @gis-forge/core -> ecefToGeodetic
    const corePkg = catalog.packages.find((p) => p.id === 'core');
    const ecefToGeodetic = corePkg?.symbols.find((s) => s.name === 'ecefToGeodetic');
    expect(ecefToGeodetic?.summaryEn).toBeTruthy();
    expect(ecefToGeodetic?.summaryEn).not.toMatch(CJK_RE);
    expect(ecefToGeodetic?.summaryEn).toContain('Bowring');
  });

  it('generates browsable Markdown API reference files under doc/api/', () => {
    const expectedFiles = [
      'README.md',
      'l6-presets.md',
      'l5-extensions.md',
      'l4-scene-layers.md',
      'l3-runtime-camera.md',
      'l1-l2-gpu.md',
      'l0-core-analysis.md',
    ];
    for (const file of expectedFiles) {
      const fullPath = join(PROJECT_ROOT, 'doc', 'api', file);
      expect(existsSync(fullPath), `Missing ${file}`).toBe(true);
      const content = readFileSync(fullPath, 'utf8');
      expect(content.length).toBeGreaterThan(200);
    }
  });
});
