import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enumerateDryRunExtras, runFullPhaseForScope, type ConfirmPrompt } from '../../src/cli/commands/uninstall.js';
import { loadArchiveConsent } from '../../src/core/archive-consent.js';
import { scriptsDir } from '../../src/core/assets.js';
import { sandboxEnv } from '../helpers.js';

const VERSION = '1.2.3';
const FAKE_BIN = `
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
const cwd = process.cwd();
const key = join(cwd, '.git');
const consent = JSON.parse(readFileSync(process.env.ARCHIVE_CONSENT_FILE, 'utf8'));
if (consent.all || consent.projects[key].state === 'on') throw new Error('Consent still on');
const args = process.argv.slice(2);
appendFileSync(join(process.env.HOME, 'archive-calls'), JSON.stringify([basename(cwd), ...args]) + '\\n');
if (existsSync(join(key, 'fail-cleanup'))) {
  console.error('IO_ERROR: Cleanup failed.');
  process.exitCode = 1;
} else {
  if (existsSync(join(key, 'switch-bundle'))) {
    writeFileSync(process.env.ARCHIVE_CONSENT_FILE, JSON.stringify({ ...consent, bundle: '1.0.0' }));
  }
  const store = join(key, 'archive-store');
  if (!existsSync(store)) console.log('No store was found. No owned hook entries were found.');
  else if (args.includes('--purge')) {
    rmSync(store, { recursive: true });
    console.log('uninstalled and purged');
  } else console.log('uninstalled');
  console.log('The MCP entry can still be there. To remove it, run in this project: claude mcp remove archive -s local');
}
`;

let home: string;
let devflowDir: string;
let archiveDir: string;
let claudeDir: string;
let devflowScriptsDir: string;
let consent: ReturnType<typeof loadArchiveConsent> & { ok: true };
let output: string[];

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'archive-uninstall-')));
  vi.stubEnv('HOME', home);
  devflowDir = join(home, '.devflow');
  archiveDir = join(devflowDir, 'archive');
  claudeDir = join(home, '.claude');
  devflowScriptsDir = join(devflowDir, 'scripts');
  const loaded = loadArchiveConsent();
  if (!loaded.ok) throw new Error(`Could not load the consent writer: ${loaded.error.kind}`);
  consent = loaded;
  output = [];
  vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { output.push(String(chunk)); return true; });
  vi.spyOn(process.stderr, 'write').mockImplementation(chunk => { output.push(String(chunk)); return true; });
  installScripts();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

function installScripts(): void {
  mkdirSync(join(devflowScriptsDir, 'lib'), { recursive: true });
  cpSync(join(scriptsDir(), 'archive.mjs'), join(devflowScriptsDir, 'archive.mjs'));
  cpSync(join(scriptsDir(), 'lib', 'archive-consent.cjs'), join(devflowScriptsDir, 'lib', 'archive-consent.cjs'));
  cpSync(join(scriptsDir(), 'lib', 'archive-runtime.cjs'), join(devflowScriptsDir, 'lib', 'archive-runtime.cjs'));
}

function installBundle(): void {
  mkdirSync(archiveDir, { mode: 0o700, recursive: true });
  for (const name of [VERSION, '1.0.0', '.stage-leftover', 'compile-cache']) mkdirSync(join(archiveDir, name));
  writeFileSync(join(archiveDir, VERSION, 'package.json'), '{"type":"module"}');
  writeFileSync(join(archiveDir, VERSION, 'bin.js'), FAKE_BIN);
  expect(consent.value.machineYes(devflowDir, VERSION).ok).toBe(true);
}

function makeProject(name: string, state: 'on' | 'no' = 'on'): string {
  const root = join(home, name);
  mkdirSync(root);
  const git = spawnSync('git', ['init', '-q'], {
    cwd: root, env: sandboxEnv(home), encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL',
  });
  expect(git.status, git.stderr).toBe(0);
  const key = join(root, '.git');
  const change = state === 'on' ? consent.value.projectYes(devflowDir, key, VERSION) : consent.value.projectForbidden(devflowDir, key);
  expect(change.ok).toBe(true);
  mkdirSync(join(key, 'archive-store'));
  writeFileSync(join(key, 'archive-store', 'data'), 'data');
  writeFileSync(join(key, 'devflow-archive-code'), 'IO_ERROR\n');
  return key;
}

