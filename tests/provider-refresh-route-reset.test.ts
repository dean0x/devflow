import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PINNED_RELAY_VERSION, parseDoctorJson, type runDoctorJson } from '../src/core/doctor-json.js';
import { refreshProviderState } from '../src/core/provider-refresh.js';
import { PROVIDER_STATE_FILE } from '../src/core/provider-state-file.js';
import { buildProxyState, writeProxyState } from '../src/core/proxy-state.js';

type DoctorReply = Awaited<ReturnType<typeof runDoctorJson>>;

const port = 60133;
const routing = JSON.stringify({ port, providers: {} });
const doctorReport = (version: string | null) => parseDoctorJson(Buffer.from(JSON.stringify({ schema: 1, version, providers: [
  { id: 'codex', state: 'signed_out', expiresAt: null, renewable: false },
] })), 0);

describe('the reset of agent files that name the removed Cursor route', () => {
  let dir: string;
  let claudeDir: string;
  let installDir: string;
  let config: string;
  const runDoctor = vi.fn<typeof runDoctorJson>();
  const log = vi.fn(async (_dir: string, _message: string) => {});
  const file = (name: string) => join(installDir, `${name}.md`);
  const read = (name: string) => readFileSync(file(name), 'utf8');
  const agentText = (model: string, provider?: string, effort?: string) =>
    `---\nname: Fixture\nmodel: ${model}\n${provider === undefined ? '' : `provider: ${provider}\n`}${effort === undefined ? '' : `effort: ${effort}\n`}---\nBody.\n`;
  const install = (name: string, model: string, provider?: string) => writeFileSync(file(name), agentText(model, provider));
  const saveMapping = (agents: object) =>
    writeFileSync(join(dir, 'agent-models.json'), JSON.stringify({ version: 1, agents }), { mode: 0o600 });
  const refresh = (swap?: () => Promise<unknown>, opts: { ifStale?: boolean; claudeDir?: string } = {}) =>
    refreshProviderState(dir, { claudeDir, ...opts, ...(swap === undefined ? {} : { beforeRefresh: swap }) }, {
      resolveBin: async () => ({ ok: true, value: { binPath: '/fixture/relay.js', npxWarning: false, version: PINNED_RELAY_VERSION } }),
      verifyIdentity: async () => ({ ok: false, error: 'absent' }),
      readCatalog: () => ({ known: false }), readClaudeCatalog: () => ({ known: false }),
      discoverCatalog: async () => ({ known: false }), discoverClaudeCatalog: async () => ({ known: false }),
      runDoctor, log, agentSourceDirs: [join(dir, 'shipped')],
    });

  beforeEach(async () => {
    dir = mkdtempSync(join(realpathSync(tmpdir()), 'route-reset-'));
    claudeDir = join(dir, 'claude');
    installDir = join(claudeDir, 'agents', 'devflow');
    config = join(dir, 'proxy-routing.json');
    mkdirSync(installDir, { recursive: true });
    mkdirSync(join(dir, 'shipped'));
    for (const name of ['code', 'review', 'test']) writeFileSync(join(dir, 'shipped', `${name}.md`), agentText('sonnet', undefined, 'high'));
    writeFileSync(config, routing, { mode: 0o600 });
    await writeProxyState(dir, buildProxyState({ enabled: true, port, configPath: config, binPath: '/fixture/relay.js',
      nodePath: null, cliPath: null, devflowVersion: null }));
    runDoctor.mockReset().mockResolvedValue(doctorReport(PINNED_RELAY_VERSION));
    log.mockClear();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it.each([
    ['grok', undefined], ['composer', undefined], ['grok', 'cursor'], ['composer', 'cursor'], ['opus', 'cursor'],
    ['cursor:grok', undefined], ['cursor:grok-4.5', undefined], ['cursor:grok-4.5', 'cursor'],
    ['grok', 'codex'], ['grok', '""'],
  ])('puts the shipped default in a file with model %s and provider %s before the swap starts', async (model, provider) => {
    install('code', model, provider);
    saveMapping({ code: { model, ...(provider === undefined ? {} : { provider }), effort: 'low' } });
    const saved = readFileSync(join(dir, 'agent-models.json'));
    const atSwap: string[] = [];
    await refresh(async () => { atSwap.push(read('code')); });
    expect(atSwap).toEqual([agentText('sonnet', undefined, 'high')]);
    expect(readFileSync(join(dir, 'agent-models.json'))).toEqual(saved);
  });

  it.each([['grok', 'grok'], ['grok:grok', 'grok'], ['grok:grok', undefined], ['sol', 'codex'], ['opus', undefined], ['gemini:fixture', undefined]])(
    'leaves a file with model %s and provider %s as it is', async (model, provider) => {
      install('code', model, provider);
      const before = read('code');
      const atSwap: string[] = [];
      runDoctor.mockResolvedValue({ ok: false, error: 'deadline' });
      await refresh(async () => { atSwap.push(read('code')); });
      expect(atSwap).toEqual([before]);
      expect(read('code')).toBe(before);
    });

  it('resets a stale file although the saved choice is another model', async () => {
    install('code', 'cursor:grok-4.5');
    saveMapping({ code: { model: 'opus' } });
    runDoctor.mockResolvedValue({ ok: false, error: 'deadline' });
    await refresh(async () => {});
    expect(read('code')).toBe(agentText('sonnet', undefined, 'high'));
  });

  const reset = () => expect(['code', 'review', 'test'].map(read)).toEqual(Array(3).fill(agentText('sonnet', undefined, 'high')));
  const installAll = () => {
    install('code', 'grok');
    install('review', 'cursor:grok-4.5');
    install('test', 'grok', 'cursor');
    saveMapping({ code: { model: 'grok' }, review: { model: 'cursor:grok-4.5' }, test: { model: 'grok', provider: 'cursor' } });
  };

  it.each<[string, string, DoctorReply]>([
    ['deadline', 'pending', { ok: false, error: 'deadline' }],
    ['config-error', 'pending', { ok: false, error: 'config-error' }],
    ['busy', 'busy', { ok: false, error: 'busy' }],
    ['unknown', 'unknown', { ok: false, error: 'unknown' }],
    ['another relay version', 'pending', doctorReport('0.1.0')],
    ['no fault', 'ok', doctorReport(PINNED_RELAY_VERSION)],
  ])('leaves no file with the removed route when the check after the swap gives %s', async (_name, outcome, reply) => {
    installAll();
    runDoctor.mockResolvedValue(reply);
    expect(await refresh(async () => 'done')).toBe(outcome);
    reset();
  });

  it.each<[string, string, () => void]>([
    ['no routing config', 'pending', () => rmSync(config)],
    ['an unreadable routing config', 'pending', () => writeFileSync(config, '{', { mode: 0o600 })],
    ['the proxy turned off during the swap', 'disabled', () => writeFileSync(join(dir, 'proxy.json'), JSON.stringify({ enabled: false, port }))],
  ])('leaves no file with the removed route with %s', async (_name, outcome, change) => {
    installAll();
    expect(await refresh(async () => change())).toBe(outcome);
    reset();
  });

  it('leaves no file with the removed route when the config changes during the check', async () => {
    installAll();
    runDoctor.mockImplementation(async () => {
      writeFileSync(config, JSON.stringify({ port, providers: { kimi: {} } }), { mode: 0o600 });
      return doctorReport(PINNED_RELAY_VERSION);
    });
    expect(await refresh(async () => 'done')).toBe('pending');
    reset();
  });

  it('leaves no file with the removed route when a throttled refresh stops after the swap', async () => {
    expect(await refresh()).toBe('ok');
    expect(existsSync(join(dir, PROVIDER_STATE_FILE))).toBe(true);
    installAll();
    expect(await refresh(async () => 'done', { ifStale: true })).toBe('fresh');
    reset();
  });

  it('leaves no file with the removed route when the swap fails or throws', async () => {
    installAll();
    await refresh(async () => 'failed');
    reset();
    installAll();
    await refresh(async () => { throw new Error('swap'); }).catch(() => undefined);
    reset();
  });

  it.each<[string, () => void]>([
    ['a file has no shipped default', () => install('no-default', 'grok')],
    ['a file is too large to read', () => writeFileSync(file('review'), 'x'.repeat(1024 * 1024 + 1))],
  ])('does not start the swap when %s', async (_name, breakReset) => {
    install('code', 'grok');
    breakReset();
    const swap = vi.fn(async () => 'done');
    await refresh(swap);
    expect(swap).not.toHaveBeenCalled();
    expect(log.mock.calls.map(call => call[1])).toContainEqual(expect.stringContaining('The relay stays'));
  });

  /** Move the installed files away and put a link to them in their place. */
  const linkInstallDir = () => {
    const target = join(dir, 'elsewhere');
    renameSync(installDir, target);
    symlinkSync(target, installDir);
  };

  it('starts the swap with a linked agent folder that has no file with the removed route', async () => {
    install('code', 'opus');
    install('review', 'grok', 'grok');
    linkInstallDir();
    const before = ['code', 'review'].map(read);
    const swap = vi.fn(async () => 'done');
    await refresh(swap);
    expect(swap).toHaveBeenCalledOnce();
    expect(['code', 'review'].map(read)).toEqual(before);
  });

  it.each([['the removed route', 'grok'], ['a file that is too large to read', 'x'.repeat(1024 * 1024 + 1)]])(
    'does not start the swap with a linked agent folder that has %s and writes nothing there', async (_name, model) => {
      install('code', model);
      linkInstallDir();
      const before = read('code');
      const swap = vi.fn(async () => 'done');
      await refresh(swap);
      expect(swap).not.toHaveBeenCalled();
      expect(read('code')).toBe(before);
      expect(lstatSync(installDir).isSymbolicLink()).toBe(true);
      expect(log.mock.calls.map(call => call[1])).toContainEqual(expect.stringContaining('code.md'));
    });

  it.each<[string, () => void]>([
    ['a plain file stands at the folder path', () => { rmSync(installDir, { recursive: true }); writeFileSync(installDir, 'text'); }],
    ['a plain file stands at the parent path', () => { rmSync(join(claudeDir, 'agents'), { recursive: true }); writeFileSync(join(claudeDir, 'agents'), 'text'); }],
    ['the folder is a link to nothing', () => { rmSync(installDir, { recursive: true }); symlinkSync(join(dir, 'missing'), installDir); }],
    ['a folder has the name of an agent file', () => mkdirSync(file('review'))],
  ])('starts the swap when %s', async (_name, change) => {
    change();
    const swap = vi.fn(async () => 'done');
    await refresh(swap);
    expect(swap).toHaveBeenCalledOnce();
  });

  it('does not start the swap without a known install folder', async () => {
    const swap = vi.fn(async () => 'done');
    await refresh(swap, { claudeDir: undefined });
    expect(swap).not.toHaveBeenCalled();
  });

  it('starts the swap when no agent is installed', async () => {
    rmSync(claudeDir, { recursive: true });
    const swap = vi.fn(async () => 'done');
    await refresh(swap);
    expect(swap).toHaveBeenCalledOnce();
  });

  it('replaces only a link that names the removed route and never writes to its target', async () => {
    const targets = { code: agentText('grok'), review: agentText('opus') };
    for (const [name, text] of Object.entries(targets)) {
      writeFileSync(join(dir, `${name}-target.md`), text);
      symlinkSync(join(dir, `${name}-target.md`), file(name));
    }
    runDoctor.mockResolvedValue({ ok: false, error: 'deadline' });
    await refresh(async () => 'done');
    expect(read('code')).toBe(agentText('sonnet', undefined, 'high'));
    expect(lstatSync(file('code')).isFile()).toBe(true);
    expect(lstatSync(file('review')).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(dir, 'code-target.md'), 'utf8')).toBe(targets.code);
  });
});
