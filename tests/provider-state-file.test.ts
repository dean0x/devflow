import { chmodSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { isFresh, isRefreshThrottled, PROVIDER_STATE_FILE, readProviderState, writeProviderState } from '../src/core/provider-state-file.js';
import { withProxyUpdateLock } from '../src/core/proxy-update-lock.js';

const now = Date.parse('2026-12-05T10:00:00.000Z');
const provider = { id: 'codex', state: 'signed_in', expiresAt: null, renewable: true, active: true } as const;
const state = { schema: 1, resultAt: now - 60_000, checkStatus: 'ok', pendingSince: null, providers: [provider] } as const;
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
])('rejects %s', (_, change) => {
  writeFileSync(file, JSON.stringify({ ...state, ...change }), { mode: 0o600 });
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
