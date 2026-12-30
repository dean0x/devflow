import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { PINNED_RELAY_VERSION } from '../src/core/doctor-json.js';
import { resolveProxyBin } from '../src/core/proxy-state.js';
import { withProxySpawnLock, withProxyUpdateLock } from '../src/core/proxy-update-lock.js';
import { relayStartRecord } from '../src/core/relay-ownership.js';
import { RELAY_UPGRADE_FILE, restartOwnedRelay } from '../src/core/relay-upgrade.js';
import {
  freeLoopbackPort, requestText, spawnRelay, startHeldUpstream, stopRelay, stopReplacement, waitForOwnedRelay,
} from './fixtures/pinned-relay.js';

vi.mock('node:child_process', { spy: true });

// The file took 661, 658, and 656 ms alone, and 690 ms beside the doctor suite.
// Allow time for cold Node starts and ownership checks.
const TEST_BUDGET_MS = 20_000;

it.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')('serves open and new requests during a real restart of the same version', async ({ onTestFinished }) => {
  const port = await freeLoopbackPort();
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
  const requests = new AbortController();
  const upstream = await startHeldUpstream();
  onTestFinished(upstream.close);
  await writeFile(configPath, JSON.stringify({ port, anthropic: { baseUrl: `http://127.0.0.1:${upstream.port}` } }), { mode: 0o600 });
  vi.stubEnv('HOME', home);
  let restart: ChildProcess | undefined;
  const relay = spawnRelay(binPath, home, configPath);
  onTestFinished(async () => {
    requests.abort();
    upstream.release();
    try {
      if (restart !== undefined) await stopRelay(restart);
    } finally {
      await stopRelay(relay);
      await stopReplacement(home, port, relay.pid);
    }
  }, 25_000);
  if (relay.pid === undefined || version === undefined) throw new Error('No relay PID or version');
  const before = relayStartRecord(relay.pid, configPath);
  await writeFile(pidPath, before, { mode: 0o600 });
  const owner = await waitForOwnedRelay(home, port);

  const request = (path: string) => requestText(port, path, requests.signal);
  const first = request('/held');
  await Promise.race([upstream.heldArrived, first.then(() => { throw new Error('The held request finished early'); })]);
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

  // Equal versions also start a new relay. tests/integration/relay-handover.test.ts changes from an older version.
  const result = await withProxyUpdateLock(home, { wait: 'none' }, handle => withProxySpawnLock(handle, stillHeld =>
    restartOwnedRelay(home, { port, binPath, configPath, version }, owner, () => !requests.signal.aborted && stillHeld())));
  expect(result).toEqual({ ok: true, value: { ok: true, value: 'done' } });
  expect(calls).toHaveBeenCalledWith(process.execPath, [binPath, 'restart', '--port', String(port), '--by', 'devflow'], expect.any(Object));
  upstream.release();
  await expect(second.promise).resolves.toEqual({ status: 200, body: 'Reply: /new' });
  await expect(first).resolves.toEqual({ status: 200, body: 'Reply: /held' });
  expect(await readFile(pidPath, 'utf8')).not.toBe(before);
  const replacement = await waitForOwnedRelay(home, port);
  expect(replacement.pid).not.toBe(owner.pid);
  const recordPath = join(home, RELAY_UPGRADE_FILE);
  expect(JSON.parse(await readFile(recordPath, 'utf8'))).toMatchObject({ state: 'done', pair: { running: version, installed: version } });
  expect((await stat(recordPath)).mode & 0o777).toBe(0o600);
}, TEST_BUDGET_MS);
