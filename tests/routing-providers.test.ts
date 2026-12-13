import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { walkFiles } from './helpers.js';
import * as routing from '../src/core/routing-providers.js';
import { isValidAgentModelName, isValidModelName, isValidQualifiedModelName } from '../src/core/agent-frontmatter.js';
import {
  ROUTING_PROVIDERS,
  isPaidModelName,
  isRoutingProviderId,
  parseQualifiedModel,
  providerSetupLines,
} from '../src/core/routing-providers.js';

describe('routing provider table', () => {
  it('defines the full row for every provider', () => {
    expect(ROUTING_PROVIDERS).toEqual({
      codex: { label: 'Codex', activation: 'always', catalog: 'rows', qualifier: 'codex:', paid: 'subscription', signIn: 'codex login', fallback: true },
      kimi: { label: 'Kimi', activation: 'block', catalog: 'rows', qualifier: 'kimi:', paid: 'subscription', signIn: 'kimi login', fallback: true },
      gemini: { label: 'Gemini', activation: 'block', catalog: 'rows', qualifier: 'gemini:', paid: 'subscription', signIn: 'agy', fallback: false },
      cursor: { label: 'Cursor', activation: 'block', catalog: 'pool', qualifier: 'cursor:', paid: 'pool', signIn: 'agent login', fallback: false, claudeFamilies: 'qualified' },
      together: { label: 'Together', activation: 'never', catalog: 'none', qualifier: null, paid: 'unclassified', signIn: null, fallback: false },
    });
  });

  it('allows Codex and Kimi fallbacks and excludes Together even when the relay supports it', () => {
    const flags = Object.fromEntries(Object.entries(ROUTING_PROVIDERS).map(([id, row]) => [id, row.fallback]));
    expect(flags).toEqual({ codex: true, kimi: true, gemini: false, cursor: false, together: false });
  });

  it.each(['codex', 'kimi', 'gemini', 'cursor', 'together'])('recognizes the exact id %s', (id) => {
    expect(isRoutingProviderId(id)).toBe(true);
  });

  it.each(['Cursor', 'anthropic', 'kimee', 'constructor', '__proto__'])('does not recognize %s', (id) => {
    expect(isRoutingProviderId(id)).toBe(false);
  });
});

describe('provider setup lines', () => {
  it('shows stored off first, then fresh not_checked, then the automatic sign-in step', () => {
    expect(providerSetupLines(new Set(['codex', 'kimi']), {
      kimi: { mode: 'off', evidence: { kind: 'not_checked' } },
      gemini: { mode: 'auto', evidence: { kind: 'not_checked' } },
      cursor: { mode: 'auto', evidence: { kind: 'unknown' } },
    })).toEqual([
      'Kimi is turned off. To turn it on, run devflow proxy --provider kimi --on.',
      'Gemini: sign-in status unavailable.',
      'Cursor: sign-in status unknown. Devflow shows Cursor models after a check confirms sign-in: agent login.',
    ]);
  });

  it('names only providers that need a sign-in', () => {
    expect(providerSetupLines(new Set(['codex', 'kimi', 'cursor']))).toEqual([
      'Gemini: sign-in status unknown. Devflow shows Gemini models after a check confirms sign-in: agy.',
    ]);
  });

  it('is empty when every opt-in provider is on, and excludes Together', () => {
    expect(providerSetupLines(new Set(['codex', 'kimi', 'gemini', 'cursor']))).toEqual([]);
    expect(providerSetupLines(new Set()).join('\n')).not.toMatch(/Together/);
  });
});

it('uses a neutral hint with no provider command', () => {
  expect(Reflect.get(routing, 'HINT_NOT_ENABLED')).toBe('Devflow enables this provider after a check confirms sign-in.');
});

it('reserves the re-enable notice for the old relay (TP-192)', () => {
  const root = fileURLToPath(new URL('../src/', import.meta.url));
  const occurrences: string[] = [];
  const legacy = 'RELAY_RESTART_STEP';
  const phrase = 'proxy --disable, then';
  for (const file of walkFiles(root, () => true)) {
    const text = readFileSync(file, 'utf8');
    if (text.includes(legacy)) occurrences.push(file.slice(root.length));
    for (const line of text.split('\n').filter(line => line.includes(phrase))) {
      occurrences.push(line.includes('OLD_RELAY_NOTICE') ? 'OLD_RELAY_NOTICE' : file.slice(root.length));
    }
  }
  expect(occurrences.sort()).toEqual(['OLD_RELAY_NOTICE', 'assets/scripts/hooks/ensure-proxy']);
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

  it.each(['codex', 'kimi', 'gemini'])('accepts the %s qualifier without changing the id', (provider) => {
    const id = `A._-${'b'.repeat(124)}`;
    const name = `${provider}:${id}`;
    expect(parseQualifiedModel(name)).toEqual({ ok: true, value: { provider, id } });
    expect(isValidAgentModelName(name)).toBe(true);
    expect(isValidModelName(name)).toBe(false);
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
