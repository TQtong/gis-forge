/**
 * @file Report uncompressed and gzip sizes of Vite production files.
 * Build, measurement and report errors are propagated independently of file size.
 */

import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { gzipSync } from 'node:zlib';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/** ANSI reset sequence. */
const RESET = '\x1b[0m';
/** ANSI bold. */
const BOLD = '\x1b[1m';
/** ANSI red (FAIL). */
const RED = '\x1b[31m';
/** ANSI dim (hints). */
const DIM = '\x1b[2m';

/** Project root (parent of `scripts/`). */
const PROJECT_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
/** Vite output directory. */
const DIST_DIR = join(PROJECT_ROOT, 'dist');
/** JSON report path (written after checks). */
const REPORT_PATH = join(DIST_DIR, 'bundle-report.json');

/** Byte-accurate size of one output file. */
interface BundleAsset {
  /** Path relative to the project root, using forward slashes. */
  readonly relativePath: string;
  /** Original file size in bytes. */
  readonly rawBytes: number;
  /** Size in bytes when this file is gzip-compressed separately. */
  readonly gzipBytes: number;
}

/**
 * Row in the summary table and JSON report.
 */
interface ReportRow {
  /** Display name or label. */
  readonly label: string;
  /** Raw size in bytes (aggregate or file). */
  readonly rawBytes: number;
  /** Gzip size in bytes. */
  readonly gzipBytes: number;
  /** Only failed build or measurement rows carry an error state. */
  readonly status?: 'FAIL';
  /** Human-readable note (optional). */
  readonly note?: string;
}

/**
 * Persisted report structure.
 */
interface BundleReportJson {
  /** ISO timestamp when the report was generated. */
  readonly generatedAt: string;
  /** Vite command used. */
  readonly command: string;
  /** Non-zero only on build or measurement errors. */
  readonly exitCode: 0 | 1;
  /** Measured production output files. */
  readonly assets: readonly BundleAsset[];
  /** Individual file measurements and aggregate sizes, or error details. */
  readonly summary: readonly ReportRow[];
}


/**
 * Formats byte counts for the console table (KiB, one decimal).
 *
 * @param n - Size in bytes.
 * @returns Human-readable string.
 * @example formatKiB(1024)
 */
function formatKiB(n: number): string {
  if (!Number.isFinite(n) || n < 0) {
    return '0.0 KiB';
  }
  return `${(n / 1024).toFixed(1)} KiB`;
}

/**
 * Measure files directly so ANSI formatting, separators and absent gzip fields in the Vite
 * progress log cannot omit an output or assign the size of one asset to its neighbour.
 *
 * @param distDir - Absolute Vite output directory.
 * @returns Individual file sizes in bytes, ordered by their path relative to the project.
 * @example const assets = scanDistAssetsSync(DIST_DIR);
 */
function scanDistAssetsSync(distDir: string): BundleAsset[] {
  const assets: BundleAsset[] = [];
  const directories = [distDir];
  while (directories.length) {
    const dir = directories.pop()!;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        directories.push(path);
        continue;
      }

      // Preserve HTML as a diagnostic row. Source maps, compressed copies and the report
      // itself are not additional script or stylesheet downloads.
      if (!entry.isFile() || !/\.(?:[cm]?js|css|html)$/i.test(entry.name)) continue;
      const bytes = readFileSync(path);
      assets.push({
        relativePath: relative(PROJECT_ROOT, path).replace(/\\/g, '/'),
        rawBytes: bytes.byteLength,
        gzipBytes: gzipSync(bytes).byteLength,
      });
    }
  }
  return assets.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}

/**
 * Display individual measurements and totals without grading asset sizes.
 * @param rows - File and total rows.
 * @returns No value.
 * @example printSummaryTable(report.summary)
 */
function printSummaryTable(rows: readonly ReportRow[]): void {
  const columnWidth = rows.reduce((width, row) => Math.max(width, row.label.length), 'Label'.length);
  const sizeWidth = 14;
  const header = `${'Label'.padEnd(columnWidth)} | ${'Raw'.padStart(sizeWidth)} | ${'Gzip'.padStart(sizeWidth)}`;
  console.log(`${BOLD}${header}${RESET}`);
  console.log('-'.repeat(header.length));
  for (const row of rows) {
    const raw = formatKiB(row.rawBytes).padStart(sizeWidth);
    const gzip = formatKiB(row.gzipBytes).padStart(sizeWidth);
    console.log(`${row.label.padEnd(columnWidth)} | ${raw} | ${gzip}`);
  }
}

