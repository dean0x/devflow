import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import * as p from '@clack/prompts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { proxyCommand } from '../src/cli/commands/proxy.js';
import { enumerateDryRunExtras, removeDevFlowInstallArtifacts, runFullPhaseForScope } from '../src/cli/commands/uninstall.js';
import * as doctor from '../src/core/doctor-json.js';
import * as discovery from '../src/core/model-discovery.js';
import { readProxyState } from '../src/core/proxy-state.js';
import { withProxyUpdateLock } from '../src/core/proxy-update-lock.js';
import { proveOwnedRelay, realResolveListeningPid } from '../src/core/relay-ownership.js';
import { restoreRelayPidRecord } from '../src/core/relay-pid-record.js';
import {
  assertScratchTarget, freeLoopbackPort, HOST, relayEnvironment, BIN, stopRelay, waitForPinnedRelay,
} from './fixtures/pinned-relay.js';
import { TEMP_HOME_PREFIX } from './setup/home-isolation.js';
import { ROUTING_PROVIDERS, type RoutingProviderId } from '../src/core/routing-providers.js';

vi.mock('@clack/prompts', async importOriginal => ({ ...await importOriginal<typeof p>(),
  intro: vi.fn(), note: vi.fn(), spinner: () => ({ start: vi.fn(), message: vi.fn(), stop: vi.fn(), clear: vi.fn() }),
}));

/** Real relays and real lsof calls. A cold Node start on a loaded machine is slow. */
const TEST_BUDGET_MS = 30_000;
/** A server on the port that is not a relay of Devflow. It answers health with the given body. */
const FOREIGN_SERVER = `
const [port, body] = process.argv.slice(1);
require('node:http').createServer((_req, res) => res.end(body.replace('"OWN_PID"', String(process.pid))))
  .listen(Number(port), '${HOST}', () => process.stdout.write('ready'));
`;

let home: string;
let devflowDir: string;
let pidPath: string;
let port: number;
let exitCode: typeof process.exitCode;
let children: ChildProcess[];

const isAlive = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;
const readRecord = () => fs.readFile(pidPath, 'utf8').catch(() => null);
const lines = () => [p.log.info, p.log.warn, p.log.error].flatMap(log => vi.mocked(log).mock.calls
  .map(([line]) => stripVTControlCharacters(line))).join('\n');

/** Without a saved port, a command uses the default one. The relay of the user can hold that port, so refuse first. */
async function run(flag: '--enable' | '--disable' | '--status' | '--refresh-state', ...more: string[]): Promise<void> {
  for (const option of proxyCommand.options) proxyCommand.setOptionValue(option.attributeName(), undefined);
  assertScratchTarget(home, port);
  if (flag !== '--enable') {
    const state = await readProxyState(devflowDir);
    if (!state.ok || state.value.port !== port) throw new Error('proxy.json does not name the scratch port');
  }
  await proxyCommand.parseAsync(flag === '--enable' ? [flag, '--port', String(port)] : [flag, ...more], { from: 'user' });
}

async function restore(): Promise<string> {
  const result = await withProxyUpdateLock(devflowDir, { wait: 'none' }, handle => restoreRelayPidRecord(handle, port));
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

async function startRelay(cwd = devflowDir): Promise<ChildProcess & { pid: number }> {
  assertScratchTarget(home, port);
  const configPath = join(devflowDir, 'proxy-routing.json');
  const relay = spawn(process.execPath, [BIN, 'serve'], { cwd, env: relayEnvironment(home, configPath), stdio: 'ignore' });
  children.push(relay);
  await waitForPinnedRelay(relay, port);
  return relay as ChildProcess & { pid: number };
}

async function startForeign(body: object): Promise<ChildProcess & { pid: number }> {
  const child = spawn(process.execPath, ['-e', FOREIGN_SERVER, String(port), JSON.stringify(body)],
    { cwd: devflowDir, env: {}, stdio: ['ignore', 'pipe', 'ignore'] });
  children.push(child);
  await once(child.stdout, 'data');
  return child as ChildProcess & { pid: number };
}

const seedState = (enabled: boolean) =>
  fs.writeFile(join(devflowDir, 'proxy.json'), JSON.stringify({ enabled, port }), { mode: 0o600 });

beforeEach(async () => {
  children = [];
  home = await fs.realpath(await fs.mkdtemp(join(tmpdir(), TEMP_HOME_PREFIX)));
  devflowDir = join(home, '.devflow');
  pidPath = join(devflowDir, 'proxy.pid');
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(home, '.claude'));
  exitCode = process.exitCode;
  process.exitCode = 0;
  port = await freeLoopbackPort();
  await fs.mkdir(devflowDir, { mode: 0o700 });
  await fs.writeFile(join(devflowDir, 'proxy-routing.json'), JSON.stringify({ port }), { mode: 0o600 });
  await fs.mkdir(join(home, '.claude'));
  await fs.writeFile(join(home, '.claude', 'settings.json'), '{}');
  // The real check can read a sign-in outside HOME.
  const row = { valid: true, state: 'signed_out', expiresAt: null, renewable: false } as const;
  vi.spyOn(doctor, 'runDoctorJson').mockResolvedValue({ ok: true, value: {
    versionOk: true, version: '0.19.0', providers: Object.fromEntries(
      Object.keys(ROUTING_PROVIDERS).map(id => [id, row])) as Record<RoutingProviderId, typeof row>,
  } });
  vi.spyOn(discovery, 'discoverExternalModels').mockResolvedValue({ known: false });
  for (const log of ['info', 'warn', 'success', 'error'] as const) vi.spyOn(p.log, log).mockImplementation(() => {});
});

