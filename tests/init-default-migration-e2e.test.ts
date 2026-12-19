import { spawnSync } from 'child_process';
import { existsSync, promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ROOT, requireBuiltCli, sandboxEnv } from './helpers.js';
import { useWarmFakeExecutables } from './helpers/warm-fake-executable.js';

const CLI = requireBuiltCli();
const writeFakeExecutable = useWarmFakeExecutables();
const SUBPROCESS_TIMEOUT_MS = 60_000;
const SCENARIO_TIMEOUT_MS = 4 * SUBPROCESS_TIMEOUT_MS;
const OFF_DEFAULTS = { ambient: false, curation: false, learning: false, knowledge: true, memory: false };
const ALL_ON_FLAGS = [
  '--recommended', '--ambient', '--curation', '--memory', '--hud', '--knowledge',
  '--rules', '--behavior', '--compliance', 'gdpr', '--no-proxy',
] as const;

let home: string;
let repo: string;

const claudeDir = (): string => path.join(home, '.claude');
const devflowDir = (): string => path.join(home, '.devflow');
const settingsFile = (): string => path.join(claudeDir(), 'settings.json');
const manifestFile = (): string => path.join(devflowDir(), 'manifest.json');
const agentFile = (name: string): string => path.join(claudeDir(), 'agents', 'devflow', `${name}.md`);
const hookFile = (name: string): string => path.join(devflowDir(), 'scripts', 'hooks', name);
const childEnv = (): NodeJS.ProcessEnv => sandboxEnv(home, {
  PATH: `${path.join(home, 'bin')}${path.delimiter}${process.env.PATH ?? ''}`,
});

function runCli(cwd: string, ...args: string[]): { status: number | null; out: string } {
  const result = spawnSync('node', [CLI, ...args], {
    cwd, env: childEnv(), encoding: 'utf-8', timeout: SUBPROCESS_TIMEOUT_MS,
  });
  if (result.error) throw result.error;
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
}

function runInit(cwd: string, ...args: string[]): string {
  const { status, out } = runCli(cwd, 'init', ...args);
  expect(status, `init ${args.join(' ')} failed:\n${out}`).toBe(0);
  return out;
}

function runInstalledHook(name: string, input: object): void {
  const hook = hookFile(name);
  expect(existsSync(hook), `init did not install ${name}`).toBe(true);
  const result = spawnSync('bash', [hook], {
    cwd: repo, env: childEnv(), input: JSON.stringify(input), encoding: 'utf-8', timeout: SUBPROCESS_TIMEOUT_MS,
  });
  if (result.error) throw result.error;
  expect(result.status, `${name} failed:\n${result.stderr}`).toBe(0);
}

async function readJson(file: string): Promise<unknown> {
  return JSON.parse(await fs.readFile(file, 'utf-8'));
}

async function expectDefaultSwitches(): Promise<void> {
  const manifest = await readJson(manifestFile());
  expect(manifest).toMatchObject({
    features: OFF_DEFAULTS,
    plugins: expect.arrayContaining(['devflow-implement']),
  });
  expect(manifest).toMatchObject({ plugins: expect.not.arrayContaining(['devflow-ambient']) });
}

async function expectAmbientHooks(enabled: boolean): Promise<void> {
  const settings = await fs.readFile(settingsFile(), 'utf-8');
  for (const name of ['preamble', 'session-start-orchestrator', 'ambient-prompt', 'session-start-classification']) {
    const command = `${hookFile('run-hook')} ${name}`;
    const current = name === 'preamble' || name === 'session-start-orchestrator';
    expect(settings.includes(JSON.stringify(command)), name).toBe(enabled && current);
  }
  expect(settings).not.toContain('/scripts/hooks/ambient-prompt.sh');
}

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'df-default-home-'));
  repo = await fs.mkdtemp(path.join(os.tmpdir(), 'df-default-repo-'));
  await fs.mkdir(claudeDir());
  const bin = path.join(home, 'bin');
  await fs.mkdir(bin);
  writeFakeExecutable(path.join(bin, 'claude'), '#!/bin/bash\nif [ "$1" = --version ]; then printf "2.1.0 (Claude Code)\\n"; else exit 1; fi\n');
  const env = childEnv();
  console.info(`Sandbox HOME=${env.HOME}`);
  expect(spawnSync('git', ['init', '-q'], { cwd: repo, env, timeout: SUBPROCESS_TIMEOUT_MS }).status).toBe(0);
});

afterEach(async () => {
  await fs.rm(repo, { recursive: true, force: true });
  await fs.rm(home, { recursive: true, force: true });
});

