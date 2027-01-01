/**
 * Tests for src/core/proxy-state.ts
 *
 * Strategy: use a real temp directory so readProxyState / writeProxyState exercise
 * actual fs I/O. No mocks — the functions under test are simple enough that the
 * integration cost is lower than the mock maintenance cost.
 *
 * Coverage:
 *  - readProxyState: ENOENT → default disabled state (TEST-2)
 *  - readProxyState: unreadable state or invalid JSON → fixed error (TEST-2)
 *  - writeProxyState → readProxyState round-trip (TEST-2)
 *  - Tolerant field parsing: wrong-typed fields self-heal to defaults (TEST-2)
 *  - buildRoutingConfigJson: port-only shape — no injected anthropic block (AC-C4)
 *  - buildRoutingConfigJson: user-set anthropic.connectTimeoutMs is preserved
 *  - Pre-existing proxy.json with models loads cleanly; key absent after write (AC-C5)
 *  - RUNTIME_VERSION_RE: path-traversal and length-limit rejection (AC-S4)
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { withProxyUpdateLock } from '../src/core/proxy-update-lock.js';
import * as proxyState from '../src/core/proxy-state.js';
import { getPackageRoot } from '../src/core/paths.js';
import { claimOwned, readOwned } from '../src/core/routing-owned.js';
import { HINT_NOT_ENABLED, type OptInProviderId } from '../src/core/routing-providers.js';
import { PINNED_RELAY_VERSION, parseDoctorJson } from '../src/core/doctor-json.js';
import { refreshLocked } from '../src/core/provider-refresh.js';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  classifyProxyBaseUrl,
  readRoutingProviders,
  readProxyState,
  writeProxyState,
  buildRoutingConfigJson,
  writeRoutingConfig,
  buildProxyState,
  proxyJsonExists,
  DEFAULT_PROXY_PORT,
  RUNTIME_VERSION_RE,
} from '../src/core/proxy-state.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let tmpDir: string;
const kimiRule = { primary: 'anthropic', claudeModel: 'claude-sonnet-4-6', fallbacks: [{ target: 'kimi:k2' }] } as const;
const codexRule = { ...kimiRule, fallbacks: [{ target: 'codex:sol' }] } as const;
const userRules: Record<string, unknown> = JSON.parse(`{
  "z-user": {"primary":"anthropic","claudeModel":"claude-sonnet-4-6","fallbacks":[{"target":"together:x","metered":true}]},
  "opus": {"target":"codex:sol"},
  "__proto__": {"target":"codex:sol"}
}`);

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-proxy-state-test-'));
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe('writeRoutingConfig', () => {
  const port = 5021;
  const file = () => path.join(tmpDir, 'proxy-routing.json');

  function update() {
    return withProxyUpdateLock(tmpDir, { wait: 'none' }, (handle) => writeRoutingConfig(handle, tmpDir, port));
  }

  afterEach(() => vi.restoreAllMocks());

  it('creates only the user routing config in mode 0600 and skips an identical rewrite', async () => {
    expect(await update()).toEqual({ ok: true, value: { ok: true, value: { configPath: file(), changed: true } } });
    const first = await fs.stat(file());
    expect(first.mode & 0o777).toBe(0o600);
    expect(await fs.readFile(file(), 'utf8')).toBe(buildRoutingConfigJson(port));
    expect(await update()).toMatchObject({ ok: true, value: { ok: true, value: { changed: false } } });
    expect(await fs.stat(file())).toMatchObject({ dev: first.dev, ino: first.ino, mtimeMs: first.mtimeMs });
    expect(await fs.readdir(tmpDir)).toEqual(['proxy-routing.json']);
  });

  it.each(['{', '[]', 'null', '5', Buffer.from([0x7b, 0xff, 0x7d])])('keeps invalid config bytes %j', async (input) => {
    await fs.writeFile(file(), input);
    expect(await update()).toEqual({ ok: true, value: { ok: false, error: 'invalid-config' } });
    expect(await fs.readFile(file())).toEqual(Buffer.from(input));
  });

  it('does not replace an unreadable non-file', async () => {
    await fs.mkdir(file());
    expect(await update()).toEqual({ ok: true, value: { ok: false, error: 'unreadable-config' } });
    expect((await fs.lstat(file())).isDirectory()).toBe(true);
  });

  it.each(['dangling', 'change', 'no change'])('keeps the link and target (%s)', async (state) => {
    const target = path.join(tmpDir, 'target');
    const bytes = buildRoutingConfigJson(state === 'no change' ? port : port + 1);
    if (state !== 'dangling') await fs.writeFile(target, bytes);
    await fs.symlink(target, file());
    const expected = state === 'no change'
      ? { ok: true, value: { configPath: file(), changed: false } } : { ok: false, error: 'linked-config' };
    expect(await update()).toEqual({ ok: true, value: expected });
    expect(await fs.readlink(file())).toBe(target);
    if (state === 'dangling') await expect(fs.lstat(target)).rejects.toMatchObject({ code: 'ENOENT' });
    else expect(await fs.readFile(target, 'utf8')).toBe(bytes);
  });

  it.each(['replace', 'edit'])('refuses to write if the live entry changes (%s)', async (action) => {
    const initial = buildRoutingConfigJson(port + 1);
    const replacement = action === 'replace' ? initial : '{"port":6200}';
    const incoming = path.join(tmpDir, 'incoming');
    await fs.writeFile(file(), initial);
    await fs.writeFile(incoming, replacement);
    const chmod = fs.chmod;
    vi.spyOn(fs, 'chmod').mockImplementationOnce(async (target, mode) => {
      await chmod(target, mode);
      if (action === 'replace') await fs.rename(incoming, file());
      else await fs.writeFile(file(), replacement);
    });
    expect(await update()).toEqual({ ok: true, value: { ok: false, error: 'live-changed' } });
    expect(await fs.readFile(file(), 'utf8')).toBe(replacement);
    expect((await fs.readdir(tmpDir)).filter((name) => name.includes('.tmp.'))).toEqual([]);
  });

  it('keeps the fallback and hint member bytes during full setup', async () => {
    const fallback = String.raw`"authFallbacks": { "kimi-k2" : "sonnet" }`;
    const hints = String.raw`"hints": { "notEnabled" : "A comma, a } and a quote \"." }`;
    await fs.writeFile(file(), `{ "port":5000, ${fallback}, ${hints}, "providers":{"kimi":{}} }`);
    expect(await update()).toMatchObject({ ok: true, value: { ok: true, value: { changed: true } } });
    const output = await fs.readFile(file(), 'utf8');
    expect(output).toContain(fallback);
    expect(output).toContain(hints);
    expect(JSON.parse(output)).toMatchObject({ port, providers: { kimi: {} } });
  });

  it('retires owned rules and keeps user rule values and order in full setup', async () => {
    await fs.writeFile(file(), JSON.stringify({ modelRedirects: { ...userRules, 'devflow-old': kimiRule } }));
    expect(await update()).toMatchObject({ value: { ok: true, value: { changed: true } } });
    const output = await fs.readFile(file(), 'utf8');
    const { modelRedirects } = JSON.parse(output);
    expect(Object.keys(modelRedirects)).toEqual([...Object.keys(userRules), 'devflow-old']);
    expect(modelRedirects).toEqual({ ...userRules, 'devflow-old': { ...kimiRule, enabled: false } });
    expect(await update()).toMatchObject({ value: { ok: true, value: { changed: false } } });
    expect(await fs.readFile(file(), 'utf8')).toBe(output);
  });

  it('keeps the exact rule file when the port and rule values need no change', async () => {
    const before = `{ "modelRedirects" : {"opus":{"target":"codex:sol"}}, "port" : ${port} }\n`;
    await fs.writeFile(file(), before);
    const { ino } = await fs.stat(file());
    expect(await update()).toMatchObject({ value: { ok: true, value: { changed: false } } });
    expect(await fs.readFile(file(), 'utf8')).toBe(before);
    expect((await fs.stat(file())).ino).toBe(ino);
  });

  it.each([null, [], 'user value', 12])('keeps a non-object redirect value in full setup: %j', async value => {
    await fs.writeFile(file(), JSON.stringify({ modelRedirects: value }));
    await update();
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).toEqual({ port, modelRedirects: value });
  });

  it('refuses to use a handle acquired for another directory', async () => {
    const project = path.join(tmpDir, 'project');
    await fs.mkdir(project);
    const result = await withProxyUpdateLock(tmpDir, { wait: 'none' }, (handle) =>
      writeRoutingConfig(handle, project, port));
    expect(result).toEqual({ ok: true, value: { ok: false, error: 'lock-lost' } });
    expect(await fs.readdir(project)).toEqual([]);
  });
});

it('reads each route collision set from the routing file', async () => {
  await fs.writeFile(path.join(tmpDir, 'proxy-routing.json'), JSON.stringify({
    configVersion: 2, port: 5021,
    providers: { codex: { aliases: { 'provider-alias': 'sol' } } },
    codexIngress: { claude: { aliases: { 'ingress-alias': 'claude-sonnet-5-5' } } },
    accessProfiles: { native: { provider: 'claude', product: 'claude-code', billing: 'subscription',
      account: 'fixture', credential: { kind: 'native-oauth', authFile: '/fixture/auth.json' } } },
    routes: { 'route-name': { clients: ['claude-code'], primary: { profile: 'native', model: 'claude-sonnet-5-5', effort: 'high' } } },
  }));

  expect(proxyState.inspectRoutingBase(proxyState.readRoutingBase(tmpDir))).toEqual({ ok: true, value: {
    enabled: new Set(['codex']), turnedOff: new Set(), authFallbacks: {},
    providerAliases: new Set(['provider-alias']), codexIngressAliases: new Set(['ingress-alias']), routes: new Set(['route-name']),
  } });
});

describe('hot routing config', () => {
  const file = () => path.join(tmpDir, 'proxy-routing.json');
  const existing = '{ "port": 5021, "providers": { "cursor": { "allowPaidModels" : false } }, "limits": { "maxBodyBytes" : 10 }, "other": 1e999 }';
  const change = { addBlocks: ['kimi', 'zai'], authFallbacks: { 'kimi-k2': { claudeModel: 'sonnet' } }, hints: { notEnabled: HINT_NOT_ENABLED } } as const;

  async function run<T>(work: (handle: import('../src/core/proxy-update-lock.js').ProxyUpdateLock) => Promise<T>) {
    const result = await withProxyUpdateLock(tmpDir, { wait: 'none' }, work);
    if (!result.ok) throw new Error(result.error);
    return result.value;
  }

  it('stages only hot changes and preserves the literal bytes of existing blocks and other keys', async () => {
    await fs.writeFile(file(), existing);
    await run(async handle => {
      const base = proxyState.readRoutingBase(handle.devflowDir);
      const staged = await proxyState.writeRoutingConfigHot(handle, change, base);
      expect(staged).toMatchObject({ ok: true, value: { kind: 'candidate', path: expect.stringMatching(/proxy-routing\.json\.candidate-\d+-[a-f0-9]+$/) } });
      if (!staged.ok || staged.value.kind !== 'candidate') return;
      const candidate = staged.value;
      expect(path.dirname(candidate.path)).toBe(handle.devflowDir);
      expect((await fs.stat(candidate.path)).mode & 0o777).toBe(0o600);
      expect(await fs.readFile(file(), 'utf8')).toBe(existing);
      expect(await proxyState.commitCandidate(handle, candidate, base, async () => true)).toEqual({ ok: true, value: undefined });
    });
    const text = await fs.readFile(file(), 'utf8');
    expect(text).toContain('"cursor": { "allowPaidModels" : false }');
    expect(text).toContain('"limits": { "maxBodyBytes" : 10 }');
    expect(text).toContain('"other": 1e999');
    expect(JSON.parse(text)).toMatchObject({ port: 5021, providers: { kimi: {}, zai: {}, cursor: { allowPaidModels: false } }, authFallbacks: change.authFallbacks });
    expect(await fs.readdir(tmpDir)).toEqual(['proxy-routing.json']);
  });

  it('keeps the exact bytes of a saved Gemini block when it adds other blocks', async () => {
    const gemini = '"gemini" : { "custom" : { "z": 1, "a": 2 } }';
    await fs.writeFile(file(), `{ "port": 5021, "providers": { ${gemini} } }`);
    await run(async handle => {
      const base = proxyState.readRoutingBase(handle.devflowDir);
      const staged = await proxyState.writeRoutingConfigHot(handle, change, base);
      if (!staged.ok || staged.value.kind !== 'candidate') throw new Error('Expected a candidate');
      expect(await proxyState.commitCandidate(handle, staged.value, base, () => true)).toEqual({ ok: true, value: undefined });
    });
    const text = await fs.readFile(file(), 'utf8');
    expect(text).toContain(gemini);
    expect(JSON.parse(text).providers).toEqual({ gemini: { custom: { z: 1, a: 2 } }, kimi: {}, zai: {} });
  });

  it('accepts one added block for each provider that needs one, and refuses one more', async () => {
    await fs.writeFile(file(), '{"port":5021}');
    const addBlocks = ['kimi', 'grok', 'agy', 'devin', 'zai'] as const;
    const stage = (ids: typeof change.addBlocks | readonly OptInProviderId[]) => run(handle =>
      proxyState.writeRoutingConfigHot(handle, { ...change, addBlocks: ids, authFallbacks: {} }, proxyState.readRoutingBase(handle.devflowDir)));
    expect(await stage([...addBlocks, 'kimi'])).toEqual({ ok: false, error: 'invalid-hot-change' });
    expect(await stage(addBlocks)).toMatchObject({ ok: true, value: { kind: 'candidate' } });
  });

  it.each([
    { port: 1234 }, { limits: {} }, { addBlocks: ['codex'] }, { addBlocks: ['gemini'] }, { addBlocks: ['cursor'] },
    ...['change', 'Run `devflow proxy --provider {id} --on`.', 'Devflow enables this provider after a check confirms sign-in.']
      .map(notEnabled => ({ hints: { notEnabled } })),
  ])('rejects a change outside the hot set: %j', async extra => {
    await fs.writeFile(file(), existing);
    const result = await run(handle => proxyState.writeRoutingConfigHot(handle,
      { ...change, ...extra } as typeof change, proxyState.readRoutingBase(handle.devflowDir)));
    expect(result).toEqual({ ok: false, error: 'invalid-hot-change' });
    expect(await fs.readFile(file(), 'utf8')).toBe(existing);
    expect(await fs.readdir(tmpDir)).toEqual(['proxy-routing.json']);
  });

  it.each(['uncertain', 'old', 'edit', 'replace', 'candidate-edit'] as const)('discards a candidate if its premise fails: %s', async cause => {
    await fs.writeFile(file(), existing);
    const result = await run(async handle => {
      const base = proxyState.readRoutingBase(handle.devflowDir);
      const staged = await proxyState.writeRoutingConfigHot(handle, change, base);
      if (!staged.ok || staged.value.kind !== 'candidate') throw new Error('Expected a candidate');
      const candidate = staged.value;
      return proxyState.commitCandidate(handle, candidate, base, async () => {
        if (cause === 'edit') await fs.writeFile(file(), '{}');
        if (cause === 'replace') {
          const incoming = path.join(tmpDir, 'incoming');
          await fs.writeFile(incoming, existing);
          await fs.rename(incoming, file());
        }
        if (cause === 'candidate-edit') await fs.writeFile(candidate.path, '{}');
        return cause !== 'old' && cause !== 'uncertain';
      });
    });
    const error = { uncertain: 'premise-changed', old: 'premise-changed', edit: 'live-changed', replace: 'live-changed', 'candidate-edit': 'candidate-changed' }[cause];
    expect(result).toEqual({ ok: false, error });
    expect(await fs.readFile(file(), 'utf8')).toBe(cause === 'edit' ? '{}' : existing);
    expect(await fs.readdir(tmpDir)).toEqual(['proxy-routing.json']);
  });

  it.each(['dangling', 'valid'])('refuses a %s link without a candidate', async state => {
    const target = path.join(tmpDir, 'target');
    if (state === 'valid') await fs.writeFile(target, existing);
    await fs.symlink(target, file());
    expect(await run(handle => proxyState.writeRoutingConfigHot(handle, change, proxyState.readRoutingBase(handle.devflowDir))))
      .toEqual({ ok: false, error: 'linked-config' });
    expect(await fs.readlink(file())).toBe(target);
    if (state === 'valid') expect(await fs.readFile(target, 'utf8')).toBe(existing);
  });

  it.each([{}, { notEnabled: 'Run `devflow proxy --provider {id} --on`.' }])('writes the neutral relay hint with stored hints %j', async hints => {
    await fs.writeFile(file(), JSON.stringify({ hints }), { mode: 0o600 });
    const result = await run(async handle => {
      const base = proxyState.readRoutingBase(tmpDir);
      const staged = await proxyState.writeRoutingConfigHot(handle, { addBlocks: ['zai'], authFallbacks: {}, hints: { notEnabled: HINT_NOT_ENABLED } }, base);
      if (!staged.ok || staged.value.kind === 'unchanged') return false;
      return (await proxyState.commitCandidate(handle, staged.value, base, () => true)).ok;
    });
    expect(result).toBe(true);
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).toEqual({ providers: { zai: {} }, hints: { notEnabled: HINT_NOT_ENABLED } });
  });

  it.each(['enable', 'refresh'] as const)('commits an empty GLM block from signed-in evidence on %s', async phase => {
    const port = 49_152;
    const binPath = '/fixture/relay.js';
    const doctor = parseDoctorJson(Buffer.from(JSON.stringify({ schema: 1, version: PINNED_RELAY_VERSION,
      providers: [{ id: 'zai', state: 'signed_in', renewable: false, expiresAt: null }] })), 0);
    if (!doctor.ok) throw new Error('Invalid doctor fixture');
    await fs.writeFile(file(), JSON.stringify({ port }));
    expect((await proxyState.writeProxyState(tmpDir, proxyState.buildProxyState({
      enabled: true, port, configPath: file(), binPath,
    }))).ok).toBe(true);

    const result = await run(handle => refreshLocked(handle, phase === 'refresh' ? {} : {
      context: 'explicit', doctorBase: proxyState.readRoutingBase(tmpDir), doctorResult: doctor.value,
    }, {
      resolveBin: async () => ({ ok: true, value: { binPath, npxWarning: false, version: PINNED_RELAY_VERSION } }),
      verifyIdentity: async () => ({ ok: true, value: { version: PINNED_RELAY_VERSION, relayClass: 'capable', pid: 1, nonce: 'a'.repeat(32) } }),
      runDoctor: async () => doctor, readCatalog: () => ({ known: false }), log: async () => {},
    }));

    expect(result).toBe('ok');
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).toEqual({
      port, providers: { zai: {} }, hints: { notEnabled: HINT_NOT_ENABLED },
    });
  });

  it('preserves a user hint and skips a candidate if no bytes need to change', async () => {
    const source = '{ "providers": {"kimi": {}}, "hints": { "notEnabled" : "My hint" } }';
    await fs.writeFile(file(), source);
    expect(await run(handle => proxyState.writeRoutingConfigHot(handle, {
      ...change, addBlocks: ['kimi'], authFallbacks: {},
    }, proxyState.readRoutingBase(handle.devflowDir)))).toEqual({ ok: true, value: { kind: 'unchanged' } });
    expect(await fs.readFile(file(), 'utf8')).toBe(source);
    expect(await fs.readdir(tmpDir)).toEqual(['proxy-routing.json']);
  });

  it('stages a block and redirects together and replaces only owned rules', async () => {
    const redirects = { ...userRules, 'devflow-old': codexRule };
    const source = JSON.stringify({ modelRedirects: redirects, limits: { marker: true } });
    await fs.writeFile(file(), source);
    const next = { ...change, devflowRedirects: { 'devflow-z': kimiRule, 'devflow-a': codexRule } };
    await run(async handle => {
      const base = proxyState.readRoutingBase(tmpDir);
      const staged = await proxyState.writeRoutingConfigHot(handle, next, base);
      expect(staged).toMatchObject({ ok: true, value: { kind: 'candidate' } });
      if (!staged.ok || staged.value.kind !== 'candidate') return;
      expect(await fs.readFile(file(), 'utf8')).toBe(source);
      expect(await proxyState.commitCandidate(handle, staged.value, base, () => true)).toEqual({ ok: true, value: undefined });
    });
    const output = await fs.readFile(file(), 'utf8');
    const config = JSON.parse(output);
    expect(config.providers.kimi).toEqual({});
    expect(config.limits).toEqual({ marker: true });
    expect(Object.keys(config.modelRedirects)).toEqual([...Object.keys(userRules), 'devflow-a', 'devflow-z']);
    expect(config.modelRedirects).toEqual({ ...userRules, 'devflow-a': codexRule, 'devflow-z': kimiRule });
    expect(await run(handle => proxyState.writeRoutingConfigHot(handle, next, proxyState.readRoutingBase(tmpDir))))
      .toEqual({ ok: true, value: { kind: 'unchanged' } });
    expect(await fs.readFile(file(), 'utf8')).toBe(output);
    expect(await proxyState.readRoutingRules(tmpDir)).toEqual({ ok: true, value: config.modelRedirects });
  });

  it.each(['', ', "modelRedirects": {}', ', "modelRedirects": [1]'])('keeps the untouched redirect member (%s)', async member => {
    const source = `{ "hints": {"notEnabled":"keep"}${member} }`;
    await fs.writeFile(file(), source);
    const devflowRedirects = member.endsWith('[1]') ? { 'devflow-a': kimiRule } : {};
    const result = await run(handle => proxyState.writeRoutingConfigHot(handle, {
      ...change, addBlocks: [], authFallbacks: {}, devflowRedirects,
    }, proxyState.readRoutingBase(tmpDir)));
    expect(result).toEqual({ ok: true, value: { kind: 'unchanged' } });
    expect(await fs.readFile(file(), 'utf8')).toBe(source);
  });

  it('refuses a user key in the hot redirect set without touching live bytes', async () => {
    await fs.writeFile(file(), existing);
    expect(await run(handle => proxyState.writeRoutingConfigHot(handle, {
      ...change, devflowRedirects: { opus: kimiRule },
    }, proxyState.readRoutingBase(tmpDir)))).toEqual({ ok: false, error: 'invalid-hot-change' });
    expect(await fs.readFile(file(), 'utf8')).toBe(existing);
    expect(await fs.readdir(tmpDir)).toEqual(['proxy-routing.json']);
  });

  it('refuses to stage new redirects after the lock is released', async () => {
    await fs.writeFile(file(), existing);
    const lock = await run(async handle => handle);
    expect(await proxyState.writeRoutingConfigHot(lock, { ...change, devflowRedirects: { 'devflow-a': kimiRule } },
      proxyState.readRoutingBase(tmpDir))).toEqual({ ok: false, error: 'lock-lost' });
    expect(await fs.readFile(file(), 'utf8')).toBe(existing);
  });

  it('retires only rules for the provider that loses its block', async () => {
    const modelRedirects = { ...userRules, 'devflow-a': kimiRule, 'devflow-b': codexRule };
    await fs.writeFile(file(), JSON.stringify({ providers: { kimi: {} }, modelRedirects }));
    expect(await run(handle => proxyState.applyExplicitBlockChange(handle, { remove: 'kimi' }, proxyState.readRoutingBase(tmpDir))))
      .toEqual({ ok: true, value: { kind: 'removed', retiredRules: 1 } });
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).toEqual({ providers: {}, modelRedirects: {
      ...modelRedirects, 'devflow-a': { ...kimiRule, enabled: false },
    } });
  });

  it.each([{ target: 'kimi:k2' }, kimiRule])('keeps the block for an enabled user rule: %j', async userRule => {
    const modelRedirects = { opus: userRule, 'devflow-a': kimiRule };
    const source = JSON.stringify({ providers: { kimi: {} }, modelRedirects });
    await fs.writeFile(file(), source);
    const message = 'Your routing rule opus uses Kimi. Remove or disable that rule, then run the command again.';
    expect(await run(handle => proxyState.applyExplicitBlockChange(handle, { remove: 'kimi' }, proxyState.readRoutingBase(tmpDir))))
      .toEqual({ ok: false, error: message });
    expect(await fs.readFile(file(), 'utf8')).toBe(source);
    expect(await run(handle => proxyState.applyExplicitBlockChange(handle, { remove: 'kimi', storedOff: true }, proxyState.readRoutingBase(tmpDir))))
      .toEqual({ ok: true, value: { kind: 'unchanged', warning: message, retiredRules: 1 } });
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).toEqual({ providers: { kimi: {} }, modelRedirects: {
      ...modelRedirects, 'devflow-a': { ...kimiRule, enabled: false },
    } });
  });

  it('refuses explicit provider removal after the base file changes', async () => {
    // Report the changed file before any conflict from the stale user rule.
    await fs.writeFile(file(), JSON.stringify({ providers: { kimi: {} }, modelRedirects: { opus: kimiRule } }));
    const replacement = '{ "providers": { "kimi": {}, "zai": {} }, "modelRedirects": {} }\n';
    const incoming = path.join(tmpDir, 'incoming');
    const result = await run(async handle => {
      const base = proxyState.readRoutingBase(tmpDir);
      await fs.writeFile(incoming, replacement);
      await fs.rename(incoming, file());
      return proxyState.applyExplicitBlockChange(handle, { remove: 'kimi' }, base);
    });

    expect(result).toEqual({ ok: false, error: 'live-changed' });
    expect(await fs.readFile(file(), 'utf8')).toBe(replacement);
  });

  it('removes only the explicit block and matching owned keys without a doctor', async () => {
    await fs.writeFile(file(), '{ "port": 5021, "providers": { "kimi": {}, "zai": {} }, "authFallbacks": { "kimi:owned": {"claudeModel":"opus"}, "kimi:edited": {"claudeModel":"haiku"}, "kimi:user": {"claudeModel":"sonnet"} } }');
    const owned = { 'kimi:owned': { claudeModel: 'opus' }, 'kimi:edited': { claudeModel: 'opus' } } as const;
    const outcome = await run(async handle => {
      expect(await claimOwned(handle, owned)).toMatchObject({ ok: true });
      return proxyState.applyExplicitBlockChange(handle, { remove: 'kimi' }, proxyState.readRoutingBase(handle.devflowDir));
    });
    expect(outcome).toEqual({ ok: true, value: { kind: 'removed' } });
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).toEqual({
      port: 5021, providers: { zai: {} }, authFallbacks: { 'kimi:edited': { claudeModel: 'haiku' }, 'kimi:user': { claudeModel: 'sonnet' } },
    });
    expect(readOwned(tmpDir)).toEqual({ kind: 'valid', map: {} });
  });

  it('restores ownership when the explicit removal cannot replace the live config', async () => {
    const owned = { 'kimi:owned': { claudeModel: 'opus' } } as const;
    const base = JSON.stringify({ port: 5021, providers: { kimi: {} }, authFallbacks: owned });
    await fs.writeFile(file(), base);
    await run(async handle => expect(await claimOwned(handle, owned)).toMatchObject({ ok: true }));
    const rename = fs.rename;
    let duringRename: ReturnType<typeof readOwned> | undefined;
    const io = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (to !== file()) return rename(from, to);
      duringRename = readOwned(tmpDir);
      throw new Error('inert fixture');
    });
    try {
      expect(await run(handle => proxyState.applyExplicitBlockChange(handle, { remove: 'kimi' }, proxyState.readRoutingBase(tmpDir))))
        .toEqual({ ok: false, error: 'write-failed' });
    } finally { io.mockRestore(); }

    expect(duringRename).toEqual({ kind: 'valid', map: {} });
    expect(await fs.readFile(file(), 'utf8')).toBe(base);
    expect(readOwned(tmpDir)).toEqual({ kind: 'valid', map: owned });
  });
});

describe('proxy URL classification', () => {
  it.each([
    ['http://127.0.0.1:5050', 'ours'],
    ['http://127.0.0.1:4141', 'ours-other-port'],
    ['https://gateway.example', 'foreign'],
    ['http://127.0.0.1:5050/', 'foreign'],
    [{ href: 'http://127.0.0.1:5050' }, 'absent'],
    [undefined, 'absent'],
  ])('classifies %j as %s', (url, state) => {
    expect(classifyProxyBaseUrl(url, 5050)).toBe(state);
  });
});

// ---------------------------------------------------------------------------
// readProxyState — ENOENT is not an error (TEST-2)
// ---------------------------------------------------------------------------

describe('readProxyState — missing file', () => {
  it('returns ok with enabled:false when proxy.json does not exist', async () => {
    const result = await readProxyState(tmpDir);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.enabled).toBe(false);
  });

  it('returns ok (not an error) for ENOENT — consistent with feature knowledge', async () => {
    const result = await readProxyState(tmpDir);
    // ENOENT must produce Ok, not Err
    expect(result.ok, 'ENOENT must map to Ok with default state, not an Err').toBe(true);
  });

  it('missing file returns correct default field values', async () => {
    const result = await readProxyState(tmpDir);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.version).toBe(1);
    expect(result.value.enabled).toBe(false);
    expect(result.value.port).toBe(DEFAULT_PROXY_PORT);
    expect(result.value.binPath).toBeNull();
    expect(result.value.configPath).toBeNull();
    expect(result.value.resolvedAt).toBeNull();
    expect(result.value.devflowVersion).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// readProxyState — read and parse errors (TEST-2)
// ---------------------------------------------------------------------------

describe('readProxyState — read and parse errors', () => {
  const readError = 'Cannot read the Devflow proxy state file.';
  const proxyJson = (dir: string) => path.join(dir, 'proxy.json');

  it.each([
    ['invalid JSON', '.', (dir: string) => fs.writeFile(proxyJson(dir), '{'),
      'Cannot parse the Devflow proxy state file.'],
    ['a directory at proxy.json', '.', (dir: string) => fs.mkdir(proxyJson(dir)), readError],
    ['a file over the read limit', '.', (dir: string) => fs.writeFile(proxyJson(dir), '{}'.padEnd(1024 * 1024 + 1)), readError],
    ['a file at the Devflow directory path', 'not-a-dir', (dir: string) => fs.writeFile(dir, 'x'), readError],
  ] as const)('returns a fixed error for %s', async (_input, subpath, arrange, error) => {
    const devflowDir = path.join(tmpDir, subpath);
    await arrange(devflowDir);
    expect(await readProxyState(devflowDir)).toStrictEqual({ ok: false, error });
  });

  it.each(['[]', '5'])('returns a fixed parse error for JSON root %s', async (content) => {
    await fs.writeFile(proxyJson(tmpDir), content);
    expect(await readProxyState(tmpDir)).toStrictEqual({
      ok: false,
      error: 'Cannot parse the Devflow proxy state file.',
    });
  });
});

describe('readRoutingProviders', () => {
  const routingConfig = () => path.join(tmpDir, 'proxy-routing.json');
  const defaults = { enabled: new Set(['codex']), turnedOff: new Set<string>() };

  it('defaults to Codex and does not create a missing config', async () => {
    expect(await readRoutingProviders(tmpDir)).toStrictEqual(defaults);
    expect(await fs.readdir(tmpDir)).toEqual([]);
  });

  it('adds only admitted provider blocks and leaves the config bytes intact', async () => {
    const content = JSON.stringify({
      providers: {
        cursor: { allowPaidModels: true }, kimi: {}, grok: {}, gemini: {}, codex: false,
        anthropic: {}, together: {}, Cursor: {}, unknown: {},
      },
    });
    await fs.writeFile(routingConfig(), content);

    expect(await readRoutingProviders(tmpDir)).toStrictEqual({
      enabled: new Set(['codex', 'grok', 'kimi']),
      turnedOff: new Set(),
    });
    expect(await fs.readFile(routingConfig(), 'utf-8')).toBe(content);
  });

  it.each([
    ['null', null], ['an array', []], ['a boolean', false], ['a string', 'enabled'],
  ] as const)('ignores a provider block with %s', async (_label, value) => {
    await fs.writeFile(routingConfig(), JSON.stringify({ providers: { devin: value, kimi: {} } }));

    expect(await readRoutingProviders(tmpDir)).toStrictEqual({
      enabled: new Set(['codex', 'kimi']),
      turnedOff: new Set(),
    });
  });

  it.each([{}, { custom: false }, { enabled: 'false' }])(
    'finds the GLM block regardless of its contents: %j', async (zai) => {
      await fs.writeFile(routingConfig(), JSON.stringify({ providers: { zai } }));

      expect(await readRoutingProviders(tmpDir)).toStrictEqual({
        enabled: new Set(['codex', 'zai']),
        turnedOff: new Set(),
      });
    },
  );

  it.each([
    ['malformed JSON', '{"providers":{"cursor":{"allowPaidModels":true}}'],
    ['a non-object root', '[{"providers":{"kimi":{}}}]'],
    ['a non-object providers field', '{"providers":[{"kimi":{}}]}'],
    ['no providers field', '{}'],
    ['a file over the read limit', '{"providers":{"gemini":{}}}'.padEnd(1024 * 1024 + 1)],
    ['malformed UTF-8', Buffer.concat([
      Buffer.from('{"providers":{"kimi":{}},"note":"'), Buffer.from([0xff]), Buffer.from('"}'),
    ])],
  ] as const)('defaults to Codex for %s', async (_label, content) => {
    await fs.writeFile(routingConfig(), content);
    expect(await readRoutingProviders(tmpDir)).toStrictEqual(defaults);
  });

  it('defaults to Codex when the config path is a directory', async () => {
    await fs.mkdir(routingConfig());
    expect(await readRoutingProviders(tmpDir)).toStrictEqual(defaults);
  });
});

// ---------------------------------------------------------------------------
// writeProxyState → readProxyState round-trip (TEST-2)
// ---------------------------------------------------------------------------

describe('recordTrustedEntries', () => {
  const nodePath = '/trusted/node';
  const cliPath = path.join(getPackageRoot(), 'dist', 'cli.js');
  const entry = path.join(path.dirname(cliPath), 'provider-session-start.js');

  it.each(['accepted', 'outside', 'sidecar link', 'writable ancestor', 'wrong owner', 'absent node'])(
    'records both paths or neither for %s', (kind) => {
      const selectedCli = kind === 'outside' ? '/other/dist/cli.js' : cliPath;
      const realpath = (file: string) => {
        if (file === '/node-alias' && kind === 'absent node') throw new Error('missing');
        if (file === '/node-alias') return nodePath;
        return file === '/cli-alias' ? selectedCli : file;
      };
      const lstat = (file: string) => ({
        uid: kind === 'wrong owner' && file === nodePath ? 987654321 : 0,
        mode: kind === 'writable ancestor' && file === '/trusted' ? 0o775 : 0o755,
        isFile: () => file === nodePath || file === selectedCli || (file === entry && kind !== 'sidecar link'),
        isDirectory: () => file !== nodePath && file !== selectedCli && file !== entry,
      });
      expect(proxyState.recordTrustedEntries({ node: '/node-alias', cli: '/cli-alias', realpath, lstat }))
        .toEqual(kind === 'accepted' ? { nodePath, cliPath } : { nodePath: null, cliPath: null });
    },
  );
});

describe('writeProxyState → readProxyState round-trip', () => {
  it('stores the recorded entries with private mode, also when replacing an old state', async () => {
    const file = path.join(tmpDir, 'proxy.json');
    await fs.writeFile(file, '{}', { mode: 0o644 });
    const entries = { nodePath: '/trusted/node', cliPath: '/trusted/dist/cli.js' };
    await writeProxyState(tmpDir, buildProxyState({
      enabled: true, port: 9090, binPath: null, configPath: null, devflowVersion: null, ...entries,
    }));
    expect(await readProxyState(tmpDir)).toMatchObject({ ok: true, value: entries });
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
  });
  it('preserves port, binPath, and configPath through a write-read cycle', async () => {
    const written = buildProxyState({
      enabled: true,
      port: 9090,
      binPath: '/usr/local/lib/node_modules/subswitch/dist/cli.js',
      configPath: `${tmpDir}/proxy-routing.json`,
      devflowVersion: '2.1.0',
      nodePath: null, cliPath: null,
    });

    const writeResult = await writeProxyState(tmpDir, written);
    expect(writeResult.ok, 'writeProxyState should succeed').toBe(true);

    const readResult = await readProxyState(tmpDir);
    expect(readResult.ok, 'readProxyState should succeed after write').toBe(true);
    if (!readResult.ok) return;

    const s = readResult.value;
    expect(s.enabled).toBe(true);
    expect(s.port).toBe(9090);
    expect(s.binPath).toBe('/usr/local/lib/node_modules/subswitch/dist/cli.js');
    expect(s.configPath).toBe(`${tmpDir}/proxy-routing.json`);
    expect(s.devflowVersion).toBe('2.1.0');
    expect(s.version).toBe(1);
    expect(typeof s.resolvedAt).toBe('string');
  });

  it('preserves enabled:false state through write-read cycle', async () => {
    const written = buildProxyState({
      enabled: false,
      port: 4141,
      binPath: null,
      configPath: null,
      devflowVersion: null,
      nodePath: null, cliPath: null,
    });

    await writeProxyState(tmpDir, written);
    const result = await readProxyState(tmpDir);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.enabled).toBe(false);
    expect(result.value.binPath).toBeNull();
  });
});

describe('isProxyEnabled', () => {
  it('reads a saved "enabled" as off on Windows, where routing does not work, and keeps the file', async () => {
    await writeProxyState(tmpDir, buildProxyState({
      enabled: true, port: 9090, binPath: null, configPath: null, devflowVersion: null, nodePath: null, cliPath: null,
    }));
    expect(await proxyState.isProxyEnabled(tmpDir, 'darwin')).toBe(true);
    expect(await proxyState.isProxyEnabled(tmpDir, 'linux')).toBe(true);
    expect(await proxyState.isProxyEnabled(tmpDir, 'win32')).toBe(false);
    expect(await readProxyState(tmpDir)).toMatchObject({ ok: true, value: { enabled: true } });
  });
});

// ---------------------------------------------------------------------------
// readProxyState — field-level tolerance (TEST-2)
// ---------------------------------------------------------------------------

describe('readProxyState — wrong-typed fields self-heal to defaults', () => {
  async function writeRaw(obj: Record<string, unknown>): Promise<void> {
    await fs.writeFile(
      path.join(tmpDir, 'proxy.json'),
      JSON.stringify(obj, null, 2) + '\n',
      'utf-8',
    );
  }

  it('enabled: non-boolean defaults to false', async () => {
    await writeRaw({ enabled: 'yes', port: 4141 });
    const result = await readProxyState(tmpDir);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.enabled).toBe(false);
  });

  it('port: string value defaults to DEFAULT_PROXY_PORT', async () => {
    await writeRaw({ enabled: false, port: 'not-a-number' });
    const result = await readProxyState(tmpDir);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.port).toBe(DEFAULT_PROXY_PORT);
  });

  it('port: negative number defaults to DEFAULT_PROXY_PORT', async () => {
    await writeRaw({ enabled: false, port: -1 });
    const result = await readProxyState(tmpDir);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.port).toBe(DEFAULT_PROXY_PORT);
  });

  it('binPath: non-string defaults to null', async () => {
    await writeRaw({ binPath: 42 });
    const result = await readProxyState(tmpDir);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.binPath).toBeNull();
  });

  it('unknown fields in stored JSON are ignored on read (AC-C5 prerequisite)', async () => {
    // A pre-existing proxy.json containing legacy fields (like models from the
    // 0.1.0 era) must load cleanly without throwing or returning an error.
    await writeRaw({ enabled: false, port: 4141, models: ['gpt-4.1', 'gpt-4.1-mini'] });
    const result = await readProxyState(tmpDir);
    expect(result.ok).toBe(true);
  });

  it('missing fields produce correct defaults', async () => {
    await writeRaw({});
    const result = await readProxyState(tmpDir);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.enabled).toBe(false);
    expect(result.value.port).toBe(DEFAULT_PROXY_PORT);
    expect(result.value.binPath).toBeNull();
    expect(result.value.configPath).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// buildRoutingConfigJson — port-only shape; user-set anthropic keys preserved (AC-C4)
// ---------------------------------------------------------------------------

describe('buildRoutingConfigJson — base behavior', () => {
  it('emits port with the correct value', () => {
    const json = buildRoutingConfigJson(4141);
    const obj = JSON.parse(json) as Record<string, unknown>;
    expect(obj.port).toBe(4141);
  });

  it('output ends with a trailing newline', () => {
    const json = buildRoutingConfigJson(4141);
    expect(json.endsWith('\n')).toBe(true);
  });

  it('port is a number in the emitted JSON, not a string', () => {
    const json = buildRoutingConfigJson(9090);
    const obj = JSON.parse(json) as Record<string, unknown>;
    expect(typeof obj.port).toBe('number');
    expect(obj.port).toBe(9090);
  });

  it('output is valid pretty-printed JSON', () => {
    const json = buildRoutingConfigJson(4141);
    expect(() => JSON.parse(json)).not.toThrow();
  });

  it('emits no anthropic block when no existing config is supplied (relay default governs)', () => {
    const obj = JSON.parse(buildRoutingConfigJson(4141)) as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(obj, 'anthropic')).toBe(false);
  });

  it('only emits allowed top-level keys (strictObject constraint D-EFR-4)', () => {
    const allowed = new Set(['port', 'logLevel', 'anthropic', 'providers', 'limits']);
    const obj = JSON.parse(buildRoutingConfigJson(4141)) as Record<string, unknown>;
    for (const key of Object.keys(obj)) {
      expect(allowed.has(key), `unexpected top-level key: ${key}`).toBe(true);
    }
  });
});

describe('buildRoutingConfigJson — existing config preservation', () => {
  it('user-specified anthropic.connectTimeoutMs is preserved (relay default not injected)', () => {
    const existing = JSON.stringify({ port: 4141, anthropic: { connectTimeoutMs: 30_000 } });
    const obj = JSON.parse(buildRoutingConfigJson(4141, existing)) as Record<string, unknown>;
    const anthropic = obj.anthropic as Record<string, unknown>;
    expect(anthropic.connectTimeoutMs).toBe(30_000);
  });

  it('preserves other anthropic fields from existing config', () => {
    // maxUpstreamSockets is a live key in the pinned runtime's AnthropicSchema —
    // a preservation fixture has to use a shape the relay actually accepts, or it
    // pins behaviour that would break the relay at startup.
    const existing = JSON.stringify({ port: 4141, anthropic: { maxUpstreamSockets: 64 } });
    const obj = JSON.parse(buildRoutingConfigJson(4141, existing)) as Record<string, unknown>;
    const anthropic = obj.anthropic as Record<string, unknown>;
    expect(anthropic.maxUpstreamSockets).toBe(64);
    expect(Object.prototype.hasOwnProperty.call(anthropic, 'connectTimeoutMs')).toBe(false);
  });

  it('preserves logLevel from existing config', () => {
    const existing = JSON.stringify({ port: 4141, logLevel: 'debug' });
    const obj = JSON.parse(buildRoutingConfigJson(4141, existing)) as Record<string, unknown>;
    expect(obj.logLevel).toBe('debug');
  });

  it('preserves limits block from existing config', () => {
    const existing = JSON.stringify({ port: 4141, limits: { maxConcurrent: 10 } });
    const obj = JSON.parse(buildRoutingConfigJson(4141, existing)) as Record<string, unknown>;
    const limits = obj.limits as Record<string, unknown>;
    expect(limits.maxConcurrent).toBe(10);
  });

  it('strips exactly the pinned relay legacy keys from carried blocks (D-EFR-4)', () => {
    // All 11 paths from the pinned relay table. The top-level filter drops
    // codex and reasoningCache, so codex.models needs no separate strip rule.
    const legacy = {
      codex: { models: ['old-model'] },
      reasoningCache: {},
      anthropic: { streamIdleTimeoutMs: 60_000 },
      limits: {
        connectTimeoutMs: 5_000,
        maxConcurrentRequests: 8,
        maxBodyBytes: 10_485_760,
        maxUpstreamSockets: 128,
        streamIdleTimeoutMs: 30_000,
        requestTimeoutMs: 60_000,
        maxSseEventBytes: 65_536,
      },
    };
    const accepted = {
      port: 4141,
      anthropic: { connectTimeoutMs: 30_000, maxUpstreamSockets: 64 },
      limits: { maxBufferedBodyBytes: 10_485_760 },
      providers: { zai: {} },
    };
    const existing = JSON.stringify({
      ...legacy,
      ...accepted,
      anthropic: { ...legacy.anthropic, ...accepted.anthropic },
      limits: { ...legacy.limits, ...accepted.limits },
    });
    expect(JSON.parse(buildRoutingConfigJson(4141, existing))).toEqual(accepted);
  });

  // Keys that were valid under a previously pinned runtime and are registered legacy
  // keys in the current one — a hard startup error, not a warning. Carrying a user's own
  // proxy-routing.json forward across the upgrade must drop them, or the relay that the
  // ensure-proxy hook spawns dies on boot every session with no route back.
  it('strips anthropic.streamIdleTimeoutMs (removed in the pinned runtime)', () => {
    const existing = JSON.stringify({
      port: 4141,
      anthropic: { streamIdleTimeoutMs: 60_000, maxUpstreamSockets: 64 },
    });
    const obj = JSON.parse(buildRoutingConfigJson(4141, existing)) as Record<string, unknown>;
    const anthropic = obj.anthropic as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(anthropic, 'streamIdleTimeoutMs')).toBe(false);
    // Neighbouring valid keys survive the strip; no default is injected.
    expect(anthropic.maxUpstreamSockets).toBe(64);
    expect(Object.prototype.hasOwnProperty.call(anthropic, 'connectTimeoutMs')).toBe(false);
  });

  it('strips limits.maxConcurrentRequests (removed in the pinned runtime)', () => {
    const existing = JSON.stringify({
      port: 4141,
      limits: { maxConcurrentRequests: 8, maxConcurrent: 10 },
    });
    const obj = JSON.parse(buildRoutingConfigJson(4141, existing)) as Record<string, unknown>;
    const limits = obj.limits as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(limits, 'maxConcurrentRequests')).toBe(false);
    expect(limits.maxConcurrent).toBe(10);
  });

  it('strips limits.maxBodyBytes (renamed maxBufferedBodyBytes in the pinned runtime)', () => {
    const existing = JSON.stringify({
      port: 4141,
      limits: { maxBodyBytes: 10_485_760, maxConcurrent: 10 },
    });
    const obj = JSON.parse(buildRoutingConfigJson(4141, existing)) as Record<string, unknown>;
    const limits = obj.limits as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(limits, 'maxBodyBytes')).toBe(false);
    expect(limits.maxConcurrent).toBe(10);
  });

  it('preserves the current limits.maxBufferedBodyBytes spelling', () => {
    const existing = JSON.stringify({
      port: 4141,
      limits: { maxBufferedBodyBytes: 10_485_760 },
    });
    const obj = JSON.parse(buildRoutingConfigJson(4141, existing)) as Record<string, unknown>;
    const limits = obj.limits as Record<string, unknown>;
    expect(limits.maxBufferedBodyBytes).toBe(10_485_760);
  });

  it('strips limits.maxUpstreamSockets (moved to anthropic.maxUpstreamSockets in 0.4.0)', () => {
    const existing = JSON.stringify({
      port: 4141,
      limits: { maxUpstreamSockets: 128, maxBufferedBodyBytes: 10_485_760 },
    });
    const obj = JSON.parse(buildRoutingConfigJson(4141, existing)) as Record<string, unknown>;
    const limits = obj.limits as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(limits, 'maxUpstreamSockets')).toBe(false);
    expect(limits.maxBufferedBodyBytes).toBe(10_485_760);
  });

  it('strips limits.streamIdleTimeoutMs (moved to providers.codex.streamIdleTimeoutMs in 0.4.0)', () => {
    const existing = JSON.stringify({
      port: 4141,
      limits: { streamIdleTimeoutMs: 30_000, maxBufferedBodyBytes: 10_485_760 },
    });
    const obj = JSON.parse(buildRoutingConfigJson(4141, existing)) as Record<string, unknown>;
    const limits = obj.limits as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(limits, 'streamIdleTimeoutMs')).toBe(false);
    expect(limits.maxBufferedBodyBytes).toBe(10_485_760);
  });

  it('strips limits.requestTimeoutMs (moved to providers.codex.requestTimeoutMs in 0.4.0)', () => {
    const existing = JSON.stringify({
      port: 4141,
      limits: { requestTimeoutMs: 60_000, maxBufferedBodyBytes: 10_485_760 },
    });
    const obj = JSON.parse(buildRoutingConfigJson(4141, existing)) as Record<string, unknown>;
    const limits = obj.limits as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(limits, 'requestTimeoutMs')).toBe(false);
    expect(limits.maxBufferedBodyBytes).toBe(10_485_760);
  });

  it('strips limits.maxSseEventBytes (moved to providers.codex.maxSseEventBytes in 0.4.0)', () => {
    const existing = JSON.stringify({
      port: 4141,
      limits: { maxSseEventBytes: 65_536, maxBufferedBodyBytes: 10_485_760 },
    });
    const obj = JSON.parse(buildRoutingConfigJson(4141, existing)) as Record<string, unknown>;
    const limits = obj.limits as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(limits, 'maxSseEventBytes')).toBe(false);
    expect(limits.maxBufferedBodyBytes).toBe(10_485_760);
  });

  it('omits limits key from output when all sub-keys are stripped (mirrors anthropic omit-when-empty)', () => {
    const existing = JSON.stringify({
      port: 4141,
      limits: { maxUpstreamSockets: 128, streamIdleTimeoutMs: 30_000 },
    });
    const obj = JSON.parse(buildRoutingConfigJson(4141, existing)) as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(obj, 'limits')).toBe(false);
  });

  it('preserves providers block from existing config', () => {
    const existing = JSON.stringify({ port: 4141, providers: { openai: { baseUrl: 'https://api.openai.com' } } });
    const obj = JSON.parse(buildRoutingConfigJson(4141, existing)) as Record<string, unknown>;
    expect(obj.providers).toBeDefined();
  });

  it('strips unknown top-level keys not in the allowed set (strictObject constraint)', () => {
    const existing = JSON.stringify({ port: 4141, codex: { apiKey: 'x' }, logLevel: 'info' });
    const obj = JSON.parse(buildRoutingConfigJson(4141, existing)) as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(obj, 'codex')).toBe(false);
    expect(obj.logLevel).toBe('info');
  });

  it('carries only the Devflow routing keys from the relay config', () => {
    const supported = {
      port: 4141,
      logLevel: 'warn',
      anthropic: { connectTimeoutMs: 5_000 },
      providers: { codex: { aliases: { fast: 'gpt-6.2-sol' } } },
      limits: { maxBufferedBodyBytes: 1_048_576 },
    };
    const existing = JSON.stringify({
      ...supported,
      configVersion: 2,
      accessProfiles: {},
      routes: {},
      codexIngress: { enabled: true, claude: { enabled: true } },
    });

    expect(JSON.parse(buildRoutingConfigJson(4141, existing))).toEqual(supported);
  });

  it('port in output always reflects the authoritative devflow port, not the existing file', () => {
    const existing = JSON.stringify({ port: 9999, logLevel: 'warn' });
    const obj = JSON.parse(buildRoutingConfigJson(4141, existing)) as Record<string, unknown>;
    expect(obj.port).toBe(4141);
  });

  it('malformed existing content falls back cleanly — no throw, port-only config emitted', () => {
    expect(() => buildRoutingConfigJson(4141, '{ bad json !!!')).not.toThrow();
    const obj = JSON.parse(buildRoutingConfigJson(4141, '{ bad json !!!')) as Record<string, unknown>;
    expect(obj.port).toBe(4141);
    expect(Object.prototype.hasOwnProperty.call(obj, 'anthropic')).toBe(false);
  });

  it('undefined existingContent falls back to port-only config', () => {
    const obj = JSON.parse(buildRoutingConfigJson(4141, undefined)) as Record<string, unknown>;
    expect(obj.port).toBe(4141);
    expect(Object.prototype.hasOwnProperty.call(obj, 'anthropic')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// AC-C5: pre-existing proxy.json with models loads cleanly; key absent after write
// ---------------------------------------------------------------------------

describe('AC-C5 — proxy.json with legacy models field', () => {
  it('loads cleanly when proxy.json contains a models key from the 0.1.0 era', async () => {
    // Simulate a proxy.json written by the old 0.1.0 code that included models:[].
    await fs.writeFile(
      path.join(tmpDir, 'proxy.json'),
      JSON.stringify({
        version: 1,
        enabled: false,
        port: 4141,
        binPath: null,
        configPath: null,
        models: ['gpt-4.1', 'gpt-4.1-mini'],
        resolvedAt: null,
        devflowVersion: null,
      }, null, 2) + '\n',
      'utf-8',
    );

    const result = await readProxyState(tmpDir);
    expect(result.ok, 'readProxyState must succeed even with legacy models key').toBe(true);
  });

  it('models key is absent from the next write (tolerant parse + clean write)', async () => {
    // Write a legacy proxy.json with models
    await fs.writeFile(
      path.join(tmpDir, 'proxy.json'),
      JSON.stringify({ version: 1, enabled: false, port: 4141, binPath: null,
        configPath: null, models: ['gpt-4.1'], resolvedAt: null, devflowVersion: null }, null, 2) + '\n',
      'utf-8',
    );

    // Read (tolerant), then write back via buildProxyState
    const readResult = await readProxyState(tmpDir);
    expect(readResult.ok).toBe(true);
    if (!readResult.ok) return;

    const newState = buildProxyState({
      enabled: readResult.value.enabled,
      port: readResult.value.port,
      binPath: readResult.value.binPath,
      configPath: readResult.value.configPath,
      devflowVersion: readResult.value.devflowVersion,
      nodePath: null, cliPath: null,
    });
    await writeProxyState(tmpDir, newState);

    // Re-read the raw JSON to confirm models is absent
    const raw = JSON.parse(await fs.readFile(path.join(tmpDir, 'proxy.json'), 'utf-8')) as Record<string, unknown>;
    expect('models' in raw).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// AC-S4: RUNTIME_VERSION_RE rejects path-traversal and length-limit violators
// ---------------------------------------------------------------------------

describe('RUNTIME_VERSION_RE — version string validation (AC-S4)', () => {
  it.each([
    ['../../etc/x', false, 'path traversal attempt (slash not in charset)'],
    ['a'.repeat(33), false, '33-char string exceeds 32-char limit'],
    ['', false, 'empty string'],
    ['version with space', false, 'space not in charset'],
    ['v1.0@bad', false, '@ not in charset'],
    ['0.2.0', true, 'plain semver'],
    ['1.0.0-alpha', true, 'semver with hyphen'],
    ['v1.2.3+build', true, 'semver with plus'],
    ['a'.repeat(32), true, 'exactly 32 chars (at limit)'],
    ['1', true, 'single digit'],
  ])('RUNTIME_VERSION_RE.test("%s") === %s (%s)', (v, expected) => {
    expect(RUNTIME_VERSION_RE.test(v)).toBe(expected);
  });
});

// ---------------------------------------------------------------------------
// FIX 2 (issue #313): proxyJsonExists — D-STRIP-1 gate discriminator
//
// readProxyState() returns Ok(defaultState) on ENOENT — callers cannot use its
// success to prove proxy.json exists. proxyJsonExists() is the correct gate for
// stripping managed env vars: strip only when the file exists (proving devflow
// previously wrote it).
// ---------------------------------------------------------------------------

describe('proxyJsonExists — FIX 2 (issue #313)', () => {
  it('returns false when proxy.json does not exist', async () => {
    const result = await proxyJsonExists(tmpDir);
    expect(result).toBe(false);
  });

  it('returns true when proxy.json exists (even with only a port)', async () => {
    await fs.writeFile(path.join(tmpDir, 'proxy.json'), JSON.stringify({ port: DEFAULT_PROXY_PORT }));
    const result = await proxyJsonExists(tmpDir);
    expect(result).toBe(true);
  });

  it('returns true for a full proxy.json written by writeProxyState', async () => {
    const state = buildProxyState({
      enabled: true, port: DEFAULT_PROXY_PORT, binPath: '/path/relay.js', configPath: '/path/config.json',
      devflowVersion: '0.2.0', nodePath: null, cliPath: null,
    });
    await writeProxyState(tmpDir, state);
    const result = await proxyJsonExists(tmpDir);
    expect(result).toBe(true);
  });

  it('returns true even when the file contains malformed JSON (file-exists ≠ valid JSON)', async () => {
    await fs.writeFile(path.join(tmpDir, 'proxy.json'), 'not-valid-json{{');
    const result = await proxyJsonExists(tmpDir);
    expect(result).toBe(true);
  });

  it('returns false when devflowDir itself does not exist', async () => {
    const nonexistent = path.join(tmpDir, 'does-not-exist');
    const result = await proxyJsonExists(nonexistent);
    expect(result).toBe(false);
  });

  it('discriminates absent-file from Ok(defaultState) returned by readProxyState', async () => {
    // readProxyState() returns Ok({enabled:false,port:DEFAULT_PROXY_PORT,...}) on ENOENT,
    // which is indistinguishable from a file present with those exact values.
    // proxyJsonExists() must correctly report false for the absent-file case.
    const readResult = await readProxyState(tmpDir);
    expect(readResult.ok).toBe(true); // readProxyState returns Ok even on ENOENT
    if (readResult.ok) {
      expect(readResult.value.port).toBe(DEFAULT_PROXY_PORT); // same as a real file with default port
    }
    // proxyJsonExists is the correct discriminator — file is absent
    const exists = await proxyJsonExists(tmpDir);
    expect(exists).toBe(false);
  });
});

describe('provider off key', () => {
  const file = () => path.join(tmpDir, 'proxy-routing.json');
  const odd = '{ "port" :  5021, "providers": { "devin": { "binaryPath" :   "/opt/a devin" } , "cursor" : { "allowPaidModels" : false } }, "limits": {  "maxConcurrentRequests": 1 } }\n';
  const devinRule = { ...kimiRule, fallbacks: [{ target: 'devin:swe' }] };

  async function run<T>(work: (handle: import('../src/core/proxy-update-lock.js').ProxyUpdateLock) => Promise<T>) {
    const result = await withProxyUpdateLock(tmpDir, { wait: 'none' }, work);
    if (!result.ok) throw new Error(result.error);
    return result.value;
  }
  const off = (id: 'agy' | 'devin' | 'zai', storedOff?: true) => run(handle => proxyState.applyExplicitBlockChange(handle,
    storedOff ? { remove: id, storedOff } : { remove: id }, proxyState.readRoutingBase(tmpDir)));
  const turnOn = (id: 'agy' | 'devin' | 'zai') => run(handle =>
    proxyState.applyExplicitBlockChange(handle, { turnOn: id }, proxyState.readRoutingBase(tmpDir)));
  const providers = async () => JSON.parse(await fs.readFile(file(), 'utf8')).providers;

  it.each(['agy', 'devin'] as const)('writes the %s off into a new file of mode 0600', async id => {
    expect(await off(id)).toEqual({ ok: true, value: { kind: 'switched' } });
    expect(await providers()).toEqual({ [id]: { enabled: false } });
    expect((await fs.stat(file())).mode & 0o777).toBe(0o600);
  });

  it('keeps each other key and its bytes when it sets the key', async () => {
    await fs.writeFile(file(), odd);
    expect(await off('devin')).toEqual({ ok: true, value: { kind: 'switched' } });
    const text = await fs.readFile(file(), 'utf8');
    for (const kept of ['"port" :  5021', '"binaryPath" :   "/opt/a devin"', '"cursor" : { "allowPaidModels" : false }',
      '"limits": {  "maxConcurrentRequests": 1 }']) expect(text).toContain(kept);
    expect(await providers()).toMatchObject({ devin: { binaryPath: '/opt/a devin', enabled: false } });
  });

  it.each(['{"port":5021}', '{"port":5021,"providers":{"kimi":{}}}', '{"providers":{"agy":{"enabled":true}}}'])(
    'creates the block or sets the key in %s', async source => {
      await fs.writeFile(file(), source);
      expect(await off('agy')).toEqual({ ok: true, value: { kind: 'switched' } });
      expect((await providers()).agy).toEqual({ enabled: false });
    });

  it.each([
    ['providers null', '{"providers":null}'], ['providers array', '{"providers":[]}'],
    ['a null block', '{"providers":{"devin":null}}'], ['an array block', '{"providers":{"devin":[]}}'],
  ])('refuses %s and keeps the bytes for off and on', async (_name, source) => {
    await fs.writeFile(file(), source);
    expect(await off('devin')).toEqual({ ok: false, error: 'invalid-config' });
    expect(await turnOn('devin')).toEqual({ ok: false, error: 'invalid-config' });
    expect(await fs.readFile(file(), 'utf8')).toBe(source);
  });

  it('removes the zai block and keeps a zai off with no block unchanged', async () => {
    await fs.writeFile(file(), '{"providers":{"zai":{"region":"global"},"kimi":{}}}');
    expect(await off('zai')).toEqual({ ok: true, value: { kind: 'removed' } });
    expect(await providers()).toEqual({ kimi: {} });
    expect(await off('zai')).toEqual({ ok: true, value: { kind: 'unchanged' } });
  });

  it.each(['providers null', 'providers array'])('refuses a zai off with %s', async name => {
    const source = name === 'providers null' ? '{"providers":null}' : '{"providers":[]}';
    await fs.writeFile(file(), source);
    expect(await off('zai')).toEqual({ ok: false, error: 'invalid-config' });
    expect(await fs.readFile(file(), 'utf8')).toBe(source);
  });

  it.each(['agy', 'devin', 'zai'] as const)('removes the off key of %s and then the empty block', async id => {
    await fs.writeFile(file(), `{"providers":{"${id}":{"enabled":false},"kimi":{}}}`);
    expect(await turnOn(id)).toEqual({ ok: true, value: { kind: 'switched' } });
    expect(await providers()).toEqual({ kimi: {} });
  });

  it('keeps the other keys of the block when it removes the off key', async () => {
    await fs.writeFile(file(), '{"providers":{"devin":{ "binaryPath" :   "/opt/a devin" , "enabled": false }}}');
    expect(await turnOn('devin')).toEqual({ ok: true, value: { kind: 'switched' } });
    expect(await fs.readFile(file(), 'utf8')).toContain('"binaryPath" :   "/opt/a devin"');
    expect(await providers()).toEqual({ devin: { binaryPath: '/opt/a devin' } });
  });

  it.each([
    '{"providers":{"agy":{"enabled":true}}}', '{ "providers": { "agy": {} } }', '{ "providers": {} }',
    '{ "port": 5021 }', '{"providers":{"agy":{"enabled":"false"}}}',
  ])('changes no byte on turn-on of %s', async source => {
    await fs.writeFile(file(), source);
    expect(await turnOn('agy')).toEqual({ ok: true, value: { kind: 'unchanged' } });
    expect(await fs.readFile(file(), 'utf8')).toBe(source);
  });

  it('does not create a file on turn-on', async () => {
    expect(await turnOn('agy')).toEqual({ ok: true, value: { kind: 'unchanged' } });
    expect(await fs.readdir(tmpDir)).toEqual([]);
  });

  it('changes no byte on a second off', async () => {
    await fs.writeFile(file(), odd);
    await off('devin');
    const after = await fs.readFile(file(), 'utf8');
    const { ino } = await fs.stat(file());
    expect(await off('devin')).toEqual({ ok: true, value: { kind: 'unchanged' } });
    expect(await fs.readFile(file(), 'utf8')).toBe(after);
    expect((await fs.stat(file())).ino).toBe(ino);
  });

  it('refuses an explicit off for a user rule, and writes the stored off with a warning', async () => {
    const source = JSON.stringify({ modelRedirects: { opus: devinRule, 'devflow-a': devinRule } });
    await fs.writeFile(file(), source);
    const message = 'Your routing rule opus uses Devin. Remove or disable that rule, then run the command again.';
    expect(await off('devin')).toEqual({ ok: false, error: message });
    expect(await fs.readFile(file(), 'utf8')).toBe(source);
    expect(await off('devin', true)).toEqual({ ok: true, value: { kind: 'switched', warning: message, retiredRules: 1 } });
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).toEqual({
      modelRedirects: { opus: devinRule, 'devflow-a': { ...devinRule, enabled: false } },
      providers: { devin: { enabled: false } },
    });
  });

  it.each([
    ['off', () => ({ remove: 'devin' as const }), '{"providers":{"devin":{}}}'],
    ['turn-on', () => ({ turnOn: 'devin' as const }), '{"providers":{"devin":{"enabled":false}}}'],
  ])('refuses a changed file and a failed write on %s', async (_name, change, source) => {
    const replacement = '{ "providers": { "devin": { "binaryPath": "x" } } }\n';
    await fs.writeFile(file(), source);
    const changed = await run(async handle => {
      const base = proxyState.readRoutingBase(tmpDir);
      await fs.writeFile(file(), replacement);
      return Reflect.apply(proxyState.applyExplicitBlockChange, undefined, [handle, change(), base]);
    });
    expect(changed).toEqual({ ok: false, error: 'live-changed' });
    expect(await fs.readFile(file(), 'utf8')).toBe(replacement);

    await fs.writeFile(file(), source);
    const io = vi.spyOn(fs, 'rename').mockRejectedValue(new Error('inert fixture'));
    try {
      expect(await run(handle => Reflect.apply(proxyState.applyExplicitBlockChange, undefined,
        [handle, change(), proxyState.readRoutingBase(tmpDir)]))).toEqual({ ok: false, error: 'write-failed' });
    } finally { io.mockRestore(); }
    expect(await fs.readFile(file(), 'utf8')).toBe(source);
  });

  it.each([
    { turnOn: 'kimi' }, { turnOn: 'codex' }, { turnOn: 'together' }, { turnOn: 'devin', extra: true },
    { turnOn: 'devin', remove: 'devin' },
  ])('refuses the turn-on change %j at the writer', async change => {
    const source = '{"providers":{"devin":{"enabled":false},"kimi":{"enabled":false}}}';
    await fs.writeFile(file(), source);
    expect(await run(handle => Reflect.apply(proxyState.applyExplicitBlockChange, undefined,
      [handle, change, proxyState.readRoutingBase(tmpDir)]))).toEqual({ ok: false, error: 'invalid-hot-change' });
    expect(await fs.readFile(file(), 'utf8')).toBe(source);
  });

  it('applies each saved off that needs the key, and no other one', async () => {
    await fs.writeFile(file(), '{"providers":{"kimi":{},"zai":{}}}');
    await fs.writeFile(path.join(tmpDir, 'proxy-providers.json'),
      '{"version":1,"providers":{"agy":"off","devin":"off","zai":"off","kimi":"off","codex":"off"}}', { mode: 0o600 });
    expect(await run(handle => proxyState.applySavedOffKeys(handle))).toEqual({ ok: true, value: [] });
    expect(await providers()).toEqual({ kimi: {}, agy: { enabled: false }, devin: { enabled: false } });
  });

  it('leaves the zai block when it applies only the offs that write the key', async () => {
    await fs.writeFile(file(), '{"providers":{"zai":{}}}');
    await fs.writeFile(path.join(tmpDir, 'proxy-providers.json'),
      '{"version":1,"providers":{"agy":"off","zai":"off"}}', { mode: 0o600 });
    expect(await run(handle => proxyState.applySavedOffKeys(handle, { keyOnly: true }))).toEqual({ ok: true, value: [] });
    expect(await providers()).toEqual({ zai: {}, agy: { enabled: false } });
  });

  it('warns that a user rule keeps a saved zai off from effect', async () => {
    await fs.writeFile(file(), JSON.stringify({ providers: { zai: {} }, modelRedirects: { opus: { target: 'zai:glm' } } }));
    await fs.writeFile(path.join(tmpDir, 'proxy-providers.json'), '{"version":1,"providers":{"zai":"off"}}', { mode: 0o600 });
    expect(await run(handle => proxyState.applySavedOffKeys(handle))).toEqual({ ok: true, value: [
      'Your routing rule opus uses GLM. Remove or disable that rule, then run the command again.'] });
    expect(await providers()).toEqual({ zai: {} });
  });

  it('needs no write through a link to a config that already turns each provider off', async () => {
    const target = path.join(tmpDir, 'linked-target');
    const source = '{"providers":{"agy":{"enabled":false},"devin":{"enabled":false}}}';
    await fs.writeFile(target, source);
    await fs.symlink(target, file());
    await fs.writeFile(path.join(tmpDir, 'proxy-providers.json'),
      '{"version":1,"providers":{"agy":"off","devin":"off","zai":"off"}}', { mode: 0o600 });
    expect(await run(handle => proxyState.applySavedOffKeys(handle))).toEqual({ ok: true, value: [] });
    for (const id of ['agy', 'devin', 'zai'] as const) expect(await off(id, true)).toEqual({ ok: true, value: { kind: 'unchanged' } });
    expect(await fs.readFile(target, 'utf8')).toBe(source);
  });

  it('names each provider that a linked config keeps on', async () => {
    const target = path.join(tmpDir, 'linked-target');
    await fs.writeFile(target, '{"providers":{"agy":{"enabled":false},"zai":{}}}');
    await fs.symlink(target, file());
    await fs.writeFile(path.join(tmpDir, 'proxy-providers.json'),
      '{"version":1,"providers":{"agy":"off","devin":"off","zai":"off"}}', { mode: 0o600 });
    expect(await run(handle => proxyState.applySavedOffKeys(handle))).toEqual({ ok: false,
      error: { kind: 'still-on', providers: [{ id: 'devin', error: 'linked-config' }, { id: 'zai', error: 'linked-config' }] } });
  });

  it.each([{ keyOnly: false }, { keyOnly: true }])('fails, and writes nothing, when it cannot read the saved modes (%o)', async options => {
    await fs.writeFile(path.join(tmpDir, 'proxy-providers.json'), '{', { mode: 0o600 });
    expect(await run(handle => proxyState.applySavedOffKeys(handle, options)))
      .toEqual({ ok: false, error: { kind: 'unreadable-settings', reason: 'invalid' } });
    await expect(fs.stat(file())).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('keeps the user-rule warning for a provider that the config already turns off', async () => {
    const source = JSON.stringify({ providers: { devin: { enabled: false } }, modelRedirects: { opus: devinRule } });
    await fs.writeFile(file(), source);
    expect(await off('devin', true)).toEqual({ ok: true, value: { kind: 'unchanged',
      warning: 'Your routing rule opus uses Devin. Remove or disable that rule, then run the command again.' } });
    expect(await fs.readFile(file(), 'utf8')).toBe(source);
  });

  it.each([true, undefined])('keeps the user-rule warning through a link to a config that says off (stored %s)', async storedOff => {
    const target = path.join(tmpDir, 'linked-target');
    const source = JSON.stringify({ providers: { devin: { enabled: false } }, modelRedirects: { opus: devinRule } });
    await fs.writeFile(target, source);
    await fs.symlink(target, file());
    expect(await off('devin', storedOff)).toEqual({ ok: true, value: { kind: 'unchanged',
      warning: 'Your routing rule opus uses Devin. Remove or disable that rule, then run the command again.' } });
    expect(await fs.readFile(target, 'utf8')).toBe(source);
  });

  it.each(['on', 'absent'])('writes nothing for a saved %s', async kind => {
    if (kind === 'on') await fs.writeFile(path.join(tmpDir, 'proxy-providers.json'),
      '{"version":1,"providers":{"agy":"on"}}', { mode: 0o600 });
    expect(await run(handle => proxyState.applySavedOffKeys(handle))).toEqual({ ok: true, value: [] });
    await expect(fs.stat(file())).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('tries each saved off and names each provider that stays on', async () => {
    await fs.writeFile(file(), '{"providers":{"agy":null}}');
    await fs.writeFile(path.join(tmpDir, 'proxy-providers.json'),
      '{"version":1,"providers":{"agy":"off","devin":"off"}}', { mode: 0o600 });
    expect(await run(handle => proxyState.applySavedOffKeys(handle)))
      .toEqual({ ok: false, error: { kind: 'still-on', providers: [{ id: 'agy', error: 'invalid-config' }] } });
    expect(await providers()).toEqual({ agy: null, devin: { enabled: false } });
  });

  it.each(['agy', 'devin', 'zai'])('reads a %s block with enabled false as off', async id => {
    await fs.writeFile(file(), `{"providers":{"${id}":{"enabled":false},"kimi":{"enabled":false},"cursor":{"enabled":false}}}`);
    expect(await readRoutingProviders(tmpDir)).toStrictEqual({
      enabled: new Set(['codex', 'kimi']), turnedOff: new Set([id]),
    });
    expect(proxyState.inspectRoutingBase(proxyState.readRoutingBase(tmpDir))).toMatchObject({ ok: true, value: {
      enabled: new Set(['codex', 'kimi']), turnedOff: new Set([id]),
    } });
  });
});
