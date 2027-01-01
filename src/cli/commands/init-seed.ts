/**
 * Pure seeding helpers for devflow init.
 *
 * Computes the initial state (seed) for init prompts from:
 * - The existing manifest (from a prior install)
 * - The current settings.json snapshot (for view-mode resolution)
 * - The plugin registry
 *
 * All exported functions are pure — no I/O, no side effects.
 *
 * Seeding helpers are CLI-init-specific logic, so they live
 * beside init.ts in src/cli/commands/ rather than in src/core/ (which holds
 * agent-neutral, target-agnostic utilities).
 */

import {
  resolveExistingViewMode,
  settingHoldsManagedShape,
  respectUserOwnedSettings,
  FLAG_REGISTRY,
  defaultValueOf,
  isNeutral,
  readViewMode,
  type ClaudeCodeFlag,
  type FlagsRecord,
  type ViewMode,
} from '../../core/flags.js';
import { type FeatureConfig } from '../../core/feature-config.js';
import { isOptInFeatureOn } from '../../core/feature-switch.js';
import { DEFAULT_GATE_LEVEL, type GateLevel } from '../../core/gate-level.js';
import { isKnownSetting, type ManifestData, type SecurityMode } from '../../core/manifest.js';
import { partitionSelectablePlugins, type PluginDefinition } from '../../core/plugins.js';
import { type ComplianceFeatureState } from '../../core/compliance.js';
import { DEFAULT_TRACKER_PROVIDER, type TrackerFeatureState } from '../../core/tracker.js';

// ── Types ─────────────────────────────────────────────────────────────────────

export type InitSource =
  | { readonly kind: 'new'; readonly choices: null; readonly hudOnly: ManifestData | null }
  | { readonly kind: 'saved'; readonly choices: ManifestData; readonly hudOnly: null }
  | { readonly kind: 'uninstall-copy'; readonly choices: ManifestData; readonly hudOnly: ManifestData | null }
  | { readonly kind: 'rejected'; readonly choices: null; readonly hudOnly: null };

export function isHudOnlyManifest(manifest: ManifestData): boolean {
  return manifest.plugins.length === 0 && manifest.knownPlugins === undefined;
}

/** Classify the choices, not the artifacts. A HUD-only record holds only HUD and gate level choices. */
export function resolveInitSource(input: {
  readonly manifest: ManifestData | null;
  readonly manifestAbsent: boolean;
  readonly uninstallCopy: ManifestData | null;
  readonly reset: boolean;
}): InitSource {
  const { manifest, manifestAbsent, uninstallCopy, reset } = input;
  if (reset) return { kind: 'new', choices: null, hudOnly: null };
  if (manifest === null && !manifestAbsent) return { kind: 'rejected', choices: null, hudOnly: null };
  if (manifest !== null && !isHudOnlyManifest(manifest)) return { kind: 'saved', choices: manifest, hudOnly: null };
  if (uninstallCopy !== null) return { kind: 'uninstall-copy', choices: uninstallCopy, hudOnly: manifest };
  return { kind: 'new', choices: null, hudOnly: manifest };
}

/** Per-feature boolean state for the init seed. */
export interface FeatureSeed {
  ambient: boolean;
  memory: boolean;
  hud: boolean;
  knowledge: boolean;
  curation: boolean;
  rules: boolean;
  /** External model routing. Advanced-init only; never part of Recommended defaults. */
  proxy: boolean;
  /**
   * Behavior rule switch (D-BEHAVIOR-OPT-IN) — seeded from the manifest, off by default:
   * opt-in, never auto-enabled, and asked only in the Advanced wizard.
   */
  behavior: boolean;
  /**
   * TDD switch — seeded from the manifest, on by default. Init keeps the machine's value
   * (no wizard step, no init flag), and `--reset` seeds the default (on), as it does for the
   * other switches. `devflow tdd --enable|--disable` is the only command that sets it.
   */
  tdd: boolean;
  /** Opt-in design check. Init keeps the prior choice unless the user requests a reset. */
  design: boolean;
  /**
   * Compliance feature seed — seeded from the manifest (manifest-group, like proxy).
   * Default: {enabled:false, frameworks:[]} — compliance is opt-in, never auto-enabled.
   */
  compliance: ComplianceFeatureState;
  /**
   * Issue tracker provider seed — seeded from the manifest (manifest-group, like
   * proxy and compliance). Default: {provider:'github'} — the silent default, so
   * every existing install and every GitHub user is unaffected.
   */
  tracker: TrackerFeatureState;
  /**
   * The machine gate level, exactly as the manifest stores it: a valid level, a
   * malformed value or `null`. Required, so the compiler forces every seed site to
   * name it. It is `undefined` only when the manifest holds no key, there is no
   * manifest, or the seed is a --reset seed. The seed never defaults or narrows it:
   * the gate-level wizard step and `--gate-level` (gate-level-prompts.ts) are the
   * only places init changes it, `devflow gates --set` is the other writer, and the
   * full manifest write puts back whatever the run holds.
   */
  gateLevel: unknown;
}

