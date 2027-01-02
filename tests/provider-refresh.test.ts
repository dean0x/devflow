import { modelCatalog, modelRow } from './fixtures/model-catalog.js';
import { spawn } from 'node:child_process';
import { constants, existsSync, mkdirSync, mkdtempSync, promises as fs, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { saveAgentMapping } from '../src/core/agent-models.js';
import type { ClaudeModelsCatalog, discoverExternalModels, ExternalModelCatalog } from '../src/core/model-discovery.js';
import { countFallbackRuleSlots, deriveFallbackRules } from '../src/core/fallback-rules.js';
import type { DoctorSignInState } from '../src/core/provider-sign-in.js';
import { readOwned, ROUTING_OWNED_FILE } from '../src/core/routing-owned.js';
import { HINT_NOT_ENABLED } from '../src/core/routing-providers.js';
import { OVERRIDE_FILE, writeOverride } from '../src/core/proxy-providers-override.js';
import { verifyRelayIdentity } from '../src/core/relay-identity.js';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DOCTOR_MARKER_NAME, PINNED_RELAY_VERSION, parseDoctorJson, runDoctorJson } from '../src/core/doctor-json.js';
import { cleanupProviderState, refreshLocked, refreshProviderState } from '../src/core/provider-refresh.js';
import { PROVIDER_NOTICE_CLAIM_DIR, PROVIDER_STATE_FILE, PROVIDER_STATE_MAX_AGE_MS, readProviderState } from '../src/core/provider-state-file.js';
import { buildProxyState, readRoutingBase, writeProxyState } from '../src/core/proxy-state.js';
import { peekProxyUpdateLock, withProxyUpdateLock } from '../src/core/proxy-update-lock.js';
import * as locks from '../src/core/proxy-update-lock.js';
import { assertTempHome } from './setup/home-isolation.js';

const fixture = fileURLToPath(new URL('./fixtures/stub-relay-doctor.cjs', import.meta.url));
const hint = { notEnabled: HINT_NOT_ENABLED };
const port = 60132;
const routing = JSON.stringify({ port, providers: { kimi: {} }, hints: hint });
const evidence = parseDoctorJson(Buffer.from(JSON.stringify({ schema: 1, version: '0.14.0', providers: [
  { id: 'codex', state: 'signed_out', expiresAt: null, renewable: false, extra: 'inert marker' },
  { id: 'kimi', state: 'unknown', expiresAt: null, renewable: false },
] })), 0);
let dir: string;
let marker: string;
let config: string;
const deps = {
  resolveBin: vi.fn(async () => ({ ok: true, value: { binPath: fixture, npxWarning: false, version: PINNED_RELAY_VERSION } } as const)),
  runDoctor: vi.fn<typeof runDoctorJson>(),
  log: vi.fn(async () => {}),
  verifyIdentity: identity(PINNED_RELAY_VERSION),
};

async function setEnabled(enabled: boolean, binPath: string | null = fixture) {
  expect(port).not.toBe(4141);
  await writeProxyState(dir, buildProxyState({ enabled, port, configPath: config, binPath,
    nodePath: null, cliPath: null, devflowVersion: null }));
}

beforeEach(async () => {
  assertTempHome(homedir());
  dir = mkdtempSync(join(tmpdir(), 'provider-refresh-'));
  config = join(dir, 'proxy-routing.json');
  marker = join(dir, DOCTOR_MARKER_NAME);
  writeFileSync(config, routing);
  await setEnabled(true);
  vi.clearAllMocks();
  deps.runDoctor.mockReset().mockResolvedValue(evidence);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('admits one doctor across concurrent throttled calls and rechecks the throttle under the lock', async () => {
  await Promise.all(Array.from({ length: 5 }, () => refreshProviderState(dir, { ifStale: true }, deps)));
  expect(await refreshProviderState(dir, { ifStale: true }, deps)).toBe('fresh');
  expect(deps.runDoctor).toHaveBeenCalledTimes(1);
  expect(await refreshProviderState(dir, {}, deps)).toBe('ok');
  expect(deps.runDoctor).toHaveBeenCalledTimes(2);
});

it('reports a refused refresh lock with its path and code without running the doctor', async () => {
  const path = join(dir, locks.PROXY_UPDATE_LOCK_NAME);
  const failure = { ok: false, error: 'refused', path, code: 'EBUSY' } as const;
  const takeLock = vi.spyOn(locks, 'withProxyUpdateLock').mockResolvedValueOnce(failure);
  try {
    expect(await refreshProviderState(dir, {}, deps)).toBe('failed');
    expect(deps.log).toHaveBeenCalledExactlyOnceWith(dir, expect.stringContaining(`"${path}" (EBUSY)`));
    expect(deps.runDoctor).not.toHaveBeenCalled();
  } finally {
    takeLock.mockRestore();
  }
});

it('removes only regular routing candidates whose owner is dead', async () => {
  const deadPid = 2147483647;
  const candidate = (pid: number, suffix: string) => `proxy-routing.json.candidate-${pid}-${suffix}`;
  const dead = candidate(deadPid, '0'.repeat(16));
  const link = candidate(deadPid, '1'.repeat(16));
  const directory = candidate(deadPid, '2'.repeat(16));
  const lookalikes = [candidate(deadPid, '3'.repeat(15)), `${dead}.bak`, `${dead}\n`, candidate(0, '0'.repeat(16)),
    candidate(2147483648, '0'.repeat(16))];
  const kept = [candidate(process.pid, '0'.repeat(16)), candidate(2147483646, '0'.repeat(16)), ...lookalikes];
  for (const name of [dead, ...kept]) writeFileSync(join(dir, name), routing, { mode: 0o600 });
  mkdirSync(join(dir, directory));
  symlinkSync(config, join(dir, link));
  const kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    if (signal !== 0) throw new Error('Expected a process existence check');
    if (pid === process.pid) return true;
    throw Object.assign(new Error(), { code: pid === deadPid ? 'ESRCH' : 'EPERM' });
  });

  try {
    expect(await refreshProviderState(dir, {}, deps)).toBe('ok');
  } finally { kill.mockRestore(); }

  expect(readdirSync(dir).filter(name => name.startsWith('proxy-routing.json.candidate-')).sort())
    .toEqual([...kept, link, directory].sort());
  expect(readFileSync(config, 'utf8')).toBe(routing);
});

it('keeps an abandoned candidate while a doctor can still use it', async () => {
  const candidate = join(dir, `proxy-routing.json.candidate-2147483647-${'0'.repeat(16)}`);
  writeFileSync(candidate, routing, { mode: 0o600 });
  writeFileSync(marker, JSON.stringify({ v: 1, token: 'a'.repeat(32), phase: 'running',
    ownerPid: 2147483647, childPid: process.pid, at: Date.now() }), { mode: 0o600 });
  const kill = vi.spyOn(process, 'kill').mockImplementation(pid => {
    if (pid === process.pid) return true;
    throw Object.assign(new Error(), { code: 'ESRCH' });
  });
  try {
    await refreshProviderState(dir, {}, deps);
  } finally { kill.mockRestore(); }
  expect(readFileSync(candidate, 'utf8')).toBe(routing);
});

it('limits the number of routing candidates checked per refresh', async () => {
  for (let i = 0; i < 257; i++) {
    writeFileSync(join(dir, `proxy-routing.json.candidate-2147483647-${i.toString(16).padStart(16, '0')}`), routing, { mode: 0o600 });
  }
  const kill = vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error(), { code: 'ESRCH' }); });
  try {
    await refreshProviderState(dir, {}, deps);
  } finally { kill.mockRestore(); }
  const left = readdirSync(dir).filter(name => name.startsWith('proxy-routing.json.candidate-')).length;
  expect(left).toBeGreaterThan(0);
  expect(left).toBeLessThan(257);
});

it('publishes normalized sign-in states from enable without a second doctor or any routing write', async () => {
  if (!evidence.ok) throw new Error('Expected valid fixture');
  expect(await withProxyUpdateLock(dir, { wait: 'none' }, handle =>
    refreshLocked(handle, { doctorResult: evidence.value }, deps))).toEqual({ ok: true, value: 'ok' });
  expect(deps.runDoctor).not.toHaveBeenCalled();
  expect(deps.resolveBin).not.toHaveBeenCalled();
  expect(readFileSync(config, 'utf8')).toBe(routing);
  const snapshot = readProviderState(dir);
  expect(snapshot).toMatchObject({ kind: 'valid', value: { checkStatus: 'ok', providers: expect.arrayContaining([
    { id: 'codex', state: 'signed_out', expiresAt: null, renewable: false, active: true },
    { id: 'kimi', state: 'unknown', expiresAt: null, renewable: false, active: true },
    { id: 'gemini', state: 'unknown', expiresAt: null, renewable: false, active: false },
  ]) } });
  expect(readFileSync(join(dir, PROVIDER_STATE_FILE), 'utf8')).not.toContain('inert marker');
});

it('discards enable evidence if the live config changed before the refresh', async () => {
  const opts = await agent();
  const live = report({ kimi: 'signed_in' });
  if (!live.ok) throw new Error('Expected valid fixture');
  const edited = '{"port":60132}';
  const result = await withProxyUpdateLock(dir, { wait: 'none' }, async handle => {
    const doctorBase = readRoutingBase(dir);
    writeFileSync(config, edited);
    return refreshLocked(handle, { ...opts, doctorBase, doctorResult: live.value, context: 'explicit' }, hotDeps);
  });
  expect(result).toEqual({ ok: true, value: 'pending' });
  expect(deps.runDoctor).not.toHaveBeenCalled();
  expect(readFileSync(config, 'utf8')).toBe(edited);
  expect(readFileSync(opts.path, 'utf8')).toBe(opts.content);
  expect(readProviderState(dir)).toMatchObject({ kind: 'valid', value: { checkStatus: 'pending', notice: null } });
});

it('skips writes when the lock is busy or disable wins before a locked call', async () => {
  await withProxyUpdateLock(dir, { wait: 'none' }, async handle => {
    expect(await refreshProviderState(dir, {}, deps)).toBe('busy');
    await setEnabled(false);
    expect(await refreshLocked(handle, {}, deps)).toBe('disabled');
  });
  expect(await refreshProviderState(dir, {}, deps)).toBe('disabled');
  expect(readProviderState(dir).kind).toBe('absent');
  expect(deps.runDoctor).not.toHaveBeenCalled();
});

it('keeps the last sign-in evidence but reads active blocks again when the check fails', async () => {
  await refreshProviderState(dir, {}, deps);
  writeFileSync(config, '{"port":60132}');
  deps.runDoctor.mockResolvedValue({ ok: false, error: 'overflow' });
  expect(await refreshProviderState(dir, {}, deps)).toBe('pending');
  expect(readProviderState(dir)).toMatchObject({ kind: 'valid', value: { checkStatus: 'pending',
    providers: expect.arrayContaining([{ id: 'kimi', state: 'unknown', expiresAt: null, renewable: false, active: false }]) } });
});

