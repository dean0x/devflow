/**
 * Clause (ii) file-residue integration guard.
 *
 * Mechanises the FILE-RESIDUE half of the prefix-shippability acceptance criterion (ii):
 *   "a fresh install from the tarball drives /plan → /implement → /code-review → /resolve →
 *    /release on a GitHub project with no new prompt and no new file in `git status`"
 *
 * What this file covers:
 *   Pack the real tarball → install into a scratch HOME → run `devflow init --recommended`
 *   in a throwaway git repo → assert `git status --porcelain` has no untracked (`??`) entries.
 *
 * What this file does NOT cover (remains manual):
 *   - The "no new prompt" half (requires a live model session).
 *   - The five-command walk-through (/plan → /implement → /code-review → /resolve → /release)
 *     — requires a live model + authenticated GitHub project.
 *
 * Composition step neither existing test performs:
 *   pack-install.test.ts   — installs tarball into temp node_modules, no scratch HOME, no init
 *   init-e2e-flags.test.ts — runs init from pre-built dist/, no tarball, asserts manifest state
 *   This file              — packs the real tarball, installs into a scratch HOME, runs
 *                            `devflow init --recommended` in a target git repo, and asserts
 *                            the file-residue property (no untracked files left behind).
 *
 * Expected legitimate churn:
 *   - `.gitignore` is MODIFIED (` M`) — devflow appends its carve-out block. That is a
 *     reviewed, committed-file change, not an untracked leak. The test asserts its presence
 *     as a positive proof that init ran.
 *   - `.devflow/` directory — gitignored by the carve-out; does not appear in `git status`.
 *
 * Requires a build: the tarball this file packs needs a working compiled CLI to be
 * meaningful — an unbuilt tree packs a tarball with no CLI, so a skipped clause-(ii)
 * proof is no proof. `npm run build` must run first.
 *
 * Runtime: ~90–180 s on a warm machine (npm pack ~30s + npm install ~60s + init ~15s).
 * Lives in tests/integration/ — run via:
 *   npx vitest run --config vitest.integration.config.ts tests/integration/clause-ii-file-residue.test.ts
 * Timeout governed by vitest.integration.config.ts (300 000 ms).
 */

import { describe, it, expect, afterAll } from 'vitest';
import { execSync, execFileSync, spawnSync } from 'child_process';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { managedCliArgs, requireBuiltCli, sandboxEnv } from '../helpers.js';
import { readStampedTools, stampAgentTools } from '../../src/core/agent-frontmatter.js';
import { TRACKER_MCP_SERVERS_DEFAULT, trackerServerTools } from '../../src/core/tracker.js';
import { tarballInstallCommand } from './npm-install.js';

const ROOT = path.resolve(import.meta.dirname, '../..');

// This file drives the tarball-installed CLI, not the repo's dist/cli.js directly —
// the return value is deliberately unused. Called only to fail loud when the repo's
// tree is unbuilt, since npm pack below would otherwise pack a tarball with no CLI.
requireBuiltCli(ROOT);

// Module-level state shared across sequential tests.
let PACK_DIR: string;
let INSTALL_DIR: string;
let SCRATCH_HOME: string;
let TARGET_REPO: string;

