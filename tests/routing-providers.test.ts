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
  providerSetupLine,
  providerSetupLines,
} from '../src/core/routing-providers.js';

describe('routing provider table', () => {
  it('defines the full row for every provider', () => {
    expect(ROUTING_PROVIDERS).toEqual({
      codex: { label: 'Codex', activation: 'always', catalog: 'rows', qualifier: 'codex:', signIn: 'codex login', access: 'sign-in', step: null, fallback: true, authFallback: true, billing: 'subscription', evidence: 'sign-in', quiet: false, offKey: 'none' },
      kimi: { label: 'Kimi', activation: 'block', catalog: 'rows', qualifier: 'kimi:', signIn: 'kimi login', access: 'sign-in', step: null, fallback: true, authFallback: true, billing: 'subscription', evidence: 'sign-in', quiet: false, offKey: 'none' },
      gemini: { label: 'Gemini', activation: 'never', catalog: 'rows', qualifier: 'gemini:', signIn: null, access: 'sign-in', step: null, fallback: false, authFallback: false, billing: 'subscription', evidence: 'sign-in', quiet: false, offKey: 'none' },
      cursor: { label: 'Cursor', activation: 'never', catalog: 'rows', qualifier: 'cursor:', signIn: null, access: 'sign-in', step: null, fallback: false, authFallback: false, billing: 'subscription', evidence: 'sign-in', quiet: false, offKey: 'none' },
      grok: { label: 'Grok', activation: 'block', catalog: 'rows', qualifier: 'grok:', signIn: null, access: 'sign-in', step: 'Start `grok` and sign in, then open a new session.', fallback: false, authFallback: false, billing: 'subscription', evidence: 'program', quiet: true, offKey: 'write' },
      agy: { label: 'Antigravity', activation: 'block', catalog: 'rows', qualifier: 'agy:', signIn: null, access: 'sign-in', step: 'Sign in to the Antigravity CLI, then open a new session.', fallback: false, authFallback: false, billing: 'subscription', evidence: 'program', quiet: true, offKey: 'write' },
      devin: { label: 'Devin', activation: 'block', catalog: 'rows', qualifier: 'devin:', signIn: 'devin auth login', access: 'sign-in', step: null, fallback: false, authFallback: false, claudeFamilies: 'qualified', billing: 'subscription', evidence: 'program-and-sign-in', quiet: true, offKey: 'write' },
      zai: { label: 'GLM', activation: 'block', catalog: 'rows', qualifier: 'zai:', signIn: null, access: 'key', step: 'Add a GLM API key to the macOS Keychain.', fallback: false, authFallback: false, billing: 'subscription', evidence: 'sign-in', quiet: true, offKey: 'read' },
      together: { label: 'Together', activation: 'never', catalog: 'none', qualifier: null, signIn: null, access: 'sign-in', step: null, fallback: false, authFallback: false, evidence: 'sign-in', quiet: false, offKey: 'none' },
    });
  });

  it('allows Codex and Kimi fallbacks and excludes Together even when the relay supports it', () => {
    const flags = Object.fromEntries(Object.entries(ROUTING_PROVIDERS).map(([id, row]) => [id, row.fallback]));
    expect(flags).toEqual({ codex: true, kimi: true, gemini: false, cursor: false, grok: false, agy: false, devin: false, zai: false, together: false });
  });

  it('lets only Codex and Kimi models be a sign-in fallback source', () => {
    const sources = Object.entries(ROUTING_PROVIDERS).filter(([, row]) => row.authFallback).map(([id]) => id);
    expect(sources).toEqual(['codex', 'kimi']);
  });

  it.each(['codex', 'kimi', 'gemini', 'cursor', 'grok', 'agy', 'devin', 'zai', 'together'])('recognizes the exact id %s', (id) => {
    expect(isRoutingProviderId(id)).toBe(true);
  });

  it.each(['Cursor', 'anthropic', 'kimee', 'constructor', '__proto__'])('does not recognize %s', (id) => {
    expect(isRoutingProviderId(id)).toBe(false);
  });
});

