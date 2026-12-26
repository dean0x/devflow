import { modelCatalog, modelRow } from './fixtures/model-catalog.js';
import * as identity from '../src/core/relay-identity.js';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { reapplyAgentMappingLocked } from '../src/core/agent-models.js';
import { OVERRIDE_FILE, readOverride, withBlockOff } from '../src/core/proxy-providers-override.js';
import { withProxyUpdateLock } from '../src/core/proxy-update-lock.js';
import { buildPickerAxes } from '../src/cli/agents-view/state.js';
import { deriveFallbackRules } from '../src/core/fallback-rules.js';
import { PROVIDER_STATE_FILE, readProviderState } from '../src/core/provider-state-file.js';
import { PINNED_RELAY_VERSION, parseDoctorJson } from '../src/core/doctor-json.js';
import {
  buildAuthFallbacks, buildNoticeItems, buildProviderView, decideAdd, decideDelivery, decideMode, decideOutputs,
  normalizeEvidence, providerSignInLabel, readProviderView, renderNotice, type Evidence, type ProviderContext, type ProviderView,
} from '../src/core/provider-fallback.js';
import { PROVIDER_STATE_MAX_AGE_MS, type ProviderStateRead } from '../src/core/provider-state-file.js';
import { FALLBACK_RANK, type RoutingProviderId } from '../src/core/routing-providers.js';
import { AGENT_CONFIG } from './fixtures/agent-config.js';

const now = Date.UTC(2026, 11, 1);
const signedIn = { state: 'signed_in', expiresAt: null, renewable: false } as const;
const signedOut = { ...signedIn, state: 'signed_out' } as const;
const notChecked = { ...signedIn, state: 'not_checked' } as const;
type ValidStateRead = Extract<ProviderStateRead, { kind: 'valid' }>;
const cached = (resultAt = now, row: Omit<ValidStateRead['value']['providers'][number], 'id' | 'active'> = signedIn): ValidStateRead => ({
  kind: 'valid', value: { schema: 1, resultAt, checkStatus: 'ok', pendingSince: null, providers: [{ id: 'kimi', active: true, ...row }] },
});
function run(rows: readonly unknown[], context: 'refresh' | 'explicit' = 'refresh'): ProviderContext {
  const parsed = parseDoctorJson(Buffer.from(JSON.stringify({ schema: 1, version: '0.14.0', providers: rows })), 0);
  return { kind: context, result: parsed.ok ? parsed.value : null, relay: 'capable' };
}
const reader = (snapshot: ProviderStateRead): ProviderContext => ({ kind: 'reader', snapshot });
const committed = new Set<RoutingProviderId>(['kimi']);
const empty = new Set<RoutingProviderId>();
const absent = { kind: 'absent' } as const;
const unknown = { kind: 'unknown', validRow: true } as const;
const ok = { kind: 'ok', validRow: true } as const;
const problem = { kind: 'problem', validRow: true } as const;

it.each([
  ['E1', { kind: 'refresh', result: null, relay: 'absent' }, 'norun'],
  ['E2', reader(cached(now - PROVIDER_STATE_MAX_AGE_MS)), 'nodata'],
  ['E3', run([]), 'unknown'],
  ['E4', run([{ id: 'kimi', ...signedIn, expiresAt: new Date(now - 1).toISOString() }]), 'problem'],
  ['E4 reader', reader(cached(now, { ...signedIn, expiresAt: new Date(now - 1).toISOString() })), 'problem'],
  ['E5', run([{ id: 'kimi', ...signedOut }]), 'problem'],
  ['E6', reader(cached()), 'ok'],
  ['E7', run([{ id: 'kimi', ...signedIn, state: 'unknown' }]), 'unknown'],
  ['E8', run([{ id: 'kimi', ...notChecked }]), 'not_checked'],
] satisfies readonly [string, ProviderContext, Evidence['kind']][])('normalizes %s once', (_row, context, expected) => {
  expect(normalizeEvidence('kimi', context, now).kind).toBe(expected);
});

it.each([
  ['M1', 'together', { kind: 'unreadable', reason: 'mode' }, false, 'never', 'policy'],
  ['M1 with a saved Gemini mode', 'gemini', { kind: 'valid', map: { gemini: 'on' } }, true, 'never', 'policy'],
  ['M2', 'kimi', { kind: 'unreadable', reason: 'mode' }, true, 'unknown', 'unreadable'],
  ['M3', 'kimi', { kind: 'valid', map: { kimi: 'off' } }, true, 'off', 'stored'],
  ['M4', 'kimi', { kind: 'valid', map: { kimi: 'on' } }, false, 'on', 'stored'],
  ['M5', 'kimi', absent, true, 'auto', 'default'],
  ['M6', 'codex', absent, false, 'auto', 'default'],
] as const)('uses %s with its mode source', (_row, id, override, _blockPresent, mode, source) => {
  expect(decideMode(id, override)).toEqual({ mode, source });
});

