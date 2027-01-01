import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { defaultValueOf, FLAG_REGISTRY, getDefaultFlagsRecord, isNeutral, neutralValueOf, type ClaudeCodeFlag } from '../src/core/flags.js';
import type { ManifestData } from '../src/core/manifest.js';
import { managedCliArgs, requireBuiltCli, sandboxEnv } from './helpers.js';

const SUBPROCESS_TIMEOUT_MS = 60_000;
const INIT = ['init', '--recommended', '--no-ambient', '--no-memory', '--no-curation', '--no-knowledge', '--no-rules'];
const KEPT = 'Kept Claude Code settings set by hand: ';
const RESET = 'Reset Claude Code settings: ';

type Settings = Record<string, unknown> & { env: Record<string, unknown> };

function handValue(flag: ClaudeCodeFlag): unknown {
  if (flag.id === 'view-mode') return 'default';
  if (flag.id === 'max-concurrent-subagents') return '8';
  if (flag.kind === 'boolean' && flag.target.type === 'setting' && flag.onPayload === true) return false;
  if (flag.kind === 'string' && flag.target.type === 'env') return '';
  return flag.target.type === 'env' ? 'custom' : { custom: true };
}

function handSettings(flags: readonly ClaudeCodeFlag[]): Settings {
  const settings: Settings = { env: { USER_VAR: 'keep' } };
  for (const flag of flags) {
    const target = flag.target.type === 'env' ? settings.env : settings;
    target[flag.target.key] = handValue(flag);
  }
  return settings;
}

function settingValue(settings: Settings, flag: ClaudeCodeFlag): unknown {
  return (flag.target.type === 'env' ? settings.env : settings)[flag.target.key];
}

function keyLines(output: string, prefix: string): string[][] {
  return output.split('\n').filter(line => line.includes(prefix)).map(line =>
    line.slice(line.indexOf(prefix) + prefix.length).replace(/\.$/, '').trim().split(', '));
}

describe('init keeps settings set by hand', { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
  let home: string;
  let settingsPath: string;
  let manifestPath: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'devflow-init-hand-'));
    onTestFinished(() => rmSync(home, { recursive: true, force: true }));
    mkdirSync(join(home, '.claude'));
    settingsPath = join(home, '.claude', 'settings.json');
    manifestPath = join(home, '.devflow', 'manifest.json');
  });

  function runCli(args: readonly string[]): string {
    const result = spawnSync(process.execPath, managedCliArgs([requireBuiltCli(), ...args]), {
      cwd: home, env: sandboxEnv(home), encoding: 'utf8', timeout: SUBPROCESS_TIMEOUT_MS, killSignal: 'SIGKILL',
    });
    if (result.error) throw result.error;
    const output = result.stdout + result.stderr;
    expect(result.status, output.slice(-3000)).toBe(0);
    return output;
  }

  function settings(): Settings {
    return JSON.parse(readFileSync(settingsPath, 'utf8')) as Settings;
  }

  function manifest(): ManifestData {
    return JSON.parse(readFileSync(manifestPath, 'utf8')) as ManifestData;
  }

  it('keeps every hand value twice and lists only the flags that changed to off', () => {
    writeFileSync(settingsPath, JSON.stringify(handSettings(FLAG_REGISTRY)));
    const changed = FLAG_REGISTRY.filter(flag => !isNeutral(flag, defaultValueOf(flag)));
    expect(changed.length).toBeGreaterThan(0);

    for (const keys of [changed.map(flag => flag.target.key), []]) {
      const output = runCli(INIT);
      const after = settings();
      const flags = manifest().features.flags;
      for (const flag of FLAG_REGISTRY) {
        expect(settingValue(after, flag), flag.target.key).toEqual(handValue(flag));
        expect(flags?.[flag.id], flag.id).toEqual(neutralValueOf(flag));
      }
      expect(keyLines(output, KEPT)).toEqual(keys.length === 0 ? [] : [keys]);
    }
  });

  it('keeps a value at a recorded off flag without a notice even if it matches the on payload', () => {
    runCli(INIT);
    writeFileSync(settingsPath, JSON.stringify({ ...settings(), attribution: { commit: '', pr: '' } }));
    const output = runCli(INIT);
    expect(settings().attribution).toEqual({ commit: '', pr: '' });
    expect(manifest().features.flags?.['suppress-attribution']).toBe(false);
    expect(keyLines(output, KEPT)).toEqual([]);
  });

  it('replaces every registry key on reset and lists the changed keys once', () => {
    writeFileSync(settingsPath, JSON.stringify(handSettings(FLAG_REGISTRY)));
    const output = runCli([...INIT, '--reset']);
    const after = settings();
    expect(after.env.USER_VAR).toBe('keep');
    expect(manifest().features.flags).toEqual(getDefaultFlagsRecord());
    for (const flag of FLAG_REGISTRY) {
      const factory = defaultValueOf(flag);
      const payload = isNeutral(flag, factory) ? undefined : flag.kind === 'boolean' ? flag.onPayload
        : flag.target.type === 'env' ? String(factory) : factory;
      expect(settingValue(after, flag), flag.target.key).toEqual(payload);
    }
    expect(keyLines(output, RESET)).toEqual([FLAG_REGISTRY.map(flag => flag.target.key)]);
    expect(keyLines(output, KEPT)).toEqual([]);
  });

  it('keeps unclaimed values through an unrelated flag command and init', () => {
    runCli(INIT);
    const prior = manifest();
    for (const id of ['max-concurrent-subagents', 'spellcheck', 'view-mode']) delete prior.features.flags?.[id];
    writeFileSync(manifestPath, JSON.stringify(prior));
    const before = {
      ...settings(), viewMode: 'default', spellcheck: { command: 'hunspell', language: 'en' },
      env: { ...settings().env, CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '08' },
    };
    writeFileSync(settingsPath, JSON.stringify(before));
    runCli(['flags', '--disable', 'tui']);
    expect(settings()).toMatchObject({ viewMode: before.viewMode, spellcheck: before.spellcheck });
    expect(settings().env.CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS).toBe('08');
    runCli(INIT);
    expect(settings()).toMatchObject({ viewMode: before.viewMode, spellcheck: before.spellcheck });
    expect(settings().env.CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS).toBe('08');
  });

  it('uninstall still sweeps unclaimed settings that have no value guard', () => {
    runCli(INIT);
    const prior = manifest();
    delete prior.features.flags?.spellcheck;
    writeFileSync(manifestPath, JSON.stringify(prior));
    writeFileSync(settingsPath, JSON.stringify({ ...settings(), spellcheck: { command: 'hunspell', language: 'en' } }));
    runCli(['uninstall', '--yes']);
    expect(settings()).not.toHaveProperty('spellcheck');
  });
});
