import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadArchiveConsent } from '../src/core/archive-consent.js';
import { ROOT, requireBuiltCli } from './helpers.js';
import {
  createSandbox, diffTree, excludeGit, installedHooks, readPackageVersion, readSandbox, readTree, removeSandbox,
  runCli, runCliOk, sandboxChildEnv, SUBPROCESS_TIMEOUT_MS, type Sandbox,
} from './install-snapshot-helpers.js';

const FIXTURE = join(ROOT, 'tests', 'fixtures', 'v3-install');
/** The last release of version 3, captured from its tag. */
const LAST_V3_FIXTURE = join(ROOT, 'tests', 'fixtures', 'v3-last-install');
const V3_BYTES = readFileSync(join(FIXTURE, 'manifest.json'), 'utf-8');
const INIT = ['init', '--security', 'user'];
const PARTIALS = [
  ['init', '--plugin=typescript', '--security', 'user'],
  ['init', '--hud-only'],
  ['uninstall', '--plugin=code-review'],
  ['uninstall', '--plugin=code-review', '--dry-run'],
  ['init', '--plugin=ambient'],
  ['uninstall', '--plugin=devflow-ambient'],
  ['init', '--plugin='],
  ['uninstall', '--plugin='],
];
const REFUSAL_START = 'This install is from devflow 3, or its update did not finish. ';
const INIT_REFUSAL = `${REFUSAL_START}Finish open devflow commands, then run devflow init one time with no --plugin or --hud-only. Nothing was changed.`;
const UNINSTALL_REFUSAL = `${REFUSAL_START}Run devflow init one time, then run this command again. Nothing was changed.`;

function installV3(sb: Sandbox, fixture = FIXTURE): string {
  const read = (name: string) => readFileSync(join(fixture, name), 'utf-8');
  for (const rel of read('paths.txt').trimEnd().split('\n')) {
    const abs = join(sb.root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, '');
  }
  const settings = join(sb.home, '.claude', 'settings.json');
  writeFileSync(settings, read('settings.json').replaceAll('<HOME>', sb.home));
  const rule = join(sb.home, '.claude', 'rules', 'devflow', 'commands.md');
  mkdirSync(dirname(rule), { recursive: true });
  writeFileSync(rule, readFileSync(join(FIXTURE, 'commands.md')));
  const manifest = join(sb.home, '.devflow', 'manifest.json');
  writeFileSync(manifest, read('manifest.json'));
  return manifest;
}

function unreadableManifestReader(sb: Sandbox, manifest: string): () => ReturnType<typeof readSandbox> {
  const mode = statSync(manifest).mode & 0o777;
  chmodSync(manifest, 0o000);
  expect(() => readFileSync(manifest)).toThrow(/EACCES/);
  return () => {
    expect(statSync(manifest).mode & 0o777).toBe(0o000);
    chmodSync(manifest, mode);
    try {
      return readSandbox(sb);
    } finally {
      chmodSync(manifest, 0o000);
    }
  };
}

function allPartialsRefuse(sb: Sandbox, snapshot = () => readSandbox(sb)): void {
  const before = snapshot();
  for (const args of PARTIALS) {
    const { status, output } = runCli(sb, args);
    expect(status, `${args.join(' ')}: ${output}`).toBe(1);
    expect(output).toContain(args[0] === 'init' ? INIT_REFUSAL : UNINSTALL_REFUSAL);
    expect(diffTree(before, snapshot())).toEqual({ added: [], modified: [], removed: [] });
  }
}

/** Fail the real atomic write at its final rename, without permissions that vary by test runner. */
function initWithFailedRename(sb: Sandbox, target: string): { status: number | null; output: string } {
  const preload = join(sb.root, 'fail-rename.mjs');
  writeFileSync(preload, `import { promises as fs } from 'node:fs';
const rename = fs.rename;
fs.rename = (from, to) => to === ${JSON.stringify(target)}
  ? Promise.reject(new Error('fixture rename failure')) : rename(from, to);
`);
  const result = spawnSync('node', ['--import', preload, requireBuiltCli(), ...INIT], {
    cwd: sb.repo, env: sandboxChildEnv(sb), encoding: 'utf-8', timeout: SUBPROCESS_TIMEOUT_MS,
  });
  if (result.error) throw result.error;
  return { status: result.status, output: result.stdout + result.stderr };
}

function readManifestJson(file: string) {
  return JSON.parse(readFileSync(file, 'utf-8'));
}