const run = (opts: { isTTY?: boolean; keepDocs?: boolean; confirm?: ConfirmPrompt } = {}) => runFullPhaseForScope({
  scope: 'user', claudeDir, devflowDir, devflowScriptsDir, verbose: false,
  keepDocs: opts.keepDocs ?? false, isTTY: opts.isTTY ?? false, confirm: opts.confirm,
});
const calls = () => readFileSync(join(home, 'archive-calls'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
const consentPath = () => consent.value.consentPath(devflowDir);
const readEntry = (key: string) => JSON.parse(readFileSync(consentPath(), 'utf8')).projects[key];
function expectInstallKept(): void {
  expect(existsSync(join(devflowScriptsDir, 'archive.mjs'))).toBe(true);
  expect(existsSync(join(archiveDir, VERSION))).toBe(true);
  expect(existsSync(consentPath())).toBe(true);
}

describe('full archive uninstall', () => {
  it('records off first, lists stores that stay and prints the manual MCP command', async () => {
    installBundle();
    const first = makeProject('one');
    const second = makeProject('two', 'no');
    mkdirSync(join(archiveDir, 'consent.lock'));
    utimesSync(join(archiveDir, 'consent.lock'), new Date(0), new Date(0));
    const confirm = vi.fn<ConfirmPrompt>().mockResolvedValue(false);
    expect(await run({ isTTY: true, confirm })).toBe('complete');
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ initialValue: false, message: expect.stringMatching(/archive store/i) }));
    expect(calls()).toEqual([['one', 'uninstall'], ['two', 'uninstall']]);
    const text = output.join('');
    for (const key of [first, second]) {
      expect(text).toContain(`The store stays: ${join(key, 'archive-store')}, 4 bytes. Deletion of the clone deletes it too. To delete it later, delete this folder.`);
      expect(existsSync(join(key, 'archive-store'))).toBe(true);
      expect(existsSync(join(key, 'devflow-archive-code'))).toBe(false);
    }
    expect(text).not.toContain('devflow archive --purge');
    expect(text).toContain('claude mcp remove archive -s local');
    expect(existsSync(consentPath())).toBe(true);
    for (const name of [VERSION, '1.0.0', 'compile-cache', '.stage-leftover', 'consent.lock']) {
      expect(existsSync(join(archiveDir, name)), name).toBe(false);
    }
    expect(existsSync(devflowScriptsDir)).toBe(false);
    installScripts();
    installBundle();
    const choice = consent.value.readConsent(devflowDir);
    expect(choice).toMatchObject({ ok: true, value: { consent: { projects: { [second]: { state: 'no' } } } } });
  });

  it('keeps consent for a project set to no even without a store', async () => {
    installBundle();
    const key = makeProject('one', 'no');
    rmSync(join(key, 'archive-store'), { recursive: true });
    expect(await run()).toBe('complete');
    expect(existsSync(consentPath())).toBe(true);
    expect(readEntry(key).state).toBe('no');
  });

  it('completes after a separate purge left no store or hooks', async () => {
    installBundle();
    const key = makeProject('one');
    expect(consent.value.projectOff(devflowDir, key).ok).toBe(true);
    rmSync(join(key, 'archive-store'), { recursive: true });
    expect(await run()).toBe('complete');
    expect(output.join('')).toContain('No store was found. No owned hook entries were found.');
    expect(existsSync(devflowScriptsDir)).toBe(false);
  });

  it('does not count, name or purge a foreign .archive folder', async () => {
    installBundle();
    const key = makeProject('one');
    rmSync(join(key, 'archive-store'), { recursive: true });
    const foreign = join(home, 'one', '.archive');
    mkdirSync(foreign);
    writeFileSync(join(foreign, 'notes.md'), 'Keep these notes.');
    const preview = (await enumerateDryRunExtras(claudeDir, devflowDir)).join('\n');
    expect(preview).not.toContain(foreign);
    const confirm = vi.fn<ConfirmPrompt>().mockResolvedValue(true);
    expect(await run({ isTTY: true, confirm })).toBe('complete');
    expect(confirm).not.toHaveBeenCalled();
    expect(output.join('')).not.toContain(foreign);
    expect(calls()).toEqual([['one', 'uninstall']]);
    expect(readFileSync(join(foreign, 'notes.md'), 'utf8')).toBe('Keep these notes.');
    expect(existsSync(consentPath())).toBe(false);
  });

  it('keeps consent for a retained store even without a project set to no', async () => {
    installBundle();
    const key = makeProject('one');
    expect(await run()).toBe('complete');
    expect(existsSync(join(key, 'archive-store'))).toBe(true);
    expect(existsSync(consentPath())).toBe(true);
    expect(readEntry(key).state).toBe('off');
  });

  it('keeps both bundles if the selection changes during cleanup', async () => {
    installBundle();
    const key = makeProject('one');
    writeFileSync(join(key, 'switch-bundle'), '');
    expect(await run()).toBe('failed');
    expect(calls()).toEqual([['one', 'uninstall']]);
    expect(output.join('')).toContain('Archive consent changed');
    expect(existsSync(join(archiveDir, '1.0.0'))).toBe(true);
    expectInstallKept();
  });

  it('continues cleanup after a failure and retains the scripts, bundle and consent', async () => {
    installBundle();
    const first = makeProject('one');
    const second = makeProject('two');
    writeFileSync(join(first, 'fail-cleanup'), '');
    expect(await run()).toBe('failed');
    expect(calls()).toEqual([['one', 'uninstall'], ['two', 'uninstall']]);
    expect(output.join('')).toContain(join(home, 'one'));
    const choice = consent.value.readConsent(devflowDir);
    expect(choice).toMatchObject({ ok: true, value: { consent: { all: false, projects: { [first]: { state: 'off' }, [second]: { state: 'off' } } } } });
    expect(existsSync(join(devflowScriptsDir, 'archive.mjs'))).toBe(true);
    expect(existsSync(join(archiveDir, VERSION))).toBe(true);
  });

  const goneLine = () => `The project folder at ${join(home, 'one')} does not exist. If it comes back, its archive hooks can remain. ` +
    `To remove them, run in that folder: npx @dean0x/archive@${VERSION} uninstall`;

  it.each(['on', 'no'] as const)('completes when the only project folder is gone and keeps its entry (%s)', async state => {
    installBundle();
    const key = makeProject('one', state);
    const before = readEntry(key);
    rmSync(join(home, 'one'), { recursive: true });
    const preview = (await enumerateDryRunExtras(claudeDir, devflowDir)).join('\n');
    expect(preview).toContain(goneLine());
    expect(preview).not.toContain('cleanup cannot complete');
    expect(await run()).toBe('complete');
    expect(existsSync(join(home, 'archive-calls'))).toBe(false);
    expect(output.join('')).toContain(goneLine());
    expect(readEntry(key)).toEqual({ ...before, state: state === 'on' ? 'off' : 'no' });
    expect(existsSync(join(archiveDir, VERSION))).toBe(false);
    expect(existsSync(devflowScriptsDir)).toBe(false);
  });

  it('cleans up the other project when one project folder is gone', async () => {
    installBundle();
    const gone = makeProject('one');
    const other = makeProject('two');
    rmSync(join(home, 'one'), { recursive: true });
    rmSync(join(other, 'archive-store'), { recursive: true });
    expect(await run()).toBe('complete');
    expect(calls()).toEqual([['two', 'uninstall']]);
    expect(output.join('')).toContain(goneLine());
    expect(existsSync(join(other, 'devflow-archive-code'))).toBe(false);
    expect(readEntry(gone)).toMatchObject({ state: 'off' });
  });

  it.skipIf(process.getuid?.() === 0)('stops when a project folder gives no access', async () => {
    installBundle();
    makeProject('one');
    makeProject('two');
    chmodSync(join(home, 'one'), 0o000);
    try {
      expect(await run()).toBe('failed');
    } finally {
      chmodSync(join(home, 'one'), 0o700);
    }
    expect(calls()).toEqual([['two', 'uninstall']]);
    expect(output.join('')).toContain(`could not check the project at ${join(home, 'one')}`);
    expectInstallKept();
  });

  it('stops when the project folder exists without its Git folder', async () => {
    installBundle();
    const key = makeProject('one');
    rmSync(key, { recursive: true });
    expect(await run()).toBe('failed');
    expect(output.join('')).toContain(`could not find the project at ${join(home, 'one')}`);
    expectInstallKept();
  });

  it('purges only after a separate yes and removes the empty archive folder', async () => {
    installBundle();
    const key = makeProject('one');
    const confirm = vi.fn<ConfirmPrompt>().mockResolvedValue(true);
    expect(await run({ isTTY: true, confirm })).toBe('complete');
    expect(calls()).toEqual([['one', 'uninstall', '--purge']]);
    expect(existsSync(join(key, 'archive-store'))).toBe(false);
    expect(existsSync(archiveDir)).toBe(false);
  });

  it.each([{ isTTY: false }, { isTTY: true, keepDocs: true }])('does not purge when questions are skipped (%o)', async opts => {
    installBundle();
    const key = makeProject('one');
    const confirm = vi.fn<ConfirmPrompt>().mockResolvedValue(true);
    expect(await run({ ...opts, confirm })).toBe('complete');
    expect(confirm).not.toHaveBeenCalled();
    expect(existsSync(join(key, 'archive-store'))).toBe(true);
  });

  it('previews bundle removal and retained stores without running the module', async () => {
    installBundle();
    const key = makeProject('one');
    const before = readFileSync(consentPath());
    const plan = (await enumerateDryRunExtras(claudeDir, devflowDir)).join('\n');
    expect(plan).toContain(join(archiveDir, VERSION));
    expect(plan).toContain(join(archiveDir, 'compile-cache'));
    expect(plan).toContain(join(key, 'devflow-archive-code'));
    expect(plan).toContain(`The store stays: ${join(key, 'archive-store')}, 4 bytes.`);
    expect(existsSync(join(home, 'archive-calls'))).toBe(false);
    expect(readFileSync(consentPath()).equals(before)).toBe(true);
  });

  it('does not follow linked artifact paths during a confirmed full wipe', async () => {
    installBundle();
    const key = makeProject('one');
    const target = join(home, 'outside');
    mkdirSync(target);
    writeFileSync(join(target, 'keep'), 'outside');
    rmSync(join(archiveDir, 'compile-cache'), { recursive: true });
    symlinkSync(target, join(archiveDir, 'compile-cache'));
    rmSync(join(key, 'devflow-archive-code'));
    symlinkSync(join(target, 'keep'), join(key, 'devflow-archive-code'));
    writeFileSync(join(devflowDir, 'preference-profile.md'), 'ask about full wipe');
    const confirm = vi.fn<ConfirmPrompt>().mockImplementation(async ({ message }) => message.startsWith('Remove entire'));
    expect(await run({ isTTY: true, confirm })).toBe('complete');
    expect(readFileSync(join(target, 'keep'), 'utf8')).toBe('outside');
    expect(existsSync(join(key, 'devflow-archive-code'))).toBe(true);
    expect(existsSync(consentPath())).toBe(true);
  });

  it('adds no question or output when the archive has never been on', async () => {
    const confirm = vi.fn<ConfirmPrompt>().mockResolvedValue(true);
    expect(await run({ isTTY: true, confirm })).toBe('complete');
    expect(confirm).not.toHaveBeenCalled();
    expect(output.join('')).not.toMatch(/archive/i);
  });

  it('previews no archive line for a linked devflow folder when the archive has never been on', async () => {
    const target = join(home, 'dotfiles');
    renameSync(devflowDir, target);
    symlinkSync(target, devflowDir);
    expect((await enumerateDryRunExtras(claudeDir, devflowDir)).join('\n')).not.toMatch(/archive cleanup/i);
  });

  it('says how to go on when the consent file is invalid', async () => {
    installBundle();
    writeFileSync(consentPath(), '{}');
    expect(await run()).toBe('failed');
    expect(output.join('')).toContain(`Delete ${consentPath()}.`);
    expect(existsSync(devflowScriptsDir)).toBe(true);
    rmSync(consentPath());
    expect(await run()).toBe('complete');
  });
});
