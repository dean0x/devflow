import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { PINNED_RELAY_VERSION } from '../src/core/doctor-json.js';
import { resolveProxyBin } from '../src/core/proxy-state.js';
import { withProxySpawnLock, withProxyUpdateLock } from '../src/core/proxy-update-lock.js';
import { proveOwnedRelay, relayStartRecord } from '../src/core/relay-ownership.js';
import { RELAY_UPGRADE_FILE, restartOwnedRelay } from '../src/core/relay-upgrade.js';

it.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')('records already_current from the pinned relay without changing its PID', async () => {
  const socket = createServer();
  await once(socket.listen(0, '127.0.0.1'), 'listening');
  const address = socket.address();
  await new Promise<void>(resolve => socket.close(() => resolve()));
  if (address === null || typeof address === 'string') throw new Error('No loopback port');
  const { port } = address;
  const bin = await resolveProxyBin();
  if (!bin.ok) throw new Error('The pinned relay is not installed');
  const { binPath, version } = bin.value;
  expect(version).toBe(PINNED_RELAY_VERSION);
  const home = await realpath(await mkdtemp(join(tmpdir(), 'devflow-relay-upgrade-')));
  const configPath = join(home, 'proxy-routing.json');
  const pidPath = join(home, 'proxy.pid');
  const env = { HOME: home, PATH: process.env.PATH, SUBSWITCH_CONFIG: configPath };
  await writeFile(configPath, JSON.stringify({ port }), { mode: 0o600 });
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

    // Use the same reserved transaction as production. Admission skips equal versions.
    const result = await withProxyUpdateLock(home, { wait: 'none' }, handle => withProxySpawnLock(handle, stillHeld =>
      restartOwnedRelay(home, { port, binPath, configPath, version }, owner, stillHeld)));
    expect(result).toEqual({ ok: true, value: { ok: true, value: 'already_current' } });
    expect(await readFile(pidPath, 'utf8')).toBe(before);
    expect(await proveOwnedRelay(pidPath, port)).toEqual({ ok: true, value: owner });
    const recordPath = join(home, RELAY_UPGRADE_FILE);
    expect(JSON.parse(await readFile(recordPath, 'utf8'))).toMatchObject({ state: 'done', pair: { running: version, installed: version } });
    expect((await stat(recordPath)).mode & 0o777).toBe(0o600);
  } finally {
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
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  }
}, 15_000);