it.each([
  ['X1', 'codex', false, 'auto', ok, null],
  ['X1', 'together', false, 'never', ok, null],
  ['X2', 'kimi', true, 'auto', ok, null],
  ['X3', 'kimi', false, 'off', ok, null],
  ['X3', 'kimi', false, 'unknown', ok, null],
  ['X4', 'kimi', false, 'on', { kind: 'norun' }, null],
  ['X5', 'kimi', false, 'on', { kind: 'unknown', validRow: false }, null],
  ['X6', 'gemini', false, 'on', { kind: 'not_checked', validRow: true }, null],
  ['X6', 'kimi', false, 'on', unknown, null],
  ['X7 fresh auto', 'cursor', false, 'auto', ok, 'cursor'],
  ['X7 fresh on', 'cursor', false, 'on', ok, 'cursor'],
  ['X8', 'cursor', false, 'auto', problem, null],
  ['X9', 'kimi', false, 'on', { kind: 'nodata' }, null],
] as const)('applies add rule %s', (_row, id, block, mode, evidence, expected) => {
  expect(decideAdd(id, block, mode, evidence)).toBe(expected);
});

it.each([
  ['D1', 'old', { kind: 'none' }], ['D1', 'foreign', { kind: 'none' }], ['D1', 'unreadable', { kind: 'none' }],
  ['D3', 'absent', { kind: 'propose', addBlocks: ['cursor'] }], ['D3', 'capable', { kind: 'propose', addBlocks: ['cursor'] }],
] as const)('applies delivery rule %s to %s', (_row, relay, expected) => {
  expect(decideDelivery(relay, ['cursor'])).toEqual(expected);
});

it.each([
  ['O1', 'off', false, ok, false, 'default', 'hidden'],
  ['O2', 'never', false, ok, false, 'default', 'hidden'],
  ['O2 with an old block', 'never', true, ok, false, 'default', 'hidden'],
  ['O3', 'unknown', false, ok, false, 'default', 'hidden'],
  ['O4', 'unknown', true, problem, false, 'keep', 'unknown'],
  ['O5', 'on', true, problem, false, 'keep', 'problem'],
  ['O6', 'auto', true, ok, true, 'external', 'name'],
  ['O7', 'auto', true, unknown, false, 'keep', 'unknown'],
  ['O8', 'auto', true, { kind: 'nodata', segment: 'stale' }, false, 'keep', 'stale'],
  ['O8', 'auto', true, { kind: 'nodata', segment: 'checking' }, false, 'keep', 'checking'],
  ['O8', 'auto', true, { kind: 'nodata', segment: 'hidden' }, false, 'keep', 'hidden'],
] as const)('applies output rule %s', (_row, mode, active, evidence, usable, gate, segment) => {
  expect(decideOutputs(mode, active, evidence, true)).toMatchObject({ usable, gate, segment });
});

it.each([
  ['off and unknown', 'kimi', { kind: 'valid', map: { kimi: 'off' } }, unknown, false, 'default', null],
  ['Codex and unknown', 'codex', absent, unknown, false, 'keep', null],
  ['unreadable and problem', 'kimi', { kind: 'unreadable', reason: 'mode' }, problem, false, 'keep', null],
  ['auto and unknown', 'kimi', absent, unknown, false, 'keep', null],
  ['Gemini and not_checked', 'gemini', { kind: 'valid', map: { gemini: 'on' } }, { kind: 'not_checked', validRow: true }, false, 'default', null],
  ['on and missing', 'kimi', { kind: 'valid', map: { kimi: 'on' } }, { kind: 'unknown', validRow: false }, false, 'default', null],
] as const)('resolves %s in order', (_case, id, override, evidence, usable, gate, add) => {
  const block = id === 'kimi' && _case !== 'on and missing';
  const mode = decideMode(id, override).mode;
  expect(decideAdd(id, block, mode, evidence)).toBe(add);
  expect(decideOutputs(mode, block || id === 'codex', evidence, true)).toMatchObject({ usable, gate });
});

it.each([
  ['missing', []], ['duplicate', [{ id: 'cursor', ...notChecked }, { id: 'cursor', ...notChecked }]],
  ['malformed', [{ id: 'cursor', ...notChecked, renewable: 'no' }]],
] as const)(
  'does not add stored-on Cursor from a %s row', (_case, rows) => {
    const override = { kind: 'valid', map: { cursor: 'on' } } as const;
    const view = buildProviderView(true, override, empty, run(rows), now);
    expect(view.providers.cursor.evidence).toMatchObject({ kind: 'unknown', validRow: false });
    expect(view.delivery).toEqual({ kind: 'propose', addBlocks: [] });
  },
);

