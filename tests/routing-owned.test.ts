import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { withProxyUpdateLock } from '../src/core/proxy-update-lock.js';
import { claimOwned, planFallbacks, readOwned, releaseOwned, restoreAfterFailure, ROUTING_OWNED_FILE } from '../src/core/routing-owned.js';

const opus = { claudeModel: 'opus' } as const;
const sonnet = { claudeModel: 'sonnet' } as const;
const haiku = { claudeModel: 'haiku' } as const;
const noneKept = () => false;
const owned = { kind: 'valid', map: { model: opus } } as const;
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'routing-owned-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

it('keeps a user value at a generated key and releases a stale ownership entry', () => {
  expect(planFallbacks({ model: sonnet }, { model: haiku }, owned, noneKept)).toEqual({
    next: { model: sonnet }, release: ['model'], claim: {}, dropped: 0,
  });
});

it('does not keep ownership when the live object has an extra field', () => {
  const model = { ...opus, extra: true };
  expect(planFallbacks({ model }, {}, owned, noneKept).next).toEqual({ model });
});

it.each([{ kind: 'absent' }, { kind: 'unreadable' } ] as const)('adds only absent keys with a $kind record', record => {
  expect(planFallbacks({ model: sonnet }, { model: opus, fresh: haiku }, record, noneKept)).toEqual({
    next: { model: sonnet, fresh: haiku }, release: [], claim: { fresh: haiku }, dropped: 0,
  });
});

it('counts user and kept-provider keys first, then takes generated names in sorted order', () => {
  const user = Object.fromEntries(Array.from({ length: 62 }, (_, i) => [`user-${i}`, opus]));
  const plan = planFallbacks({ ...user, model: opus }, { zebra: opus, apple: sonnet }, owned, key => key === 'model');
  expect(plan).toEqual({ next: { ...user, model: opus, apple: sonnet }, release: [], claim: { apple: sonnet }, dropped: 1 });
});

it('releases changed and removed values before commit and claims only written values', () => {
  const record = { kind: 'valid', map: { stay: sonnet, replace: opus, remove: opus } } as const;
  expect(planFallbacks(record.map, { stay: sonnet, replace: haiku }, record, noneKept)).toEqual({
    next: { stay: sonnet, replace: haiku }, release: ['replace', 'remove'], claim: { replace: haiku }, dropped: 0,
  });
});

it('replaces 64 owned values with 64 new ones without exceeding the record cap', async () => {
  const old = Object.fromEntries(Array.from({ length: 64 }, (_, i) => [`old-${i}`, opus]));
  const next = Object.fromEntries(Array.from({ length: 64 }, (_, i) => [`new-${i}`, sonnet]));
  await withProxyUpdateLock(dir, { wait: 'none' }, async handle => {
    expect(await claimOwned(handle, old)).toMatchObject({ ok: true });
    const plan = planFallbacks(old, next, readOwned(dir), noneKept);
    expect(await releaseOwned(handle, plan.release)).toMatchObject({ ok: true });
    expect(await claimOwned(handle, plan.claim)).toMatchObject({ ok: true });
  });
  expect(readOwned(dir)).toEqual({ kind: 'valid', map: next });
  expect(statSync(join(dir, ROUTING_OWNED_FILE)).mode & 0o777).toBe(0o600);
});

it('leaves a released key unowned after interruption, even if a user writes the proposed value', async () => {
  await withProxyUpdateLock(dir, { wait: 'none' }, async handle => {
    await claimOwned(handle, owned.map);
    await releaseOwned(handle, ['model']);
  });
  expect(planFallbacks({ model: sonnet }, { model: haiku }, readOwned(dir), noneKept)).toEqual({
    next: { model: sonnet }, release: [], claim: {}, dropped: 0,
  });
});

it('restores only released ownership whose old value still matches the live value', async () => {
  const previous = { same: opus, changed: opus, missing: opus, notReleased: opus };
  await withProxyUpdateLock(dir, { wait: 'none' }, handle =>
    restoreAfterFailure(handle, ['same', 'changed', 'missing'], previous, { same: opus, changed: sonnet, notReleased: opus }));
  expect(readOwned(dir)).toEqual({ kind: 'valid', map: { same: opus } });
});

it.each([
  '{"version":1,"authFallbacks":{"model":{"claudeModel":"opus","pending":"sonnet"}}}',
  '{"version":1,"authFallbacks":{"model":{"claudeModel":"fable"}}}',
  '{"version":1,"authFallbacks":{"__proto__":{"claudeModel":"opus"}}}',
  'x'.repeat(16 * 1024 + 1),
])('does not trust a malformed or oversized record and claims only the new values', async raw => {
  writeFileSync(join(dir, ROUTING_OWNED_FILE), raw, { mode: 0o600 });
  expect(readOwned(dir)).toEqual({ kind: 'unreadable' });
  await withProxyUpdateLock(dir, { wait: 'none' }, handle => claimOwned(handle, { fresh: haiku }));
  expect(readOwned(dir)).toEqual({ kind: 'valid', map: { fresh: haiku } });
});