describe('HUD-only upgrades', () => {
  const HUD = ['init', '--hud-only'];
  const PLAIN_INIT = ['init'];
  const RECOMMENDED = ['init', '--recommended'];
  const keptHud = 'This install stays HUD-only. To add plugins, run devflow init in a terminal or name them with --plugin.';
  let sb: Sandbox;
  let manifest: string;
  let settings: string;
  let hud: string;
  let legacyFiles: string[];

  beforeEach(() => {
    sb = createSandbox();
    manifest = join(sb.home, '.devflow', 'manifest.json');
    settings = join(sb.home, '.claude', 'settings.json');
    hud = join(dirname(manifest), 'scripts', 'hud.sh');
    legacyFiles = ['memory-worker', 'background-memory-update', 'preamble'].map(name =>
      join(dirname(hud), 'hooks', name));
    mkdirSync(dirname(legacyFiles[0]), { recursive: true });
    writeFileSync(hud, 'version 3 HUD');
  });
  afterEach(() => removeSandbox(sb));

  function seedHudOnly(memory?: true): void {
    const data = JSON.parse(V3_BYTES);
    data.plugins = [];
    data.features.rules = false;
    if (memory === undefined) delete data.features.memory;
    writeFileSync(manifest, JSON.stringify(data));
    writeFileSync(settings, JSON.stringify({ hooks: {
      Stop: [{ hooks: [
        { type: 'command', command: `${dirname(hud)}/hooks/run-hook memory-worker` },
        { type: 'command', command: `${dirname(hud)}/hooks/run-hook capture-turn` },
        { type: 'command', command: 'echo keep' },
      ] }],
      UserPromptSubmit: [{ hooks: [
        { type: 'command', command: `${dirname(hud)}/hooks/run-hook preamble` },
        { type: 'command', command: `${dirname(hud)}/hooks/run-hook capture-prompt` },
      ] }],
      PostToolUse: [{ matcher: 'AskUserQuestion', hooks: [
        { type: 'command', command: `${dirname(hud)}/hooks/run-hook capture-question` },
      ] }],
    } }));
    for (const file of legacyFiles) writeFileSync(file, 'retired script');
  }

  function expectOnlyHud(): void {
    const raw = readFileSync(settings, 'utf-8');
    expect(installedHooks(raw).map(hook => hook.command)).toEqual(['echo keep']);
    expect(readManifestJson(settings).statusLine.command).toContain('.devflow/scripts/hud.sh');
    for (const folder of ['commands', 'agents', 'skills', 'rules']) {
      expect(existsSync(join(sb.home, '.claude', folder)), folder).toBe(false);
    }
    expect(legacyFiles.filter(existsSync)).toEqual([]);
  }

  it.each([
    { args: HUD, notice: false, memory: true as const },
    { args: PLAIN_INIT, notice: true },
    { args: RECOMMENDED, notice: true },
  ])('updates as HUD-only twice with $args', ({ args, notice, memory }) => {
    seedHudOnly(memory);
    const old = readManifestJson(manifest);

    for (const _ of [1, 2]) {
      const { status, output } = runCli(sb, args);

      expect(status, output).toBe(0);
      expect(output.split('\n').filter(line => line.includes(keptHud))).toHaveLength(notice ? 1 : 0);
      expect(output).not.toContain('The installed prompts come from');
      expect(readManifestJson(manifest)).toEqual({
        ...old, installFormat: 2, version: readPackageVersion(), updatedAt: expect.any(String),
      });
      expectOnlyHud();
    }
  }, 120_000);

  it('updates the recorded version of a current HUD-only install without a prompt version line', () => {
    seedHudOnly(true);
    const old = { ...readManifestJson(manifest), installFormat: 2 };
    writeFileSync(manifest, JSON.stringify(old));

    const { status, output } = runCli(sb, HUD);

    expect(status, output).toBe(0);
    expect(output).not.toContain('The installed prompts come from');
    expect(readManifestJson(manifest)).toEqual({ ...old, version: readPackageVersion(), updatedAt: expect.any(String) });
  });

  it('finishes a stopped first HUD-only install with no manifest', () => {
    runCliOk(sb, HUD);

    expect(readManifestJson(manifest)).toMatchObject({
      installFormat: 2, version: readPackageVersion(), plugins: [], features: { hud: true },
    });
    expect(readFileSync(hud, 'utf-8')).not.toBe('version 3 HUD');
  });

  it('refuses an unreadable manifest even without installed prompts', () => {
    writeFileSync(manifest, '{not JSON');
    const before = readSandbox(sb);

    const { status, output } = runCli(sb, HUD);

    expect(status, output).toBe(1);
    expect(output).toContain(INIT_REFUSAL);
    expect(diffTree(before, readSandbox(sb))).toEqual({ added: [], modified: [], removed: [] });
  });

  it('names the HUD-only remedy and accepts a plugin after the upgrade', () => {
    seedHudOnly(true);
    const before = readSandbox(sb);
    for (const args of [PARTIALS[0], PARTIALS[2], ['memory', '--status'], ['ambient', '--status'], ['curation', '--status']]) {
      const { status, output } = runCli(sb, args);

      expect(status, output).toBe(1);
      expect(output).toContain(args[0] === 'init' || args[0] === 'uninstall'
        ? `${REFUSAL_START}Run devflow init --hud-only one time, then run this command again. Nothing was changed.`
        : 'The version 3 parts still run until you run: devflow init --hud-only');
      expect(diffTree(before, readSandbox(sb))).toEqual({ added: [], modified: [], removed: [] });
    }
    runCliOk(sb, HUD);
    runCliOk(sb, PARTIALS[0]);
    expect(readManifestJson(manifest).plugins).toContain('devflow-typescript');
  }, 120_000);

  it('keeps full init behavior when a promptless run supplies an install option', () => {
    seedHudOnly(true);

    const { status, output } = runCli(sb, [...RECOMMENDED, '--tracker', 'jira']);

    expect(status, output).toBe(0);
    expect(output).not.toContain(keptHud);
    const saved = readManifestJson(manifest);
    expect(saved.features.tracker.provider).toBe('jira');
    expect(saved.plugins).toContain('devflow-plan');
  }, 120_000);
});