describe('init defaults and saved choices', () => {
  it('installs the core without ambient or curation on a fresh Recommended run', async () => {
    runInit(repo, '--recommended');

    await expectDefaultSwitches();
    expect(existsSync(agentFile('refactor'))).toBe(false);
    expect(existsSync(agentFile('curate'))).toBe(false);
    expect(existsSync(path.join(claudeDir(), 'skills', 'devflow:apply-decisions'))).toBe(false);
    await expectAmbientHooks(false);
    const installed = await fs.readFile(path.join(claudeDir(), 'commands', 'devflow', 'debug.md'));
    const built = (variant: string): Promise<Buffer> => fs.readFile(path.join(ROOT, 'dist', variant, 'commands', 'debug.md'));
    expect(installed.equals(await built('curation-off'))).toBe(true);
    expect(installed.equals(await built(''))).toBe(false);
  }, SCENARIO_TIMEOUT_MS);

  it.each([
    { mode: 'no mode flag', args: [] },
    { mode: 'an explicit implement plugin', args: ['--plugin', 'implement'] },
  ])('uses the same switch defaults with $mode', async ({ args }) => {
    runInit(repo, ...args);
    await expectDefaultSwitches();
  }, SCENARIO_TIMEOUT_MS);

  it('resets the switches, removes devflow ambient hooks and drains pending turns but keeps ledger records', async () => {
    const userHook = { hooks: [{ type: 'command', command: 'echo preamble' }] };
    await fs.writeFile(settingsFile(), JSON.stringify({ hooks: { UserPromptSubmit: [userHook] } }));
    runInit(repo, ...ALL_ON_FLAGS);
    await expectAmbientHooks(true);
    const { queue, backupQueue, records } = await seedPendingCuration();

    runInit(repo, '--reset');

    expect(existsSync(queue)).toBe(false);
    expect(existsSync(backupQueue)).toBe(false);
    for (const { file, text } of records) expect(await fs.readFile(file, 'utf-8')).toBe(text);
    await expectDefaultSwitches();
    await expectAmbientHooks(false);
    expect(await readJson(settingsFile())).toMatchObject({
      hooks: { UserPromptSubmit: expect.arrayContaining([userHook]) },
    });
  }, SCENARIO_TIMEOUT_MS);

  it('keeps every saved switch and the ambient and Curate artifacts on re-init', async () => {
    runInit(repo, ...ALL_ON_FLAGS);
    expect(runCli(repo, 'design', '--enable')).toMatchObject({ status: 0 });
    const prior = await readJson(manifestFile());
    expect(prior).toMatchObject({ features: {
      ambient: true, curation: true, learning: true, proxy: false, memory: true, hud: true,
      knowledge: true, rules: true, behavior: true, tdd: true, design: true, compliance: { enabled: true },
    } });

    runInit(repo);

    expect(await readJson(manifestFile())).toMatchObject({
      ...savedFeatures(prior),
      plugins: expect.arrayContaining(['devflow-ambient']),
    });
    await expectAmbientHooks(true);
    expect(existsSync(agentFile('curate'))).toBe(true);
  }, SCENARIO_TIMEOUT_MS);

  it('keeps memory on, HUD off and TDD off without a default-change note for them', async () => {
    runInit(repo, '--recommended', '--memory', '--no-hud', '--no-ambient', '--no-curation');
    expect(runCli(repo, 'tdd', '--disable')).toMatchObject({ status: 0 });

    const out = runInit(repo);

    expect(await readJson(manifestFile())).toMatchObject({ features: { memory: true, hud: false, tdd: false } });
    expect(out).not.toContain('New installs now start with');
  }, SCENARIO_TIMEOUT_MS);

  it('prints both disabled rows with complete turn-on commands within 72 characters', () => {
    const out = runInit(repo, '--recommended');
    const rows = out.split('\n').map(line => line.replace(/^[│ ]+|[│ ]+$/g, ''))
      .filter(line => /^(Ambient mode|Curation):/.test(line));

    expect(rows).toEqual([
      'Ambient mode:    disabled (turn on: devflow init --ambient)',
      'Curation:        disabled (turn on: devflow curation --enable)',
    ]);
    for (const row of rows) expect(row.length).toBeLessThanOrEqual(72);
  }, SCENARIO_TIMEOUT_MS);
});

function savedFeatures(manifest: unknown): { features: unknown } {
  if (typeof manifest !== 'object' || manifest === null || !('features' in manifest)) {
    throw new Error('No features in the saved manifest');
  }
  return { features: manifest.features };
}

async function seedPendingCuration(): Promise<{
  queue: string;
  backupQueue: string;
  records: readonly { file: string; text: string }[];
}> {
  const ledger = path.join(repo, '.devflow', 'curation');
  const backup = path.join(repo, '.devflow', 'learning.backup-20261017T020304Z-ab12cd34');
  const queue = path.join(ledger, '.pending-turns.jsonl');
  const backupQueue = path.join(backup, '.pending-turns.jsonl');
  runInstalledHook('capture-prompt', { cwd: repo, prompt: 'Keep the chosen test value.' });
  const turn = await fs.readFile(queue, 'utf-8');
  expect(turn).toContain('Keep the chosen test value.');
  await fs.mkdir(backup);
  await fs.writeFile(backupQueue, turn);
  const records = [
    { file: path.join(ledger, 'decisions.md'), text: '## Keep the saved choice\n' },
    { file: path.join(ledger, 'pitfalls.md'), text: '## Check the saved choice\n' },
  ];
  for (const { file, text } of records) await fs.writeFile(file, text);
  return { queue, backupQueue, records };
}
