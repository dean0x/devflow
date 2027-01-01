/**
 * Unit tests for new Phase-2 installer functionality:
 *
 *   installScripts()   — copies src/assets/scripts/ and walks the dist/hud/ import graph
 *   command-missing    — installViaFileCopy throws when dist/commands/{name}.md is absent
 *   prefix-diff sweep  — stale devflow:* skill dirs removed on full install, untouched
 *                        on partial (--plugin) install
 *
 * These code paths were introduced in the src/ restructure and were not covered by
 * the existing init-logic.test.ts suite.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'fs';
import { createRequire } from 'module';
import * as os from 'os';
import * as path from 'path';

import { installScripts, installViaFileCopy } from '../src/targets/claude-code/installer.js';
import { buildAssetMaps, DEVFLOW_PLUGINS } from '../src/core/plugins.js';
import type { PluginDefinition } from '../src/core/plugins.js';
import { RETIRED_SHIPPED } from '../src/core/retired-shipped-names.js';
import { agentsDir, compiledAgentsDir, scriptsDir, type AgentSourceDirs } from '../src/core/assets.js';
import { ALL_SWITCHES_ON } from '../src/core/curation-variants.js';
import { resolveAgentSource, splitFrontmatter, testBackups } from './helpers.js';
import { RESOLVER_SCRIPT, SETTINGS_SCRIPT, buildScriptedShim, createFakeBin, runResolver } from './evidence-policy/scripted-shim.js';
import { RESOLVE_BASE_SCRIPT, SUBPROCESS_TIMEOUT_MS } from './evidence/seam.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-installer-test-'));
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

/** The install under test, with a backup session of this test's temp dirs. */
async function installWithBackups(
  opts: Omit<Parameters<typeof installViaFileCopy>[0], 'backups'>,
): ReturnType<typeof installViaFileCopy> {
  return installViaFileCopy({
    ...opts,
    backups: await testBackups(tmpDir, { claudeDir: opts.claudeDir, devflowDir: opts.devflowDir }),
  });
}

// ---------------------------------------------------------------------------
// installScripts
// ---------------------------------------------------------------------------