// Each case gets a new HOME. Only the installed artifacts and machine choices come from v3.
describe('version 3 installs', () => {
  let sb: Sandbox;
  let manifest: string;
  beforeEach(() => {
    sb = createSandbox();
    manifest = installV3(sb);
  });
  afterEach(() => removeSandbox(sb));

  it.for(['version 3', 'missing manifest', 'missing version', 'unreadable manifest', 'missing features', 'permission denied', 'old mark', 'mark of an install with capture hooks'])(
    'refuses partial commands before any writes: %s', (state, ctx) => {
      if (state === 'permission denied' && process.getuid?.() === 0) ctx.skip();
      const data = readManifestJson(manifest);
      switch (state) {
        case 'missing manifest': unlinkSync(manifest); break;
        case 'missing version':
          delete data.version;
          writeFileSync(manifest, JSON.stringify({ ...data, installFormat: 2 }));
          break;
        case 'unreadable manifest': writeFileSync(manifest, 'not JSON'); break;
        case 'missing features':
          delete data.features;
          writeFileSync(manifest, JSON.stringify({ ...data, installFormat: 2 }));
          break;
        case 'permission denied':
          writeFileSync(manifest, JSON.stringify({ ...data, installFormat: 2 }));
          allPartialsRefuse(sb, unreadableManifestReader(sb, manifest));
          return;
        case 'old mark': writeFileSync(manifest, JSON.stringify({ ...data, installFormat: 0 })); break;
        case 'mark of an install with capture hooks':
          writeFileSync(manifest, JSON.stringify({ ...data, installFormat: 1 }));
          break;
      }
      allPartialsRefuse(sb);
    }, 120_000,
  );

  it.each([true, false, undefined, 'legacy'])('keeps the stored memory value %s through two inits', memory => {
    const data = readManifestJson(manifest);
    if (memory === undefined) delete data.features.memory;
    else data.features.memory = memory;
    writeFileSync(manifest, JSON.stringify(data));

    for (const args of [INIT, INIT]) {
      runCliOk(sb, args);
      const features = readManifestJson(manifest).features;
      expect(features.memory).toBe(memory);
      expect(Object.hasOwn(features, 'memory')).toBe(memory !== undefined);
      expect(features).toMatchObject({ ambient: true, curation: true, learning: true });
    }
  }, 120_000);

  it.each<[string, Record<string, unknown>]>([
    ['all three absent', {}],
    ['two different values', { curation: true, learning: false }],
    ['two different values, the other way round', { curation: false, learning: true }],
    ['the oldest key alone', { decisions: false }],
  ])('keeps the stored curation choices through two inits: %s', (_label, stored) => {
    const keys = ['curation', 'learning', 'decisions'];
    const data = readManifestJson(manifest);
    for (const key of keys) delete data.features[key];
    Object.assign(data.features, stored);
    writeFileSync(manifest, JSON.stringify(data));

    for (const args of [INIT, INIT]) {
      runCliOk(sb, args);
      const features = readManifestJson(manifest).features;
      expect(Object.fromEntries(Object.entries(features).filter(([key]) => keys.includes(key)))).toEqual(stored);
    }
  }, 120_000);

  it('removes retired hooks and files and preserves project data and user hooks', () => {
    const retiredScripts = [
      'background-memory-update', 'memory-worker', 'memory-permission',
      'pre-compact-memory', 'session-start-memory', 'is-hex-sha',
      'preamble', 'session-start-orchestrator', 'assets/orchestrator-charter.md', 'assets/implement-installed',
    ].map(name => join(sb.home, '.devflow', 'scripts', 'hooks', name));
    // Releases 1.0 to 1.8 shipped these files. The recorded 3.32 install does not have them.
    const earlyScripts = [
      'background-memory-update.sh', 'stop-update-memory.sh', 'session-start-memory.sh',
      'pre-compact-memory.sh', 'ensure-memory-gitignore', 'ensure-memory-gitignore.sh',
    ].map(name => join(sb.home, '.devflow', 'scripts', 'hooks', name));
    for (const file of earlyScripts) writeFileSync(file, 'early script\n');
    retiredScripts.push(
      ...earlyScripts,
      join(sb.home, '.claude', 'agents', 'devflow', 'refactor.md'),
      join(sb.home, '.claude', 'rules', 'devflow', 'commands.md'),
    );
    writeFileSync(join(sb.home, '.devflow', 'scripts', 'hooks', 'assets', 'implement-installed'), 'marker\n');
    expect(retiredScripts.filter(existsSync)).toEqual(retiredScripts);
    const settings = join(sb.home, '.claude', 'settings.json');
    const data = readManifestJson(settings);
    const user = { type: 'command', command: 'echo memory-worker' };
    data.hooks.Stop.find((group: { hooks: { command: string }[] }) =>
      group.hooks.some(hook => hook.command.endsWith('/run-hook memory-worker'))).hooks.push(user);
    const userPrompt = { type: 'command', command: 'echo preamble' };
    data.hooks.UserPromptSubmit.find((group: { hooks: { command: string }[] }) =>
      group.hooks.some(hook => hook.command.endsWith('/run-hook preamble'))).hooks.push(userPrompt);
    for (const [event, name] of [
      ['UserPromptSubmit', 'prompt-capture-memory'], ['Stop', 'stop-update-memory'],
      ['SessionStart', 'session-start-memory'], ['PreCompact', 'pre-compact-memory'],
    ]) {
      data.hooks[event].push({ hooks: [{ type: 'command', command: `/legacy/scripts/hooks/${name}.sh` }] });
    }
    data.hooks.UserPromptSubmit.push({ hooks: [{ type: 'command', command: '/legacy/scripts/hooks/ambient-prompt.sh' }] });
    data.hooks.SessionStart.push({ hooks: [{ type: 'command', command: '/legacy/scripts/hooks/run-hook session-start-classification' }] });
    writeFileSync(settings, JSON.stringify(data));
    for (const dir of ['memory', 'curation', 'features', 'docs']) {
      const target = join(sb.repo, '.devflow', dir);
      mkdirSync(target, { recursive: true });
      writeFileSync(join(target, 'user-data.txt'), `keep ${dir}\n`);
    }
    const legacyData = join(sb.repo, '.devflow', 'memory');
    writeFileSync(join(legacyData, 'WORKING-MEMORY.md'), '## Now\nProject note\n');
    writeFileSync(join(legacyData, '.pending-turns.processing'), '{"role":"user"}\n');
    const projectData = () => readTree(join(sb.repo, '.devflow'), rel => rel === 'config.json', true);
    const before = projectData();

    runCliOk(sb, INIT);

    const installed = readManifestJson(settings);
    expect(JSON.stringify(installed.hooks)).not.toMatch(/run-hook (memory-worker|session-start-memory|pre-compact-memory)/);
    expect(JSON.stringify(installed.hooks)).not.toContain('/legacy/scripts/hooks/');
    expect(installed.hooks.Stop).toContainEqual({ hooks: [user] });
    expect(installed.hooks.UserPromptSubmit).toContainEqual({ hooks: [userPrompt] });
    expect(JSON.stringify(installed.hooks)).not.toMatch(/run-hook (preamble|session-start-orchestrator)/);
    const saved = readManifestJson(manifest);
    expect(saved.plugins).not.toContain('devflow-ambient');
    expect(saved.knownPlugins).not.toContain('devflow-ambient');
    const installedHooks = JSON.stringify(installed.hooks);
    expect(installedHooks).toContain('run-hook session-start-context');
    expect(installedHooks).not.toMatch(/run-hook capture-/);
    expect(['capture-prompt', 'capture-question', 'capture-turn']
      .filter(name => existsSync(join(sb.home, '.devflow', 'scripts', 'hooks', name)))).toEqual([]);
    expect(retiredScripts.filter(existsSync)).toEqual([]);
    expect(existsSync(join(sb.home, '.devflow', 'scripts', 'hooks', 'assets'))).toBe(false);
    expect(diffTree(before, projectData())).toEqual({ added: [], modified: [], removed: [] });
  }, 120_000);

  it('keeps a retired assets folder that holds a file of the user', () => {
    const file = join(sb.home, '.devflow', 'scripts', 'hooks', 'assets', 'mine.txt');
    writeFileSync(file, 'user file\n');

    runCliOk(sb, INIT);

    expect(readFileSync(file, 'utf-8')).toBe('user file\n');
  }, 120_000);

  it.each([true, false])('says once which stored features stopped, with switches %s', enabled => {
    const data = readManifestJson(manifest);
    writeFileSync(manifest, JSON.stringify({
      ...data, features: { ...data.features, memory: enabled, ambient: enabled, curation: enabled, learning: enabled },
    }));
    const stopped = [
      'Working memory was removed in 4.0.0. Your files stay in .devflow/memory/ of each project.',
      'Curation was removed in 4.0.0. Your entries stay in .devflow/curation/ or .devflow/learning/ of each project.',
      'Ambient mode was removed in 4.0.0. Start a workflow with its command, for example /devflow:plan',
    ];
    const shown = (output: string) => stopped.filter(line => output.includes(line));

    const first = runCli(sb, INIT);
    expect(first.status, first.output).toBe(0);
    expect(shown(first.output)).toEqual(enabled ? stopped : []);

    const second = runCli(sb, INIT);
    expect(second.status, second.output).toBe(0);
    expect(shown(second.output)).toEqual([]);
  }, 120_000);

  it('refuses the retired memory command and prints the update line on a version 3 install', () => {
    const { status, output } = runCli(sb, ['memory', '--status']);

    expect(status).toBe(1);
    expect(output.trim().split('\n')).toEqual([
      'devflow memory was removed in 4.0.0. Your files stay in .devflow/memory/. To learn from sessions, run: devflow archive --enable. Then check this project: devflow archive --status',
      'The version 3 parts still run until you run: devflow init',
    ]);
  });

  it('refuses ambient and prints the update line on a version 3 install', () => {
    const { status, output } = runCli(sb, ['ambient', '--status']);
    expect(status).toBe(1);
    expect(output.trim().split('\n')).toEqual([
      'devflow ambient was removed in 4.0.0. Start a workflow with its command, for example /devflow:plan',
      'The version 3 parts still run until you run: devflow init',
    ]);
  });

  it.each(['--ambient', '--no-ambient'])('ignores %s and keeps the stored ambient true', flag => {
    const { status, output } = runCli(sb, [...INIT, flag]);
    expect(status).toBe(0);
    expect(output.split('\n')).toContain(`${flag} was removed in 4.0.0 and has no effect. init goes on.`);
    expect(readManifestJson(manifest).features.ambient).toBe(true);
  }, 120_000);

  it.each([true, false, undefined, 'legacy'])('normalizes ambient %s through two inits', ambient => {
    const data = readManifestJson(manifest);
    data.features.ambient = ambient;
    writeFileSync(manifest, JSON.stringify(data));
    for (const args of [INIT, INIT]) {
      runCliOk(sb, args);
      expect(readManifestJson(manifest).features.ambient).toBe(ambient === true);
    }
  }, 120_000);

  it.each(['ambient', 'devflow-ambient'])('notifies about %s and continues with other plugins', name => {
    runCliOk(sb, INIT);
    const initLine = 'The ambient plugin was removed in 4.0.0. init goes on with the other plugins.';
    const uninstallLine = 'The ambient plugin was removed in 4.0.0. devflow init already removed its files.';
    const before = readSandbox(sb);
    for (const [command, message] of [['init', initLine], ['uninstall', uninstallLine]]) {
      const { status, output } = runCli(sb, [command, `--plugin=${name}`]);
      expect(status).toBe(0);
      expect(output.split('\n')).toContain(message);
    }
    expect(diffTree(before, readSandbox(sb))).toEqual({ added: [], modified: [], removed: [] });

    const install = runCli(sb, ['init', `--plugin=${name},typescript`, '--security', 'user']);
    expect(install.status, install.output).toBe(0);
    expect(install.output.split('\n')).toContain(initLine);
    expect(readManifestJson(manifest).plugins).toContain('devflow-typescript');
    const uninstall = runCli(sb, ['uninstall', `--plugin=${name},typescript`]);
    expect(uninstall.status, uninstall.output).toBe(0);
    expect(uninstall.output.split('\n')).toContain(uninstallLine);
    expect(readManifestJson(manifest).plugins).not.toContain('devflow-typescript');
  }, 120_000);

  it.each(['--memory', '--no-memory'])('prints the retirement line for %s and continues init', flag => {
    const { status, output } = runCli(sb, [...INIT, flag]);

    expect(status).toBe(0);
    expect(output.split('\n')).toContain(`${flag} was removed in 4.0.0 and has no effect. init goes on.`);
    expect(readManifestJson(manifest).installFormat).toBe(2);
    expect(readManifestJson(manifest).features.memory).toBe(true);
  }, 120_000);

  it.each(['memory', 'refactor', 'code-edit', 'curate', 'learning'])('refuses %s before validating the model or writing', name => {
    writeFileSync(join(sb.home, '.devflow', 'agent-models.json'), JSON.stringify({ version: 1, agents: { [name]: { model: 'opus' } } }));
    const before = readSandbox(sb);

    const { status, output } = runCli(sb, ['agents', '--set', name, '--model', 'invalid model']);

    expect(status).toBe(1);
    expect(output.trim()).toBe(`The agent ${name} was removed in 4.0.0. Nothing was changed.`);
    expect(diffTree(before, readSandbox(sb))).toEqual({ added: [], modified: [], removed: [] });
  });

  it('recovers individual choices from a versionless manifest', () => {
    const data = readManifestJson(manifest);
    delete data.version;
    delete data.features.ambient;
    data.features.proxy = 'invalid';
    data.features.gateLevel = 'lean';
    data.plugins = ['devflow-plan', 'devflow-core-skills'];
    writeFileSync(manifest, JSON.stringify(data));

    runCliOk(sb, INIT);

    const saved = readManifestJson(manifest);
    expect(saved.version).toBe(readPackageVersion());
    expect([...saved.plugins].sort()).toEqual([...data.plugins].sort());
    expect(saved.installedAt).toBe(data.installedAt);
    expect(saved.features).toMatchObject({ ambient: false, memory: true, curation: true, learning: true, proxy: false, gateLevel: 'lean' });
  }, 120_000);

  it.for(['{', JSON.stringify({ features: [] }), 'no read permission'])(
    'stops without writes on %s, but reset can replace it', (state, ctx) => {
      const noReadPermission = state === 'no read permission';
      if (noReadPermission && process.getuid?.() === 0) ctx.skip();
      if (!noReadPermission) writeFileSync(manifest, state);
      const snapshot = noReadPermission ? unreadableManifestReader(sb, manifest) : () => readSandbox(sb);
      const before = snapshot();

      const { status, output } = runCli(sb, INIT);

      expect(status).toBe(1);
      expect(output).toContain(`devflow can not read ${manifest}. Nothing was changed. Restore this file from a backup and run devflow init again. Or run devflow init --reset to start again without your old choices.`);
      expect(diffTree(before, snapshot())).toEqual({ added: [], modified: [], removed: [] });
      runCliOk(sb, [...INIT, '--reset']);
      expect(readManifestJson(manifest).features).toMatchObject({ ambient: false, memory: false, curation: false, learning: false });
      runCliOk(sb, INIT);
    }, 120_000,
  );

  it('refuses to replace a manifest with invalid UTF-8 in a saved choice', () => {
    const bytes = Buffer.concat([Buffer.from('{"features":{"memory":"'), Buffer.from([0xff]), Buffer.from('"}}')]);
    writeFileSync(manifest, bytes);
    const { status, output } = runCli(sb, INIT);
    expect(status).toBe(1);
    expect(output).toContain(`devflow can not read ${manifest}. Nothing was changed.`);
    expect(readFileSync(manifest).equals(bytes)).toBe(true);
  });

  it('rejects empty plugin names after an update instead of changing the whole install', () => {
    runCliOk(sb, INIT);
    const before = readSandbox(sb);
    for (const command of ['init', 'uninstall']) {
      const { status, output } = runCli(sb, [command, '--plugin=']);
      expect(status, output).toBe(1);
      expect(output).toContain('Unknown plugin');
      expect(diffTree(before, readSandbox(sb))).toEqual({ added: [], modified: [], removed: [] });
    }
  }, 120_000);

  it.each([INIT, PARTIALS[1], PARTIALS[0]].map(args => ({ args })))(
    'refuses a settings byte-order mark before any writes: $args', ({ args }) => {
      const settings = join(sb.home, '.claude', 'settings.json');
      writeFileSync(settings, `\uFEFF${readFileSync(settings, 'utf-8')}`);
      const before = readSandbox(sb);

      const { status, output } = runCli(sb, args);

      expect(status, output).toBe(1);
      expect(diffTree(before, readSandbox(sb))).toEqual({ added: [], modified: [], removed: [] });
      expect(output).toContain('Save settings.json as UTF-8 without a byte-order mark');
    },
  );

  it('keeps settings and the manifest untouched when the settings root is not an object', () => {
    runCliOk(sb, INIT);
    const settings = join(sb.home, '.claude', 'settings.json');
    writeFileSync(settings, '[{"user":"choice"}]');
    const before = readSandbox(sb);
    for (const args of [INIT, ['init', '--hud-only']]) {
      const { status, output } = runCli(sb, args);
      expect(status, output).toBe(1);
      expect(output).toContain('settings.json');
      expect(diffTree(before, readSandbox(sb))).toEqual({ added: [], modified: [], removed: [] });
    }
  }, 120_000);

  it('allows partial commands after a full init without a package version change', () => {
    runCliOk(sb, INIT);
    const upgraded = readManifestJson(manifest);
    expect(upgraded.installFormat).toBe(2);
    expect(upgraded.version).toBe(readPackageVersion());

    runCliOk(sb, PARTIALS[0]);
    expect(readManifestJson(manifest).plugins).toContain('devflow-typescript');
    runCliOk(sb, PARTIALS[1]);
    expect(readManifestJson(manifest).features.hud).toBe(true);
    const settings = join(sb.home, '.claude', 'settings.json');
    const installed = readManifestJson(settings);
    (installed.hooks.Stop ??= []).push({ hooks: [{ type: 'command', command: '/legacy/scripts/hooks/run-hook memory-worker' }] });
    (installed.hooks.UserPromptSubmit ??= []).push({ hooks: [{ type: 'command', command: '/legacy/scripts/hooks/run-hook preamble' }] });
    const staleFiles = [
      join(sb.home, '.devflow', 'scripts', 'hooks', 'preamble'),
      join(sb.home, '.claude', 'rules', 'devflow', 'commands.md'),
    ];
    for (const file of staleFiles) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, 'legacy');
    }
    writeFileSync(settings, JSON.stringify(installed));
    runCliOk(sb, PARTIALS[2]);
    expect(readFileSync(settings, 'utf-8')).not.toMatch(/run-hook (memory-worker|preamble)/);
    expect(staleFiles.filter(existsSync)).toEqual([]);
    expect(readManifestJson(manifest).plugins).not.toContain('devflow-code-review');
    expect(readManifestJson(manifest).installFormat).toBe(upgraded.installFormat);
  }, 120_000);

  it('keeps the manifest and its mark when safe-delete changes', () => {
    runCliOk(sb, INIT);
    const upgraded = readFileSync(manifest, 'utf-8');
    expect(JSON.parse(upgraded).installFormat).toBe(2);

    // The sandbox `which` never finds a trash command, and this test needs one.
    unlinkSync(join(sb.bin, 'which'));
    for (const name of ['trash', 'trash-put']) {
      writeFileSync(join(sb.bin, name), '#!/bin/sh\nexit 0\n');
      chmodSync(join(sb.bin, name), 0o755);
    }
    const switchTo = (...args: string[]) => {
      const result = spawnSync('node', [requireBuiltCli(), ...args], {
        cwd: sb.repo, encoding: 'utf-8', timeout: SUBPROCESS_TIMEOUT_MS, killSignal: 'SIGKILL',
        // The sandbox drops SHELL, and safe-delete finds the profile by it.
        env: { ...sandboxChildEnv(sb), SHELL: '/bin/zsh' },
      });
      if (result.error) throw result.error;
      expect(result.status, `${args.join(' ')}: ${result.stdout}${result.stderr}`).toBe(0);
      expect(readFileSync(manifest, 'utf-8') === upgraded, `${args.join(' ')} changed the manifest`).toBe(true);
    };
    const profile = join(sb.home, '.zshrc');
    const hasBlock = () => existsSync(profile) && readFileSync(profile, 'utf-8').includes('Devflow safe-delete');

    switchTo('safe-delete', '--enable');
    expect(hasBlock()).toBe(true);
    switchTo('safe-delete', '--disable');
    expect(hasBlock()).toBe(false);
  }, 120_000);

  it.each(['settings', 'manifest'])('recovers a failed %s write, then changes only the manifest timestamp with no new backup', which => {
    const settings = join(sb.home, '.claude', 'settings.json');
    const settingsWithoutHud = readManifestJson(settings);
    delete settingsWithoutHud.statusLine;
    writeFileSync(settings, JSON.stringify(settingsWithoutHud));
    writeFileSync(manifest, V3_BYTES.replace('3.32.0', '3.31.0'));
    const old = readFileSync(manifest, 'utf-8');
    const oldFolder = join(sb.repo, '.devflow', 'learning');
    mkdirSync(oldFolder, { recursive: true });
    writeFileSync(join(oldFolder, 'decisions-ledger.jsonl'), '');
    const { status, output } = initWithFailedRename(sb, which === 'settings' ? settings : manifest);

    expect(status).toBe(1);
    expect(output).toContain('fixture rename failure');
    expect(existsSync(oldFolder), 'init leaves the project entries where they are').toBe(true);
    expect(output).toContain('devflow init');
    expect(readFileSync(manifest, 'utf-8')).toBe(old);
    allPartialsRefuse(sb);
    runCliOk(sb, INIT);
    const upgraded = readManifestJson(manifest);
    expect(upgraded).toMatchObject({ installFormat: 2, version: readPackageVersion() });
    const installedTree = () => readTree(sb.root, (rel, name) =>
      excludeGit(rel, name) || rel === 'home/.devflow/manifest.json', true);
    const before = installedTree();
    runCliOk(sb, INIT);
    expect(diffTree(before, installedTree())).toEqual({ added: [], modified: [], removed: [] });
    expect(readManifestJson(manifest)).toEqual({ ...upgraded, updatedAt: expect.any(String) });
  }, 120_000);

  it.each([
    { release: '3.32', reader: join(FIXTURE, 'manifest-v332.mjs'), enabled: true },
    { release: '3.32', reader: join(FIXTURE, 'manifest-v332.mjs'), enabled: false },
    { release: '3.38', reader: join(LAST_V3_FIXTURE, 'manifest-v338.mjs'), enabled: true },
    { release: '3.38', reader: join(LAST_V3_FIXTURE, 'manifest-v338.mjs'), enabled: false },
  ])('keeps all earlier choices on read and drops the mark on write in $release with switches $enabled', async ({ reader, enabled }) => {
    const frozen: {
      readManifest(dir: string): Promise<{ features: Record<string, unknown> } | null>;
      writeManifest(dir: string, data: unknown): Promise<void>;
    } = await import(pathToFileURL(reader).href);
    const dir = dirname(manifest);
    const choices = { ambient: enabled, memory: enabled, curation: enabled };
    const data = readManifestJson(manifest);
    writeFileSync(manifest, JSON.stringify({ ...data, features: { ...data.features, ...choices, learning: enabled } }));
    const earlier = await frozen.readManifest(dir);
    expect(earlier?.features).toMatchObject(choices);
    runCliOk(sb, INIT);
    const upgraded = readManifestJson(manifest);
    expect(upgraded.installFormat).toBe(2);

    const downgraded = await frozen.readManifest(dir);
    expect(downgraded).toMatchObject({ plugins: upgraded.plugins });
    expect(downgraded?.features).toEqual(earlier?.features);
    await frozen.writeManifest(dir, downgraded);
    expect(readManifestJson(manifest)).not.toHaveProperty('installFormat');
    expect(readManifestJson(manifest).features.learning).toBe(enabled);
    allPartialsRefuse(sb);
  }, 120_000);

  it('uninstalls the upgraded install and keeps user hooks and files', () => {
    const claude = join(sb.home, '.claude');
    const settings = join(claude, 'settings.json');
    const data = readManifestJson(settings);
    const user = { type: 'command', command: 'echo user hook' };
    const group = data.hooks.Stop.find((entry: { hooks: { command: string }[] }) =>
      entry.hooks.some(hook => hook.command.endsWith('/run-hook capture-turn')));
    group.hooks.push(user);
    writeFileSync(settings, JSON.stringify(data));
    const kinds = ['agents', 'commands', 'rules'];
    for (const kind of kinds) writeFileSync(join(claude, kind, 'user.md'), `user ${kind}\n`);
    runCliOk(sb, INIT);
    const hooks = () => installedHooks(readFileSync(settings, 'utf-8'));
    expect(hooks().map(hook => hook.name)).toContain(user.command);
    expect(hooks().filter(hook => hook.name.startsWith('capture-'))).toEqual([]);
    expect(kinds.filter(kind => existsSync(join(claude, kind, 'devflow')))).toEqual(kinds);

    const project = join(sb.repo, '.devflow');
    for (const dir of ['memory', 'learning']) {
      mkdirSync(join(project, dir), { recursive: true });
      writeFileSync(join(project, dir, 'user-data.txt'), `user ${dir}\n`);
    }
    const projectData = () => readTree(project, rel => !['memory', 'learning'].includes(rel.split('/')[0]), true);
    const before = projectData();

    runCliOk(sb, ['uninstall', '--yes']);

    expect(hooks().map(({ event, command }) => ({ event, command }))).toEqual([{ event: 'Stop', command: user.command }]);
    expect(kinds.filter(kind => existsSync(join(claude, kind, 'devflow')))).toEqual([]);
    for (const kind of kinds) expect(readFileSync(join(claude, kind, 'user.md'), 'utf-8')).toBe(`user ${kind}\n`);
    expect(diffTree(before, projectData())).toEqual({ added: [], modified: [], removed: [] });
  }, 120_000);
});

