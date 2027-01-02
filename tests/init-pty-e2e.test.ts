import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { ARCHIVE_STORAGE_LINE } from '../src/cli/commands/archive-copy.js';
import { INIT_SETTINGS } from '../src/cli/commands/init-seed.js';
import { resolveArchivePackage } from '../src/core/archive-bundle.js';
import { DEVFLOW_PLUGINS, partitionSelectablePlugins } from '../src/core/plugins.js';
import { CANCEL, ENTER, NEXT, REMOVE_DENY_LIST, SUBPROCESS_TIMEOUT_MS, createInitSandbox, runHeadless, runInitTerminal } from './init-pty-helpers.js';

const WORKFLOWS = 'Which commands?';
const LANGUAGES = 'Which languages?';
const SETUP = 'Use the recommended settings?';
const ARCHIVE = 'Turn on Unified long-term memory?';
const PROXY = 'Turn on external models?';
const COMPLIANCE = 'Turn on compliance?';
const STANDARDS = 'Which standards?';
const TRACKER = 'Which issue tracker?';
const GATE = 'Which level?';
const HUD = 'Turn on the status line?';
const KNOWLEDGE = 'Turn on feature knowledge?';
const RULES = 'Turn on rules?';
const DENY = 'Turn on the deny list?';
const MANAGED = 'Write the system file?';
const REMOVE_MANAGED = 'Change the system file?';
const SAFE_DELETE = 'Turn on safe-delete?';
const NEW_FLAGS = 'Turn on the new settings?';
const NEW_COMMANDS = 'Which new commands?';
const ARCHIVE_NAME = 'Unified long-term memory';
const ARCHIVE_COST = 'Cost on your Claude account, per project: at most one call in 30 minutes and ten in 24 hours, about 150,000 tokens a day.';
const SPACE = ' ';
const ARCHIVE_READY = { lessons: 'ready' } as const;
const ARCHIVE_ON = { v: 1, all: true, bundle: '0.2.5', projects: {} };
const ARCHIVE_OFF = { ...ARCHIVE_ON, all: false };
const ARCHIVE_PROJECT_ONLY = {
  ...ARCHIVE_OFF,
  projects: { '/other': { state: 'on', id: 'project-only-fixture', at: '2026-01-01T00:00:00.000Z' } },
};
const COMMON = [COMPLIANCE, TRACKER, GATE];
const ADVANCED = [HUD, KNOWLEDGE, RULES, PROXY, ...COMMON];
const ARCHIVE_QUESTIONS = (await resolveArchivePackage()).ok ? [ARCHIVE] : [];
const BASELINE = {
  Recommended: [WORKFLOWS, LANGUAGES, SETUP],
  Advanced: [WORKFLOWS, LANGUAGES, SETUP, ...ARCHIVE_QUESTIONS, ...ADVANCED, SAFE_DELETE, DENY, MANAGED],
  Second: [] as string[],
};
type Mode = keyof typeof BASELINE;
type Sandbox = ReturnType<typeof createInitSandbox>;

function sandboxForTest(): Sandbox {
  const sandbox = createInitSandbox();
  onTestFinished(sandbox.dispose);
  return sandbox;
}

const consentPath = (sandbox: Sandbox) => join(sandbox.home, '.devflow', 'archive', 'consent.json');
const manifestPath = (sandbox: Sandbox) => join(sandbox.home, '.devflow', 'manifest.json');

function stageArchive(sandbox: Sandbox) {
  const pkg = join(sandbox.home, 'archive-package');
  mkdirSync(join(pkg, 'dist'), { recursive: true });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({
    name: '@dean0x/archive', type: 'module', version: '0.2.5', bin: { archive: './dist/bin.js' },
  }));
  writeFileSync(join(pkg, 'dist', 'bin.js'), 'console.log("initialized");\n');
}

function saveConsent(sandbox: Sandbox, body: string) {
  mkdirSync(join(sandbox.home, '.devflow', 'archive'), { recursive: true, mode: 0o700 });
  writeFileSync(consentPath(sandbox), body, { mode: 0o600 });
}

function expectBox(result: { output: string }, title: string, question?: string) {
  const box = questionBox(result.output, title);
  if (question !== undefined) {
    const next = result.output.slice(result.output.indexOf(box) + box.length);
    expect(/^\s*│\s*◆ {2}([^\n]+)/u.exec(next)?.[1]?.trim(), title).toBe(question);
  }
  expect(box, title).toContain('Current setting:');
  expect(Math.max(...box.split('\n').map(line => [...line].length)), title).toBeLessThanOrEqual(80);
  return box;
}

function answers(mode: Mode, cancelAt?: string) {
  return (question: string) => {
    if (question === cancelAt) return CANCEL;
    if (!BASELINE[mode].includes(question)) return undefined;
    if (question === DENY || question === MANAGED || question === SAFE_DELETE) return NEXT + ENTER;
    if (question === SETUP && mode === 'Advanced') return NEXT + ENTER;
    return ENTER;
  };
}

function snapshotHome(home: string): Map<string, string> {
  const entries = readdirSync(home, { recursive: true, withFileTypes: true });
  expect(entries.length).toBeGreaterThan(0);
  expect(entries.length).toBeLessThan(4000);
  return new Map(entries.map(entry => {
    const file = join(entry.parentPath, entry.name);
    const mode = lstatSync(file).mode;
    let content = '';
    if (entry.isFile()) content = readFileSync(file, 'base64');
    if (entry.isSymbolicLink()) content = readlinkSync(file);
    return [relative(home, file), `${mode}:${content}`];
  }));
}

function questionBox(output: string, title: string): string {
  const box = new RegExp(`◇ {2}${title} ─[^╯]+╯`, 'u').exec(output)?.[0];
  expect(box, `Missing ${title} box`).toBeDefined();
  return box ?? '';
}

const boxText = (box: string) => box.split(/\r?\n/u)
  .map(line => line.replace(/^│/u, '').replace(/│$/u, '').trim()).join(' ').replaceAll(/ +/gu, ' ');

const TIMEOUT = SUBPROCESS_TIMEOUT_MS + 2_000;
const ROUTINE_DETAIL = [
  /Applied \d+ migration\(s\)/u,
  /Components installed via file copy/u,
  /Installation complete/u,
  /Installed \d+ generated skill reference\(s\)/u,
  /Compliance is off on this machine, so devflow installed no step/u,
];

