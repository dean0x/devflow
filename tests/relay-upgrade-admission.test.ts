import { strict as assert } from 'node:assert';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PINNED_RELAY_VERSION } from '../src/core/doctor-json.js';
import { buildProxyState, resolveProxyBin, writeProxyState, writeRoutingConfig } from '../src/core/proxy-state.js';
import { withProxyUpdateLock } from '../src/core/proxy-update-lock.js';
import { relayStartRecord } from '../src/core/relay-ownership.js';
import { realDeps, RELAY_UPGRADE_FILE, runRelayUpgradeLocked } from '../src/core/relay-upgrade.js';

async function freeLoopbackPort(): Promise<number> {
  const socket = createServer();
  await once(socket.listen(0, '127.0.0.1'), 'listening');
  const address = socket.address();
  await new Promise<void>(resolve => socket.close(() => resolve()));
  assert(address !== null && typeof address !== 'string', 'Expected a loopback port');
  return address.port;
}

async function exitBeforeDeadline(exited: Promise<unknown>): Promise<boolean> {
  const timer = new AbortController();
  try {
    return await Promise.race([exited.then(() => true), delay(3_000, false, { signal: timer.signal })]);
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
  expect(await exitBeforeDeadline(exited)).toBe(true);
}

describe.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')('relay handover admission', () => {
  let home: string;
  let relay: ChildProcess | undefined;

  beforeEach(async () => {
    home = await realpath(await mkdtemp(join(tmpdir(), 'relay-upgrade-admission-')));
  });

  afterEach(async () => {
    try {
      if (relay !== undefined) await stopRelay(relay);
    } finally {
      relay = undefined;
      await rm(home, { recursive: true, force: true });
    }
  });

  async function routingFixture(port: number) {
    const bin = await resolveProxyBin();
    assert(bin.ok, 'Expected the pinned relay');
    expect(bin.value.version).toBe(PINNED_RELAY_VERSION);
    const written = await withProxyUpdateLock(home, { wait: 'none' }, handle => writeRoutingConfig(handle, home, port));
    assert(written.ok && written.value.ok, 'Expected a Devflow routing file');
    return { ...bin.value, configPath: written.value.value.configPath, port, version: PINNED_RELAY_VERSION };
  }

  it.each([
    ['matching port', true], ['different port', 'unavailable'], ['invalid JSON', false], ['linked bin', 'unavailable'],
  ] as const)('checks the pinned relay config: %s', async (kind, accepted) => {
    const target = await routingFixture(49123);
    const binPath = kind === 'linked bin' ? join(home, 'linked-bin.js') : target.binPath;
    if (kind === 'linked bin') await symlink(target.binPath, binPath);
    if (kind === 'invalid JSON') await writeFile(target.configPath, '{');
    const port = kind === 'different port' ? target.port + 1 : target.port;
    expect(await realDeps.validConfig({ ...target, binPath, port }, await readFile(target.configPath))).toBe(accepted);
  });

  // This case took 321 ms alone. Allow for cold Node starts and the listener proof.
  it('reserves a handover for the live pinned relay before it runs the restart', async () => {
    const target = await routingFixture(await freeLoopbackPort());
    const { port, binPath, configPath } = target;
    const state = buildProxyState({ enabled: true, port, binPath, configPath });
    expect(await writeProxyState(home, state)).toMatchObject({ ok: true });
    relay = spawn(process.execPath, [binPath, 'serve'], {
      cwd: home, env: { HOME: home, PATH: process.env.PATH, SUBSWITCH_CONFIG: configPath }, stdio: 'ignore',
    });
    relay.on('error', () => { /* The health check must still fail. */ });
    const pid = relay.pid;
    assert(pid !== undefined, 'Expected a relay PID');
    const pidPath = join(home, 'proxy.pid');
    const pidRecord = relayStartRecord(pid, configPath);
    await writeFile(pidPath, pidRecord, { mode: 0o600 });
    await vi.waitFor(async () => {
      expect(await realDeps.identify(port)).toMatchObject({ ok: true, value: { pid, version: target.version } });
    }, { timeout: 12_000 });

    const installedVersion = `${Number.parseInt(target.version, 10) + 1}.0.0`;
    let reservation: unknown;
    const runRestart = vi.fn(async () => {
      reservation = JSON.parse(await readFile(join(home, RELAY_UPGRADE_FILE), 'utf8'));
      return { code: 1, stdout: '' };
    });
    const outcome = await withProxyUpdateLock(home, { wait: 'none' }, handle => runRelayUpgradeLocked(handle, {
      ...realDeps,
      resolveBin: async () => ({ ok: true, value: { binPath, version: installedVersion, npxWarning: target.npxWarning } }),
      runRestart,
    }));

    expect(runRestart).toHaveBeenCalledExactlyOnceWith({ port, binPath, configPath, version: installedVersion });
    expect(reservation).toMatchObject({ pair: { running: target.version, installed: installedVersion }, state: 'reserved' });
    expect(outcome).toEqual({ ok: true, value: 'failed' });
    await expect(readFile(pidPath, 'utf8')).resolves.toBe(pidRecord);
  }, 20_000);
});