it('starts no doctor with a live marker, and uninstall preserves the snapshot and the marker', async () => {
  const record = JSON.stringify({ v: 1, token: 'a'.repeat(32), ownerPid: process.pid, at: Date.now(), phase: 'running', childPid: process.pid });
  writeFileSync(marker, record, { mode: 0o600 });
  const realDeps = { ...deps, runDoctor: runDoctorJson };
  await refreshProviderState(dir, {}, deps);
  const snapshot = readFileSync(join(dir, PROVIDER_STATE_FILE));
  expect(await refreshProviderState(dir, {}, realDeps)).toBe('busy');
  expect(readFileSync(join(dir, PROVIDER_STATE_FILE))).toEqual(snapshot);
  await withProxyUpdateLock(dir, { wait: 'none' }, handle => {
    expect(cleanupProviderState(handle, dir, 'uninstall')).toBe('busy');
    expect(readProviderState(dir).kind).toBe('valid');
    expect(cleanupProviderState(handle, dir, 'disable')).toBe('busy');
  });
  expect(readProviderState(dir).kind).toBe('absent');
  expect(readFileSync(marker, 'utf8')).toBe(record);
});

it('reports an unknown check without replacing the snapshot or clearing the reservation', async () => {
  await refreshProviderState(dir, {}, deps);
  const snapshot = readFileSync(join(dir, PROVIDER_STATE_FILE), 'utf8');
  const record = JSON.stringify({ v: 1, token: 'a'.repeat(32), ownerPid: 987654321, at: 0, phase: 'reserved', childPid: null });
  writeFileSync(marker, record, { mode: 0o600 });

  expect(await refreshProviderState(dir, {}, { ...deps, runDoctor: runDoctorJson })).toBe('unknown');
  expect(await withProxyUpdateLock(dir, { wait: 'none' }, handle => cleanupProviderState(handle, dir, 'uninstall')))
    .toEqual({ ok: true, value: 'unknown' });
  expect(readFileSync(join(dir, PROVIDER_STATE_FILE), 'utf8')).toBe(snapshot);
  expect(readFileSync(marker, 'utf8')).toBe(record);
});

it('uninstall clears the provider records and claim folder without the artifact sweep', async () => {
  const files = [OVERRIDE_FILE, ROUTING_OWNED_FILE, PROVIDER_STATE_FILE].map(name => join(dir, name));
  const claims = join(dir, PROVIDER_NOTICE_CLAIM_DIR);
  for (const file of files) writeFileSync(file, '{}', { mode: 0o600 });
  mkdirSync(join(claims, 'abc-0123456789abcdef'), { recursive: true, mode: 0o700 });

  expect(await withProxyUpdateLock(dir, { wait: 'none' }, handle => cleanupProviderState(handle, dir, 'uninstall')))
    .toEqual({ ok: true, value: 'done' });
  for (const target of [...files, claims]) expect(existsSync(target)).toBe(false);
});

it.each(['disable', 'reset', 'uninstall'] as const)('%s removes the held-agent record and accepts its absence', async mode => {
  const hold = join(dir, 'proxy-relay-hold.json');
  writeFileSync(hold, '{}', { mode: 0o600 });
  const cleanup = () => withProxyUpdateLock(dir, { wait: 'none' }, handle => cleanupProviderState(handle, dir, mode));

  expect(await cleanup()).toEqual({ ok: true, value: 'done' });
  expect(existsSync(hold)).toBe(false);
  expect(await cleanup()).toEqual({ ok: true, value: 'done' });
});

it('reset removes provider artifact links without changing their targets', async () => {
  const targetDir = join(dir, 'user-dir');
  const override = join(dir, OVERRIDE_FILE);
  const claims = join(dir, PROVIDER_NOTICE_CLAIM_DIR);
  mkdirSync(targetDir);
  symlinkSync(config, override);
  symlinkSync(targetDir, claims);

  expect(await withProxyUpdateLock(dir, { wait: 'none' }, handle => cleanupProviderState(handle, dir, 'reset')))
    .toEqual({ ok: true, value: 'done' });
  expect(existsSync(override)).toBe(false);
  expect(existsSync(claims)).toBe(false);
  expect(readFileSync(config, 'utf8')).toBe(routing);
  expect(readdirSync(targetDir)).toEqual([]);
});

it('reset reports a removal failure but still clears the independent notice claims', async () => {
  const override = join(dir, OVERRIDE_FILE);
  const claims = join(dir, PROVIDER_NOTICE_CLAIM_DIR);
  mkdirSync(override);
  mkdirSync(claims);

  expect(await withProxyUpdateLock(dir, { wait: 'none' }, handle => cleanupProviderState(handle, dir, 'reset')))
    .toEqual({ ok: true, value: 'busy' });
  expect(existsSync(claims)).toBe(false);
  expect(readdirSync(override)).toEqual([]);
});

it('does not clear an uncertain handoff during reset', async () => {
  writeFileSync(marker, '{"v":1}', { mode: 0o600 });
  await withProxyUpdateLock(dir, { wait: 'none' }, handle => {
    expect(cleanupProviderState(handle, dir, 'reset')).toBe('busy');
  });
  expect(readFileSync(marker, 'utf8')).toBe('{"v":1}');
});

it.each(['live', 'candidate'])('leaves a %s deadline child alive and publishes pending once', async boundary => {
  let child: ReturnType<typeof spawn> | undefined;
  const launch: typeof spawn = (file, args, options) => (child = spawn(file, args, { ...options, env: { ...options?.env, HOME: dir } }));
  const rename = vi.spyOn(fs, 'rename');
  const base = '{"port":60132}';
  writeFileSync(config, base);
  try {
    const result = await refreshProviderState(dir, {}, { ...deps, runDoctor: (handle, input) => {
      if (boundary === 'candidate' && input.configPath === config) return Promise.resolve(report({ kimi: 'signed_in' }));
      return runDoctorJson(handle, input, { spawn: launch, now: vi.fn().mockReturnValueOnce(0).mockReturnValue(30_000) });
    } });
    expect(result).toBe('pending');
    expect(readFileSync(config, 'utf8')).toBe(base);
    expect(rename.mock.calls.filter(([, to]) => to === join(dir, PROVIDER_STATE_FILE))).toHaveLength(1);
    expect(readProviderState(dir)).toMatchObject({ kind: 'valid', value: { checkStatus: 'pending', notice: null } });
    expect(child?.pid).toBeGreaterThan(0);
    expect(child?.exitCode).toBeNull();
    expect(child?.killed).toBe(false);
    expect(existsSync(marker)).toBe(true);
    expect(peekProxyUpdateLock(dir)).toBe('free');
  } finally {
    rename.mockRestore();
    if (child?.pid !== undefined && child.exitCode === null) {
      const exited = new Promise<void>(resolve => child?.once('exit', () => resolve()));
      child.kill();
      await exited;
    }
  }
  expect(await withProxyUpdateLock(dir, { wait: 'none' }, handle => cleanupProviderState(handle, dir, 'uninstall')))
    .toEqual({ ok: true, value: 'done' });
  expect(existsSync(marker)).toBe(false);
});

function report(states: Record<string, DoctorSignInState>, version: string | null = '0.14.0') {
  return parseDoctorJson(Buffer.from(JSON.stringify({ schema: 1, version, providers: Object.entries(states)
    .map(([id, state]) => ({ id, state, expiresAt: null, renewable: false })) })), 0);
}

function identity(version: string | null = null, pid = 12) {
  return (port: number) => verifyRelayIdentity(port, {
    probeTcp: async () => version === null ? 'absent' : 'connected',
    httpGet: async () => ({ ok: true, value: JSON.stringify({ name: 'subswitch', version, pid, nonce: '1'.repeat(32) }) }),
  });
}

const catalog = modelCatalog([modelRow('kimi', 'kimi-model')]);
const hotDeps = { ...deps, readCatalog: () => catalog,
  get agentSourceDirs(): readonly [string] { return [join(dir, 'shipped')]; } };
const kimiFallback = { claudeModel: 'sonnet' };
const routingData = (): unknown => JSON.parse(readFileSync(config, 'utf8'));

async function agent(model = 'kimi-model', installed = 'sonnet', effort?: 'high') {
  const claudeDir = join(dir, 'alternate-config');
  const folder = join(claudeDir, 'agents', 'devflow');
  mkdirSync(folder, { recursive: true });
  const path = join(folder, 'review.md');
  mkdirSync(join(dir, 'shipped'), { recursive: true });
  writeFileSync(join(dir, 'shipped', 'review.md'), '---\nname: Review\nmodel: sonnet\n---\nReview.\n');
  const content = `---\nname: Review\nmodel: ${installed}\n---\nReview.\n`;
  writeFileSync(path, content);
  expect((await saveAgentMapping(dir, { version: 1, agents: { review: { model, effort } } })).ok).toBe(true);
  return { claudeDir, path, content };
}

function setOwned(map: Record<string, unknown>) {
  writeFileSync(join(dir, ROUTING_OWNED_FILE), JSON.stringify({ version: 1, authFallbacks: map }), { mode: 0o600 });
}

it.each([
  ['absent', null, 'signed_in', ['kimi', 'zai']],
  ['capable', PINNED_RELAY_VERSION, 'signed_in', ['kimi', 'zai']],
  ['capable with signed-out GLM', PINNED_RELAY_VERSION, 'signed_out', ['kimi']],
  ['identity only', '0.14.0', 'signed_in', []],
  ['old', '0.13.0', 'signed_in', []],
] as const)('commits one hot change for an %s listener', async (_, version, zai, adds) => {
  await agent();
  writeFileSync(join(dir, 'shipped', 'code.md'), '---\nname: Code\nmodel: haiku\n---\nCode.\n');
  await saveAgentMapping(dir, { version: 1, agents: { review: { model: 'kimi-model' }, code: { model: 'codex:example' } } });
  const base = '{"port" : 60132,"providers":{"together" : { "other":true }},"limits" : {"max": 42}}';
  writeFileSync(config, base);
  deps.runDoctor.mockResolvedValue(report({ kimi: 'signed_in', zai, codex: 'signed_in' }));
  const rename = vi.spyOn(fs, 'rename');
  try {
    await refreshProviderState(dir, {}, { ...hotDeps, verifyIdentity: identity(version) });
    expect(deps.runDoctor).toHaveBeenCalledTimes(adds.length > 0 ? 2 : 1);
    if (adds.length === 0) { expect(readFileSync(config, 'utf8')).toBe(base); return; }
    expect(rename.mock.calls.filter(([, to]) => to === config)).toHaveLength(1);
    expect(routingData()).toEqual({ port: 60132, limits: { max: 42 }, hints: hint,
      providers: { together: { other: true }, ...Object.fromEntries(adds.map(id => [id, {}])) },
      authFallbacks: { 'kimi-model': kimiFallback, 'codex:example': { claudeModel: 'haiku' } } });
    expect(readFileSync(config, 'utf8')).toContain('"together" : { "other":true }');
    expect(readFileSync(config, 'utf8')).toContain('"port" : 60132');
  } finally { rename.mockRestore(); }
});

it.each(['0.13.9', '0.14', null])('writes no hot key with doctor version %s', async version => {
  const base = '{"port":60132}';
  writeFileSync(config, base);
  await agent();
  deps.runDoctor.mockResolvedValue(report({ kimi: 'signed_in' }, version));
  expect(await refreshProviderState(dir, {}, hotDeps)).toBe('pending');
  expect(readFileSync(config, 'utf8')).toBe(base);
  expect(deps.runDoctor).toHaveBeenCalledTimes(1);
});

