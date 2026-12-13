import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { PINNED_RELAY_VERSION } from '../src/core/doctor-json.js';
import { resolveProxyBin } from '../src/core/proxy-state.js';
import { withProxySpawnLock, withProxyUpdateLock } from '../src/core/proxy-update-lock.js';
import { proveOwnedRelay, readPidFile, relayStartRecord } from '../src/core/relay-ownership.js';
import { RELAY_UPGRADE_FILE, restartOwnedRelay } from '../src/core/relay-upgrade.js';

vi.mock('node:child_process', { spy: true });

const STOP_DEADLINE_MS = 3000;
const PID_POLL_MS = 100;
// The file took 661, 658, and 656 ms alone, and 690 ms beside the doctor suite.
// Allow time for cold Node starts and ownership checks.
const TEST_BUDGET_MS = 20_000;

async function listen(server: Server): Promise<number> {
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('No loopback port');
  return address.port;
}

async function exitBeforeDeadline(exited: Promise<unknown>): Promise<boolean> {
  const timer = new AbortController();
  try {
    return await Promise.race([exited.then(() => true), delay(STOP_DEADLINE_MS, false, { signal: timer.signal })]);
  } finally {
    timer.abort();
  }
}

async function stopRelay(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  if (await exitBeforeDeadline(exited)) return;
  child.kill('SIGKILL');
  if (!await exitBeforeDeadline(exited)) throw new Error('The relay child did not exit');
}

function signalPid(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    return process.kill(pid, signal);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return false;
    throw error;
  }
}

async function waitForPidExit(pid: number): Promise<boolean> {
  for (let poll = 0; poll < STOP_DEADLINE_MS / PID_POLL_MS; poll++) {
    if (!signalPid(pid, 0)) return true;
    await delay(PID_POLL_MS);
  }
  return !signalPid(pid, 0);
}

async function stopReplacement(pidPath: string, port: number, spawnedPid: number | undefined): Promise<void> {
  const pid = await readPidFile(pidPath);
  if (pid === null || pid === spawnedPid || !signalPid(pid, 0)) return;
  // A done handover writes a new PID to this test's scratch file. Check the listener before a signal.
  const proof = await proveOwnedRelay(pidPath, port);
  if (!signalPid(pid, 0)) return;
  if (!proof.ok || proof.value.kind !== 'bound' || proof.value.pid !== pid) {
    throw new Error('Cannot prove ownership of the replacement relay');
  }
  if (!signalPid(pid, 'SIGTERM') || await waitForPidExit(pid)) return;
  if (signalPid(pid, 'SIGKILL') && !await waitForPidExit(pid)) throw new Error('The replacement relay did not exit');
}

it.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')('serves open and new requests during a real already_current restart', async ({ onTestFinished }) => {
  const socket = createServer();
  const port = await listen(socket);
  await new Promise<void>(resolve => socket.close(() => resolve()));
  const bin = await resolveProxyBin();
  if (!bin.ok) throw new Error('The pinned relay is not installed');
  const { binPath, version } = bin.value;
  expect(version).toBe(PINNED_RELAY_VERSION);
  const scratch = await mkdtemp(join(tmpdir(), 'devflow-relay-upgrade-'));
  onTestFinished(async () => {
    vi.mocked(spawn).mockReset();
    vi.unstubAllEnvs();
    await rm(scratch, { recursive: true, force: true });
  });
  const home = await realpath(scratch);
  const configPath = join(home, 'proxy-routing.json');
  const pidPath = join(home, 'proxy.pid');
  const env = { HOME: home, PATH: process.env.PATH, SUBSWITCH_CONFIG: configPath };
  const requests = new AbortController();
  const firstArrived = Promise.withResolvers<void>();
  const releaseFirst = Promise.withResolvers<void>();
  // This fixture serves fixed replies on loopback. It has no credentials.
  const upstream = createHttpServer(async (req, res) => {
    res.setHeader('Content-Type', 'text/plain');
    if (req.url === '/held') {
      firstArrived.resolve();
      await releaseFirst.promise;
      res.end('Reply: /held');
    } else if (req.url === '/new') {
      res.end('Reply: /new');
    } else {
      res.writeHead(404).end('Not found');
    }
  });
  onTestFinished(async () => {
    upstream.closeAllConnections();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  });
  const upstreamPort = await listen(upstream);
  await writeFile(configPath, JSON.stringify({ port, anthropic: { baseUrl: `http://127.0.0.1:${upstreamPort}` } }), { mode: 0o600 });
  vi.stubEnv('HOME', home);
  let restart: ChildProcess | undefined;
  const relay = spawn(process.execPath, [binPath, 'serve'], { cwd: home, env, stdio: 'ignore' });
  onTestFinished(async () => {
    requests.abort();
    releaseFirst.resolve();
    try {
      if (restart !== undefined) await stopRelay(restart);
      await stopReplacement(pidPath, port, relay.pid);
    } finally {
      await stopRelay(relay);
    }
  }, 25_000);
  relay.on('error', () => { /* A failure must also fail the ownership check. */ });
  if (relay.pid === undefined || version === undefined) throw new Error('No relay PID or version');
  const before = relayStartRecord(relay.pid, configPath);
  await writeFile(pidPath, before, { mode: 0o600 });
  const owner = await vi.waitFor(async () => {
    const proof = await proveOwnedRelay(pidPath, port);
    if (!proof.ok || proof.value.kind !== 'bound') throw new Error('The relay is not ready');
    return proof.value;
  }, { timeout: 6000 });

  const request = async (path: string) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { signal: requests.signal });
    return { status: res.status, body: await res.text() };
  };
  const first = request('/held');
  await Promise.race([firstArrived.promise, first.then(() => { throw new Error('The held request finished early'); })]);
  const second = Promise.withResolvers<Awaited<ReturnType<typeof request>>>();
  // Check the reply below. Cleanup can abort the request before that assertion.
  void second.promise.catch(() => {});
  const real = await vi.importActual<typeof import('node:child_process')>('node:child_process');
  const calls = vi.mocked(spawn).mockImplementation((...args) => {
    const child = real.spawn(...args);
    if (args[1]?.includes('restart')) {
      restart = child;
      second.resolve(request('/new'));
    }
    return child;
  });

  // Admission skips equal versions. A real cross-version handover needs a later release.
  const result = await withProxyUpdateLock(home, { wait: 'none' }, handle => withProxySpawnLock(handle, stillHeld =>
    restartOwnedRelay(home, { port, binPath, configPath, version }, owner, () => !requests.signal.aborted && stillHeld())));
  expect(result).toEqual({ ok: true, value: { ok: true, value: 'already_current' } });
  expect(calls).toHaveBeenCalledWith(process.execPath, [binPath, 'restart', '--port', String(port), '--by', 'devflow'], expect.any(Object));
  releaseFirst.resolve();
  await expect(second.promise).resolves.toEqual({ status: 200, body: 'Reply: /new' });
  await expect(first).resolves.toEqual({ status: 200, body: 'Reply: /held' });
  expect(await readFile(pidPath, 'utf8')).toBe(before);
  expect(await proveOwnedRelay(pidPath, port)).toEqual({ ok: true, value: owner });
  const recordPath = join(home, RELAY_UPGRADE_FILE);
  expect(JSON.parse(await readFile(recordPath, 'utf8'))).toMatchObject({ state: 'done', pair: { running: version, installed: version } });
  expect((await stat(recordPath)).mode & 0o777).toBe(0o600);
}, TEST_BUDGET_MS);