/**
 * Persist the same report format for normal evaluations and failures. A failed build
 * must replace a stale success report, even when the build produced no output directory.
 * @param command - Command used for this run.
 * @param assets - Files measured in this run only.
 * @param summary - Diagnostic and aggregate rows.
 * @param exitCode - Result before attempting to write the report.
 * @returns Process status, including a possible failure to write the report.
 * @example writeReport(viteCmd, assets, summary, 0);
 */
function writeReport(
  command: string, assets: readonly BundleAsset[], summary: readonly ReportRow[], exitCode: 0 | 1,
): 0 | 1 {
  const report: BundleReportJson = {
    generatedAt: new Date().toISOString(),
    command,
    exitCode,
    assets,
    summary,
  };
  try {
    mkdirSync(DIST_DIR, { recursive: true });
    writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), 'utf8');
    console.log(`${DIM}Wrote ${relative(PROJECT_ROOT, REPORT_PATH).replace(/\\/g, '/')}${RESET}`);
    return exitCode;
  } catch (error) {
    console.error(`${RED}Failed to write bundle report:${RESET}`, error);
    return 1;
  }
}

/**
 * Record a failed build or measurement without grading a previous build's files.
 * @param command - Intended build command.
 * @param label - Stage that failed.
 * @param note - Diagnostic message for the console and report.
 * @returns A failing status, including when the report itself cannot be written.
 * @example failCheck(viteCmd, 'build', 'Vite failed');
 */
function failCheck(command: string, label: 'build' | 'measure', note: string): 1 {
  console.error(`${RED}${note}${RESET}`);
  writeReport(command, [], [{ label, rawBytes: 0, gzipBytes: 0, status: 'FAIL', note }], 1);
  return 1;
}

/**
 * Run the production build and measure all emitted scripts and stylesheets.
 * @returns Process exit code (0 or 1).
 * @example process.exitCode = main();
 */
function main(): 0 | 1 {
  const viteCli = join(PROJECT_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  const viteCmd = `node "${viteCli}" build`;
  if (!existsSync(viteCli)) {
    return failCheck(viteCmd, 'build', `Vite CLI not found at ${viteCli}. Run npm install in the project root.`);
  }

  const spawned = spawnSync(process.execPath, [viteCli, 'build'], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    env: process.env,
  });
  // A signal leaves status null. Only an explicit zero makes the files safe to evaluate.
  if (spawned.error || spawned.status !== 0) {
    console.error(`${spawned.stdout ?? ''}\n${spawned.stderr ?? ''}`);
    const reason = spawned.error?.message ?? spawned.signal ?? `exit code ${spawned.status}`;
    return failCheck(viteCmd, 'build', `vite build failed (${reason}).`);
  }

  let assets: BundleAsset[];
  try {
    assets = scanDistAssetsSync(DIST_DIR);
  } catch (error) {
    return failCheck(viteCmd, 'measure', `Could not measure dist assets (${String(error)}).`);
  }

  let jsGzipTotal = 0;
  let jsRawTotal = 0;
  let cssGzipTotal = 0;
  let cssRawTotal = 0;
  for (const a of assets) {
    const p = a.relativePath.toLowerCase();
    if (/\.[cm]?js$/.test(p)) {
      jsGzipTotal += a.gzipBytes;
      jsRawTotal += a.rawBytes;
    } else if (p.endsWith('.css')) {
      cssGzipTotal += a.gzipBytes;
      cssRawTotal += a.rawBytes;
    }
  }

  if (jsRawTotal === 0) {
    return failCheck(viteCmd, 'measure', 'The application build emitted no non-empty JavaScript files.');
  }

  const summary: ReportRow[] = assets.map(({ relativePath, rawBytes, gzipBytes }) =>
    ({ label: relativePath, rawBytes, gzipBytes }));
  summary.push(
    { label: 'TOTAL JS (including workers)', rawBytes: jsRawTotal, gzipBytes: jsGzipTotal },
    { label: 'TOTAL CSS', rawBytes: cssRawTotal, gzipBytes: cssGzipTotal },
  );
  printSummaryTable(summary);
  return writeReport(viteCmd, assets, summary, 0);
}

process.exitCode = main();