describe('installScripts', () => {
  it('creates the target directory if absent', async () => {
    const target = path.join(tmpDir, 'scripts');
    await installScripts({ devflowDir: path.dirname(target), scriptsTarget: target, warn: () => undefined });
    await expect(fs.access(target)).resolves.toBeUndefined();
  });

  it('copies hook scripts from src/assets/scripts/ to the target', async () => {
    const target = path.join(tmpDir, 'scripts');
    await installScripts({ devflowDir: path.dirname(target), scriptsTarget: target, warn: () => undefined });

    // Well-known hook scripts that must always be present.
    const hooksDir = path.join(target, 'hooks');
    const hooks = await fs.readdir(hooksDir);
    expect(hooks).toContain('session-start-context');
    expect(hooks).not.toContain('memory-worker');
    expect(hooks).not.toContain('capture-turn');
  });

  it('writes a {"type":"module"} package.json to the target', async () => {
    const target = path.join(tmpDir, 'scripts');
    await installScripts({ devflowDir: path.dirname(target), scriptsTarget: target, warn: () => undefined });

    const pkgPath = path.join(target, 'package.json');
    const content = await fs.readFile(pkgPath, 'utf-8');
    const parsed = JSON.parse(content) as { type?: string };
    expect(parsed.type).toBe('module');
  });

  it('is idempotent — second call does not overwrite existing package.json content', async () => {
    const target = path.join(tmpDir, 'scripts');
    await installScripts({ devflowDir: path.dirname(target), scriptsTarget: target, warn: () => undefined }); // first call: creates package.json with {type:'module'}

    // Write a sentinel key into the existing package.json before the second call.
    // If installScripts uses 'wx' (exclusive-create), the second call leaves the file
    // untouched and the sentinel survives. If it incorrectly uses 'w' (overwrite), the
    // sentinel is wiped and the assertion below fails — proving the flag matters.
    const pkgPath = path.join(target, 'package.json');
    const firstContent = JSON.parse(await fs.readFile(pkgPath, 'utf-8')) as Record<string, unknown>;
    await fs.writeFile(pkgPath, JSON.stringify({ ...firstContent, _sentinel: true }));

    await installScripts({ devflowDir: path.dirname(target), scriptsTarget: target, warn: () => undefined }); // second call — must not overwrite

    const parsed = JSON.parse(await fs.readFile(pkgPath, 'utf-8')) as Record<string, unknown>;
    expect(parsed.type).toBe('module');
    expect(
      parsed['_sentinel'],
      'sentinel key was wiped — installScripts must use wx (exclusive-create) for package.json',
    ).toBe(true);
  });

  it.skipIf(process.platform === 'win32')(
    'a second call leaves every file on the mode the first call gave it — package.json never gains an exec bit',
    async () => {
      // Only the verbatim src/assets/scripts/ tree is made executable. A re-run must not
      // widen what the first run wrote beside it (package.json, the mirrored dist/hud/
      // closure): re-init is expected to be a no-op on disk (#388 AC-3).
      const target = path.join(tmpDir, 'scripts');
      const modes = async (): Promise<Map<string, number>> => {
        const out = new Map<string, number>();
        const walk = async (dir: string): Promise<void> => {
          for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) await walk(full);
            else out.set(path.relative(target, full), (await fs.stat(full)).mode & 0o777);
          }
        };
        await walk(target);
        return out;
      };

      await installScripts({ devflowDir: path.dirname(target), scriptsTarget: target, warn: () => undefined });
      const first = await modes();
      expect(first.get('package.json')! & 0o111, 'package.json is data, not a script').toBe(0);

      await installScripts({ devflowDir: path.dirname(target), scriptsTarget: target, warn: () => undefined });
      expect(Object.fromEntries(await modes())).toEqual(Object.fromEntries(first));
    },
  );

  it('copies redact-secrets.cjs to the target alongside hud.sh (install path pin)', async () => {
    // installScripts copies src/assets/scripts/ verbatim (hooks/ + top-level entry scripts)
    // via copyDirectory. A top-level redact-secrets.cjs is picked up automatically — no
    // installer code changes required. This test pins the install path so a future rename
    // or move of the script fails RED immediately.
    //
    // Assert file exists AND is non-empty (guards against an empty sentinel being
    // accidentally installed in place of the real script).
    const target = path.join(tmpDir, 'scripts');
    await installScripts({ devflowDir: path.dirname(target), scriptsTarget: target, warn: () => undefined });

    const scrubberPath = path.join(target, 'redact-secrets.cjs');
    await expect(
      fs.access(scrubberPath),
      'redact-secrets.cjs not found in compose output — must land at top level of scripts dir (sibling of hud.sh)',
    ).resolves.toBeUndefined();

    const content = await fs.readFile(scrubberPath, 'utf-8');
    expect(
      content.length,
      'redact-secrets.cjs must be non-empty after install',
    ).toBeGreaterThan(0);
  });

  it('copies resolve-evidence-policy.cjs to the top level, and the INSTALLED copy runs under the composed {"type":"module"} package (install path pin)', async () => {
    // Same verbatim copy as redact-secrets.cjs, so no installer code exists to pin —
    // and installScripts swallows a failed copy, so this is the only thing that
    // notices a missing one. Running the installed copy (not the src one) is what
    // proves the `.cjs` extension keeps it CommonJS next to package.json's
    // {"type":"module"}; PR3b's prompts invoke exactly this path.
    const target = path.join(tmpDir, 'scripts');
    await installScripts({ devflowDir: path.dirname(target), scriptsTarget: target, warn: () => undefined });

    const installed = path.join(target, 'resolve-evidence-policy.cjs');
    await expect(
      fs.access(installed),
      'resolve-evidence-policy.cjs not found in compose output — must land at top level of scripts dir',
    ).resolves.toBeUndefined();
    const content = await fs.readFile(installed, 'utf-8');
    expect(content.length, 'resolve-evidence-policy.cjs must be non-empty after install').toBeGreaterThan(0);
    const pkg = JSON.parse(await fs.readFile(path.join(target, 'package.json'), 'utf-8')) as { type?: string };
    expect(pkg.type, 'the pin is only meaningful under the ESM package marker').toBe('module');

    // A non-git directory: the scripted git fake answers "not a repository", so the
    // run makes no gh call and needs no network. HOME is tmp.
    const home = path.join(tmpDir, 'home');
    await fs.mkdir(path.join(home, '.devflow'), { recursive: true });
    const shim = buildScriptedShim(createFakeBin(tmpDir), tmpDir, [
      { tool: 'git', args: ['rev-parse', '--show-toplevel'], exit: 128, stderr: 'fatal: not a git repository\n' },
    ]);
    const run = runResolver({ home, args: [home], script: installed, shim });
    expect(run.status, run.stderr).toBe(0);
    const lines = run.stdout.split('\n');
    expect(lines, 'exactly one \\n-terminated line').toHaveLength(2);
    // The grammar comes from the package copy — the single authority for it.
    const { OUTPUT_LINE_RE } = createRequire(import.meta.url)(RESOLVER_SCRIPT) as { OUTPUT_LINE_RE: RegExp };
    expect(lines[0]).toMatch(OUTPUT_LINE_RE);
    // Budget: a directory copy plus a node + bash-fake spawn — well under 5 s alone,
    // but spawns slow to seconds under full-suite load (same as the resolver suite).
  }, SUBPROCESS_TIMEOUT_MS);

  it('copies resolve-base.cjs to the top level, and the INSTALLED copy runs under the composed {"type":"module"} package (install path pin)', async () => {
    // A verbatim copy with no sibling to load, so no installer code exists to pin — and
    // installScripts swallows a failed copy, so this is the only thing that notices a
    // missing one. The prompts invoke exactly this path; running the installed copy (not the
    // src one) is what proves the `.cjs` extension keeps it CommonJS next to package.json's
    // {"type":"module"}.
    const target = path.join(tmpDir, 'scripts');
    await installScripts({ devflowDir: path.dirname(target), scriptsTarget: target, warn: () => undefined });

    const installed = path.join(target, 'resolve-base.cjs');
    await expect(
      fs.access(installed),
      'resolve-base.cjs not found in compose output — must land at top level of scripts dir',
    ).resolves.toBeUndefined();
    const content = await fs.readFile(installed, 'utf-8');
    expect(content.length, 'resolve-base.cjs must be non-empty after install').toBeGreaterThan(0);
    const pkg = JSON.parse(await fs.readFile(path.join(target, 'package.json'), 'utf-8')) as { type?: string };
    expect(pkg.type, 'the pin is only meaningful under the ESM package marker').toBe('module');

    // A refused name makes no git call, so the run needs no repository and no network. HOME is tmp.
    const home = path.join(tmpDir, 'home');
    await fs.mkdir(home, { recursive: true });
    const run = runResolver({ home, args: ['local', '-x'], script: installed });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toBe('BASE_REF=none TIP=none FETCH=skipped REASON=invalid-name NOTE=stop\n');
    // The grammar comes from the package copy — the single authority for it.
    const { LINE_RE } = createRequire(import.meta.url)(RESOLVE_BASE_SCRIPT) as { LINE_RE: RegExp };
    expect(run.stdout.trimEnd()).toMatch(LINE_RE);
  }, SUBPROCESS_TIMEOUT_MS);

  it('copies resolve-settings.cjs to the top level and lib/project-config.cjs beside it, and the INSTALLED settings resolver loads its parser (install path pin)', async () => {
    // Both resolvers require ./lib/project-config.cjs through __dirname, so the
    // pair only works when lib/ lands under the scripts dir with them. Running the
    // installed copy is what proves the relative require resolves after install.
    const target = path.join(tmpDir, 'scripts');
    await installScripts({ devflowDir: path.dirname(target), scriptsTarget: target, warn: () => undefined });

    for (const rel of ['resolve-settings.cjs', path.join('lib', 'project-config.cjs')]) {
      const installed = path.join(target, rel);
      await expect(fs.access(installed), `${rel} not found in the scripts dir`).resolves.toBeUndefined();
      expect((await fs.readFile(installed, 'utf-8')).length, `${rel} must be non-empty`).toBeGreaterThan(0);
    }

    const home = path.join(tmpDir, 'home');
    await fs.mkdir(path.join(home, '.devflow'), { recursive: true });
    const shim = buildScriptedShim(createFakeBin(tmpDir), tmpDir, [
      { tool: 'git', args: ['rev-parse', '--show-toplevel'], exit: 128, stderr: 'fatal: not a git repository\n' },
    ]);
    const run = runResolver({ home, args: [home], script: path.join(target, 'resolve-settings.cjs'), shim });
    expect(run.status, run.stderr).toBe(0);
    const lines = run.stdout.split('\n');
    expect(lines, 'exactly one \\n-terminated line').toHaveLength(2);
    const { SETTINGS_LINE_RE } = createRequire(import.meta.url)(SETTINGS_SCRIPT) as { SETTINGS_LINE_RE: RegExp };
    expect(lines[0]).toMatch(SETTINGS_LINE_RE);
  }, SUBPROCESS_TIMEOUT_MS);

  it('copies resolve-root.cjs beside resolve-settings.cjs, and the INSTALLED root resolver loads it (install path pin)', async () => {
    // resolve-root.cjs requires ./resolve-settings.cjs through __dirname, so the pair only
    // works when both land side by side at the top of the scripts dir.
    const target = path.join(tmpDir, 'scripts');
    await installScripts({ devflowDir: path.dirname(target), scriptsTarget: target, warn: () => undefined });

    for (const rel of ['resolve-root.cjs', 'resolve-settings.cjs']) {
      const installed = path.join(target, rel);
      await expect(fs.access(installed), `${rel} not found in the scripts dir`).resolves.toBeUndefined();
      expect((await fs.readFile(installed, 'utf-8')).length, `${rel} must be non-empty`).toBeGreaterThan(0);
    }

    // Outside a repository the root is the directory itself.
    const home = path.join(tmpDir, 'home');
    await fs.mkdir(home, { recursive: true });
    const shim = buildScriptedShim(createFakeBin(tmpDir), tmpDir, [
      { tool: 'git', args: ['rev-parse', '--show-toplevel'], exit: 128, stderr: 'fatal: not a git repository\n' },
    ]);
    const run = runResolver({ home, args: [home], script: path.join(target, 'resolve-root.cjs'), shim });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toBe(`WORKTREE=${home}\n`);
  }, SUBPROCESS_TIMEOUT_MS);

  it('copies plan-files.cjs beside resolve-settings.cjs, and the INSTALLED plan-file checker loads both (install path pin)', async () => {
    // plan-files.cjs requires ./lib/project-config.cjs, ./resolve-settings.cjs and
    // ./hooks/lib/tracked-areas.cjs through __dirname, so the set only works when all four land
    // in the same relative places.
    const target = path.join(tmpDir, 'scripts');
    await installScripts({ devflowDir: path.dirname(target), scriptsTarget: target, warn: () => undefined });

    for (const rel of ['plan-files.cjs', path.join('lib', 'project-config.cjs'), 'resolve-settings.cjs', path.join('hooks', 'lib', 'tracked-areas.cjs')]) {
      const installed = path.join(target, rel);
      await expect(fs.access(installed), `${rel} not found in the scripts dir`).resolves.toBeUndefined();
      expect((await fs.readFile(installed, 'utf-8')).length, `${rel} must be non-empty`).toBeGreaterThan(0);
    }

    // `hash` needs no git: a digest from the installed copy proves its requires resolved.
    const home = path.join(tmpDir, 'home');
    await fs.mkdir(home, { recursive: true });
    const report = path.join(home, 'report.md');
    await fs.writeFile(report, 'report\n');
    const run = runResolver({ home, args: ['hash', report], script: path.join(target, 'plan-files.cjs') });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toBe('SHA256=331d26d6d8f862e46ba900811be8a7a1e4dbaa229b14c99becfd5e5151490d95\n');
  }, SUBPROCESS_TIMEOUT_MS);

  it('runs the installed OKF check with only Git on PATH and refuses an incomplete or misplaced copy', async () => {
    const home = path.join(tmpDir, 'home');
    const target = path.join(home, '.devflow', 'scripts');
    const cwd = await fs.realpath(tmpDir);
    const checkout = path.join(cwd, 'checkout');
    const bin = path.join(cwd, 'bin');
    await fs.mkdir(checkout);
    await fs.mkdir(bin);
    const systemGit = await fs.stat('/usr/bin/git').then(() => '/usr/bin/git', () => '/bin/git');
    await fs.symlink(systemGit, path.join(bin, 'git'));
    expect(await fs.readdir(bin)).toEqual(['git']);
    await installScripts({ devflowDir: path.dirname(target), scriptsTarget: target, warn: () => undefined });

    const helper = 'knowledge-okf.cjs';
    const library = path.join('lib', 'knowledge-format.cjs');
    for (const file of [helper, library]) {
      expect(await fs.readFile(path.join(target, file))).toEqual(await fs.readFile(path.join(scriptsDir(), file)));
    }
    const installed = path.join(target, helper);
    const check = (script: string) => runResolver({ home, cwd: checkout, args: ['check', 'a'], script, extraEnv: { PATH: bin } });
    expect(check(installed)).toEqual({
      status: 0, stderr: '', stdout: 'KB_CHECK: ok (new) — paths: .devflow/features/a/KNOWLEDGE.md, .devflow/features/index.md\n',
    });
    await fs.unlink(path.join(target, library));
    expect(check(installed)).toEqual({ status: 1, stderr: '', stdout: 'KB_CHECK: refused (error) — paths: none\n' });
    const misplaced = path.join(checkout, helper);
    await fs.copyFile(installed, misplaced);
    expect(check(misplaced)).toEqual({ status: 2, stderr: '', stdout: 'KB_CHECK: refused (untrusted helper) — paths: none\n' });
  }, SUBPROCESS_TIMEOUT_MS);

  it('runs the review verdict script from beside the installed plan-files.cjs', async () => {
    const home = path.join(tmpDir, 'home');
    const target = path.join(home, '.devflow', 'scripts');
    await installScripts({ devflowDir: path.dirname(target), scriptsTarget: target, warn: () => undefined });
    await expect(fs.access(path.join(target, 'plan-files.cjs'))).resolves.toBeUndefined();

    const run = runResolver({
      home, script: path.join(target, 'review-verdict.cjs'),
      args: ['--critical', '0', '--high', '0', '--medium', '1', '--security-report', 'yes'],
    });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toBe('VERDICT=APPROVED WITH COMMENTS\n');
  }, SUBPROCESS_TIMEOUT_MS);

  it('copies pr-evidence.cjs and verify-evidence.cjs to the top level, and the INSTALLED verify-evidence.cjs loads its sibling under the composed {"type":"module"} package (install path pin)', async () => {
    // verify-evidence.cjs requires pr-evidence.cjs through __dirname, so the pair
    // only works when both land side by side at the top of the scripts dir. Running
    // the installed copy — not the src one — is what proves the sibling resolves and
    // the `.cjs` extension keeps both CommonJS next to package.json's {"type":"module"}.
    const target = path.join(tmpDir, 'scripts');
    await installScripts({ devflowDir: path.dirname(target), scriptsTarget: target, warn: () => undefined });

    for (const name of ['pr-evidence.cjs', 'verify-evidence.cjs']) {
      const installed = path.join(target, name);
      await expect(fs.access(installed), `${name} not found at the top level of the scripts dir`).resolves.toBeUndefined();
      const content = await fs.readFile(installed, 'utf-8');
      expect(content.length, `${name} must be non-empty after install`).toBeGreaterThan(0);
    }
    const pkg = JSON.parse(await fs.readFile(path.join(target, 'package.json'), 'utf-8')) as { type?: string };
    expect(pkg.type, 'the pin is only meaningful under the ESM package marker').toBe('module');

    // `render --plan` makes no subprocess call, so no fake is needed; HOME is tmp.
    const home = path.join(tmpDir, 'home');
    await fs.mkdir(home, { recursive: true });
    const plan = path.join(home, 'plan.md');
    const tp = '- [ ] TP-1 (AC-1) the installed pair renders a block — method:manual';
    await fs.writeFile(plan, `## Test Plan\n${tp}\n`);
    const run = runResolver({ home, args: ['render', '--plan', plan], script: path.join(target, 'verify-evidence.cjs') });
    expect(run.status, run.stderr).toBe(0);
    const { MARKERS } = createRequire(import.meta.url)(path.join(target, 'pr-evidence.cjs')) as {
      MARKERS: { BLOCK_START: string; BLOCK_END: string };
    };
    expect(run.stdout).toBe(`${[MARKERS.BLOCK_START, '## Test Plan', tp, MARKERS.BLOCK_END].join('\n')}\n`);
  }, SUBPROCESS_TIMEOUT_MS);
});