it('adds an empty GLM block on refresh (TP-51)', async () => {
  deps.runDoctor.mockResolvedValue(report({ zai: 'signed_in' }));

  expect(await refreshProviderState(dir, {}, hotDeps)).toBe('ok');
  expect(routingData()).toEqual({ port, providers: { kimi: {}, zai: {} }, hints: hint });
});

it('keeps the keys of an existing block when refresh adds another provider (TP-50)', async () => {
  const zai = '{ "userKey": true }';
  writeFileSync(config, `{"port":${port},"providers":{"zai":${zai}}}`);
  deps.runDoctor.mockResolvedValue(report({ zai: 'signed_out', kimi: 'signed_in' }));

  expect(await refreshProviderState(dir, {}, hotDeps)).toBe('ok');
  expect(routingData()).toEqual({ port, providers: { zai: { userKey: true }, kimi: {} }, hints: hint });
  expect(readFileSync(config, 'utf8')).toContain(`"zai":${zai}`);
});

it.each(['signed_out', 'expired', 'unknown', 'not_checked'] as const)('keeps existing blocks with %s evidence', async state => {
  const base = '{"port":60132,"providers":{"kimi":{ "userKey": true }, "zai": { "userKey": false }}}';
  writeFileSync(config, base);
  deps.runDoctor.mockResolvedValue(report({ kimi: state, zai: state }));
  await refreshProviderState(dir, {}, hotDeps);
  expect(readFileSync(config, 'utf8')).toContain('"providers":{"kimi":{ "userKey": true }, "zai": { "userKey": false }}');
});

it.each([
  ['signed_in', false, true], ['not_checked', false, false], ['not_checked', true, false],
] as const)('uses committed GLM evidence after %s (stored on: %s)', async (state, on, adds) => {
  if (on) await withProxyUpdateLock(dir, { wait: 'none' }, handle => writeOverride(handle, { zai: 'on' }));
  deps.runDoctor.mockResolvedValueOnce(report({ zai: state })).mockResolvedValueOnce(report({ zai: 'signed_in' }));
  await refreshProviderState(dir, {}, hotDeps);
  expect(readProviderState(dir)).toMatchObject({ kind: 'valid', value: { providers: expect.arrayContaining([
    expect.objectContaining({ id: 'zai', active: adds, state: adds ? 'signed_in' : state }),
  ]) } });
});

it('keeps a saved Gemini block and mode without activating Gemini', async () => {
  const base = `{ "port": ${port}, "providers": { "gemini" : {} }, "hints": ${JSON.stringify(hint)} }`;
  const modes = '{ "version": 1, "providers": { "gemini" : "on" } }\n';
  writeFileSync(config, base, { mode: 0o600 });
  writeFileSync(join(dir, OVERRIDE_FILE), modes, { mode: 0o600 });
  deps.runDoctor.mockResolvedValue(report({ gemini: 'signed_in' }));

  expect(await refreshProviderState(dir, {}, hotDeps)).toBe('ok');
  expect(deps.runDoctor).toHaveBeenCalledOnce();
  expect(readFileSync(config, 'utf8')).toBe(base);
  expect(readFileSync(join(dir, OVERRIDE_FILE), 'utf8')).toBe(modes);
  expect(readProviderState(dir)).toMatchObject({ kind: 'valid', value: { providers: expect.arrayContaining([
    expect.objectContaining({ id: 'gemini', active: false, state: 'signed_in' }),
  ]) } });
});

it('discards a block when the candidate check reports unknown sign-in', async () => {
  const base = JSON.stringify({ port, hints: hint });
  writeFileSync(config, base);
  deps.runDoctor.mockResolvedValueOnce(report({ zai: 'signed_in' })).mockResolvedValueOnce(report({ zai: 'unknown' }));
  expect(await refreshProviderState(dir, {}, hotDeps)).toBe('ok');
  expect(deps.runDoctor).toHaveBeenCalledTimes(2);
  expect(readFileSync(config, 'utf8')).toBe(base);
  expect(currentNotice()).toBeNull();
});

it('rechecks the absent relay start path before it adds a block', async () => {
  const base = JSON.stringify({ port, hints: hint });
  writeFileSync(config, base);
  const signedIn = report({ zai: 'signed_in' });
  deps.runDoctor.mockResolvedValueOnce(signedIn).mockImplementationOnce(async () => {
    await setEnabled(true, '/fixture/other-relay.js');
    return signedIn;
  });
  expect(await refreshProviderState(dir, {}, { ...hotDeps, verifyIdentity: identity() })).toBe('ok');
  expect(deps.runDoctor).toHaveBeenCalledTimes(2);
  expect(readFileSync(config, 'utf8')).toBe(base);
  expect(readProviderState(dir)).toMatchObject({ kind: 'valid', value: { checkStatus: 'ok' } });
  expect(readProviderState(dir)).not.toHaveProperty('value.relayCapable');
});

it('does not authorize absent routing from a different start path', async () => {
  await setEnabled(true, '/fixture/other-relay.js');
  const base = JSON.stringify({ port });
  writeFileSync(config, base);
  deps.runDoctor.mockResolvedValue(report({ zai: 'signed_in' }));
  expect(await refreshProviderState(dir, {}, { ...hotDeps, verifyIdentity: identity() })).toBe('ok');
  expect(deps.runDoctor).toHaveBeenCalledTimes(1);
  expect(readFileSync(config, 'utf8')).toBe(base);
  expect(readProviderState(dir)).not.toHaveProperty('value.relayCapable');
});

it('publishes evidence but does not write or promote with an identity-only listener', async () => {
  const opts = await agent();
  deps.runDoctor.mockResolvedValue(report({ kimi: 'signed_in', zai: 'signed_in' }));
  const verifyIdentity = async () => ({ ok: true, value: { version: '0.14.0', relayClass: 'identity', pid: 1, nonce: 'a'.repeat(32) } } as const);
  expect(await refreshProviderState(dir, opts, { ...hotDeps, verifyIdentity })).toBe('ok');
  expect(readFileSync(config, 'utf8')).toBe(routing);
  expect(readFileSync(opts.path, 'utf8')).toBe(opts.content);
  expect(readProviderState(dir)).toMatchObject({ kind: 'valid', value: { providers: expect.arrayContaining([
    expect.objectContaining({ id: 'kimi', state: 'signed_in', active: true }),
  ]) } });
  expect(readProviderState(dir)).not.toHaveProperty('value.relayCapable');
});

it('keeps an existing Kimi block without a hot change or promotion on a 0.14 listener', async () => {
  const base = '{"port":60132,"providers":{"kimi":{ "userKey": true }}}';
  writeFileSync(config, base);
  const opts = await agent('kimi:example');
  const onRestartRequired = vi.fn();
  deps.runDoctor.mockResolvedValue(report({ kimi: 'signed_in' }));
  writeFileSync(join(dir, PROVIDER_STATE_FILE), JSON.stringify({ schema: 1, relayCapable: true,
    resultAt: Date.now(), checkStatus: 'ok', pendingSince: null,
    providers: [{ id: 'kimi', state: 'signed_in', active: true, expiresAt: null, renewable: false }],
  }), { mode: 0o600 });

  expect(await refreshProviderState(dir, { ...opts, onRestartRequired }, { ...hotDeps, verifyIdentity: identity('0.14.0') })).toBe('ok');

  expect(onRestartRequired).toHaveBeenCalledOnce();
  expect(readFileSync(config, 'utf8')).toBe(base);
  expect(readFileSync(opts.path, 'utf8')).toBe(opts.content);
  expect(readProviderState(dir)).not.toHaveProperty('value.relayCapable');
});

it('does not add a signed-in provider in stored off during enable', async () => {
  const base = JSON.stringify({ port, hints: hint });
  writeFileSync(config, base);
  const live = report({ zai: 'signed_in', kimi: 'signed_in' });
  if (!live.ok) throw new Error('Invalid enable fixture');
  deps.runDoctor.mockResolvedValue(live);

  const result = await withProxyUpdateLock(dir, { wait: 'none' }, async handle => {
    expect((await writeOverride(handle, { zai: 'off' })).ok).toBe(true);
    return refreshLocked(handle, { context: 'explicit', doctorBase: readRoutingBase(dir), doctorResult: live.value }, hotDeps);
  });

  expect(result).toEqual({ ok: true, value: 'ok' });
  expect(routingData()).toEqual({ port, hints: hint, providers: { kimi: {} } });
});

it('does not add a provider after a stored off wins the lock', async () => {
  writeFileSync(config, JSON.stringify({ port: 60132, hints: hint }));
  await withProxyUpdateLock(dir, { wait: 'none' }, async handle => {
    expect(await refreshProviderState(dir, {}, hotDeps)).toBe('busy');
    expect((await writeOverride(handle, { kimi: 'off' })).ok).toBe(true);
  });
  deps.runDoctor.mockResolvedValue(report({ kimi: 'signed_in' }));
  await refreshProviderState(dir, {}, hotDeps);
  expect(routingData()).toEqual({ port: 60132, hints: hint });
});

it('uses the live config for one real doctor and the sibling file for a real candidate doctor', async () => {
  const base = JSON.stringify({ port: 60132, mode: 'refresh-reject' });
  writeFileSync(config, base);
  const opts = await agent();
  const launch: typeof spawn = (file, args, options) => spawn(file, args, { ...options, env: { ...options?.env, HOME: dir } });
  const runDoctor = vi.fn<typeof runDoctorJson>((handle, input) => runDoctorJson(handle, input, { spawn: launch }));
  expect(await refreshProviderState(dir, opts, { ...hotDeps, runDoctor })).toBe('ok');
  expect(runDoctor.mock.calls.map(([, input]) => input.configPath)).toEqual([config, expect.stringMatching(/proxy-routing\.json\.candidate-/)]);
  expect(runDoctor.mock.calls.every(([, input]) => input.devflowDir === dir)).toBe(true);
  expect(readdirSync(dir).filter(name => name.includes('.candidate-'))).toEqual([]);
  expect(readFileSync(config, 'utf8')).toBe(base);
  expect(readFileSync(opts.path, 'utf8')).toBe(opts.content);
  expect(readProviderState(dir)).toMatchObject({ kind: 'valid', value: { notice: null } });
  expect(deps.log).toHaveBeenCalledTimes(1);
});

it.each(['foreign', 'unreadable', 'old'] as const)('blocks hint-only and fallback-only writes for a %s listener', async listener => {
  await agent();
  const verifyIdentity = listener === 'old' ? identity('0.13.0') : async () => ({ ok: false, error: listener } as const);
  for (const base of [routing, '{"port":60132}']) {
    writeFileSync(config, base);
    await refreshProviderState(dir, {}, { ...hotDeps, verifyIdentity });
    expect(readFileSync(config, 'utf8')).toBe(base);
  }
  expect(deps.runDoctor).toHaveBeenCalledTimes(2);
});

it.each([[null, PINNED_RELAY_VERSION], [PINNED_RELAY_VERSION, '0.14.0']] as const)('rechecks listener class from %s to %s before commit', async (start, end) => {
  const verifyIdentity = vi.fn<typeof verifyRelayIdentity>(identity(start)).mockImplementationOnce(identity(start)).mockImplementationOnce(identity(end));
  writeFileSync(config, '{"port":60132}');
  deps.runDoctor.mockResolvedValue(report({ zai: 'signed_in' }));
  await refreshProviderState(dir, {}, { ...hotDeps, verifyIdentity });
  expect(routingData()).toEqual({ port: 60132 });
  expect(verifyIdentity).toHaveBeenCalledTimes(2);
});

