import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { scriptsDir } from '../../src/core/assets.js';
import { loadArchiveRuntime } from '../../src/core/archive-bundle.js';
import { requireBuiltCli, sandboxEnv } from '../helpers.js';

const installed = fileURLToPath(new URL('../../node_modules/@dean0x/archive/package.json', import.meta.url));
const runtime = loadArchiveRuntime();
const unsupported = runtime.ok && !runtime.value.checkArchivePlatform().ok;

// Do not fall back to a mock or download the optional dependency.
describe.skipIf(!existsSync(installed) || unsupported)('installed archive package contract', { timeout: 60_000 }, () => {
  let root: string;
  let home: string;
  let repo: string;
  let store: string;

  function spawn(command: string, args: readonly string[], input?: string, extra: Record<string, string> = {}) {
    return spawnSync(command, args, {
      cwd: repo, env: sandboxEnv(home, { PATH: `${root}:/usr/bin:/bin`, ...extra }),
      encoding: 'utf8', input, timeout: 60000, killSignal: 'SIGKILL',
    });
  }

  function run(command: string, args: readonly string[], input?: string): string {
    const result = spawn(command, args, input);
    expect(result.status, `${result.error ?? ''}\n${result.stderr}\n${result.stdout}`).toBe(0);
    return result.stdout;
  }

  const archive = (...args: string[]) => run(process.execPath, [requireBuiltCli(), 'archive', ...args]);
  const enable = () => archive('--enable', '--project');
  const disable = () => archive('--disable', '--project');
  const purge = () => run(process.execPath, [
    '--import', join(root, 'terminal.mjs'), requireBuiltCli(), 'archive', '--purge', '--project',
  ], 'yes\n').replace(/^.*type yes: /m, '');
  const line = (stdout: string, answer: string) => expect(stdout.split('\n')).toContain(answer);

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'archive-package-contract-')));
    writeFileSync(join(root, 'claude'), `#!/bin/sh
case "$*" in
  '--version') printf '%s\n' '2.1.286 (Claude Code)' ;;
  'mcp get archive') printf '%s\n' 'No MCP server found'; exit 1 ;;
  'mcp add --scope local archive -- '*) exit 0 ;;
  *) exit 97 ;;
esac
`, { mode: 0o700 });
    writeFileSync(join(root, 'terminal.mjs'), `
      Object.defineProperty(process.stdin, 'isTTY', { value: true });
      Object.defineProperty(process.stdout, 'isTTY', { value: true });
    `);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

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
    const result = spawn(process.execPath, [requireBuiltCli(), 'archive', 'doctor'], undefined, {
      NODE_OPTIONS: '--no-experimental-sqlite',
    });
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
});
