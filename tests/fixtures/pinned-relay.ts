import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { realpathSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer, type Server } from 'node:net';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { readRelayRecord } from 'subswitch/dist/relay-record.js';
import { expect, vi } from 'vitest';
import { DEFAULT_PROXY_PORT } from '../../src/core/proxy-state.js';
import { realProbeTcp, verifyRelayIdentity } from '../../src/core/relay-identity.js';
import { proveOwnedRelay, readPidFile, realResolveListeningPid } from '../../src/core/relay-ownership.js';
import type { BoundRelay } from '../../src/core/relay-upgrade.js';

export const VERSION = '0.17.0';
export const BIN = join(import.meta.dirname, '../../node_modules/subswitch/dist/cli.js');
export const HOST = '127.0.0.1';
export const STOP_DEADLINE_MS = 3000;
const PID_POLL_MS = 100;
/** The home before a test sets a scratch one. */
const START_HOME = homedir();

/** Call this before the first start. A real relay test must not reach the relay or the files of the user. */
export function assertScratchTarget(home: string, port: number): void {
  const scratch = realpathSync(home);
  if ([START_HOME, userInfo().homedir].some(real => real === home || realpathSync(real) === scratch)) {
    throw new Error('HOME is the real home. Nothing was started.');
  }
  if (homedir() !== home) throw new Error('HOME is not the scratch home. Nothing was started.');
  if (port === DEFAULT_PROXY_PORT) throw new Error(`Port ${port} is the default relay port. Nothing was started.`);
}

export function relayEnvironment(home: string, configPath: string): NodeJS.ProcessEnv {
  return { HOME: home, PATH: `${home}:/usr/bin:/bin`, SUBSWITCH_CONFIG: configPath };
}