const kimiCodeBefore = '---\nname: Code\nmodel: sonnet\neffort: low\n---\nCode.\n';
it.each([
  { listener: 'same', recheckPid: 12, expected: '---\nname: Code\nmodel: neon\nprovider: kimi\neffort: high\n---\nCode.\n' },
  { listener: 'replaced at the same version', recheckPid: 13, expected: kimiCodeBefore },
])('uses the exact Kimi catalog only for the same listener ($listener)', async ({ recheckPid, expected }) => {
  const claudeDir = join(dir, 'alternate-config');
  const shipped = join(dir, 'shipped');
  const installed = join(claudeDir, 'agents', 'devflow');
  const path = join(installed, 'code.md');
  mkdirSync(shipped);
  mkdirSync(installed, { recursive: true });
  writeFileSync(join(shipped, 'code.md'), kimiCodeBefore);
  writeFileSync(path, kimiCodeBefore);
  expect((await saveAgentMapping(dir, { version: 1, agents: { code: { model: 'neon', provider: 'kimi', effort: 'high' } } })).ok).toBe(true);
  writeFileSync(config, JSON.stringify({ port, providers: { kimi: {} }, hints: hint }));
  deps.runDoctor.mockResolvedValue(report({ kimi: 'signed_in' }, PINNED_RELAY_VERSION));
  const exact = { ...modelCatalog([modelRow('kimi', 'neon')]), subswitchVersion: PINNED_RELAY_VERSION };
  const newer = { ...modelCatalog([modelRow('kimi', 'other-model')]), subswitchVersion: '0.20.0' };
  const readCatalog = (_cacheDir: string, version?: string) => version === PINNED_RELAY_VERSION ? exact : newer;
  const verifyIdentity = vi.fn(identity(PINNED_RELAY_VERSION, recheckPid)).mockImplementationOnce(identity(PINNED_RELAY_VERSION));

  expect(await withProxyUpdateLock(dir, { wait: 'none' }, handle =>
    refreshLocked(handle, { claudeDir }, { ...hotDeps, readCatalog, verifyIdentity }))).toEqual({ ok: true, value: 'ok' });

  expect(readFileSync(path)).toEqual(Buffer.from(expected));
});

it.each(['rename fails', 'live edit', 'unreadable live edit'] as const)('does not use candidate effects when the %s', async scenario => {
  const opts = await agent('zai:example');
  const rename = fs.rename;
  const io = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (scenario === 'rename fails' && to === config) throw new Error('inert fixture');
    return rename(from, to);
  });
  await refreshProviderState(dir, {}, hotDeps);
  const base = '{"port":60132}';
  const edit = '{"port":60132,"providers":{"zai":{"user":true}}}';
  writeFileSync(config, base);
  deps.runDoctor.mockResolvedValueOnce(report({ zai: 'signed_in' })).mockImplementationOnce(async () => {
    if (scenario !== 'rename fails') writeFileSync(config, scenario === 'live edit' ? edit : '[');
    return report({ zai: 'signed_in' });
  });
  try {
    await refreshProviderState(dir, opts, hotDeps);
    expect(readFileSync(config, 'utf8')).toBe(scenario === 'rename fails' ? base : scenario === 'live edit' ? edit : '[');
    expect(readFileSync(opts.path, 'utf8')).toBe(opts.content);
    expect(readProviderState(dir)).toMatchObject({ kind: 'valid', value: { notice: null,
      checkStatus: scenario === 'rename fails' ? 'ok' : 'pending',
      providers: expect.arrayContaining([expect.objectContaining({ id: 'zai', active: scenario === 'live edit' })]),
    } });
  } finally { io.mockRestore(); }
});

it('keeps a hand-edited fallback and releases its old owned value', async () => {
  await agent();
  setOwned({ 'kimi-model': kimiFallback });
  const base = JSON.stringify({ port: 60132, providers: { kimi: {} }, hints: hint, authFallbacks: { 'kimi-model': { claudeModel: 'haiku' } } });
  writeFileSync(config, base);
  await refreshProviderState(dir, {}, hotDeps);
  expect(readFileSync(config, 'utf8')).toBe(base);
  expect(readOwned(dir)).toEqual({ kind: 'valid', map: {} });
});

it.each(['composer', 'grok', 'cursor:composer', 'cursor:grok-4.5'])(
  'releases an owned fallback of the removed Cursor route: %s', async key => {
    await agent('sonnet');
    const user = { 'user-model': { claudeModel: 'opus' }, 'cursor:mine': { claudeModel: 'haiku' } };
    setOwned({ [key]: kimiFallback });
    writeFileSync(config, JSON.stringify({ port: 60132, providers: { kimi: {} }, hints: hint, authFallbacks: { [key]: kimiFallback, ...user } }));
    expect(await refreshProviderState(dir, {}, { ...hotDeps, readCatalog: () => ({ known: false }) })).toBe('ok');
    expect(routingData()).toEqual({ port: 60132, providers: { kimi: {} }, hints: hint, authFallbacks: user });
    expect(readOwned(dir)).toEqual({ kind: 'valid', map: {} });
  });

it.each([['an unowned value', {}], ['an edited value', { composer: { claudeModel: 'opus' } }]])(
  'keeps a Cursor fallback of the user with %s', async (_name, owned) => {
    await agent('sonnet');
    setOwned(owned);
    const base = JSON.stringify({ port: 60132, providers: { kimi: {} }, hints: hint, authFallbacks: { composer: kimiFallback } });
    writeFileSync(config, base);
    await refreshProviderState(dir, {}, hotDeps);
    expect(readFileSync(config, 'utf8')).toBe(base);
  });

it('releases ownership before checks and never claims a proposed value after a rejected rename', async () => {
  await agent();
  setOwned({ 'kimi-model': { claudeModel: 'opus' } });
  writeFileSync(config, JSON.stringify({ port: 60132, providers: { kimi: {} }, hints: hint, authFallbacks: { 'kimi-model': { claudeModel: 'opus' } } }));
  deps.runDoctor.mockResolvedValueOnce(evidence).mockImplementationOnce(async () => {
    expect(readOwned(dir)).toEqual({ kind: 'valid', map: {} });
    writeFileSync(config, JSON.stringify({ port: 60132, providers: { kimi: {} }, hints: hint, authFallbacks: { 'kimi-model': kimiFallback } }));
    return evidence;
  });
  await refreshProviderState(dir, {}, hotDeps);
  await refreshProviderState(dir, {}, hotDeps);
  expect(readOwned(dir)).toEqual({ kind: 'valid', map: {} });
  expect(routingData()).toMatchObject({ authFallbacks: { 'kimi-model': kimiFallback } });
});

it('restores ownership when the candidate check fails and the live fallback stays the same', async () => {
  const owned = { 'kimi-model': kimiFallback };
  const base = JSON.stringify({ port: 60132, providers: { kimi: {} }, hints: hint, authFallbacks: owned });
  writeFileSync(config, base);
  setOwned(owned);
  expect(await saveAgentMapping(dir, { version: 1, agents: {} })).toMatchObject({ ok: true });
  let duringCheck: ReturnType<typeof readOwned> | undefined;
  deps.runDoctor.mockResolvedValueOnce(evidence).mockImplementationOnce(async () => {
    duringCheck = readOwned(dir);
    return { ok: false, error: 'invalid-json' };
  });

  await refreshProviderState(dir, {}, hotDeps);

  expect(duringCheck).toEqual({ kind: 'valid', map: {} });
  expect(readFileSync(config, 'utf8')).toBe(base);
  expect(readOwned(dir)).toEqual({ kind: 'valid', map: owned });
});

it.each([1, 64])('keeps %i user values with an invalid ownership record', async count => {
  await agent();
  const authFallbacks = Object.fromEntries(Array.from({ length: count }, (_, index) => [`user-model-${index}`, { claudeModel: 'opus' }]));
  writeFileSync(join(dir, ROUTING_OWNED_FILE), 'invalid', { mode: 0o600 });
  writeFileSync(config, JSON.stringify({ port: 60132, hints: hint, providers: { kimi: {} }, authFallbacks }));
  await refreshProviderState(dir, {}, hotDeps);
  if (count < 64) expect(readOwned(dir)).toEqual({ kind: 'valid', map: { 'kimi-model': kimiFallback } });
  else expect(deps.log).toHaveBeenCalledExactlyOnceWith(dir, expect.stringContaining('1 fallback'));
  expect(routingData()).toMatchObject({ authFallbacks: count < 64 ? { ...authFallbacks, 'kimi-model': kimiFallback } : authFallbacks });
});

it.each(['[', 'malformed', Buffer.from([0xff])])('leaves invalid routing input %s byte identical and logs once', async base => {
  writeFileSync(config, base);
  expect(await refreshProviderState(dir, {}, hotDeps)).toBe('pending');
  expect(readFileSync(config)).toEqual(Buffer.from(base));
  expect(deps.log).toHaveBeenCalledTimes(1);
});

it('clears an earlier turn-on notice when an off check is pending', async () => {
  writeFileSync(config, '{"port":60132}');
  deps.runDoctor.mockResolvedValue(report({ kimi: 'signed_in' }));
  await refreshProviderState(dir, {}, hotDeps);
  expect(currentNotice()?.items).toContainEqual({ kind: 'turned-on', provider: 'kimi', agents: 0 });
  deps.runDoctor.mockResolvedValue({ ok: false, error: 'busy' });
  await withProxyUpdateLock(dir, { wait: 'none' }, async handle => {
    await writeOverride(handle, { kimi: 'off' });
    await refreshLocked(handle, { explicitOff: 'kimi' }, hotDeps);
  });
  expect(currentNotice()).toBeNull();
});

it('does not promote a saved choice with an unreadable override', async () => {
  const opts = await agent();
  writeFileSync(join(dir, 'proxy-providers.json'), '{', { mode: 0o600 });
  deps.runDoctor.mockResolvedValue(report({ kimi: 'signed_in', zai: 'signed_in' }));
  await refreshProviderState(dir, opts, hotDeps);
  expect(readFileSync(config, 'utf8')).toBe(routing);
  expect(readFileSync(opts.path, 'utf8')).toBe(opts.content);
});

it('logs one line that names the saved settings file when it cannot read the saved offs', async () => {
  const file = join(dir, OVERRIDE_FILE);
  writeFileSync(file, '{', { mode: 0o600 });
  expect(await refreshProviderState(dir, {}, deps)).toBe('ok');
  expect(deps.log.mock.calls.filter(call => String(call.at(1)).includes(OVERRIDE_FILE))).toEqual([[dir,
    `[provider refresh] Cannot read the saved provider settings in ${file} (invalid). Devflow did not write the saved offs.`]]);
});

it.each([['a saved off', '{"version":1,"providers":{"devin":"off"}}'], ['no saved mode', undefined]])(
  'creates no routing config with %s when the file is absent', async (_name, saved) => {
    rmSync(config);
    if (saved !== undefined) writeFileSync(join(dir, OVERRIDE_FILE), saved, { mode: 0o600 });
    expect(await refreshProviderState(dir, {}, deps)).toBe('pending');
    expect(existsSync(config)).toBe(false);
  });

