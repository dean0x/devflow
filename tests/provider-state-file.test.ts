import { chmodSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { isFresh, isRefreshThrottled, PROVIDER_STATE_FILE, readProviderState, writeProviderState } from '../src/core/provider-state-file.js';
import { withProxyUpdateLock } from '../src/core/proxy-update-lock.js';
import { ROUTING_PROVIDERS } from '../src/core/routing-providers.js';

const now = Date.parse('2026-12-05T10:00:00.000Z');
const provider = { id: 'codex', state: 'signed_in', expiresAt: null, renewable: true, active: true } as const;
const legacy = { schema: 1, resultAt: now - 60_000, checkStatus: 'ok', pendingSince: null, providers: [provider] } as const;
const state = { ...legacy, notice: null } as const;
let dir: string;
let file: string;

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'provider-state-')); file = join(dir, PROVIDER_STATE_FILE); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it.each([
  ['wrong schema', { schema: 2 }], ['future result', { resultAt: now + 1 }], ['extra key', { text: 'inert' }],
  ['unknown id', { providers: [{ ...provider, id: '__proto__' }] }],
  ['duplicate id', { providers: [provider, provider] }],
  ['unknown state', { providers: [{ ...provider, state: 'ready' }] }],
  ['noncanonical expiry', { providers: [{ ...provider, expiresAt: '2026-12-05T10:00:00Z' }] }],
  ['extra provider key', { providers: [{ ...provider, text: 'inert' }] }],
  ['future pending time', { checkStatus: 'pending', pendingSince: now + 1 }],
  ['false relay capability', { relayCapable: false }],
  ['non-boolean relay capability', { relayCapable: "true" }],
])('rejects %s', (_, change) => {
  writeFileSync(file, JSON.stringify({ ...state, ...change }), { mode: 0o600 });
  expect(readProviderState(dir, now)).toEqual({ kind: 'invalid' });
});

it.each([
  { checkStatus: 'pending', pendingSince: now, flag: false },
  { checkStatus: 'ok', pendingSince: null, flag: true },
])('rejects ruleRepairRejected: $flag while $checkStatus', ({ checkStatus, pendingSince, flag }) => {
  const snapshot = { ...state, checkStatus, pendingSince };
  writeFileSync(file, JSON.stringify(snapshot), { mode: 0o600 });
  expect(readProviderState(dir, now)).toEqual({ kind: 'valid', value: snapshot });
  writeFileSync(file, JSON.stringify({ ...snapshot, ruleRepairRejected: flag }));
  expect(readProviderState(dir, now)).toEqual({ kind: 'invalid' });
});

const notice = {
  occurrence: `${state.resultAt.toString(36)}-0123456789abcdef`,
  items: [{ kind: 'fell-back', provider: 'codex', agents: 1 }],
} as const;

it('reads a schema 1 snapshot that has no notice field', () => {
  writeFileSync(file, JSON.stringify(legacy), { mode: 0o600 });
  expect(readProviderState(dir, now)).toEqual({ kind: 'valid', value: legacy });
});

it('reads the first pending snapshot with no provider rows', () => {
  const snapshot = { ...state, checkStatus: 'pending', resultAt: null, pendingSince: now, providers: [], relayCapable: true };
  writeFileSync(file, JSON.stringify(snapshot), { mode: 0o600 });
  expect(readProviderState(dir, now)).toEqual({ kind: 'valid', value: snapshot });
});

it('reads typed notice data and accepts a retained occurrence from an earlier result', () => {
  const snapshot = { ...state, resultAt: now, notice };
  writeFileSync(file, JSON.stringify(snapshot), { mode: 0o600 });
  expect(readProviderState(dir, now)).toEqual({ kind: 'valid', value: snapshot });
});