afterAll(async () => {
  // Best-effort cleanup — never throw; the test is already done at this point.
  for (const dir of [PACK_DIR, INSTALL_DIR, SCRATCH_HOME, TARGET_REPO]) {
    if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Run a shell command synchronously.
 * Returns { stdout, stderr, exitCode, signal }.
 * Never throws — callers check exitCode explicitly.
 *
 * `signal` is populated when execSync kills the process due to a timeout.
 */
function runSync(
  command: string,
  options: { cwd?: string; timeout?: number } = {},
): { stdout: string; stderr: string; exitCode: number; signal?: string } {
  try {
    const stdout = execSync(command, {
      cwd: options.cwd ?? ROOT,
      timeout: options.timeout ?? 60_000,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return { stdout: stdout.toString(), stderr: '', exitCode: 0 };
  } catch (err: unknown) {
    const e = err as { stdout?: Buffer; stderr?: Buffer; status?: number | null; signal?: string };
    return {
      stdout: e.stdout?.toString() ?? '',
      stderr: e.stderr?.toString() ?? '',
      exitCode: e.status ?? 1,
      ...(e.signal !== undefined && e.signal !== null ? { signal: e.signal } : {}),
    };
  }
}

/**
 * Run `devflow init --recommended` in a subprocess with a fully isolated HOME.
 *
 * The integration suite runs under the developer's real HOME. Its two live-`claude`
 * files build their own temp HOME and temp repo through `createSpawnContext`; this
 * is the place where the suite's `init` spawn is sandboxed, by construction: the env comes
 * from `sandboxEnv`, an allowlist that throws unless HOME is a temp dir and never
 * forwards an inherited DEVFLOW_DIR / CLAUDE_CODE_DIR / CLAUDE_CONFIG_DIR. The
 * resolved HOME is echoed before the spawn so the run is checkable in the log.
 */
function runDevflowInit(opts: {
  cliPath: string;
  cwd: string;
  home: string;
}): { exitCode: number; stdout: string; stderr: string } {
  const env = sandboxEnv(opts.home);
  console.log(`[sandbox] devflow init HOME=${env.HOME}`);
  const result = spawnSync(process.execPath, managedCliArgs([opts.cliPath, 'init', '--recommended']), {
    cwd: opts.cwd,
    encoding: 'utf-8',
    timeout: 90_000,
    env,
  });
  return {
    exitCode: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

// ---------------------------------------------------------------------------
// Clause (ii) file-residue guard
// ---------------------------------------------------------------------------

describe('Clause (ii) file-residue: tarball install into scratch HOME → devflow init → git status', () => {
  /** Path to the installed devflow CLI inside the scratch node_modules tree. */
  let installedCliPath: string;

  // ── Step 1: pack the real tarball ─────────────────────────────────────────

  it('npm pack exits 0 and produces a .tgz file', async () => {
    PACK_DIR = await fs.mkdtemp(path.join(os.tmpdir(), 'dfpk2-pack-'));
    const result = runSync(`npm pack --pack-destination "${PACK_DIR}"`, {
      cwd: ROOT,
      timeout: 90_000,
    });

    const exitDetail = result.signal
      ? `TIMEOUT/signal=${result.signal} (exit ${result.exitCode})`
      : `exit ${result.exitCode}`;
    expect(result.exitCode, `npm pack failed (${exitDetail}):\n${result.stderr}`).toBe(0);

    const entries = await fs.readdir(PACK_DIR);
    const tgzFiles = entries.filter(f => f.endsWith('.tgz'));
    expect(
      tgzFiles.length,
      `npm pack produced no .tgz in ${PACK_DIR}. Entries: ${entries.join(', ')}`,
    ).toBe(1);
  });

  // ── Step 2: install tarball into a scratch node_modules tree ──────────────

  it('npm install from tarball into scratch node_modules exits 0', async () => {
    const entries = await fs.readdir(PACK_DIR);
    const tgzPath = path.join(PACK_DIR, entries.find(f => f.endsWith('.tgz'))!);

    INSTALL_DIR = await fs.mkdtemp(path.join(os.tmpdir(), 'dfpk2-install-'));
    await fs.writeFile(
      path.join(INSTALL_DIR, 'package.json'),
      JSON.stringify({ name: 'dfpk2-smoke', version: '0.0.0', private: true }),
    );

    const result = runSync(tarballInstallCommand(tgzPath), {
      cwd: INSTALL_DIR,
      timeout: 120_000,
    });
    expect(result.exitCode, `npm install failed (exit ${result.exitCode}):\n${result.stderr}`).toBe(0);

    installedCliPath = path.join(INSTALL_DIR, 'node_modules', 'devflow-kit', 'dist', 'cli.js');
    await expect(
      fs.access(installedCliPath),
      `dist/cli.js not found in installed package at ${installedCliPath} — verify dist/ is in package.json files[]`,
    ).resolves.toBeUndefined();
  });

  // ── Step 3: create throwaway git repo in a clean, non-empty tracked state ─

  it('throwaway git repo starts from a clean committed state', async () => {
    TARGET_REPO = await fs.mkdtemp(path.join(os.tmpdir(), 'dfpk2-repo-'));

    execFileSync('git', ['init', '-q'], { cwd: TARGET_REPO });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: TARGET_REPO });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: TARGET_REPO });

    // Minimal .gitignore and a source file — no `.claudeignore` pre-exclusion so that
    // any file devflow creates in the repo is visible as an untracked entry.
    await fs.writeFile(path.join(TARGET_REPO, '.gitignore'), 'node_modules/\n');
    await fs.writeFile(path.join(TARGET_REPO, 'index.js'), '// placeholder\n');

    execFileSync('git', ['add', '.gitignore', 'index.js'], { cwd: TARGET_REPO });
    execFileSync('git', ['commit', '-m', 'initial commit'], { cwd: TARGET_REPO });

    // Precondition: repo must start clean. Fail loudly if not — proceeding from a
    // dirty state would make the clause-(ii) assertion meaningless.
    const statusResult = runSync('git status --porcelain', { cwd: TARGET_REPO });
    expect(statusResult.exitCode, `git status failed in target repo: ${statusResult.stderr}`).toBe(0);
    expect(
      statusResult.stdout.trim(),
      `Target repo must start from a clean state before devflow init runs. ` +
      `Unexpected git status:\n${statusResult.stdout}`,
    ).toBe('');
  });

  // ── Step 4: prepare scratch HOME ──────────────────────────────────────────

  it('scratch HOME is isolated from real HOME', async () => {
    SCRATCH_HOME = await fs.mkdtemp(path.join(os.tmpdir(), 'dfpk2-home-'));
    // devflow init checks for ~/.claude and bails with "Claude Code not detected" if absent.
    await fs.mkdir(path.join(SCRATCH_HOME, '.claude'), { recursive: true });

    // Confirm the scratch HOME is not the developer's real HOME.
    expect(SCRATCH_HOME, 'Scratch HOME must not be the real HOME').not.toBe(os.homedir());
  });

  // ── Step 5: run devflow init --recommended ─────────────────────────────────

  it('devflow init --recommended exits 0 from the installed tarball CLI', () => {
    const result = runDevflowInit({
      cliPath: installedCliPath,
      cwd: TARGET_REPO,
      home: SCRATCH_HOME,
    });

    const exitDetail = `exit ${result.exitCode}`;
    expect(
      result.exitCode,
      `devflow init --recommended failed (${exitDetail}):\nstdout: ${result.stdout}\nstderr: ${result.stderr}`,
    ).toBe(0);
  });

  // ── Step 6: clause-(ii) file-residue assertion ────────────────────────────

  // FIX: `.claudeignore` is now listed in the devflow-managed gitignore block (v4), so it
  // is ignored by git and does not appear as an untracked entry. The clause-(ii) violation
  // is resolved: `git status --porcelain` now shows only ` M .gitignore` (the block update).
  it('git status shows no untracked (??) entries after devflow init [clause-ii file-residue]', () => {
    const statusResult = runSync('git status --porcelain', { cwd: TARGET_REPO });
    expect(statusResult.exitCode, `git status failed: ${statusResult.stderr}`).toBe(0);

    const lines = statusResult.stdout.split('\n').filter(l => l.trim());
    const qqEntries = lines.filter(l => l.startsWith('??'));

    // Snapshot the full porcelain output — the primary deliverable from this run.
    // Whether the assertion passes or fails, the output is visible in the test report.
    console.log(
      `[clause-ii] git status --porcelain after devflow init --recommended:\n` +
      (lines.length > 0 ? lines.join('\n') : '(empty — no changes)'),
    );

    // Clause-(ii) file-residue assertion: no untracked entries.
    // A modified tracked file (e.g., `.gitignore`) is acceptable; a new untracked file is
    // a clause-(ii) violation and must be reported.
    expect(
      qqEntries,
      `Clause (ii) VIOLATED: devflow init --recommended left untracked files in the target repo.\n` +
      `Untracked paths: ${qqEntries.join(', ')}\n` +
      `Full git status:\n${statusResult.stdout}`,
    ).toEqual([]);
  });

  // ── Step 7: positive assertion — init did its job ─────────────────────────

  it('.gitignore was modified by devflow init (positive: init ran and wrote the carve-out)', () => {
    const statusResult = runSync('git status --porcelain', { cwd: TARGET_REPO });
    expect(statusResult.exitCode, `git status failed: ${statusResult.stderr}`).toBe(0);

    const lines = statusResult.stdout.split('\n').filter(l => l.trim());

    // The devflow gitignore carve-out must have been appended to .gitignore.
    // If this assertion fails, init did not run (or the carve-out logic regressed).
    const hasGitignoreModification = lines.some(l => l.includes('.gitignore'));
    expect(
      hasGitignoreModification,
      `Expected .gitignore to be modified by devflow init (carve-out block not appended?).\n` +
      `Full git status:\n${statusResult.stdout}`,
    ).toBe(true);
  });

  // ── Step 8: nothing leaked to the real HOME ───────────────────────────────

  it('devflow init wrote to scratch HOME, not the real developer HOME', async () => {
    // Verify the scratch HOME received the devflow manifest (proof init wrote there).
    const scratchManifestPath = path.join(SCRATCH_HOME, '.devflow', 'manifest.json');
    await expect(
      fs.access(scratchManifestPath),
      `devflow manifest not found at scratch HOME path ${scratchManifestPath} — init may have written to real HOME`,
    ).resolves.toBeUndefined();

    // Verify the scratch HOME is not the real HOME (belt-and-suspenders).
    expect(SCRATCH_HOME).not.toBe(os.homedir());
  });

  // ── Step 9: init installs the compiled agent variants from the tarball ──

  it('installs the compliance-off Git agent byte for byte and stamps the Track agent (AC-1.9, AC-29)', async () => {
    // A fresh HOME selects the compliance-off variants. Read the compiled files
    // from the installed tarball to check both the package and the installer.
    const installedDist = path.join(INSTALL_DIR, 'node_modules', 'devflow-kit', 'dist');
    const compiledAgents = path.join(installedDist, 'compliance-off', 'agents');
    const installedAgents = path.join(SCRATCH_HOME, '.claude', 'agents', 'devflow');

    const compiledGit = await fs.readFile(path.join(compiledAgents, 'git.md'), 'utf-8');
    const allOnGit = await fs.readFile(path.join(installedDist, 'agents', 'git.md'), 'utf-8');
    const installedGit = await fs.readFile(path.join(installedAgents, 'git.md'), 'utf-8');

    expect(compiledGit, 'the two Git variants must differ').not.toBe(allOnGit);
    expect(installedGit, 'Git must match the compiled compliance-off variant').toBe(compiledGit);
    expect(readStampedTools(installedGit), 'Git must have no tracker-server stamp').toEqual({ ok: true, value: [] });

    const compiledTrack = await fs.readFile(path.join(compiledAgents, 'track.md'), 'utf-8');
    const installedTrack = await fs.readFile(path.join(installedAgents, 'track.md'), 'utf-8');

    expect(readStampedTools(installedTrack), 'Track must carry the default tracker-server stamp').toEqual({
      ok: true,
      value: trackerServerTools(TRACKER_MCP_SERVERS_DEFAULT),
    });
    expect(stampAgentTools(installedTrack, []), 'Track must match the compiled variant apart from the stamp').toEqual({
      ok: true,
      value: { content: compiledTrack, changed: true },
    });
  });
});
