import { execFileSync } from 'node:child_process';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as p from '@clack/prompts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { saveAgentMapping } from '../src/core/agent-models.js';
import { writeManifest } from '../src/core/manifest.js';
import { writeAppliedMigrations } from '../src/core/migrations.js';
import { buildProxyState, writeProxyState } from '../src/core/proxy-state.js';
import { applyTrackerSentinel } from '../src/core/tracker.js';
import { saveConfig } from '../src/hud/config.js';
import { persistSessionCost } from '../src/hud/cost-history.js';
import { seedRuleShadow } from '../src/cli/commands/rules.js';
import { runSkillsAction } from '../src/cli/commands/skills.js';
import { installScripts } from '../src/targets/claude-code/installer.js';
import { makeManifest, sandboxEnv } from './helpers.js';
import { assertTempHome } from './setup/home-isolation.js';

vi.mock('@clack/prompts', { spy: true });

const writableMessage = 'The Devflow folder allows group or other write access. Run `chmod go-w ~/.devflow`. Run the command again.';
let home: string;
let root: string;
let cwd: string;
let umask: number;
let exitCode: typeof process.exitCode;

beforeEach(() => {
  vi.resetModules();
  vi.spyOn(p.log, 'error').mockImplementation(() => undefined);
  home = mkdtempSync(join(tmpdir(), 'proxy-machine-root-'));
  assertTempHome(home);
  root = join(home, '.devflow');
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  cwd = process.cwd();
  process.chdir(home);
  umask = process.umask(0o002);
  exitCode = process.exitCode;
  process.exitCode = 0;
});

afterEach(() => {
  process.exitCode = exitCode;
  process.umask(umask);
  process.chdir(cwd);
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const disabledState = buildProxyState({
  enabled: false, port: 4141, binPath: null, configPath: null, devflowVersion: null, nodePath: null, cliPath: null,
});

it.each([
  ['manifest', () => writeManifest(root, makeManifest()), 'manifest.json'],
  ['migrations', () => writeAppliedMigrations(root, []), 'migrations.json'],
  ['proxy state', () => writeProxyState(root, disabledState), 'proxy.json'],
  ['agent mapping', () => saveAgentMapping(root, { version: 1, agents: {} }), 'agent-models.json'],
  ['tracker sentinel', () => applyTrackerSentinel(root, 'jira'), '.tracker.enabled'],
  ['HUD config', () => saveConfig({ enabled: true }), 'hud.json'],
  ['HUD costs', () => persistSessionCost('session', 1, home), 'costs/sessions/session.json'],
  ['rule shadow', () => seedRuleShadow('quality', join(root, 'rules', 'quality.md'), home, root), 'rules/quality.md'],
  ['skill shadow', () => runSkillsAction('shadow', 'rust'), 'skills/rust/SKILL.md'],
  ['installer scripts', () => installScripts({ devflowDir: root, scriptsTarget: join(root, 'scripts'), warn: () => undefined }), 'scripts/package.json'],
] as const)('creates a private machine folder for %s under umask 002', async (_name, write, output) => {
  await write();

  expect(lstatSync(join(root, output)).isFile()).toBe(true);
  expect(lstatSync(root).mode & 0o777).toBe(0o700);
});

it('creates a private machine folder when it saves global curation options under umask 002', async () => {
  vi.spyOn(p, 'select').mockResolvedValueOnce('sonnet').mockResolvedValueOnce('global');
  vi.spyOn(p, 'confirm').mockResolvedValueOnce(false);
  const { curationCommand } = await import('../src/cli/commands/curation.js');

  await curationCommand.parseAsync(['--configure'], { from: 'user' });

  expect(lstatSync(join(root, 'curation.json')).isFile()).toBe(true);
  expect(lstatSync(root).mode & 0o777).toBe(0o700);
});

it.each([
  ['log-paths', 'devflow_log_dir', '/fixture', 'logs/fixture'],
  ['debug-trace', 'devflow_debug_init', 'fixture', 'logs'],
])('creates a private machine folder for %s under umask 002', (script, run, arg, logs) => {
  const hook = fileURLToPath(new URL(`../src/assets/scripts/hooks/${script}`, import.meta.url));
  execFileSync('/bin/bash', ['-c', 'source "$1"; "$2" "$3"', '--', hook, run, arg], {
    env: sandboxEnv(home, { DEVFLOW_HOOK_DEBUG: '1' }),
    timeout: 5_000,
  });

  expect(lstatSync(join(root, logs)).isDirectory()).toBe(true);
  expect(lstatSync(root).mode & 0o777).toBe(0o700);
});

async function disableProxy(): Promise<void> {
  const { proxyCommand } = await import('../src/cli/commands/proxy.js');
  await proxyCommand.parseAsync(['--disable'], { from: 'user' });
}

it('creates a private machine folder and disables routing under umask 002', async () => {
  await disableProxy();

  expect(lstatSync(root).mode & 0o777).toBe(0o700);
  expect(readFileSync(join(root, 'proxy.json'), 'utf8')).toContain('"enabled": false');
  expect(process.exitCode).toBe(0);
});

it('explains how to fix a writable machine folder without changing it on disable', async () => {
  mkdirSync(root);

  await disableProxy();

  expect(p.log.error).toHaveBeenCalledWith(writableMessage);
  expect(process.exitCode).toBe(1);
  expect(lstatSync(root).mode & 0o777).toBe(0o775);
  expect(readdirSync(root)).toEqual([]);
});

it.each([
  ['writable machine folder', () => chmodSync(root, 0o775), 'Run `chmod go-w ~/.devflow`'],
  ['malformed lock holder', () => {
    const lock = join(root, '.proxy-update.lock');
    mkdirSync(lock, { mode: 0o700 });
    writeFileSync(join(lock, 'holder'), 'invalid', { mode: 0o600 });
  }, 'Devflow cannot verify the update lock.'],
] as const)('reports the installed files and how to retry when init refuses a %s', async (_name, seed, reason) => {
  mkdirSync(root, { mode: 0o700 });
  mkdirSync(join(home, '.claude'));
  seed();
  const { initCommand } = await import('../src/cli/commands/init.js');

  await initCommand.parseAsync([
    '--recommended', '--plugin', 'implement', '--security', 'user', '--no-compliance', '--no-ambient',
    '--no-memory', '--no-curation', '--no-knowledge', '--no-rules', '--no-hud', '--no-proxy',
  ], { from: 'user' });

  expect(lstatSync(join(home, '.claude', 'settings.json')).isFile()).toBe(true);
  expect(lstatSync(join(home, '.claude', 'commands', 'devflow', 'implement.md')).isFile()).toBe(true);
  expect(process.exitCode).toBe(1);
  const errors = vi.mocked(p.log.error).mock.calls.flat().join('\n');
  expect(errors).toContain(reason);
  expect(errors).toContain('Devflow installed files. Run `devflow init` again to finish.');
  expect(errors).not.toContain('No change was made');
});