it.each([
  [signedOut, false, []], [signedIn, false, ['cursor']], [signedOut, true, ['kimi']],
] as const)('delivers eligible Cursor and Kimi adds independently', (cursor, kimi, addBlocks) => {
  const rows = [{ id: 'cursor', ...cursor }, { id: 'kimi', ...(kimi ? signedIn : signedOut) }];
  const view = buildProviderView(true, absent, empty, run(rows), now);
  expect(view.delivery).toEqual({ kind: 'propose', addBlocks });
  expect(view.providers.cursor).toMatchObject({ usable: false, gate: 'default' });
});

it('stops when disabled and marks an invalid refresh pending before any agent effect', () => {
  const override = { kind: 'valid', map: { kimi: 'on' } } as const;
  const context = { kind: 'refresh', result: null, relay: 'capable' } as const;
  expect(buildProviderView(false, override, committed, run([{ id: 'kimi', ...signedIn }]), now)).toMatchObject({
    phase: 'disabled', delivery: { kind: 'none' }, providers: { kimi: { usable: false, gate: 'default' } },
  });
  expect(buildProviderView(true, override, empty, context, now)).toMatchObject({
    phase: 'pending', delivery: { kind: 'none' }, providers: { kimi: { gate: 'default' } },
  });
  expect(buildProviderView(true, override, empty, reader(cached(0)), now).providers.kimi).toMatchObject({ usable: false, gate: 'default' });
  expect(buildProviderView(true, { kind: 'valid', map: { kimi: 'off' } }, committed, { ...context, kind: 'explicit' }, now))
    .toMatchObject({ phase: 'ready', delivery: { kind: 'none' }, providers: { kimi: { gate: 'default' } } });
});

it('keeps picker usability separate from restoration after sign-out', () => {
  const view = (snapshot: ProviderStateRead) => buildProviderView(true, absent, committed, reader(snapshot), now).providers.kimi;
  expect(view(cached(now, signedOut))).toMatchObject({ usable: false, gate: 'keep' });
  expect(view(cached(0, signedOut))).toMatchObject({ usable: false, gate: 'keep' });
  expect(view(absent)).toMatchObject({ usable: false, gate: 'keep' });
  expect(view(cached(now, notChecked))).toMatchObject({ usable: false, gate: 'keep' });
  expect(view(cached())).toMatchObject({ usable: false, gate: 'keep' });
});

it.each([
  ['0.14.0', true, 'identity'], ['0.15.0', true, 'capable'], ['0.16.0', true, 'capable'],
  ['0.15.0', false, 'unreadable'], ['0.13.9', true, 'old'],
] as const)('classifies %s with proof %s against a fixture pin', (version, proven, verdict) => {
  expect(identity.classifyRelayVersion(version, proven, '0.15.0')).toBe(verdict);
});

it.each(['ok', 'pending'] as const)('classifies expiry in a fresh %s snapshot', checkStatus => {
  const fresh = { ...cached().value, relayCapable: true } as const;
  const snapshot = (expiresAt: string | null): ProviderStateRead => ({ kind: 'valid', value: {
    ...fresh, ...(checkStatus === 'ok' ? { checkStatus, pendingSince: null } as const : { checkStatus, pendingSince: now } as const),
    providers: [{ id: 'kimi', active: true, ...signedIn, expiresAt }],
  } });
  const view = (expiresAt: string | null) => buildProviderView(true, absent, committed, reader(snapshot(expiresAt)), now);
  expect(view(null).authorized).toEqual(new Set(['kimi']));
  const expired = view(new Date(now).toISOString());
  expect(expired.authorized.size).toBe(0);
  expect(expired.providers.kimi).toMatchObject({ gate: 'keep', evidence: { kind: 'problem', state: 'expired' } });
});

it('shows checking and grants no authority for a pending snapshot with no rows', () => {
  const context = reader({ kind: 'valid', value: {
    ...cached().value, checkStatus: 'pending', pendingSince: now, providers: [], relayCapable: true,
  } });
  const view = buildProviderView(true, absent, committed, context, now);
  expect(view.providers.kimi).toMatchObject({
    active: true, evidence: { kind: 'nodata', segment: 'checking' }, segment: 'checking', gate: 'keep', usable: false,
  });
  expect(view.authorized).toEqual(new Set());
});

