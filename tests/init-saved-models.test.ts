/** A second `devflow init` keeps the saved external models, whatever the age of the cached model list. */

import { spawnSync, type ChildProcess } from 'node:child_process';
import { promises as fs, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertScratchTarget, BIN, freeLoopbackPort, spawnPinnedRelay, stopRelay, VERSION, waitForPinnedRelay } from './fixtures/pinned-relay.js';
import { modelPayload, modelRow } from './fixtures/model-catalog.js';
import { managedCliArgs, requireBuiltCli, sandboxEnv } from './helpers.js';
import { modelCacheDir, writeCache } from '../src/core/cache.js';
import { PROVIDER_STATE_FILE } from '../src/core/provider-state-file.js';
import { limitHere } from '../src/core/windows-limits.js';

const DAY_MS = 24 * 60 * 60_000;
const EARLIER_VERSION = '0.18.0';
const INIT_MS = 60_000;
const ROUTING_WORKS = limitHere('routing') === null;
/** A test that turns routing on. It does not run where routing does not work. */
const withRouting = it.skipIf(!ROUTING_WORKS);
const REPAIR = 'These agents do not use their saved model yet: code. Devflow tries again when a later session starts. To apply it now, run `devflow proxy --enable`.';
const CHOOSE = 'The saved model of these agents is not available from its provider: code. Run `devflow agents` to choose again.';
const SIGN_IN = 'These agents wait for a Codex sign-in: code. Run `codex login`.';

