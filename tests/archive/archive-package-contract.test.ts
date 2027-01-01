import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { scriptsDir } from '../../src/core/assets.js';
import { loadArchiveRuntime } from '../../src/core/archive-bundle.js';
import { managedCliArgs, requireBuiltCli, sandboxEnv } from '../helpers.js';

const installed = fileURLToPath(new URL('../../node_modules/@dean0x/archive/package.json', import.meta.url));
const runtime = loadArchiveRuntime();
const WAIT = { timeout: 30_000, interval: 50 };
const unsupported = runtime.ok && !runtime.value.checkArchivePlatform().ok;

// Do not fall back to a mock or download the optional dependency.
describe.skipIf(!existsSync(installed) || unsupported)('installed archive package contract', { timeout: 60_000 }, () => {
  let root: string;
  let home: string;
  let repo: string;
  let store: string;

  function spawn(command: string, args: readonly string[], input?: string, extra: Record<string, string> = {}, cwd = repo) {
    return spawnSync(command, args, {
      cwd, env: sandboxEnv(home, { PATH: `${root}:/usr/bin:/bin`, ...extra }),
      encoding: 'utf8', input, timeout: 60000, killSignal: 'SIGKILL',
    });
  }

  function stdoutOf(result: ReturnType<typeof spawn>) {
    expect(result.status, `${result.error ?? ''}\n${result.stderr}\n${result.stdout}`).toBe(0);
    return result.stdout;
  }
  const run = (command: string, args: readonly string[]) => stdoutOf(spawn(command, args));

  function spawnArchive(args: readonly string[], opts: {
    cwd?: string; input?: string; nodeArgs?: readonly string[]; noSqlite?: boolean;
  } = {}) {
    return spawnSync(process.execPath, managedCliArgs([...(opts.nodeArgs ?? []), requireBuiltCli(), 'archive', ...args]), {
      cwd: opts.cwd ?? repo, input: opts.input, encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL',
      env: sandboxEnv(home, {
        PATH: `${root}:/usr/bin:/bin`,
        ...(opts.noSqlite ? { NODE_OPTIONS: '--no-experimental-sqlite' } : {}),
      }),
    });
  }

  const archive = (...args: string[]) => stdoutOf(spawnArchive(args));
  const enable = () => archive('--enable', '--project');
  const disable = () => archive('--disable', '--project');
  const purge = () => stdoutOf(spawnArchive(['--purge', '--project'], {
    nodeArgs: ['--import', join(root, 'terminal.mjs')], input: 'yes\n',
  })).replace(/^.*type yes: /m, '');
  const entry = () => join(home, '.devflow', 'scripts', 'archive.mjs');
  const settings = () => join(repo, '.claude', 'settings.local.json');

  /** Send hook events of one session to the package, as Claude Code does. Then run the capture worker to its end. */
  function attemptSession(id: string, cwd = repo, events = ['SessionStart', 'Stop', 'SessionEnd']): void {
    const folder = join(home, '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
    const transcript = join(folder, `${id}.jsonl`);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    appendFileSync(transcript, `${JSON.stringify({
      type: 'user', uuid: randomUUID(), parentUuid: null, isSidechain: false, sessionId: id, cwd, version: '2.1.286',
      timestamp: new Date().toISOString(), message: { role: 'user', content: 'Text of a test session' },
    })}\n`, { mode: 0o600 });
    for (const event of events) {
      const payload = {
        hook_event_name: event, session_id: id, cwd, transcript_path: transcript,
        ...(event === 'SessionStart' ? { source: 'startup' } : {}),
      };
      const hook = spawn(process.execPath, [entry(), 'hook', event], JSON.stringify(payload), { CLAUDE_PROJECT_DIR: cwd }, cwd);
      expect(hook.status, hook.stderr).toBe(0);
    }
    const worker = spawn(process.execPath, [entry(), 'capture-worker'], undefined, {
      ARCHIVE_INTERNAL: '1', ARCHIVE_PROJECT_ROOT: repo, CLAUDE_PROJECT_DIR: cwd,
    }, cwd);
    expect(worker.status, worker.stderr).toBe(0);
  }

  /** The archived files and their contents. The curation database is not here: its own worker can still write to it. */
  function archived(): Record<string, string> {
    const dir = join(store, 'archive');
    if (!existsSync(dir)) return {};
    return Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true }).filter(item => item.isFile()).map(item => {
      const file = join(item.parentPath, item.name);
      return [relative(dir, file), createHash('sha256').update(readFileSync(file)).digest('hex')];
    }));
  }

  /** Prove that an attempt stores a session while the project is on. */
  async function storeSession(): Promise<string> {
    const id = randomUUID();
    attemptSession(id);
    await vi.waitFor(() => expect(Object.keys(archived()).some(name => name.endsWith(`${id}.jsonl`))).toBe(true), WAIT);
    return id;
  }

  /** Try a new session in each checkout, and more events of a session that the store already has. */
  async function expectNothingStored(checkouts: readonly string[], known?: string): Promise<void> {
    // A worker that a hook started can still be at its end.
    await vi.waitFor(() => expect(Object.keys(archived())).not.toContain('worker.pid'), WAIT);
    const before = archived();
    for (const cwd of checkouts) attemptSession(randomUUID(), cwd);
    if (known !== undefined) attemptSession(known, repo, ['Stop', 'SessionEnd']);
    expect(archived()).toEqual(before);
  }

  const line = (stdout: string, answer: string) => expect(stdout.split('\n')).toContain(answer);

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'archive-package-contract-')));
    writeFileSync(join(root, 'claude'), `#!/bin/sh
case "$*" in
  '--version') printf '%s\n' '2.1.286 (Claude Code)' ;;
  'mcp get archive') printf '%s\n' 'No MCP server found'; exit 1 ;;
  'mcp add --scope local archive -- '*) [ ! -f "$HOME/off-during-setup" ] || '${process.execPath}' '${join(root, 'off.cjs')}' ;;
  *) exit 97 ;;
esac
`, { mode: 0o700 });
    writeFileSync(join(root, 'off.cjs'), `
      const { readFileSync, rmSync } = require('node:fs');
      const { join } = require('node:path');
      const devflow = join(process.env.HOME, '.devflow');
      const mark = join(process.env.HOME, 'off-during-setup');
      const consent = require(join(devflow, 'scripts', 'lib', 'archive-consent.cjs'));
      if (!consent.projectOff(devflow, readFileSync(mark, 'utf8')).ok) throw new Error('The off was not saved');
      rmSync(mark);
    `);
    writeFileSync(join(root, 'terminal.mjs'), `
      Object.defineProperty(process.stdin, 'isTTY', { value: true });
      Object.defineProperty(process.stdout, 'isTTY', { value: true });
    `);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

  beforeEach(() => {
    const fixture = mkdtempSync(join(root, 'fixture-'));
    home = join(fixture, 'home');
    repo = join(fixture, 'repo');
    store = join(repo, '.git', 'archive-store');
    mkdirSync(repo);
    cpSync(scriptsDir(), join(home, '.devflow', 'scripts'), { recursive: true });
    run('git', ['init', '-q']);
    run('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Initial', '--allow-empty']);
  });

  it('accepts both init answers, both doctor sections and uninstall with a store', () => {
    line(enable(), 'initialized');
    line(enable(), 'already initialized');
    const doctor = archive('--status', '--project');
    expect(doctor).toMatch(/^archive: \{\n\s+"setup": "ok",/m);
    expect(doctor).toMatch(/^curation: \{\n[\s\S]*?"executable": \{\n\s+"check": "ok",/m);
    line(disable(), 'uninstalled');
  });

  it.skipIf(!process.allowedNodeEnvironmentFlags.has('--no-experimental-sqlite'))('prints a module name before a doctor error code', () => {
    line(enable(), 'initialized');
    const result = spawnArchive(['doctor'], { noSqlite: true });
    expect(result.status, `${result.stderr}\n${result.stdout}`).toBe(1);
    expect(result.stderr).toMatch(/^curation: INTERNAL: .+$/m);
  });

  it('accepts uninstall without a store, with and without hooks', () => {
    line(enable(), 'initialized');
    rmSync(store, { recursive: true });
    line(disable(), 'No store was found. The hook entries are removed.');
    line(disable(), 'No store was found. No owned hook entries were found.');
  });

  it('accepts purge and completion of a stopped purge', () => {
    line(enable(), 'initialized');
    const anchor = join(repo, '.git', 'archive-anchor');
    const identity = readFileSync(anchor);
    line(purge(), 'uninstalled and purged');
    expect(existsSync(store)).toBe(false);
    writeFileSync(anchor, identity, { mode: 0o600 });
    line(purge(), 'purge finished');
    expect(existsSync(anchor)).toBe(false);
  });

  it('accepts purge when an older store stays', () => {
    line(enable(), 'initialized');
    const older = join(repo, '.archive');
    mkdirSync(older, { mode: 0o700 });
    const record = join(older, 'project.json');
    copyFileSync(join(store, 'project.json'), record);
    line(purge(), 'Uninstalled and removed the active store. The older store in .archive/ stays on disk.');
    expect(existsSync(record)).toBe(true);
    expect(existsSync(store)).toBe(false);
  });

  it('stores nothing in any checkout after a no from a linked worktree, also after a clean', { timeout: 120_000 }, async () => {
    const linked = join(repo, '..', 'linked');
    run('git', ['worktree', 'add', '-qb', 'linked', linked]);
    line(enable(), 'initialized');
    const known = await storeSession();
    const off = spawnArchive(['--disable', '--project'], { cwd: linked });
    expect(off.status, off.stderr).toBe(0);
    await expectNothingStored([repo, linked], known);
    run('git', ['clean', '-qfdx']);
    await expectNothingStored([repo, linked], known);
  });

  it.each([{ flags: ['--disable', '--project'] }, { flags: ['--disable'] }])('stores nothing after $flags with a failed cleanup that leaves the hooks', { timeout: 120_000 }, async ({ flags }) => {
    line(enable(), 'initialized');
    const known = await storeSession();
    const hooks = readFileSync(settings(), 'utf8');
    writeFileSync(settings(), '{');
    const off = spawnArchive(flags);
    expect(off.status).toBe(1);
    expect(off.stderr).toContain(repo);
    writeFileSync(settings(), hooks);
    await expectNothingStored([repo], known);
  });

  it('stores nothing after a project off during the setup, and stores again after a new yes', { timeout: 120_000 }, async () => {
    const mark = join(home, 'off-during-setup');
    writeFileSync(mark, join(repo, '.git'));
    const setup = spawnArchive(['--enable', '--project']);
    expect(existsSync(mark)).toBe(false);
    expect(setup.status).toBe(1);
    expect(setup.stdout + setup.stderr).toMatch(/turned off during .*setup/);
    expect(existsSync(settings()) && readFileSync(settings(), 'utf8').includes('archive.mjs')).toBe(false);
    await expectNothingStored([repo]);
    enable();
    await storeSession();
  });

  it.each([true, false])('keeps an earlier curation value of %s after setup, a second init and disable', { timeout: 120_000 }, value => {
    const config = join(repo, '.devflow', 'config.json');
    const curation = () => JSON.parse(readFileSync(config, 'utf8')).features.curation;
    mkdirSync(join(repo, '.devflow'));
    mkdirSync(join(home, '.claude'));
    writeFileSync(config, JSON.stringify({ features: { curation: value } }));
    line(enable(), 'initialized');
    const init = spawnSync(process.execPath, managedCliArgs([
      requireBuiltCli(), 'init', '--recommended', '--no-ambient', '--no-memory', '--no-curation', '--no-knowledge', '--no-rules',
    ]), {
      cwd: repo, env: sandboxEnv(home, { PATH: `${root}:/usr/bin:/bin` }),
      encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL',
    });
    expect(init.status, `${init.error ?? ''}\n${init.stderr}\n${init.stdout}`).toBe(0);
    line(disable(), 'uninstalled');
    expect(curation()).toBe(value);
  });
});