it.each([
  { ...notice, occurrence: `../../${notice.occurrence}` },
  { ...notice, occurrence: `${(state.resultAt + 1).toString(36)}-0123456789abcdef` },
  { ...notice, items: [] },
  { ...notice, items: Array(9).fill(notice.items[0]) },
  { ...notice, items: [{ ...notice.items[0], provider: '__proto__' }] },
  { ...notice, items: [{ ...notice.items[0], kind: 'unknown' }] },
  { ...notice, items: [{ ...notice.items[0], agents: 1.5 }] },
  { ...notice, items: [{ ...notice.items[0], agents: -1 }] },
  { ...notice, items: [{ ...notice.items[0], agents: 1000 }] },
  { ...notice, items: [{ ...notice.items[0], text: 'inert' }] },
])('rejects invalid notice data: %j', invalid => {
  writeFileSync(file, JSON.stringify({ ...state, notice: invalid }), { mode: 0o600 });
  expect(readProviderState(dir, now)).toEqual({ kind: 'invalid' });
});

it('refuses wrong modes and links', () => {
  const target = join(dir, 'target');
  writeFileSync(file, JSON.stringify(state), { mode: 0o600 });
  chmodSync(file, 0o644);
  expect(readProviderState(dir, now).kind).toBe('invalid');
  rmSync(file);
  writeFileSync(target, JSON.stringify(state), { mode: 0o600 });
  symlinkSync(target, file);
  expect(readProviderState(dir, now).kind).toBe('invalid');
});

it('accepts a valid 16 KiB snapshot but rejects one byte more', () => {
  const atLimit = JSON.stringify(state).padEnd(16 * 1024, ' ');
  writeFileSync(file, atLimit, { mode: 0o600 });
  expect(readProviderState(dir, now)).toEqual({ kind: 'valid', value: state });
  writeFileSync(file, atLimit + ' ');
  expect(readProviderState(dir, now)).toEqual({ kind: 'invalid' });
});

it('writes one private snapshot and refuses a released handle', async () => {
  const result = await withProxyUpdateLock(dir, { wait: 'none' }, async handle => {
    expect(await writeProviderState(handle, state)).toEqual({ ok: true, value: undefined });
    return handle;
  });
  if (!result.ok) throw new Error('Expected update lock');
  expect((statSync(file).mode & 0o777)).toBe(0o600);
  expect(readProviderState(dir, now)).toEqual({ kind: 'valid', value: state });
  expect(await writeProviderState(result.value, state)).toEqual({ ok: false, error: 'lock-lost' });
});

it('distinguishes the reader age from the refresh throttle', () => {
  expect(isFresh(state, now)).toBe(true);
  expect(isFresh(state, now + 6 * 60 * 60_000)).toBe(false);
  expect(isRefreshThrottled(state, now - 1)).toBe(true);
  expect(isRefreshThrottled(state, now)).toBe(false);
  const pending = { ...state, checkStatus: 'pending', pendingSince: now } as const;
  expect(isFresh(pending, now)).toBe(false);
  expect(isRefreshThrottled(pending, now)).toBe(true);
});

it('reads one row for each provider of the table', () => {
  const providers = Object.keys(ROUTING_PROVIDERS)
    .map(id => ({ id, state: 'unknown', expiresAt: null, renewable: false, active: false }));
  const snapshot = { ...state, providers };
  writeFileSync(file, JSON.stringify(snapshot), { mode: 0o600 });
  expect(readProviderState(dir, now)).toEqual({ kind: 'valid', value: snapshot });
});

it('accepts the installed state for Antigravity only', () => {
  const installed = { ...state, providers: [{ ...provider, id: 'agy', state: 'installed' }] };
  writeFileSync(file, JSON.stringify(installed), { mode: 0o600 });
  expect(readProviderState(dir, now)).toEqual({ kind: 'valid', value: installed });
});

it.each([
  ['codex', 'installed'], ['kimi', 'installed'], ['devin', 'installed'], ['zai', 'installed'],
  ['agy', 'signed_in'], ['agy', 'signed_out'], ['agy', 'expired'],
])('refuses a saved %s row with state %s', (id, value) => {
  writeFileSync(file, JSON.stringify({ ...state, providers: [{ ...provider, id, state: value }] }), { mode: 0o600 });
  expect(readProviderState(dir, now)).toEqual({ kind: 'invalid' });
});

it('reads a snapshot from before the three providers', () => {
  const older = { ...state, providers: ['codex', 'kimi', 'gemini', 'cursor', 'together'].map(id => ({ ...provider, id })) };
  writeFileSync(file, JSON.stringify(older), { mode: 0o600 });
  expect(readProviderState(dir, now)).toEqual({ kind: 'valid', value: older });
});