interface InitSetting<Value = unknown> {
  readonly id: string;
  /** The first version in which init asked for this setting. */
  readonly since: string;
  readonly label: string;
  readonly command: string;
  readonly needsYes: boolean;
  readonly question: boolean;
  readonly start: Value;
  readonly recommended: Value;
}

const CLI = 'npx devflow-kit';
const COMPLIANCE_OFF: ComplianceFeatureState = { enabled: false, frameworks: [] };
const GITHUB_TRACKER: TrackerFeatureState = { provider: DEFAULT_TRACKER_PROVIDER };

type SettingValues = Omit<FeatureSeed, 'gateLevel'> & {
  gateLevel: GateLevel;
  archive: boolean;
  safeDelete: boolean;
  security: SecurityMode;
  attribution: boolean;
};

export const INIT_SETTINGS = {
  archive: {
    id: 'archive', since: '3.33.0', label: 'Unified long-term memory', command: `${CLI} archive --enable`,
    needsYes: true, question: true, start: false, recommended: false,
  },
  hud: {
    id: 'hud', since: '1.8.0', label: 'Status line', command: `${CLI} hud --enable`,
    needsYes: false, question: true, start: true, recommended: true,
  },
  knowledge: {
    id: 'knowledge', since: '2.0.0', label: 'Feature knowledge', command: `${CLI} knowledge --enable`,
    needsYes: false, question: true, start: false, recommended: true,
  },
  rules: {
    id: 'rules', since: '2.0.0', label: 'Rules', command: `${CLI} rules --enable`,
    needsYes: false, question: true, start: true, recommended: true,
  },
  proxy: {
    id: 'proxy', since: '2.0.0', label: 'External models', command: `${CLI} proxy --enable`,
    needsYes: true, question: true, start: false, recommended: false,
  },
  compliance: {
    id: 'compliance', since: '2.0.0', label: 'Compliance', command: `${CLI} compliance --enable`,
    needsYes: true, question: true, start: COMPLIANCE_OFF, recommended: COMPLIANCE_OFF,
  },
  tracker: {
    id: 'tracker', since: '2.5.0', label: 'Issue tracker', command: `${CLI} tracker --set github`,
    needsYes: false, question: true, start: GITHUB_TRACKER, recommended: GITHUB_TRACKER,
  },
  gateLevel: {
    id: 'gate-level', since: '3.8.0', label: 'Gate level', command: `${CLI} gates --set lean`,
    needsYes: false, question: true, start: DEFAULT_GATE_LEVEL, recommended: 'lean',
  },
  safeDelete: {
    id: 'safe-delete', since: '1.0.0', label: 'Safe-delete', command: `${CLI} safe-delete --enable`,
    needsYes: true, question: true, start: true, recommended: true,
  },
  security: {
    id: 'security', since: '1.0.0', label: 'Deny list', command: `${CLI} security --enable`,
    // Only the managed location needs confirmation.
    needsYes: true, question: true, start: 'user', recommended: 'none',
  },
  ambient: {
    id: 'ambient', since: '1.1.0', label: 'Ambient mode', command: `${CLI} ambient --enable`,
    needsYes: false, question: false, start: false, recommended: false,
  },
  memory: {
    id: 'memory', since: '1.0.0', label: 'Working memory', command: `${CLI} memory --enable`,
    needsYes: false, question: false, start: false, recommended: false,
  },
  curation: {
    id: 'curation', since: '2.0.0', label: 'Curation', command: `${CLI} curation --enable`,
    needsYes: false, question: false, start: false, recommended: false,
  },
  behavior: {
    id: 'behavior', since: '3.5.0', label: 'Behavior rule', command: `${CLI} behavior --enable`,
    needsYes: false, question: false, start: false, recommended: false,
  },
  attribution: {
    id: 'suppress-attribution', since: '2.4.0', label: 'AI label suppression', command: `${CLI} flags`,
    needsYes: false, question: false, start: false, recommended: false,
  },
  tdd: {
    id: 'tdd', since: '3.13.0', label: 'Test-driven development', command: `${CLI} tdd --enable`,
    needsYes: false, question: false, start: true, recommended: true,
  },
  design: {
    id: 'design', since: '3.22.0', label: 'Design check', command: `${CLI} design --enable`,
    needsYes: false, question: false, start: false, recommended: false,
  },
} as const satisfies { [K in keyof SettingValues]: InitSetting<SettingValues[K]> };