it.each(['auto', 'on'] as const)('gives active Kimi no authority with not_checked evidence in %s mode', mode => {
  const override = mode === 'auto' ? absent : { kind: 'valid', map: { kimi: mode } } as const;
  const context = reader({ kind: 'valid', value: { ...cached(now, notChecked).value, relayCapable: true } });

  const view = buildProviderView(true, override, committed, context, now);

  expect(view.providers.kimi).toMatchObject({
    active: true, mode, evidence: { kind: 'not_checked', validRow: true }, gate: 'keep', usable: false,
  });
  expect(view.usable.has('kimi')).toBe(false);
  expect(view.authorized.has('kimi')).toBe(false);
});

it('withdraws authority when pending rows age past the limit', () => {
  const resultAt = now - PROVIDER_STATE_MAX_AGE_MS - 1;
  const snapshot = reader({ kind: 'valid', value: {
    ...cached(resultAt).value, checkStatus: 'pending', pendingSince: now, relayCapable: true,
  } });
  const view = (at: number) => buildProviderView(true, absent, committed, snapshot, at);
  expect(view(resultAt + 1).authorized).toEqual(committed);
  expect(view(now).authorized.size).toBe(0);
  expect(view(now).providers.kimi).toMatchObject({ evidence: { kind: 'nodata', segment: 'stale' }, gate: 'keep' });
});