describe.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')('init in a real terminal', () => {
  it.each(['Recommended', 'Advanced', 'Second'] as const)('records the %s questions in order', async mode => {
    const sandbox = sandboxForTest();
    if (mode === 'Second') {
      const first = await runInitTerminal(sandbox, answers('Recommended'));
      expect(first.status, first.output.slice(-3000)).toBe(0);
      expect(first.questions).toEqual(BASELINE.Recommended);
    }
    const path = join(sandbox.home, '.devflow', 'manifest.json');
    const previous = mode === 'Second' ? JSON.parse(readFileSync(path, 'utf8')).features : null;
    const result = await runInitTerminal(sandbox, answers(mode));
    if (mode === 'Second') expect(JSON.parse(readFileSync(path, 'utf8')).features).toEqual(previous);
    expect(result.status, result.output.slice(-3000)).toBe(0);
    expect(result.questions).toEqual(BASELINE[mode]);
    if (mode === 'Second') {
      const lines = result.output.split('\n').filter(line => line.replace(/^[│┌└◆▲●\s]+/u, '') !== '');
      expect.soft(lines).not.toContain('●  Components installed via file copy');
      expect.soft(lines.length).toBeLessThanOrEqual(6);
      const warnings = lines.filter(line => /[▲■]/u.test(line));
      expect(warnings).toEqual([expect.stringContaining('Deny list: off.')]);
      expect(result.output).toContain('Settings unchanged. To change: npx devflow-kit init --customize');
      expect(result.output).toContain('Deny list: off. To turn it on: npx devflow-kit security --enable');
    }
    if (mode === 'Advanced') {
      expect.soft(result.output).not.toMatch(/Compliance: disabled/u);
      expect.soft(result.output).not.toMatch(/Tracker: github \(default\)/u);
      expect.soft(result.output).not.toMatch(/Flags: \d+ active/u);
    }
    expect(existsSync(join(sandbox.home, '.devflow', 'manifest.json'))).toBe(true);
    expect(existsSync(sandbox.claudeCalls)).toBe(false);
  }, TIMEOUT + SUBPROCESS_TIMEOUT_MS);

  const recommended = { hud: true, knowledge: true, rules: true, gateLevel: 'lean', security: 'none', shell: true };
  const start = { hud: true, knowledge: false, rules: true, gateLevel: undefined, security: 'user', shell: false };
  const advanced = { ...start, gateLevel: 'standard', shell: true };
  const saved = { hud: false, knowledge: false, rules: false, gateLevel: 'full', security: 'none', shell: false };
  it.each([
    { source: 'new', mode: 'Recommended', flags: [], terminal: true, values: recommended },
    { source: 'new', mode: 'Advanced', flags: [], terminal: true, values: advanced },
    { source: 'new', mode: 'Second', flags: ['--recommended'], terminal: true, values: recommended },
    { source: 'new', mode: 'Second', flags: ['--recommended'], terminal: false, values: recommended },
    { source: 'new', mode: 'Second', flags: [], terminal: false, values: start },
    { source: 'saved', mode: 'Second', flags: [], terminal: true, values: saved },
    { source: 'saved', mode: 'Second', flags: ['--recommended'], terminal: true, values: saved },
    { source: 'saved', mode: 'Advanced', flags: ['--customize'], terminal: true, values: saved },
    { source: 'copy', mode: 'Second', flags: [], terminal: true, values: saved },
    { source: 'copy', mode: 'Second', flags: ['--plugin=plan'], terminal: true, values: saved },
    { source: 'saved', mode: 'Second', flags: [], terminal: false, values: saved },
    { source: 'rejected', mode: 'Advanced', flags: [], terminal: true, values: advanced },
    { source: 'rejected', mode: 'Second', flags: ['--recommended'], terminal: true, values: start },
    { source: 'rejected', mode: 'Second', flags: [], terminal: false, values: start },
    { source: 'saved', mode: 'Recommended', flags: ['--reset'], terminal: true, values: recommended },
    { source: 'saved', mode: 'Second', flags: ['--reset', '--recommended'], terminal: true, values: recommended },
  ] as const)('writes the value table: $source, $mode, $flags, terminal=$terminal', async ({ source, mode, flags, terminal, values }) => {
    const sandbox = sandboxForTest();
    const path = manifestPath(sandbox);
    if (source === 'rejected') {
      mkdirSync(join(sandbox.home, '.devflow'));
      writeFileSync(path, '{"features":{"hud":"wrong type"}}');
    } else if (source !== 'new') {
      const first = runHeadless(sandbox, ['init', '--no-hud', '--no-knowledge', '--no-rules',
        ...REMOVE_DENY_LIST, '--gate-level', 'full']);
      expect(first.status, first.stderr).toBe(0);
      if (source === 'copy') {
        const copy = join(sandbox.home, '.devflow', 'uninstall-copy');
        mkdirSync(copy);
        renameSync(path, join(copy, 'manifest.json'));
      }
    }
    if (terminal) {
      const result = await runInitTerminal(sandbox, question => {
        if (source === 'rejected' && (question === SAFE_DELETE || question === NEW_FLAGS)) return NEXT + ENTER;
        if (question === DENY || question === SAFE_DELETE) return ENTER;
        return answers(mode)(question);
      }, flags);
      expect(result.status, result.output.slice(-3000)).toBe(0);
      const reset = flags.some((flag: string) => flag === '--reset');
      const expected = BASELINE[mode].filter(question => question !== MANAGED &&
        (question !== SETUP || source === 'new' || reset)).flatMap(question =>
        source === 'rejected' && question === HUD ? [NEW_FLAGS, HUD] : [question]);
      expect(result.questions).toEqual(expected);
    } else {
      const result = runHeadless(sandbox, ['init', ...flags]);
      expect(result.status, result.stderr.slice(-3000)).toBe(0);
    }
    const { shell, gateLevel, ...features } = values;
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    expect(manifest.features).toMatchObject({ ...features, proxy: false, tracker: { provider: 'github' }, compliance: { enabled: false } });
    if (gateLevel === undefined) expect(manifest.features).not.toHaveProperty('gateLevel');
    else expect(manifest.features.gateLevel).toBe(gateLevel);
    const userSettings: unknown = JSON.parse(readFileSync(join(sandbox.home, '.claude', 'settings.json'), 'utf8'));
    if (values.hud) expect(userSettings).toHaveProperty('statusLine.type', 'command');
    else expect(userSettings).not.toHaveProperty('statusLine');
    if (values.security === 'user') expect(userSettings).toHaveProperty(['permissions', 'deny'], expect.arrayContaining(['Bash(sudo *)']));
    else expect(userSettings).not.toHaveProperty('permissions.deny');
    const profile = join(sandbox.home, '.bashrc');
    expect(existsSync(profile)).toBe(shell);
    if (shell) expect(readFileSync(profile, 'utf8')).toContain('# >>> Devflow safe-delete >>>');
    expect(existsSync(consentPath(sandbox))).toBe(false);
    expect(existsSync(sandbox.claudeCalls)).toBe(false);
  }, TIMEOUT + SUBPROCESS_TIMEOUT_MS);

  it.each([true, false])('keeps the five saved switches at %s without a question', async enabled => {
    const sandbox = sandboxForTest();
    const toggles = ['ambient', 'memory', 'curation', 'behavior'].map(name => `--${enabled ? '' : 'no-'}${name}`);
    const first = await runInitTerminal(sandbox, () => undefined, ['--recommended', ...toggles]);
    expect(first.status, first.output.slice(-3000)).toBe(0);
    const flag = runHeadless(sandbox, ['flags', enabled ? '--enable' : '--disable', 'suppress-attribution']);
    expect(flag.status, flag.stderr + flag.stdout).toBe(0);

    const path = join(sandbox.home, '.devflow', 'manifest.json');
    const saved = {
      ambient: enabled, memory: enabled, curation: enabled, behavior: enabled,
      flags: { 'suppress-attribution': enabled },
    };
    expect(JSON.parse(readFileSync(path, 'utf8')).features).toMatchObject(saved);
    for (const mode of ['Second', 'Advanced'] as const) {
      const result = await runInitTerminal(sandbox, question =>
        question === DENY || question === SAFE_DELETE ? ENTER : answers(mode)(question),
      mode === 'Advanced' ? ['--customize'] : []);
      expect(result.status, result.output.slice(-3000)).toBe(0);
      expect(result.questions).toEqual(BASELINE[mode].filter(question => question !== SETUP && question !== MANAGED));
      expect(JSON.parse(readFileSync(path, 'utf8')).features).toMatchObject(saved);
    }
  }, TIMEOUT + 3 * SUBPROCESS_TIMEOUT_MS);

  it('shows the commands and languages boxes before questions with no hints', async () => {
    const sandbox = sandboxForTest();
    writeFileSync(join(sandbox.repo, 'sample.ts'), 'export const value = 1;');
    const result = await runInitTerminal(sandbox, answers('Recommended'));
    expect.soft(result.output).not.toMatch(/◼ plan \(/u);
    expect.soft(result.output).not.toMatch(/◼ typescript \(/u);
    expect(result.status, result.output.slice(-3000)).toBe(0);
    for (const [title, question, text] of [
      ['Workflow commands', WORKFLOWS, 'writes a plan before the code changes'],
      ['Languages', LANGUAGES, 'Selected below: the ones that fit the files of this project.'],
    ]) {
      const box = questionBox(result.output, title);
      expect(box).toContain(text);
      expect(box).toContain('Current setting: not set');
      expect(result.output.indexOf(box)).toBeLessThan(result.output.indexOf(question));
      expect(box.split('\n').every(line => line.length <= 80)).toBe(true);
    }
  }, TIMEOUT);

  it('preselects the four starter commands and both detected languages', async () => {
    const sandbox = sandboxForTest();
    writeFileSync(join(sandbox.repo, 'sample.ts'), 'export const value = 1;');
    writeFileSync(join(sandbox.repo, 'main.go'), 'package main\n');
    const result = await runInitTerminal(sandbox, answers('Recommended'));
    expect(result.status, result.output.slice(-3000)).toBe(0);
    const manifest = JSON.parse(readFileSync(join(sandbox.home, '.devflow', 'manifest.json'), 'utf8'));
    expect(manifest.plugins).toEqual([
      'devflow-core-skills', 'devflow-plan', 'devflow-implement', 'devflow-code-review',
      'devflow-resolve', 'devflow-typescript', 'devflow-go',
    ]);
    expect(manifest.features).toMatchObject({
      hud: true, knowledge: true, rules: true, proxy: false, security: 'none', gateLevel: 'lean',
      compliance: { enabled: false }, tracker: { provider: 'github' },
      ambient: false, memory: false, curation: false, behavior: false, tdd: true, design: false,
      flags: { 'suppress-attribution': false },
    });
    expect(readFileSync(join(sandbox.home, '.bashrc'), 'utf8')).toContain('# >>> Devflow safe-delete >>>');
    const settings: unknown = JSON.parse(readFileSync(join(sandbox.home, '.claude', 'settings.json'), 'utf8'));
    expect(settings).toHaveProperty('statusLine.type', 'command');
    expect(settings).not.toHaveProperty('permissions.deny');
    expect(existsSync(join(sandbox.home, '.devflow', 'archive', 'consent.json'))).toBe(false);
    expect(result.output).toContain('Unified long-term memory: off.');
    if (ARCHIVE_QUESTIONS.length > 0) expect(result.output).toContain('To turn it on: npx devflow-kit archive --enable');
    expect(result.output).not.toContain('Recommended turns this on.');
    expect(result.output.indexOf('Recommended settings ─')).toBeGreaterThan(result.output.indexOf(LANGUAGES));
    const box = questionBox(result.output, 'Recommended settings');
    expect(boxText(box)).toContain('It also sets the quality gate level to lean and the issue tracker to GitHub.');
    expect(boxText(box)).toContain('Notes on your code, in files that Git shares');
    expect(box).toContain('No: you go through each setting and choose.');
    expect(box).toContain('rm moves files to the trash (changes ~/.bashrc)');
    expect(box).not.toMatch(/Deny list|Session archive|Unified long-term memory/i);
    expect(box.split('\n').every(line => line.length <= 80)).toBe(true);
    for (const detail of ROUTINE_DETAIL) expect.soft(result.output).not.toMatch(detail);
    expect(result.output).toContain([
      '●  Changed outside Claude Code: ~/.bashrc. Now rm moves files to the trash.',
      '│  It works in new terminals and new Claude Code sessions.',
      '│  To undo: npx devflow-kit safe-delete --disable',
    ].join('\n'));
  }, TIMEOUT);

  it.each([
    { flags: ['--gate-level', 'full', '--tracker', 'linear'], hudOnly: false, level: 'full', tracker: 'Linear' },
    { flags: [], hudOnly: true, level: 'standard', tracker: 'GitHub' },
  ])('names the gate level and tracker that Yes writes ($level, $tracker)', async ({ flags, hudOnly, level, tracker }) => {
    const sandbox = sandboxForTest();
    if (hudOnly) {
      const first = runHeadless(sandbox, ['init', '--hud-only']);
      expect(first.status, first.stderr).toBe(0);
      const path = join(sandbox.home, '.devflow', 'manifest.json');
      const manifest = JSON.parse(readFileSync(path, 'utf8'));
      writeFileSync(path, JSON.stringify({ ...manifest, features: { ...manifest.features, gateLevel: level } }));
    }
    const result = await runInitTerminal(sandbox, answers('Recommended'), flags);
    expect(result.status, result.output.slice(-3000)).toBe(0);
    const box = boxText(questionBox(result.output, 'Recommended settings'));
    expect(box).toContain(`It also sets the quality gate level to ${level} and the issue tracker to ${tracker}.`);
    const manifest = JSON.parse(readFileSync(join(sandbox.home, '.devflow', 'manifest.json'), 'utf8'));
    expect(manifest.features).toMatchObject({ gateLevel: level, tracker: { provider: tracker.toLowerCase() } });
  }, TIMEOUT + SUBPROCESS_TIMEOUT_MS);

  it('keeps the known settings record within its limit across two runs', async () => {
    const sandbox = sandboxForTest();
    const first = runHeadless(sandbox, ['init', '--recommended', '--no-archive']);
    expect(first.status, first.stderr).toBe(0);
    const path = join(sandbox.home, '.devflow', 'manifest.json');
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    const { 'gate-level': _level, ...known } = manifest.knownSettings;
    const extra = Object.fromEntries(Array.from({ length: 128 - Object.keys(known).length },
      (_, i) => [`later-setting-${i}`, '9.0.0']));
    writeFileSync(path, JSON.stringify({ ...manifest, knownSettings: { ...extra, ...known } }));

    const answer = await runInitTerminal(sandbox, question => question === GATE ? ENTER : undefined);
    expect(answer.status, answer.output.slice(-3000)).toBe(0);
    expect(answer.questions).toEqual([GATE]);
    const saved = JSON.parse(readFileSync(path, 'utf8')).knownSettings;
    expect(Object.keys(saved)).toHaveLength(128);
    expect(saved).toMatchObject({ ...known, 'gate-level': INIT_SETTINGS.gateLevel.since, 'later-setting-0': '9.0.0' });

    const repeat = await runInitTerminal(sandbox, () => undefined);
    expect(repeat.status, repeat.output.slice(-3000)).toBe(0);
    expect(repeat.questions).toEqual([]);
    expect(JSON.parse(readFileSync(path, 'utf8')).knownSettings).toEqual(saved);
  }, TIMEOUT + 2 * SUBPROCESS_TIMEOUT_MS);

  it('removes the saved safe-delete block only after No', async () => {
    const sandbox = sandboxForTest();
    const first = await runInitTerminal(sandbox, () => undefined, ['--recommended']);
    expect(first.status, first.output.slice(-3000)).toBe(0);
    const profile = join(sandbox.home, '.bashrc');
    const userBytes = '\n# user setting  \n';
    const installed = readFileSync(profile, 'utf8');
    expect(installed).toContain('# >>> Devflow safe-delete >>>');
    writeFileSync(profile, installed + userBytes);

    const result = await runInitTerminal(sandbox, question => {
      if (question === 'Turn on safe-delete?') return NEXT + ENTER;
      if (question === DENY) return ENTER;
      return answers('Advanced')(question);
    }, ['--customize']);
    expect(result.status, result.output.slice(-3000)).toBe(0);
    expect(result.questions).toContain('Turn on safe-delete?');
    expect(result.output).toContain('Current setting: on');
    expect(result.output).toContain('To change settings: npx devflow-kit init --customize');
    expect(result.output).not.toContain('Other settings unchanged');
    const safeDeleteBox = questionBox(result.output, 'Safe-delete');
    expect.soft(safeDeleteBox).toContain('~/.bashrc');
    expect.soft(safeDeleteBox).not.toContain(profile);
    expect(result.output).toContain('Safe-delete removed from ~/.bashrc');
    expect(readFileSync(profile, 'utf8')).toBe(userBytes);
  }, TIMEOUT + SUBPROCESS_TIMEOUT_MS);

  it('leaves safe-delete off without a terminal or mode flag', () => {
    const sandbox = sandboxForTest();
    const result = runHeadless(sandbox, ['init']);
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(join(sandbox.home, '.bashrc'))).toBe(false);
    expect(result.stdout).toContain('Safe-delete: off. To turn it on: npx devflow-kit safe-delete --enable');
    expect.soft(result.stdout).not.toMatch(/Off: [^\n]*(?:safe-delete|Unified long-term memory)/iu);
    expect.soft(result.stdout).not.toMatch(/\x1b\[(?:\?25[lh]|999D|J)/u);
    for (const detail of ROUTINE_DETAIL) expect.soft(result.stdout).not.toMatch(detail);
  }, TIMEOUT);

  it.each([
    ['compliance', COMPLIANCE, ['--no-compliance']],
    ['tracker', TRACKER, ['--tracker', 'linear']],
    ['gate-level', GATE, ['--gate-level', 'full']],
  ] as const)('asks only the missing %s setting after a partial install unless a flag supplies it', async (id, prompt, flags) => {
    const sandbox = sandboxForTest();
    const first = await runInitTerminal(sandbox, answers('Recommended'));
    expect(first.status).toBe(0);
    const path = join(sandbox.home, '.devflow', 'manifest.json');
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    expect(manifest).toHaveProperty(['knownSettings', id]);
    delete manifest.knownSettings[id];
    writeFileSync(path, JSON.stringify(manifest));

    const next = await runInitTerminal(sandbox, question => question === prompt ? ENTER : undefined);
    expect(next.status, next.output.slice(-3000)).toBe(0);
    expect(next.questions).toEqual([prompt]);
    const notice = '1 new setting since your last install';
    expect(next.output).toContain(notice);
    expect(next.output.indexOf(notice)).toBeLessThan(next.output.indexOf(prompt));
    expect(next.output).toContain('Other settings unchanged. To change: npx devflow-kit init --customize');
    expect(JSON.parse(readFileSync(path, 'utf8')).knownSettings).toHaveProperty(id);
    const third = await runInitTerminal(sandbox, () => undefined);
    expect(third.status, third.output.slice(-3000)).toBe(0);
    expect(third.questions).toEqual([]);
    expect(third.output).toContain('Installed again:');
    expect(third.output).toContain('Settings unchanged. To change: npx devflow-kit init --customize');
    expect(third.output).not.toContain('since your last install');
    expect(third.output).not.toContain('Other settings unchanged');
    expect(third.output).not.toContain('Installation complete');
    expect(third.output).not.toContain('Available commands');
    expect(third.output).not.toContain('Safe-delete already configured');

    const updated = JSON.parse(readFileSync(path, 'utf8'));
    delete updated.knownSettings[id];
    writeFileSync(path, JSON.stringify(updated));
    const partial = await runInitTerminal(sandbox, () => undefined, ['--plugin', 'plan']);
    expect(partial.status).toBe(0);
    expect(partial.questions).toEqual([]);
    expect(JSON.parse(readFileSync(path, 'utf8')).knownSettings).toEqual(updated.knownSettings);

    const beforeCancel = readFileSync(path, 'utf8');
    const cancel = await runInitTerminal(sandbox, question => question === prompt ? CANCEL : undefined);
    expect(cancel.status).toBe(0);
    expect(cancel.questions).toEqual([prompt]);
    expect(readFileSync(path, 'utf8')).toBe(beforeCancel);

    const override = await runInitTerminal(sandbox, () => undefined, flags);
    expect(override.status, override.output.slice(-3000)).toBe(0);
    expect(override.questions).toEqual([]);
    expect(override.output).not.toContain('since your last install');
    expect(JSON.parse(readFileSync(path, 'utf8')).knownSettings).toHaveProperty(id);
  }, TIMEOUT + 5 * SUBPROCESS_TIMEOUT_MS);

  it.each([true, false])('defers a new switch and records the new flag and command answer %s once', async enable => {
    const sandbox = sandboxForTest();
    const first = await runInitTerminal(sandbox, answers('Recommended'));
    expect(first.status).toBe(0);
    const manifestPath = join(sandbox.home, '.devflow', 'manifest.json');
    const settingsPath = join(sandbox.home, '.claude', 'settings.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
    expect(manifest.features.flags).toHaveProperty('tool-search', true);
    delete manifest.features.flags['tool-search'];
    delete manifest.features.flags.brief;
    delete settings.env.ENABLE_TOOL_SEARCH;
    expect(manifest).toHaveProperty(['knownSettings', 'rules']);
    delete manifest.knownSettings.rules;
    delete manifest.features.rules;
    manifest.knownPlugins = manifest.knownPlugins.filter((name: string) => name !== 'devflow-research');
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(settingsPath, JSON.stringify(settings));

    const variant = { newCommand: true };
    const headless = runHeadless(sandbox, ['init'], variant);
    expect(headless.status, headless.stderr).toBe(0);
    for (const line of ['New and off: Rules.', 'New and unchanged: Deferred tool loading.', 'New and not installed: research.']) {
      expect(headless.stdout.split('\n').filter(text => text.includes(line)), line).toHaveLength(1);
    }
    const deferred = JSON.parse(readFileSync(manifestPath, 'utf8'));
    expect(deferred.features.rules).toBe(false);
    expect(deferred.knownSettings).not.toHaveProperty('rules');
    expect(deferred.features.flags).not.toHaveProperty('tool-search');
    expect(deferred.features.flags).toHaveProperty('brief', false);
    expect(JSON.parse(readFileSync(settingsPath, 'utf8')).env).not.toHaveProperty('ENABLE_TOOL_SEARCH');

    expect(deferred.knownPlugins).not.toContain('devflow-research');
    expect(deferred.plugins).not.toContain('devflow-research');
    expect(existsSync(join(sandbox.home, '.claude', 'commands', 'devflow', 'research.md'))).toBe(false);

    const answer = await runInitTerminal(sandbox, question => {
      if (question === NEW_FLAGS) return enable ? ENTER : NEXT + ENTER;
      if (question === NEW_COMMANDS) return enable ? SPACE + ENTER : ENTER;
      return question === RULES ? ENTER : undefined;
    }, [], variant);
    expect(answer.status, answer.output.slice(-3000)).toBe(0);
    expect(answer.questions).toEqual([NEW_FLAGS, NEW_COMMANDS, RULES]);
    expectBox(answer, 'Claude Code settings', NEW_FLAGS);
    expectBox(answer, 'New commands', NEW_COMMANDS);
    expect(answer.output).toContain('2 new settings since your last install');
    expect(answer.output).toContain('Other settings unchanged. To change: npx devflow-kit init --customize');
    const recorded = JSON.parse(readFileSync(manifestPath, 'utf8'));
    expect(recorded.knownSettings).toHaveProperty('rules', INIT_SETTINGS.rules.since);
    expect(recorded.features.flags).toHaveProperty('tool-search', enable);
    const env = JSON.parse(readFileSync(settingsPath, 'utf8')).env;
    if (enable) expect(env).toHaveProperty('ENABLE_TOOL_SEARCH', 'true');
    else expect(env).not.toHaveProperty('ENABLE_TOOL_SEARCH');
    expect(recorded.knownPlugins).toContain('devflow-research');
    expect(recorded.plugins.includes('devflow-research')).toBe(enable);
    expect(existsSync(join(sandbox.home, '.claude', 'commands', 'devflow', 'research.md'))).toBe(enable);
    const final = await runInitTerminal(sandbox, () => undefined, [], variant);
    expect(final.status, final.output.slice(-3000)).toBe(0);
    expect(final.questions).toEqual([]);
  }, TIMEOUT + 3 * SUBPROCESS_TIMEOUT_MS);

  it('shows no saved rules choice when the manifest did not store one', async () => {
    const sandbox = sandboxForTest();
    const first = await runInitTerminal(sandbox, () => undefined, ['--recommended']);
    expect(first.status, first.output.slice(-3000)).toBe(0);
    const path = join(sandbox.home, '.devflow', 'manifest.json');
    const saved = JSON.parse(readFileSync(path, 'utf8'));
    delete saved.features.rules;
    delete saved.knownSettings.rules;
    writeFileSync(path, JSON.stringify(saved));

    const result = await runInitTerminal(sandbox, question => question === RULES ? ENTER : undefined);
    expect(result.status, result.output.slice(-3000)).toBe(0);
    const box = /◇ {2}Rules ─[^╯]+╯/u.exec(result.output)?.[0];
    expect(box).toContain('Current setting: not set');
    expect(JSON.parse(readFileSync(path, 'utf8')).features.rules).toBe(false);
  }, TIMEOUT + SUBPROCESS_TIMEOUT_MS);

  it.each([
    ['Enter', ENTER, 'standard'],
    ['the next level', NEXT + ENTER, 'lean'],
  ])('writes the gate level after %s in a real terminal', async (_choice, keys, level) => {
    const sandbox = sandboxForTest();
    const answer = answers('Advanced');
    const result = await runInitTerminal(sandbox, question => question === GATE ? keys : answer(question));
    expect(result.status, result.output.slice(-3000)).toBe(0);
    const boxes = [...result.output.matchAll(/◇ {2}Quality gate level ─[^╯]+╯[^◆]*◆ {2}Which level\?\n(?:│[^\n]*\n)+└/gu)];
    expect(boxes).toHaveLength(1);
    const screen = boxes[0]?.[0];
    expect(screen).toContain('Current setting: standard (default)');
    expect(screen).toMatch(/│ {2}● standard\s*\n/u);
    expect(screen?.split('\n').every(line => line.length <= 80)).toBe(true);
    const { features } = JSON.parse(readFileSync(join(sandbox.home, '.devflow', 'manifest.json'), 'utf8'));
    expect(features.gateLevel).toBe(level);
  }, TIMEOUT);

  it('fits the boxes of all commands and all languages and asks right after each one', async () => {
    const sandbox = sandboxForTest();
    const { workflow, language } = partitionSelectablePlugins(DEVFLOW_PLUGINS);
    const names = [...workflow, ...language].map(plugin => plugin.name.replace('devflow-', ''));
    const first = runHeadless(sandbox, ['init', '--recommended', '--plugin', names.join(',')]);
    expect(first.status, first.stderr).toBe(0);
    const result = await runInitTerminal(sandbox, question =>
      question === WORKFLOWS ? ENTER : question === LANGUAGES ? CANCEL : undefined, ['--customize']);
    expect(result.questions).toEqual([WORKFLOWS, LANGUAGES]);
    for (const [title, question, plugins] of [
      ['Workflow commands', WORKFLOWS, workflow],
      ['Languages', LANGUAGES, language],
    ] as const) {
      const text = boxText(expectBox(result, title, question));
      expect(text).toContain(`(+${plugins.length - 3} more)`);
    }
  }, TIMEOUT + SUBPROCESS_TIMEOUT_MS);

  it('shows the saved settings in 80 columns and keeps the manifest and files on Enter', async () => {
    const sandbox = sandboxForTest();
    const frameworks = ['gdpr', 'hipaa', 'pci-dss', 'soc2', 'iso-27001', 'sox'];
    const first = await runInitTerminal(sandbox, () => undefined, [
      '--recommended', '--no-hud', '--knowledge', '--no-rules', '--no-proxy', '--security', 'user',
      '--compliance', frameworks.join(','), '--tracker', 'linear', '--gate-level', 'full',
    ]);
    expect(first.status, first.output.slice(-3000)).toBe(0);
    const manifestPath = '.devflow/manifest.json';
    const saved = JSON.parse(readFileSync(join(sandbox.home, manifestPath), 'utf8'));
    const before = [snapshotHome(sandbox.home), snapshotHome(sandbox.repo)];
    const questions = BASELINE.Advanced.filter(question => question !== SETUP && question !== MANAGED);
    const result = await runInitTerminal(sandbox, question =>
      question === STANDARDS || questions.includes(question) ? ENTER : undefined, ['--customize']);
    expect(result.status, result.output.slice(-3000)).toBe(0);

    const commands: readonly string[] = Object.values(INIT_SETTINGS).map(setting => setting.command);
    for (const [title, question, current, copy] of [
      ['Status line', HUD, 'off', 'Shows Git state, context use and cost'],
      ['Feature knowledge', KNOWLEDGE, 'on', 'They commit the notes to your branch'],
      ['Rules', RULES, 'off', 'Gives Claude short engineering rules'],
      ['External models', PROXY, 'off', 'such as GPT or Kimi'],
      ['Compliance', COMPLIANCE, 'On (GDPR, HIPAA, PCI DSS, SOC 2, ISO 27001, SOX)', 'GDPR'],
      ['Issue tracker', TRACKER, 'Linear', 'Pull requests stay on GitHub.'],
      ['Quality gate level', GATE, 'full', 'Sets how much the commands check.'],
      ['Safe-delete', SAFE_DELETE, 'on', 'in your terminal and in Claude Code.'],
      ['Deny list', DENY, 'user settings', 'sudo and eval'],
      ...ARCHIVE_QUESTIONS.map(question => ['Unified long-term memory', question, 'not set', 'Keeps private copies']),
    ]) {
      const boxes = [...result.output.matchAll(new RegExp(`◇ {2}${title} ─([^╯]+╯)\\s*│\\s*◆ {2}([^\\n]+)`, 'gu'))];
      expect(boxes, title).toHaveLength(1);
      const body = boxes[0]?.[1] ?? '';
      expect(boxes[0]?.[2]).toBe(question);
      expect(body).toContain(`Current setting: ${current}`);
      expect(body).toContain(copy);
      expect(boxes[0]?.[0].split('\n').every(line => line.length <= 80)).toBe(true);
      for (const command of body.matchAll(/\b(?:npx devflow-kit|devflow) [a-z][a-z-]*(?: --[a-z-]+(?: [a-z-]+)?)?/gu)) {
        expect(commands).toContain(command[0]);
      }
    }
    expect(result.questions.slice(result.questions.indexOf(COMPLIANCE), result.questions.indexOf(TRACKER) + 1))
      .toEqual([COMPLIANCE, STANDARDS, TRACKER]);
    const manifest = JSON.parse(readFileSync(join(sandbox.home, manifestPath), 'utf8'));
    expect({ ...manifest, updatedAt: undefined }).toEqual({ ...saved, updatedAt: undefined });
    const after = [snapshotHome(sandbox.home), snapshotHome(sandbox.repo)];
    expect(after.map(files => [...files.keys()].sort())).toEqual(before.map(files => [...files.keys()].sort()));
    for (const [index, files] of before.entries()) {
      const changed = [...files.keys()].filter(path =>
        (index !== 0 || path !== manifestPath) && after[index]?.get(path) !== files.get(path));
      expect(changed).toEqual([]);
    }
  }, TIMEOUT + SUBPROCESS_TIMEOUT_MS);

  it.each([false, true])('discloses archive cost before Recommended enables it (flag: %s)', async byFlag => {
    const sandbox = sandboxForTest();
    stageArchive(sandbox);
    const result = await runInitTerminal(sandbox, (question, visible) => {
      if (question === SETUP) {
        const text = boxText(expectBox({ output: visible }, 'Recommended settings', SETUP));
        for (const part of [ARCHIVE_NAME, ARCHIVE_STORAGE_LINE, ARCHIVE_COST]) expect(text).toContain(part);
      }
      return byFlag ? undefined : answers('Recommended')(question);
    }, byFlag ? ['--recommended'] : [], { ...ARCHIVE_READY, traceFirstWrite: true });
    expect(result.status, result.output.slice(-3000)).toBe(0);
    expect(result.questions).toEqual(byFlag ? [] : BASELINE.Recommended);
    if (byFlag) {
      const disclosure = questionBox(result.output, ARCHIVE_NAME);
      const write = result.output.indexOf('INIT TEST FIRST WRITE');
      for (const part of [ARCHIVE_STORAGE_LINE, ARCHIVE_COST]) expect(boxText(disclosure)).toContain(part);
      expect(write).toBeGreaterThan(result.output.indexOf(disclosure) + disclosure.length);
    }
    expect(existsSync(consentPath(sandbox))).toBe(true);
    expect(JSON.parse(readFileSync(consentPath(sandbox), 'utf8'))).toMatchObject({ all: true, bundle: '0.2.5' });
    expect(existsSync(sandbox.claudeCalls)).toBe(false);
  }, TIMEOUT);

  it.each([false, true])('asks about archive at most once when lessons arrive (saved Yes: %s)', async savedYes => {
    const sandbox = sandboxForTest();
    stageArchive(sandbox);
    const first = runHeadless(sandbox, ['init', '--recommended']);
    expect(first.status, first.stderr).toBe(0);
    if (savedYes) saveConsent(sandbox, JSON.stringify(ARCHIVE_ON));
    const result = await runInitTerminal(sandbox, question => question === ARCHIVE ? ENTER : undefined, [], ARCHIVE_READY);
    expect(result.status, result.output.slice(-3000)).toBe(0);
    expect(result.questions).toEqual(savedYes ? [] : [ARCHIVE]);
    if (!savedYes) {
      const box = expectBox(result, ARCHIVE_NAME);
      expect(box).toContain('Current setting: not set');
      expect(boxText(box)).toContain(ARCHIVE_COST);
      expect(result.output).toMatch(/│ {2}○ Yes\s*\n│ {2}● No\s*\n/u);
      expect(existsSync(consentPath(sandbox))).toBe(false);
      const repeat = await runInitTerminal(sandbox, () => undefined, [], ARCHIVE_READY);
      expect(repeat.status, repeat.output.slice(-3000)).toBe(0);
      expect(repeat.questions).toEqual([]);
    } else expect(JSON.parse(readFileSync(consentPath(sandbox), 'utf8'))).toMatchObject(ARCHIVE_ON);
    expect(existsSync(sandbox.claudeCalls)).toBe(false);
  }, TIMEOUT + 2 * SUBPROCESS_TIMEOUT_MS);

  it.each([
    { state: 'saved No', body: JSON.stringify(ARCHIVE_OFF), duringSetup: false },
    { state: 'invalid', body: '{ invalid consent', duringSetup: false },
    { state: 'project-only', body: JSON.stringify(ARCHIVE_PROJECT_ONLY), duringSetup: false },
    { state: 'No during setup', body: JSON.stringify(ARCHIVE_OFF), duringSetup: true },
  ])('keeps machine archive off with $state consent', async ({ body, duringSetup }) => {
    const sandbox = sandboxForTest();
    stageArchive(sandbox);
    if (!duringSetup) saveConsent(sandbox, body);
    const result = await runInitTerminal(sandbox, question => {
      if (duringSetup && question === SETUP) saveConsent(sandbox, body);
      return duringSetup ? answers('Recommended')(question) : undefined;
    }, duringSetup ? [] : ['--recommended'], ARCHIVE_READY);
    expect(result.status, result.output.slice(-3000)).toBe(0);
    expect(result.questions).toEqual(duringSetup ? BASELINE.Recommended : []);
    expect(readFileSync(consentPath(sandbox), 'utf8')).toBe(body);
    expect(result.output).not.toContain(`${ARCHIVE_NAME}: on.`);
    expect(existsSync(sandbox.claudeCalls)).toBe(false);
  }, TIMEOUT);

  it.each([
    ['on for some projects only', JSON.stringify(ARCHIVE_PROJECT_ONLY)],
    ['init could not check consent', '{ invalid consent'],
  ])('reports archive %s if machine enable does not complete', async (outcome, body) => {
    const sandbox = sandboxForTest();
    stageArchive(sandbox);
    const result = await runInitTerminal(sandbox, question => {
      if (question === SETUP) saveConsent(sandbox, body);
      return answers('Recommended')(question);
    }, [], ARCHIVE_READY);
    expect(result.status, result.output.slice(-3000)).toBe(0);
    expect(readFileSync(consentPath(sandbox), 'utf8')).toBe(body);
    expect.soft(result.output).not.toContain(`${ARCHIVE_NAME}: off.`);
    expect(result.output).toContain(`${ARCHIVE_NAME}: ${outcome}.`);
  }, TIMEOUT);

  it.each([
    ['old-node', 'It needs Node.js 22.22 or later.'],
    ['missing', 'Its package is not installed.'],
  ] as const)('finishes setup without an archive question when unavailable: %s', async (lessons, reason) => {
    const sandbox = sandboxForTest();
    stageArchive(sandbox);
    const result = await runInitTerminal(sandbox, answers('Advanced'), ['--customize'], { lessons });
    expect(result.status, result.output.slice(-3000)).toBe(0);
    expect(result.questions).toEqual(BASELINE.Advanced.filter(question => question !== SETUP && question !== ARCHIVE));
    expect(result.output).toContain(reason);
    expect(existsSync(manifestPath(sandbox))).toBe(true);
    expect(existsSync(consentPath(sandbox))).toBe(false);
  }, TIMEOUT);

  it.each(['--customize', '--advanced'])('asks the setting questions directly with %s', async flag => {
    const sandbox = sandboxForTest();
    const result = await runInitTerminal(sandbox, answers('Advanced'), [flag]);
    expect(result.status, result.output.slice(-3000)).toBe(0);
    expect(result.questions).toEqual(BASELINE.Advanced.filter(question => question !== SETUP));
  }, TIMEOUT);

  it('starts with knowledge off and the deny list in user settings after No', async () => {
    const sandbox = sandboxForTest();
    const answer = answers('Advanced');
    const result = await runInitTerminal(sandbox, question => question === DENY ? ENTER : answer(question));
    expect(result.status, result.output.slice(-3000)).toBe(0);
    const manifest = JSON.parse(readFileSync(join(sandbox.home, '.devflow', 'manifest.json'), 'utf8'));
    expect(manifest.features).toMatchObject({ knowledge: false, security: 'user' });
    expect(result.questions).not.toContain(MANAGED);
  }, TIMEOUT);

  it('can cancel explicit managed settings in a terminal without a file change', async () => {
    const sandbox = sandboxForTest();
    const before = [snapshotHome(sandbox.home), snapshotHome(sandbox.repo)];
    const result = await runInitTerminal(sandbox, question => question === MANAGED ? CANCEL : undefined, ['--security', 'managed', '--plugin', 'plan']);
    expect(result.status, result.output.slice(-3000)).toBe(0);
    expect(result.questions).toEqual([MANAGED]);
    const box = /◇ {2}Managed settings ─[^╯]+╯/u.exec(result.output)?.[0];
    expect(box).toContain('If init needs sudo, the system may ask for your password.');
    expect(box?.split('\n').every(line => line.length <= 80)).toBe(true);
    expect([snapshotHome(sandbox.home), snapshotHome(sandbox.repo)]).toEqual(before);
  }, TIMEOUT);

  it('keeps both settings files and the saved mode after a plain second init', async () => {
    const sandbox = sandboxForTest();
    const first = await runInitTerminal(sandbox, () => undefined, ['--recommended', '--security', 'user']);
    expect(first.status).toBe(0);
    const user = join(sandbox.home, '.claude', 'settings.json');
    const managed = join(sandbox.home, 'managed-settings.json');
    const manifest = join(sandbox.home, '.devflow', 'manifest.json');
    const settings = JSON.parse(readFileSync(user, 'utf8'));
    writeFileSync(managed, JSON.stringify({ permissions: { deny: settings.permissions.deny } }));
    delete settings.permissions;
    writeFileSync(user, JSON.stringify(settings, null, 2) + '\n');
    const record = JSON.parse(readFileSync(manifest, 'utf8'));
    record.features.security = 'managed';
    writeFileSync(manifest, JSON.stringify(record));
    const before = [readFileSync(user), readFileSync(managed)];

    const result = await runInitTerminal(sandbox, () => undefined);

    expect(result.status, result.output.slice(-3000)).toBe(0);
    expect(result.questions).toEqual([]);
    expect([readFileSync(user), readFileSync(managed)]).toEqual(before);
    expect(JSON.parse(readFileSync(manifest, 'utf8')).features.security).toBe('managed');
  }, TIMEOUT + SUBPROCESS_TIMEOUT_MS);

  it('asks about the deny list after the managed file can be checked again', async () => {
    const sandbox = sandboxForTest();
    const managed = join(sandbox.home, 'managed-settings.json');
    writeFileSync(managed, '{');

    const first = await runInitTerminal(sandbox, answers('Advanced'));
    expect(first.status, first.output.slice(-3000)).toBe(0);
    expect(first.questions).not.toContain(DENY);
    expect(first.questions).not.toContain(MANAGED);
    expect(first.output).toContain('Init cannot check');
    expect(readFileSync(managed, 'utf8')).toBe('{');

    writeFileSync(managed, '{}');
    const second = await runInitTerminal(sandbox, answers('Advanced'));
    expect(second.status, second.output.slice(-3000)).toBe(0);
    expect(second.questions).toContain(DENY);
  }, TIMEOUT + SUBPROCESS_TIMEOUT_MS);

  it.each([CANCEL, NEXT + ENTER])('keeps a managed list when the removal question is not approved', async answer => {
    const sandbox = sandboxForTest();
    const first = await runInitTerminal(sandbox, () => undefined, ['--recommended', '--security', 'user']);
    expect(first.status).toBe(0);
    const user = join(sandbox.home, '.claude', 'settings.json');
    const managed = join(sandbox.home, 'managed-settings.json');
    const manifest = join(sandbox.home, '.devflow', 'manifest.json');
    const deny = JSON.parse(readFileSync(user, 'utf8')).permissions.deny;
    const managedText = JSON.stringify({ permissions: { deny } });
    writeFileSync(managed, managedText);
    const before = [snapshotHome(sandbox.home), snapshotHome(sandbox.repo)];

    const result = await runInitTerminal(sandbox, question => question === REMOVE_MANAGED ? answer : undefined, REMOVE_DENY_LIST);

    expect(result.status, result.output.slice(-3000)).toBe(0);
    expect(result.questions).toEqual([REMOVE_MANAGED]);
    expect(readFileSync(managed, 'utf8')).toBe(managedText);
    expect(expectBox(result, 'Managed settings', REMOVE_MANAGED)).toContain('Current setting: both files');
    if (answer === CANCEL) expect([snapshotHome(sandbox.home), snapshotHome(sandbox.repo)]).toEqual(before);
    else {
      expect(result.output).toContain('The deny list stays in managed settings.');
      expect(JSON.parse(readFileSync(manifest, 'utf8')).features.security).toBe('managed');
    }
  }, TIMEOUT + SUBPROCESS_TIMEOUT_MS);

  it('uses the Recommended profile after Yes on a terminal reset', async () => {
    const sandbox = sandboxForTest();
    const first = await runInitTerminal(sandbox, () => undefined, ['--recommended', '--no-knowledge', '--no-hud']);
    expect(first.status, first.output.slice(-3000)).toBe(0);

    const result = await runInitTerminal(sandbox, answers('Recommended'), ['--reset']);
    expect(result.status, result.output.slice(-3000)).toBe(0);
    expect(result.questions).toEqual(BASELINE.Recommended);
    const manifest = JSON.parse(readFileSync(join(sandbox.home, '.devflow', 'manifest.json'), 'utf8'));
    expect(manifest.features).toMatchObject({ knowledge: true, hud: true, security: 'none', gateLevel: 'lean' });
  }, TIMEOUT + SUBPROCESS_TIMEOUT_MS);

  it('starts from new install values after HUD-only when there is no uninstall copy', async () => {
    const sandbox = sandboxForTest();
    const hud = await runInitTerminal(sandbox, () => undefined, ['--hud-only']);
    expect(hud.status, hud.output.slice(-3000)).toBe(0);

    const result = await runInitTerminal(sandbox, () => undefined, ['--recommended']);
    expect(result.status, result.output.slice(-3000)).toBe(0);
    expect(result.questions).toEqual([]);
    const manifest = JSON.parse(readFileSync(join(sandbox.home, '.devflow', 'manifest.json'), 'utf8'));
    expect(manifest.features).toMatchObject({ hud: true, rules: true });
  }, TIMEOUT + SUBPROCESS_TIMEOUT_MS);

  it.each([false, true])('keeps archive and safe-delete off over a rejected manifest (HUD-only first: %s)', async hudFirst => {
    const sandbox = sandboxForTest();
    const devflow = join(sandbox.home, '.devflow');
    mkdirSync(devflow);
    const manifestPath = join(devflow, 'manifest.json');
    writeFileSync(manifestPath, '{"features":{"gateLevel":"lean"}}');
    if (hudFirst) {
      const hud = await runInitTerminal(sandbox, () => undefined, ['--hud-only']);
      expect(hud.status, hud.output.slice(-3000)).toBe(0);
      expect(JSON.parse(readFileSync(manifestPath, 'utf8'))).toMatchObject({ plugins: [], knownPlugins: [] });
    }

    const result = await runInitTerminal(sandbox, () => undefined, ['--recommended']);
    expect(result.status, result.output.slice(-3000)).toBe(0);
    expect(result.questions).toEqual([]);
    expect(existsSync(join(sandbox.home, '.bashrc'))).toBe(false);
    expect(existsSync(join(devflow, 'archive', 'consent.json'))).toBe(false);
    expect(JSON.parse(readFileSync(manifestPath, 'utf8'))).toMatchObject({ features: { gateLevel: 'lean', knowledge: false } });
  }, TIMEOUT + SUBPROCESS_TIMEOUT_MS);

  it.each([true, false])('uses the flag value on disk after a question (new hand value: %s)', async addHandValue => {
    const sandbox = sandboxForTest();
    const path = join(sandbox.home, '.claude', 'settings.json');
    if (!addHandValue) writeFileSync(path, '{"showTurnDuration":false}');
    const answer = answers('Recommended');
    const result = await runInitTerminal(sandbox, question => {
      if (question === SETUP) writeFileSync(path, addHandValue ? '{"showTurnDuration":false}' : '{}');
      return answer(question);
    });
    expect(result.status, result.output.slice(-3000)).toBe(0);
    expect(JSON.parse(readFileSync(path, 'utf8')).showTurnDuration).toBe(!addHandValue);
    const saved = JSON.parse(readFileSync(join(sandbox.home, '.devflow', 'manifest.json'), 'utf8'));
    expect(saved.features.flags['show-turn-duration']).toBe(!addHandValue);
  }, TIMEOUT);

  it('warns about a rejected manifest before it asks a question', async () => {
    const sandbox = sandboxForTest();
    const devflow = join(sandbox.home, '.devflow');
    mkdirSync(devflow);
    writeFileSync(join(devflow, 'manifest.json'), '{"features":{"gateLevel":"lean"}}');

    const result = await runInitTerminal(sandbox, answers('Advanced', WORKFLOWS));
    expect(result.status, result.output.slice(-3000)).toBe(0);
    expect(result.questions).toEqual([WORKFLOWS]);
    const warning = result.output.indexOf('Could not read the saved settings');
    expect(warning).toBeGreaterThanOrEqual(0);
    expect(warning).toBeLessThan(result.output.indexOf(WORKFLOWS));
  }, TIMEOUT);

  it('cancels at the archive question without a file change on each supported Node', async () => {
    const sandbox = sandboxForTest();
    stageArchive(sandbox);
    const before = [snapshotHome(sandbox.home), snapshotHome(sandbox.repo)];
    const result = await runInitTerminal(sandbox, question =>
      question === SETUP ? undefined : answers('Advanced', ARCHIVE)(question), ['--customize'], ARCHIVE_READY);
    expect(result.status, result.output.slice(-3000)).toBe(0);
    expect(result.questions.at(-1)).toBe(ARCHIVE);
    expect(result.output).toContain('Installation cancelled.');
    expect([snapshotHome(sandbox.home), snapshotHome(sandbox.repo)]).toEqual(before);
  }, TIMEOUT);

  it.each([...BASELINE.Advanced, STANDARDS, NEW_FLAGS, NEW_COMMANDS])(
    'cancels at "%s" without a file change', async question => {
      const sandbox = sandboxForTest();
      const variant = { newCommand: question === NEW_COMMANDS };
      if (question === NEW_FLAGS || question === NEW_COMMANDS) {
        const first = runHeadless(sandbox, ['init', '--recommended']);
        expect(first.status, first.stderr).toBe(0);
        const path = manifestPath(sandbox);
        const saved = JSON.parse(readFileSync(path, 'utf8'));
        if (question === NEW_FLAGS) delete saved.features.flags['show-turn-duration'];
        else saved.knownPlugins = saved.knownPlugins.filter((name: string) => name !== 'devflow-research');
        writeFileSync(path, JSON.stringify(saved));
        // A matching hand-set value does not trigger the flag question.
        if (question === NEW_FLAGS) {
          const settings = join(sandbox.home, '.claude', 'settings.json');
          const { showTurnDuration: _duration, ...other } = JSON.parse(readFileSync(settings, 'utf8'));
          writeFileSync(settings, JSON.stringify(other));
        }
      }
      const before = [snapshotHome(sandbox.home), snapshotHome(sandbox.repo)];
      const result = await runInitTerminal(sandbox, current => {
        if (current === COMPLIANCE && question === STANDARDS) return NEXT + ENTER;
        return answers('Advanced', question)(current);
      }, [], variant);
      if (question === MANAGED) expectBox(result, 'Managed settings');
      expect(result.status, result.output.slice(-3000)).toBe(0);
      expect(result.questions.at(-1)).toBe(question);
      expect(result.output).toContain('Installation cancelled.');
      expect([snapshotHome(sandbox.home), snapshotHome(sandbox.repo)]).toEqual(before);
      expect(existsSync(sandbox.claudeCalls)).toBe(false);
    }, TIMEOUT,
  );

});
