import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import { stripAnsi } from '../src/core/ansi.js';
import { PINNED_RELAY_VERSION } from '../src/core/doctor-json.js';
import { getAllAgentNames } from '../src/core/plugins.js';
import { managedCliArgs, requireTerminalPython, sandboxEnv } from './helpers.js';

const fixture = resolve('tests/fixtures/stub-relay-picker.cjs');
const DEADLINE = 15_000;
const right = '\x1b[C';

// Resolve the relay from the copied CLI. Keep the launcher, relay and refresh
// in one test-owned process group, including on timeout.
const bootstrap = `
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { resolveProxyBin } from './dist/core/proxy-state.js';
import { runSessionStart } from './dist/provider-session-start.js';

const [portArg, install] = process.argv.slice(2);
const home = join(install, '..', 'home');
if (home !== homedir() || home !== process.env.HOME) throw new Error('Expected scratch HOME');
const runtime = await resolveProxyBin();
if (!runtime.ok || runtime.value.binPath !== join(install, 'node_modules/subswitch/picker.cjs')) {
  throw new Error('Expected the scratch relay package');
}
const port = Number(portArg);
if (!Number.isInteger(port) || port <= 1024 || port > 65535 || port === 4141) throw new Error('Expected the test port');
const dir = join(home, '.devflow');
const configPath = join(dir, 'proxy-routing.json');
const binPath = runtime.value.binPath;
await writeFile(configPath, JSON.stringify({ port }), { mode: 0o600 });
await writeFile(join(dir, 'proxy.json'), JSON.stringify({ enabled: true, port, binPath, configPath }), { mode: 0o600 });
const relay = spawn(process.execPath, [binPath, 'serve', '--detach', '--port', portArg], {
  cwd: dir, env: { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    TMPDIR: process.env.TMPDIR, SUBSWITCH_CONFIG: configPath }, stdio: ['ignore', 'pipe', 'ignore'],
});
const [ready] = await once(relay.stdout, 'data');
if (String(ready).trim() !== 'ready') throw new Error('Fixture could not listen');
relay.stdout.destroy();
relay.unref();
let refreshed;
await runSessionStart({ devflowDir: dir, claudeDir: join(home, '.claude'), spawnRefresh: (command, args, options) => {
  const child = spawn(command, args, { ...options, detached: false, stdio: 'inherit' });
  refreshed = once(child, 'exit');
  child.unref = () => child;
  return child;
} });
if (!refreshed || (await refreshed)[0] !== 0) throw new Error('Session start did not refresh providers');
`;

const terminalBridge = resolve('tests/fixtures/terminal.py');

async function freePort(): Promise<number> {
  const socket = createServer();
  await once(socket.listen(0, '127.0.0.1'), 'listening');
  const address = socket.address();
  await new Promise<void>((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
  if (address === null || typeof address === 'string' || address.port === 4141) throw new Error('No test port');
  return address.port;
}

async function copyInstall(install: string): Promise<void> {
  const modules = join(install, 'node_modules');
  const relay = join(modules, 'subswitch');
  await mkdir(relay, { recursive: true });
  await cp(resolve('dist'), join(install, 'dist'), { recursive: true });
  await cp(resolve('src/assets'), join(install, 'src/assets'), { recursive: true });
  await cp(resolve('package.json'), join(install, 'package.json'));
  for (const dependency of await readdir(resolve('node_modules'))) {
    if (dependency === 'subswitch' || dependency.startsWith('.')) continue;
    await symlink(resolve('node_modules', dependency), join(modules, dependency), 'dir');
  }
  await cp(fixture, join(relay, 'picker.cjs'));
  await writeFile(join(relay, 'package.json'), JSON.stringify({
    name: 'subswitch', version: PINNED_RELAY_VERSION, bin: 'picker.cjs',
  }, null, 2) + '\n');
  await writeFile(join(install, 'bootstrap.mjs'), bootstrap);
}

function stopGroup(pid: number | undefined): void {
  if (pid === undefined || !Number.isSafeInteger(pid) || pid <= 1) return;
  try { process.kill(-pid, 'SIGKILL'); } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) throw error;
  }
}