function currentNotice() {
  const state = readProviderState(dir);
  return state.kind === 'valid' ? state.value.notice : undefined;
}

it.each(['signed_out', 'expired', 'unknown', 'not_checked'] as const)('keeps the installed model and publishes no notice after %s', async state => {
  const opts = await agent('kimi-model', 'kimi-model');
  const mapping = readFileSync(join(dir, 'agent-models.json'));
  deps.runDoctor.mockResolvedValue(report({ kimi: state }));
  await refreshProviderState(dir, opts, hotDeps);
  expect(currentNotice()).toBeNull();
  expect(readFileSync(opts.path, 'utf8')).toBe(opts.content);
  expect(readFileSync(join(dir, 'agent-models.json'))).toEqual(mapping);
});

it.each(['stale', 'malformed'] as const)('keeps a promoted line and emits no fell-back notice after %s evidence', async evidence => {
  const opts = await agent();
  deps.runDoctor.mockResolvedValue(report({ kimi: 'signed_in' }));
  expect(await refreshProviderState(dir, opts, hotDeps)).toBe('ok');
  const installed = readFileSync(opts.path);
  expect(installed.toString()).toContain('model: kimi-model\n');

  const stateFile = join(dir, PROVIDER_STATE_FILE);
  if (evidence === 'malformed') writeFileSync(stateFile, '{');
  const clock = vi.spyOn(Date, 'now');
  if (evidence === 'stale') clock.mockReturnValue(Date.now() + PROVIDER_STATE_MAX_AGE_MS + 1);
  deps.runDoctor.mockResolvedValue({ ok: false, error: 'invalid-json' });
  try {
    expect(await refreshProviderState(dir, opts, hotDeps)).toBe('pending');
    expect(readFileSync(opts.path)).toEqual(installed);
    expect(currentNotice()?.items ?? []).not.toContainEqual(expect.objectContaining({ kind: 'fell-back' }));
  } finally { clock.mockRestore(); }
});

it('keeps the same occurrence when a later pass reports the same effects', async () => {
  const opts = await agent();
  deps.runDoctor.mockResolvedValue(report({ kimi: 'signed_in' }));
  await refreshProviderState(dir, opts, hotDeps);
  const first = currentNotice();
  expect(first?.occurrence).toMatch(/^[0-9a-z]+-[0-9a-f]{16}$/u);
  writeFileSync(opts.path, opts.content);
  await refreshProviderState(dir, opts, hotDeps);
  expect(currentNotice()).toEqual(first);
});

it('does not signal a listener during a refresh', async () => {
  const signal = vi.spyOn(process, 'kill');
  try {
    await refreshProviderState(dir, {}, { ...hotDeps, verifyIdentity: identity('0.13.0') });
    expect(signal).not.toHaveBeenCalled();
  } finally { signal.mockRestore(); }
});

it.each(['effort only', 'agent link', 'failed write'] as const)('does not report write-back for %s', async scenario => {
  const opts = await agent('kimi-model', scenario === 'effort only' ? 'kimi-model' : 'sonnet', 'high');
  if (scenario === 'agent link') {
    const target = join(dir, 'target.md');
    writeFileSync(target, opts.content);
    rmSync(opts.path);
    symlinkSync(target, opts.path);
  }
  const rename = fs.rename;
  const io = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (scenario === 'failed write' && to === opts.path) throw Object.assign(new Error('inert fixture'), { code: constants.EACCES });
    return rename(from, to);
  });
  deps.runDoctor.mockResolvedValue(report({ kimi: 'signed_in' }));
  try {
    await refreshProviderState(dir, opts, hotDeps);
    expect(currentNotice()).toBe(null);
    if (scenario === 'effort only') expect(readFileSync(opts.path, 'utf8')).toContain('effort: high');
    else expect(readFileSync(opts.path, 'utf8')).toBe(opts.content);
  } finally { io.mockRestore(); }
});

const namedPrimary = 'claude-sonnet-4-6';
const claudeCatalog: ClaudeModelsCatalog = { known: true, source: 'cache', ids: new Set([namedPrimary]),
  aliasToId: new Map([['sonnet', namedPrimary]]) };
const namedMapping = { review: { fallback: ['kimi-model'] } };
const { rules: namedRules, agentSources: namedSources } = deriveFallbackRules({
  mapping: namedMapping, agentNames: ['review'], shippedDefaults: { review: { model: 'sonnet' } },
  externalCatalog: catalog, claudeCatalog, proposedBlocks: new Set(['kimi']), authorized: new Set(['codex', 'kimi']), providerModes: { kimi: 'auto' }, installedSources: new Set(),
});
const namedSource = namedSources.get('review') ?? '';
const namedRule = namedRules[namedSource];
const userRules = { 'user-first': { target: 'together:sample', metered: true }, opus: { target: 'kimi:kimi-model' } };
const liveRow = { source: namedSource, kind: 'primary', enabled: true, claudeModel: namedPrimary, fallbacks: 1 };

async function namedAgent(installed?: string) {
  const fixture = await agent('sonnet', installed);
  expect((await saveAgentMapping(dir, { version: 1, agents: namedMapping })).ok).toBe(true);
  return fixture;
}

function namedHarness(health: (read: number) => unknown = () => ({})) {
  let now = 0;
  const httpGet = vi.fn(async (): Promise<{ ok: true; value: string }> => {
    const body = health(httpGet.mock.calls.length);
    return { ok: true, value: typeof body === 'string' ? body : JSON.stringify({ name: 'subswitch', version: PINNED_RELAY_VERSION,
      nonce: '1'.repeat(32), pid: 12, ...(typeof body === 'object' ? body : {}) }) };
  });
  return { ...hotDeps, httpGet, readClaudeCatalog: vi.fn(() => claudeCatalog),
    discoverClaudeCatalog: vi.fn(async () => claudeCatalog), discoverCatalog: vi.fn(async () => catalog),
    healthClock: { now: () => now, sleep: async (ms: number) => { now += ms; } },
    verifyIdentity: (port: number, budget?: number) => verifyRelayIdentity(port, {
      probeTcp: async () => 'connected', httpGet,
    }, budget),
  };
}

it.each([{}, { model: 'sonnet' }])('saves, counts and promotes a Kimi fallback with primary %j', async primary => {
  const { claudeDir, path } = await agent('sonnet');
  const mapping = { review: { ...primary, fallback: ['kimi-model'] } };
  expect(await saveAgentMapping(dir, { version: 1, agents: mapping })).toEqual({ ok: true, value: undefined });
  expect(JSON.parse(readFileSync(join(dir, 'agent-models.json'), 'utf8')).agents).toEqual(mapping);
  expect(countFallbackRuleSlots({ mapping, agentNames: ['review'], shippedDefaults: { review: { model: 'sonnet' } },
    claudeCatalog, externalCatalog: catalog, existingRedirects: userRules, installedSources: new Set() })).toBe(3);
  writeFileSync(config, JSON.stringify({ port: 60132, modelRedirects: userRules }));
  const harness = namedHarness(read => read < 4 ? {} : { modelRedirects: [liveRow] });
  let candidate: unknown;
  deps.runDoctor.mockResolvedValueOnce(report({ kimi: 'signed_in' })).mockImplementationOnce(async (_, input) => {
    candidate = JSON.parse(readFileSync(input.configPath, 'utf8'));
    return report({ kimi: 'signed_in' });
  });
  expect(await refreshProviderState(dir, { claudeDir }, harness)).toBe('ok');
  expect(candidate).toMatchObject({ providers: { kimi: {} }, modelRedirects: { ...userRules, ...namedRules } });
  expect(routingData()).toEqual(candidate);
  expect(Object.keys(JSON.parse(readFileSync(config, 'utf8')).modelRedirects)).toEqual([...Object.keys(userRules), namedSource]);
  expect(deps.runDoctor).toHaveBeenCalledTimes(2);
  expect(harness.httpGet).toHaveBeenCalledTimes(4);
  expect(readFileSync(path, 'utf8')).toContain(`model: ${namedSource}\n`);
});

it('does not promote a named route if sign-in expires during the health check', async () => {
  const { claudeDir, path, content } = await namedAgent();
  const expires = Date.now() + 30_000;
  const now = vi.spyOn(Date, 'now');
  const harness = namedHarness(read => {
    if (read === 3) now.mockReturnValue(expires);
    return { modelRedirects: [liveRow] };
  });
  deps.runDoctor.mockResolvedValue(parseDoctorJson(Buffer.from(JSON.stringify({ schema: 1, version: '0.14.0', providers: [
    { id: 'kimi', state: 'signed_in', expiresAt: new Date(expires).toISOString(), renewable: false },
  ] })), 0));
  try {
    expect(await refreshProviderState(dir, { claudeDir }, harness)).toBe('ok');
    expect(routingData()).toHaveProperty('modelRedirects', namedRules);
    expect(harness.httpGet).toHaveBeenCalledTimes(3);
    expect(readFileSync(path, 'utf8')).toBe(content);
    expect(readProviderState(dir)).toMatchObject({ kind: 'valid', value: { providers: expect.arrayContaining([
      expect.objectContaining({ id: 'kimi', state: 'expired' }),
    ]) } });
  } finally { now.mockRestore(); }
});

it('names only the authorized provider when two blocks are added', async () => {
  const { claudeDir } = await namedAgent();
  writeFileSync(config, JSON.stringify({ port, hints: hint }));
  const expires = Date.now() + 30_000;
  deps.runDoctor.mockResolvedValue(parseDoctorJson(Buffer.from(JSON.stringify({ schema: 1, version: '0.14.0', providers: [
    { id: 'kimi', state: 'signed_in', expiresAt: null, renewable: false },
    { id: 'zai', state: 'signed_in', expiresAt: new Date(expires).toISOString(), renewable: false },
  ] })), 0));
  const now = vi.spyOn(Date, 'now');
  const harness = namedHarness(read => {
    if (read === 3) now.mockReturnValue(expires);
    return { modelRedirects: [liveRow] };
  });

  try {
    expect(await refreshProviderState(dir, { claudeDir }, harness)).toBe('ok');
  } finally { now.mockRestore(); }

  expect(routingData()).toHaveProperty('providers', { kimi: {}, zai: {} });
  expect(readProviderState(dir, expires)).toMatchObject({ kind: 'valid', value: { providers: expect.arrayContaining([
    expect.objectContaining({ id: 'zai', state: 'expired', active: true }),
  ]), notice: { items: [{ kind: 'turned-on', provider: 'kimi', agents: 0 }] } } });
});

it('keeps an enabled rule and its installed use after sign-out', async () => {
  const { claudeDir, path, content } = await namedAgent(namedSource);
  const base = JSON.stringify({ port, hints: hint, providers: { kimi: {} }, modelRedirects: namedRules });
  writeFileSync(config, base);
  deps.runDoctor.mockResolvedValue(report({ kimi: 'signed_out' }));
  expect(await refreshProviderState(dir, { claudeDir }, namedHarness())).toBe('ok');
  expect(readFileSync(config, 'utf8')).toBe(base);
  expect(readFileSync(path, 'utf8')).toBe(content);
});