it.each([{ args: PARTIALS[0] }, { args: PARTIALS[1] }])('marks a first partial install: $args', ({ args }) => {
  const sb = createSandbox();
  try {
    runCliOk(sb, args);
    expect(readManifestJson(join(sb.home, '.devflow', 'manifest.json')).installFormat).toBe(2);
  } finally {
    removeSandbox(sb);
  }
}, 120_000);

it('records memory, ambient mode and both curation keys as off for a new install', () => {
  const sb = createSandbox();
  try {
    runCliOk(sb, INIT);
    expect(readManifestJson(join(sb.home, '.devflow', 'manifest.json')).features)
      .toMatchObject({ memory: false, ambient: false, curation: false, learning: false });
  } finally {
    removeSandbox(sb);
  }
}, 120_000);

// ── The old data of a project, the archive state and the update facts ───────

const ENTRY_COMMAND = 'To use them again, run devflow archive --enable. The search finds them after that command succeeds.';
const PROJECT_COMMAND = 'To use them again, run devflow archive --enable --project. The search finds them after that command succeeds.';
const FORBIDDEN_ENTRIES = 'The settings of this project do not permit the archive.';
const RAW_TEXT = 'This file holds raw text of old sessions. Devflow no longer uses it. You can delete it.';
const UPDATE_FACTS = [
  'Finish or restart open Claude Code sessions. An open session holds the old command texts.',
  'To go back to version 3, see https://github.com/dean0x/devflow/blob/main/docs/cli-reference.md#how-to-go-back-to-version-3',
];
const stay = (...folders: string[]) => `Your old entries stay in ${folders.join(', ')}. Devflow no longer reads them.`;
const alsoStay = (...folders: string[]) => `Your old entries also stay in ${folders.join(', ')}. Devflow no longer reads them.`;

