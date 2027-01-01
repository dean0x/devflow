import { assert, describe, it, expect } from 'vitest';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';
import {
  resolveSeedFeatures,
  resolveSeedFlags,
  resolveSeedPlugins,
  resolveUnaskedPlugins,
  resolvePluginsToInstall,
  resolveInitSeed,
  resolveExistingAttributionSuppression,
  applyCliToggles,
  resolveResetGatedInputs,
  FEATURE_DEFAULTS,
  INIT_SETTINGS,
  resolveNewInitItems,
  type FeatureSeed,
} from '../src/cli/commands/init-seed.js';
import { resolveTrackerInitState } from '../src/cli/commands/init.js';
import { DEVFLOW_PLUGINS } from '../src/core/plugins.js';
import { FLAG_REGISTRY, readViewMode, type ClaudeCodeFlag, type FlagsRecord } from '../src/core/flags.js';
import { readManifest, type ManifestData } from '../src/core/manifest.js';
import { TRACKER_PROVIDER_IDS, parseTrackerId, type TrackerProvider } from '../src/core/tracker.js';

// ── Test fixtures ─────────────────────────────────────────────────────────────

/** Minimal valid manifest with all features enabled. */
function makeManifest(overrides: Partial<ManifestData> = {}): ManifestData {
  return {
    version: '2.0.0',
    plugins: ['devflow-implement', 'devflow-code-review'],
    scope: 'user',
    features: {
      ambient: true,
      memory: true,
      hud: true,
      knowledge: true,
      curation: true,
      rules: true,
      proxy: false,
      tdd: true,
      design: false,
      // Phase 2: FlagsRecord (was string[]); no deprecated viewMode field
      flags: { tui: true, lsp: true, 'tool-search': true },
    },
    installedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

// Synthetic flag registry for isolated flag tests (BooleanFlagDef shape post Phase 1)
const MOCK_FLAGS: ClaudeCodeFlag[] = [
  { kind: 'boolean', id: 'flag-a', label: 'A', description: '', hint: '', recommended: true, target: { type: 'setting', key: 'a' }, onPayload: true, defaultValue: true },
  { kind: 'boolean', id: 'flag-b', label: 'B', description: '', hint: '', recommended: true, target: { type: 'setting', key: 'b' }, onPayload: true, defaultValue: true },
  { kind: 'boolean', id: 'flag-c', label: 'C', description: '', hint: '', recommended: false, target: { type: 'setting', key: 'c' }, onPayload: false, defaultValue: false },
  { kind: 'boolean', id: 'flag-d', label: 'D', description: '', hint: '', recommended: true, target: { type: 'setting', key: 'd' }, onPayload: true, defaultValue: true },
];

// ── resolveSeedFeatures ───────────────────────────────────────────────────────

const expectedFeatureDefaults = {
  ambient: false,
  memory: false,
  hud: true,
  knowledge: true,
  curation: false,
  rules: true,
  proxy: false,
  behavior: false,
  tdd: true,
  design: false,
  compliance: { enabled: false, frameworks: [] },
  tracker: { provider: 'github' },
  gateLevel: undefined,
} satisfies FeatureSeed;

describe('init settings registry', () => {
  it('defines each feature start and each opt-in confirmation', () => {
    expect(Object.keys(INIT_SETTINGS)).toEqual(expect.arrayContaining(Object.keys(expectedFeatureDefaults)));
    expect(Object.values(INIT_SETTINGS).filter(row => row.needsYes).map(row => row.id).sort())
      .toEqual(['archive', 'compliance', 'proxy', 'safe-delete', 'security']);
    expect(INIT_SETTINGS).toMatchObject({
      archive: { since: '3.33.0', start: false, recommended: false, question: true },
      knowledge: { start: false, recommended: true, question: true },
      gateLevel: { since: '3.7.0', start: 'standard', recommended: 'lean' },
      security: { start: 'user', recommended: 'none', question: true },
      ambient: { start: false, recommended: false, question: false },
      tdd: { since: '3.13.0', start: true, recommended: true, question: false },
    });
  });
});

describe('resolveNewInitItems', () => {
  it.each([
    { version: '3.32.1', knownSettings: undefined, expected: ['archive'] },
    { version: '3.33.0', knownSettings: undefined, expected: [] },
    { version: '3.33.0-beta.1', knownSettings: undefined, expected: ['archive', 'hud'] },
    { version: '99.0.0', knownSettings: { hud: '99.0.0' }, expected: ['archive'] },
    { version: '99.0.0', knownSettings: { hud: '99.0.0', archive: '3.32.0' }, expected: ['archive'] },
    { version: '99.0.0', knownSettings: { hud: '99.0.0', archive: '3.33.0\n' }, expected: ['archive'] },
    { version: '1.0.0', knownSettings: { hud: '1.8.0', archive: '3.33.1' }, expected: [] },
  ])('selects new rows for $version and $knownSettings', ({ version, knownSettings, expected }) => {
    const result = resolveNewInitItems(makeManifest({ version, knownSettings }), [], {
      flags: [], settings: [INIT_SETTINGS.archive, INIT_SETTINGS.hud],
    });
    expect(result.settings.map(row => row.id)).toEqual(expected);
  });

  it('names only new default-on flags and new default workflow commands', () => {
    const installed = 'devflow-implement';
    const prior = makeManifest({
      version: '3.33.0',
      plugins: [installed],
      knownPlugins: ['devflow-plan'],
      features: { ...makeManifest().features, flags: { 'flag-a': false, 'flag-b': null } },
    });
    const plugins = DEVFLOW_PLUGINS.filter(p => [installed, 'devflow-plan', 'devflow-code-review', 'devflow-ambient'].includes(p.name));
    const result = resolveNewInitItems(prior, plugins, { flags: MOCK_FLAGS });

    expect(result.settings).toEqual([]);
    expect(result.flags.map(flag => flag.id)).toEqual(['flag-d']);
    expect(result.commands.map(plugin => plugin.name)).toEqual(['devflow-code-review']);
    expect(resolveNewInitItems({ ...prior, knownPlugins: undefined }, plugins).commands).toEqual([]);
  });

  it('keeps a new default-on switch off when the manifest reader supplied its value', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-unanswered-seed-'));
    try {
      const { features: { rules, knowledge, ...features }, ...manifest } = makeManifest({ knownSettings: {} });
      await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ ...manifest, features: { ...features, kb: true } }));
      let storedFeatures: Readonly<Record<string, unknown>> | undefined;
      const saved = await readManifest(dir, { heal: false, onStoredFeatures: raw => { storedFeatures = raw; } });
      assert(saved !== null);
      expect(saved.features.rules).toBe(true);
      const result = resolveNewInitItems(saved, [], { settings: [INIT_SETTINGS.rules, INIT_SETTINGS.knowledge], storedFeatures });
      expect(result.offIfUnanswered).toEqual(['rules']);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('resolveSeedFeatures', () => {
  it('seeds design off for a fresh install and for --reset', () => {
    const prior = makeManifest({ features: { ...makeManifest().features, design: true } });
    const { seedManifest } = resolveResetGatedInputs(true, prior, null, '{}');
    expect(resolveSeedFeatures(null).design).toBe(false);
    expect(resolveSeedFeatures(seedManifest).design).toBe(false);
  });

  it.each([undefined, null, 'true', 'false', 1, 0, {}, false, true])('only seeds design on for boolean true (stored %j)', (design) => {
    const prior = {
      ...makeManifest(),
      features: { ...makeManifest().features, design },
    } as ManifestData;
    expect(resolveInitSeed(prior, '{}', DEVFLOW_PLUGINS).features.design).toBe(design === true);
  });

  it('the defaults table starts with ambient and curation off', () => {
    expect(FEATURE_DEFAULTS).toEqual(expectedFeatureDefaults);
  });

  it('uses the new install defaults when there is no manifest', () => {
    expect(resolveSeedFeatures(null)).toEqual(expectedFeatureDefaults);
  });

  it('keeps curation and memory on for a legacy manifest with neither key', async () => {
    const { features: { curation, memory, ...features }, ...manifest } = makeManifest();
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-legacy-seed-'));
    try {
      await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ ...manifest, features }));
      const prior = await readManifest(dir, { heal: false });
      expect(resolveSeedFeatures(prior)).toMatchObject({ curation: true, memory: true });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('manifest present, no config → reads ambient/hud/rules/proxy and memory/knowledge/curation from manifest', () => {
    const manifest = makeManifest({
      features: {
        ambient: false,
        memory: false,
        hud: false,
        knowledge: false,
        curation: false,
        rules: false,
        proxy: false,
        flags: [],
      },
    });
    const result = resolveSeedFeatures(manifest);
    expect(result).toEqual({
      ambient: false,
      memory: false,
      hud: false,
      knowledge: false,
      curation: false,
      rules: false,
      proxy: false,
      behavior: false,
      tdd: true,
      design: false,
      compliance: { enabled: false, frameworks: [] },
      tracker: { provider: 'github' },
    });
  });

  it('memory, curation and knowledge come from the manifest like every other feature (D-FEATURES-NARROW-ONLY)', () => {
    const manifest = makeManifest({
      features: {
        ambient: false,
        memory: false,
        hud: false,
        knowledge: false,
        curation: true,
        rules: false,
        proxy: true,
        flags: [],
      },
    });
    const result = resolveSeedFeatures(manifest);
    expect(result).toMatchObject({
      ambient: false, memory: false, hud: false, knowledge: false, curation: true, rules: false, proxy: true,
    });
  });

  it('a machine-wide off is re-seeded as off — a re-init never re-enables it (#378)', () => {
    const manifest = makeManifest({
      features: { ...makeManifest().features, memory: false, curation: false, knowledge: false },
    });
    const result = resolveSeedFeatures(manifest);
    expect(result.memory).toBe(false);
    expect(result.curation).toBe(false);
    expect(result.knowledge).toBe(false);
  });
});

// ── resolveSeedFlags ──────────────────────────────────────────────────────────

// Phase 6: resolveSeedFlags returns FlagsRecord (not string[]).
// ALL registry flags are present with their resolved values.
// FlagsRecord key-presence encodes "known": present key = known, absent = new → adopt default.
describe('resolveSeedFlags', () => {
  it('fresh (null manifestFlags) → all registry flags at their defaults', () => {
    const result = resolveSeedFlags(null, MOCK_FLAGS);
    // All 4 MOCK_FLAGS present with their default values
    expect(result['flag-a']).toBe(true);
    expect(result['flag-b']).toBe(true);
    expect(result['flag-c']).toBe(false);
    expect(result['flag-d']).toBe(true);
    expect(Object.keys(result)).toHaveLength(4);
  });

  it('fresh uses real FLAG_REGISTRY when no registry override provided', () => {
    const result = resolveSeedFlags(null);
    // All registry flags are present in the record
    expect(Object.keys(result)).toHaveLength(FLAG_REGISTRY.length);
    // Default-ON boolean flags are true
    expect(result['tui']).toBe(true);
    expect(result['tool-search']).toBe(true);
    expect(result['lsp']).toBe(true);
    expect(result['prompt-caching-1h']).toBe(true);
    expect(result['subagent-cache-5m']).toBe(true);
    expect(result['show-turn-duration']).toBe(true);
    expect(result['clear-context-on-plan']).toBe(true);
    // Default-OFF boolean flags are false
    expect(result['brief']).toBe(false);
    expect(result['disable-bundled-skills']).toBe(false);
    expect(result['pin-sonnet-4-6']).toBe(false);
    // Number flag with non-neutral default is present
    expect(result['max-concurrent-subagents']).toBe(40);
    // view-mode default is 'default' (neutralValue for the enum)
    expect(result['view-mode']).toBe('default');
  });

  it('all registry flags present in record → existing values kept', () => {
    const record: FlagsRecord = { 'flag-a': true, 'flag-b': false, 'flag-c': false, 'flag-d': false };
    const result = resolveSeedFlags(record, MOCK_FLAGS);
    expect(result['flag-a']).toBe(true);
    expect(result['flag-b']).toBe(false);
    expect(result['flag-c']).toBe(false);
    expect(result['flag-d']).toBe(false);
  });

  it('partial record (absent flags = new) → existing kept + absent flags adopt defaults', () => {
    // flag-c and flag-d absent → adopt defaults (false and true respectively)
    const record: FlagsRecord = { 'flag-a': true, 'flag-b': true };
    const result = resolveSeedFlags(record, MOCK_FLAGS);
    expect(result['flag-a']).toBe(true);
    expect(result['flag-b']).toBe(true);
    expect(result['flag-c']).toBe(false); // adopted default-OFF
    expect(result['flag-d']).toBe(true);  // adopted default-ON
  });

  it('disabled default-ON flag stays disabled when explicitly false in record', () => {
    // flag-a was known at last install, user disabled it → stays false
    const record: FlagsRecord = { 'flag-a': false, 'flag-b': true, 'flag-c': false, 'flag-d': false };
    const result = resolveSeedFlags(record, MOCK_FLAGS);
    expect(result['flag-a']).toBe(false); // stays disabled — no resurrection
    expect(result['flag-b']).toBe(true);
  });

  it('default-OFF flag present as false stays false when explicitly set', () => {
    const record: FlagsRecord = { 'flag-a': true, 'flag-b': true, 'flag-c': false, 'flag-d': true };
    const result = resolveSeedFlags(record, MOCK_FLAGS);
    expect(result['flag-c']).toBe(false);
  });

  it('empty record → adopt all registry flags at their defaults (all absent = all new)', () => {
    const result = resolveSeedFlags({}, MOCK_FLAGS);
    expect(result['flag-a']).toBe(true);
    expect(result['flag-b']).toBe(true);
    expect(result['flag-c']).toBe(false);
    expect(result['flag-d']).toBe(true);
  });

  it('unknown IDs from old manifests pass through unchanged (forward-compat)', () => {
    const record: FlagsRecord = { 'flag-a': true, 'future-flag-xyz': true };
    const result = resolveSeedFlags(record, MOCK_FLAGS);
    expect(result['future-flag-xyz']).toBe(true);
  });
});

// ── resolveSeedPlugins ────────────────────────────────────────────────────────

describe('resolveSeedPlugins', () => {
  it('fresh (null manifestPlugins) → non-optional workflow plugins preselected, empty language', () => {
    const { workflowPlugins, languagePlugins } = resolveSeedPlugins(null, undefined, DEVFLOW_PLUGINS);
    expect(languagePlugins).toEqual([]);
    // All returned workflow plugins must be non-optional
    for (const name of workflowPlugins) {
      const plugin = DEVFLOW_PLUGINS.find(p => p.name === name);
      expect(plugin).toBeDefined();
      expect(plugin!.optional).toBeFalsy();
    }
    // Should include core workflow plugins like devflow-implement
    expect(workflowPlugins).toContain('devflow-implement');
  });

  it('omits core-skills and ambient from both plugin lists on a fresh install', () => {
    const { workflowPlugins, languagePlugins } = resolveSeedPlugins(null, undefined, DEVFLOW_PLUGINS);
    const all = [...workflowPlugins, ...languagePlugins];
    expect(all).not.toContain('devflow-core-skills');
    expect(all).not.toContain('devflow-ambient');
  });

  it('knownPlugins === undefined → split existing into buckets, adopt nothing', () => {
    const manifest = ['devflow-implement', 'devflow-code-review', 'devflow-typescript'];
    const { workflowPlugins, languagePlugins } = resolveSeedPlugins(manifest, undefined, DEVFLOW_PLUGINS);
    expect(workflowPlugins.sort()).toEqual(['devflow-code-review', 'devflow-implement'].sort());
    expect(languagePlugins).toEqual(['devflow-typescript']);
  });

  it('re-init with knownPlugins: new non-optional workflow plugin ∉ knownPlugins is adopted', () => {
    // Simulate: devflow-resolve is a new non-optional plugin not seen at last install
    const manifest = ['devflow-implement', 'devflow-code-review'];
    const known = ['devflow-implement', 'devflow-code-review']; // devflow-resolve not in known

    const { workflowPlugins } = resolveSeedPlugins(manifest, known, DEVFLOW_PLUGINS);
    // devflow-resolve is non-optional and not in known → adopted
    expect(workflowPlugins).toContain('devflow-resolve');
  });

  it('optional plugin is never auto-adopted even when absent from knownPlugins', () => {
    const manifest = ['devflow-implement'];
    const known = ['devflow-implement']; // all optional plugins are "new"

    const { workflowPlugins, languagePlugins } = resolveSeedPlugins(manifest, known, DEVFLOW_PLUGINS);
    // devflow-typescript, devflow-rust etc. are optional → not adopted
    const all = [...workflowPlugins, ...languagePlugins];
    for (const name of all) {
      const plugin = DEVFLOW_PLUGINS.find(p => p.name === name);
      if (plugin) {
        // optional plugins must not have been auto-added unless they were in manifest
        if (!manifest.includes(name)) {
          expect(plugin.optional).toBeFalsy();
        }
      }
    }
  });

  it('plugin already in manifestPlugins is not duplicated when re-adopted', () => {
    const manifest = ['devflow-implement', 'devflow-resolve'];
    const known: string[] = []; // all new — but implement and resolve already in manifest

    const { workflowPlugins } = resolveSeedPlugins(manifest, known, DEVFLOW_PLUGINS);
    expect(workflowPlugins.filter(n => n === 'devflow-implement')).toHaveLength(1);
    expect(workflowPlugins.filter(n => n === 'devflow-resolve')).toHaveLength(1);
  });

  it('existing manifest plugin that is no longer selectable is excluded from buckets', () => {
    // devflow-core-skills is in manifest (stored from full install) but not selectable
    const manifest = ['devflow-core-skills', 'devflow-implement'];
    const { workflowPlugins, languagePlugins } = resolveSeedPlugins(manifest, undefined, DEVFLOW_PLUGINS);
    const all = [...workflowPlugins, ...languagePlugins];
    expect(all).not.toContain('devflow-core-skills');
    expect(all).toContain('devflow-implement');
  });
});

// ── resolvePluginsToInstall ───────────────────────────────────────────────────

describe('resolvePluginsToInstall', () => {
  const names = (plugins: readonly { name: string }[]): string[] => plugins.map(p => p.name);

  it('fresh default selection with ambient OFF does not install devflow-ambient', () => {
    expect(names(resolvePluginsToInstall([], false, DEVFLOW_PLUGINS))).not.toContain('devflow-ambient');
  });

  it('fresh default selection with ambient ON installs devflow-ambient', () => {
    expect(names(resolvePluginsToInstall([], true, DEVFLOW_PLUGINS))).toContain('devflow-ambient');
  });

  it('adds core-skills to the implement selection and adds ambient when the mode is on', () => {
    expect(names(resolvePluginsToInstall(['devflow-implement'], false, DEVFLOW_PLUGINS)))
      .toEqual(['devflow-core-skills', 'devflow-implement']);
    expect(names(resolvePluginsToInstall(['devflow-implement'], true, DEVFLOW_PLUGINS)))
      .toEqual(['devflow-core-skills', 'devflow-implement', 'devflow-ambient']);
  });

  it('installs an explicitly requested ambient plugin even with ambient off', () => {
    expect(names(resolvePluginsToInstall(['devflow-ambient'], false, DEVFLOW_PLUGINS)))
      .toEqual(['devflow-core-skills', 'devflow-ambient']);
  });

  it.each([true, false])('a re-init seeded from the first install installs the same list (ambient %s, #388 AC-3)', (ambient) => {
    const first = names(resolvePluginsToInstall([], ambient, DEVFLOW_PLUGINS));
    const seed = resolveSeedPlugins(first, DEVFLOW_PLUGINS.map(p => p.name), DEVFLOW_PLUGINS);
    const second = names(resolvePluginsToInstall(
      [...seed.workflowPlugins, ...seed.languagePlugins], ambient, DEVFLOW_PLUGINS,
    ));
    expect(second).toEqual(first);
  });
});

// ── resolveInitSeed ───────────────────────────────────────────────────────────

describe('resolveInitSeed', () => {
  it('fresh (null manifest, empty settings) → registry defaults', () => {
    const seed = resolveInitSeed(null, '{}', DEVFLOW_PLUGINS);
    expect(seed.features).toEqual(expectedFeatureDefaults);
    // flags: FlagsRecord with all registry flags at their defaults
    expect(typeof seed.flags).toBe('object');
    expect(seed.flags['tui']).toBe(true);
    expect(seed.flags['brief']).toBe(false);
    expect(seed.flags['max-concurrent-subagents']).toBe(40);
    expect(Object.keys(seed.flags)).toHaveLength(FLAG_REGISTRY.length);
    // view-mode in flags (not a separate field)
    expect(readViewMode(seed.flags)).toBe('default');
    // plugins: non-optional workflow plugins, empty language
    expect(seed.languagePlugins).toEqual([]);
    expect(seed.workflowPlugins.length).toBeGreaterThan(0);
  });

  it('view-mode: settings.json non-default wins over manifest', () => {
    // view-mode lives in flags['view-mode'] (Phase 6 — no deprecated viewMode field)
    const manifest = makeManifest({ features: { ...makeManifest().features, flags: { ...makeManifest().features.flags, 'view-mode': 'verbose' } } });
    const settings = JSON.stringify({ viewMode: 'focus' });
    const seed = resolveInitSeed(manifest, settings, DEVFLOW_PLUGINS);
    expect(readViewMode(seed.flags)).toBe('focus'); // settings beats manifest
  });

  it('view-mode: manifest used when settings.json has no viewMode or "default"', () => {
    // view-mode lives in flags['view-mode'] (Phase 6)
    const manifest = makeManifest({ features: { ...makeManifest().features, flags: { ...makeManifest().features.flags, 'view-mode': 'verbose' } } });
    const settings = JSON.stringify({ viewMode: 'default' });
    const seed = resolveInitSeed(manifest, settings, DEVFLOW_PLUGINS);
    expect(readViewMode(seed.flags)).toBe('verbose'); // settings 'default' → fall through to manifest
  });

  it('view-mode: falls back to "default" when neither settings nor manifest has one', () => {
    const manifest = makeManifest(); // no 'view-mode' in flags → resolves to 'default'
    const settings = '{}';
    const seed = resolveInitSeed(manifest, settings, DEVFLOW_PLUGINS);
    expect(readViewMode(seed.flags)).toBe('default');
  });

  it('does not mutate the manifest flags record (immutability regression — ARCH-S3)', () => {
    // Regression guard: resolveInitSeed previously wrote flags['view-mode'] in place,
    // which would corrupt manifest.features.flags if it was passed by reference.
    const manifestFlags = { tui: true, 'view-mode': 'verbose' as const };
    const manifest = makeManifest({ features: { ...makeManifest().features, flags: manifestFlags } });
    const originalViewMode = manifest.features.flags?.['view-mode'];

    resolveInitSeed(manifest, '{}', DEVFLOW_PLUGINS);

    // Manifest flags must be unchanged after the call.
    expect(manifest.features.flags?.['view-mode']).toBe(originalViewMode);
  });

  it('returned flags are a fresh copy — mutating them does not affect the manifest', () => {
    const manifest = makeManifest({ features: { ...makeManifest().features, flags: { 'view-mode': 'verbose' as const } } });
    const seed = resolveInitSeed(manifest, '{}', DEVFLOW_PLUGINS);

    (seed.flags as Record<string, unknown>)['view-mode'] = 'focus';

    // Manifest flags must remain unaffected by the caller mutating the returned record.
    expect(manifest.features.flags?.['view-mode']).toBe('verbose');
  });

  it('re-init round-trip: re-resolving from the same manifest+config produces the same seed', () => {
    // Phase 2: FlagsRecord (was string[] + viewMode); view-mode in flags record
    const manifest = makeManifest({
      features: {
        ambient: false,
        memory: true,
        hud: true,
        knowledge: false,
        curation: true,
        rules: false,
        proxy: false,
        tdd: true,
        flags: { tui: true, lsp: true, 'view-mode': 'verbose' },
      },
    });
    const settings = '{}';

    const seed1 = resolveInitSeed(manifest, settings, DEVFLOW_PLUGINS);
    const seed2 = resolveInitSeed(manifest, settings, DEVFLOW_PLUGINS);
    expect(seed1).toEqual(seed2); // pure function — same inputs, same output
  });
});

// ── applyCliToggles ───────────────────────────────────────────────────────────

describe('applyCliToggles', () => {
  // Every FeatureSeed key is present. An incomplete fixture annotated
  // `: FeatureSeed` is a TS2739 that nothing in this repo reports (tests/ is
  // outside the typechecked project and vitest only transpiles), and
  // at runtime the missing keys come back as `undefined`, which `toEqual`
  // treats as equal to absent — so the manifest-group arms would pass
  // vacuously.
  const base: FeatureSeed = {
    ambient: true,
    memory: true,
    hud: true,
    knowledge: true,
    curation: true,
    rules: true,
    proxy: false,
    behavior: false,
    tdd: true,
    design: true,
    compliance: { enabled: false, frameworks: [] },
    tracker: { provider: 'github' },
    // A concrete level, so the strict comparison below sees the key carried.
    gateLevel: 'lean',
  };

  it('empty toggles → base unchanged', () => {
    const result = applyCliToggles(base, {});
    // toStrictEqual, not toEqual: a key dropped from the result must fail here
    // rather than compare equal to the base's defined value.
    expect(result).toStrictEqual(base);
  });

  it('undefined per-key → base value preserved', () => {
    const result = applyCliToggles(base, { ambient: undefined, memory: undefined });
    expect(result.ambient).toBe(true);
    expect(result.memory).toBe(true);
  });

  it('explicit false overrides base true', () => {
    const result = applyCliToggles(base, { ambient: false, memory: false });
    expect(result.ambient).toBe(false);
    expect(result.memory).toBe(false);
    // other keys untouched
    expect(result.hud).toBe(true);
    expect(result.curation).toBe(true);
  });

  it('explicit true overrides base false', () => {
    const allFalse: FeatureSeed = {
      ambient: false, memory: false, hud: false, knowledge: false,
      curation: false, rules: false, proxy: false, behavior: false, tdd: false, design: false,
      gateLevel: undefined,
      compliance: { enabled: false, frameworks: [] },
      tracker: { provider: 'jira' },
    };
    const result = applyCliToggles(allFalse, { ambient: true, knowledge: true });
    expect(result.ambient).toBe(true);
    expect(result.knowledge).toBe(true);
    expect(result.memory).toBe(false); // untouched
    expect(result.rules).toBe(false);  // untouched
    expect(result.tracker).toStrictEqual({ provider: 'jira' }); // untouched
  });

  it('immutable: base object is not mutated', () => {
    const original = { ...base };
    applyCliToggles(base, { ambient: false });
    expect(base).toStrictEqual(original);
  });

  // The precedence rule the Recommended path relies on when it calls
  // applyCliToggles with `tracker: cliTrackerOverride ?? wizardTracker`:
  // applyCliToggles supplies the third arm (the seed), so the composed rule is
  // cliOverride ?? wizardResult ?? seed. Both arms of the seam are asserted
  // here — an explicit toggle must win, an absent one must preserve.

  it('explicit tracker toggle wins over the base seed', () => {
    const seeded: FeatureSeed = { ...base, tracker: { provider: 'github' } };
    const result = applyCliToggles(seeded, { tracker: { provider: 'linear' } });
    expect(result.tracker).toStrictEqual({ provider: 'linear' });
    // Not the same object as the toggle's seed-side sibling.
    expect(result.tracker).not.toBe(seeded.tracker);
  });

  it('absent tracker toggle preserves the base seed provider', () => {
    const seeded: FeatureSeed = { ...base, tracker: { provider: 'linear' } };
    const result = applyCliToggles(seeded, { ambient: false });
    expect(result.tracker).toStrictEqual({ provider: 'linear' });
    // Known-bad probe for the vacuity this fixture completion closes: the key
    // must be present, not merely undefined-equals-absent.
    expect(Object.keys(result)).toContain('tracker');
    expect(result.tracker).toBeDefined();
  });

  it('explicit compliance toggle wins while tracker stays on the seed', () => {
    const seeded: FeatureSeed = { ...base, tracker: { provider: 'jira' } };
    const result = applyCliToggles(seeded, {
      compliance: { enabled: true, frameworks: ['gdpr'] },
    });
    expect(result.compliance).toStrictEqual({ enabled: true, frameworks: ['gdpr'] });
    expect(result.tracker).toStrictEqual({ provider: 'jira' });
  });
});

// ── Phase 4 integration scenarios (WS1 composability) ────────────────────────

describe('resolveInitSeed — re-init composability (WS1)', () => {
  it('non-interactive re-init preserves existing plugin selection via workflowPlugins + languagePlugins', () => {
    // Simulate: user had devflow-implement + devflow-typescript installed; runs non-interactive
    // re-init with --recommended. Seed must carry the prior selection into selectedPlugins.
    const manifest = makeManifest({
      plugins: ['devflow-implement', 'devflow-code-review', 'devflow-typescript'],
      features: { ...makeManifest().features },
    });
    // knownPlugins snapshot written by commit 7b: all current plugin names
    const manifestWithKnown = {
      ...manifest,
      knownPlugins: DEVFLOW_PLUGINS.map(p => p.name),
      features: {
        ...manifest.features,
        knownFlags: FLAG_REGISTRY.map(f => f.id),
      },
    };

    const seed = resolveInitSeed(manifestWithKnown as unknown as typeof manifest, '{}', DEVFLOW_PLUGINS);

    // Prior workflow selection is preserved
    expect(seed.workflowPlugins).toContain('devflow-implement');
    expect(seed.workflowPlugins).toContain('devflow-code-review');
    // Prior language selection is preserved
    expect(seed.languagePlugins).toContain('devflow-typescript');
  });

  it('factory reset uses the new install defaults instead of the prior choices', () => {
    const { seedManifest, seedSettings } = resolveResetGatedInputs(true, makeManifest(), null, '{}');
    const seed = resolveInitSeed(seedManifest, seedSettings, DEVFLOW_PLUGINS);

    expect(seed.features).toEqual(expectedFeatureDefaults);
    // view-mode: 'default' (no settings, no manifest — encoded in flags)
    expect(readViewMode(seed.flags)).toBe('default');
    // workflowPlugins: only non-optional workflow plugins (fresh install defaults)
    for (const name of seed.workflowPlugins) {
      const plugin = DEVFLOW_PLUGINS.find(p => p.name === name);
      expect(plugin?.optional).toBeFalsy();
    }
    // languagePlugins: empty (fresh install)
    expect(seed.languagePlugins).toEqual([]);
  });

  describe('resolveUnaskedPlugins', () => {
    const workflowDefaults = resolveSeedPlugins(null, undefined, DEVFLOW_PLUGINS).workflowPlugins;

    it.each([
      ['no saved settings', null],
      ['a HUD-only install, which saved no plugin', { workflowPlugins: [], languagePlugins: [] }],
    ])('%s gives the defaults and the languages of the project', (_, saved) => {
      expect(resolveUnaskedPlugins(saved, ['devflow-go'], DEVFLOW_PLUGINS)).toEqual([...workflowDefaults, 'devflow-go']);
    });

    it('a saved selection stays as it is', () => {
      const saved = { workflowPlugins: ['devflow-plan'], languagePlugins: ['devflow-rust'] };
      expect(resolveUnaskedPlugins(saved, ['devflow-go'], DEVFLOW_PLUGINS)).toEqual(['devflow-plan', 'devflow-rust']);
    });
  });

  it('composability fix: --no-memory on re-init preserves other prior state via applyCliToggles', () => {
    const seed = resolveInitSeed(makeManifest(), '{}', DEVFLOW_PLUGINS);

    const seedWithMemoryDisabled: FeatureSeed = {
      ...seed.features,
      memory: false,
    };

    const result = applyCliToggles(seed.features, { memory: false });
    expect(result).toEqual(seedWithMemoryDisabled);
    // Pin the unchanged values from the prior manifest.
    expect(result.ambient).toBe(true);
    expect(result.curation).toBe(true);
    expect(result.knowledge).toBe(true);
  });
});

// ── resolveResetGatedInputs ─────────────────────────────────────────────────────

describe('resolveResetGatedInputs', () => {
  it('reset=false: passes manifest, config, and settings through unchanged', () => {
    const manifest = makeManifest();
    const config = { reviewPublication: 'full' as const };
    const settings = JSON.stringify({ viewMode: 'focus' });

    const { seedManifest, seedConfig, seedSettings } = resolveResetGatedInputs(
      false, manifest, config, settings,
    );

    expect(seedManifest).toBe(manifest);
    expect(seedConfig).toBe(config);
    expect(seedSettings).toBe(settings);
  });

  it('reset=true: discards manifest, config, and settings snapshot', () => {
    const manifest = makeManifest();
    const config = { reviewPublication: 'full' as const };
    const settings = JSON.stringify({ viewMode: 'focus' });

    const { seedManifest, seedConfig, seedSettings } = resolveResetGatedInputs(
      true, manifest, config, settings,
    );

    expect(seedManifest).toBeNull();
    expect(seedConfig).toBeNull();
    expect(seedSettings).toBe('');
  });

  it('reset=true forces view-mode "default" even when settings.json has a non-default mode', () => {
    // Regression guard: --reset must not preserve an externally-set /focus mode.
    // The bug was passing the REAL settings snapshot to resolveInitSeed under --reset,
    // which surfaced viewMode:'focus' and (with viewModeExplicit=true) survived the reset.
    const manifest = makeManifest({ features: { ...makeManifest().features } });
    const settings = JSON.stringify({ viewMode: 'focus' });

    const gated = resolveResetGatedInputs(true, manifest, null, settings);
    const seed = resolveInitSeed(gated.seedManifest, gated.seedSettings, DEVFLOW_PLUGINS);

    expect(readViewMode(seed.flags)).toBe('default');
  });

  it('reset=false preserves a non-default view-mode from the settings snapshot', () => {
    // Complement to the reset case: without --reset, an externally-set /focus survives seeding.
    const settings = JSON.stringify({ viewMode: 'focus' });
    const gated = resolveResetGatedInputs(false, null, null, settings);
    const seed = resolveInitSeed(gated.seedManifest, gated.seedSettings, DEVFLOW_PLUGINS);

    expect(readViewMode(seed.flags)).toBe('focus');
  });
});

// ── proxy seeding (resolveSeedFeatures + applyCliToggles) ─────────────────────

describe('proxy seeding', () => {
  it('FEATURE_DEFAULTS.proxy is false (Advanced-only, never auto-enabled)', () => {
    expect(FEATURE_DEFAULTS.proxy).toBe(false);
  });

  it('fresh install (null manifest) → proxy defaults to false', () => {
    const result = resolveSeedFeatures(null);
    expect(result.proxy).toBe(false);
  });

  it('manifest.features.proxy=true → seeded as true (manifest group, not config-gated)', () => {
    const manifest = makeManifest({
      features: { ...makeManifest().features, proxy: true },
    });
    const result = resolveSeedFeatures(manifest);
    expect(result.proxy).toBe(true);
  });

  it('manifest.features.proxy=false → seeded as false', () => {
    const manifest = makeManifest({
      features: { ...makeManifest().features, proxy: false },
    });
    const result = resolveSeedFeatures(manifest);
    expect(result.proxy).toBe(false);
  });

  it('--reset (null manifest) → proxy seeds as false regardless of prior state', () => {
    // --reset passes seedManifest=null via resolveResetGatedInputs; proxy must fall
    // back to FEATURE_DEFAULTS.proxy=false rather than carrying a prior true value.
    const result = resolveSeedFeatures(null);
    expect(result.proxy).toBe(false);
  });

  it('applyCliToggles: --proxy overrides seed proxy=false', () => {
    const seed: FeatureSeed = { ...FEATURE_DEFAULTS, ambient: true, proxy: false };
    const result = applyCliToggles(seed, { proxy: true });
    expect(result.proxy).toBe(true);
    // other fields untouched
    expect(result.ambient).toBe(true);
    expect(result.memory).toBe(FEATURE_DEFAULTS.memory);
  });

  it('applyCliToggles: --no-proxy overrides seed proxy=true', () => {
    const seed: FeatureSeed = { ...FEATURE_DEFAULTS, proxy: true };
    const result = applyCliToggles(seed, { proxy: false });
    expect(result.proxy).toBe(false);
  });

  it('applyCliToggles: undefined proxy toggle preserves seed value', () => {
    const seed: FeatureSeed = { ...FEATURE_DEFAULTS, proxy: true };
    const result = applyCliToggles(seed, {}); // no proxy toggle
    expect(result.proxy).toBe(true);
  });

  it('resolveInitSeed: proxy included in features result', () => {
    const manifest = makeManifest({
      features: { ...makeManifest().features, proxy: true },
    });
    const seed = resolveInitSeed(manifest, '{}', DEVFLOW_PLUGINS);
    expect(seed.features.proxy).toBe(true);
  });
});

// ── behavior seeding (resolveSeedFeatures + applyCliToggles) ──────────────────
// D-BEHAVIOR-OPT-IN: an opt-in machine switch, manifest-gated like proxy, default off.

describe('behavior seeding', () => {
  it('FEATURE_DEFAULTS.behavior is false (opt-in, never auto-enabled)', () => {
    expect(FEATURE_DEFAULTS.behavior).toBe(false);
  });

  it('fresh install (null manifest) and --reset → behavior defaults to false', () => {
    expect(resolveSeedFeatures(null).behavior).toBe(false);
  });

  it('a manifest with no behavior key (every pre-behavior install) seeds false', () => {
    expect(resolveSeedFeatures(makeManifest()).behavior).toBe(false);
  });

  it('a recorded true is re-seeded as true — a plain re-init keeps it', () => {
    const manifest = makeManifest({ features: { ...makeManifest().features, behavior: true } });
    expect(resolveSeedFeatures(manifest).behavior).toBe(true);
  });

  it('a recorded false is re-seeded as false', () => {
    const manifest = makeManifest({ features: { ...makeManifest().features, behavior: false } });
    expect(resolveSeedFeatures(manifest).behavior).toBe(false);
  });

  it('applyCliToggles: --behavior overrides a seeded false', () => {
    const result = applyCliToggles({ ...FEATURE_DEFAULTS, behavior: false }, { behavior: true });
    expect(result.behavior).toBe(true);
    expect(result.proxy).toBe(FEATURE_DEFAULTS.proxy);
  });

  it('applyCliToggles: --no-behavior overrides a seeded true', () => {
    expect(applyCliToggles({ ...FEATURE_DEFAULTS, behavior: true }, { behavior: false }).behavior).toBe(false);
  });

  it('applyCliToggles: no flag preserves the seeded value', () => {
    expect(applyCliToggles({ ...FEATURE_DEFAULTS, behavior: true }, {}).behavior).toBe(true);
    expect(applyCliToggles({ ...FEATURE_DEFAULTS, behavior: false }, {}).behavior).toBe(false);
  });

  it('resolveInitSeed: behavior is part of the features result', () => {
    const manifest = makeManifest({ features: { ...makeManifest().features, behavior: true } });
    expect(resolveInitSeed(manifest, '{}', DEVFLOW_PLUGINS).features.behavior).toBe(true);
  });
});

// ── tdd seeding (resolveSeedFeatures + applyCliToggles) ───────────────────────

describe('tdd seeding', () => {
  it('FEATURE_DEFAULTS.tdd is true (the switch is on unless a machine turns it off)', () => {
    expect(FEATURE_DEFAULTS.tdd).toBe(true);
  });

  it('fresh install (null manifest) and --reset → tdd on', () => {
    expect(resolveSeedFeatures(null).tdd).toBe(true);
  });

  it('a manifest with no tdd key (every pre-tdd install) seeds on', () => {
    const { tdd: _tdd, ...withoutTdd } = makeManifest().features;
    expect(resolveSeedFeatures(makeManifest({ features: withoutTdd as ManifestData['features'] })).tdd).toBe(true);
  });

  it('a manifest with tdd off keeps it off across a re-init, and one with tdd on keeps it on', () => {
    expect(resolveSeedFeatures(makeManifest({ features: { ...makeManifest().features, tdd: false } })).tdd).toBe(false);
    expect(resolveSeedFeatures(makeManifest({ features: { ...makeManifest().features, tdd: true } })).tdd).toBe(true);
  });

  it('applyCliToggles: a seeded tdd passes through untouched when no toggle names it', () => {
    expect(applyCliToggles({ ...FEATURE_DEFAULTS, tdd: false }, { ambient: true }).tdd).toBe(false);
    expect(applyCliToggles({ ...FEATURE_DEFAULTS, tdd: true }, {}).tdd).toBe(true);
  });

  it('resolveInitSeed: tdd is part of the features result', () => {
    const manifest = makeManifest({ features: { ...makeManifest().features, tdd: false } });
    expect(resolveInitSeed(manifest, '{}', DEVFLOW_PLUGINS).features.tdd).toBe(false);
  });
});

// ── compliance seeding (resolveSeedFeatures + applyCliToggles) ────────────────
// Canonical home for init-seed compliance coverage (moved from compliance-cli.test.ts).
// Compliance is manifest-gated (like proxy), never config.json-gated.

describe('compliance seeding', () => {
  /** Manifest fixture with explicit compliance field (required by ManifestData.features). */
  function makeComplianceManifest(compliance: { enabled: boolean; frameworks: string[] }): ManifestData {
    return makeManifest({
      features: {
        ...makeManifest().features,
        compliance,
      },
    });
  }

  it('FEATURE_DEFAULTS.compliance is {enabled:false, frameworks:[]} (opt-in, never auto-enabled)', () => {
    expect(FEATURE_DEFAULTS.compliance).toEqual({ enabled: false, frameworks: [] });
  });

  it('fresh install (null manifest) → compliance defaults to disabled', () => {
    const result = resolveSeedFeatures(null);
    expect(result.compliance).toEqual({ enabled: false, frameworks: [] });
  });

  it('manifest.features.compliance=enabled → seeded as enabled (manifest-group, not config-gated)', () => {
    const manifest = makeComplianceManifest({ enabled: true, frameworks: ['gdpr', 'hipaa'] });
    const result = resolveSeedFeatures(manifest);
    expect(result.compliance).toEqual({ enabled: true, frameworks: ['gdpr', 'hipaa'] });
  });

  it('manifest.features.compliance=disabled → seeded as disabled', () => {
    const manifest = makeComplianceManifest({ enabled: false, frameworks: [] });
    const result = resolveSeedFeatures(manifest);
    expect(result.compliance).toEqual({ enabled: false, frameworks: [] });
  });

  it('disable-keeps-frameworks: disabled manifest with non-empty frameworks → seeded with frameworks', () => {
    const manifest = makeComplianceManifest({ enabled: false, frameworks: ['sox', 'hipaa'] });
    const result = resolveSeedFeatures(manifest);
    expect(result.compliance).toEqual({ enabled: false, frameworks: ['sox', 'hipaa'] });
  });

  it('resolveSeedFeatures: compliance seed is a defensive copy (not a reference to manifest.features.compliance)', () => {
    const manifest = makeComplianceManifest({ enabled: true, frameworks: ['gdpr'] });
    const result = resolveSeedFeatures(manifest);
    expect(result.compliance.frameworks).not.toBe(manifest.features.compliance!.frameworks);
  });

  it('--reset (null seedManifest) → compliance falls back to FEATURE_DEFAULTS', () => {
    const manifest = makeComplianceManifest({ enabled: true, frameworks: ['gdpr', 'sox', 'hipaa'] });
    const { seedManifest } = resolveResetGatedInputs(true, manifest, null, '{}');
    const seed = resolveInitSeed(seedManifest, '', DEVFLOW_PLUGINS);
    expect(seed.features.compliance).toEqual({ enabled: false, frameworks: [] });
  });

  it('--no-reset preserves existing manifest compliance', () => {
    const manifest = makeComplianceManifest({ enabled: true, frameworks: ['pci-dss'] });
    const { seedManifest } = resolveResetGatedInputs(false, manifest, null, '{}');
    const seed = resolveInitSeed(seedManifest, '', DEVFLOW_PLUGINS);
    expect(seed.features.compliance).toEqual({ enabled: true, frameworks: ['pci-dss'] });
  });

  it('applyCliToggles: --compliance gdpr,soc2 → {enabled:true, frameworks:[gdpr,soc2]}', () => {
    const seed: FeatureSeed = { ...FEATURE_DEFAULTS, ambient: true, compliance: { enabled: false, frameworks: [] } };
    const result = applyCliToggles(seed, { compliance: { enabled: true, frameworks: ['gdpr', 'soc2'] } });
    expect(result.compliance).toEqual({ enabled: true, frameworks: ['gdpr', 'soc2'] });
    // Other fields untouched
    expect(result.ambient).toBe(true);
    expect(result.proxy).toBe(FEATURE_DEFAULTS.proxy);
  });

  it('applyCliToggles: --no-compliance preserves existing frameworks (disable-keeps-frameworks)', () => {
    const seed: FeatureSeed = { ...FEATURE_DEFAULTS, compliance: { enabled: true, frameworks: ['gdpr'] } };
    const result = applyCliToggles(seed, { compliance: { enabled: false, frameworks: ['gdpr'] } });
    expect(result.compliance.enabled).toBe(false);
    expect(result.compliance.frameworks).toEqual(['gdpr']);
  });

  it('applyCliToggles: --compliance "" (zero frameworks) → {enabled:true, frameworks:[]}', () => {
    const seed: FeatureSeed = { ...FEATURE_DEFAULTS, compliance: { enabled: false, frameworks: [] } };
    const result = applyCliToggles(seed, { compliance: { enabled: true, frameworks: [] } });
    expect(result.compliance).toEqual({ enabled: true, frameworks: [] });
  });

  it('applyCliToggles: undefined compliance toggle → seed compliance unchanged', () => {
    const seed: FeatureSeed = { ...FEATURE_DEFAULTS, compliance: { enabled: true, frameworks: ['sox'] } };
    const result = applyCliToggles(seed, {}); // no compliance toggle
    expect(result.compliance).toEqual({ enabled: true, frameworks: ['sox'] });
  });

  it('resolveInitSeed: compliance included in features result', () => {
    const manifest = makeComplianceManifest({ enabled: true, frameworks: ['gdpr'] });
    const seed = resolveInitSeed(manifest, '{}', DEVFLOW_PLUGINS);
    expect(seed.features.compliance).toEqual({ enabled: true, frameworks: ['gdpr'] });
  });
});

// ── tracker seeding ───────────────────────────────────────────────────────────

describe('tracker seeding', () => {
  /** Manifest fixture with an explicit tracker field. */
  function makeTrackerManifest(tracker: { provider: TrackerProvider }): ManifestData {
    return makeManifest({
      features: {
        ...makeManifest().features,
        tracker,
      },
    });
  }

  it('FEATURE_DEFAULTS.tracker is {provider:"github"} — the silent default for every existing install', () => {
    expect(FEATURE_DEFAULTS.tracker).toEqual({ provider: 'github' });
  });

  it('fresh install (null manifest) → tracker defaults to github', () => {
    const result = resolveSeedFeatures(null);
    expect(result.tracker).toEqual({ provider: 'github' });
  });

  it('manifest.features.tracker=jira → seeded as jira (manifest-group, not config-gated)', () => {
    const result = resolveSeedFeatures(makeTrackerManifest({ provider: 'jira' }));
    expect(result.tracker).toEqual({ provider: 'jira' });
  });

  it('the tracker seed is a defensive copy, never a reference to FEATURE_DEFAULTS.tracker', () => {
    // Without the spread, `manifest?.features.tracker ?? FEATURE_DEFAULTS.tracker`
    // hands back the module-level default BY REFERENCE and a downstream mutation
    // corrupts it process-wide.
    const result = resolveSeedFeatures(null);
    expect(result.tracker).not.toBe(FEATURE_DEFAULTS.tracker);
    result.tracker.provider = 'jira';
    expect(FEATURE_DEFAULTS.tracker).toEqual({ provider: 'github' });
  });

  it('the tracker seed is a defensive copy, never a reference to the manifest value', () => {
    const manifest = makeTrackerManifest({ provider: 'jira' });
    const result = resolveSeedFeatures(manifest);
    expect(result.tracker).not.toBe(manifest.features.tracker);
  });

  it('--reset (null seedManifest) → tracker falls back to github (AC-3.20 / EC-62)', () => {
    const manifest = makeTrackerManifest({ provider: 'linear' });
    const { seedManifest } = resolveResetGatedInputs(true, manifest, null, '{}');
    const seed = resolveInitSeed(seedManifest, '', DEVFLOW_PLUGINS);
    expect(seed.features.tracker).toEqual({ provider: 'github' });
  });

  it('--no-reset preserves the existing manifest provider', () => {
    const manifest = makeTrackerManifest({ provider: 'jira' });
    const { seedManifest } = resolveResetGatedInputs(false, manifest, null, '{}');
    const seed = resolveInitSeed(seedManifest, '', DEVFLOW_PLUGINS);
    expect(seed.features.tracker).toEqual({ provider: 'jira' });
  });

  it('applyCliToggles: --tracker jira overrides the seed', () => {
    const seed: FeatureSeed = { ...FEATURE_DEFAULTS, ambient: true, tracker: { provider: 'github' } };
    const result = applyCliToggles(seed, { tracker: { provider: 'jira' } });
    expect(result.tracker).toEqual({ provider: 'jira' });
    // Other fields untouched
    expect(result.ambient).toBe(true);
    expect(result.compliance).toEqual(FEATURE_DEFAULTS.compliance);
  });

  it('applyCliToggles: --tracker github is the off switch (decision D-E, no --no-tracker)', () => {
    const seed: FeatureSeed = { ...FEATURE_DEFAULTS, tracker: { provider: 'linear' } };
    const result = applyCliToggles(seed, { tracker: { provider: 'github' } });
    expect(result.tracker).toEqual({ provider: 'github' });
  });

  it('applyCliToggles: undefined tracker toggle → seed tracker unchanged', () => {
    const seed: FeatureSeed = { ...FEATURE_DEFAULTS, tracker: { provider: 'jira' } };
    const result = applyCliToggles(seed, {});
    expect(result.tracker).toEqual({ provider: 'jira' });
  });

  it('resolveInitSeed: tracker included in the features result', () => {
    const seed = resolveInitSeed(makeTrackerManifest({ provider: 'linear' }), '{}', DEVFLOW_PLUGINS);
    expect(seed.features.tracker).toEqual({ provider: 'linear' });
  });
});

// ── gate level seeding ──────────────────────────────────────────────────────────
//
// The seed copies the machine gate level from the manifest exactly as stored, with no
// default operator: a stored `null`, `false`, zero or empty string must reach the full
// manifest write unchanged. The value is `undefined` only when the manifest holds no key,
// is absent, or the seed is a --reset seed.

describe('gate level seeding', () => {
  function makeGateManifest(gateLevel?: unknown): ManifestData {
    const base = makeManifest().features;
    return makeManifest({ features: gateLevel === undefined ? base : { ...base, gateLevel } });
  }

  it('FEATURE_DEFAULTS.gateLevel is undefined (the registry has no default level)', () => {
    expect(FEATURE_DEFAULTS.gateLevel).toBeUndefined();
  });

  it('a null manifest seeds no value', () => {
    expect(resolveSeedFeatures(null).gateLevel).toBeUndefined();
  });

  it('a manifest with no key seeds no value', () => {
    const seed = resolveSeedFeatures(makeGateManifest());
    expect(seed.gateLevel).toBeUndefined();
  });

  it('seeds every stored value as it is, malformed and falsy ones included', () => {
    const STORED: unknown[] = ['full', 'standard', 'lean', 'Lean', 'lean ', '', null, false, 0, 5, { level: 'lean' }];
    for (const value of STORED) {
      const seed = resolveSeedFeatures(makeGateManifest(value));
      expect(seed.gateLevel, `expected ${JSON.stringify(value)} to be seeded as stored`).toStrictEqual(value);
    }
  });

  it('resolveInitSeed carries the value into the features result', () => {
    const seed = resolveInitSeed(makeGateManifest('lean'), '{}', DEVFLOW_PLUGINS);
    expect(seed.features.gateLevel).toBe('lean');
  });

  it('--reset (null seedManifest) seeds no value', () => {
    const { seedManifest } = resolveResetGatedInputs(true, makeGateManifest('full'), null, '{}');
    const seed = resolveInitSeed(seedManifest, '', DEVFLOW_PLUGINS);
    expect(seed.features.gateLevel).toBeUndefined();
  });

  it('--no-reset keeps the stored value', () => {
    const { seedManifest } = resolveResetGatedInputs(false, makeGateManifest('lean'), null, '{}');
    const seed = resolveInitSeed(seedManifest, '', DEVFLOW_PLUGINS);
    expect(seed.features.gateLevel).toBe('lean');
  });

  it('applyCliToggles keeps the seed value when no toggle names it', () => {
    for (const value of ['lean', 'Lean', null, false, 0, '', undefined]) {
      const seed: FeatureSeed = { ...FEATURE_DEFAULTS, gateLevel: value };
      expect(applyCliToggles(seed, {}).gateLevel, `expected ${JSON.stringify(value)} to be kept`).toStrictEqual(value);
    }
  });

  it('applyCliToggles takes no gate level: init decides it in resolveGateLevelForInit alone', () => {
    const seed: FeatureSeed = { ...FEATURE_DEFAULTS, gateLevel: 'full' };
    // `as never`: the toggles type has no gateLevel, so a second precedence rule cannot be named.
    const result = applyCliToggles(seed, { gateLevel: 'lean' } as never);
    expect(result.gateLevel).toBe('full');
  });

  it('applyCliToggles keeps the seed value while it applies other toggles', () => {
    const seed: FeatureSeed = { ...FEATURE_DEFAULTS, gateLevel: 'full' };
    const result = applyCliToggles(seed, { hud: false, tracker: { provider: 'jira' } });
    expect(result.hud).toBe(false);
    expect(result.gateLevel).toBe('full');
  });
});

// ── resolveTrackerInitState — the --tracker boundary ──────────────────────────
//
// The whole gate between `--tracker <id>` on the command line and a machine-wide
// provider change: init calls it before any prompt and exits on a rejection.
//
// Driven by CALLING it. The lifecycle assertions below are source-level because
// Commander's `.action()` body is not unit-reachable, but this function is
// exported and pure, so a source-level stand-in here would be counting a call
// site whose behaviour is directly observable.

describe('resolveTrackerInitState', () => {
  /**
   * Named collector: the rejection message, or a loud throw.
   *
   * The three-state return makes `result.error` unreachable without narrowing,
   * and a `!` would turn "the parser accepted a value it must reject" into a
   * TypeError several frames later instead of a sentence naming the input.
   */
  function rejectionFor(option: string): string {
    const result = resolveTrackerInitState(option);
    if (result === undefined || result.ok) {
      throw new Error(
        `--tracker ${JSON.stringify(option)} must be rejected at the boundary, got ` +
        `${JSON.stringify(result)} — an accepted near-miss installs mechanics for a ` +
        'tracker the user did not name',
      );
    }
    return result.error;
  }

  it('returns undefined when the option was not supplied — no override', () => {
    expect(resolveTrackerInitState(undefined)).toBeUndefined();
  });

  it('accepts every registry ID and yields that provider, never a default', () => {
    // Ranged over the registry rather than spot-checked: a fourth provider is
    // covered the day it joins, and a parser that collapsed everything to the
    // default would fail on the first non-default row instead of slipping past
    // a test that only ever asked about github.
    expect(
      TRACKER_PROVIDER_IDS.length,
      'a one-ID registry would make the loop below unable to tell a real parse from a default',
    ).toBeGreaterThan(1);
    for (const id of TRACKER_PROVIDER_IDS) {
      expect(resolveTrackerInitState(id)).toEqual({ ok: true, value: { provider: id } });
    }
  });

  it('--tracker github is a real override, not an absent one (decision D-E)', () => {
    // There is no --no-tracker: github IS the off position, so it has to arrive
    // as an override. Reporting "no option supplied" here would let a prior jira
    // selection survive the very flag that asked for github.
    expect(resolveTrackerInitState('github')).toEqual({ ok: true, value: { provider: 'github' } });
  });

  it('rejects a near-miss and passes the strict parser\'s message through unrepaired', () => {
    // The message is compared against the parser's own rather than re-typed, so
    // this row pins the DELEGATION. The parser's hostile table is its own
    // (tests/core/tracker.test.ts) — a second copy here would prove the copy.
    const parsed = parseTrackerId('jira-cloud');
    expect(parsed.ok, 'the probe input must be one the parser rejects').toBe(false);
    expect(rejectionFor('jira-cloud')).toBe(parsed.ok ? '' : parsed.error);
    expect(rejectionFor('jira-cloud')).toContain('jira-cloud');
  });

  it('rejects the byte-inexact spellings of a valid ID', () => {
    // Reject, never repair: each of these is one keystroke from `jira`, and
    // repairing any of them would silently select a provider the user's shell
    // did not actually pass.
    for (const hostile of ['JIRA', 'jira ', ' jira', '']) {
      expect(rejectionFor(hostile)).toMatch(/tracker provider ID/);
    }
  });

  it('a non-string option is read as "not supplied" rather than parsed', () => {
    // Commander types `--tracker <id>` as required-value, so this is the
    // defensive arm: whatever else reaches it, the function never hands a
    // non-string to the parser and never invents a provider from one.
    expect(resolveTrackerInitState(true as unknown as string)).toBeUndefined();
    expect(resolveTrackerInitState(null as unknown as string)).toBeUndefined();
  });
});

// ── init.ts tracker lifecycle call sites ──────────────────────────────────────
//
// [DR-22] / [DR-10]: the attempt counters and the machine provider sentinel each
// have exactly ONE owner in src/core/tracker.ts, and `devflow init` binds each
// exactly once — into buildTrackerLifecycleIO, the single adapter
// persistManifestThenConvergeTracker drives. These are source-level assertions
// because init.ts's Commander `.action()` body is not unit-reachable; they go red
// if someone inlines an `fs.rm`, duplicates a binding, drops one, or reaches an
// owner outside the seam.
//
// Non-vacuity: each "never inlined" assertion is paired with a probe
// showing the same pattern DOES match src/core/tracker.ts, so a renamed constant
// can never make the absence check pass by matching nothing anywhere.

describe('init.ts tracker lifecycle call sites', () => {
  const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
  const INIT_SOURCE = path.join(SRC, 'cli', 'commands', 'init.ts');
  const TRACKER_SOURCE = path.join(SRC, 'core', 'tracker.ts');

  it('binds rearmTrackerInference exactly once and never inlines the removal [DR-22]', async () => {
    const source = await fs.readFile(INIT_SOURCE, 'utf-8');
    expect((source.match(/rearmInference: rearmTrackerInference,/g) ?? []).length).toBe(1);
    expect(source).not.toMatch(/\.tracker\.[a-z${}]*\.?attempts/);
    // Known-bad probe: the literal exists in the owner module, so the absence
    // assertion above is a statement about init.ts, not about a dead pattern.
    expect(await fs.readFile(TRACKER_SOURCE, 'utf-8')).toMatch(/\.tracker\.[a-z${}]*\.?attempts/);
  });

  it('binds applyTrackerSentinel exactly once and never inlines the sentinel path [DR-10]', async () => {
    const source = await fs.readFile(INIT_SOURCE, 'utf-8');
    expect((source.match(/applySentinel: applyTrackerSentinel,/g) ?? []).length).toBe(1);
    expect(source).not.toMatch(/\.tracker\.enabled/);
    expect(await fs.readFile(TRACKER_SOURCE, 'utf-8')).toMatch(/\.tracker\.enabled/);
  });

  it('never moves a conventions file — conventions are per provider (D-TRACKER-PER-PROVIDER-CONVENTIONS)', async () => {
    const source = await fs.readFile(INIT_SOURCE, 'utf-8');
    expect(source).not.toMatch(/renameStale|\.bak\b/);
  });

  it('reaches every owner through the one injected lifecycle seam', async () => {
    const source = await fs.readFile(INIT_SOURCE, 'utf-8');
    // Two owner calls in init.ts, each through `io.` — no direct invocation
    // that would bypass persistManifestThenConvergeTracker's ordering gate.
    expect((source.match(/\bio\.(rearmInference|applySentinel)\(/g) ?? []).length).toBe(2);
    expect((source.match(/\b(rearmTrackerInference|applyTrackerSentinel)\(/g) ?? []).length).toBe(0);
  });

  it('writes the manifest only inside the tracker lifecycle seam', async () => {
    const source = await fs.readFile(INIT_SOURCE, 'utf-8');
    // The ordering invariant — converge only what the manifest persisted — is
    // only real while the write and the owners sit in one function, so the
    // full-install path reaches the writer exclusively through the injected seam.
    expect((source.match(/\bio\.writeManifest\(/g) ?? []).length).toBe(1);
    // One definition, one call site.
    expect((source.match(/persistManifestThenConvergeTracker\(/g) ?? []).length).toBe(2);
    // Exactly one direct write remains: the --hud-only early return, which
    // preserves the prior provider verbatim and therefore owes no convergence.
    // A third write in init.ts would reopen the gap this seam closes.
    expect((source.match(/await writeManifest\(/g) ?? []).length).toBe(1);
  });

});

describe('init tracker question wiring', () => {
  const QUESTIONS_SOURCE = new URL('../src/cli/commands/init-questions.ts', import.meta.url);

  /**
   * Named collector: the `shouldRunTrackerStep({...})` call, verbatim.
   *
   * Throws rather than returning null — every assertion below reads this call,
   * so a renamed predicate would otherwise leave them examining an empty string
   * and passing.
   */
  function trackerGateCall(source: string): string {
    const call = /shouldRunTrackerStep\(\{[\s\S]*?\}\)/.exec(source);
    if (call === null) {
      throw new Error(
        'Cannot find the shouldRunTrackerStep call in init-questions.ts',
      );
    }
    return call[0];
  }

  /** Named collector: the `mode` argument line of a gate call, trimmed, or null. */
  function gateModeArgument(call: string): string | null {
    return call.split('\n').map(l => l.trim()).find(l => /^mode\s*[,:]/.test(l)) ?? null;
  }

  it('hands the gate the caller\'s mode, never a literal', async () => {
    const source = await fs.readFile(QUESTIONS_SOURCE, 'utf-8');
    const call = trackerGateCall(source);

    // runTrackerStepAt takes `mode` and must forward THAT. A literal collapses
    // the gate table to one row: `mode: 'advanced'` returns true on every TTY,
    // so a user who reached the Setup-mode prompt and chose Recommended is asked
    // a tracker question the Recommended contract says they never see — and the
    // 'recommended' call site still reads correctly, so nothing at the call site
    // shows it.
    expect(gateModeArgument(call)).toBe('mode,');

    // Known-bad probe: the same collector over a copy whose gate hardcodes the
    // mode reports the literal, so the assertion above is a statement about the
    // shipped call rather than about a shape the collector cannot express.
    const wounded = call.replace('mode,', "mode: 'advanced',");
    expect(wounded, 'the mutation must change the call, or it is not this mutation').not.toBe(call);
    expect(gateModeArgument(wounded)).toBe("mode: 'advanced',");
  });

  it('gates both wizard paths on the one shared shouldRunTrackerStep predicate', async () => {
    const source = await fs.readFile(QUESTIONS_SOURCE, 'utf-8');
    expect(source.match(/shouldRunTrackerStep\(\{/g)).toHaveLength(1);
    expect(source.match(/await runTrackerStepAt\(/g)).toHaveLength(1);
    expect(source.match(/await runTrackerStep\(\{/g)).toHaveLength(1);
    expect(source).toContain('overrides.tracker, prompts, emitMessages');
  });
});

// ── resolveExistingAttributionSuppression ─────────────────────────────────────

describe('resolveExistingAttributionSuppression (D27)', () => {
  it('returns true when exact devflow attribution shape present', () => {
    const settings = JSON.stringify({ attribution: { commit: '', pr: '' } });
    expect(resolveExistingAttributionSuppression(settings)).toBe(true);
  });

  it('returns undefined when attribution key is absent', () => {
    const settings = JSON.stringify({ other: 'value' });
    expect(resolveExistingAttributionSuppression(settings)).toBeUndefined();
  });

  it('returns undefined for custom attribution object (shape guard)', () => {
    const settings = JSON.stringify({ attribution: { commit: 'My Org', pr: 'My Org' } });
    expect(resolveExistingAttributionSuppression(settings)).toBeUndefined();
  });

  it('returns undefined for string attribution (legacy/custom)', () => {
    const settings = JSON.stringify({ attribution: 'Devflow' });
    expect(resolveExistingAttributionSuppression(settings)).toBeUndefined();
  });

  it('returns undefined for attribution with extra keys (not exact shape)', () => {
    const settings = JSON.stringify({ attribution: { commit: '', pr: '', extra: 'value' } });
    expect(resolveExistingAttributionSuppression(settings)).toBeUndefined();
  });

  it('returns undefined for attribution with non-empty strings', () => {
    const settings = JSON.stringify({ attribution: { commit: 'x', pr: '' } });
    expect(resolveExistingAttributionSuppression(settings)).toBeUndefined();
  });

  it('returns undefined on malformed JSON', () => {
    expect(resolveExistingAttributionSuppression('not json')).toBeUndefined();
  });

  it('returns undefined for empty settings string', () => {
    expect(resolveExistingAttributionSuppression('')).toBeUndefined();
  });
});

// ── resolveInitSeed — suppress-attribution seeding ───────────────────────────

describe('resolveInitSeed — suppress-attribution seeding (D27)', () => {
  it('fresh install (null manifest) → suppress-attribution defaults to false', () => {
    const seed = resolveInitSeed(null, JSON.stringify({}), DEVFLOW_PLUGINS);
    expect(seed.flags['suppress-attribution']).toBe(false);
  });

  it('settings.json with exact devflow attribution → seeds true (overrides manifest false)', () => {
    const settings = JSON.stringify({ attribution: { commit: '', pr: '' } });
    const manifest = makeManifest({ features: { ...makeManifest().features, flags: { 'suppress-attribution': false } } });
    const seed = resolveInitSeed(manifest, settings, DEVFLOW_PLUGINS);
    expect(seed.flags['suppress-attribution']).toBe(true);
  });

  it('manifest has suppress-attribution:true, no exact settings shape → seeds true', () => {
    const manifest = makeManifest({
      features: { ...makeManifest().features, flags: { 'suppress-attribution': true } },
    });
    const seed = resolveInitSeed(manifest, JSON.stringify({}), DEVFLOW_PLUGINS);
    expect(seed.flags['suppress-attribution']).toBe(true);
  });

  it('custom attribution in settings, manifest flag false → seeds false (shape guard)', () => {
    const settings = JSON.stringify({ attribution: { commit: 'My Org', pr: 'My Org' } });
    const manifest = makeManifest({
      features: { ...makeManifest().features, flags: { 'suppress-attribution': false } },
    });
    const seed = resolveInitSeed(manifest, settings, DEVFLOW_PLUGINS);
    expect(seed.flags['suppress-attribution']).toBe(false);
  });

  it('--reset → suppress-attribution defaults to false even when settings has exact shape', () => {
    const settings = JSON.stringify({ attribution: { commit: '', pr: '' } });
    const { seedManifest, seedSettings } = resolveResetGatedInputs(
      true, makeManifest(), null, settings,
    );
    const seed = resolveInitSeed(seedManifest, seedSettings, DEVFLOW_PLUGINS);
    expect(seed.flags['suppress-attribution']).toBe(false);
  });

  it('manifest has suppress-attribution: null (deliberate unset) → resolves to false', () => {
    // null = known + deliberately unset. For this boolean flag, null and false
    // both delete the target settings key; the resolved seed must be exactly false.
    const manifest = makeManifest({
      features: { ...makeManifest().features, flags: { 'suppress-attribution': null, tui: true } },
    });
    const seed = resolveInitSeed(manifest, JSON.stringify({}), DEVFLOW_PLUGINS);
    expect(seed.flags['suppress-attribution']).toBe(false);
    // Non-vacuity: neighbouring flag from prior manifest survives unchanged.
    expect(seed.flags['tui']).toBe(true);
  });
});

// ── resolveInitSeed — D-ADOPT-RESPECTS-USER (subagent-cache-5m) ───────────────
//
// A guarded setting flag that is absent from the manifest is adopted at its
// defaultValue. When the settings already hold a value the flag's guard does not
// recognise (a user's own "1h"), adopting ON would overwrite it on the next write —
// so the flag seeds OFF and init leaves the value alone.

describe('resolveInitSeed — D-ADOPT-RESPECTS-USER (subagent-cache-5m)', () => {
  const FLAG = 'subagent-cache-5m';
  const withFlags = (flags: FlagsRecord) =>
    makeManifest({ features: { ...makeManifest().features, flags } });
  const settingsWith = (value: unknown): string => JSON.stringify({ subagentPromptCacheTtl: value });

  it('re-init over a user "1h" with the flag absent from the manifest → seeds OFF (AC-203)', () => {
    const seed = resolveInitSeed(withFlags({ tui: true }), settingsWith('1h'), DEVFLOW_PLUGINS);
    expect(seed.flags[FLAG]).toBe(false);
    // Non-vacuity: neighbours of the same manifest are untouched by the rule.
    expect(seed.flags['tui']).toBe(true);
    expect(seed.flags['prompt-caching-1h']).toBe(true);
  });

  it('no manifest at all but a user "1h" on disk → seeds OFF', () => {
    const seed = resolveInitSeed(null, settingsWith('1h'), DEVFLOW_PLUGINS);
    expect(seed.flags[FLAG]).toBe(false);
  });

  it('a user value that is not a string is also respected', () => {
    expect(resolveInitSeed(null, settingsWith({ main: '1h' }), DEVFLOW_PLUGINS).flags[FLAG]).toBe(false);
    expect(resolveInitSeed(null, settingsWith(null), DEVFLOW_PLUGINS).flags[FLAG]).toBe(false);
  });

  it('flag absent and no key on disk → adopted at the default (ON)', () => {
    expect(resolveInitSeed(withFlags({ tui: true }), JSON.stringify({}), DEVFLOW_PLUGINS).flags[FLAG]).toBe(true);
    expect(resolveInitSeed(null, JSON.stringify({}), DEVFLOW_PLUGINS).flags[FLAG]).toBe(true);
  });

  it('flag absent and the managed "5m" on disk → adopted ON', () => {
    expect(resolveInitSeed(withFlags({ tui: true }), settingsWith('5m'), DEVFLOW_PLUGINS).flags[FLAG]).toBe(true);
  });

  it('a malformed or empty settings snapshot never blocks adoption', () => {
    expect(resolveInitSeed(null, 'not json', DEVFLOW_PLUGINS).flags[FLAG]).toBe(true);
    expect(resolveInitSeed(null, '', DEVFLOW_PLUGINS).flags[FLAG]).toBe(true);
  });

  it('a flag the manifest already records keeps its recorded value over a user "1h"', () => {
    expect(resolveInitSeed(withFlags({ [FLAG]: true }), settingsWith('1h'), DEVFLOW_PLUGINS).flags[FLAG]).toBe(true);
    expect(resolveInitSeed(withFlags({ [FLAG]: false }), settingsWith('1h'), DEVFLOW_PLUGINS).flags[FLAG]).toBe(false);
    expect(resolveInitSeed(withFlags({ [FLAG]: null }), settingsWith('1h'), DEVFLOW_PLUGINS).flags[FLAG]).toBeNull();
  });

  it('--reset overwrites: the emptied settings snapshot seeds the flag ON (a reset restores factory defaults)', () => {
    const { seedManifest, seedSettings } = resolveResetGatedInputs(
      true, withFlags({ tui: true }), null, settingsWith('1h'),
    );
    expect(resolveInitSeed(seedManifest, seedSettings, DEVFLOW_PLUGINS).flags[FLAG]).toBe(true);
  });

  it('leaves the suppress-attribution seeding unchanged (custom value absent from manifest → OFF)', () => {
    const custom = JSON.stringify({ attribution: { commit: 'Acme', pr: 'Acme' } });
    expect(resolveInitSeed(withFlags({ tui: true }), custom, DEVFLOW_PLUGINS).flags['suppress-attribution']).toBe(false);
    const managed = JSON.stringify({ attribution: { commit: '', pr: '' } });
    expect(resolveInitSeed(withFlags({ tui: true }), managed, DEVFLOW_PLUGINS).flags['suppress-attribution']).toBe(true);
  });
});
