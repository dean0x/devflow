import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, get, type ClientRequest, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startColdSwapRelay } from '../src/cli/commands/proxy.js';
import { realColdSwapDeps, runColdSwapLocked, waitForIdleRelay, type ColdSwapDeps } from '../src/core/relay-cold-swap.js';
import { buildProxyState } from '../src/core/proxy-state.js';
import { withProxyUpdateLock } from '../src/core/proxy-update-lock.js';
import { realCountRelayConnections, realRunLsof } from '../src/core/relay-ownership.js';
import { RELAY_UPGRADE_FILE } from '../src/core/relay-upgrade.js';

const supported = process.platform === 'darwin' || process.platform === 'linux';
const hasLsof = supported && spawnSync('lsof', ['-v'], { stdio: 'ignore' }).error === undefined;
const nonce = 'c'.repeat(32);
const TEST_TIMEOUT_MS = 30_000;
const MAX_WAIT_POLLS = 1_000;

/** Wait for a condition, at most MAX_WAIT_POLLS polls. A condition that never holds fails the test. */
async function waitUntil(condition: () => boolean, pollMs: number, what: string): Promise<void> {
  for (let poll = 0; poll < MAX_WAIT_POLLS; poll++) {
    if (condition()) return;
    await delay(pollMs);
  }
  throw new Error(`Gave up waiting for ${what}`);
}
const binPath = '/package/dist/cli.js';

/**
 * A scratch relay that binds 127.0.0.1 only. It answers health as version 0.14.0 and holds one stream open.
 * It runs in this process, so its PID is the test PID. Every process signal is a fake: the test sends none.
 */
