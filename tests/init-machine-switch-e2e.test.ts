/**
 * End-to-end: knowledge is a MACHINE-WIDE feature (#378, D-FEATURES-NARROW-ONLY).
 * `devflow init --[no-]knowledge` and `devflow knowledge --enable/--disable` write
 * the one switch — `features.knowledge` in ~/.devflow/manifest.json; a
 * repository's `features` can only narrow it, never widen it. The retired
 * per-repo top-level keys decide nothing, and init's next config write drops them.
 *
 * These drive the REAL compiled CLI, so the assertion is about what a user's
 * machine actually runs.
 *
 * Every spawn gets its env from the shared `sandboxEnv(tmpHome)` — an
 * allowlist with HOME pinned to a temp dir, so no inherited DEVFLOW_DIR or
 * CLAUDE_* redirect reaches the child — and the helper asserts that HOME is not a
 * real home before a run can start. Requires a build (`npm run build`).
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync, execFileSync } from 'child_process';
import { promises as fs, existsSync, readFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { requireBuiltCli, sandboxEnv } from './helpers.js';
import { systemManagedSettingsAtRisk } from './helpers/managed-settings.js';
import { useWarmFakeExecutables } from './helpers/warm-fake-executable.js';
import { hasHudStatusLine } from '../src/cli/commands/hud.js';
import { addProxyHooks, applyProxyEnv, hasProxyHooks } from '../src/cli/commands/proxy.js';
import { writeProxyState, buildProxyState, DEFAULT_PROXY_PORT } from '../src/core/proxy-state.js';
import { DEVFLOW_HISTORICAL_DENY } from '../src/targets/claude-code/post-install.js';
import type { Settings } from '../src/targets/claude-code/hooks.js';

const CLI = requireBuiltCli();
const writeFakeExecutable = useWarmFakeExecutables();

/** One CLI spawn under load runs well past vitest's 5 s default. */
const SUBPROCESS_TIMEOUT_MS = 60_000;
/** Tests that chain several init runs get a budget of several spawns. */
const MULTI_RUN_TIMEOUT_MS = 4 * SUBPROCESS_TIMEOUT_MS;

let tmpHome: string;
let repoA: string;
let repoB: string;
let nonGit: string;

const devflowDir = (): string => path.join(tmpHome, '.devflow');
const claudeDir = (): string => path.join(tmpHome, '.claude');
const fakeBin = (): string => path.join(tmpHome, 'bin');
const childEnv = (): NodeJS.ProcessEnv => sandboxEnv(tmpHome, { PATH: `${fakeBin()}${path.delimiter}${process.env.PATH ?? ''}` });

function runCli(cwd: string, ...args: string[]): { status: number | null; out: string } {
  const result = spawnSync('node', [CLI, ...args], {
    encoding: 'utf-8',
    timeout: SUBPROCESS_TIMEOUT_MS,
    cwd,
    env: childEnv(),
  });
  if (result.error) throw result.error;
  return { status: result.status, out: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

function runInit(cwd: string, ...args: string[]): string {
  const { status, out } = runCli(cwd, 'init', ...args);
  expect(status, `init ${args.join(' ')} failed:\n${out}`).toBe(0);
  return out;
}

async function readManifestRaw(): Promise<string> {
  return fs.readFile(path.join(devflowDir(), 'manifest.json'), 'utf-8');
}

async function readManifestFeatures(): Promise<Record<string, unknown>> {
  return (JSON.parse(await readManifestRaw()) as { features: Record<string, unknown> }).features;
}

async function readRepoConfig(repo: string): Promise<Record<string, unknown>> {
  return JSON.parse(await fs.readFile(path.join(repo, '.devflow', 'config.json'), 'utf-8')) as Record<string, unknown>;
}

async function writeRepoConfig(repo: string, body: Record<string, unknown>): Promise<void> {
  await fs.mkdir(path.join(repo, '.devflow'), { recursive: true });
  await fs.writeFile(path.join(repo, '.devflow', 'config.json'), JSON.stringify(body), 'utf-8');
}

/** The retired per-repo switches, as a pre-#378 init or toggle left them. */
const STALE_OFF = { memory: false, learning: false, knowledge: false, reviewPublication: 'auto' } as const;
const STALE_ON = { memory: true, learning: true, knowledge: true, reviewPublication: 'auto' } as const;

async function readSettings(): Promise<string> {
  return fs.readFile(path.join(claudeDir(), 'settings.json'), 'utf-8');
}

beforeEach(async () => {
  tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'df-switch-home-'));
  repoA = await fs.mkdtemp(path.join(os.tmpdir(), 'df-switch-repoA-'));
  repoB = await fs.mkdtemp(path.join(os.tmpdir(), 'df-switch-repoB-'));
  nonGit = await fs.mkdtemp(path.join(os.tmpdir(), 'df-switch-nongit-'));
  // Init needs a Claude Code config directory. The stub permits no model run.
  await fs.mkdir(claudeDir(), { recursive: true });
  await fs.mkdir(fakeBin(), { recursive: true });
  writeFakeExecutable(path.join(fakeBin(), 'claude'), '#!/bin/bash\nif [ "$1" = --version ]; then printf "2.1.0 (Claude Code)\\n"; else exit 1; fi\n');
  execFileSync('git', ['init', '-q'], { cwd: repoA, env: childEnv() });
  execFileSync('git', ['init', '-q'], { cwd: repoB, env: childEnv() });
});