/** Write each file below `root`, and give the absolute paths. */
function put(root: string, files: readonly string[], text = 'SECRET-CONTENT\n'): string[] {
  return files.map(rel => {
    const file = join(root, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
  });
}

const projectFolders = (root: string) => readTree(join(root, '.devflow'),
  rel => rel === 'config.json' || rel.startsWith('.root-gitignore'), true);

describe('the old data of a project', () => {
  let sb: Sandbox;
  let repo: string;
  let curation: string;
  let learning: string;
  beforeEach(() => {
    sb = createSandbox();
    installV3(sb);
    // Git names real paths.
    repo = realpathSync(sb.repo);
    curation = join(repo, '.devflow', 'curation');
    learning = join(repo, '.devflow', 'learning');
  });
  afterEach(() => removeSandbox(sb));

  const run = (cwd = sb.repo) => {
    const { status, output } = runCli(sb, INIT, cwd);
    expect(status, output).toBe(0);
    return output;
  };

  it('names from a linked worktree the old entries and raw files and follows no link', () => {
    const worktree = realpathSync(sb.worktree);
    put(repo, ['.devflow/curation/decisions.md', '.devflow/learning/pitfalls.md', '.devflow/learning.backup-20261201-a/decisions.md']);
    const raw = [
      ...put(repo, [
        '.devflow/curation/.pending-turns.jsonl',
        '.devflow/curation/.pending-turns.rejected.jsonl',
        '.devflow/curation/.pending-turns.jsonl.overflow-1',
        '.devflow/curation/.pending-turns.jsonl.tmp.4242',
        '.devflow/learning/.pending-turns.processing',
        '.devflow/learning/.pending-turns.jsonl.merging-2',
        '.devflow/learning.backup-20261201-a/.pending-turns.processing.swept-3',
      ]),
      ...put(worktree, [
        '.devflow/memory/.pending-turns.jsonl',
        '.devflow/memory/.pending-turns.processing.claimed',
        '.devflow/memory/.pending-turns.processing.merge',
        '.devflow/memory/.pending-turns.processing.tmp.7',
      ]),
    ];
    const unnamed = [
      ...put(repo, ['.devflow/memory/.pending-turns.jsonl', '.devflow/curation/.pending-turns.lock', '.devflow/curation/.pending-turns.owner']),
      ...put(worktree, ['.devflow/curation/.pending-turns.jsonl', '.devflow/memory/WORKING-MEMORY.md']),
    ];
    const outside = join(sb.root, 'outside');
    put(outside, ['decisions.md', '.pending-turns.jsonl']);
    symlinkSync(outside, join(repo, '.devflow', 'learning.backup-link'));
    symlinkSync(join(outside, '.pending-turns.jsonl'), join(repo, '.devflow', 'curation', '.pending-turns.processing'));
    const before = [projectFolders(repo), projectFolders(worktree)];

    const output = run(sb.worktree);

    expect(output).toContain(`${stay(curation)} ${ENTRY_COMMAND}`);
    expect(output).toContain(alsoStay(learning, join(repo, '.devflow', 'learning.backup-20261201-a')));
    for (const file of raw) expect(output).toContain(file);
    for (const file of unnamed) expect(output).not.toContain(`${file}\n`);
    expect(output.split(RAW_TEXT)).toHaveLength(raw.length + 1);
    expect(output).not.toContain('learning.backup-link');
    expect(output).not.toContain('curation/.pending-turns.processing');
    expect(output).not.toContain('SECRET-CONTENT');
    expect(diffTree(before[0], projectFolders(repo))).toEqual({ added: [], modified: [], removed: [] });
    expect(diffTree(before[1], projectFolders(worktree))).toEqual({ added: [], modified: [], removed: [] });
  }, 120_000);

  it('names them in a linked worktree when the main checkout has no .devflow/', () => {
    const worktree = realpathSync(sb.worktree);
    rmSync(join(repo, '.devflow'), { recursive: true });
    const [queue] = put(worktree, [
      '.devflow/curation/.pending-turns.jsonl',
      '.devflow/curation/decisions.md',
      '.devflow/learning.backup-20261201-a/decisions.md',
    ]);
    const before = projectFolders(worktree);

    const output = run(sb.worktree);

    expect(output).toContain(`${stay(join(worktree, '.devflow', 'curation'))} ${ENTRY_COMMAND}`);
    expect(output).toContain(alsoStay(join(worktree, '.devflow', 'learning.backup-20261201-a')));
    expect(output).toContain(queue);
    expect(output.split(RAW_TEXT)).toHaveLength(2);
    expect(diffTree(before, projectFolders(worktree))).toEqual({ added: [], modified: [], removed: [] });
    expect(existsSync(join(repo, '.devflow'))).toBe(false);
  }, 120_000);

  const seedConsent = (...states: readonly ('yes' | 'no')[]) => {
    const consent = loadArchiveConsent();
    if (!consent.ok) throw new Error('no consent module');
    const devflowDir = join(sb.home, '.devflow');
    for (const state of states) {
      const change = state === 'yes'
        ? consent.value.machineYes(devflowDir, '0.2.3')
        : consent.value.projectOff(devflowDir, join(repo, '.git'));
      expect(change.ok).toBe(true);
    }
  };
  const git = (...args: string[]) => {
    const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
      cwd: repo, env: sandboxChildEnv(sb), encoding: 'utf-8', timeout: SUBPROCESS_TIMEOUT_MS,
    });
    expect(result.status, result.stderr).toBe(0);
  };

  it('gives no command for a folder that git tracks, and none for the folder after it', () => {
    put(repo, ['.devflow/curation/decisions.md', '.devflow/learning/decisions.md']);
    git('add', '-f', '.devflow/curation/decisions.md');

    const output = run();

    expect(output).toContain(stay(curation, learning));
    expect(output).not.toContain('To use them again');
  }, 120_000);

  it.each([
    { state: 'set to no', arrange: () => seedConsent('yes', 'no'), expected: () => `${stay(curation)} ${PROJECT_COMMAND}` },
    {
      state: 'refused by its settings',
      arrange: () => {
        seedConsent('yes', 'no');
        put(repo, ['.devflow/project.json'], '{"features":{"curation":false}}\n');
        git('add', '-f', '.devflow/project.json');
        git('commit', '-q', '-m', 'no archive');
      },
      expected: () => `${stay(curation)} ${FORBIDDEN_ENTRIES}`,
    },
  ])('fits the command to a project that is $state', ({ arrange, expected }) => {
    put(repo, ['.devflow/curation/decisions.md']);
    arrange();

    const output = run();

    expect(output).toContain(expected());
    expect(output.split('To use them again').length).toBe(expected().includes('To use them again') ? 2 : 1);
  }, 120_000);

  it('with the archive on, names only the folders that the archive does not read', () => {
    const backup = join(repo, '.devflow', 'learning.backup-1');
    put(repo, ['.devflow/learning/decisions.md', '.devflow/learning.backup-1/decisions.md']);
    seedConsent('yes');

    const output = run();

    expect(output).toContain(stay(backup));
    expect(output.split('Your old entries')).toHaveLength(2);
    expect(output).not.toContain('To use them again');
  }, 120_000);

  it('prints nothing on old data without old files, and the update facts one time', () => {
    const first = run();
    for (const line of UPDATE_FACTS) expect(first).toContain(line);
    expect(first).not.toContain('old entries');
    expect(first).not.toContain(RAW_TEXT);

    const second = run();
    for (const line of UPDATE_FACTS) expect(second).not.toContain(line);
  }, 120_000);
});