it('grants no authority from a malformed state file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'provider-invalid-state-'));
  try {
    writeFileSync(join(dir, 'proxy-provider-state.json'), '{"relayCapable":true,', { mode: 0o600 });
    const snapshot = readProviderState(dir, now);
    expect(snapshot.kind).toBe('invalid');
    const view = buildProviderView(true, absent, committed, reader(snapshot), now);
    expect(view.authorized.size).toBe(0);
    expect(view.providers.kimi).toMatchObject({ evidence: { kind: 'nodata', segment: 'hidden' }, gate: 'keep' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it('adds no auth fallback for a mismatched or unproven pair', () => {
  const catalog = modelCatalog([modelRow('cursor', 'grok')]);
  const providers = new Set<RoutingProviderId>(['cursor']);
  const rows = [
    { model: 'cursor:opus', provider: 'kimi', shippedDefault: 'opus' },
    { model: 'custom', provider: 'cursor', shippedDefault: 'opus' },
    { model: 'grok', provider: 'cursor', shippedDefault: 'haiku' },
  ];
  expect(buildAuthFallbacks(providers, rows, catalog, absent)).toEqual({});
  expect(buildAuthFallbacks(providers, rows, catalog, absent, PINNED_RELAY_VERSION)).toEqual({ grok: { claudeModel: 'haiku' } });
});

const kimiCatalog = modelCatalog([modelRow('kimi', 'kimi-test')]);

const port = 49152;
const installedReview = '---\nname: Review\nmodel: sonnet\n---\nReview.\n';

function probeRelay(tcp: 'connected' | 'absent') {
  return identity.verifyRelayIdentity(port, {
    probeTcp: async () => tcp,
    httpGet: async () => ({ ok: true, value: JSON.stringify({
      name: 'subswitch', version: PINNED_RELAY_VERSION, pid: 42, nonce: 'a'.repeat(32),
    }) }),
  });
}

function seedKimiAgent(dir: string) {
  const file = join(dir, 'review.md');
  writeFileSync(file, installedReview);
  writeFileSync(join(dir, 'proxy.json'), JSON.stringify({ version: 1, enabled: true, port }));
  writeFileSync(join(dir, 'proxy-routing.json'), '{"providers":{"kimi":{}}}');
  writeFileSync(join(dir, 'agent-models.json'), '{"version":1,"agents":{"review":{"model":"kimi-test"}}}');
  const apply = (view?: ProviderView) => withProxyUpdateLock(dir, { wait: 'none' }, handle => reapplyAgentMappingLocked(handle, {
    devflowDir: dir, installDir: dir, proxyEnabled: true, catalog: kimiCatalog, view,
    includeAgent: name => name === 'review', shippedDefaults: { review: { model: 'sonnet' } },
  }));
  return { file, apply };
}

it.each(['auto', 'on'] as const)('hides families, prevents promotion, and rejects a new fallback with unknown evidence in %s mode', async mode => {
  const proof = await probeRelay('connected');
  vi.spyOn(identity, 'verifyRelayIdentity').mockResolvedValue(proof);
  const relay = identity.classifyLiveRelay(proof, '/installed', '/installed');
  const rules = (authorized: ReadonlySet<RoutingProviderId>) => deriveFallbackRules({
    authorized, proposedBlocks: committed, providerModes: { kimi: mode }, externalCatalog: kimiCatalog,
    claudeCatalog: { known: true, ids: new Set(['claude-sonnet-test']), aliasToId: new Map([['sonnet', 'claude-sonnet-test']]) },
    agentNames: ['review'], shippedDefaults: { review: { model: 'sonnet' } },
    mapping: { review: { fallback: ['kimi-test'] } }, installedSources: new Set(),
  });
  const dir = mkdtempSync(join(tmpdir(), 'provider-unknown-'));
  try {
    const { file, apply } = seedKimiAgent(dir);
    if (mode === 'on') writeFileSync(join(dir, OVERRIDE_FILE), '{"version":1,"providers":{"kimi":"on"}}', { mode: 0o600 });
    const override = readOverride(dir);
    const view = (state: 'unknown' | 'signed_in') => buildProviderView(true, override, committed,
      { ...run([{ id: 'kimi', ...signedIn, state }]), relay }, now);

    const denied = view('unknown');
    const attempt = await apply(denied);
    expect(readFileSync(file, 'utf8')).toBe(installedReview);
    expect(attempt).toMatchObject({ ok: true, value: { unchanged: ['review'], failed: [] } });
    expect(denied.providers.kimi).toMatchObject({ mode, active: true, evidence: { kind: 'unknown', validRow: true }, gate: 'keep' });
    expect(buildPickerAxes(kimiCatalog, denied.usable).providers).toEqual(['claude']);
    expect(rules(denied.authorized)).toEqual(expect.objectContaining({ rules: {}, agentSources: new Map() }));

    const allowed = view('signed_in');
    expect(await apply(allowed)).toMatchObject({ ok: true, value: { updatedModel: ['review'], failed: [] } });
    expect(readFileSync(file, 'utf8')).toBe(installedReview.replace('model: sonnet', 'model: kimi-test'));
    expect(buildPickerAxes(kimiCatalog, allowed.usable).models.get('kimi')).toContain('kimi-test');
    const planned = rules(allowed.authorized);
    expect(planned.rules[planned.agentSources.get('review') ?? '']?.fallbacks).toEqual([{ target: 'kimi:kimi-test' }]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it('permits no new routing with an absent relay on a different start path', () => {
  const relay = identity.classifyLiveRelay({ ok: false, error: 'absent' }, '/other', '/installed');
  const view = buildProviderView(true, absent, committed, { ...run([{ id: 'kimi', ...signedIn }]), kind: 'refresh', relay }, now);
  expect(view.delivery).toEqual({ kind: 'none' });
  expect(view.authorized.size).toBe(0);
  expect(view.providers.kimi.gate).toBe('keep');
});

it('does not promote from a fresh capable snapshot without current listener proof', async () => {
  const unavailable = await probeRelay('absent');
  const available = await probeRelay('connected');
  vi.spyOn(identity, 'verifyRelayIdentity').mockResolvedValueOnce(unavailable).mockResolvedValueOnce(available);
  const dir = mkdtempSync(join(tmpdir(), 'provider-capable-state-'));
  try {
    const { file, apply } = seedKimiAgent(dir);
    const snapshot = { ...cached(Date.now()).value, relayCapable: true };
    writeFileSync(join(dir, PROVIDER_STATE_FILE), JSON.stringify(snapshot), { mode: 0o600 });
    expect((await readProviderView(dir)).authorized).toEqual(committed);

    const denied = await apply();
    expect(readFileSync(file, 'utf8')).toBe(installedReview);
    expect(denied).toMatchObject({ ok: true, value: { unchanged: ['review'], failed: [] } });

    expect(await apply()).toMatchObject({ ok: true, value: { updatedModel: ['review'], failed: [] } });
    expect(readFileSync(file, 'utf8')).toBe(installedReview.replace('model: sonnet', 'model: kimi-test'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it('ignores the doctor enabled field and keeps valid Cursor not_checked evidence', () => {
  const override = { kind: 'valid', map: { cursor: 'on' } } as const;
  const view = (enabled: boolean) => buildProviderView(true, override, empty, run([{ id: 'cursor', ...notChecked, enabled }]), now);
  expect(view(true)).toEqual(view(false));
  expect(view(false).delivery).toEqual({ kind: 'propose', addBlocks: [] });
});

it('gives a stored-on Gemini no authority even with sign-in evidence', () => {
  const override = { kind: 'valid', map: { gemini: 'on' } } as const;
  const context = run([{ id: 'gemini', ...signedIn }]);
  const withoutBlock = buildProviderView(true, override, empty, context, now);
  const withBlock = buildProviderView(true, override, new Set(['gemini']), context, now);
  expect(withoutBlock.delivery).toEqual({ kind: 'propose', addBlocks: [] });
  expect(withBlock.authorized.has('gemini')).toBe(false);
  expect(withBlock.providers.gemini).toMatchObject({ mode: 'never', gate: 'default', usable: false });
});

it('rejects removed as an unknown doctor state, not sign-in evidence', () => {
  const context = run([{ id: 'gemini', ...signedIn, state: 'removed' }]);
  expect(normalizeEvidence('gemini', context, now)).toMatchObject({ kind: 'unknown', validRow: false, state: 'unknown' });
});

it('reads the committed blocks and stored choices without a write', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'provider-view-'));
  try {
    writeFileSync(join(dir, 'proxy.json'), '{"version":1,"enabled":true}', { mode: 0o600 });
    writeFileSync(join(dir, 'proxy-routing.json'), '{"providers":{"kimi":{},"gemini":{}}}', { mode: 0o600 });
    writeFileSync(join(dir, 'proxy-providers.json'), '{"version":1,"providers":{"codex":"on","gemini":"off"}}', { mode: 0o600 });
    writeFileSync(join(dir, 'proxy-provider-state.json'), JSON.stringify(cached().kind === 'valid' ? cached().value : {}), { mode: 0o600 });
    const before = readdirSync(dir);
    const view = await readProviderView(dir, now);
    expect(readOverride(dir)).toEqual({ kind: 'valid', map: { codex: 'on', gemini: 'off' } });
    expect(view.providers).toMatchObject({ codex: { mode: 'on', source: 'stored' }, gemini: { mode: 'never', source: 'policy' },
      kimi: { mode: 'auto', source: 'default', gate: 'keep' }, cursor: { mode: 'auto', source: 'default', usable: false } });
    expect(view.usable).toEqual(new Set());
    expect(readdirSync(dir)).toEqual(before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it('uses the exact saved name and the highest shipped default for all agents on it', () => {
  const catalog = modelCatalog([modelRow('kimi', 'saved-kimi', { resolvedId: 'kimi-id' })]);
  const rows = [{ model: 'saved-kimi', shippedDefault: 'sonnet' }, { model: 'saved-kimi', shippedDefault: 'opus' },
    { model: 'cursor:example', shippedDefault: 'haiku' }, { model: 'cursor:unranked', shippedDefault: 'fable' },
    { model: 'uncached', shippedDefault: 'opus' }] as const;
  const proposed = new Set<RoutingProviderId>(['kimi', 'cursor']);
  expect(buildAuthFallbacks(proposed, rows, catalog, absent)).toEqual({ 'saved-kimi': { claudeModel: 'opus' }, 'cursor:example': { claudeModel: 'haiku' } });
  expect(buildAuthFallbacks(proposed, rows, { known: false }, absent)).toEqual({ 'cursor:example': { claudeModel: 'haiku' } });
  expect(buildAuthFallbacks(empty, rows, catalog, absent)).toEqual({});
  expect(buildAuthFallbacks(proposed, rows, catalog, { kind: 'valid', map: { kimi: 'off' } })).toEqual({ 'cursor:example': { claudeModel: 'haiku' } });
  expect(buildAuthFallbacks(proposed, rows, catalog, { kind: 'unreadable', reason: 'mode' })).toEqual({});
});

it('ranks every shipped default, but not fable', () => {
  expect(FALLBACK_RANK).toEqual(['opus', 'sonnet', 'haiku']);
  for (const { model } of Object.values(AGENT_CONFIG)) expect(FALLBACK_RANK).toContain(model);
});

it('uses only authorized adds, model changes, and explicit off for bounded notices', () => {
  const items = buildNoticeItems({ committedAdds: new Set(['kimi', 'gemini']), authorized: new Set(['kimi']), writtenBack: { kimi: 2 }, onDefault: { cursor: 4, gemini: 8 },
    turnedOff: new Set(['cursor']) });
  expect(items).toEqual([{ provider: 'kimi', kind: 'turned-on', agents: 0 }, { provider: 'kimi', kind: 'written-back', agents: 2 },
    { provider: 'cursor', kind: 'fell-back', agents: 4 }]);
  const text = renderNotice(items);
  expect(text.split('\n')).toEqual([
    'Kimi is on. To turn it off, run devflow proxy --provider kimi --off.',
    'Kimi: The saved model is active for 2 agents. To turn it off, run devflow proxy --provider kimi --off.',
    'Cursor: 4 agents use their default model. Cursor is turned off.',
  ]);
  expect(text).not.toMatch(/restart|terms|allowPaidModels|proxy-routing\.json/);
});

it('renders only the first eight notice items', () => {
  const items = Array.from({ length: 20 }, (_, index) => ({ kind: 'written-back', provider: 'cursor', agents: index + 2 }) as const);
  expect(renderNotice(items).split('\n')).toEqual([2, 3, 4, 5, 6, 7, 8, 9].map(agents =>
    `Cursor: The saved model is active for ${agents} agents. To turn it off, run devflow proxy --provider cursor --off.`,
  ));
});

const relayRow = (id: string, state: string, program?: unknown) =>
  ({ id, state, expiresAt: null, renewable: false, ...(program === undefined ? {} : { program }) });

it.each([
  ['agy', 'not_checked', 'found', true],
  ['agy', 'not_checked', 'not_found', false],
  ['agy', 'not_checked', 'unknown', false],
  ['agy', 'not_checked', null, false],
  ['agy', 'signed_in', undefined, false],
  ['devin', 'signed_in', 'found', true],
  ['devin', 'signed_in', 'not_found', false],
  ['devin', 'signed_in', undefined, false],
  ['devin', 'signed_out', 'found', false],
  ['devin', 'not_checked', 'found', false],
  ['devin', 'unknown', 'found', false],
  ['zai', 'signed_in', undefined, true],
  ['zai', 'signed_out', undefined, false],
  ['zai', 'not_checked', 'found', false],
  ['zai', 'unknown', undefined, false],
] as const)('offers %s with state %s and program %s only by its own rule', (id, state, program, offered) => {
  const context = run([relayRow(id, state, program)]);
  const view = buildProviderView(true, absent, empty, context, now);
  expect(view.delivery).toEqual({ kind: 'propose', addBlocks: offered ? [id] : [] });
  expect(buildProviderView(true, absent, new Set([id]), context, now).authorized.has(id)).toBe(offered);
});

it.each([
  ['agy', 'installed', true],
  ['agy', 'not_checked', false],
  ['devin', 'signed_in', true],
  ['devin', 'not_checked', false],
  ['zai', 'signed_in', true],
] as const)('reads a saved %s row with state %s', (id, state, offered) => {
  const snapshot = cached();
  const saved: ProviderStateRead = { ...snapshot,
    value: { ...snapshot.value, relayCapable: true, providers: [{ id, active: true, ...signedIn, state }] } };
  const view = buildProviderView(true, absent, new Set([id]), reader(saved), now);
  expect(view.providers[id]).toMatchObject({ active: true, usable: offered });
});

it.each(['agy', 'devin', 'zai'] as const)('lets a saved off win over the proof for %s', async id => {
  const proof = relayRow(id, id === 'agy' ? 'not_checked' : 'signed_in', 'found');
  const off = { kind: 'valid', map: { [id]: 'off' } } as const;
  const view = buildProviderView(true, off, new Set([id]), run([proof]), now);
  expect(view.delivery).toEqual({ kind: 'propose', addBlocks: [] });
  expect(view.providers[id]).toMatchObject({ mode: 'off', usable: false, segment: 'hidden' });

  const dir = mkdtempSync(join(tmpdir(), 'provider-off-proof-'));
  try {
    const parsed = parseDoctorJson(Buffer.from(JSON.stringify({ schema: 1, version: '0.14.0', providers: [proof] })), 0);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    writeFileSync(join(dir, 'proxy.json'), '{"enabled":true,"port":49123}', { mode: 0o600 });
    const offered = async () => (await readProviderView(dir, now)).forPicker(now, true, parsed.value).offered.has(id);
    expect(await offered()).toBe(true);
    writeFileSync(join(dir, OVERRIDE_FILE), JSON.stringify({ version: 1, providers: { [id]: 'off' } }), { mode: 0o600 });
    expect(await offered()).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it('labels a proven Antigravity as installed and never as signed in', () => {
  const view = buildProviderView(true, absent, new Set(['agy']), run([relayRow('agy', 'signed_in', 'found')]), now);
  expect(providerSignInLabel('agy', view.providers.agy.evidence)).toBe('installed, sign-in not checked');
});

it.each(['agy', 'devin', 'zai'] as const)('gives %s no notice of any kind', id => {
  const provider = new Set<RoutingProviderId>([id]);
  expect(buildNoticeItems({ committedAdds: new Set([id]), authorized: provider, writtenBack: { [id]: 2 },
    onDefault: { [id]: 3 }, turnedOff: provider })).toEqual([]);
  const saved = (['turned-on', 'written-back', 'fell-back'] as const).map(kind => ({ kind, provider: id, agents: 1 }) as const);
  expect(renderNotice(saved)).toBe('');
});

it.each(['kimi', 'cursor'] as const)('keeps each kind of notice of %s', id => {
  const provider = new Set<RoutingProviderId>([id]);
  const items = buildNoticeItems({ committedAdds: new Set([id]), authorized: provider, writtenBack: { [id]: 2 },
    onDefault: { [id]: 3 }, turnedOff: provider });
  expect(items.map(item => item.kind)).toEqual(['turned-on', 'written-back', 'fell-back']);
  expect(renderNotice(items).split('\n')).toHaveLength(3);
});

const problemEvidence = (state: 'signed_out' | 'expired') => ({ kind: 'problem', validRow: true, state, ageMs: 0 }) as const;

it.each([
  ['found', { kind: 'ok', validRow: true, state: 'signed_in', ageMs: 0 }, 'key found', 'signed in'],
  ['missing', problemEvidence('signed_out'), 'no key', 'signed out'],
  ['expired', problemEvidence('expired'), 'key expired', 'sign-in expired'],
  ['unknown', { kind: 'unknown', validRow: true, state: 'unknown', ageMs: 0 }, 'key unknown', 'sign-in unknown'],
  ['stale', { kind: 'nodata', state: 'signed_in', ageMs: 0, segment: 'stale' }, 'key stale', 'sign-in stale'],
] as const)('labels a %s access as a key for GLM and as a sign-in for the others', (_name, evidence, key, signIn) => {
  expect(providerSignInLabel('zai', evidence)).toBe(key);
  expect(providerSignInLabel('codex', evidence)).toBe(signIn);
  expect(providerSignInLabel('devin', evidence)).toBe(signIn);
});

const threeModels = modelCatalog([['agy', 'hydrogen'], ['devin', 'opus'], ['zai', 'glm']]
  .map(([provider, name]) => modelRow(provider, name, { bareName: null, modelLine: `${provider}:${name}` })));
const proofRows = [relayRow('agy', 'not_checked', 'found'), relayRow('devin', 'signed_in', 'found'), relayRow('zai', 'signed_in')];
const noProofRows = [relayRow('agy', 'not_checked', 'not_found'), relayRow('devin', 'signed_out', 'found'), relayRow('zai', 'signed_out')];
const offConfig = { agy: { enabled: false }, devin: { enabled: false }, zai: { enabled: false } };

it.each([
  ['each proven provider', proofRows, {}, {}, ['agy:hydrogen', 'devin:opus', 'zai:glm']],
  ['no provider without proof', noProofRows, {}, {}, []],
  ['no provider with a saved off', proofRows, { agy: 'off', devin: 'off', zai: 'off' }, {}, []],
  ['no provider that the config turns off', proofRows, {}, offConfig, []],
] as const)('lists in the picker the models of %s', async (_name, rows, modes, providers, listed) => {
  const dir = mkdtempSync(join(tmpdir(), 'provider-picker-'));
  try {
    const parsed = parseDoctorJson(Buffer.from(JSON.stringify({ schema: 1, version: '0.14.0', providers: rows })), 0);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    writeFileSync(join(dir, 'proxy.json'), '{"enabled":true,"port":49123}', { mode: 0o600 });
    writeFileSync(join(dir, OVERRIDE_FILE), JSON.stringify({ version: 1, providers: modes }), { mode: 0o600 });
    writeFileSync(join(dir, 'proxy-routing.json'), JSON.stringify({ port: 49123, providers }), { mode: 0o600 });

    const view = (await readProviderView(dir, now)).forPicker(now, true, parsed.value);
    const picker = buildPickerAxes(threeModels, view.offered);

    expect([...picker.models].filter(([id]) => id !== 'claude').flatMap(([, lines]) => lines)).toEqual(listed);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it('makes only a Codex, Kimi or Cursor model a sign-in fallback source', () => {
  const rows = ['codex:sol', 'kimi:kimi-k2', 'cursor:example', 'agy:hydrogen', 'devin:opus', 'zai:glm']
    .map(model => ({ model, shippedDefault: 'sonnet' }));
  const proposed = new Set<RoutingProviderId>(['codex', 'kimi', 'cursor', 'agy', 'devin', 'zai']);
  expect(Object.keys(buildAuthFallbacks(proposed, rows, { known: false }, absent)))
    .toEqual(['codex:sol', 'kimi:kimi-k2', 'cursor:example']);
});

it.each([
  ['auto', { kind: 'absent' }], ['stored on', { kind: 'valid', map: { devin: 'on' } }],
  ['unreadable', { kind: 'unreadable', reason: 'invalid' }],
] as const)('reads a block turned off in the config as off over %s', (_name, override) => {
  const read = withBlockOff(override, new Set(['devin']));
  expect(decideMode('devin', read)).toEqual({ mode: 'off', source: 'config' });
  expect(decideMode('agy', read)).toEqual(decideMode('agy', override));
});

it('changes no saved mode when the config turns nothing off', () => {
  const override = { kind: 'absent' } as const;
  expect(withBlockOff(override, new Set())).toBe(override);
});
