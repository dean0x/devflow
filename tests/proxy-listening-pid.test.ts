import { EventEmitter, once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import * as p from '@clack/prompts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { proxyCommand, terminateRelay } from '../src/cli/commands/proxy.js';
import * as doctor from '../src/core/doctor-json.js';
import * as proxy from '../src/core/proxy-state.js';
import * as identity from '../src/core/relay-identity.js';
import { peekProxyUpdateLock } from '../src/core/proxy-update-lock.js';

const { spawnProbe } = vi.hoisted(() => ({ spawnProbe: vi.fn() }));
vi.mock('child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(), spawn: spawnProbe,
}));

const devflowDir = join(homedir(), '.devflow');
const pidPath = join(devflowDir, 'proxy.pid');
const routingPath = join(devflowDir, 'proxy-routing.json');
const pid = 44_000;
const port = 49_200;
const exitCode = process.exitCode;

function stallProbe() {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), unref: vi.fn() });
  const started = once(child, 'spawn');
  spawnProbe.mockImplementationOnce(() => {
    queueMicrotask(() => {
      child.stdout.write(`${pid}\n`);
      child.emit('spawn');
    });
    return child;
  });
  return { child, started };
}

async function resultByDeadline<T>(run: Promise<T>) {
  const result = Promise.race([run, new Promise<string>(resolve => {
    setTimeout(() => resolve('still pending'), 2_001);
  })]);
  await vi.advanceTimersByTimeAsync(2_001);
  return result;
}

describe.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')('listener evidence deadline', () => {
  beforeEach(() => {
    mkdirSync(devflowDir, { recursive: true, mode: 0o700 });
    writeFileSync(pidPath, `${pid}\n${JSON.stringify(routingPath)}\n`, { mode: 0o600 });
    vi.spyOn(identity, 'verifyRelayIdentity').mockResolvedValue({ ok: true, value: { version: '0.13.0', relayClass: 'capable' } });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    spawnProbe.mockReset();
    process.exitCode = exitCode;
  });

  it('reports an unconfirmed change and releases the update lock when the probe stalls', async () => {
    writeFileSync(join(devflowDir, 'proxy.json'), JSON.stringify({ enabled: true, port }), { mode: 0o600 });
    writeFileSync(routingPath, JSON.stringify({ providers: { kimi: {} } }), { mode: 0o600 });
    vi.spyOn(proxy, 'resolveProxyBin').mockResolvedValue({ ok: true, value: { binPath: '/fixture/relay.js', npxWarning: false } });
    vi.spyOn(doctor, 'runDoctorJson').mockResolvedValue({ ok: false, error: 'busy' });
    const info = vi.spyOn(p.log, 'info').mockImplementation(() => {});
    const { child, started } = stallProbe();

    const run = proxyCommand.parseAsync(['--provider', 'kimi', '--off'], { from: 'user' });
    try {
      expect(await Promise.race([started.then(() => 'probing'), run.then(() => 'done')])).toBe('probing');
      expect(peekProxyUpdateLock(devflowDir)).toBe('busy');
      expect(await resultByDeadline(run)).toBe(proxyCommand);
      expect(info).toHaveBeenCalledWith('Saved. Devflow cannot confirm that the running relay uses this change.');
      expect(info).not.toHaveBeenCalledWith('The relay applies this change at its next reload.');
      expect(peekProxyUpdateLock(devflowDir)).toBe('free');
      expect(child.stdout.destroyed).toBe(true);
      expect(child.unref).toHaveBeenCalledOnce();
    } finally {
      child.emit('close', 1);
      await run;
    }
  });

  it('does not stop the relay when the probe reports a matching PID but never completes', async () => {
    const signal = vi.spyOn(process, 'kill').mockReturnValue(true);
    const { child, started } = stallProbe();

    const run = terminateRelay(pidPath, join(devflowDir, '.proxy-spawn.lock'), port);
    try {
      expect(await Promise.race([started.then(() => 'probing'), run.then(() => 'done')])).toBe('probing');
      expect(await resultByDeadline(run)).toBe('identity-unconfirmed');
      expect(signal.mock.calls).toEqual([[pid, 0]]);
    } finally {
      child.emit('close', 1);
      await run;
    }
  });
});