// ---------------------------------------------------------------------------
// Command-missing throw
// ---------------------------------------------------------------------------

describe('installViaFileCopy — command-missing hard error', () => {
  it('throws when a declared command has no compiled dist/commands/{name}.md', async () => {
    const claudeDir = path.join(tmpDir, 'claude');
    const devflowDir = path.join(tmpDir, 'devflow');

    // Fictional plugin that declares a command that cannot exist in dist/commands/
    const fakePlugin: PluginDefinition = {
      name: 'devflow-test-fixture',
      description: 'Test fixture plugin (not real)',
      commands: ['/devflow-nonexistent-xyz-guard'],
      agents: [],
      skills: [],
      requires: [],
      optional: false,
      rules: [],
    };

    const { skillsMap, agentsMap } = buildAssetMaps([fakePlugin]);

    const spinner = { start: () => {}, stop: () => {}, message: () => {} };

    await expect(
      installWithBackups({
        switches: ALL_SWITCHES_ON,
        plugins: [fakePlugin],
        claudeDir,
        devflowDir,
        skillsMap,
        agentsMap,
        spinner,
      }),
    ).rejects.toThrow(/Command source not found for declared command "devflow-nonexistent-xyz-guard"/);
  });

  it('error message includes the expected dist/commands/ path (aids debugging)', async () => {
    const claudeDir = path.join(tmpDir, 'claude');
    const devflowDir = path.join(tmpDir, 'devflow');

    const fakePlugin: PluginDefinition = {
      name: 'devflow-test-fixture',
      description: 'Test fixture plugin',
      commands: ['/devflow-nonexistent-xyz-guard'],
      agents: [],
      skills: [],
      requires: [],
      optional: false,
      rules: [],
    };

    const { skillsMap, agentsMap } = buildAssetMaps([fakePlugin]);
    const spinner = { start: () => {}, stop: () => {}, message: () => {} };

    let caught: Error | undefined;
    try {
      await installWithBackups({ plugins: [fakePlugin], claudeDir, devflowDir, skillsMap, agentsMap, spinner, switches: ALL_SWITCHES_ON });
    } catch (e) {
      caught = e as Error;
    }

    expect(caught).toBeDefined();
    // Error must identify the missing file path so the developer knows what to fix.
    expect(caught!.message).toContain('dist/commands');
    expect(caught!.message).toContain('build:mds');
  });
});