afterEach(async () => {
  for (const dir of [tmpHome, repoA, repoB, nonGit]) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// init is the machine-wide switch
// ─────────────────────────────────────────────────────────────────────────────

describe('init --no-<feature> switches the feature off in every project', () => {
  it('knowledge: a second repo reads it as off, and init --knowledge restores every repo', async () => {
    // Repo B carries the stale `true` an earlier init wrote — the reported case.
    await writeRepoConfig(repoB, STALE_ON);

    runInit(repoA, '--recommended', '--no-knowledge');
    expect((await readManifestFeatures()).knowledge).toBe(false);
    // The status of a repo whose config still says true reports the truth.
    expect(runCli(repoB, 'knowledge', '--status').out).toContain('Status: disabled');

    // Turning it back on from ANOTHER directory restores every repo.
    runInit(nonGit, '--recommended', '--knowledge');
    expect((await readManifestFeatures()).knowledge).toBe(true);
    expect(runCli(repoB, 'knowledge', '--status').out).toContain('Status: enabled');
  }, MULTI_RUN_TIMEOUT_MS);

  it('a re-init keeps the machine-wide choice even from a repo whose config says true', async () => {
    runInit(repoA, '--recommended', '--no-knowledge');
    await writeRepoConfig(repoB, STALE_ON);

    // A plain re-init (an upgrade, say) from repo B must not flip the switch back.
    runInit(repoB, '--recommended');
    expect(await readManifestFeatures()).toMatchObject({ knowledge: false, memory: false });
  }, MULTI_RUN_TIMEOUT_MS);

  it('a stale repo config saying false switches nothing off, and init drops it', async () => {
    runInit(repoA, '--recommended');
    await writeRepoConfig(repoB, { ...STALE_OFF, tracker: 'jira' });

    // The stale per-repo false decides nothing.
    expect(runCli(repoB, 'knowledge', '--status').out).toContain('Status: enabled');

    // A re-init from repo B does not turn anything off machine-wide, and its
    // managed write drops the retired keys while keeping the repo's own facts.
    runInit(repoB, '--recommended');
    expect(await readManifestFeatures()).toMatchObject({ memory: false, knowledge: true });
    expect(await readRepoConfig(repoB)).toEqual({ reviewPublication: 'auto', tracker: 'jira' });
  }, MULTI_RUN_TIMEOUT_MS);
});

// ─────────────────────────────────────────────────────────────────────────────
// The feature commands are the same machine-wide switch
// ─────────────────────────────────────────────────────────────────────────────

describe('devflow knowledge --enable/--disable is machine-wide', () => {
  it('knowledge --disable / --enable flip the machine-wide switch from any repo', async () => {
    runInit(repoA, '--recommended');

    expect(runCli(repoB, 'knowledge', '--disable').status).toBe(0);
    expect((await readManifestFeatures()).knowledge).toBe(false);
    expect(runCli(repoA, 'knowledge', '--status').out).toContain('Status: disabled');

    expect(runCli(repoA, 'knowledge', '--enable').status).toBe(0);
    expect((await readManifestFeatures()).knowledge).toBe(true);
    expect(runCli(repoB, 'knowledge', '--status').out).toContain('Status: enabled');
  }, MULTI_RUN_TIMEOUT_MS);

  it('the command never writes a repo config', async () => {
    runInit(repoA, '--recommended');
    const body = JSON.stringify({ ...STALE_ON, tracker: 'linear' });
    await fs.mkdir(path.join(repoB, '.devflow'), { recursive: true });
    await fs.writeFile(path.join(repoB, '.devflow', 'config.json'), body, 'utf-8');

    for (const args of [['knowledge', '--disable'], ['knowledge', '--enable']]) {
      expect(runCli(repoB, ...args).status).toBe(0);
    }
    expect(await fs.readFile(path.join(repoB, '.devflow', 'config.json'), 'utf-8')).toBe(body);
  }, MULTI_RUN_TIMEOUT_MS);
});

// ─────────────────────────────────────────────────────────────────────────────
// Older manifests: absent keys and the legacy `kb` key
// ─────────────────────────────────────────────────────────────────────────────

/** Rewrite the installed manifest's features: drop `remove`, then merge `set`. */
async function editManifestFeatures(remove: string[], set: Record<string, unknown> = {}): Promise<void> {
  const manifest = JSON.parse(await readManifestRaw()) as { features: Record<string, unknown> };
  const features = Object.fromEntries(Object.entries(manifest.features).filter(([k]) => !remove.includes(k)));
  await fs.writeFile(
    path.join(devflowDir(), 'manifest.json'),
    JSON.stringify({ ...manifest, features: { ...features, ...set } }, null, 2),
    'utf-8',
  );
}

async function editManifestVersion(version: string): Promise<void> {
  const manifest = JSON.parse(await readManifestRaw()) as Record<string, unknown>;
  await fs.writeFile(path.join(devflowDir(), 'manifest.json'), JSON.stringify({ ...manifest, version }, null, 2), 'utf-8');
}

describe('older manifests agree with the runtime gates', () => {
  it('a manifest without the knowledge key: a plain re-init keeps it enabled (D-FEATURES-ABSENT-ON)', async () => {
    runInit(repoA, '--recommended');
    await editManifestFeatures(['knowledge']);
    // The status already reads the absent key as on…
    expect(runCli(repoA, 'knowledge', '--status').out).toContain('Status: enabled');

    // …so a plain re-init (an upgrade) must record it on, not seed it off.
    runInit(repoA, '--recommended');
    expect((await readManifestFeatures()).knowledge).toBe(true);
  }, MULTI_RUN_TIMEOUT_MS);

  it('a manifest holding only the legacy kb:false: knowledge --status reports disabled (D-KNOWLEDGE-LEGACY-KB)', async () => {
    runInit(repoA, '--recommended');
    await editManifestFeatures(['knowledge'], { kb: false });
    expect(runCli(repoB, 'knowledge', '--status').out).toContain('Status: disabled');

    // An explicit knowledge value wins over the legacy key.
    await editManifestFeatures([], { knowledge: true });
    expect(runCli(repoB, 'knowledge', '--status').out).toContain('Status: enabled');
  }, MULTI_RUN_TIMEOUT_MS);
});

// ─────────────────────────────────────────────────────────────────────────────
// TP-7 — --hud-only over a full install
// ─────────────────────────────────────────────────────────────────────────────

describe('init --hud-only over a full install (D-HUD-ONLY-PRESERVE)', () => {
  it('keeps every prior manifest value and only turns the HUD on', async () => {
    runInit(repoA, '--recommended', '--no-hud');
    await editManifestFeatures([], { curation: true, learning: false, decisions: true });
    const prior = JSON.parse(await readManifestRaw()) as Record<string, unknown> & { features: Record<string, unknown> };
    expect(prior.features.hud).toBe(false);
    expect(prior.features).toMatchObject({ curation: true, learning: false, decisions: true });

    runInit(repoA, '--hud-only');
    const after = JSON.parse(await readManifestRaw()) as Record<string, unknown> & { features: Record<string, unknown> };

    expect(after.features).toEqual({ ...prior.features, hud: true });
    expect(after.plugins).toEqual(prior.plugins);
    expect(after.version).toBe(prior.version);
    expect(after.installedAt).toBe(prior.installedAt);
  }, MULTI_RUN_TIMEOUT_MS);

  it('prints one skew line when the recorded version differs from the running one, in either direction', async () => {
    const running = (JSON.parse(readFileSync(path.join(import.meta.dirname, '..', 'package.json'), 'utf-8')) as { version: string }).version;
    runInit(repoA, '--recommended');
    for (const recorded of ['0.0.1', '999.0.0']) {
      await editManifestVersion(recorded);
      const out = runInit(repoA, '--hud-only');
      const lines = out.split('\n').filter((line) => line.includes('--hud-only refreshed only the scripts'));
      expect(lines, `expected one skew line for recorded ${recorded}`).toHaveLength(1);
      expect(lines[0]).toContain(`devflow ${recorded}`);
      expect(lines[0]).toContain(`CLI is ${running}`);
      expect(lines[0]).toContain('run `devflow init` to update the prompts.');
      // --hud-only reinstalls no plugin, so the recorded version stays as it was.
      expect((JSON.parse(await readManifestRaw()) as { version: string }).version).toBe(recorded);
    }
  }, MULTI_RUN_TIMEOUT_MS);

  it('prints no skew line when the recorded version matches the running one', async () => {
    runInit(repoA, '--recommended');
    expect(runInit(repoA, '--hud-only')).not.toContain('--hud-only refreshed only the scripts');
  }, MULTI_RUN_TIMEOUT_MS);

  it('prints no skew line over a fresh machine', () => {
    expect(runInit(repoA, '--hud-only')).not.toContain('--hud-only refreshed only the scripts');
  }, MULTI_RUN_TIMEOUT_MS);

  it('keeps a stored gate level, null included', async () => {
    runInit(repoA, '--recommended');
    for (const value of ['lean', 'Lean', null]) {
      await editManifestFeatures([], { gateLevel: value });
      runInit(repoA, '--hud-only');
      const features = await readManifestFeatures();
      expect(Object.hasOwn(features, 'gateLevel'), `expected ${JSON.stringify(value)} to be kept`).toBe(true);
      expect(features.gateLevel).toBe(value);
    }
  }, MULTI_RUN_TIMEOUT_MS);

  it('a fresh --hud-only install still records only the HUD', async () => {
    runInit(repoA, '--hud-only');
    const features = await readManifestFeatures();
    expect(features).toMatchObject({ hud: true, ambient: false, memory: false, rules: false, proxy: false });
    expect(JSON.parse(await readManifestRaw()).plugins).toEqual([]);
  }, MULTI_RUN_TIMEOUT_MS);
});

describe('init preserves the HUD forecast choice', () => {
  it.each([
    ['--recommended', true],
    ['--recommended', false],
    ['--hud-only', true],
    ['--hud-only', false],
  ] as const)('%s keeps forecast: %s', async (mode, forecast) => {
    runInit(repoA, '--recommended', '--hud');
    const configPath = path.join(devflowDir(), 'hud.json');
    await fs.writeFile(configPath, JSON.stringify({ enabled: false, detail: true, forecast }));

    runInit(repoA, mode);

    const config: unknown = JSON.parse(await fs.readFile(configPath, 'utf-8'));
    expect(config).toEqual({ enabled: true, detail: true, forecast });
  }, MULTI_RUN_TIMEOUT_MS);
});

// ─────────────────────────────────────────────────────────────────────────────
// TP-8/TP-9 — on→off re-init transitions converge every artifact
// ─────────────────────────────────────────────────────────────────────────────

describe('init on→off re-init transitions', () => {
  it('HUD, rules and knowledge all turn off on re-init', async () => {
    runInit(repoA, '--recommended', '--hud', '--rules', '--knowledge');
    const on = await readSettings();
    expect(hasHudStatusLine(on)).toBe(true);
    expect(existsSync(path.join(claudeDir(), 'rules', 'devflow'))).toBe(true);
    expect((await readManifestFeatures()).knowledge).toBe(true);

    runInit(repoA, '--recommended', '--no-hud', '--no-rules', '--no-knowledge');
    const off = await readSettings();
    expect(hasHudStatusLine(off)).toBe(false);
    expect(existsSync(path.join(claudeDir(), 'rules', 'devflow'))).toBe(false);
    expect(await readManifestFeatures()).toMatchObject({
      ambient: false, memory: false, hud: false, rules: false, knowledge: false,
    });
    // init never writes a feature switch into the per-repo config (D-FEATURES-NARROW-ONLY).
    expect(await readRepoConfig(repoA)).toEqual({ reviewPublication: 'auto' });
    expect(runCli(repoA, 'knowledge', '--status').out).toContain('Status: disabled');
    expect(JSON.parse(await fs.readFile(path.join(devflowDir(), 'hud.json'), 'utf-8')).enabled).toBe(false);
  }, MULTI_RUN_TIMEOUT_MS);

  // No env seam exists for the managed-settings path (deliberately — sudo writes
  // run against it), so a `none` re-init here reaches the REAL system file when it
  // holds Devflow entries: the direct attempt rewrites that file or, when nothing
  // else is left in it, unlinks it. That attempt fails EACCES only while neither
  // the file nor its directory is writable by this process, and with no TTY no
  // sudo is tried — so the test runs only then, and never as root
  // (D-TESTS-NO-SYSTEM-MANAGED, tests/helpers/managed-settings.ts). The managed
  // arm is pinned structurally in init-machine-switch.test.ts and by the
  // injected-path unit tests.
  it.skipIf(systemManagedSettingsAtRisk())('security: a `--security none` re-init over a user-mode install strips every Devflow deny entry', async () => {
    runInit(repoA, '--recommended', '--security', 'user');
    const devflowDeny = (json: string): string[] =>
      ((JSON.parse(json) as { permissions?: { deny?: string[] } }).permissions?.deny ?? [])
        .filter((e) => DEVFLOW_HISTORICAL_DENY.has(e));
    // Non-vacuity: the user-mode install really wrote the deny list.
    expect(devflowDeny(await readSettings()).length).toBeGreaterThan(0);
    expect((await readManifestFeatures()).security).toBe('user');

    runInit(repoA, '--recommended', '--security', 'none');
    expect(devflowDeny(await readSettings())).toEqual([]);
    expect((await readManifestFeatures()).security).toBe('none');
  }, MULTI_RUN_TIMEOUT_MS);

  it('a plain `init --no-proxy` over a proxy-on install removes the hooks, the env and the manifest flag', async () => {
    runInit(repoA, '--recommended');
    // Seed the proxy-on state init would have written (the preflight cannot pass
    // in a sandbox): hooks + ANTHROPIC_BASE_URL + proxy.json + manifest flag.
    const settings = JSON.parse(await readSettings()) as Settings;
    addProxyHooks(settings, devflowDir());
    await fs.writeFile(
      path.join(claudeDir(), 'settings.json'),
      applyProxyEnv(JSON.stringify(settings), DEFAULT_PROXY_PORT),
      'utf-8',
    );
    const written = await writeProxyState(devflowDir(), buildProxyState({
      enabled: true, port: DEFAULT_PROXY_PORT, binPath: null, configPath: null, devflowVersion: null, nodePath: null, cliPath: null,
    }));
    expect(written.ok).toBe(true);
    const manifest = JSON.parse(await readManifestRaw()) as { features: Record<string, unknown> };
    manifest.features.proxy = true;
    await fs.writeFile(path.join(devflowDir(), 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf-8');
    // Non-vacuous: the on state is really there.
    expect(hasProxyHooks(await readSettings())).toBe(true);
    expect(await readSettings()).toContain('ANTHROPIC_BASE_URL');

    runInit(repoA, '--no-proxy');
    const off = await readSettings();
    expect(hasProxyHooks(off)).toBe(false);
    expect(off).not.toContain('ANTHROPIC_BASE_URL');
    expect((await readManifestFeatures()).proxy).toBe(false);
  }, MULTI_RUN_TIMEOUT_MS);
});
