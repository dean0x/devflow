import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { PINNED_RELAY_VERSION } from '../src/core/doctor-json.js';
import { resolveProxyBin } from '../src/core/proxy-state.js';
import { withProxySpawnLock, withProxyUpdateLock } from '../src/core/proxy-update-lock.js';
import { proveOwnedRelay, relayStartRecord } from '../src/core/relay-ownership.js';
import { RELAY_UPGRADE_FILE, restartOwnedRelay } from '../src/core/relay-upgrade.js';

vi.mock('node:child_process', { spy: true });

async function listen(server: Server): Promise<number> {
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('No loopback port');
  return address.port;
}

it.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')('serves open and new requests during a real already_current restart', async () => {
  const socket = createServer();
  const port = await listen(socket);
  await new Promise<void>(resolve => socket.close(() => resolve()));
  const bin = await resolveProxyBin();
  if (!bin.ok) throw new Error('The pinned relay is not installed');
  const { binPath, version } = bin.value;
  expect(version).toBe(PINNED_RELAY_VERSION);
  const home = await realpath(await mkdtemp(join(tmpdir(), 'devflow-relay-upgrade-')));
  const configPath = join(home, 'proxy-routing.json');
  const pidPath = join(home, 'proxy.pid');
  const env = { HOME: home, PATH: process.env.PATH, SUBSWITCH_CONFIG: configPath };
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
  const upstreamPort = await listen(upstream);
  await writeFile(configPath, JSON.stringify({ port, anthropic: { baseUrl: `http://127.0.0.1:${upstreamPort}` } }), { mode: 0o600 });
  vi.stubEnv('HOME', home);
  const relay = spawn(process.execPath, [binPath, 'serve'], { cwd: home, env, stdio: 'ignore' });
  relay.on('error', () => { /* A failure must also fail the ownership check. */ });
  try {
    if (relay.pid === undefined || version === undefined) throw new Error('No relay PID or version');
    const before = relayStartRecord(relay.pid, configPath);
    await writeFile(pidPath, before, { mode: 0o600 });
    const owner = await vi.waitFor(async () => {
      const proof = await proveOwnedRelay(pidPath, port);
      if (!proof.ok || proof.value.kind !== 'bound') throw new Error('The relay is not ready');
      return proof.value;
    }, { timeout: 6000 });

    const request = async (path: string) => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(5000) });
      return { status: res.status, body: await res.text() };
    };
    const first = request('/held');
    await Promise.race([firstArrived.promise, first.then(() => { throw new Error('The held request finished early'); })]);
    const second = Promise.withResolvers<Awaited<ReturnType<typeof request>>>();
    const real = await vi.importActual<typeof import('node:child_process')>('node:child_process');
    const calls = vi.mocked(spawn).mockImplementation((...args) => {
      const child = real.spawn(...args);
      if (args[1]?.includes('restart')) second.resolve(request('/new'));
      return child;
    });

    // Admission skips equal versions. A real cross-version handover needs a later release.
    const result = await withProxyUpdateLock(home, { wait: 'none' }, handle => withProxySpawnLock(handle, stillHeld =>
      restartOwnedRelay(home, { port, binPath, configPath, version }, owner, stillHeld)));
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
  } finally {
    releaseFirst.resolve();
    if (relay.pid !== undefined && relay.exitCode === null && relay.signalCode === null) {
      const exited = once(relay, 'exit');
      relay.kill('SIGTERM');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      try {
        await Promise.race([exited, once(controller.signal, 'abort')]);
        if (relay.exitCode === null && relay.signalCode === null) relay.kill('SIGKILL');
      } finally { clearTimeout(timer); }
    }
    upstream.closeAllConnections();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
    vi.mocked(spawn).mockReset();
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  }
}, 15_000);
