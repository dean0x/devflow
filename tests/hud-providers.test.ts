import { expect, it } from 'vitest';
import { PROVIDER_STATE_MAX_AGE_MS, type ProviderState, type ProviderStateRow } from '../src/core/provider-state-file.js';
import { dim, red, stripAnsi } from '../src/hud/colors.js';
import { render } from '../src/hud/render.js';
import type { GatherContext } from '../src/hud/types.js';

const now = Date.parse('2026-12-05T12:00:00.000Z');
const expiredAt = '2026-12-05T11:00:00.000Z';
const row = (id: ProviderStateRow['id'], state: ProviderStateRow['state'], extra: Partial<ProviderStateRow> = {}): ProviderStateRow =>
  ({ id, state, active: true, expiresAt: null, renewable: false, ...extra });
const fresh: ProviderState = {
  schema: 1, resultAt: now, checkStatus: 'ok', pendingSince: null,
  providers: [row('codex', 'signed_in'), row('kimi', 'signed_out'), row('gemini', 'expired'), row('cursor', 'unknown')],
};

function show(snapshot?: ProviderState, terminalWidth = 120): Promise<string> {
  const ctx: GatherContext = {
    stdin: {}, git: null, transcript: null, usage: null, codexUsage: null, configCounts: null,
    curationCounts: null, costHistory: null, sessionStartTime: null, devflowDir: '', terminalWidth,
    config: { enabled: true, detail: false, forecast: false, components: ['providers'] },
    providerState: snapshot === undefined ? undefined : { snapshot, now },
  };
  return render(ctx);
}

it('hides the segment without a valid enabled snapshot', async () => {
  expect(await show()).toBe('');
});

it('shows only active providers with distinct marks for problem and unknown states', async () => {
  const output = await show({ ...fresh, providers: [...fresh.providers, row('together', 'signed_in', { active: false })] });
  expect(stripAnsi(output)).toBe('Providers: Codex, Kimi signed out, Gemini expired, Cursor ?');
  expect(output).toContain(red('Kimi signed out'));
  expect(output).toContain(red('Gemini expired'));
  expect(output).toContain(dim('?'));
});

it('shows unavailable apart from unknown', async () => {
  const output = await show({ ...fresh, providers: [row('kimi', 'not_checked'), row('cursor', 'unknown')] });
  expect(stripAnsi(output)).toBe('Providers: Kimi unavailable, Cursor ?');
  expect(output).toContain(dim('unavailable'));
});

it.each(['old', 'pending'] as const)('marks %s data stale without a fresh problem mark', async kind => {
  const snapshot: ProviderState = kind === 'pending'
    ? { ...fresh, checkStatus: 'pending', resultAt: now - 3_600_000, pendingSince: now }
    : { ...fresh, resultAt: now - PROVIDER_STATE_MAX_AGE_MS };
  const output = await show(snapshot);
  expect(output).toContain(dim(kind === 'pending' ? 'stale (1h)' : 'stale (6h)'));
  expect(output).not.toContain(red('Kimi signed out'));
  expect(output).not.toContain(red('Gemini expired'));
});

it('shows checking before the first result', async () => {
  const output = await show({ ...fresh, resultAt: null, checkStatus: 'pending', pendingSince: now, providers: [] });
  expect(stripAnsi(output)).toBe('Providers: checking');
  expect(output).toContain(dim('checking'));
});

it('shows only a problem below 100 columns and the full form at 100', async () => {
  expect(stripAnsi(await show(fresh, 99))).toBe('Providers: Kimi signed out, Gemini expired');
  expect(stripAnsi(await show(fresh, 100))).toContain('Codex');
  expect(await show({ ...fresh, providers: [row('codex', 'signed_in')] }, 99)).toBe('');
});

it('marks a past nonrenewable expiry but not a renewable one', async () => {
  const output = await show({ ...fresh, providers: [
    row('codex', 'signed_in', { expiresAt: expiredAt }),
    row('kimi', 'signed_in', { expiresAt: expiredAt, renewable: true }),
  ] });
  expect(stripAnsi(output)).toBe('Providers: Codex expired, Kimi');
  expect(output).toContain(red('Codex expired'));
});

it('shows Antigravity as installed and claims no sign-in', async () => {
  const output = await show({ ...fresh, providers: [row('agy', 'installed'), row('devin', 'signed_in'), row('zai', 'signed_in')] });
  expect(stripAnsi(output)).toBe('Providers: Antigravity (installed, sign-in not checked), Devin, GLM');
  expect(output).toContain(dim('(installed, sign-in not checked)'));
});

it('speaks of a key, not of a sign-in, for GLM', async () => {
  const output = stripAnsi(await show({ ...fresh, providers: [row('zai', 'signed_out')] }));
  expect(output).toBe('Providers: GLM no key');
  expect(stripAnsi(await show({ ...fresh, providers: [row('zai', 'signed_out')] }, 99))).toBe('Providers: GLM no key');
});

it('keeps each byte for a user with none of Antigravity, Devin and GLM', async () => {
  const none = [row('agy', 'not_checked', { active: false }), row('devin', 'signed_out', { active: false }),
    row('zai', 'signed_out', { active: false })];
  for (const width of [99, 120]) {
    expect(await show({ ...fresh, providers: [...fresh.providers, ...none] }, width)).toBe(await show(fresh, width));
  }
});