export async function listen(server: Server): Promise<number> {
  await once(server.listen(0, HOST), 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('No loopback port');
  return address.port;
}

export async function freeLoopbackPort(): Promise<number> {
  const socket = createServer();
  const port = await listen(socket);
  await once(socket.close(), 'close');
  return port;
}

/** Serve fixed replies on loopback, without credentials. Keep the reply to /held open until release(). */
export async function startHeldUpstream() {
  const arrived = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const server = createHttpServer(async (req, res) => {
    res.setHeader('Content-Type', 'text/plain');
    if (req.url === '/held') {
      arrived.resolve();
      await released.promise;
      res.end('Reply: /held');
    } else if (req.url === '/new') {
      res.end('Reply: /new');
    } else {
      res.writeHead(404).end('Not found');
    }
  });
  const port = await listen(server);
  return {
    port,
    heldArrived: arrived.promise,
    release: () => released.resolve(),
    close: async () => {
      released.resolve();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

export async function requestText(port: number, path: string, signal: AbortSignal): Promise<{ status: number; body: string }> {
  const res = await fetch(`http://${HOST}:${port}${path}`, { signal });
  return { status: res.status, body: await res.text() };
}

export function spawnRelay(bin: string, home: string, configPath: string, onLog?: (chunk: Buffer) => void): ChildProcess {
  const relay = spawn(process.execPath, [bin, 'serve'], {
    cwd: home, env: relayEnvironment(home, configPath), stdio: ['ignore', 'ignore', onLog === undefined ? 'ignore' : 'pipe'],
  });
  if (onLog !== undefined) relay.stderr?.on('data', onLog);
  relay.on('error', () => { /* The health check below must still fail. */ });
  return relay;
}

export function spawnPinnedRelay(home: string, configPath: string, onLog?: (chunk: Buffer) => void): ChildProcess {
  return spawnRelay(BIN, home, configPath, onLog);
}

/** Wait until the relay in the PID record of the scratch home owns the port. */
export async function waitForOwnedRelay(home: string, port: number): Promise<BoundRelay> {
  return vi.waitFor(async () => {
    const proof = await proveOwnedRelay(join(home, 'proxy.pid'), port);
    if (!proof.ok || proof.value.kind !== 'bound') throw new Error('The relay is not ready');
    return proof.value;
  }, { timeout: 6000 });
}

export async function waitForPinnedRelay(relay: ChildProcess, port: number): Promise<void> {
  await vi.waitFor(async () => {
    expect(relay.exitCode).toBeNull();
    expect(await verifyRelayIdentity(port)).toEqual({ ok: true, value: { version: VERSION, relayClass: 'capable', pid: relay.pid, nonce: expect.stringMatching(/^[a-f0-9]{32}$/),
      health: expect.objectContaining({ name: 'subswitch', version: VERSION }) } });
  }, { timeout: 6000 });
}

export async function settlesBeforeDeadline(settled: Promise<unknown>): Promise<boolean> {
  const timer = new AbortController();
  try {
    return await Promise.race([settled.then(() => true), delay(STOP_DEADLINE_MS, false, { signal: timer.signal })]);
  } finally {
    timer.abort();
  }
}

export async function stopRelay(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  if (await settlesBeforeDeadline(exited)) return;
  child.kill('SIGKILL');
  if (!await settlesBeforeDeadline(exited)) throw new Error('The relay child did not exit');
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

/**
 * Find a relay that took the port from the spawned one. The PID record of Devflow or the private record of the
 * relay can name it. The health reply and the listener must agree with that record.
 */
async function findReplacement(home: string, port: number, spawnedPid: number | undefined): Promise<number | 'none' | 'unproved'> {
  const pidPath = join(home, 'proxy.pid');
  const record = readRelayRecord(port, home);
  if (!record.ok) return 'unproved';
  const named = [await readPidFile(pidPath), record.value?.pid ?? null];
  const running = named.some(pid => pid !== null && pid !== spawnedPid && signalPid(pid, 0));
  if (!running && await realProbeTcp(port, 500) === 'absent') return 'none';
  const proof = await proveOwnedRelay(pidPath, port);
  if (proof.ok && proof.value.kind === 'bound' && proof.value.pid !== spawnedPid) return proof.value.pid;
  if (record.value === undefined || record.value.pid === spawnedPid) return 'unproved';
  const { pid, nonce, version } = record.value;
  const health = await verifyRelayIdentity(port);
  const agrees = health.ok && health.value.pid === pid && health.value.nonce === nonce && health.value.version === version;
  return agrees && await realResolveListeningPid(port) === pid ? pid : 'unproved';
}

/**
 * Call this after the spawned relay ended. A relay in the middle of a handover then takes the port or exits.
 * Without proof of the owner, send no signal and fail.
 */
export async function stopReplacement(home: string, port: number, spawnedPid: number | undefined): Promise<void> {
  const deadline = performance.now() + STOP_DEADLINE_MS;
  for (let poll = 0; poll < STOP_DEADLINE_MS / PID_POLL_MS && performance.now() < deadline; poll++) {
    const found = await findReplacement(home, port, spawnedPid);
    if (found === 'none') return;
    if (found !== 'unproved') {
      if (!signalPid(found, 'SIGTERM') || await waitForPidExit(found)) return;
      if (signalPid(found, 'SIGKILL') && !await waitForPidExit(found)) throw new Error('The replacement relay did not exit');
      return;
    }
    await delay(PID_POLL_MS);
  }
  throw new Error('Cannot prove ownership of the replacement relay. No signal was sent.');
}

export async function installFakeCursor(home: string, calls: string, status: 'Logged in' | 'Not logged in' = 'Logged in'): Promise<void> {
  const sample = '00000000-0000-4000-8000-000000000001';
  await writeFile(join(home, 'agent'), `#!${process.execPath}
const { appendFileSync } = require('node:fs');
const [form, action] = process.argv.slice(2);
const target = form === '-p' ? process.argv[process.argv.indexOf('--model') + 1] : form;
appendFileSync(${JSON.stringify(calls)}, target + '\\n');
if (form === 'mcp' && ['list', 'enable'].includes(action)) process.exit(0);
if (form === 'status') { console.log(${JSON.stringify(status)}); process.exit(0); }
if (form !== '-p') process.exit(2);
process.stdin.resume();
for (const event of ${JSON.stringify([
    { type: 'system', subtype: 'init', session_id: sample, apiKeySource: 'login' },
    { type: 'assistant', timestamp_ms: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'fake reply' }] } },
    { type: 'result', subtype: 'success', is_error: false, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } },
  ])}) console.log(JSON.stringify(event));
`, { mode: 0o700 });
}