describe('provider setup lines', () => {
  it('shows a stored off, a fresh not_checked state, and a sign-in step in table order', () => {
    expect(providerSetupLines(new Set(['codex', 'kimi', 'devin']), {
      codex: { mode: 'off', evidence: { kind: 'not_checked' } },
      kimi: { mode: 'auto', evidence: { kind: 'not_checked' } },
      gemini: { mode: 'auto', evidence: { kind: 'not_checked' } },
      cursor: { mode: 'auto', evidence: { kind: 'unknown' } },
      devin: { mode: 'auto', evidence: { kind: 'unknown' } },
    })).toEqual([
      'Codex is turned off. To turn it on, run devflow proxy --provider codex --on.',
      'Kimi: sign-in status unavailable.',
      'Devin: sign-in status unknown. Devflow shows Devin models after a check confirms sign-in: devin auth login.',
    ]);
  });

  it('does not ask for a sign-in when only unavailable providers are off', () => {
    expect(providerSetupLines(new Set(['codex', 'kimi', 'cursor']))).toEqual([]);
  });

  it('is empty when every opt-in provider is on, and excludes Together', () => {
    expect(providerSetupLines(new Set(['codex', 'kimi', 'cursor']))).toEqual([]);
    expect(providerSetupLines(new Set()).join('\n')).not.toMatch(/Gemini|Cursor|Together/);
  });
});

describe('lines of a quiet provider', () => {
  const quietIds = ['agy', 'devin', 'zai'] as const;
  const unproven = { mode: 'auto', evidence: { kind: 'unknown' } } as const;

  it('gives a user with none of them no line, with or without provider rows', () => {
    const rows = Object.fromEntries(quietIds.map(id => [id, unproven]));
    for (const lines of [providerSetupLines(new Set(['codex']), rows), providerSetupLines(new Set(['codex']))]) {
      expect(lines.join('\n')).toContain('Kimi');
      expect(lines.join('\n')).not.toMatch(/Antigravity|Devin|GLM/);
    }
  });

  it.each([
    ['agy', 'Antigravity: Devflow shows Antigravity models after a check finds the program.'],
    ['devin', 'Devin: sign-in status unknown. Devflow shows Devin models after a check confirms sign-in: devin auth login.'],
    ['zai', 'GLM: key status unknown. Devflow shows GLM models after a check finds the key.'],
  ] as const)('shows the line of %s when the routing config has its block, and names no empty command', (id, line) => {
    expect(providerSetupLines(new Set([id]), { [id]: unproven })).toContain(line);
  });

  it.each([
    ['agy', 'Antigravity: Sign in to the Antigravity CLI, then open a new session.'],
    ['devin', 'Devin: To sign in, run devin auth login.'],
    ['zai', 'GLM: Add a GLM API key to the macOS Keychain.'],
  ] as const)('gives the step of %s as the table words it', (id, line) => {
    expect(providerSetupLines(new Set([id]), { [id]: { mode: 'auto', evidence: { kind: 'problem' } } })).toContain(line);
  });

  it('speaks of a key, never of a sign-in, on each GLM line', () => {
    for (const kind of ['unknown', 'not_checked', 'norun', 'nodata', 'problem'] as const) {
      const lines = providerSetupLines(new Set(['zai']), { zai: { mode: 'auto', evidence: { kind } } })
        .filter(line => line.startsWith('GLM'));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/key/i);
      expect(lines[0]).not.toMatch(/sign|login|subswitch/i);
    }
  });

  it('gives a quiet provider that the command names its line, with no block, mode or proof', () => {
    expect(providerSetupLine('devin', false, unproven)).toBeNull();
    expect(providerSetupLine('devin', false, unproven, true))
      .toBe('Devin: sign-in status unknown. Devflow shows Devin models after a check confirms sign-in: devin auth login.');
  });

  it('names no sign-in for a provider that only its program proves', () => {
    for (const kind of ['unknown', 'not_checked', 'norun', 'nodata'] as const) {
      expect(providerSetupLines(new Set(['agy']), { agy: { mode: 'auto', evidence: { kind } } }))
        .toContain('Antigravity: Devflow shows Antigravity models after a check finds the program.');
    }
    expect(providerSetupLines(new Set(), { agy: { mode: 'auto', evidence: { kind: 'ok' } } }))
      .toContain('Antigravity: installed, sign-in not checked. Devflow adds the routing block at the next check.');
  });

  it.each([
    ['off', 'Devin is turned off. To turn it on, run devflow proxy --provider devin --on.'],
    ['on', 'Devin: sign-in status unknown. Devflow shows Devin models after a check confirms sign-in: devin auth login.'],
  ] as const)('shows the line after the user sets the mode %s by name', (mode, line) => {
    expect(providerSetupLines(new Set(), { devin: { mode, evidence: { kind: 'unknown' } } })).toContain(line);
  });
});

