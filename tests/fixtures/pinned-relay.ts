import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { expect, vi } from 'vitest';
import { verifyRelayIdentity } from '../../src/core/relay-identity.js';

export const VERSION = '0.15.0';
export const BIN = join(import.meta.dirname, '../../node_modules/subswitch/dist/cli.js');
export const HOST = '127.0.0.1';

export function relayEnvironment(home: string, configPath: string): NodeJS.ProcessEnv {
  return { HOME: home, PATH: `${home}:/usr/bin:/bin`, SUBSWITCH_CONFIG: configPath };
}

export async function freeLoopbackPort(): Promise<number> {
  const socket = createServer();
  socket.listen(0, HOST);
  await once(socket, 'listening');
  const address = socket.address();
  socket.close();
  await once(socket, 'close');
  if (address === null || typeof address === 'string') throw new Error('No loopback port');
  return address.port;
}

export function spawnPinnedRelay(home: string, configPath: string, onLog?: (chunk: Buffer) => void): ChildProcess {
  const relay = spawn(process.execPath, [BIN, 'serve'], {
    cwd: home, env: relayEnvironment(home, configPath), stdio: ['ignore', 'ignore', onLog === undefined ? 'ignore' : 'pipe'],
  });
  if (onLog !== undefined) relay.stderr?.on('data', onLog);
  relay.on('error', () => { /* The health check below must still fail. */ });
  return relay;
}

export async function waitForPinnedRelay(relay: ChildProcess, port: number): Promise<void> {
  await vi.waitFor(async () => {
    expect(relay.exitCode).toBeNull();
    expect(await verifyRelayIdentity(port)).toEqual({ ok: true, value: { version: VERSION, relayClass: 'capable', pid: relay.pid, nonce: expect.stringMatching(/^[a-f0-9]{32}$/),
      health: expect.objectContaining({ name: 'subswitch', version: VERSION }) } });
  }, { timeout: 6000 });
}

export async function stopRelay(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  try {
    await onceOrDeadline(exited);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await onceOrDeadline(exited);
    }
  }
}

async function onceOrDeadline(exit: Promise<unknown>): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    await Promise.race([exit, once(controller.signal, 'abort')]);
  } finally {
    clearTimeout(timer);
  }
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
