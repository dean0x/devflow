/**
 * relay-handover — a real relay of the previous pinned version hands its port to the installed one.
 *
 * The integration config does not isolate HOME, so this file sets a scratch HOME itself and stops before the
 * first start if a target is not scratch. The old relay comes from the public registry, with no install script.
 * An outage of the registry fails this file, as it fails the pack tests.
 *
 * What a green run does NOT prove: the integrity of the dependencies of the old relay. Only the relay itself has
 * a trusted value.
 */

import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { lstatSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { DEFAULT_PROXY_PORT, resolveProxyBin, writeProxyState } from '../../src/core/proxy-state.js';
import { withProxySpawnLock, withProxyUpdateLock } from '../../src/core/proxy-update-lock.js';
import { parseRelayPid, realResolveListeningPid, realWorksInFolder, relayStartRecord } from '../../src/core/relay-ownership.js';
import { findStartedRelay, restoreRelayPidRecord } from '../../src/core/relay-pid-record.js';
import { RELAY_UPGRADE_FILE, restartOwnedRelay, runRelayUpgradeLocked } from '../../src/core/relay-upgrade.js';
import {
  assertScratchTarget, BIN, freeLoopbackPort, HOST, relayEnvironment, requestText, settlesBeforeDeadline, spawnPinnedRelay, spawnRelay, startHeldUpstream,
  stopRelay, stopReplacement, STOP_DEADLINE_MS, VERSION, waitForOwnedRelay, waitForPinnedRelay,
} from '../fixtures/pinned-relay.js';
import { registryInstallArgs } from './npm-install.js';

vi.mock('node:child_process', { spy: true });

const OLD_VERSION = '0.15.1';
/** The lockfile value of the old relay before the pin moved. */
const OLD_INTEGRITY = 'sha512-9bJGe77ps3qUsTimhBhMzSwITsl24ivWTchG8SEFGhztLZfr5LbA44s3WLFUH4H3eOp8vPu9cSnHWIrAeOiHRg==';
const NPM_TIMEOUT_MS = 120_000;
/** npm, then the start, the 35 s limit of the restart command and the checks. */
const HANDOVER_BUDGET_MS = 240_000;
const CLEANUP_BUDGET_MS = 30_000;

/** Set a scratch HOME for this process, and remove it after the relays of the test ended. */
async function scratchHome(): Promise<{ home: string; port: number; configPath: string }> {
  const scratch = await mkdtemp(join(tmpdir(), 'devflow-relay-handover-'));
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await rm(scratch, { recursive: true, force: true });
  });
  const home = await realpath(scratch);
  vi.stubEnv('HOME', home);
  vi.stubEnv('CODEX_HOME', undefined);
  const port = await freeLoopbackPort();
  assertScratchTarget(home, port);
  return { home, port, configPath: join(home, 'proxy-routing.json') };
}

/** Install the old relay in the scratch home, and compare it with the trusted value before any start. */
async function installOldRelay(home: string): Promise<string> {
  const dir = join(home, 'old-relay');
  await mkdir(dir);
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'old-relay', version: '0.0.0', private: true }));
  execFileSync('npm', registryInstallArgs('subswitch', OLD_VERSION), {
    cwd: dir,
    env: {
      HOME: home, PATH: process.env.PATH, TMPDIR: home,
      npm_config_cache: join(home, 'npm-cache'),
      npm_config_userconfig: join(home, 'user-npmrc'),
      npm_config_globalconfig: join(home, 'global-npmrc'),
      npm_config_update_notifier: 'false',
      npm_config_fund: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'], timeout: NPM_TIMEOUT_MS, killSignal: 'SIGKILL',
  });
  const lock = JSON.parse(await readFile(join(dir, 'package-lock.json'), 'utf8'));
  expect(lock.packages['node_modules/subswitch']).toMatchObject({ version: OLD_VERSION, integrity: OLD_INTEGRITY });
  return join(dir, 'node_modules/subswitch/dist/cli.js');
}

/** The old relay starts only an entry file that no other user can change. */
async function assertTrustedEntry(path: string): Promise<void> {
  const stat = lstatSync(await realpath(path));
  expect([process.getuid?.(), 0], 'The new relay entry file must belong to this user or to root').toContain(stat.uid);
  expect(stat.mode & 0o022, 'The group and others must not have write access to the new relay entry file').toBe(0);
}

