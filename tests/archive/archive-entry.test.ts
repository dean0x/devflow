import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadArchiveConsent } from '../../src/core/archive-consent.js';
import { scriptsDir } from '../../src/core/assets.js';
import { managedCliArgs, requireBuiltCli, sandboxEnv } from '../helpers.js';

const SUBPROCESS_TIMEOUT_MS = 60_000;
const VERSION = '1.2.3-rc.1';
let home: string;
let devflow: string;
let archive: string;
let entry: string;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'archive-entry-')));
  devflow = join(home, '.devflow');
  archive = join(devflow, 'archive');
  const scripts = join(devflow, 'scripts');
  cpSync(scriptsDir(), scripts, { recursive: true });
  entry = join(scripts, 'archive.mjs');
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function enable(version: string): string {
  const loaded = loadArchiveConsent();
  if (!loaded.ok) throw new Error(`Cannot load archive consent: ${loaded.error.kind}`);
  expect(loaded.value.machineYes(devflow, version).ok).toBe(true);
  return loaded.value.consentPath(devflow);
}

function putBin(target: string) {
  mkdirSync(target, { recursive: true, mode: 0o700 });
  writeFileSync(join(target, 'package.json'), '{"type":"module"}');
  writeFileSync(join(target, 'chunk.js'), 'export const value = "ESM chunk";');
  writeFileSync(join(target, 'bin.js'), [
    'import { value } from "./chunk.js";',
    'console.log(JSON.stringify([value, process.argv.slice(1), process.env.ARCHIVE_CONSENT_FILE]));',
    'process.exitCode = 7;',
  ].join('\n'));
}

function run(...args: string[]) {
  return runWith([], ...args);
}

function runWith(nodeArgs: readonly string[], ...args: string[]) {
  const result = spawnSync(process.execPath, [...nodeArgs, entry, ...args], {
    cwd: home, env: sandboxEnv(home, { ARCHIVE_CONSENT_FILE: '/unused' }), encoding: 'utf8',
    timeout: SUBPROCESS_TIMEOUT_MS, killSignal: 'SIGKILL',
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function expectDormant() {
  expect(run('doctor')).toEqual({ status: 0, stdout: '', stderr: '' });
  expect(run('notes')).toEqual({ status: 0, stdout: '(none)\n', stderr: '' });
}

const supported = process.platform === 'darwin' || process.platform === 'linux';
describe.skipIf(!supported)('installed archive entry', { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
  it('does nothing without a consent file', () => {
    expectDormant();
  });

  it('does not start the bundle for a malformed consent file', () => {
    const file = enable(VERSION);
    putBin(join(archive, VERSION));
    writeFileSync(file, '{}');
    expectDormant();
  });

  it('does not start the bundle for a consent file of another owner', () => {
    enable(VERSION);
    putBin(join(archive, VERSION));
    const preload = join(home, 'other-user.cjs');
    writeFileSync(preload, 'const uid = process.getuid(); process.getuid = () => uid + 1;');
    expect(run('doctor').status).toBe(7);
    expect(runWith(['--require', preload], 'doctor')).toEqual({ status: 0, stdout: '', stderr: '' });
    expect(runWith(['--require', preload], 'hook', 'SessionStart')).toEqual({ status: 0, stdout: '', stderr: '' });
  });

  it.each(['..', '../outside', 'nested/version', 'nested\\version', '1.2.3\n'])('refuses unsafe version %j', (version) => {
    // Control characters are refused by the writer, so use an otherwise valid file.
    const file = enable(VERSION);
    writeFileSync(file, JSON.stringify({ v: 1, all: true, bundle: version, projects: {} }));
    putBin(devflow);
    putBin(join(devflow, 'outside'));
    putBin(join(archive, 'nested', 'version'));
    if (version.includes('\\')) putBin(join(archive, version));
    expectDormant();
  });

  it('refuses a version folder linked outside the archive', () => {
    enable(VERSION);
    const outside = join(home, 'outside');
    putBin(outside);
    symlinkSync(outside, join(archive, VERSION), 'dir');
    expectDormant();
  });

  it('refuses a linked bin file', () => {
    enable(VERSION);
    const outside = join(home, 'outside');
    const inside = join(archive, VERSION);
    putBin(outside);
    putBin(inside);
    expect(run('doctor').status).toBe(7);
    rmSync(join(inside, 'bin.js'));
    symlinkSync(join(outside, 'bin.js'), join(inside, 'bin.js'));
    expectDormant();
  });

  it('ships the entry and retains the archive folder across full init', () => {
    const init = () => spawnSync(process.execPath, managedCliArgs([requireBuiltCli(), 'init', '--recommended', '--no-ambient',
      '--no-memory', '--no-curation', '--no-knowledge', '--no-rules']), {
      cwd: home, env: sandboxEnv(home), encoding: 'utf8', timeout: SUBPROCESS_TIMEOUT_MS, killSignal: 'SIGKILL',
    });
    rmSync(join(devflow, 'scripts'), { recursive: true });
    mkdirSync(join(home, '.claude'));
    const first = init();
    expect(first.status, first.stdout + first.stderr).toBe(0);
    expect(existsSync(archive)).toBe(false);
    putBin(join(archive, VERSION));
    writeFileSync(entry, 'throw new Error("an obsolete entry");');
    const second = init();
    expect(second.status, second.stderr).toBe(0);
    expect(readFileSync(join(archive, VERSION, 'chunk.js'), 'utf8')).toBe('export const value = "ESM chunk";');
    expectDormant();
  });

  it('grants only machine consent when init runs in a repository at HOME', () => {
    const git = spawnSync('git', ['init', '-q'], {
      cwd: home, env: sandboxEnv(home), encoding: 'utf8', timeout: SUBPROCESS_TIMEOUT_MS, killSignal: 'SIGKILL',
    });
    expect(git.status, git.stderr).toBe(0);
    const pkg = join(home, 'archive-package');
    const manifest = join(pkg, 'package.json');
    mkdirSync(join(home, '.claude'));
    mkdirSync(join(pkg, 'dist'), { recursive: true });
    writeFileSync(manifest, JSON.stringify({ name: '@dean0x/archive', version: VERSION, type: 'module', bin: { archive: './dist/bin.js' } }));
    writeFileSync(join(pkg, 'dist', 'bin.js'), 'throw new Error("Unexpected archive call");');
    const preload = fileURLToPath(new URL('./archive-cli-preload.mjs', import.meta.url));

    const result = spawnSync(process.execPath, managedCliArgs(['--import', preload, requireBuiltCli(), 'init', '--archive',
      '--no-ambient', '--no-memory', '--no-curation', '--no-knowledge', '--no-rules']), {
      cwd: home, env: sandboxEnv(home, { TEST_ARCHIVE_MANIFEST: manifest }), encoding: 'utf8',
      timeout: SUBPROCESS_TIMEOUT_MS, killSignal: 'SIGKILL',
    });

    expect(result.status, result.error?.message ?? result.stdout + result.stderr).toBe(0);
    const saved: unknown = JSON.parse(readFileSync(join(archive, 'consent.json'), 'utf8'));
    expect(saved).toMatchObject({ all: true });
    expect(saved).toHaveProperty('projects', {});
  });

  it('loads the selected ESM bundle with the same entry and returns its exit code', () => {
    const file = enable(VERSION);
    putBin(join(archive, VERSION));
    const result = run('doctor', 'two words');
    expect(result).toEqual({ status: 7, stdout: JSON.stringify(['ESM chunk', [entry, 'doctor', 'two words'], file]) + '\n', stderr: '' });
  });
});