it.each([
  ['Run `devflow proxy --provider {id} --on`.', true],
  ['Devflow enables this provider after a check confirms sign-in.', true],
  ['Devflow adds a provider only if it supports it and a check confirms sign-in.', true],
  ['Ask your administrator.', false],
] as const)('refreshes a Devflow hint but keeps a user hint: %s', async (previous, replace) => {
  const base = JSON.stringify({ port, hints: { notEnabled: previous } });
  writeFileSync(config, base);
  expect(await refreshProviderState(dir, {}, hotDeps)).toBe('ok');
  if (replace) {
    expect(routingData()).toHaveProperty('hints.notEnabled', 'Devflow adds a provider only if it supports it and a check passes.');
  } else expect(readFileSync(config, 'utf8')).toBe(base);
});

it.each([false, true])('rebuilds at most once when target authority changes twice: %s', async twice => {
  const { claudeDir, path, content } = await namedAgent();
  writeFileSync(config, JSON.stringify({ port, providers: { kimi: {} } }));
  deps.runDoctor.mockResolvedValueOnce(report({ kimi: 'signed_in' })).mockResolvedValueOnce(report({ kimi: 'unknown' }))
    .mockResolvedValue(report({ kimi: twice ? 'signed_in' : 'unknown' }));
  expect(await refreshProviderState(dir, { claudeDir }, namedHarness())).toBe('ok');
  expect(deps.runDoctor).toHaveBeenCalledTimes(twice ? 4 : 3);
  expect(routingData()).not.toHaveProperty('modelRedirects');
  expect(routingData()).toHaveProperty('hints.notEnabled', HINT_NOT_ENABLED);
  expect(readFileSync(path, 'utf8')).toBe(content);
  expect(readProviderState(dir)).toMatchObject({ kind: 'valid', value: { providers: expect.arrayContaining([
    expect.objectContaining({ id: 'kimi', state: twice ? 'signed_in' : 'unknown' }),
  ]) } });
});

it.each(['fresh', 'stale', 'wrong version', 'unavailable', 'old listener', 'changed listener', 'proved'] as const)(
  'uses only proof of the live relay version for explicit Codex off: %s', async scenario => {
    const model = 'gpt-fixture';
    const { claudeDir, path } = await agent(model, model);
    const installed = `---\nname: Review\nmodel: ${model}\nprovider: codex\n---\nReview.\n`;
    const mapping = { version: 1 as const, agents: { review: { model, provider: 'codex' as const } } };
    writeFileSync(path, installed);
    expect((await saveAgentMapping(dir, mapping)).ok).toBe(true);
    const current = modelCatalog([modelRow('codex', model)]);
    const old = { ...current, subswitchVersion: '0.14.0' };
    const version = scenario === 'old listener' ? '0.13.0' : PINNED_RELAY_VERSION;
    const verifyIdentity = vi.fn(identity(version));
    const discoverCatalog = vi.fn<typeof discoverExternalModels>();
    discoverCatalog.mockImplementation(async (_cache, _log, settings) => {
      expect(settings?.requiredVersion).toBe(version);
      expect(await settings?.resolveProxyBin?.()).toMatchObject({ value: { version: PINNED_RELAY_VERSION } });
      if (scenario === 'unavailable' || scenario === 'old listener') return { known: false };
      if (scenario === 'wrong version') return old;
      if (scenario === 'changed listener') verifyIdentity.mockImplementation(identity(version, 13));
      return { ...current, source: scenario === 'stale' ? 'stale-cache' : 'live' };
    });
    const onEffects = vi.fn();
    await withProxyUpdateLock(dir, { wait: 'none' }, async handle => {
      expect((await writeOverride(handle, { codex: 'off' })).ok).toBe(true);
      return refreshLocked(handle, { claudeDir, explicitOff: 'codex', onEffects }, {
        ...hotDeps, verifyIdentity, discoverCatalog,
        readCatalog: (_, required) => scenario === 'proved' ? current : required === undefined ? old : { known: false },
      });
    });
    const resets = scenario === 'fresh' || scenario === 'stale' || scenario === 'proved';
    expect(discoverCatalog).toHaveBeenCalledTimes(scenario === 'proved' ? 0 : 1);
    const agentBytes = readFileSync(path, 'utf8');
    if (resets) {
      expect(agentBytes).toContain('model: sonnet\n');
      expect(agentBytes).not.toContain('provider:');
    } else expect(agentBytes).toBe(installed);
    expect(onEffects).toHaveBeenLastCalledWith(expect.objectContaining({ unprovedAgents: resets ? [] : [{ name: 'review', hasDefault: true }] }));
    expect(JSON.parse(readFileSync(join(dir, 'agent-models.json'), 'utf8'))).toEqual(mapping);
  },
);

it.each(['old list', 'list of another relay', 'no list', 'other owner', 'proved'] as const)(
  'asks the relay once for its list when a saved choice has no proof: %s', async scenario => {
    const { claudeDir, path, content } = await agent();
    expect((await saveAgentMapping(dir, { version: 1, agents: { review: { model: 'sol', provider: 'codex' } } })).ok).toBe(true);
    deps.runDoctor.mockResolvedValue(report({ codex: 'signed_in' }));
    const current = modelCatalog([modelRow(scenario === 'other owner' ? 'kimi' : 'codex', 'sol')]);
    const earlier = { ...current, subswitchVersion: '0.14.0' };
    const cached = { 'old list': { ...current, source: 'stale-cache' as const }, proved: current,
      'list of another relay': earlier, 'no list': earlier, 'other owner': earlier }[scenario];
    const discoverCatalog = vi.fn<typeof discoverExternalModels>(async () =>
      scenario === 'no list' ? { known: false } : { ...current, source: 'live' });
    await refreshProviderState(dir, { claudeDir }, { ...hotDeps, discoverCatalog, verifyIdentity: identity(PINNED_RELAY_VERSION),
      readCatalog: (_, version) => version === undefined || version === cached.subswitchVersion ? cached : { known: false } });
    expect(discoverCatalog).toHaveBeenCalledTimes(scenario === 'proved' || scenario === 'old list' ? 0 : 1);
    const applied = scenario !== 'no list' && scenario !== 'other owner';
    expect(readFileSync(path, 'utf8')).toBe(applied ? content.replace('model: sonnet', 'model: sol\nprovider: codex') : content);
  },
);

it.each(['known', 'gone'] as const)('applies a saved choice while no relay runs, with the list of the installed relay: %s name', async scenario => {
  const { claudeDir, path, content } = await agent('sol', 'sol\nprovider: codex');
  const shipped = content.replace('model: sol\nprovider: codex', 'model: sonnet');
  if (scenario === 'known') writeFileSync(path, shipped);
  expect((await saveAgentMapping(dir, { version: 1, agents: { review: { model: 'sol', provider: 'codex' } } })).ok).toBe(true);
  deps.runDoctor.mockResolvedValue(report({ codex: 'signed_in' }));
  const discoverCatalog = vi.fn<typeof discoverExternalModels>(async () =>
    ({ ...modelCatalog([modelRow('codex', scenario === 'known' ? 'sol' : 'terra')]), source: 'live' }));
  await refreshProviderState(dir, { claudeDir }, { ...hotDeps, discoverCatalog, verifyIdentity: identity(), readCatalog: () => ({ known: false }) });
  expect(discoverCatalog).toHaveBeenCalledOnce();
  expect(readFileSync(path, 'utf8')).toBe(scenario === 'known' ? content : shipped);
});

it('does not add a rule or promote another provider when authority changes during explicit off', async () => {
  const { claudeDir, path, content } = await namedAgent();
  const codePath = join(claudeDir, 'agents', 'devflow', 'code.md');
  const code = '---\nname: Code\nmodel: sonnet\n---\n';
  writeFileSync(join(dir, 'shipped', 'code.md'), code);
  writeFileSync(codePath, code.replace('sonnet', 'gpt-fixture'));
  expect((await saveAgentMapping(dir, { version: 1, agents: { ...namedMapping, code: { model: 'gpt-fixture' } } })).ok).toBe(true);
  const base = JSON.stringify({ port, providers: { kimi: {} }, hints: hint });
  writeFileSync(config, base);
  const signedIn = report({ kimi: 'signed_in' });
  const canRoute = vi.fn(identity(PINNED_RELAY_VERSION));
  const readCatalog = (): ExternalModelCatalog => modelCatalog([modelRow('kimi', 'kimi-model'), modelRow('codex', 'gpt-fixture')]);
  deps.runDoctor.mockImplementationOnce(async () => {
    canRoute.mockImplementation(identity('0.14.0'));
    return signedIn;
  });

  const result = await withProxyUpdateLock(dir, { wait: 'none' }, async handle => {
    expect((await writeOverride(handle, { codex: 'off' })).ok).toBe(true);
    return refreshLocked(handle, { claudeDir, explicitOff: 'codex' }, { ...namedHarness(), readCatalog, verifyIdentity: canRoute });
  });

  expect(result).toEqual({ ok: true, value: 'ok' });
  expect(readFileSync(config, 'utf8')).toBe(base);
  expect(readFileSync(path, 'utf8')).toBe(content);
  expect(readFileSync(join(claudeDir, 'agents', 'devflow', 'code.md'), 'utf8')).toContain('model: sonnet\n');
  expect(readProviderState(dir)).not.toHaveProperty('value.relayCapable');
});

it('also discards a lost block on the retry without rules', async () => {
  const { claudeDir } = await namedAgent();
  const base = JSON.stringify({ port, hints: hint });
  writeFileSync(config, base);
  deps.runDoctor.mockResolvedValueOnce(report({ kimi: 'signed_in' })).mockResolvedValueOnce(parseDoctorJson(Buffer.alloc(0), 2))
    .mockResolvedValueOnce(report({ kimi: 'unknown' }));
  expect(await refreshProviderState(dir, { claudeDir }, namedHarness())).toBe('ok');
  expect(deps.runDoctor).toHaveBeenCalledTimes(3);
  expect(readFileSync(config, 'utf8')).toBe(base);
});