function track(child: ChildProcess) {
  let output = '';
  let exit: number | string | null | undefined;
  child.stdout?.on('data', chunk => { output = (output + chunk).slice(-64_000); });
  child.stderr?.on('data', chunk => { output = (output + chunk).slice(-64_000); });
  child.once('error', error => { exit = error.message; });
  child.once('close', (code, signal) => { exit = code ?? signal; });
  return {
    wait: (pattern: RegExp) => vi.waitFor(() => expect(stripAnsi(output)).toMatch(pattern), { timeout: DEADLINE }),
    exited: () => vi.waitFor(() => expect(exit, output).toBe(0), { timeout: DEADLINE }),
    reset: () => { output = ''; },
  };
}

it.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')(
  'offers signed-in schema 4 providers after SessionStart and saves the exact model lines in a terminal',
  async ({ onTestFinished }) => {
    const python = requireTerminalPython();
    const root = await realpath(await mkdtemp(join(tmpdir(), 'devflow-picker-')));
    const temp = join(root, 'tmp');
    const home = join(temp, 'home');
    const install = join(temp, 'install');
    const agentDir = join(home, '.claude/agents/devflow');
    const devflow = join(home, '.devflow');
    const xdg = join(root, 'config');
    const bin = join(root, 'bin');
    let launcher: ChildProcess | undefined;
    let pty: ChildProcess | undefined;
    onTestFinished(async () => {
      try {
        stopGroup(pty?.pid);
        stopGroup(launcher?.pid);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
    for (const dir of [home, agentDir, devflow, xdg, temp, bin]) await mkdir(dir, { mode: 0o700, recursive: true });
    await symlink(process.execPath, join(bin, 'node'));
    const port = await freePort();
    const env = sandboxEnv(home, { PATH: bin, XDG_CONFIG_HOME: xdg, TMPDIR: temp });
    console.info(`Picker test: HOME=${home} XDG_CONFIG_HOME=${xdg} TMPDIR=${temp} port=${port}`);
    await copyInstall(install);
    const agentFile = join(agentDir, 'track.md');
    await writeFile(agentFile, '---\nname: Track\nmodel: haiku\neffort: medium\n---\n');

    launcher = spawn(process.execPath, ['bootstrap.mjs', String(port), install], { cwd: install, env, detached: true });
    await track(launcher).exited();
    expect(JSON.parse(await readFile(join(devflow, 'proxy-routing.json'), 'utf8')).providers).toEqual({ kimi: {}, grok: {} });

    const open = () => {
      const child = spawn(python, ['-I', terminalBridge, ...managedCliArgs(['./dist/cli.js', 'agents'])], {
        cwd: install, env, detached: true,
      });
      pty = child;
      return { ...track(child), key: (key: string) => child.stdin?.write(key) };
    };
    const selectTrack = async (terminal: ReturnType<typeof open>) => {
      await terminal.wait(/PROVIDER\s+MODEL/);
      terminal.key('j'.repeat(getAllAgentNames().sort().indexOf('track')));
      await terminal.wait(/❯ Track\s/);
    };
    let terminal = open();
    await selectTrack(terminal);
    terminal.key(right);
    await terminal.wait(/‹Kimi●›[\s●]*kimi-k2\.6/);
    terminal.key(right);
    await terminal.wait(/‹Grok●›[\s●]*grok/);
    terminal.key('\r');
    await terminal.exited();
    expect(await readFile(agentFile, 'utf8')).toMatch(/^model: grok\nprovider: grok$/m);

    terminal = open();
    await selectTrack(terminal);
    await terminal.wait(/‹\s*Grok\s*›\s+grok/);
    terminal.reset();
    terminal.key('\t' + right);
    await terminal.wait(/Model line: grok:grok-4\.7/);
    terminal.key(right);
    await terminal.wait(/Model line: grok:grok-4\.6/);
    terminal.reset();
    terminal.key('\x1b[D');
    await terminal.wait(/Model line: grok:grok-4\.7/);
    terminal.key('\r');
    await terminal.exited();
    expect(await readFile(agentFile, 'utf8')).toMatch(/^model: grok:grok-4\.7\nprovider: grok$/m);
  }, 60_000,
);
