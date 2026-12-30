/**
 * The pure --hud-only manifest (D-HUD-ONLY-PRESERVE) behind init's
 * machine-wide feature record (#378, D-FEATURES-NARROW-ONLY). The end-to-end
 * behaviour is pinned in init-machine-switch-e2e.test.ts; these cover the arms a
 * sandboxed CLI run cannot reach cheaply.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import * as path from 'path';
import { buildHudOnlyManifest, formatHudOnlySkew } from '../src/cli/commands/init.js';
import { installedVersionMatches } from '../src/targets/claude-code/curation-install.js';
import type { ManifestData } from '../src/core/manifest.js';

const NOW = '2026-09-26T00:00:00.000Z';

function fullInstall(): ManifestData {
  return {
    version: '3.1.0',
    installFormat: 1,
    plugins: ['devflow-implement', 'devflow-code-review'],
    scope: 'user',
    knownPlugins: ['devflow-implement', 'devflow-code-review'],
    features: {
      ambient: true, memory: true, hud: false, knowledge: true, curation: true, rules: true,
      flags: { tui: true }, security: 'user', proxy: true, tdd: true, design: true,
      compliance: { enabled: true, frameworks: ['gdpr'] },
      tracker: { provider: 'jira' },
    },
    installedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('buildHudOnlyManifest', () => {
  it('over a prior install keeps every value and turns only the HUD on', () => {
    const prior = fullInstall();
    const result = buildHudOnlyManifest(prior, '9.9.9', NOW);
    expect(result).toEqual({ ...prior, features: { ...prior.features, hud: true }, updatedAt: NOW });
  });

  it.each<[string, Record<string, unknown>]>([
    ['absent keys', {}],
    ['two different values', { curation: true, learning: false, decisions: true }],
  ])('over a prior install keeps the stored choices: %s', (_label, choices) => {
    const prior = fullInstall();
    delete prior.features.memory;
    delete prior.features.curation;
    Object.assign(prior.features, choices);
    const result = buildHudOnlyManifest(prior, '9.9.9', NOW);
    expect(result.features).toStrictEqual({ ...prior.features, hud: true });
  });

  it('keeps the prior version — --hud-only reinstalls no plugin', () => {
    expect(buildHudOnlyManifest(fullInstall(), '9.9.9', NOW).version).toBe('3.1.0');
  });

  it('never mutates the manifest it was given', () => {
    const prior = fullInstall();
    const snapshot = JSON.stringify(prior);
    buildHudOnlyManifest(prior, '9.9.9', NOW);
    expect(JSON.stringify(prior)).toBe(snapshot);
  });

  it('with no prior install records a HUD-only fresh install', () => {
    const result = buildHudOnlyManifest(null, '9.9.9', NOW);
    expect(result).toMatchObject({
      version: '9.9.9',
      installFormat: 2,
      plugins: [],
      scope: 'user',
      installedAt: NOW,
      updatedAt: NOW,
      features: { hud: true, ambient: false, memory: false, curation: false, learning: false, knowledge: false, rules: false, proxy: false, design: false },
    });
    expect(result.features).not.toHaveProperty('decisions');
    expect(result.features.tracker.provider).toBe('github');
    expect(result.features.compliance).toEqual({ enabled: false, frameworks: [] });
  });
});

describe('buildHudOnlyManifest keeps the machine gate level', () => {
  it.each([
    ['a valid level', 'lean'],
    ['a malformed level', 'Lean'],
    ['null', null],
  ])('over a prior install keeps a stored %s as it is', (_label, value) => {
    const prior = fullInstall();
    prior.features.gateLevel = value;
    const result = buildHudOnlyManifest(prior, '9.9.9', NOW);
    expect(Object.hasOwn(result.features, 'gateLevel')).toBe(true);
    expect(result.features.gateLevel).toBe(value);
  });

  it('over a prior install with no key writes none', () => {
    const result = buildHudOnlyManifest(fullInstall(), '9.9.9', NOW);
    expect(Object.hasOwn(result.features, 'gateLevel')).toBe(false);
  });

  it('a fresh record holds no key', () => {
    const result = buildHudOnlyManifest(null, '9.9.9', NOW);
    expect(Object.hasOwn(result.features, 'gateLevel')).toBe(false);
  });
});

describe('installedVersionMatches', () => {
  it('is true only when the recorded and running versions are equal', () => {
    expect(installedVersionMatches('3.3.0', '3.3.0')).toBe(true);
    expect(installedVersionMatches('3.2.0', '3.3.0')).toBe(false);
    expect(installedVersionMatches('3.4.0', '3.3.0')).toBe(false);
  });

  it('known-bad probe: an unknown running version is a difference, never a match', () => {
    expect(installedVersionMatches('3.3.0', null)).toBe(false);
  });
});

describe('formatHudOnlySkew', () => {
  it('says nothing when the versions agree', () => {
    expect(formatHudOnlySkew('3.3.0', '3.3.0')).toBeNull();
  });

  it('says nothing when no version is recorded (a fresh install, an unreadable manifest)', () => {
    expect(formatHudOnlySkew(null, '3.3.0')).toBeNull();
    expect(formatHudOnlySkew(null, null)).toBeNull();
  });

  it.each([
    ['an older recorded version', '3.2.0', '3.3.0'],
    ['a newer recorded version', '3.4.0', '3.3.0'],
  ])('names both versions and ends with the remedy for %s', (_label, recorded, running) => {
    const message = formatHudOnlySkew(recorded, running);
    expect(message).toContain(`devflow ${recorded}`);
    expect(message).toContain(`CLI is ${running}`);
    expect(message?.endsWith('run `devflow init` to update the prompts.')).toBe(true);
  });

  it('an unknown running version is a difference and says so', () => {
    const message = formatHudOnlySkew('3.3.0', null);
    expect(message).toContain('devflow 3.3.0');
    expect(message).toContain('of unknown version');
    expect(message).toContain('`devflow init`');
  });

  it('prints a recorded version with its control characters replaced', () => {
    // The manifest check on `version` is only that it is truthy, so a hand-edited
    // file can put terminal escapes and a newline in it. The escapes are written
    // as source escapes: tests/guards/no-control-bytes.test.ts forbids raw bytes.
    const message = formatHudOnlySkew('3.2.0\u001b[31m\u0007\n', '3.3.0');
    expect(message).toContain('devflow 3.2.0?[31m??');
    expect([...(message ?? '')].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)).toBe(false);
  });
});

describe('init --security none clears the managed deny list too', () => {
  // The managed-settings path is a root-owned system file with no env seam, so
  // the e2e re-init covers only the user-settings arm; this pins the managed arm.
  const src = readFileSync(path.resolve(import.meta.dirname, '..', 'src', 'cli', 'commands', 'init.ts'), 'utf-8');

  it('uses the init prompt policy to remove a detected managed deny list', () => {
    const noneAt = src.indexOf("} else if (securityMode === 'none') {");
    expect(noneAt).toBeGreaterThan(-1);
    // The branch ends at the exhaustive guard that follows it.
    const endAt = src.indexOf('const _exhaustive: never = securityMode;', noneAt);
    expect(endAt).toBeGreaterThan(noneAt);
    const branch = src.slice(noneAt, endAt);

    expect(branch).toContain('await stripUserSecurityDenyList(userSettingsPath)');
    const guardAt = branch.indexOf('if (managedDenyDetected) {');
    const removeAt = branch.indexOf('describeManagedDenyRemoval(await removeManagedDenyList(rootDir, verbose, undefined, canAsk))');
    expect(guardAt).toBeGreaterThan(-1);
    expect(removeAt, 'the removal respects the prompt policy and reports the result').toBeGreaterThan(guardAt);
  });

  it('the detection guard is set from the managed file\'s parse-safe deny state', () => {
    expect(src).toMatch(/detectDenyState\(userSettingsJson, managedExists, managedContentJson\)/);
    expect(src).toContain('managedDenyDetected = detected.managed;');
  });
});