export const FEATURE_DEFAULTS: FeatureSeed = {
  ambient: INIT_SETTINGS.ambient.start,
  memory: INIT_SETTINGS.memory.start,
  hud: INIT_SETTINGS.hud.start,
  // Until init selects a profile, keep the current default for knowledge.
  knowledge: INIT_SETTINGS.knowledge.recommended,
  curation: INIT_SETTINGS.curation.start,
  rules: INIT_SETTINGS.rules.start,
  proxy: INIT_SETTINGS.proxy.start,
  behavior: INIT_SETTINGS.behavior.start,
  tdd: INIT_SETTINGS.tdd.start,
  design: INIT_SETTINGS.design.start,
  compliance: INIT_SETTINGS.compliance.start,
  tracker: INIT_SETTINGS.tracker.start,
  gateLevel: undefined,
};

export const MOVED_DEFAULT_SWITCHES = [
  { key: 'ambient', label: 'Ambient mode', disable: 'devflow ambient --disable' },
  { key: 'curation', label: 'Curation', disable: 'devflow curation --disable' },
] as const;

/** The complete initial state passed from the hoisted-reads block to init prompts. */
export interface InitSeed {
  features: FeatureSeed;
  /** FlagsRecord with all registry flags at their resolved values. view-mode is encoded here. */
  flags: FlagsRecord;
  workflowPlugins: string[];
  languagePlugins: string[];
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** A normalized feature value does not prove that the manifest stored it. */
function hasStoredSwitch(features: Readonly<Record<string, unknown>>, id: string): boolean {
  const hasBoolean = (key: string) => Object.hasOwn(features, key) && typeof features[key] === 'boolean';
  if (id === 'knowledge') return hasBoolean(id) || hasBoolean('kb');
  if (id === 'curation') return hasBoolean(id) || hasBoolean('learning') || hasBoolean('decisions');
  return hasBoolean(id);
}

/** Find new settings, default-on flags and default workflow commands from trusted registries. */
export function resolveNewInitItems(
  manifest: ManifestData,
  plugins: PluginDefinition[],
  options: {
    readonly flags?: readonly ClaudeCodeFlag[];
    readonly settings?: readonly InitSetting[];
    readonly storedFeatures?: Readonly<Record<string, unknown>>;
  } = {},
) {
  const known = manifest.knownSettings;
  const settings = (options.settings ?? Object.values(INIT_SETTINGS)).filter(({ id, since }) => {
    if (known === undefined) return !isKnownSetting(since, manifest.version);
    return !Object.hasOwn(known, id) || !isKnownSetting(since, known[id]);
  });
  const flags = (options.flags ?? FLAG_REGISTRY).filter(flag =>
    !Object.hasOwn(manifest.features.flags, flag.id) && !isNeutral(flag, defaultValueOf(flag)),
  );
  const knownPlugins = new Set(manifest.knownPlugins);
  const installedPlugins = new Set(manifest.plugins);
  const commands = manifest.knownPlugins === undefined ? [] : partitionSelectablePlugins(plugins).workflow.filter(plugin =>
    !plugin.optional && plugin.commands.length > 0 && !knownPlugins.has(plugin.name) && !installedPlugins.has(plugin.name),
  );
  const offIfUnanswered = settings.filter(({ id, start, recommended }) =>
    (start === true || recommended === true) &&
    options.storedFeatures !== undefined && !hasStoredSwitch(options.storedFeatures, id),
  ).map(({ id }) => id);
  return { settings, flags, commands, offIfUnanswered };
}

/**
 * Resolve feature booleans for the init seed: every feature comes from
 * manifest.features, with registry defaults when the manifest is absent.
 *
 * D-FEATURES-NARROW-ONLY (src/core/feature-switch.ts): the machine switches for
 * memory, curation and knowledge are recorded in the manifest alone (a repository
 * only narrows them at read time), so the seed takes no per-repo input at all. Seeding from whatever repo init happens to run in
 * would flip the switch for EVERY repo as a side effect — a stale per-repo
 * `true` would silently re-enable a feature the user turned off. State-aware
 * re-init preserves the prior machine-wide choice, the manifest's.
 */
export function resolveSeedFeatures(manifest: ManifestData | null): FeatureSeed {
  const ambient = manifest?.features.ambient ?? FEATURE_DEFAULTS.ambient;
  const hud = manifest?.features.hud ?? FEATURE_DEFAULTS.hud;
  const rules = manifest?.features.rules ?? FEATURE_DEFAULTS.rules;
  const proxy = manifest?.features.proxy ?? FEATURE_DEFAULTS.proxy;
  // D-BEHAVIOR-OPT-IN: a manifest from before the switch has no key — it seeds the default (off).
  const behavior = manifest?.features.behavior ?? FEATURE_DEFAULTS.behavior;
  // The tdd switch: a manifest from before it reads on (readManifest), so re-init keeps what the machine holds.
  const tdd = manifest?.features.tdd ?? FEATURE_DEFAULTS.tdd;
  // Return a fresh object so callers never hold a reference to FEATURE_DEFAULTS.compliance.
  // Without the spread, `manifest?.features.compliance ?? FEATURE_DEFAULTS.compliance` returns
  // the module-level default by reference — downstream mutation would corrupt it process-wide.
  const rawCompliance = manifest?.features.compliance ?? FEATURE_DEFAULTS.compliance;
  const compliance = { ...rawCompliance, frameworks: [...rawCompliance.frameworks] };
  // Same defensive spread, same reason: `?? FEATURE_DEFAULTS.tracker` alone would
  // return the module-level default BY REFERENCE and downstream mutation would
  // corrupt it process-wide.
  const rawTracker = manifest?.features.tracker ?? FEATURE_DEFAULTS.tracker;
  const tracker = { ...rawTracker };

  const memory = manifest?.features.memory ?? FEATURE_DEFAULTS.memory;
  const knowledge = manifest?.features.knowledge ?? FEATURE_DEFAULTS.knowledge;
  const curation = manifest?.features.curation ?? FEATURE_DEFAULTS.curation;
  // The raw stored level, with no default operator: `??` would turn a stored `null`
  // into the default, and init would then write the default over a value the
  // fold reads as the strictest level.
  const gateLevel = manifest?.features.gateLevel;

  const design = isOptInFeatureOn(manifest, 'design');
  return { ambient, memory, hud, knowledge, curation, rules, proxy, behavior, tdd, design, compliance, tracker, gateLevel };
}

/**
 * Resolve the flag record for the init seed.
 *
 * Returns a FlagsRecord containing ALL registry flags at their resolved values.
 * FlagsRecord key-presence encodes the "known" concept: present key =
 * known at last install, absent key = new to this install → adopt default on seed.
 *
 * @param manifestFlags - FlagsRecord from the manifest, or null for fresh install.
 * @param registry      - Flag registry to consult; injectable for tests.
 *
 * Rules:
 *   - null manifestFlags (fresh install) → all flags at registry defaults
 *   - Entry present                      → keep (coerceFlagValue is applied at read
 *                                          time via sanitizeFlagsRecord)
 *   - Entry absent                       → adopt registry default
 *   - Unknown IDs from old manifest      → pass through unchanged (forward-compat)
 *
 * Absent key = unknown to this install → adopt default.
 * view-mode is not set here; resolveInitSeed sets flags['view-mode'] after composing.
 */
export function resolveSeedFlags(
  manifestFlags: FlagsRecord | null,
  registry: readonly ClaudeCodeFlag[] = FLAG_REGISTRY,
): FlagsRecord {
  // Fresh install → all flags at registry defaults
  if (manifestFlags === null) {
    const result: FlagsRecord = {};
    for (const flag of registry) {
      result[flag.id] = defaultValueOf(flag); // single default-rule source (CONS-M2)
    }
    return result;
  }

  // Existing install: copy present entries then adopt defaults for absent flags.
  // Unknown IDs from the old manifest pass through unchanged (forward-compat).
  const result: FlagsRecord = { ...manifestFlags };
  for (const flag of registry) {
    if (flag.id in result) continue; // known → keep
    result[flag.id] = defaultValueOf(flag); // single default-rule source (CONS-M2)
  }
  return result;
}

/**
 * Resolve the plugin selection buckets for the init seed.
 *
 * @param manifestPlugins - Plugin names stored in the existing manifest,
 *                          or null for a fresh install.
 * @param knownPlugins    - Plugin name snapshot from the last install
 *                          (manifest.knownPlugins), or undefined when the
 *                          manifest pre-dates the snapshot feature.
 * @param allPlugins      - Full plugin registry.
 *
 * Rules:
 *   - null manifestPlugins (fresh) → non-optional workflow plugins preselected,
 *     empty language list (matches current init UI defaults)
 *   - knownPlugins === undefined → split existing into workflow/language buckets,
 *     adopt nothing new
 *   - Otherwise → split + adopt newly-added non-optional selectable plugins
 *     whose name is ∉ knownPlugins and ∉ manifestPlugins
 *
 * The plugins init adds itself (devflow-core-skills, devflow-ambient) are filtered
 * out by partitionSelectablePlugins and never appear in the returned buckets.
 */
export function resolveSeedPlugins(
  manifestPlugins: string[] | null,
  knownPlugins: string[] | undefined,
  allPlugins: PluginDefinition[],
): { workflowPlugins: string[]; languagePlugins: string[] } {
  const { workflow, language } = partitionSelectablePlugins(allPlugins);
  const workflowNames = new Set(workflow.map(p => p.name));
  const languageNames = new Set(language.map(p => p.name));

  // Fresh install → non-optional workflow plugins preselected, empty language
  if (manifestPlugins === null) {
    return {
      workflowPlugins: workflow.filter(p => !p.optional).map(p => p.name),
      languagePlugins: [],
    };
  }

  // Split existing manifest plugins into the selectable buckets
  const workflowPlugins = manifestPlugins.filter(n => workflowNames.has(n));
  const languagePlugins = manifestPlugins.filter(n => languageNames.has(n));

  // Old manifest (no knownPlugins snapshot) → adopt nothing new
  if (knownPlugins === undefined) {
    return { workflowPlugins, languagePlugins };
  }

  // Re-init with a knownPlugins snapshot: adopt new non-optional selectable plugins
  const knownSet = new Set(knownPlugins);
  const manifestSet = new Set(manifestPlugins);

  for (const plugin of allPlugins) {
    if (plugin.optional) continue;            // never auto-adopt optional plugins
    if (knownSet.has(plugin.name)) continue;  // was known at last install
    if (manifestSet.has(plugin.name)) continue; // already in the selection

    if (workflowNames.has(plugin.name)) {
      workflowPlugins.push(plugin.name);
    } else if (languageNames.has(plugin.name)) {
      languagePlugins.push(plugin.name);
    }
    // Neither bucket includes the core or ambient plugin.
  }

  return { workflowPlugins, languagePlugins };
}

/**
 * The selection of an init run that asks no plugin question.
 *
 * A saved selection stays as it is: a language plugin that the user left out does not come back.
 * With no saved selection (a new install, `--reset`, or a HUD-only install) it is the default
 * workflow plugins and the language plugins that fit the project.
 */
export function resolveUnaskedPlugins(
  saved: Pick<InitSeed, 'workflowPlugins' | 'languagePlugins'> | null,
  projectLanguages: readonly string[],
  allPlugins: PluginDefinition[],
): string[] {
  const kept = saved === null ? [] : [...saved.workflowPlugins, ...saved.languagePlugins];
  if (kept.length > 0) return kept;
  return [...resolveSeedPlugins(null, undefined, allPlugins).workflowPlugins, ...projectLanguages];
}

/**
 * The plugins an init run installs, from the selection and the ambient switch.
 *
 * An empty selection starts with all non-optional plugins except `devflow-ambient`.
 * Every non-empty install includes `devflow-core-skills`.
 *
 * D-AMBIENT-FOLLOWS-SWITCH: The default selection, wizard and re-init seed
 * exclude `devflow-ambient` so the switch controls it on each path. An explicit
 * `--plugin=ambient` selects the plugin even when ambient mode is off.
 *
 * Pure function — no I/O; returns a new array, never mutates its inputs.
 */
export function resolvePluginsToInstall(
  selectedPlugins: readonly string[],
  ambientEnabled: boolean,
  allPlugins: readonly PluginDefinition[],
): PluginDefinition[] {
  let pluginsToInstall = selectedPlugins.length > 0
    ? allPlugins.filter(p => selectedPlugins.includes(p.name))
    : allPlugins.filter(p => !p.optional && p.name !== 'devflow-ambient');

  const coreSkillsPlugin = allPlugins.find(p => p.name === 'devflow-core-skills');
  if (pluginsToInstall.length > 0 && coreSkillsPlugin && !pluginsToInstall.includes(coreSkillsPlugin)) {
    pluginsToInstall = [coreSkillsPlugin, ...pluginsToInstall];
  }

  const ambientPlugin = allPlugins.find(p => p.name === 'devflow-ambient');
  if (ambientEnabled && ambientPlugin && !pluginsToInstall.includes(ambientPlugin)) {
    pluginsToInstall = [...pluginsToInstall, ambientPlugin];
  }
  return pluginsToInstall;
}

/**
 * Extract the attribution suppression state from a settings JSON string.
 *
 * Returns `true` when the exact devflow-managed attribution shape is present —
 * delegating to `settingHoldsManagedShape('suppress-attribution')`, which is the
 * single place that decides "on-disk value equals the managed shape" (consistency-01).
 * Returns `undefined` when the block is absent, holds a custom value, or JSON is
 * malformed — callers fall through to the manifest FlagsRecord entry or the registry
 * default.
 *
 * Return type is `true | undefined` (typescript-06): settings.json can signal ON or
 * nothing — never explicitly OFF. That asymmetry is load-bearing for seeding priority:
 * `undefined` lets the manifest entry or the registry default win, while `true` is an
 * unambiguous "this key was devflow-managed and active".
 *
 * Mirrors resolveExistingViewMode: returns undefined on malformed JSON, absent key,
 * or any non-devflow attribution value.
 *
 * Pure function — no I/O, no side effects.
 */
export function resolveExistingAttributionSuppression(settingsJson: string): true | undefined {
  return settingHoldsManagedShape(settingsJson, 'suppress-attribution') ? true : undefined;
}

/**
 * Compose the full init seed from manifest, settings, and registry.
 *
 * view-mode priority: existing settings.json (non-default) → manifest → 'default'.
 * suppress-attribution priority: settings.json exact devflow shape → manifest → false.
 * All flag overrides are encoded into flags so all flag state lives in one FlagsRecord
 * (fold before strip — the fold happens here).
 *
 * This is the single composition point; callers (init.ts hoist block) call this
 * once and pass `seed` down to prompt wiring.
 */
export function resolveInitSeed(
  seedManifest: ManifestData | null,
  settingsSnapshot: string,
  plugins: PluginDefinition[],
): InitSeed {
  const features = resolveSeedFeatures(seedManifest);

  // features.flags is FlagsRecord; null for fresh install (no manifest).
  // seedManifest?.features.flags may be absent at runtime on very old manifests not yet
  // healed — ?? null collapses to fresh-install behavior (all flags at registry defaults).
  const manifestFlags: FlagsRecord | null = seedManifest?.features.flags ?? null;
  const flags = respectUserOwnedSettings(
    resolveSeedFlags(manifestFlags), manifestFlags, settingsSnapshot,
  );

  const manifestPlugins: string[] | null = seedManifest !== null ? seedManifest.plugins : null;
  const { workflowPlugins, languagePlugins } = resolveSeedPlugins(
    manifestPlugins, seedManifest?.knownPlugins, plugins,
  );

  // Encode the resolved view mode into flags['view-mode'] (all flag state in FlagsRecord).
  // Priority: existing settings.json (non-default) → flags['view-mode'] from manifest → 'default'.
  // resolveExistingViewMode returns undefined when absent or 'default' — treated as no-opinion.
  const existingViewMode = resolveExistingViewMode(settingsSnapshot);
  const manifestViewMode = readViewMode(flags); // already in flags via resolveSeedFlags spread
  let resolvedViewMode: ViewMode;
  if (existingViewMode !== undefined) {
    resolvedViewMode = existingViewMode;        // settings.json non-default wins
  } else if (manifestViewMode !== 'default') {
    resolvedViewMode = manifestViewMode;        // manifest non-default wins
  } else {
    resolvedViewMode = 'default';              // fall back to neutral
  }

  // Encode resolved attribution suppression (D27) into flags['suppress-attribution'].
  // Priority: settings.json exact devflow shape → manifest FlagsRecord entry → false.
  // resolveExistingAttributionSuppression returns true only for the exact managed shape
  // {"commit":"","pr":""}; custom values return undefined so the manifest entry wins.
  const existingAttr = resolveExistingAttributionSuppression(settingsSnapshot);
  const resolvedSuppressAttr: boolean = existingAttr !== undefined
    ? existingAttr                                        // settings.json exact shape wins
    : flags['suppress-attribution'] === true;             // manifest or registry default

  // Return a fresh spread rather than mutating flags in place — keeps this function pure
  // per the module docblock and avoids aliasing if the caller inspects seed.flags.
  return {
    features,
    flags: {
      ...flags,
      'view-mode': resolvedViewMode,
      'suppress-attribution': resolvedSuppressAttr,
    },
    workflowPlugins,
    languagePlugins,
  };
}

/**
 * Resolve the three seed inputs under the --reset gate.
 *
 * --reset is a factory reset: the prior manifest, the prior project config, AND
 * the current settings.json snapshot are all discarded so the seed collapses to
 * registry defaults. Emptying the settings snapshot is essential — otherwise
 * resolveInitSeed's viewMode resolution would surface an externally-set value
 * (e.g. a /focus mode persisted in settings.json) and defeat the reset. This
 * keeps --reset faithful to its USER-LOCKED contract: viewMode is forced to
 * 'default'.
 *
 * The caller must still use the REAL (un-emptied) settings/manifest elsewhere —
 * e.g. for security deny-state detection and installedAt preservation. This
 * helper only shapes the inputs handed to resolveInitSeed.
 *
 * Pure function — no I/O, no side effects.
 */
export function resolveResetGatedInputs(
  reset: boolean,
  manifest: ManifestData | null,
  projectConfig: FeatureConfig | null,
  settingsJson: string,
): { seedManifest: ManifestData | null; seedConfig: FeatureConfig | null; seedSettings: string } {
  if (reset) {
    return { seedManifest: null, seedConfig: null, seedSettings: '' };
  }
  return { seedManifest: manifest, seedConfig: projectConfig, seedSettings: settingsJson };
}

/**
 * Apply CLI-explicit feature toggles on top of a seed's features.
 *
 * Per-key: `toggles.X ?? base.X` — an explicit CLI value (true/false) wins;
 * undefined means "user did not specify this flag, keep the seed value".
 *
 * Applies explicit --ambient/--no-ambient etc. passed alongside --recommended.
 *
 * The machine gate level is not a toggle: `resolveGateLevelForInit` (gate-level-prompts.ts)
 * is the one place that decides it (--gate-level, then the wizard answer, then the stored
 * value), and init holds that decision itself. The result carries the seed's raw value only
 * to stay a complete FeatureSeed.
 */
export function applyCliToggles(
  base: FeatureSeed,
  toggles: Partial<Omit<FeatureSeed, 'gateLevel' | 'design'>>,
): FeatureSeed {
  return {
    ambient: toggles.ambient ?? base.ambient,
    memory: toggles.memory ?? base.memory,
    hud: toggles.hud ?? base.hud,
    knowledge: toggles.knowledge ?? base.knowledge,
    curation: toggles.curation ?? base.curation,
    rules: toggles.rules ?? base.rules,
    proxy: toggles.proxy ?? base.proxy,
    behavior: toggles.behavior ?? base.behavior,
    tdd: toggles.tdd ?? base.tdd,
    design: base.design,
    compliance: toggles.compliance ?? base.compliance,
    tracker: toggles.tracker ?? base.tracker,
    gateLevel: base.gateLevel,
  };
}
