import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

const source = fileURLToPath(new URL('../../scripts/check-bundle-size.ts', import.meta.url));
const temporaryRoot = realpathSync(tmpdir());
const prefix = 'gis-forge-check-bundle-';
/** A subprocess may use its full execution window on a busy CI host. */
const CHILD_TIMEOUT_MS = 20_000;
/** Allow temporary project setup, report validation and cleanup outside the child deadline. */
const FIXTURE_TIMEOUT_MS = CHILD_TIMEOUT_MS + 5_000;

/** Report rows selected by these CLI tests. */
interface Summary {
  /** Measurement type or path. */
  label: string;
  /** Uncompressed bytes. */
  rawBytes: number;
  /** Compressed bytes. */
  gzipBytes: number;
  /** Failure information on unsuccessful runs only. */
  status?: 'FAIL';
}

/**
 * Run the actual check in a fresh project, replacing only the build producer.
 * @param files Contents of the isolated project's output directory.
 * @param exit Status returned by the local Vite stand-in.
 * @returns CLI status and the parsed JSON emitted by the checker.
 * @example runCheck({ 'assets/app.js': 'export {}' })
 */
function runCheck(files: Record<string, string | Buffer>, exit = 0) {
  const project = mkdtempSync(join(temporaryRoot, prefix));
  try {
    const script = join(project, 'scripts', basename(source));
    const vite = join(project, 'node_modules', 'vite', 'bin', 'vite.js');
    const dist = join(project, 'dist');
    mkdirSync(dirname(script), { recursive: true });
    mkdirSync(dirname(vite), { recursive: true });
    copyFileSync(source, script);
    writeFileSync(join(project, 'package.json'), '{"type":"module"}');

    // Reproduce output containing a missing worker gzip field and a comma in the main file size.
    const log = [
      'dist/index.html                    0.71 kB │ gzip: 0.41 kB',
      'dist/assets/worker.js             52.79 kB',
      'dist/assets/index.css             24.46 kB │ gzip: 5.64 kB',
      'dist/assets/index.js           1,088.10 kB │ gzip: 342.48 kB',
    ].join('\n');
    writeFileSync(vite, `console.log(${JSON.stringify(log)}); process.exitCode = ${exit};`);
    for (const [name, data] of Object.entries(files)) {
      const path = join(dist, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, data);
    }

    // Resolve the existing tsx loader from this repository. The checker computes its own
    // project root from the copied script's location and cannot rebuild the real dist.
    const child = spawnSync(process.execPath, ['--import', 'tsx', script], {
      cwd: dirname(dirname(source)), encoding: 'utf8', timeout: CHILD_TIMEOUT_MS,
    });
    expect(child.error, child.stderr).toBeUndefined();
    const report = JSON.parse(readFileSync(join(dist, 'bundle-report.json'), 'utf8')) as {
      /** Exit status persisted for CI. */
      exitCode: number;
      /** Measurements per output file. */
      assets: Array<{ relativePath: string; rawBytes: number; gzipBytes: number }>;
      /** Diagnostic and aggregate rows. */
      summary: Summary[];
    };
    expect(child.status, child.stderr).toBe(report.exitCode);
    if (child.status === 0) {
      expect(child.stdout).not.toMatch(/budget|WARN|FAIL/i);
      expect(child.stderr).not.toMatch(/budget|WARN|FAIL/i);
    }
    return report;
  } finally {
    // Remove only the direct child created by mkdtempSync, even on a failed assertion.
    const actual = realpathSync(project);
    expect(dirname(actual)).toBe(temporaryRoot);
    expect(basename(actual).startsWith(prefix)).toBe(true);
    rmSync(actual, { recursive: true });
  }
}

/**
 * Generate repeatable, poorly compressible file bytes to exercise large aggregate sizes.
 * @param length Number of uncompressed bytes.
 * @returns The deterministic fixture buffer.
 * @example fixtureBytes(360_000)
 */
function fixtureBytes(length: number): Buffer {
  const bytes = Buffer.alloc(length);
  let state = 0x12345678;
  for (let i = 0; i < length; i++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    bytes[i] = state & 255;
  }
  return bytes;
}

describe('bundle size report', { timeout: FIXTURE_TIMEOUT_MS }, () => {
  it('includes every script, worker and stylesheet once regardless of the log', () => {
    const scripts = {
      'assets/index.js': 'export const app = 1;'.repeat(52_000),
      'assets/worker.js': 'self.onmessage = () => postMessage(1);',
      'assets/split module/extra.mjs': 'export const extra = true;',
      'assets/vendor.cjs': 'module.exports = 42;',
    };
    const styles = { 'assets/index.css': 'body { margin: 0; }', 'assets/theme/dark.CSS': '.map { color: #fff; }' };
    const files = { ...scripts, ...styles, 'index.html': '<main></main>' };
    const report = runCheck({ ...files, 'assets/index.js.map': '{}', 'assets/index.css.gz': 'excluded' });
    expect(report.exitCode).toBe(0);
    expect(report.assets).toHaveLength(Object.keys(files).length);
    for (const [path, data] of Object.entries(files)) {
      expect(report.assets).toContainEqual({
        relativePath: 'dist/' + path, rawBytes: Buffer.byteLength(data), gzipBytes: gzipSync(data).byteLength,
      });
    }
    for (const [kind, group] of [['JS', scripts], ['CSS', styles]] as const) {
      expect(report.summary.find(row => row.label.startsWith('TOTAL ' + kind))).toMatchObject({
        rawBytes: Object.values(group).reduce((n, value) => n + Buffer.byteLength(value), 0),
        gzipBytes: Object.values(group).reduce((n, value) => n + gzipSync(value).length, 0),
      });
    }
  });

  it.each([
    ['JS', 'js', 352, 0],
    ['JS', 'js', 1024, 512],
    ['CSS', 'css', 64, 64],
  ] as const)('reports %s (.%s) with %i KiB and no size limit', (kind, extension, first, second) => {
    const a = fixtureBytes(first * 1024);
    const b = fixtureBytes(second * 1024);
    const report = runCheck({
      ...(kind === 'CSS' ? { 'main.js': 'export {}' } : {}),
      ['main.' + extension]: a,
      ...(second ? { ['split.' + extension]: b } : {}),
    });
    expect(report.exitCode).toBe(0);
    expect(report).not.toHaveProperty('budgets');
    const total = report.summary.find(row => row.label.startsWith('TOTAL ' + kind));
    expect(total?.rawBytes).toBe(a.length + b.length);
    expect(total?.gzipBytes).toBe(gzipSync(a).length + (second ? gzipSync(b).length : 0));
    for (const row of report.summary) {
      expect(row).not.toHaveProperty('budgetBytes');
      expect(row).not.toHaveProperty('status');
    }
  });

  it('rejects a successful build with no application output', () => {
    const report = runCheck({});
    expect(report.exitCode).toBe(1);
    expect(report.summary).toContainEqual(expect.objectContaining({ label: 'measure', status: 'FAIL' }));
  });

  it('returns a build failure instead of reporting stale assets from a previous run', () => {
    const report = runCheck({ 'stale.js': 'export {}', 'bundle-report.json': '{"exitCode":0}' }, 7);
    expect(report.exitCode).toBe(1);
    expect(report.assets).toEqual([]);
    expect(report.summary).toContainEqual(expect.objectContaining({ label: 'build', status: 'FAIL' }));
  });
});
