/** A second `devflow init` keeps the saved external models, whatever the age of the cached model list. */

import { spawnSync, type ChildProcess } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertScratchTarget, BIN, freeLoopbackPort, spawnPinnedRelay, stopRelay, VERSION, waitForPinnedRelay } from './fixtures/pinned-relay.js';
import { modelPayload, modelRow } from './fixtures/model-catalog.js';
import { requireBuiltCli, sandboxEnv } from './helpers.js';
import { modelCacheDir, writeCache } from '../src/core/cache.js';
import { PROVIDER_STATE_FILE } from '../src/core/provider-state-file.js';

const DAY_MS = 24 * 60 * 60_000;
const EARLIER_VERSION = '0.18.0';
const INIT_MS = 60_000;
const REPAIR = 'These agents do not use their saved model yet: code. Devflow tries again at each session start. To apply it now, run `devflow proxy --enable`.';
const CHOOSE = 'The saved model of these agents is not available from its provider: code. Run `devflow agents` to choose again.';

describe('init with saved external models', () => {
  let home: string;
  let port: number;
  let shipped: string;
  let relay: ChildProcess | undefined;
  const machine = (...names: string[]) => join(home, '.devflow', ...names);
  const codeFile = () => join(home, '.claude', 'agents', 'devflow', 'code.md');
  const code = () => fs.readFile(codeFile(), 'utf8');

  function run(...args: string[]): string {
    const { status, stdout, stderr, error } = spawnSync(process.execPath, [requireBuiltCli(), ...args],
      { cwd: home, env: sandboxEnv(home, { PATH: `${home}:/usr/bin:/bin` }), encoding: 'utf8', timeout: INIT_MS, killSignal: 'SIGKILL' });
    if (error) throw error;
    const output = (stdout + stderr).replace(/\s+/g, ' ');
    expect(status, output).toBe(0);
    return output;
  }
  const init = (proxy: '--proxy' | '--no-proxy' = '--proxy') => run('init', '--recommended', '--plugin', 'implement', proxy,
    '--no-hud', '--no-ambient', '--no-memory', '--no-curation', '--no-knowledge', '--no-rules');

  async function save(choice: { model: string; provider: string }): Promise<void> {
    await fs.writeFile(machine('agent-models.json'), JSON.stringify({ version: 1, agents: { code: choice } }));
  }
  const routed = () => shipped.replace(/^model: .*$/m, 'model: sol\nprovider: codex');

  async function cacheList(version: string, age: number): Promise<void> {
    const dir = modelCacheDir(machine());
    await fs.rm(dir, { recursive: true, force: true });
    const key = `external-models-v2-${version}`;
    await writeCache(dir, key, JSON.stringify({ ...modelPayload([modelRow('codex', 'sol')]), subswitchVersion: version }), DAY_MS);
    const file = join(dir, `${key}.json`);
    const entry = JSON.parse(await fs.readFile(file, 'utf8')) as { timestamp: number };
    await fs.writeFile(file, JSON.stringify({ ...entry, timestamp: Date.now() - age }), { mode: 0o600 });
  }

  async function startRelay(): Promise<void> {
    relay = spawnPinnedRelay(home, machine('proxy-routing.json'));
    await waitForPinnedRelay(relay, port);
  }

  beforeAll(async () => {
    home = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'devflow-saved-models-')));
    await fs.mkdir(join(home, '.claude'), { recursive: true });
    init('--no-proxy');
    shipped = await code();
  }, INIT_MS);

  // An init can leave a background refresh that ends a moment later.
  afterAll(async () => fs.rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

  beforeEach(async () => {
    vi.stubEnv('HOME', home);
    port = await freeLoopbackPort();
    assertScratchTarget(home, port);
    await fs.writeFile(machine('proxy.json'), JSON.stringify({ version: 1, enabled: true, port, binPath: BIN, configPath: machine('proxy-routing.json') }), { mode: 0o600 });
    await fs.writeFile(machine('proxy-routing.json'), JSON.stringify({ port }), { mode: 0o600 });
    await fs.writeFile(machine(PROVIDER_STATE_FILE), JSON.stringify({ schema: 1, relayCapable: true, resultAt: Date.now(),
      checkStatus: 'ok', pendingSince: null, providers: [{ id: 'codex', state: 'signed_in', expiresAt: null, renewable: true, active: true }] }), { mode: 0o600 });
    await save({ model: 'sol', provider: 'codex' });
    await fs.writeFile(codeFile(), routed());
  });

  afterEach(async () => {
    try {
      if (relay !== undefined) await stopRelay(relay);
    } finally {
      relay = undefined;
      vi.unstubAllEnvs();
    }
  });

  it.each([['older than 24 hours', VERSION, 2 * DAY_MS], ['of another relay version', EARLIER_VERSION, 0]] as const)(
    'keeps the saved model with a list %s while the relay gives none', async (_name, version, age) => {
      await cacheList(version, age);
      const output = init();
      expect(await code()).toBe(routed());
      expect(output).not.toContain('do not use their saved model yet');
    }, INIT_MS);

  it.each([['older than 24 hours', VERSION, 2 * DAY_MS], ['of another relay version', EARLIER_VERSION, 0]] as const)(
    'repairs a file on the shipped model with a list %s', async (_name, version, age) => {
      await cacheList(version, age);
      await fs.writeFile(codeFile(), shipped);
      await startRelay();
      const output = init();
      expect(await code(), output).toBe(routed());
      expect(output).not.toContain('do not use their saved model yet');
      expect(run('agents', '--list')).not.toContain('do not use their saved model yet');
    }, INIT_MS);

  it('names the agents that it cannot put on the saved model, and the repair command', async () => {
    await cacheList(EARLIER_VERSION, 0);
    await fs.writeFile(codeFile(), shipped);
    expect(init()).toContain(REPAIR);
    expect(await code()).toBe(shipped);
    expect(run('agents', '--list')).toContain(REPAIR);
  }, INIT_MS);

  it('keeps a model of another provider off with an old list, and says so', async () => {
    await cacheList(VERSION, 2 * DAY_MS);
    await save({ model: 'sol', provider: 'kimi' });
    await fs.writeFile(codeFile(), routed().replace('provider: codex', 'provider: kimi'));
    await startRelay();
    expect(init()).toContain(CHOOSE);
    expect(await code()).toBe(shipped);
  }, INIT_MS);

  it('puts the shipped model back when routing is turned off', async () => {
    await cacheList(VERSION, 2 * DAY_MS);
    init('--no-proxy');
    expect(await code()).toBe(shipped);
  }, INIT_MS);
});
