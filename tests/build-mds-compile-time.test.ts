/**
 * Compile-time guard for MDS reference modules and workflow skill folder hosts.
 *
 * The per-module budget detects compiler regressions before slow sources cause
 * full builds to time out in CI. `compileFile` runs in-process and writes nothing.
 * The guard reads the shipped sources and writes fixtures only to a temp directory.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';
import { init, compileFile } from '@mdscript/mds';
import { MDS_REFERENCE_MODULES, MDS_REFERENCE_PARTIALS } from './fixtures/mds-manifest.js';
import { FIXTURE_HOST_SOURCES, writeFixtureSources } from './fixtures/workflow-folder.js';
import { WORKFLOW_FOLDERS, workflowFolderHosts } from '../src/core/mds-variants.js';

const ROOT = path.resolve(import.meta.dirname, '..');

/**
 * Per-module compile budget, in milliseconds.
 *
 * The 1,500 ms limit gives a loaded 2-core CI runner and larger modules room
 * above the tens of milliseconds typical of the shipped sources.
 */
const COMPILE_BUDGET_MS = 1_500;

/** Every `.mds` under src/assets/mds/, module and partial alike, repo-relative. */
const REFERENCE_SOURCES: readonly string[] = [
  ...MDS_REFERENCE_MODULES,
  ...MDS_REFERENCE_PARTIALS,
];

/** Compile one source relative to `base` and return the elapsed time in ms. */
async function timeCompile(relPath: string, base: string = ROOT): Promise<number> {
  const started = Date.now();
  const result = await compileFile(path.join(base, relPath), {});
  const ms = Date.now() - started;
  expect(result.kind, `${relPath}: expected Markdown output`).toBe('markdown');
  return ms;
}

/** Format each measurement over the budget. A seeded row tests this report. */
function collectOverBudget(
  measurements: readonly { readonly label: string; readonly ms: number }[],
  budgetMs: number,
): string[] {
  return measurements
    .filter(m => m.ms > budgetMs)
    .map(m => `${m.label}: ${m.ms} ms (budget ${budgetMs} ms)`);
}

describe('MDS compile budget', () => {
  let tmpDir: string;

  beforeAll(async () => {
    await init();
    // Warm the addon with a cheap module on the roster so its one-time setup
    // does not count against the first measurement.
    await compileFile(path.join(ROOT, 'src/assets/mds/tracker/_mcp.mds'), {});
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-mds-time-'));
  }, 120_000);

  afterAll(async () => {
    if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('the roster this ranges over is real', () => {
    expect(REFERENCE_SOURCES.length, 'an empty roster measures nothing').toBeGreaterThan(0);
    expect(
      REFERENCE_SOURCES,
      'the tool-call provider modules are the ones that carry the heavy import graph — ' +
      'a roster that has lost them is measuring only the cheap modules',
    ).toEqual(expect.arrayContaining([
      'src/assets/mds/tracker/_jira.mds',
      'src/assets/mds/tracker/_linear.mds',
    ]));
  });

  it('every reference module compiles inside the budget', async () => {
    const measurements: { label: string; ms: number }[] = [];
    for (const relPath of REFERENCE_SOURCES) {
      measurements.push({ label: relPath, ms: await timeCompile(relPath) });
    }

    const over = collectOverBudget(measurements, COMPILE_BUDGET_MS);
    expect(over, `MDS module(s) over the compile budget:\n  ${over.join('\n  ')}`).toEqual([]);
  }, 120_000);

  it('known-bad probe: the same collector reports an over-budget measurement', () => {
    expect(
      collectOverBudget(
        [{ label: 'seed/_fast.mds', ms: 5 }, { label: 'seed/_slow.mds', ms: COMPILE_BUDGET_MS + 1 }],
        COMPILE_BUDGET_MS,
      ),
      'a seeded over-budget module must be reported',
    ).toEqual([`seed/_slow.mds: ${COMPILE_BUDGET_MS + 1} ms (budget ${COMPILE_BUDGET_MS} ms)`]);
  });

  /**
   * The fixture hosts exercise the budget even when WORKFLOW_FOLDERS is empty.
   * The same check picks up each shipped host directly from the registry.
   */
  describe('workflow skill folder hosts', () => {
    const REAL_WORKFLOW_HOSTS: readonly string[] = WORKFLOW_FOLDERS.flatMap(folder =>
      workflowFolderHosts(folder).map(host => host.source),
    );
    let fixtureRoot: string;

    beforeAll(async () => {
      fixtureRoot = path.join(tmpDir, 'workflow-fixture');
      await writeFixtureSources(fixtureRoot);
    }, 120_000);

    /** Every row: where its source is read from, and its repo-relative path. */
    function workflowRows(): Array<{ readonly base: string; readonly relPath: string }> {
      return [
        ...REAL_WORKFLOW_HOSTS.map(relPath => ({ base: ROOT, relPath })),
        ...FIXTURE_HOST_SOURCES.map(relPath => ({ base: fixtureRoot, relPath })),
      ];
    }

    it('the roster this ranges over is real: the five fixture hosts and every host of the shipped registry', () => {
      const rows = workflowRows();
      expect(rows.map(row => row.relPath)).toEqual(expect.arrayContaining([...FIXTURE_HOST_SOURCES]));
      expect(FIXTURE_HOST_SOURCES, 'the fixture folder is one core plus four references').toHaveLength(5);
      expect(rows).toHaveLength(REAL_WORKFLOW_HOSTS.length + FIXTURE_HOST_SOURCES.length);
    });

    it('every row compiles inside the budget', async () => {
      const measurements: { label: string; ms: number }[] = [];
      for (const { base, relPath } of workflowRows()) {
        measurements.push({ label: relPath, ms: await timeCompile(relPath, base) });
      }
      expect(measurements.length, 'an empty roster measures nothing').toBeGreaterThan(0);
      expect(collectOverBudget(measurements, COMPILE_BUDGET_MS)).toEqual([]);
    }, 120_000);
  });
});