describe('init with saved external models', () => {
  let home: string;
  let port: number;
  let shipped: string;
  let relay: ChildProcess | undefined;
  const machine = (...names: string[]) => join(home, '.devflow', ...names);
  const codeFile = () => join(home, '.claude', 'agents', 'devflow', 'code.md');
  const code = () => fs.readFile(codeFile(), 'utf8');

  function run(...args: string[]): string {
    // The short PATH hides the machine's provider programs. With routing off, init does not ask for them.
    const extra = ROUTING_WORKS ? { PATH: `${home}:/usr/bin:/bin` } : {};
    const { status, stdout, stderr, error } = spawnSync(process.execPath, managedCliArgs([requireBuiltCli(), ...args]),
      { cwd: home, env: sandboxEnv(home, extra), encoding: 'utf8', timeout: INIT_MS, killSignal: 'SIGKILL' });
    if (error) throw error;
    const output = (stdout + stderr).replace(/\s+/g, ' ');
    expect(status, output).toBe(0);
    return output;
  }
  const init = (proxy: '--proxy' | '--no-proxy' = '--proxy') => run('init', '--recommended', '--plugin', 'implement', proxy,
    '--no-hud', '--no-ambient', '--no-memory', '--no-curation', '--no-knowledge', '--no-rules');

  async function save(choice: { model: string; provider?: string }): Promise<void> {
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

  async function saveSignIn(state: 'signed_in' | 'signed_out', resultAt: number): Promise<void> {
    await fs.writeFile(machine(PROVIDER_STATE_FILE), JSON.stringify({ schema: 1, relayCapable: true, resultAt,
      checkStatus: 'ok', pendingSince: null, providers: [{ id: 'codex', state, expiresAt: null, renewable: true, active: true }] }), { mode: 0o600 });
  }

  async function startRelay(): Promise<void> {
    relay = spawnPinnedRelay(home, machine('proxy-routing.json'));
    await waitForPinnedRelay(relay, port);
  }

  beforeAll(async () => {
    home = realpathSync(await fs.mkdtemp(join(tmpdir(), 'devflow-saved-models-')));
    await fs.mkdir(join(home, '.claude'), { recursive: true });
    init('--no-proxy');
    shipped = await code();
  }, INIT_MS);

  // An init can leave a background refresh that ends a moment later.
  afterAll(async () => fs.rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

  beforeEach(async () => {
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    port = await freeLoopbackPort();
    assertScratchTarget(home, port);
    await fs.writeFile(machine('proxy.json'), JSON.stringify({ version: 1, enabled: true, port, binPath: BIN, configPath: machine('proxy-routing.json') }), { mode: 0o600 });
    await fs.writeFile(machine('proxy-routing.json'), JSON.stringify({ port }), { mode: 0o600 });
    await saveSignIn('signed_in', Date.now());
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

  const lists = [['older than 24 hours', VERSION, 2 * DAY_MS], ['of another relay version', EARLIER_VERSION, 0]] as const;

  withRouting.each(lists)('keeps the saved model with a list %s while no relay runs', async (_name, version, age) => {
    await cacheList(version, age);
    const output = init();
    expect(await code()).toBe(routed());
    expect(output).not.toContain('These agents');
  }, INIT_MS);

  withRouting.each(lists.flatMap(list => [[...list, true], [...list, false]] as const))(
    'repairs a file on the shipped model with a list %s (%s, %s ms) and a running relay: %s', async (_name, version, age, running) => {
      await cacheList(version, age);
      await fs.writeFile(codeFile(), shipped);
      if (running) await startRelay();
      const output = init();
      expect(await code(), output).toBe(routed());
      expect(output).not.toContain('These agents');
      const list = run('agents', '--list');
      expect(list).toMatch(/code \S+ Codex sol .{0,40}? active/);
      expect(list).not.toContain('These agents');
    }, INIT_MS);

  withRouting.each([
    ['of another provider', { model: 'sol', provider: 'kimi' }, true], ['of another provider', { model: 'sol', provider: 'kimi' }, false],
    ['that the relay no longer has', { model: 'nova-old', provider: 'codex' }, true],
    ['that the relay no longer has', { model: 'nova-old', provider: 'codex' }, false],
    ['that the relay no longer has', { model: 'nova-old' }, true], ['that the relay no longer has', { model: 'nova-old' }, false],
  ] as const)('does not keep a model %s: %j, running relay: %s', async (_name, choice, running) => {
    await cacheList(EARLIER_VERSION, 0);
    await save(choice);
    await fs.writeFile(codeFile(), routed().replace('model: sol\nprovider: codex',
      `model: ${choice.model}${'provider' in choice ? `\nprovider: ${choice.provider}` : ''}`));
    if (running) await startRelay();
    expect(init()).toContain(CHOOSE);
    expect(await code()).toBe(shipped);
    expect(run('agents', '--list')).toContain(CHOOSE);
  }, INIT_MS);

  withRouting('keeps the exact id of a listed model, and a name that the user routes', async () => {
    await cacheList(EARLIER_VERSION, 0);
    await save({ model: 'gpt-6.2-sol', provider: 'codex' });
    await fs.writeFile(codeFile(), shipped);
    expect(init()).not.toContain('These agents');
    expect(await code()).toBe(routed().replace('model: sol', 'model: gpt-6.2-sol'));

    await fs.writeFile(machine('proxy-routing.json'), JSON.stringify({ port, providers: { codex: { aliases: { mine: 'gpt-6.2-sol' } } } }), { mode: 0o600 });
    await save({ model: 'mine', provider: 'codex' });
    const aliased = routed().replace('model: sol', 'model: mine');
    await fs.writeFile(codeFile(), aliased);
    expect(init()).not.toContain('of these agents');
    expect(await code()).toBe(aliased);
  }, INIT_MS);

  withRouting('names the sign-in that an agent waits for, and keeps a file that holds the saved model', async () => {
    await cacheList(VERSION, 0);
    await saveSignIn('signed_out', Date.now());
    expect(init()).not.toContain(SIGN_IN);
    expect(await code()).toBe(routed());
    await fs.writeFile(codeFile(), shipped);
    expect(init()).toContain(SIGN_IN);
  }, INIT_MS);

  it('puts the shipped model back when routing is turned off', async () => {
    await cacheList(VERSION, 2 * DAY_MS);
    init('--no-proxy');
    expect(await code()).toBe(shipped);
  }, INIT_MS);

  it.skipIf(ROUTING_WORKS)('puts no saved model into an agent, and names none as in use, where routing does not work', async () => {
    await cacheList(VERSION, 0);
    await fs.writeFile(codeFile(), shipped);
    const list = run('agents', '--list');
    expect(list).toMatch(/\bcode \S+ Codex sol\b/);
    expect(list).not.toContain('These agents');
    const saved = await fs.readFile(machine('agent-models.json'));
    run('tdd', '--disable');
    expect(await fs.readFile(machine('agent-models.json'))).toEqual(saved);
    expect(await code()).not.toMatch(/^(?:model: sol|provider: codex)$/m);
    await fs.writeFile(codeFile(), routed());
    expect(run('agents', '--list')).not.toMatch(/code \S+ Codex sol .{0,40}? active/);
  }, INIT_MS);

  // Keep this test last: its init starts a background refresh.
  withRouting('names the agents that wait for a new sign-in check, and the repair command', async () => {
    await cacheList(VERSION, 0);
    await saveSignIn('signed_in', Date.now() - DAY_MS);
    await fs.writeFile(codeFile(), shipped);
    expect(init()).toContain(REPAIR);
  }, INIT_MS);
});
