import { describe, expect, it } from 'vitest';
import { isValidAgentModelName, isValidModelName, isValidQualifiedModelName } from '../src/core/agent-frontmatter.js';
import {
  ROUTING_PROVIDERS,
  isPaidModelName,
  isRoutingProviderId,
  parseQualifiedModel,
} from '../src/core/routing-providers.js';

describe('routing provider table', () => {
  it('defines the labels, activation, catalog source and paid class for every provider', () => {
    expect(ROUTING_PROVIDERS).toEqual({
      codex: { label: 'Codex', activation: 'always', catalog: 'rows', qualifier: null, paid: 'subscription' },
      kimi: { label: 'Kimi', activation: 'block', catalog: 'rows', qualifier: null, paid: 'subscription' },
      gemini: { label: 'Gemini', activation: 'block', catalog: 'rows', qualifier: null, paid: 'subscription' },
      cursor: { label: 'Cursor', activation: 'block', catalog: 'pool', qualifier: 'cursor:', paid: 'pool' },
      together: { label: 'Together', activation: 'never', catalog: 'none', qualifier: null, paid: 'unclassified' },
    });
  });

  it.each(['codex', 'kimi', 'gemini', 'cursor', 'together'])('recognizes the exact id %s', (id) => {
    expect(isRoutingProviderId(id)).toBe(true);
  });

  it.each(['Cursor', 'anthropic', 'kimee', 'constructor', '__proto__'])('does not recognize %s', (id) => {
    expect(isRoutingProviderId(id)).toBe(false);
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