it.each(['agy', 'devin'] as const)('says that %s is still on in the relay, also with no routing block', id => {
  const { label } = routing.ROUTING_PROVIDERS[id];
  const row = { mode: 'off', evidence: { kind: 'unknown' }, relayOn: true } as const;
  expect(providerSetupLine(id, false, row)).toBe(`${label} is saved as off, but it is still on in the relay. ` +
    `To turn it off, run devflow proxy --provider ${id} --off again.`);
});

it('uses a neutral hint with no provider command', () => {
  expect(Reflect.get(routing, 'HINT_NOT_ENABLED')).toBe('Devflow adds a provider only if it supports it and a check passes.');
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

  it.each(['', '-x', 'x:y', 'x\n', `a${'b'.repeat(128)}`])('rejects invalid qualified id %j', (id) => {
    const name = `cursor:${id}`;
    expect(parseQualifiedModel(name)).toEqual({ ok: false, error: { kind: 'invalid-id' } });
    expect(isValidQualifiedModelName(name)).toBe(false);
    expect(isValidAgentModelName(name)).toBe(false);
  });

  it('does not return an invalid id as a bare-name hint', () => {
    expect(parseQualifiedModel('gemini:x\n')).toEqual({ ok: false, error: { kind: 'invalid-id' } });
  });
});

describe('choices of the removed Cursor route', () => {
  it.each([
    { model: 'grok', provider: 'cursor' }, { model: 'composer', provider: 'cursor' }, { model: 'cursor:opus' },
    { model: 'grok' }, { model: 'composer' },
  ])('finds the saved choice %j', (entry) => {
    expect(routing.isSavedCursorChoice(entry)).toBe(true);
  });

  it.each([
    { model: 'grok', provider: 'grok' }, { model: 'grok:grok' }, { model: 'opus' }, { model: 'gpt-5' }, {},
  ])('leaves the choice %j alone', (entry) => {
    expect(routing.isSavedCursorChoice(entry)).toBe(false);
  });

  it.each(['grok', 'composer'])('never moves a saved bare %s with no provider to another route', (model) => {
    expect(routing.checkModelLinePair({ model })).toEqual({ kind: 'mismatch' });
    expect(routing.checkModelLinePair({ model, provider: 'cursor' })).toEqual({ kind: 'mismatch' });
  });

  it('admits the Grok pair', () => {
    expect(routing.checkModelLinePair({ model: 'grok', provider: 'grok' })).toEqual({ kind: 'bare', provider: 'grok' });
  });

  it('lets a new choice name grok, and not composer or cursor', () => {
    expect(routing.asksForCursorRoute('grok', undefined)).toBe(false);
    expect([['composer', undefined], ['cursor:grok', undefined], [undefined, 'cursor']]
      .map(([model, provider]) => routing.asksForCursorRoute(model, provider))).toEqual([true, true, true]);
  });
});
