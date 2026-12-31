// tests/hud-installed-layout.test.ts
// The status line runs from the scripts directory the installer lays out under
// ~/.devflow/scripts/ (hud/, core/, hooks/lib/), with no package.json above it. These
// tests compose that layout in a temp directory and run the HUD from there: it prints a
// status line, with no curation line for a project that holds a ledger. A
// tracked-areas check that can not find its scripts answers unknown and never rejects.

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { installScripts } from '../src/targets/claude-code/installer.js';
import { removeRetiredHudModules } from '../src/cli/commands/legacy-hooks.js';
import { stripAnsi } from '../src/hud/colors.js';
import { probeTrackedArea, TRACKED_AREAS_SCRIPT_NAME } from '../src/core/tracked-areas.js';
import type { StdinData } from '../src/hud/types.js';
import { sandboxEnv } from './helpers.js';
import { parseDoctorJson } from '../src/core/doctor-json.js';
import { refreshLocked } from '../src/core/provider-refresh.js';
import { PROVIDER_STATE_FILE } from '../src/core/provider-state-file.js';
import { RELAY_HOLD_FILE } from '../src/core/relay-hold-file.js';
import { buildProxyState, writeProxyState } from '../src/core/proxy-state.js';
import { withProxyUpdateLock } from '../src/core/proxy-update-lock.js';

const ROW = JSON.stringify({
  id: 'obs_installed_layout',
  type: 'decision',
  pattern: 'p',
  details: 'd',
  anchor_id: 'ADR-001',
  decisions_status: 'Accepted',
});

const PROVIDER_QUOTA_LINE = /^(?:Gemini|Kimi|Cursor) (?:5h|7d|1mo) /m;

let tmp: string;
let scripts: string;
let home: string;

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'core.fsmonitor=false', ...args], { cwd, stdio: 'ignore' });
}

/** A git work tree holding one ledger row; `track` makes git track the ledger file. */
function makeProject(name: string, track: boolean): string {
  const root = path.join(tmp, name);
  const curation = path.join(root, '.devflow', 'curation');
  fs.mkdirSync(curation, { recursive: true });
  fs.writeFileSync(path.join(curation, 'decisions-ledger.jsonl'), ROW + '\n');
  git(root, 'init', '-q');
  if (track) git(root, 'add', '-f', path.join('.devflow', 'curation', 'decisions-ledger.jsonl'));
  return root;
}

/** Run the installed HUD entry point (hud.sh's `node hud/index.js`) for a session in `cwd`. */
function runInstalledHud(cwd: string, options: {
  home?: string;
  lookupPath?: string;
  preload?: string;
  stdin?: StdinData;
} = {}): string {
  const args = options.preload === undefined ? [] : ['--require', options.preload];
  const result = spawnSync(process.execPath, [...args, path.join(scripts, 'hud', 'index.js')], {
    cwd: scripts,
    input: JSON.stringify({ cwd, model: { display_name: 'Test' }, ...options.stdin }),
    env: sandboxEnv(options.home ?? home, { PATH: options.lookupPath ?? process.env.PATH ?? '' }),
    encoding: 'utf-8',
    // The cache-miss case took 64 ms with process startup. Allow for a 7 s Node start stall.
    timeout: 15_000,
  });
  expect(result.error).toBeUndefined();
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
  return stripAnsi(result.stdout);
}