describe('init over each version 3 release removes the old parts and keeps what is of the user', () => {
  const INSTALLED = ['.claude/agents', '.claude/commands', '.claude/rules', '.claude/skills', '.devflow/scripts'];
  const installedFiles = (sb: Sandbox) => INSTALLED.flatMap(dir => {
    const root = join(sb.home, dir);
    if (!existsSync(root)) return [];
    return [...readTree(root, () => false, false)].filter(([, entry]) => entry.kind !== 'dir').map(([rel]) => `${dir}/${rel}`);
  });
  const hookLines = (sb: Sandbox) => installedHooks(readFileSync(join(sb.home, '.claude', 'settings.json'), 'utf-8'))
    .map(({ event, command }) => `${event} ${command.replaceAll(sb.home, '<HOME>')}`).sort();

  let fresh: { files: Set<string>; hooks: string[] };
  beforeAll(() => {
    const sb = createSandbox();
    try {
      runCliOk(sb, INIT);
      fresh = { files: new Set(installedFiles(sb)), hooks: hookLines(sb) };
    } finally {
      removeSandbox(sb);
    }
  }, 120_000);

  it.each([
    { release: '3.32', fixture: FIXTURE, archive: false },
    { release: '3.32', fixture: FIXTURE, archive: true },
    { release: '3.38', fixture: LAST_V3_FIXTURE, archive: false },
    { release: '3.38', fixture: LAST_V3_FIXTURE, archive: true },
  ])('over $release with the archive on: $archive', ({ fixture, archive }) => {
    const sb = createSandbox();
    try {
      installV3(sb, fixture);
      const settings = join(sb.home, '.claude', 'settings.json');
      const data = readManifestJson(settings);
      const user = { type: 'command', command: 'echo capture-turn memory-worker' };
      data.hooks.Stop[0].hooks.push(user);
      writeFileSync(settings, JSON.stringify(data));
      put(join(sb.repo, '.devflow'), [
        'memory/WORKING-MEMORY.md', 'curation/decisions.md', 'learning/pitfalls.md',
        'learning.backup-1/decisions.md', 'features/index.md', 'docs/note.md',
      ], 'keep\n');
      if (archive) {
        const consent = loadArchiveConsent();
        expect(consent.ok && consent.value.machineYes(join(sb.home, '.devflow'), '0.2.3').ok).toBe(true);
      }
      const before = projectFolders(sb.repo);

      runCliOk(sb, INIT);

      expect(hookLines(sb)).toEqual([...fresh.hooks, `Stop ${user.command}`].sort());
      expect(readManifestJson(settings).hooks.Stop.flatMap((group: { hooks: unknown[] }) => group.hooks)).toContainEqual(user);
      const upgraded = new Set(installedFiles(sb));
      expect([...upgraded].filter(file => !fresh.files.has(file))).toEqual([]);
      expect([...fresh.files].filter(file => !upgraded.has(file))).toEqual([]);
      expect(diffTree(before, projectFolders(sb.repo))).toEqual({ added: [], modified: [], removed: [] });
    } finally {
      removeSandbox(sb);
    }
  }, 120_000);
});
