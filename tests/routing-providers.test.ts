import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { walkFiles } from './helpers.js';
import * as routing from '../src/core/routing-providers.js';
import { isValidAgentModelName, isValidModelName, isValidQualifiedModelName } from '../src/core/agent-frontmatter.js';
import { PINNED_RELAY_VERSION } from '../src/core/doctor-json.js';
import { relayFailedReason } from '../src/core/relay-upgrade.js';
import {
  ROUTING_PROVIDERS,
  buildRelayHoldText,
  isRoutingProviderId,
  parseQualifiedModel,
  providerSetupLines,
} from '../src/core/routing-providers.js';

describe('routing provider table', () => {
  it('defines the full row for every provider', () => {
    expect(ROUTING_PROVIDERS).toEqual({
      codex: { label: 'Codex', activation: 'always', catalog: 'rows', qualifier: 'codex:', signIn: 'codex login', fallback: true, billing: 'subscription' },
      kimi: { label: 'Kimi', activation: 'block', catalog: 'rows', qualifier: 'kimi:', signIn: 'kimi login', fallback: true, billing: 'subscription' },
      gemini: { label: 'Gemini', activation: 'block', catalog: 'rows', qualifier: 'gemini:', signIn: 'agy', fallback: false, billing: 'subscription' },
      cursor: { label: 'Cursor', activation: 'block', catalog: 'rows', qualifier: 'cursor:', signIn: 'agent login', fallback: false, claudeFamilies: 'qualified', billing: 'catalog' },
      together: { label: 'Together', activation: 'never', catalog: 'none', qualifier: null, signIn: null, fallback: false },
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

describe('held relay text', () => {
  const need = `need ${PINNED_RELAY_VERSION} or newer`;
  const commandPair = 'devflow proxy --disable, then devflow proxy --enable.';

  it('gives the count, versions and warnings before the two commands', () => {
    const text = buildRelayHoldText({ count: 1, running: '0.15.0', commands: true });
    expect(routing.RELAY_HOLD_PREFIX).toBe('External agents held: ');
    expect(text).toEqual({
      parts: [
        `External agents held: 1 (relay 0.15.0; ${need}).`,
        'This step affects all Claude Code sessions on this computer.',
        'Replies in progress stop.',
        'New requests fail until the second command succeeds.',
        'If devflow did not start the relay, stop it first.',
        `Restart external model routing: ${commandPair}`,
      ],
      full: `1 held: 0.15.0; ${need}. All sessions: ${commandPair}`,
      compact: '1 held: see devflow agents.',
    });
  });

  it('gives only the count and versions when the commands cannot help', () => {
    const text = buildRelayHoldText({ count: 999, running: '0.14.9999', commands: false });
    expect(text).toEqual({
      parts: [`External agents held: 999 or more (relay 0.14.9999; ${need}).`],
      full: `999 or more held: 0.14.9999; ${need}.`,
      compact: `999 or more held: 0.14.9999; ${need}.`,
    });
  });

  it.each([0, -1, 1000, 1.5, '1', NaN])('rejects count %j', (count) => {
    expect(buildRelayHoldText({ count, running: '0.15.0', commands: true })).toBeNull();
  });

  it.each([
    '0.15.0\x1b', '0.15.0\u009b', '0.15.0\u202e', '0.15.0\n',
    '0'.repeat(4096), 'subswitch', null, PINNED_RELAY_VERSION, '9999.9999.9999',
  ])('uses only the fixed text for an invalid or non-old version at case %#', (running) => {
    const text = buildRelayHoldText({ count: 999, running, commands: true });
    expect(text?.parts[0]).toBe(`External agents held: 999 or more (older relay; ${need}).`);
    expect(text?.full).toBe(`999 or more held: older relay; ${need}. All sessions: ${commandPair}`);
    expect(text?.compact).toBe('999 or more held: see devflow agents.');
  });

  it.each([true, false])('fits the display and notice limits with commands set to %s', (commands) => {
    const text = buildRelayHoldText({ count: 999, running: null, commands });
    expect(text).toBeTruthy();
    const parts = text?.parts ?? [];
    expect(parts.length).toBeGreaterThan(0);
    const rows = parts.flatMap(part => part === routing.OLD_RELAY_NOTICE ? part.replace(', then ', ',\nthen ').split('\n') : [part]);
    expect(Math.max(...rows.map(row => row.length))).toBeLessThanOrEqual(78);
    expect(text?.full.length).toBeLessThanOrEqual(120);
    expect(text?.compact.length).toBeLessThanOrEqual(60);
    expect(Buffer.byteLength([relayFailedReason('lsof-unavailable'), ...parts].join(' '))).toBeLessThanOrEqual(512);
    expect([...parts, text?.full, text?.compact].join(' ')).not.toMatch(/subswitch|agents use Claude models/i);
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