afterEach(async () => {
  for (const child of children) await stopRelay(child);
  for (const option of proxyCommand.options) proxyCommand.setOptionValue(option.attributeName(), undefined);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.exitCode = exitCode;
  await fs.rm(home, { recursive: true, force: true });
});

describe.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')('a relay without a PID record', { timeout: TEST_BUDGET_MS }, () => {
  it('gets its record back, and the record passes the ownership proof', async () => {
    const relay = await startRelay();

    expect(await restore()).toBe('restored');

    expect(await readRecord()).toBe(`${relay.pid}\n`);
    expect((await fs.stat(pidPath)).mode & 0o777).toBe(0o600);
    expect(await proveOwnedRelay(pidPath, port)).toMatchObject({ ok: true, value: { kind: 'bound', pid: relay.pid } });
    expect(await restore()).toBe('unchanged');
  });

  it('gets no record if it was started in another folder', async () => {
    const relay = await startRelay(home);

    expect(await restore()).toBe('unchanged');

    expect(await readRecord()).toBeNull();
    expect(isAlive(relay)).toBe(true);
  });

  it.each([
    ['another application', { name: 'other', version: '0.19.0', pid: 'OWN_PID', nonce: 'a'.repeat(32) }],
    ['a relay reply that names another PID', { name: 'subswitch', version: '0.19.0', pid: 1, nonce: 'a'.repeat(32) }],
    ['a relay reply without a nonce', { name: 'subswitch', version: '0.19.0', pid: 'OWN_PID' }],
  ])('never records or stops %s', async (_name, body) => {
    const foreign = await startForeign(body);
    await seedState(true);
    expect(await realResolveListeningPid(port)).toBe(foreign.pid);

    expect(await restore()).toBe('unchanged');
    await run('--disable');

    expect(await readRecord()).toBeNull();
    expect(isAlive(foreign)).toBe(true);
  });

  it.each([
    ['a dead process', '2147483647\n'],
    ['another live process', `${process.pid}\n`],
    ['no PID', 'text\n'],
  ])('does not replace a record that names %s', async (_name, record) => {
    await startRelay();
    await fs.writeFile(pidPath, record, { mode: 0o600 });

    expect(await restore()).toBe('unchanged');

    expect(await readRecord()).toBe(record);
  });

  it('gets its record back from the background refresh of a session start', async () => {
    const relay = await startRelay();
    await seedState(true);

    await run('--refresh-state', '--background-refresh');

    expect(await readRecord()).toBe(`${relay.pid}\n`);
    expect(isAlive(relay)).toBe(true);
  });

  it('is left alone by disable if another start holds the spawn lock, and the text gives a step for a second failure', async () => {
    const relay = await startRelay();
    await seedState(true);
    await fs.mkdir(join(devflowDir, '.proxy-spawn.lock'), { mode: 0o700 });

    await run('--disable');

    expect(isAlive(relay)).toBe(true);
    expect(await readRecord()).toBeNull();
    expect(lines()).toContain('Devflow could not save its PID record. Run devflow proxy --disable again.');
    expect(lines()).toContain(`If this text comes back, stop the relay: kill ${relay.pid}.`);
  });

  it('is stopped by disable if Devflow started it', async () => {
    const relay = await startRelay();
    const exited = once(relay, 'exit');
    await seedState(true);

    await run('--disable');

    await exited;
    expect(lines()).toContain('Relay process stopped.');
    expect(await readRecord()).toBeNull();
  });

  it('is left alone by disable if Devflow cannot prove the start, and the text gives the step', async () => {
    const relay = await startRelay(home);
    await seedState(true);

    await run('--disable');

    expect(isAlive(relay)).toBe(true);
    expect(await readRecord()).toBeNull();
    expect(lines()).toContain(`A relay answers on port ${port} (pid ${relay.pid}). Devflow has no PID record for it`);
    expect(lines()).toContain(`To stop it: kill ${relay.pid}.`);
    expect(lines()).not.toContain('was not running');
  });

  it('shows in status that the record is missing, and status writes nothing', async () => {
    const relay = await startRelay();
    await seedState(true);

    await run('--status');

    expect(lines()).toContain(`Process: running (pid ${relay.pid}). Its PID record is missing.`);
    expect(lines()).toContain('To restore the record: devflow proxy --enable');
    expect(await readRecord()).toBeNull();
  });

  it('shows in status both logs, and the relay writes to the relay log that status names', async () => {
    await startRelay();
    await seedState(true);

    await run('--status');

    expect(lines()).toContain(`Proxy log: ${join(devflowDir, 'logs', 'proxy.log')}\n  How Devflow runs the relay: `);
    const relayLog = /^Relay log: (.+)\n {2}What the relay does: at log level info, one line for each request /m.exec(lines())?.[1] ?? '';
    await vi.waitFor(async () => expect(await fs.readFile(relayLog, 'utf8')).toContain('event=relay_started'), { timeout: 5_000 });
  });

  it.each([true, false])('shows in status the step for a relay that Devflow cannot prove (routing on: %s)', async enabled => {
    const relay = await startRelay(home);
    await seedState(enabled);

    await run('--status');

    expect(lines()).toContain(`To stop it: kill ${relay.pid}.`);
    expect(lines().includes('After that, start the installed relay: devflow proxy --enable')).toBe(enabled);
    expect(lines()).not.toContain('--disable again to stop the relay');
  });

  it('is adopted by enable, which restores the record', async () => {
    const relay = await startRelay();

    await run('--enable');

    expect(process.exitCode, lines()).toBe(0);
    expect(lines()).toContain('adopted');
    expect(lines()).not.toContain('no PID record');
    expect(await readRecord()).toBe(`${relay.pid}\n`);
  });

  it('is adopted by enable without a record if Devflow cannot prove the start, and the text gives the step', async () => {
    const relay = await startRelay(home);

    await run('--enable');

    expect(process.exitCode, lines()).toBe(0);
    expect(lines()).toContain(`To stop it: kill ${relay.pid}.`);
    expect(lines()).not.toContain('--disable, then devflow proxy --enable');
    expect(await readRecord()).toBeNull();
  });
});