it('commits the Kimi block and sign-in fallback without the rejected rule, then clears the warning after recovery', async () => {
  const { claudeDir, path } = await namedAgent(namedSource);
  writeFileSync(join(dir, 'shipped', 'code.md'), '---\nname: Code\nmodel: sonnet\n---\n');
  await saveAgentMapping(dir, { version: 1, agents: { ...namedMapping, code: { model: 'kimi-model' } } });
  const retiredRules = { ...userRules, 'devflow-previous': { ...namedRule, enabled: false } };
  const base = { port, hints: hint, modelRedirects: retiredRules };
  writeFileSync(config, JSON.stringify(base));
  const checked = report({ kimi: 'signed_in' });
  const candidates: unknown[] = [];
  deps.runDoctor.mockImplementation(async (_, input) => {
    if (input.configPath === config) return checked;
    candidates.push(JSON.parse(readFileSync(input.configPath, 'utf8')));
    return candidates.length === 1 ? parseDoctorJson(Buffer.alloc(0), 2) : checked;
  });
  const harness = namedHarness(() => ({ modelRedirects: [liveRow] }));

  expect(await refreshProviderState(dir, { claudeDir }, harness)).toBe('ok');
  const partial = { ...base, providers: { kimi: {} }, authFallbacks: { 'kimi-model': kimiFallback } };
  const full = { ...partial, modelRedirects: { ...retiredRules, ...namedRules } };
  expect(candidates).toEqual([full, partial]);
  expect(routingData()).toEqual(partial);
  expect(Object.keys(JSON.parse(readFileSync(config, 'utf8')).modelRedirects)).toEqual(Object.keys(retiredRules));
  expect(readOwned(dir)).toEqual({ kind: 'valid', map: partial.authFallbacks });
  expect(readFileSync(path, 'utf8')).toContain('model: sonnet\n');
  expect(readProviderState(dir)).toMatchObject({ kind: 'valid', value: { checkStatus: 'ok', ruleChangesSkipped: true } });

  deps.runDoctor.mockResolvedValueOnce(parseDoctorJson(Buffer.alloc(0), 1));
  expect(await refreshProviderState(dir, { claudeDir }, harness)).toBe('pending');
  expect(readProviderState(dir)).toMatchObject({ kind: 'valid', value: { checkStatus: 'pending', ruleChangesSkipped: true } });

  expect(await refreshProviderState(dir, { claudeDir }, harness)).toBe('ok');
  expect(routingData()).toEqual(full);
  expect(readFileSync(path, 'utf8')).toContain(`model: ${namedSource}\n`);
  const recovered = readProviderState(dir);
  expect(recovered).toMatchObject({ kind: 'valid', value: { checkStatus: 'ok' } });
  expect(recovered).not.toHaveProperty('value.ruleChangesSkipped');
});

it.each([1, 2])('does not retry rule changes after exit %i with a failed check or a different base', async exit => {
  const { claudeDir, path } = await namedAgent(namedSource);
  const base = JSON.stringify({ port, hints: hint });
  writeFileSync(config, base);
  deps.runDoctor.mockResolvedValueOnce(report({ kimi: 'signed_in' })).mockImplementationOnce(async () => {
    if (exit === 2) writeFileSync(config, `${base}\n`);
    return parseDoctorJson(Buffer.alloc(0), exit);
  });

  expect(await refreshProviderState(dir, { claudeDir }, namedHarness())).toBe(exit === 2 ? 'pending' : 'ok');
  expect(deps.runDoctor).toHaveBeenCalledTimes(2);
  expect(readFileSync(config, 'utf8')).toBe(exit === 2 ? `${base}\n` : base);
  expect(readFileSync(path, 'utf8')).toContain('model: sonnet\n');
  expect(readProviderState(dir)).not.toHaveProperty('value.ruleChangesSkipped');
});

it.each(['absent', 'old', 'foreign', 'replacement', 'oversize', 'non-JSON', 'disabled', 'wrong primary'])(
  'keeps the Claude primary with %s health', async kind => {
    const { claudeDir, path } = await namedAgent(namedSource);
    const harness = namedHarness(read => {
      if (read < 3) return {};
      if (kind === 'replacement') return { nonce: '2'.repeat(32), modelRedirects: [liveRow] };
      if (kind === 'oversize') return ' '.repeat(65_537);
      if (kind === 'non-JSON') return '[';
      return { modelRedirects: [{ ...liveRow, enabled: kind !== 'disabled',
        claudeModel: kind === 'wrong primary' ? 'claude-other' : namedPrimary }] };
    });
    const verifyIdentity = kind === 'absent' ? identity() : kind === 'old' ? identity('0.12.0') :
      kind === 'foreign' ? async () => ({ ok: false, error: 'foreign' } as const) : harness.verifyIdentity;
    await refreshProviderState(dir, { claudeDir }, { ...harness, verifyIdentity });
    expect(readFileSync(path, 'utf8')).toContain('model: sonnet\n');
    expect(harness.httpGet.mock.calls.length).toBeLessThanOrEqual(12);
  });

it('stops the reload poll at its check limit and promotes on a later no-change pass', async () => {
  deps.runDoctor.mockResolvedValue(report({ kimi: 'signed_in' }));
  const { claudeDir, path } = await namedAgent();
  const pending = namedHarness();
  await refreshProviderState(dir, { claudeDir }, pending);
  expect(routingData()).toMatchObject({ modelRedirects: namedRules });
  expect(pending.httpGet).toHaveBeenCalledTimes(12); // Initial proof, commit check, ten polls.
  expect(readFileSync(path, 'utf8')).toContain('model: sonnet\n');
  const committed = readFileSync(config, 'utf8');
  const late = namedHarness(() => ({ modelRedirects: [liveRow] }));
  deps.runDoctor.mockClear();
  await refreshProviderState(dir, { claudeDir }, late);
  expect(readFileSync(config, 'utf8')).toBe(committed);
  expect(deps.runDoctor).toHaveBeenCalledTimes(1);
  expect(late.httpGet.mock.calls.length).toBeLessThanOrEqual(2);
  expect(readFileSync(path, 'utf8')).toContain(`model: ${namedSource}\n`);
});

it.each([false, true])('retires cleared or reset rules but preserves user keys (reset %s)', async reset => {
  const { claudeDir, path } = await namedAgent(namedSource);
  await saveAgentMapping(dir, { version: 1, agents: reset ? {} : { review: { model: 'sonnet' } } });
  writeFileSync(config, JSON.stringify({ port: 60132, hints: hint, providers: { kimi: {} }, modelRedirects: { ...userRules, ...namedRules } }));
  await refreshProviderState(dir, { claudeDir }, namedHarness());
  const { modelRedirects } = JSON.parse(readFileSync(config, 'utf8'));
  expect(modelRedirects).toStrictEqual({ ...userRules, [namedSource]: { ...namedRule, enabled: false } });
  expect(Object.keys(modelRedirects)).toEqual([...Object.keys(userRules), namedSource]);
  expect(readFileSync(path, 'utf8')).toContain('model: sonnet\n');
});

it('preserves a non-object redirect value and reports it once', async () => {
  const { claudeDir, path } = await namedAgent(namedSource);
  const base = JSON.stringify({ port: 60132, hints: hint, providers: { kimi: {} }, modelRedirects: ['inert'] });
  writeFileSync(config, base);
  await refreshProviderState(dir, { claudeDir }, namedHarness());
  expect(readFileSync(config, 'utf8')).toBe(base);
  expect(readFileSync(path, 'utf8')).toContain('model: sonnet\n');
  expect(deps.log.mock.calls.map(args => args.at(1))).toEqual([expect.stringContaining('not an object')]);
});

it('discovers each cold catalog once and uses the later edit despite a fresh snapshot', async () => {
  deps.runDoctor.mockResolvedValue(report({ kimi: 'signed_in' }));
  const { claudeDir, path } = await agent('sonnet');
  const harness = namedHarness(() => ({ modelRedirects: [liveRow] }));
  const cold = { ...harness, readCatalog: vi.fn(() => ({ known: false } as const)),
    readClaudeCatalog: vi.fn(() => ({ known: false } as const)) };
  await refreshProviderState(dir, { claudeDir }, cold);
  expect(cold.discoverCatalog).not.toHaveBeenCalled();
  expect(cold.discoverClaudeCatalog).not.toHaveBeenCalled();
  await withProxyUpdateLock(dir, { wait: 'none' }, async () => {
    await saveAgentMapping(dir, { version: 1, agents: { review: { fallback: ['not-found'] } } });
    expect(await refreshProviderState(dir, { claudeDir }, cold)).toBe('busy');
    await saveAgentMapping(dir, { version: 1, agents: namedMapping });
  });
  expect(await refreshProviderState(dir, { claudeDir, ifStale: true }, cold)).toBe('fresh');
  await refreshProviderState(dir, { claudeDir }, cold);
  expect(cold.discoverCatalog).toHaveBeenCalledTimes(1);
  expect(cold.discoverClaudeCatalog).toHaveBeenCalledTimes(1);
  expect(readFileSync(path, 'utf8')).toContain(`model: ${namedSource}\n`);
  await setEnabled(false);
  expect(await refreshProviderState(dir, { claudeDir }, cold)).toBe('disabled');
  expect(cold.discoverCatalog).toHaveBeenCalledTimes(1);
});

it.each(['repair', 'unknown primary', 'bad user rule'])('makes one retirement-only repair on exit 2: %s', async kind => {
  const { claudeDir, path } = await namedAgent(namedSource);
  const redirects = { ...userRules, ...namedRules };
  const base = JSON.stringify({ port: 60132, modelRedirects: redirects });
  writeFileSync(config, base);
  const configError = parseDoctorJson(Buffer.alloc(0), 2);
  deps.runDoctor.mockResolvedValueOnce(configError).mockResolvedValueOnce(kind === 'bad user rule' ? configError : report({ kimi: 'signed_in' }));
  const harness = namedHarness();
  const current = kind === 'unknown primary' ? { ...claudeCatalog, ids: new Set(['claude-current']) } : claudeCatalog;
  await refreshProviderState(dir, { claudeDir }, { ...harness, readClaudeCatalog: () => current });
  expect(deps.runDoctor).toHaveBeenCalledTimes(2);
  expect(readFileSync(path, 'utf8')).toContain('model: sonnet\n');
  if (kind === 'bad user rule') {
    expect(readFileSync(config, 'utf8')).toBe(base);
    expect(deps.log).toHaveBeenCalledTimes(1);
  } else {
    expect(routingData()).toStrictEqual({ port: 60132, modelRedirects: kind === 'repair'
      ? { ...userRules, [namedSource]: { ...namedRule, enabled: false } } : userRules });
  }
  expect(readProviderState(dir)).toMatchObject({ kind: 'valid', value: { checkStatus: 'pending' } });
});

it('does not repair on another non-zero doctor exit', async () => {
  await namedAgent();
  const base = JSON.stringify({ port: 60132, modelRedirects: namedRules });
  writeFileSync(config, base);
  deps.runDoctor.mockResolvedValue(parseDoctorJson(Buffer.alloc(0), 1));
  await refreshProviderState(dir, {}, namedHarness());
  expect(deps.runDoctor).toHaveBeenCalledTimes(1);
  expect(readFileSync(config, 'utf8')).toBe(base);
});

it('keeps an installed Codex model but does not add a second use without fresh evidence', async () => {
  const { claudeDir, path, content } = await agent('sol', 'sol');
  const code = '---\nname: Code\nmodel: sonnet\n---\n';
  const codePath = join(claudeDir, 'agents', 'devflow', 'code.md');
  writeFileSync(join(dir, 'shipped', 'code.md'), code);
  writeFileSync(codePath, code);
  const external: ExternalModelCatalog = modelCatalog([modelRow('codex', 'sol', { resolvedId: 'codex-model' })]);
  const harness = { ...hotDeps, readCatalog: () => external };
  expect((await saveAgentMapping(dir, { version: 1, agents: { review: { model: 'sol' }, code: { model: 'sol' } } })).ok).toBe(true);
  deps.runDoctor.mockResolvedValue(report({ codex: 'unknown' }));
  expect(await refreshProviderState(dir, { claudeDir }, harness)).toBe('ok');
  expect(readFileSync(path, 'utf8')).toBe(content);
  expect(readFileSync(codePath, 'utf8')).toBe(code);
  expect(currentNotice()).toBeNull();
  deps.runDoctor.mockResolvedValue(report({ codex: 'signed_in' }));
  expect(await refreshProviderState(dir, { claudeDir }, harness)).toBe('ok');
  expect(readFileSync(codePath, 'utf8')).toContain('model: sol\n');
});

