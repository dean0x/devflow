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
import { sandboxEnv } from './helpers.js';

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

// script can create a separate session for the terminal child. Record its
// test-owned PID so teardown can also stop that group after an assertion fails.
const editor = `
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const pidName = process.env.DEVFLOW_TEST_PID_NAME;
if (pidName !== 'picker-1.pid' && pidName !== 'picker-2.pid') throw new Error('Expected a test PID file');
writeFileSync(join(process.env.HOME, pidName), String(process.pid), { mode: 0o600, flag: 'wx' });
await import('./dist/cli.js');
`;

// BSD script requires its own stdin to be a TTY. Use the system Python only
// on macOS to connect it to the test pipes. Linux script accepts pipes directly.
const macTerminal = `
import errno
import fcntl
import os
import pty
import select
import struct
import subprocess
import sys
import termios
import time

master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 24, 80, 0, 0))
child = subprocess.Popen(sys.argv[1:], stdin=slave, stdout=slave, stderr=slave)
os.close(slave)
deadline = time.monotonic() + 45
sources = [0, master]
try:
    while master in sources and time.monotonic() < deadline:
        ready, _, _ = select.select(sources, [], [], 0.1)
        for fd in ready:
            try:
                data = os.read(fd, 8192)
            except OSError as error:
                if fd != master or error.errno != errno.EIO:
                    raise
                data = b''
            if not data:
                sources.remove(fd)
            else:
                target = master if fd == 0 else 1
                view = memoryview(data)
                for _ in range(len(data)):
                    if not view:
                        break
                    view = view[os.write(target, view):]
    sys.exit(child.wait(timeout=1))
finally:
    os.close(master)
    if child.poll() is None:
        child.kill()
        child.wait(timeout=1)
`;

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
  await writeFile(join(install, 'editor.mjs'), editor);
  if (process.platform === 'darwin') await writeFile(join(install, 'terminal.py'), macTerminal);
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
    const root = await realpath(await mkdtemp(join(tmpdir(), 'devflow-picker-')));
    const home = join(root, 'home');
    const install = join(root, 'install');
    const agentDir = join(home, '.claude/agents/devflow');
    const devflow = join(home, '.devflow');
    const xdg = join(root, 'config');
    const temp = join(root, 'tmp');
    let pidFile: string | undefined;
    let launcher: ChildProcess | undefined;
    let pty: ChildProcess | undefined;
    onTestFinished(async () => {
      try {
        if (pidFile !== undefined && pty?.exitCode === null && pty.signalCode === null) {
          const pid = await readFile(pidFile, 'utf8').catch(() => '');
          stopGroup(Number(pid));
        }
        stopGroup(pty?.pid);
        stopGroup(launcher?.pid);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
    for (const dir of [home, agentDir, devflow, xdg, temp]) await mkdir(dir, { mode: 0o700, recursive: true });
    const port = await freePort();
    const env = sandboxEnv(home, { XDG_CONFIG_HOME: xdg, TMPDIR: temp });
    console.info(`Picker test: HOME=${home} XDG_CONFIG_HOME=${xdg} TMPDIR=${temp} port=${port}`);
    await copyInstall(install);
    const agentFile = join(agentDir, 'track.md');
    await writeFile(agentFile, '---\nname: Track\nmodel: haiku\neffort: medium\n---\n');

    launcher = spawn(process.execPath, ['bootstrap.mjs', String(port), install], { cwd: install, env, detached: true });
    await track(launcher).exited();
    expect(JSON.parse(await readFile(join(devflow, 'proxy-routing.json'), 'utf8')).providers).toEqual({ kimi: {}, grok: {} });

    const open = (pidName: 'picker-1.pid' | 'picker-2.pid') => {
      pidFile = join(home, pidName);
      const mac = process.platform === 'darwin';
      const command = mac
        ? ['-I', './terminal.py', '/usr/bin/script', '-q', '/dev/null', process.execPath, './editor.mjs', 'agents']
        : ['-q', '-e', '-c', 'stty rows 24 cols 80 && exec "$DEVFLOW_TEST_NODE" ./editor.mjs agents', '/dev/null'];
      const child = spawn(mac ? '/usr/bin/python3' : '/usr/bin/script', command, {
        cwd: install, env: { ...env, DEVFLOW_TEST_NODE: process.execPath, DEVFLOW_TEST_PID_NAME: pidName }, detached: true,
      });
      pty = child;
      return { ...track(child), key: (key: string) => child.stdin?.write(key) };
    };
    const selectTrack = async (terminal: ReturnType<typeof open>) => {
      await terminal.wait(/PROVIDER\s+MODEL/);
      terminal.key('j'.repeat(getAllAgentNames().sort().indexOf('track')));
      await terminal.wait(/❯ Track\s/);
    };
    let terminal = open('picker-1.pid');
    await selectTrack(terminal);
    terminal.key(right);
    await terminal.wait(/‹Kimi●›[\s●]*kimi-k2\.6/);
    terminal.key(right);
    await terminal.wait(/‹Grok●›[\s●]*grok/);
    terminal.key('\r');
    await terminal.exited();
    expect(await readFile(agentFile, 'utf8')).toMatch(/^model: grok\nprovider: grok$/m);

    terminal = open('picker-2.pid');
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