/** Start a relay as Devflow does: a launcher in the Devflow folder starts it detached and prints its PID. */
function launchDetachedRelay(bin: string, home: string, port: number, configPath: string): number {
  assertScratchTarget(home, port);
  const stdout = execFileSync(process.execPath, [bin, 'serve', '--detach', '--port', String(port)], {
    cwd: home, env: relayEnvironment(home, configPath), stdio: ['ignore', 'pipe', 'ignore'], timeout: CLEANUP_BUDGET_MS, killSignal: 'SIGKILL',
  });
  const pid = parseRelayPid(stdout);
  if (pid === null) throw new Error('The launcher gave no PID');
  return pid;
}

/** A detached relay is no child of this process. Its working folder is the scratch home, so the signal is safe. */
async function stopDetachedRelay(pid: number, home: string): Promise<void> {
  if (await realWorksInFolder(pid, home)) process.kill(pid, 'SIGTERM');
  await vi.waitFor(async () => expect(await realWorksInFolder(pid, home)).toBe(false), { timeout: STOP_DEADLINE_MS });
}

function restartCommands(): ChildProcess[] {
  const { calls, results } = vi.mocked(spawn).mock;
  return results.flatMap((result, index) =>
    result.type === 'return' && calls[index]?.[1]?.includes('restart') ? [result.value] : []);
}

describe('the scratch guard', () => {
  it('refuses the real home and the default relay port', async () => {
    const { home, port } = await scratchHome();
    expect(() => assertScratchTarget(userInfo().homedir, port)).toThrow('HOME is the real home');
    expect(() => assertScratchTarget(home, DEFAULT_PROXY_PORT)).toThrow('default relay port');
    vi.stubEnv('HOME', userInfo().homedir);
    expect(() => assertScratchTarget(home, port)).toThrow('HOME is not the scratch home');
  });
});