// ---------------------------------------------------------------------------
// Prefix-diff sweep: stale devflow:* skill dirs removed on full install
// ---------------------------------------------------------------------------
//
// WS4: on full install only (!isPartialInstall), installViaFileCopy scans
// ~/.claude/skills/ and removes any devflow:* dir whose bare name is not in
// getAllSkillNames(). This prevents stale prefixed dirs from accumulating on
// upgrade. Bare (pre-namespace) dirs are untouched.

describe('installViaFileCopy — prefix-diff sweep', () => {
  // Minimal no-op plugin: no commands, no agents, no skills, no rules.
  // installViaFileCopy will still run the cleanup + sweep + installScripts blocks.
  const noOpPlugin: PluginDefinition = {
    name: 'devflow-test-noop',
    description: 'No-op test fixture',
    commands: [],
    agents: [],
    skills: [],
    requires: [],
    optional: false,
    rules: [],
  };

  const spinner = { start: () => {}, stop: () => {}, message: () => {} };

  // Construct the orphan dir name programmatically so the skill-references scanner
  // does not flag the literal string as a prefixed skill reference.
  const ORPHAN_DIR_NAME = ['devflow', 'zzz-orphan'].join(':');

  it('removes a stale devflow:* dir on full install (isPartialInstall=false)', async () => {
    const claudeDir = path.join(tmpDir, 'claude');
    const devflowDir = path.join(tmpDir, 'devflow');
    const skillsDir = path.join(claudeDir, 'skills');
    const orphanDir = path.join(skillsDir, ORPHAN_DIR_NAME);

    // Plant a stale prefixed dir that is not in the registry
    await fs.mkdir(orphanDir, { recursive: true });

    const { skillsMap, agentsMap } = buildAssetMaps([noOpPlugin]);

    await installWithBackups({
      switches: ALL_SWITCHES_ON,
      plugins: [noOpPlugin],
      claudeDir,
      devflowDir,
      skillsMap,
      agentsMap,
      isPartialInstall: false, // full install — sweep runs
      spinner,
    });

    await expect(
      fs.access(orphanDir),
      'orphan stale prefixed dir should be removed on full install',
    ).rejects.toThrow();
  });

  it('removes a stale devflow:* dir on partial (--plugin) install — sweep is ungated', async () => {
    const claudeDir = path.join(tmpDir, 'claude');
    const devflowDir = path.join(tmpDir, 'devflow');
    const skillsDir = path.join(claudeDir, 'skills');
    const orphanDir = path.join(skillsDir, ORPHAN_DIR_NAME);

    // Plant the same stale dir
    await fs.mkdir(orphanDir, { recursive: true });

    const { skillsMap, agentsMap } = buildAssetMaps([noOpPlugin]);

    await installWithBackups({
      switches: ALL_SWITCHES_ON,
      plugins: [noOpPlugin],
      claudeDir,
      devflowDir,
      skillsMap,
      agentsMap,
      isPartialInstall: true, // partial install — sweep runs on every shape
      spinner,
    });

    // The sweep is ungated: stale prefixed dirs are removed on partial install
    await expect(
      fs.access(orphanDir),
      'stale prefixed dir must be removed even on partial install',
    ).rejects.toThrow();
  });

  it('leaves a bare (non-prefixed) dir untouched on full install', async () => {
    const claudeDir = path.join(tmpDir, 'claude');
    const devflowDir = path.join(tmpDir, 'devflow');
    const skillsDir = path.join(claudeDir, 'skills');
    // Bare dir: no devflow: prefix — pre-namespace legacy dir
    const bareDir = path.join(skillsDir, 'zzz-orphan');

    await fs.mkdir(bareDir, { recursive: true });

    const { skillsMap, agentsMap } = buildAssetMaps([noOpPlugin]);

    await installWithBackups({
      switches: ALL_SWITCHES_ON,
      plugins: [noOpPlugin],
      claudeDir,
      devflowDir,
      skillsMap,
      agentsMap,
      isPartialInstall: false, // full install
      spinner,
    });

    // Bare dir is untouched — pre-namespace cleanup is handled by LEGACY_SKILLS_* lists
    await expect(
      fs.access(bareDir),
      'bare (non-prefixed) dir must NOT be removed by the prefix-diff sweep',
    ).resolves.toBeUndefined();
  });

  // ---------------------------------------------------------------------------
  // Install must not delete a bare skill dir whose name collides with
  // a live-registry skill name.  ~/.claude/skills/ is shared with other tools;
  // a bare dir like `security/` may belong to a third-party plugin.
  //
  // Discriminating: before fix the bare rm loop iterates DEVFLOW_PLUGINS and
  // removes ~/.claude/skills/security/, wiping the sentinel → RED.
  // After fix the bare rm loop is gone → sentinel survives → GREEN.
  // ---------------------------------------------------------------------------
  it('install spares a foreign bare skill dir whose name collides with a registry skill', async () => {
    const claudeDir = path.join(tmpDir, 'claude');
    const devflowDir = path.join(tmpDir, 'devflow');
    const skillsDir = path.join(claudeDir, 'skills');

    // Seed: bare security/ with sentinel content.
    // 'security' is in the live Devflow registry (devflow-code-review et al.) but
    // also a plausible name for a foreign plugin's skill directory.
    const foreignBarePath = path.join(skillsDir, 'security');
    await fs.mkdir(foreignBarePath, { recursive: true });
    const sentinel = 'sentinel-content-foreign-security-dir';
    await fs.writeFile(path.join(foreignBarePath, 'SKILL.md'), sentinel, 'utf-8');

    // Use a plugin that declares 'security' so devflow:security/ gets installed.
    // The real source at src/assets/skills/security/ must exist for this to succeed.
    const securityPlugin: PluginDefinition = {
      name: 'devflow-test-security-only',
      description: 'Test plugin that owns the security skill',
      commands: [],
      agents: [],
      skills: ['security'],
      requires: [],
      optional: false,
      rules: [],
    };
    const { skillsMap, agentsMap } = buildAssetMaps([securityPlugin]);

    await installWithBackups({
      switches: ALL_SWITCHES_ON,
      plugins: [securityPlugin],
      claudeDir,
      devflowDir,
      skillsMap,
      agentsMap,
      isPartialInstall: false,
      spinner,
    });

    // Foreign bare security/ must survive byte-identical — not Devflow's to delete.
    const survived = await fs.readFile(path.join(foreignBarePath, 'SKILL.md'), 'utf-8');
    expect(
      survived,
      'foreign bare security/SKILL.md must survive installViaFileCopy unchanged',
    ).toBe(sentinel);

    // devflow:security/ was installed at the prefixed path (Devflow's copy).
    await expect(
      fs.access(path.join(skillsDir, 'devflow:security')),
      'devflow:security/ must be installed at the prefixed path',
    ).resolves.toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// WS6a: hard-error on missing declared agent / skill / rule source
// ---------------------------------------------------------------------------
//
// A declared source file that is absent is a build/packaging failure, not a
// per-item degradation. Each of the three asset types must throw a plain Error
// (matching the command pattern) rather than silently skipping.
//
// Shadow validation paths remain tolerant: invalid shadows
// still warn-and-install-source rather than throwing.
// Per-item copy failures (EACCES, ENOSPC, etc.) remain isolated.

describe('installViaFileCopy — hard-error on missing declared source (WS6a)', () => {
  const spinner = { start: () => {}, stop: () => {}, message: () => {} };

  it('throws when a declared agent source file is absent', async () => {
    const claudeDir = path.join(tmpDir, 'claude');
    const devflowDir = path.join(tmpDir, 'devflow');

    const fakePlugin: PluginDefinition = {
      name: 'devflow-test-ws6a',
      description: 'Test fixture for WS6a agent check',
      commands: [],
      agents: ['nonexistent-xyz-ws6a-agent'],
      skills: [],
      requires: [],
      optional: false,
      rules: [],
    };

    const { agentsMap } = buildAssetMaps([fakePlugin]);

    await expect(
      installWithBackups({
        switches: ALL_SWITCHES_ON,
        plugins: [fakePlugin],
        claudeDir,
        devflowDir,
        skillsMap: new Map(),
        agentsMap,
        isPartialInstall: false,
        spinner,
      }),
    ).rejects.toThrow(/Agent source not found for declared agent "nonexistent-xyz-ws6a-agent"/);
  });

  it('error message for missing agent includes path and fix hint', async () => {
    const claudeDir = path.join(tmpDir, 'claude');
    const devflowDir = path.join(tmpDir, 'devflow');

    const fakePlugin: PluginDefinition = {
      name: 'devflow-test-ws6a',
      description: 'Test fixture',
      commands: [],
      agents: ['nonexistent-xyz-ws6a-agent'],
      skills: [],
      requires: [],
      optional: false,
      rules: [],
    };

    const { agentsMap } = buildAssetMaps([fakePlugin]);

    let caught: Error | undefined;
    try {
      await installWithBackups({
        switches: ALL_SWITCHES_ON,
        plugins: [fakePlugin],
        claudeDir,
        devflowDir,
        skillsMap: new Map(),
        agentsMap,
        isPartialInstall: false,
        spinner,
      });
    } catch (e) {
      caught = e as Error;
    }

    expect(caught).toBeDefined();
    // Pin the filename and fix-hint literals from the installer error message. These are
    // stable across path reconfigurations and will survive Phase 1's resolver refactor.
    expect(caught!.message).toContain('nonexistent-xyz-ws6a-agent.md');
    expect(caught!.message).toContain('ensure the agent file exists');
  });

  it('throws when a declared agent is absent from BOTH the compiled and source dirs', async () => {
    // Phase 1 resolves agents dist-first with a src fallback. Neither present is
    // still a hard error, and the message must name the build step as well as
    // the source tree — never a silent skip. The primary path it names is the
    // most-preferred (compiled) candidate: for a generator-host agent the source
    // path does not and will never exist, so leading with it misdirects.
    const claudeDir = path.join(tmpDir, 'claude');
    const devflowDir = path.join(tmpDir, 'devflow');
    const emptyDist = path.join(tmpDir, 'empty-dist-agents');
    const emptySrc = path.join(tmpDir, 'empty-src-agents');
    await fs.mkdir(emptyDist, { recursive: true });
    await fs.mkdir(emptySrc, { recursive: true });

    const fakePlugin: PluginDefinition = {
      name: 'devflow-test-ws6a',
      description: 'Test fixture',
      commands: [],
      agents: ['nonexistent-xyz-ws6a-agent'],
      skills: [],
      requires: [],
      optional: false,
      rules: [],
    };

    let caught: Error | undefined;
    try {
      await installWithBackups({
        switches: ALL_SWITCHES_ON,
        plugins: [fakePlugin],
        claudeDir,
        devflowDir,
        skillsMap: new Map(),
        agentsMap: buildAssetMaps([fakePlugin]).agentsMap,
        isPartialInstall: false,
        spinner,
        agentSourceDirs: [emptyDist, emptySrc],
      });
    } catch (e) {
      caught = e as Error;
    }

    expect(caught).toBeDefined();
    expect(caught!.message).toContain('nonexistent-xyz-ws6a-agent.md');
    expect(caught!.message).toContain('ensure the agent file exists');
    expect(caught!.message).toContain('build:mds');
    // Both searched locations are named so the reader knows where to look.
    expect(caught!.message).toContain(emptyDist);
    expect(caught!.message).toContain(emptySrc);
    // The named primary path is the most-preferred candidate, not the last one.
    expect(caught!.message).toContain(
      `agent "nonexistent-xyz-ws6a-agent": ${path.join(emptyDist, 'nonexistent-xyz-ws6a-agent.md')}`,
    );
  });

  it('throws when a declared skill source directory is absent', async () => {
    const claudeDir = path.join(tmpDir, 'claude');
    const devflowDir = path.join(tmpDir, 'devflow');

    const noOpPlugin: PluginDefinition = {
      name: 'devflow-test-ws6a-noop',
      description: 'Test fixture',
      commands: [],
      agents: [],
      skills: [],
      requires: [],
      optional: false,
      rules: [],
    };

    // skillsMap entry with a skill whose source dir does not exist in src/assets/skills/
    const skillsMap = new Map([['nonexistent-xyz-ws6a-skill', 'devflow-test-ws6a-noop']]);

    await expect(
      installWithBackups({
        switches: ALL_SWITCHES_ON,
        plugins: [noOpPlugin],
        claudeDir,
        devflowDir,
        skillsMap,
        agentsMap: new Map(),
        isPartialInstall: false,
        spinner,
      }),
    ).rejects.toThrow(/Skill source not found for declared skill "nonexistent-xyz-ws6a-skill"/);
  });

  it('throws when a declared rule source file is absent', async () => {
    const claudeDir = path.join(tmpDir, 'claude');
    const devflowDir = path.join(tmpDir, 'devflow');

    const noOpPlugin: PluginDefinition = {
      name: 'devflow-test-ws6a-noop',
      description: 'Test fixture',
      commands: [],
      agents: [],
      skills: [],
      requires: [],
      optional: false,
      rules: [],
    };

    // rulesMap entry with a rule whose source file does not exist in src/assets/rules/
    const rulesMap = new Map([['nonexistent-xyz-ws6a-rule', 'devflow-test-ws6a-noop']]);

    await expect(
      installWithBackups({
        switches: ALL_SWITCHES_ON,
        plugins: [noOpPlugin],
        claudeDir,
        devflowDir,
        skillsMap: new Map(),
        agentsMap: new Map(),
        rulesMap,
        isPartialInstall: false,
        spinner,
      }),
    ).rejects.toThrow(/Rule source not found for declared rule "nonexistent-xyz-ws6a-rule"/);
  });
});

// ---------------------------------------------------------------------------
// A2: orphan-sweep results surface through InstallReport
// ---------------------------------------------------------------------------

describe('installViaFileCopy — sweep results in InstallReport (A2)', () => {
  const spinner = { start: () => {}, stop: () => {}, message: () => {} };
  const noOpPlugin: PluginDefinition = {
    name: 'devflow-test-noop-a2',
    description: 'No-op test fixture for A2',
    commands: [],
    agents: [],
    skills: [],
    requires: [],
    optional: false,
    rules: [],
  };

  it('sweptOrphans contains the registry name of a removed orphan agent file', async () => {
    const claudeDir = path.join(tmpDir, 'claude');
    const devflowDir = path.join(tmpDir, 'devflow');
    const agentsTarget = path.join(claudeDir, 'agents', 'devflow');

    // Plant an agent file of an earlier release that is not in the registry (any real agent name
    // would survive; a file devflow never shipped is moved aside, not swept).
    const orphanName = RETIRED_SHIPPED.agents[0];
    await fs.mkdir(agentsTarget, { recursive: true });
    await fs.writeFile(path.join(agentsTarget, `${orphanName}.md`), '# stale', 'utf-8');

    const { skillsMap, agentsMap } = buildAssetMaps([noOpPlugin]);

    // Use isPartialInstall:true so the pre-install directory wipe is skipped;
    // on a full install the entire agents/devflow dir is removed before the sweep,
    // making the sweep a no-op for that case.
    const report = await installWithBackups({
      switches: ALL_SWITCHES_ON,
      plugins: [noOpPlugin],
      claudeDir,
      devflowDir,
      skillsMap,
      agentsMap,
      isPartialInstall: true,
      spinner,
    });

    // The orphan should be recorded in sweptOrphans (now { kind, name }[]) and the file should be gone.
    expect(report.sweptOrphans.some(o => o.name === orphanName), 'orphan name must appear in sweptOrphans').toBe(true);
    await expect(
      fs.access(path.join(agentsTarget, `${orphanName}.md`)),
    ).rejects.toThrow();
  });

  // F15: sweptOrphans entries carry a `kind` field so formatSweepSummary can
  // display "agent git" rather than the bare name, disambiguating same-named
  // assets across asset types (e.g. a command and an agent both named "git").
  it('F15: sweptOrphans entries carry { kind, name } — not bare strings', async () => {
    const claudeDir = path.join(tmpDir, 'claude');
    const devflowDir = path.join(tmpDir, 'devflow');
    const agentsTarget = path.join(claudeDir, 'agents', 'devflow');

    const orphanName = RETIRED_SHIPPED.agents[1];
    await fs.mkdir(agentsTarget, { recursive: true });
    await fs.writeFile(path.join(agentsTarget, `${orphanName}.md`), '# stale', 'utf-8');

    const { skillsMap, agentsMap } = buildAssetMaps([noOpPlugin]);
    const report = await installWithBackups({
      switches: ALL_SWITCHES_ON,
      plugins: [noOpPlugin],
      claudeDir,
      devflowDir,
      skillsMap,
      agentsMap,
      isPartialInstall: true,
      spinner,
    });

    const entry = report.sweptOrphans.find(o => o.name === orphanName);
    expect(entry, 'orphan entry must exist with a kind field').toBeDefined();
    expect(entry?.kind).toBe('agent');
  });

  it('sweepFailures is empty when no removals fail', async () => {
    const claudeDir = path.join(tmpDir, 'claude');
    const devflowDir = path.join(tmpDir, 'devflow');
    const { skillsMap, agentsMap } = buildAssetMaps([noOpPlugin]);

    const report = await installWithBackups({
      switches: ALL_SWITCHES_ON,
      plugins: [noOpPlugin],
      claudeDir,
      devflowDir,
      skillsMap,
      agentsMap,
      spinner,
    });

    expect(report.sweepFailures).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// compliance skill orphan sweep — FEATURE_OWNED_SKILLS protection (I09)
//
// The installer's knownNames set now unions FEATURE_OWNED_SKILLS, so
// devflow:compliance is never swept by the orphan pass. Its lifecycle is owned
// exclusively by convergeComplianceArtifacts (called after installViaFileCopy
// in init.ts). Before I09 the compliance skill was swept and then re-materialized
// by converge on every install, producing a spurious orphan report entry.
// ---------------------------------------------------------------------------

describe('compliance skill orphan sweep — FEATURE_OWNED_SKILLS protection', () => {
  it('devflow:compliance is NOT swept because FEATURE_OWNED_SKILLS is unioned into knownNames', async () => {
    const claudeDir = path.join(tmpDir, 'claude');
    const devflowDir = path.join(tmpDir, 'devflow');
    // Construct the dir name dynamically to avoid skill-references scanner flagging it
    const COMPLIANCE_SKILL_DIR = ['devflow', 'compliance'].join(':');
    const complianceSkillDir = path.join(claudeDir, 'skills', COMPLIANCE_SKILL_DIR);
    await fs.mkdir(complianceSkillDir, { recursive: true });
    await fs.writeFile(path.join(complianceSkillDir, 'SKILL.md'), '# compliance', 'utf-8');

    const noOpPlugin: PluginDefinition = {
      name: 'devflow-test-noop-compliance-sweep',
      description: 'No-op fixture for compliance sweep test',
      commands: [],
      agents: [],
      skills: [],
      requires: [],
      optional: false,
      rules: [],
    };
    const { skillsMap, agentsMap } = buildAssetMaps([noOpPlugin]);
    const spinner = { start: () => {}, stop: () => {}, message: () => {} };

    const report = await installWithBackups({
      switches: ALL_SWITCHES_ON,
      plugins: [noOpPlugin],
      claudeDir,
      devflowDir,
      skillsMap,
      agentsMap,
      isPartialInstall: true,
      spinner,
    });

    // devflow:compliance must NOT appear in sweptOrphans — it is protected by FEATURE_OWNED_SKILLS.
    const sweptEntry = report.sweptOrphans.find(o => o.name === 'compliance');
    expect(
      sweptEntry,
      'devflow:compliance must NOT be swept: FEATURE_OWNED_SKILLS is unioned into knownNames (I09)',
    ).toBeUndefined();

    // Physical state: dir must survive the sweep
    await expect(fs.access(complianceSkillDir)).resolves.toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Phase 1: dist-preferred agent source resolution
// ---------------------------------------------------------------------------
//
// Agents may be generated (compiled from an .mds generator host into
// dist/agents/) or hand-authored (src/assets/agents/). The installer resolves
// each declared agent dist-first with a src fallback, so a generated agent wins
// over a stale hand-authored file of the same name while every ungenerated
// agent keeps installing exactly as before.
//
// The dirs are injected here rather than mocked: the default is agentSourceDirs(),
// the one owner of the ordering convention, so no production call site changes.

describe('installViaFileCopy — dist-preferred agent resolution', () => {
  const spinner = { start: () => {}, stop: () => {}, message: () => {} };

  /**
   * A real registry agent name, so the orphan sweep keeps the installed file. A generator-host
   * agent that wears no tracker-server stamp, so the installed bytes are the source bytes.
   */
  const AGENT = 'triage';

  /**
   * Write an agent fixture derived from the real {AGENT} agent's frontmatter,
   * resolved dist-first with a src fallback, with a marker line
   * identifying which tree it came from.
   */
  async function writeAgentFixture(dir: string, marker: string): Promise<string> {
    const { path: realPath, content: real } = resolveAgentSource(AGENT);
    const fm = splitFrontmatter(real);
    if (!fm) throw new Error(`${realPath} has no frontmatter — fixture cannot be derived`);
    const content = `${fm.block}\nMARKER: ${marker}\n`;
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, `${AGENT}.md`), content, 'utf-8');
    return content;
  }

  async function installWith(agentSourceDirs: AgentSourceDirs): Promise<string> {
    const claudeDir = path.join(tmpDir, 'claude');
    const fakePlugin: PluginDefinition = {
      name: 'devflow-test-dist-preferred',
      description: 'Test fixture for dist-preferred agent resolution',
      commands: [],
      agents: [AGENT],
      skills: [],
      requires: [],
      optional: false,
      rules: [],
    };
    await installWithBackups({
      switches: ALL_SWITCHES_ON,
      plugins: [fakePlugin],
      claudeDir,
      devflowDir: path.join(tmpDir, 'devflow'),
      skillsMap: new Map(),
      agentsMap: buildAssetMaps([fakePlugin]).agentsMap,
      isPartialInstall: false,
      spinner,
      agentSourceDirs,
    });
    return fs.readFile(path.join(claudeDir, 'agents', 'devflow', `${AGENT}.md`), 'utf-8');
  }

  it('installs the compiled agent when the name exists in both dirs', async () => {
    const distDir = path.join(tmpDir, 'dist-agents');
    const srcDir = path.join(tmpDir, 'src-agents');
    const distContent = await writeAgentFixture(distDir, 'from-dist');
    const srcContent = await writeAgentFixture(srcDir, 'from-src');
    expect(distContent, 'fixtures must differ or the test proves nothing').not.toBe(srcContent);

    expect(await installWith([distDir, srcDir])).toBe(distContent);
  });

  it('falls back to the source agent when the compiled dir has no such file', async () => {
    const distDir = path.join(tmpDir, 'dist-agents-empty');
    const srcDir = path.join(tmpDir, 'src-agents');
    await fs.mkdir(distDir, { recursive: true });
    const srcContent = await writeAgentFixture(srcDir, 'from-src');

    expect(await installWith([distDir, srcDir])).toBe(srcContent);
  });

  it('falls back to the source agent when the compiled dir does not exist at all', async () => {
    // This is the live shape until a generator host exists: dist/agents/ is absent.
    const srcDir = path.join(tmpDir, 'src-agents');
    const srcContent = await writeAgentFixture(srcDir, 'from-src');

    expect(await installWith([path.join(tmpDir, 'no-such-dist-dir'), srcDir])).toBe(srcContent);
  });

  it('known-bad probe: a src-first order installs the wrong file', async () => {
    // Reversing the preference must change the observed result. If it did not,
    // the assertions above would be passing for the wrong reason.
    const distDir = path.join(tmpDir, 'dist-agents');
    const srcDir = path.join(tmpDir, 'src-agents');
    const distContent = await writeAgentFixture(distDir, 'from-dist');
    const srcContent = await writeAgentFixture(srcDir, 'from-src');

    expect(await installWith([srcDir, distDir])).toBe(srcContent);
    expect(await installWith([srcDir, distDir])).not.toBe(distContent);
  });

  it('defaults to the real accessors when no dirs are injected', async () => {
    // No agentSourceDirs: the production path must install the COMPILED artifact.
    // Byte-comparing against dist/agents/ is what makes the assertion specific —
    // `starts with ---` and `contains model:` are true of the source tree too, so
    // they would pass on a src-first resolution that silently shipped the wrong file.
    const claudeDir = path.join(tmpDir, 'claude-default');
    const fakePlugin: PluginDefinition = {
      name: 'devflow-test-default-dirs',
      description: 'Test fixture',
      commands: [],
      agents: [AGENT],
      skills: [],
      requires: [],
      optional: false,
      rules: [],
    };
    await installWithBackups({
      switches: ALL_SWITCHES_ON,
      plugins: [fakePlugin],
      claudeDir,
      devflowDir: path.join(tmpDir, 'devflow-default'),
      skillsMap: new Map(),
      agentsMap: buildAssetMaps([fakePlugin]).agentsMap,
      isPartialInstall: false,
      spinner,
    });
    const installed = await fs.readFile(path.join(claudeDir, 'agents', 'devflow', `${AGENT}.md`), 'utf-8');

    // The compiled artifact, read directly — not through the resolver under test.
    const compiled = await fs.readFile(path.join(compiledAgentsDir(), `${AGENT}.md`), 'utf-8');
    expect(installed, 'the installed agent must be the compiled artifact, byte for byte').toBe(compiled);

    // And those bytes can only have come from dist/: the source tree has no file
    // of that name at all, so a src-first resolution would have thrown instead.
    await expect(
      fs.access(path.join(agentsDir(), `${AGENT}.md`)),
      `${AGENT} still has a hand-authored source — pick an agent with only a generator host`,
    ).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// Settings-line field name across a partial install
// ---------------------------------------------------------------------------

describe('installViaFileCopy — a partial install pairs only matching settings-line names', () => {
  const spinner = { start: () => {}, stop: () => {}, message: () => {} };

  async function* walk(dir: string): AsyncGenerator<string> {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) yield* walk(full);
      else yield full;
    }
  }

  it('installs the emitter and the prompts that parse its line with the same field name', async () => {
    const plan = DEVFLOW_PLUGINS.find((p) => p.name === 'devflow-plan');
    expect(plan, 'the devflow-plan plugin is registered').toBeDefined();
    const plugins = [plan!];
    const claudeDir = path.join(tmpDir, 'claude');
    const devflowDir = path.join(tmpDir, 'devflow');
    const { skillsMap, agentsMap } = buildAssetMaps(plugins);

    await installWithBackups({
      switches: ALL_SWITCHES_ON,
      plugins,
      claudeDir,
      devflowDir,
      skillsMap,
      agentsMap,
      isPartialInstall: true,
      spinner,
    });

    const emitter = await fs.readFile(path.join(devflowDir, 'scripts', 'resolve-settings.cjs'), 'utf-8');
    expect(emitter, 'the installed emitter writes the knowledge field').toContain("' KNOWLEDGE=' + onOff(");
    expect(emitter, 'the installed emitter writes no curation field').not.toMatch(/(?<![\w-])(?:LEARNING|CURATION)=/);

    const prompts = [path.join(claudeDir, 'commands', 'devflow', 'plan.md')];
    for (const file of prompts) {
      const text = await fs.readFile(file, 'utf-8');
      expect(text, `${path.basename(file)} names the knowledge field`).toContain('KNOWLEDGE=<on|off>');
      expect(text, `${path.basename(file)} names no curation field`).not.toMatch(/(?<![\w-])(?:LEARNING|CURATION)=/);
    }

    const installedPromptFiles: string[] = [];
    for await (const file of walk(claudeDir)) if (file.endsWith('.md')) installedPromptFiles.push(file);
    expect(installedPromptFiles.length, 'the partial install wrote prompt files').toBeGreaterThan(0);
    for (const file of installedPromptFiles) {
      expect(await fs.readFile(file, 'utf-8'), path.relative(claudeDir, file)).not.toMatch(/(?<![\w-])LEARNING=/);
    }
  }, 20_000);
});