describe.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')('uninstall and the PID record', { timeout: TEST_BUDGET_MS }, () => {
  it('keeps the record of a live relay, and a new install can stop that relay', async () => {
    const relay = await startRelay();
    const record = `${relay.pid}\n${JSON.stringify(join(devflowDir, 'proxy-routing.json'))}\n`;
    await fs.writeFile(pidPath, record, { mode: 0o600 });
    await seedState(true);
    expect(await enumerateDryRunExtras(join(home, '.claude'), devflowDir)).toContain(`${pidPath} (kept: its process still runs)`);

    await removeDevFlowInstallArtifacts(devflowDir, false);

    expect(isAlive(relay)).toBe(true);
    expect(await readRecord()).toBe(record);
    await expect(fs.access(join(devflowDir, 'proxy.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(lines()).toContain(`The proxy relay (PID ${relay.pid}) still runs. It runs until you stop it: kill ${relay.pid}.`);
    expect(lines()).not.toContain('Claude Code closes');

    await run('--enable');
    expect(process.exitCode, lines()).toBe(0);
    expect(await readRecord()).toBe(record);
    const exited = once(relay, 'exit');
    await run('--disable');
    await exited;
    expect(lines()).toContain('Relay process stopped.');
  });

  it('keeps the record when the user removes the whole folder', async () => {
    const relay = await startRelay();
    await fs.writeFile(pidPath, `${relay.pid}\n`, { mode: 0o600 });
    await seedState(true);
    await fs.writeFile(join(devflowDir, 'hud.json'), '{}');

    const outcome = await runFullPhaseForScope({
      scope: 'user', claudeDir: join(home, '.claude'), devflowDir, devflowScriptsDir: join(devflowDir, 'scripts'),
      verbose: false, keepDocs: false, isTTY: true, confirm: async () => true,
    });

    expect(outcome).toBe('complete');
    expect(await fs.readdir(devflowDir)).toEqual(['proxy.pid']);
    expect(isAlive(relay)).toBe(true);
  });

  it('removes a record that names another process if the port is free', async () => {
    await fs.writeFile(pidPath, `${process.pid}\n`, { mode: 0o600 });
    await seedState(true);

    await removeDevFlowInstallArtifacts(devflowDir, false);

    expect(await readRecord()).toBeNull();
    expect(p.log.warn).not.toHaveBeenCalled();
  });

  it('removes a record that names another process if a different relay holds the port', async () => {
    const relay = await startRelay();
    await fs.writeFile(pidPath, `${process.pid}\n`, { mode: 0o600 });
    await seedState(true);

    await removeDevFlowInstallArtifacts(devflowDir, false);

    expect(await readRecord()).toBeNull();
    expect(isAlive(relay)).toBe(true);
  });

  it('keeps a record that it cannot check, and does not call the process a relay', async () => {
    await fs.writeFile(pidPath, `${process.pid}\n`, { mode: 0o600 });

    await removeDevFlowInstallArtifacts(devflowDir, false);

    expect(await readRecord()).toBe(`${process.pid}\n`);
    expect(lines()).toContain(`Devflow cannot confirm that it is the proxy relay`);
    expect(lines()).not.toContain('kill ');
  });
});