it('retires a Codex rule under off and reenables the same source under auto', async () => {
  deps.runDoctor.mockResolvedValue(report({ codex: 'signed_in' }));
  const { claudeDir, path } = await agent('sonnet');
  const external: ExternalModelCatalog = modelCatalog([modelRow('codex', 'sol', { resolvedId: 'codex-model' })]);
  const mapping = { review: { fallback: ['sol'] } };
  await saveAgentMapping(dir, { version: 1, agents: mapping });
  const { rules, agentSources } = deriveFallbackRules({ mapping, agentNames: ['review'], shippedDefaults: { review: { model: 'sonnet' } },
    externalCatalog: external, claudeCatalog, proposedBlocks: new Set(), authorized: new Set(['codex']), providerModes: { codex: 'auto' }, installedSources: new Set() });
  const source = agentSources.get('review') ?? '';
  const harness = { ...namedHarness(() => ({ modelRedirects: [{ ...liveRow, source }] })), readCatalog: () => external };
  writeFileSync(config, JSON.stringify({ port: 60132, hints: hint, modelRedirects: rules }));
  await withProxyUpdateLock(dir, { wait: 'none' }, handle => writeOverride(handle, { codex: 'off' }));
  await refreshProviderState(dir, { claudeDir }, harness);
  expect(routingData()).toHaveProperty('modelRedirects', { [source]: { ...rules[source], enabled: false } });
  expect(readFileSync(path, 'utf8')).toContain('model: sonnet\n');
  await withProxyUpdateLock(dir, { wait: 'none' }, handle => writeOverride(handle, {}));
  await refreshProviderState(dir, { claudeDir }, harness);
  expect(routingData()).toHaveProperty('modelRedirects', rules);
  expect(readFileSync(path, 'utf8')).toContain(`model: ${source}\n`);
});

it('does not promote an existing live source if the commit loses the file identity', async () => {
  const { claudeDir, path } = await namedAgent(namedSource);
  const base = JSON.stringify({ port: 60132, providers: { kimi: {} }, modelRedirects: namedRules });
  writeFileSync(config, base);
  deps.runDoctor.mockImplementationOnce(async () => report({})).mockImplementationOnce(async () => {
    writeFileSync(config, `${base}\n`);
    return report({});
  });
  const harness = namedHarness(() => ({ modelRedirects: [liveRow] }));
  expect(await refreshProviderState(dir, { claudeDir }, harness)).toBe('pending');
  expect(readFileSync(config, 'utf8')).toBe(`${base}\n`);
  expect(readFileSync(path, 'utf8')).toContain('model: sonnet\n');
});

it('keeps a confirmed Kimi fallback when a different provider turns off', async () => {
  const { claudeDir, path } = await namedAgent(namedSource);
  writeFileSync(config, JSON.stringify({ port: 60132, hints: hint, providers: { kimi: {} }, modelRedirects: namedRules }));
  const harness = namedHarness(() => ({ modelRedirects: [liveRow] }));
  const result = await withProxyUpdateLock(dir, { wait: 'none' }, async handle => {
    await writeOverride(handle, { codex: 'off' });
    return refreshLocked(handle, { claudeDir, explicitOff: 'codex', context: 'explicit' }, harness);
  });
  expect(result).toEqual({ ok: true, value: 'ok' });
  expect(readFileSync(path, 'utf8')).toContain(`model: ${namedSource}\n`);
});

it('keeps a stale rule when an installed agent still names it after reapply', async () => {
  const { claudeDir } = await namedAgent(namedSource);
  writeFileSync(join(claudeDir, 'agents', 'devflow', 'custom.md'), `---\nmodel: ${namedSource}\n---\n`);
  const base = JSON.stringify({ port: 60132, modelRedirects: namedRules });
  writeFileSync(config, base);
  deps.runDoctor.mockResolvedValueOnce(parseDoctorJson(Buffer.alloc(0), 2)).mockResolvedValueOnce(report({}));
  await refreshProviderState(dir, { claudeDir }, { ...namedHarness(), readClaudeCatalog: () => ({ ...claudeCatalog, ids: new Set(['claude-current']) }) });
  expect(deps.runDoctor).toHaveBeenCalledTimes(2);
  expect(readFileSync(config, 'utf8')).toBe(base);
});

it('reports the linked agent that blocks rule removal and keeps the link and rule intact', async () => {
  const { claudeDir } = await namedAgent(namedSource);
  const target = join(dir, 'link-target.md');
  const content = `---\nmodel: ${namedSource}\n---\n`;
  writeFileSync(target, content);
  const link = join(claudeDir, 'agents', 'devflow', `agent\n\u009b${'x'.repeat(125)}.md`);
  symlinkSync(target, link);
  const base = JSON.stringify({ port, modelRedirects: namedRules });
  writeFileSync(config, base);
  deps.runDoctor.mockResolvedValueOnce(parseDoctorJson(Buffer.alloc(0), 2)).mockResolvedValueOnce(report({}));
  const harness = namedHarness();
  await refreshProviderState(dir, { claudeDir }, { ...harness,
    readClaudeCatalog: () => ({ ...claudeCatalog, ids: new Set(['claude-current']) }) });

  expect(readFileSync(config, 'utf8')).toBe(base);
  expect(readFileSync(target, 'utf8')).toBe(content);
  expect(readlinkSync(link)).toBe(target);
  expect(deps.log.mock.calls.flat().filter(line => line.includes('Kept fallback rules'))).toEqual([
    `[provider refresh] Kept fallback rules because Devflow could not check agent file "agent\\n\\u009b${'x'.repeat(73)}".`,
  ]);
});

it('keeps a retired slot that an agent starts to use during the candidate check', async () => {
  const { claudeDir } = await namedAgent();
  const old = 'devflow-previous';
  const user = Object.fromEntries(Array.from({ length: 15 }, (_, index) => [`user-${index}`, { target: 'codex:sol' }]));
  const base = JSON.stringify({ port: 60132, providers: { kimi: {} }, hints: hint, modelRedirects: {
    ...user, [old]: { ...namedRule, enabled: false },
  } });
  writeFileSync(config, base);
  deps.runDoctor.mockResolvedValueOnce(report({ kimi: 'signed_in' })).mockImplementationOnce(async () => {
    writeFileSync(join(claudeDir, 'agents', 'devflow', 'custom.md'), `---\nmodel: ${old}\n---\n`);
    return report({ kimi: 'signed_in' });
  });
  await refreshProviderState(dir, { claudeDir }, namedHarness());
  expect(deps.runDoctor).toHaveBeenCalledTimes(2);
  expect(readFileSync(config, 'utf8')).toBe(base);
});

it('restores the Claude primary when the routing file cannot be read', async () => {
  const { claudeDir, path } = await namedAgent(namedSource);
  writeFileSync(config, '{');
  expect(await refreshProviderState(dir, { claudeDir }, namedHarness())).toBe('pending');
  expect(readFileSync(path, 'utf8')).toContain('model: sonnet\n');
  expect(readFileSync(config, 'utf8')).toBe('{');
  expect(deps.runDoctor).not.toHaveBeenCalled();
});

it.each([false, true])('uses the doctor binary version to repair a removed Claude primary without a saved fallback (retired: %s)', async retired => {
  const { claudeDir, path } = await agent('sonnet', namedSource);
  const base = { port: 60132, hints: hint, modelRedirects: { ...userRules, [namedSource]: retired ? { ...namedRule, enabled: false } : namedRule } };
  writeFileSync(config, JSON.stringify(base));
  deps.runDoctor.mockResolvedValueOnce(parseDoctorJson(Buffer.alloc(0), 2)).mockResolvedValueOnce(report({}));
  const harness = namedHarness();
  const readClaudeCatalog = vi.fn(() => ({ known: false } as const));
  const discoverClaudeCatalog = vi.fn(async () => ({ ...claudeCatalog, ids: new Set(['claude-current']) }));
  await refreshProviderState(dir, { claudeDir }, { ...harness, readClaudeCatalog, discoverClaudeCatalog });
  expect(readClaudeCatalog).toHaveBeenCalledWith(expect.any(String), PINNED_RELAY_VERSION);
  expect(discoverClaudeCatalog).toHaveBeenCalledTimes(1);
  expect(routingData()).toStrictEqual({ ...base, modelRedirects: userRules });
  expect(readFileSync(path, 'utf8')).toContain('model: sonnet\n');
});

it('does not promote a partial set when the reload poll reaches its limit', async () => {
  deps.runDoctor.mockResolvedValue(report({ kimi: 'signed_in' }));
  const { claudeDir, path } = await namedAgent();
  const code = '---\nname: Code\nmodel: sonnet\n---\nCode.\n';
  writeFileSync(join(dir, 'shipped', 'code.md'), code);
  writeFileSync(join(claudeDir, 'agents', 'devflow', 'code.md'), code);
  await saveAgentMapping(dir, { version: 1, agents: { ...namedMapping,
    code: { fallback: ['kimi-model'], triggers: ['limit', 'overload'] } } });
  const harness = namedHarness(() => ({ modelRedirects: [liveRow] }));
  await refreshProviderState(dir, { claudeDir }, harness);
  expect(harness.httpGet).toHaveBeenCalledTimes(12);
  expect(readFileSync(path, 'utf8')).toContain('model: sonnet\n');
});

it.each([
  ['found', ['agy', 'devin', 'zai'], 'installed', 'signed_in'],
  ['not_found', ['zai'], 'not_checked', 'not_checked'],
  ['installed', ['zai'], 'not_checked', 'not_checked'],
  [undefined, ['zai'], 'not_checked', 'not_checked'],
])('replaces an older snapshot and adds a program provider only with program %s', async (program, adds, agy, devin) => {
  const older = { schema: 1, resultAt: Date.now() - 120_000, checkStatus: 'ok', pendingSince: null, notice: null,
    providers: ['codex', 'kimi', 'gemini', 'cursor', 'together']
      .map(id => ({ id, state: 'signed_out', expiresAt: null, renewable: false, active: false })) };
  writeFileSync(join(dir, PROVIDER_STATE_FILE), JSON.stringify(older), { mode: 0o600 });
  expect(readProviderState(dir).kind).toBe('valid');
  writeFileSync(config, '{"port":60132}');
  const row = (id: string, state: string) => ({ id, state, expiresAt: null, renewable: false, program });
  deps.runDoctor.mockResolvedValue(parseDoctorJson(Buffer.from(JSON.stringify({ schema: 1, version: '0.14.0',
    providers: [row('agy', 'not_checked'), row('devin', 'signed_in'), row('zai', 'signed_in')] })), 0));

  expect(await refreshProviderState(dir, {}, hotDeps)).toBe('ok');

  expect(routingData()).toEqual({ port: 60132, hints: hint, providers: Object.fromEntries(adds.map(id => [id, {}])) });
  const saved = readProviderState(dir);
  const states = saved.kind === 'valid' ? Object.fromEntries(saved.value.providers.map(entry => [entry.id, entry.state])) : {};
  expect(states).toMatchObject({ agy, devin, zai: 'signed_in' });
});