describe.skipIf(!hasLsof)('cold swap against a scratch 0.14.0 relay with the real lsof count', () => {
  let root: string;
  let server: Server;
  let port: number;
  let stream: ClientRequest | undefined;
  const open = new Set<ServerResponse>();

  beforeEach(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-cold-real-')));
    server = createServer((req, res) => {
      if (req.url === '/__subswitch/health') {
        res.end(JSON.stringify({ name: 'subswitch', version: '0.14.0', pid: process.pid, nonce, providers: [] }));
      } else if (req.url === '/stream') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('data: start\n\n');
        open.add(res);
        res.once('close', () => open.delete(res));
      } else {
        res.statusCode = 404;
        res.end();
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    port = (server.address() as AddressInfo).port;
    const configPath = join(root, 'proxy-routing.json');
    writeFileSync(join(root, 'proxy.json'), JSON.stringify(buildProxyState({ enabled: true, port, binPath, configPath })));
    writeFileSync(configPath, JSON.stringify({ port }), { mode: 0o600 });
    writeFileSync(join(root, 'proxy.pid'), `${process.pid}\n`, { mode: 0o600 });
  });

  afterEach(async () => {
    stream?.destroy();
    for (const res of open) res.destroy();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  });

  async function openStream(): Promise<void> {
    stream = get({ host: '127.0.0.1', port, path: '/stream', agent: false });
    stream.on('error', () => { /* The test ends the stream by destroying it. */ });
    const [response] = await once(stream, 'response');
    response.resume();
    await waitUntil(() => open.size > 0, 5, 'the stream to open');
  }

  const closeStream = async () => {
    stream?.destroy();
    await waitUntil(() => open.size === 0, 5, 'the stream to close');
  };

  function scratchDeps() {
    let elapsed = 0;
    let streamOpenAtSignal: boolean | undefined;
    const counts: number[] = [];
    const signals: string[] = [];
    const real = realColdSwapDeps(async () => ({ ok: true, pid: 4_000_001 }));
    const deps = {
      ...real,
      resolveBin: vi.fn<ColdSwapDeps['resolveBin']>().mockResolvedValue({ ok: true, value: { binPath, npxWarning: false, version: '0.15.1' } }),
      validConfig: vi.fn<ColdSwapDeps['validConfig']>().mockResolvedValue(true),
      countConnections: vi.fn<ColdSwapDeps['countConnections']>(async (pid, scratchPort) => {
        const result = await realCountRelayConnections(pid, scratchPort);
        counts.push(result.ok ? result.value : -1);
        return result;
      }),
      // The fakes below keep the test from signalling or starting any process.
      signal: vi.fn<ColdSwapDeps['signal']>((pid, signal) => {
        streamOpenAtSignal = open.size > 0;
        signals.push(`${signal}:${pid}`);
      }),
      isAlive: vi.fn(() => false),
      startRelay: vi.fn<ColdSwapDeps['startRelay']>(async () => ({ ok: false })),
      now: () => elapsed,
      sleep: async (ms: number) => { elapsed += ms; await delay(20); },
    } satisfies ColdSwapDeps;
    return { deps, counts, signals, streamOpenAtSignal: () => streamOpenAtSignal };
  }

  it('sends no signal while a stream is open and stops only after the stream ends', async () => {
    await openStream();
    const { deps, counts, signals, streamOpenAtSignal } = scratchDeps();
    const waiting = waitForIdleRelay(root, deps);

    await waitUntil(() => counts.length >= 6, 10, 'six counts');
    // The relay is busy, so the wait goes on and nothing is signalled.
    expect(counts.every(count => count >= 1)).toBe(true);
    expect(signals).toEqual([]);

    await closeStream();
    const claim = await waiting;
    expect(claim).toMatchObject({ relay: { pid: process.pid, version: '0.14.0', nonce } });
    expect(counts.slice(-3)).toEqual([0, 0, 0]);
    expect(signals).toEqual([]);

    const swapped = await withProxyUpdateLock(root, { wait: 'none' }, handle => {
      if (claim === undefined) throw new Error('Expected a claim');
      return runColdSwapLocked(handle, claim, deps);
    });
    // The fake start gives no relay, so the swap fails after the stop. The stop came after the stream ended.
    expect(swapped).toEqual({ ok: true, value: 'failed' });
    expect(signals).toEqual([`SIGTERM:${process.pid}`]);
    expect(streamOpenAtSignal()).toBe(false);
    expect(JSON.parse(readFileSync(join(root, RELAY_UPGRADE_FILE), 'utf8'))).toMatchObject({ state: 'failed', reason: 'start-failed' });
  }, TEST_TIMEOUT_MS);

  it('counts the open stream as one inbound connection and a closed stream as none', async () => {
    await openStream();
    const first = await realCountRelayConnections(process.pid, port);
    // On a mismatch, show the raw lsof output: its format differs between platforms.
    const raw = first.ok && first.value === 1 ? undefined : await realRunLsof(process.pid);
    expect(first, `lsof output on ${process.platform}: ${JSON.stringify(raw)}`).toEqual({ ok: true, value: 1 });
    await closeStream();
    for (let attempt = 0; attempt < 50; attempt++) {
      const count = await realCountRelayConnections(process.pid, port);
      if (count.ok && count.value === 0) return;
      await delay(20);
    }
    throw new Error('The closed stream still counts');
  }, TEST_TIMEOUT_MS);

  it('fails when the PID does not own the port', async () => {
    expect((await realCountRelayConnections(process.ppid, port)).ok).toBe(false);
  }, TEST_TIMEOUT_MS);
});

describe.skipIf(!supported)('the cold swap start with the detach launcher', () => {
  let root: string;
  beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-cold-start-'))); });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const launcher = (exitCode: number) => {
    const script = join(root, 'fake-relay.cjs');
    writeFileSync(script, [
      "const fs = require('node:fs');",
      "const args = process.argv.slice(2);",
      "if (args[0] === '--version') { console.log('0.15.1'); process.exit(0); }",
      `if (args[0] === 'serve' && args.includes('--detach')) {`,
      "  fs.writeFileSync(process.env.SUBSWITCH_CONFIG + '.out', JSON.stringify({ args, cwd: process.cwd(), home: process.env.HOME ?? null }));",
      `  console.log(4242); console.error('subswitch: port_in_use'); process.exitCode = ${exitCode}; return;`,
      '}',
      'process.exit(1);',
    ].join('\n'));
    return script;
  };

  it('runs serve --detach on the same port with the config in its environment and reports the PID', async () => {
    const configPath = join(root, 'proxy-routing.json');
    const result = await startColdSwapRelay(root, { port: 4555, binPath: launcher(0), configPath, version: '0.15.1' });
    expect(result).toEqual({ ok: true, pid: 4242 });
    const out = JSON.parse(readFileSync(`${configPath}.out`, 'utf8')) as { args: string[]; cwd: string };
    expect(out.args).toEqual(['serve', '--detach', '--port', '4555']);
    expect(realpathSync(out.cwd)).toBe(root);
  }, TEST_TIMEOUT_MS);

  it('reports a failed start when the launcher exits with an error, and writes the reason to the proxy log', async () => {
    const configPath = join(root, 'proxy-routing.json');
    expect(await startColdSwapRelay(root, { port: 4555, binPath: launcher(3), configPath, version: '0.15.1' })).toEqual({ ok: false });
    expect(readFileSync(join(root, 'logs', 'proxy.log'), 'utf8')).toBe('[relay upgrade] relay start failed: launcher exit 3: subswitch: port_in_use\n');
  }, TEST_TIMEOUT_MS);
});