describe.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')('real relay handover', () => {
  it('moves the port to the installed relay and finishes an open request (TP-29)', async () => {
    const { home, port, configPath } = await scratchHome();
    const oldBin = await installOldRelay(home);
    await assertTrustedEntry(BIN);
    const upstream = await startHeldUpstream();
    onTestFinished(upstream.close);
    await writeFile(configPath, JSON.stringify({ port, anthropic: { baseUrl: `http://${HOST}:${upstream.port}` } }), { mode: 0o600 });

    let log = '';
    const requests = new AbortController();
    vi.mocked(spawn).mockClear();
    const relay = spawnRelay(oldBin, home, configPath, chunk => { log = (log + chunk.toString('utf8')).slice(-8192); });
    onTestFinished(async () => {
      requests.abort();
      upstream.release();
      try {
        for (const command of restartCommands()) await stopRelay(command);
      } finally {
        await stopRelay(relay);
        await stopReplacement(home, port, relay.pid);
      }
    }, CLEANUP_BUDGET_MS);
    if (relay.pid === undefined) throw new Error('The old relay did not start');
    const oldExit = once(relay, 'exit');
    const pidPath = join(home, 'proxy.pid');
    await writeFile(pidPath, relayStartRecord(relay.pid, configPath), { mode: 0o600 });
    const old = await waitForOwnedRelay(home, port);
    expect(old).toMatchObject({ pid: relay.pid, version: OLD_VERSION });

    const held = requestText(port, '/held', requests.signal);
    // Cleanup can abort the request before the assertion below.
    void held.catch(() => {});
    const early = held.then(() => { throw new Error('The held request finished early'); });
    expect(await settlesBeforeDeadline(Promise.race([upstream.heldArrived, early])), 'The held request did not arrive').toBe(true);

    const result = await withProxyUpdateLock(home, { wait: 'none' }, handle => withProxySpawnLock(handle, stillHeld =>
      restartOwnedRelay(home, { port, binPath: BIN, configPath, version: VERSION }, old,
        () => !requests.signal.aborted && stillHeld())));
    expect(result, log).toEqual({ ok: true, value: { ok: true, value: 'done' } });

    const next = await waitForOwnedRelay(home, port);
    expect(next.version).toBe(VERSION);
    expect(next.pid).not.toBe(old.pid);
    expect(next.nonce).not.toBe(old.nonce);
    expect(await readFile(pidPath, 'utf8')).toBe(relayStartRecord(next.pid, configPath));
    expect(JSON.parse(await readFile(join(home, RELAY_UPGRADE_FILE), 'utf8')))
      .toMatchObject({ state: 'done', pair: { running: OLD_VERSION, installed: VERSION } });

    // The old relay still holds its request, and the new relay already serves the port.
    expect(relay.exitCode).toBeNull();
    await expect(requestText(port, '/new', requests.signal)).resolves.toEqual({ status: 200, body: 'Reply: /new' });
    upstream.release();
    await expect(held).resolves.toEqual({ status: 200, body: 'Reply: /held' });
    expect(await settlesBeforeDeadline(oldExit), 'The old relay did not exit').toBe(true);
    expect(await waitForOwnedRelay(home, port)).toEqual(next);
  }, HANDOVER_BUDGET_MS);

  it('gives a detached relay its lost PID record back, and then moves the port with an open request', async () => {
    const { home, port, configPath } = await scratchHome();
    const oldBin = await installOldRelay(home);
    await assertTrustedEntry(BIN);
    const upstream = await startHeldUpstream();
    onTestFinished(upstream.close);
    await writeFile(configPath, JSON.stringify({ port, anthropic: { baseUrl: `http://${HOST}:${upstream.port}` } }), { mode: 0o600 });
    const bin = await resolveProxyBin();
    if (!bin.ok) throw new Error('The installed relay is missing');
    expect(await writeProxyState(home, {
      version: 1, enabled: true, port, binPath: bin.value.binPath, configPath, nodePath: null, cliPath: null, resolvedAt: null, devflowVersion: null,
    })).toMatchObject({ ok: true });

    const requests = new AbortController();
    vi.mocked(spawn).mockClear();
    const oldPid = launchDetachedRelay(oldBin, home, port, configPath);
    onTestFinished(async () => {
      requests.abort();
      upstream.release();
      try {
        for (const command of restartCommands()) await stopRelay(command);
      } finally {
        await stopDetachedRelay(oldPid, home);
        await stopReplacement(home, port, oldPid);
      }
    }, CLEANUP_BUDGET_MS);
    const pidPath = join(home, 'proxy.pid');
    await expect(readFile(pidPath)).rejects.toThrow('ENOENT');
    expect(await realResolveListeningPid(port)).toBe(oldPid);

    const held = requestText(port, '/held', requests.signal);
    // Cleanup can abort the request before the assertion below.
    void held.catch(() => {});
    const early = held.then(() => { throw new Error('The held request finished early'); });
    expect(await settlesBeforeDeadline(Promise.race([upstream.heldArrived, early])), 'The held request did not arrive').toBe(true);

    // Without the record, the handover has no proof and must not start.
    const upgrade = () => withProxyUpdateLock(home, { wait: 'none' }, handle => runRelayUpgradeLocked(handle));
    expect(await upgrade()).toEqual({ ok: true, value: 'hint' });
    expect(await realResolveListeningPid(port)).toBe(oldPid);

    expect(await withProxyUpdateLock(home, { wait: 'none' }, handle => restoreRelayPidRecord(handle, port)))
      .toEqual({ ok: true, value: 'restored' });
    expect(await readFile(pidPath, 'utf8')).toBe(`${oldPid}\n`);
    expect(await upgrade()).toEqual({ ok: true, value: 'done' });

    const next = await waitForOwnedRelay(home, port);
    expect(next).toMatchObject({ version: VERSION });
    expect(next.pid).not.toBe(oldPid);
    // The next relay can lose its record too. It keeps the working folder that proves its start.
    expect(await findStartedRelay(home, port)).toBe(next.pid);
    await expect(requestText(port, '/new', requests.signal)).resolves.toEqual({ status: 200, body: 'Reply: /new' });
    upstream.release();
    await expect(held).resolves.toEqual({ status: 200, body: 'Reply: /held' });
  }, HANDOVER_BUDGET_MS);

  it('stops a replacement that only the private relay record names, and sends no signal without proof', async () => {
    const { home, port, configPath } = await scratchHome();
    await writeFile(configPath, JSON.stringify({ port }), { mode: 0o600 });
    const relay = spawnPinnedRelay(home, configPath);
    onTestFinished(() => stopRelay(relay), CLEANUP_BUDGET_MS);
    await waitForPinnedRelay(relay, port);
    const recordPath = join(home, '.cache/subswitch/relay', String(port), 'relay.json');
    const record = await readFile(recordPath, 'utf8');

    await writeFile(recordPath, JSON.stringify({ ...JSON.parse(record), nonce: '0'.repeat(32) }));
    await expect(stopReplacement(home, port, undefined)).rejects.toThrow('No signal was sent');
    expect(relay.exitCode ?? relay.signalCode).toBeNull();

    await writeFile(recordPath, record);
    const exited = once(relay, 'exit');
    await stopReplacement(home, port, undefined);
    expect(await settlesBeforeDeadline(exited)).toBe(true);
  }, CLEANUP_BUDGET_MS);
});
