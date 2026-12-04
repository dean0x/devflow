import { describe, expect, it } from 'vitest';
import { isValidAgentModelName, isValidModelName, isValidQualifiedModelName } from '../src/core/agent-frontmatter.js';
import {
  ROUTING_PROVIDERS,
  isPaidModelName,
  isRoutingProviderId,
  parseQualifiedModel,
  providerSetupLines,
} from '../src/core/routing-providers.js';

describe('routing provider table', () => {
  it('defines the labels, activation, catalog source, paid class and sign-in command for every provider', () => {
    expect(ROUTING_PROVIDERS).toEqual({
      codex: { label: 'Codex', activation: 'always', catalog: 'rows', qualifier: null, paid: 'subscription', signIn: 'codex login' },
      kimi: { label: 'Kimi', activation: 'block', catalog: 'rows', qualifier: null, paid: 'subscription', signIn: 'kimi login' },
      gemini: { label: 'Gemini', activation: 'block', catalog: 'rows', qualifier: null, paid: 'subscription', signIn: 'agy' },
      cursor: { label: 'Cursor', activation: 'block', catalog: 'pool', qualifier: 'cursor:', paid: 'pool', signIn: 'agent login' },
      together: { label: 'Together', activation: 'never', catalog: 'none', qualifier: null, paid: 'unclassified', signIn: null },
    });
  });

  it.each(['codex', 'kimi', 'gemini', 'cursor', 'together'])('recognizes the exact id %s', (id) => {
    expect(isRoutingProviderId(id)).toBe(true);
  });

  it.each(['Cursor', 'anthropic', 'kimee', 'constructor', '__proto__'])('does not recognize %s', (id) => {
    expect(isRoutingProviderId(id)).toBe(false);
  });
});

describe('provider setup lines', () => {
  it('names every opt-in provider that is off, with its sign-in, block and relay restart', () => {
    expect(providerSetupLines(new Set(['codex']))).toEqual([
      'Providers off: Kimi, Gemini, Cursor. To turn one on:',
      '1. Sign in: kimi login (Kimi), agy (Gemini), agent login (Cursor).',
      '2. Edit ~/.devflow/proxy-routing.json (create it if missing; keep valid JSON).',
      '   Under "providers", add its block: "kimi": {}, "gemini": {}, "cursor": {}',
      '3. Run devflow proxy --disable, then devflow proxy --enable.',
    ]);
  });

  it('names only the providers that are still off', () => {
    const lines = providerSetupLines(new Set(['codex', 'kimi', 'cursor']));

    expect(lines[0]).toBe('Providers off: Gemini. To turn one on:');
    expect(lines[1]).toBe('1. Sign in: agy (Gemini).');
    expect(lines[3]).toBe('   Under "providers", add its block: "gemini": {}');
  });

  it('is empty when every opt-in provider is on, and never names Codex or Together', () => {
    expect(providerSetupLines(new Set(['codex', 'kimi', 'gemini', 'cursor']))).toEqual([]);
    expect(providerSetupLines(new Set()).join('\n')).not.toMatch(/Codex|Together|codex login/);
  });

  it('keeps every line within 78 columns, so the picker shows it whole at 80 columns', () => {
    for (const line of providerSetupLines(new Set())) expect(line.length).toBeLessThanOrEqual(78);
  });
});

describe('qualified model names', () => {
  it.each(['composer-2.5', '1', `A._-${'b'.repeat(124)}`])('parses cursor:%s', (id) => {
    const name = `cursor:${id}`;
    expect(parseQualifiedModel(name)).toEqual({ ok: true, value: { provider: 'cursor', id } });
    expect(isValidQualifiedModelName(name)).toBe(true);
    expect(isValidAgentModelName(name)).toBe(true);
    expect(isValidModelName(name)).toBe(false);
  });

  it('distinguishes a bare name from an invalid qualified name', () => {
    expect(parseQualifiedModel('sonnet')).toEqual({ ok: false, error: { kind: 'unqualified' } });
    expect(isValidQualifiedModelName('sonnet')).toBe(false);
    expect(isValidAgentModelName('sonnet')).toBe(true);
  });

  it.each(['codex', 'kimi', 'gemini'])('rejects %s qualification and supplies the bare name', (provider) => {
    const name = `${provider}:example-model`;
    expect(parseQualifiedModel(name)).toEqual({
      ok: false,
      error: { kind: 'bare-only', provider, id: 'example-model' },
    });
    expect(isValidQualifiedModelName(name)).toBe(false);
  });

  it.each(['Cursor', 'kimee', 'together', '__proto__'])('rejects the %s prefix as unknown', (prefix) => {
    const name = `${prefix}:x`;
    expect(parseQualifiedModel(name)).toEqual({ ok: false, error: { kind: 'unknown-provider' } });
    expect(isValidQualifiedModelName(name)).toBe(false);
  });

  it.each(['', '-x', 'x:y', 'x\n', `a${'b'.repeat(128)}`])('rejects invalid Cursor id %j', (id) => {
    const name = `cursor:${id}`;
    expect(parseQualifiedModel(name)).toEqual({ ok: false, error: { kind: 'invalid-id' } });
    expect(isValidQualifiedModelName(name)).toBe(false);
    expect(isValidAgentModelName(name)).toBe(false);
  });

  it('does not return an invalid id as a bare-name hint', () => {
    expect(parseQualifiedModel('gemini:x\n')).toEqual({ ok: false, error: { kind: 'invalid-id' } });
  });
});

describe('paid model names', () => {
  const pool = ['composer-2.5'];

  it('does not count a qualified Cursor id in the known pool as paid', () => {
    expect(isPaidModelName('cursor:composer-2.5', pool)).toBe(false);
  });

  it.each([
    ['cursor:other-model', pool],
    ['cursor:Composer-2.5', pool],
    ['cursor:composer-2.5', null],
    ['cursor:composer-2.5', []],
    ['cursor:', pool],
    ['kimee:composer-2.5', pool],
    ['together:composer-2.5', pool],
  ] as const)('counts %s as paid unless the pool confirms the exact Cursor id', (name, models) => {
    expect(isPaidModelName(name, models)).toBe(true);
  });

  it.each(['sonnet', 'sol', 'configure-first-model'])('does not change the paid policy for bare %s', (name) => {
    expect(isPaidModelName(name, null)).toBe(false);
  });
});