beforeAll(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hud-installed-layout-')));
  home = path.join(tmp, 'home');
  fs.mkdirSync(home);
  scripts = path.join(tmp, 'installed', '.devflow', 'scripts');
  await installScripts({ devflowDir: path.dirname(scripts), scriptsTarget: scripts, warn: () => undefined });
});

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('the HUD run from the installed scripts directory', { timeout: 30_000 }, () => {
  it('is laid out with the check module beside hud/ and core/, and no package.json above', () => {
    expect(fs.existsSync(path.join(scripts, TRACKED_AREAS_SCRIPT_NAME))).toBe(true);
    expect(fs.existsSync(path.join(scripts, 'core', 'cache.js'))).toBe(true);
    expect(fs.existsSync(path.join(scripts, 'hud', 'tokenmeter.js'))).toBe(true);
    expect(fs.existsSync(path.join(scripts, 'hud', 'token-format.js'))).toBe(true);
    expect(fs.existsSync(path.join(scripts, 'core', 'tokenmeter-bin-state.js'))).toBe(true);
    expect(fs.existsSync(path.join(scripts, 'core', 'tokenmeter-bin.js'))).toBe(false);
    expect(fs.existsSync(path.join(scripts, 'node_modules'))).toBe(false);
    expect(fs.existsSync(path.join(scripts, '..', 'package.json'))).toBe(false);
    expect(fs.existsSync(path.join(scripts, '..', '..', 'package.json'))).toBe(false);
  });

  it('holds none of the modules that the clean-up of an earlier HUD removes', async () => {
    const removed: string[] = [];
    await removeRetiredHudModules(path.dirname(scripts), async file => { removed.push(path.relative(scripts, file)); });

    expect(removed).toContain(path.join('hud', 'components', 'learning-counts.js'));
    expect(removed.filter(file => fs.existsSync(path.join(scripts, file)))).toEqual([]);
  });

  it('shows only enabled, validated provider snapshots from the installed HUD', async () => {
    const routingHome = fs.mkdtempSync(path.join(tmp, 'routing-home-'));
    const devflowDir = path.join(routingHome, '.devflow');
    const configPath = path.join(devflowDir, 'proxy-routing.json');
    fs.mkdirSync(devflowDir, { mode: 0o700 });
    const opts = { home: routingHome };
    const binPath = path.join(devflowDir, 'fake-doctor');
    const flag = (enabled: boolean) => writeProxyState(devflowDir, buildProxyState({ enabled, port: 4242, configPath,
      binPath, nodePath: null, cliPath: null, devflowVersion: null }));
    const evidence = parseDoctorJson(Buffer.from(JSON.stringify({ schema: 1, version: '0.14.0', providers: [
      { id: 'codex', state: 'signed_in', expiresAt: null, renewable: false },
      { id: 'kimi', state: 'signed_in', expiresAt: null, renewable: false },
    ] })), 0);
    if (!evidence.ok) throw new Error('Expected valid doctor result');
    const publish = () => withProxyUpdateLock(devflowDir, { wait: 'none' },
      handle => refreshLocked(handle, { doctorResult: evidence.value }, {
        verifyIdentity: async () => ({ ok: false, error: 'absent' }),
        resolveBin: async () => ({ ok: true, value: { binPath, npxWarning: false } }),
        runDoctor: async () => evidence,
      }));

    await flag(true);
    expect(runInstalledHud(tmp, opts)).not.toContain('Providers:');
    fs.writeFileSync(configPath, '{"providers":{}}');
    expect(await publish()).toEqual({ ok: true, value: 'ok' });
    expect(runInstalledHud(tmp, opts)).toContain('Providers: Codex, Kimi');
    expect(fs.existsSync(path.join(scripts, 'core', 'provider-state-file.js'))).toBe(true);
    expect(fs.existsSync(path.join(scripts, 'core', 'read-own-file.js'))).toBe(true);

    await flag(false);
    expect(runInstalledHud(tmp, opts)).not.toContain('Providers:');
    await flag(true);
    fs.rmSync(configPath);
    fs.mkdirSync(configPath);
    expect(await publish()).toEqual({ ok: true, value: 'pending' });
    expect(runInstalledHud(tmp, opts)).toMatch(/^Providers: Codex, stale \(\d+[mhd]\)$/m);

    fs.chmodSync(path.join(devflowDir, PROVIDER_STATE_FILE), 0o644);
    expect(runInstalledHud(tmp, opts)).not.toContain('Providers:');
  });

  it('shows a hold without a provider snapshot and uses full text only at a measured width', async () => {
    const holdHome = fs.mkdtempSync(path.join(tmp, 'hold-home-'));
    const dir = path.join(holdHome, '.devflow');
    const opts = { home: holdHome, lookupPath: holdHome };
    const setProxy = (enabled: boolean) => fs.writeFileSync(path.join(dir, 'proxy.json'), JSON.stringify({ enabled }));
    const preload = path.join(holdHome, 'measure-hold.cjs');
    const audit = path.join(holdHome, 'hold-audit.json');
    fs.mkdirSync(dir);
    // Record file opens. Permit only the usual HUD git calls.
    fs.writeFileSync(preload, `
      const fs = require('node:fs');
      const path = require('node:path');
      const child = require('node:child_process');
      const reads = [];
      const unexpected = [];
      const root = ${JSON.stringify(dir)} + path.sep;
      for (const [owner, keys] of [[fs, ['openSync', 'readFileSync']], [fs.promises, ['open', 'readFile']]]) {
        for (const key of keys) {
          const open = owner[key];
          owner[key] = (file, ...args) => {
            if (typeof file === 'string' && file.startsWith(root)) reads.push(file.slice(root.length));
            return open(file, ...args);
          };
        }
      }
      const reject = name => () => {
        unexpected.push(name);
        throw new Error('Unexpected HUD call');
      };
      const git = child.execFile;
      child.execFile = (file, ...args) => file === 'git' ? git(file, ...args) : reject(file)();
      for (const key of ['spawn', 'spawnSync', 'execFileSync', 'exec', 'execSync', 'fork']) child[key] = reject(key);
      require('node:net').Socket.prototype.connect = reject('connect');
      globalThis.fetch = reject('fetch');
      require('node:module').syncBuiltinESMExports();
      Object.assign(process.stderr, { isTTY: true, columns: 120 });
      process.on('exit', () => fs.writeFileSync(${JSON.stringify(audit)}, JSON.stringify({ reads: reads.sort(), unexpected })));
    `);
    setProxy(true);

    const child = spawn('/bin/sleep', ['60'], { stdio: 'ignore', env: {} });
    const exited = once(child, 'exit');
    try {
      await once(child, 'spawn');
      const hold = { schema: 1, at: Date.now(), pid: child.pid, running: '0.14.0', count: 2, commands: true };
      const seedHold = (value: unknown) =>
        fs.writeFileSync(path.join(dir, RELAY_HOLD_FILE), JSON.stringify(value), { mode: 0o600 });
      seedHold(hold);
      fs.writeFileSync(path.join(dir, 'proxy.pid'), `${child.pid}\n`);
      const piped = runInstalledHud(tmp, opts).split('\n');
      expect(piped.slice(-2)).toEqual(['2 held: see devflow agents.', 'Test']);

      fs.writeFileSync(path.join(dir, PROVIDER_STATE_FILE), '{', { mode: 0o600 });
      const wide = runInstalledHud(tmp, { ...opts, preload }).split('\n');
      expect(wide.slice(-2)).toEqual([
        '2 held: 0.14.0; need 0.19.0 or newer. All sessions: devflow proxy --disable, then devflow proxy --enable.',
        'Test',
      ]);
      const observed: unknown = JSON.parse(fs.readFileSync(audit, 'utf8'));
      expect(observed).toEqual({
        reads: [PROVIDER_STATE_FILE, RELAY_HOLD_FILE, 'cache/tokenmeter-hud.json', 'hud.json',
          'manifest.json', 'proxy.json', 'proxy.pid'].sort(),
        unexpected: [],
      });

      const expectHudWithoutHold = () => {
        const output = runInstalledHud(tmp, opts);
        expect(output.split('\n')).toContain('Test');
        expect(output).not.toMatch(/held:/);
      };

      seedHold({ ...hold, at: hold.at - 6 * 60 * 60_000 - 1 });
      expectHudWithoutHold();
      seedHold({ ...hold, running: '0.19.0' });
      expectHudWithoutHold();
      seedHold({ ...hold, running: `0.14.0${String.fromCharCode(27)}` });
      expectHudWithoutHold();
      seedHold(hold);
      setProxy(false);
      expectHudWithoutHold();
      setProxy(true);
      fs.writeFileSync(path.join(dir, 'hud.json'), '{"enabled":false}');
      expect(runInstalledHud(tmp, opts)).not.toMatch(/held:/);
    } finally {
      child.kill();
      await exited;
    }
  });

  it('prints a status line with no curation line for a project that holds a ledger', () => {
    const line = runInstalledHud(makeProject('untracked', false));
    expect(line).not.toBe('');
    expect(line).not.toContain('Curation');
  });

  it('renders Claude context, quotas and cost without Codex or tokenmeter state', () => {
    const emptyPath = path.join(tmp, 'empty-path');
    const emptyHome = path.join(tmp, 'empty-home');
    fs.mkdirSync(emptyPath, { mode: 0o700 });
    fs.mkdirSync(emptyHome, { mode: 0o700 });

    const line = runInstalledHud(tmp, {
      home: emptyHome,
      lookupPath: emptyPath,
      stdin: {
        context_window: { used_percentage: 20 },
        rate_limits: { five_hour: { used_percentage: 30 }, seven_day: { used_percentage: 60 } },
        cost: { total_cost_usd: 1.25 },
      },
    });

    expect(line).toMatch(/Context .{8} 20% · 5h .{8} 30% · 7d .{8} 60%/);
    expect(line).toContain('$1.25');
    expect(line).not.toContain('Codex');
  });

  it('installs the limit quota component but shows no provider quota without tokenmeter state', () => {
    expect(fs.existsSync(path.join(scripts, 'hud', 'components', 'limit-quota.js'))).toBe(true);
    const emptyHome = fs.mkdtempSync(path.join(tmp, 'no-tokenmeter-'));

    const line = runInstalledHud(tmp, { home: emptyHome, lookupPath: emptyHome });

    expect(line.split('\n')).toContain('Test');
    expect(line).not.toMatch(PROVIDER_QUOTA_LINE);
  });

  it('keeps the capacity bytes and adds Gemini from one saved-bin invocation', async () => {
    const fixture = (await import('./fixtures/tokenmeter/hud-providers.json')).default;
    const fixtureHome = fs.mkdtempSync(path.join(tmp, 'tokenmeter-home-'));
    const devflowDir = path.join(fixtureHome, '.devflow');
    const pkg = path.join(fixtureHome, 'node_modules', '@dean0x', 'tokenmeter');
    const bin = path.join(pkg, 'bin', 'tokenmeter.cjs');
    const marker = path.join(fixtureHome, 'invocations');
    const preload = path.join(fixtureHome, 'fixed-clock.cjs');
    fs.mkdirSync(devflowDir, { mode: 0o700 });
    fs.mkdirSync(path.dirname(bin), { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(pkg, 'dist'), { mode: 0o700 });
    fs.writeFileSync(path.join(devflowDir, 'tokenmeter.json'), JSON.stringify({ version: 1, binPath: bin }), { mode: 0o600 });
    fs.writeFileSync(preload, 'Date.now = () => 1793707200000;', { mode: 0o600 });
    fs.writeFileSync(bin, `
      require('node:fs').appendFileSync(${JSON.stringify(marker)}, JSON.stringify(process.argv.slice(1)) + '\\n');
      process.stdout.write(${JSON.stringify(JSON.stringify(fixture))});
    `, { mode: 0o600 });

    const output = execFileSync(process.execPath, ['--require', preload, path.join(scripts, 'hud', 'index.js')], {
      cwd: scripts, input: JSON.stringify({ cwd: tmp }), encoding: 'utf8', timeout: 15_000,
      env: sandboxEnv(fixtureHome, { PATH: fixtureHome }),
    });
    const lines = output.split('\n');
    const capacity = lines.findIndex(line => stripAnsi(line).startsWith('Codex '));
    expect(lines[capacity]).toBe(
      '\x1b[2mCodex \x1b[0m\x1b[2m5h \x1b[0m\x1b[32m█\x1b[0m\x1b[2m░░░░░░░\x1b[0m \x1b[32m18%\x1b[0m\x1b[2m (2h)\x1b[0m' +
      '\x1b[2m · \x1b[0m\x1b[2m7d \x1b[0m\x1b[32m███\x1b[0m\x1b[2m░░░░░\x1b[0m \x1b[32m42%\x1b[0m\x1b[2m (3d)\x1b[0m',
    );
    expect(lines.slice(capacity + 1, capacity + 2).map(stripAnsi)).toEqual([
      'Gemini 5h ██░░░░░░ 25% (2h) · 7d ██░░░░░░ 25% (3d)',
    ]);
    expect(stripAnsi(output)).not.toMatch(/^Cursor (?:5h|7d|1mo) /m);
    expect(fs.readFileSync(marker, 'utf8')).toBe(JSON.stringify([bin, 'hud']) + '\n');
  });

  it.each([
    ['Gemini 5h ██░░░░░░ 25% (1h)', true],
    ['Kimi 1mo ████░░░░ 50% (1h)', true],
    ['Cursor 7d ██░░░░░░ 25%', true],
    ['Providers: Gemini, Kimi, Cursor', false],
  ])('distinguishes a provider quota line from routing: %s', (line, quota) => {
    expect(PROVIDER_QUOTA_LINE.test(`Test\n${line}\n`)).toBe(quota);
  });

  it('renders the week forecast from stdin with no tokenmeter state or data', () => {
    const forecastHome = fs.mkdtempSync(path.join(tmp, 'forecast-home-'));
    const emptyPath = fs.mkdtempSync(path.join(tmp, 'forecast-path-'));
    const devflowDir = path.join(forecastHome, '.devflow');
    fs.mkdirSync(devflowDir, { mode: 0o700 });
    fs.writeFileSync(path.join(devflowDir, 'hud.json'), JSON.stringify({ enabled: true, detail: false, forecast: true }));
    const resetsAt = Math.floor(Date.now() / 1000) + 84 * 3600;

    const line = runInstalledHud(tmp, {
      home: forecastHome,
      lookupPath: emptyPath,
      stdin: { rate_limits: { seven_day: { used_percentage: 40, resets_at: resetsAt } } },
    });

    expect(line).toContain('→ 80% by reset');
    expect(line).not.toContain('Codex');
  });

  it('renders within its own two-second budget and saves a cache miss before exit', () => {
    const cacheHome = path.join(tmp, 'cache-home');
    const marker = path.join(cacheHome, 'render-ms');
    const preload = path.join(cacheHome, 'measure-render.cjs');
    fs.mkdirSync(cacheHome, { mode: 0o700 });
    // The first timer starts the HUD budget in main. Stop the clock at stdout, not process exit.
    fs.writeFileSync(preload, `
      const { writeFileSync } = require('node:fs');
      const setTimer = global.setTimeout;
      let start;
      global.setTimeout = (...args) => {
        start = performance.now();
        global.setTimeout = setTimer;
        return setTimer(...args);
      };
      const write = process.stdout.write.bind(process.stdout);
      process.stdout.write = (...args) => {
        const result = write(...args);
        writeFileSync(${JSON.stringify(marker)}, String(performance.now() - start), { mode: 0o600 });
        return result;
      };
    `, { mode: 0o600 });

    const line = runInstalledHud(tmp, { home: cacheHome, lookupPath: cacheHome, preload });

    expect(line.split('\n')).toContain('Test');
    expect(line).not.toContain('Codex');
    const elapsed = Number(fs.readFileSync(marker, 'utf-8'));
    expect(elapsed).toBeGreaterThan(0);
    expect(elapsed).toBeLessThan(2000);
    const cache = path.join(cacheHome, '.devflow', 'cache', 'tokenmeter-hud.json');
    expect(fs.existsSync(cache), 'the cache entry must survive process exit').toBe(true);
    const entry: unknown = JSON.parse(fs.readFileSync(cache, 'utf-8'));
    expect(entry).toMatchObject({ data: { usage: null } });
  });
});

describe('a slow command on a draw from the installed scripts directory', { timeout: 30_000 }, () => {
  /** A PATH whose `git` and `npm` run `script`. `exec` leaves no child that outlives the kill. */
  function commandsThat(name: string, script: string): string {
    const bin = path.join(tmp, name);
    fs.mkdirSync(bin, { mode: 0o700 });
    for (const command of ['git', 'npm']) {
      fs.writeFileSync(path.join(bin, command), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    }
    return bin;
  }

  it('keeps the line and names git when git does not answer', () => {
    const slowHome = fs.mkdtempSync(path.join(tmp, 'slow-git-home-'));
    const line = runInstalledHud(tmp, { home: slowHome, lookupPath: commandsThat('slow-git', 'exec /bin/sleep 20') });

    expect(line).toContain('Test');
    expect(line).toMatch(/not ready: .*git/);
  });

  it('does not wait for npm', () => {
    const npmHome = fs.mkdtempSync(path.join(tmp, 'slow-npm-home-'));
    fs.mkdirSync(path.join(npmHome, '.devflow'));
    fs.writeFileSync(path.join(npmHome, '.devflow', 'manifest.json'), '{"version":"3.0.0"}');
    const marker = path.join(npmHome, 'npm-ended');
    const lookupPath = commandsThat('slow-npm', `case "$*" in *view*) /bin/sleep 3; : > "${marker}";; *) exit 1;; esac`);

    expect(runInstalledHud(tmp, { home: npmHome, lookupPath })).toContain('Test');
    expect(fs.existsSync(marker), 'the draw must end before npm does').toBe(false);
  });

  it('shows the update that the check process found', async () => {
    const npmHome = fs.mkdtempSync(path.join(tmp, 'npm-home-'));
    fs.mkdirSync(path.join(npmHome, '.devflow'));
    fs.writeFileSync(path.join(npmHome, '.devflow', 'manifest.json'), '{"version":"3.0.0"}');
    const lookupPath = commandsThat('good-npm', `case "$*" in *view*) echo '"3.1.0"';; *) exit 1;; esac`);

    expect(runInstalledHud(tmp, { home: npmHome, lookupPath })).not.toContain('update:');
    await vi.waitFor(() => expect(fs.existsSync(path.join(npmHome, '.devflow', 'cache', 'version-check.json'))).toBe(true),
      { timeout: 15_000, interval: 50 });
    expect(runInstalledHud(tmp, { home: npmHome, lookupPath })).toContain('Devflow v3.1.0');
  });
});

describe('probeTrackedArea when the check can not be loaded', () => {
  it('answers unknown with the cause check-failed, and does not reject, when the scripts directory can not be found', async () => {
    vi.resetModules();
    vi.doMock('../src/core/assets.js', () => ({
      scriptsDir: () => {
        throw new Error('package root not found');
      },
    }));
    try {
      const { probeTrackedArea: probe } = await import('../src/core/tracked-areas.js');
      await expect(probe(tmp, 'curation')).resolves.toEqual({ answer: 'unknown', cause: 'check-failed' });
    } finally {
      vi.doUnmock('../src/core/assets.js');
      vi.resetModules();
    }
  });

  it('answers unknown with the cause check-failed for a directory that holds no check module', async () => {
    await expect(probeTrackedArea(tmp, 'curation', { dir: path.join(tmp, 'empty') })).resolves.toEqual({
      answer: 'unknown',
      cause: 'check-failed',
    });
  });
});
