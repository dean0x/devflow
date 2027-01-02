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
  seedInitFlags,
  FLAG_REGISTRY,
  defaultValueOf,
  isNeutral,
  type ClaudeCodeFlag,
  type FlagsRecord,
} from '../../core/flags.js';
import { type FeatureConfig } from '../../core/feature-config.js';
import { isOptInFeatureOn, readStoredMachineFeature } from '../../core/feature-switch.js';
import { DEFAULT_GATE_LEVEL, type GateLevel } from '../../core/gate-level.js';
import { detectUpgrade, isKnownSetting, type ManifestData, type SecurityMode } from '../../core/manifest.js';
import { PREVIOUS_COMMAND_PLUGINS, STARTER_COMMAND_PLUGINS, partitionSelectablePlugins, type PluginDefinition } from '../../core/plugins.js';
import { type ComplianceFeatureState } from '../../core/compliance.js';
import { DEFAULT_TRACKER_PROVIDER, type TrackerFeatureState } from '../../core/tracker.js';
import type { ArchiveConsentSnapshotRead, ArchiveConsentSnapshot } from '../../core/archive-consent.js';
import { ARCHIVE_NAME } from './archive-copy.js';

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
  /** External model routing. Never part of the Recommended values. */
  proxy: boolean;
  /**
   * Behavior rule switch (D-BEHAVIOR-OPT-IN) — seeded from the manifest, off by default:
   * opt-in, never auto-enabled, and never asked.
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

/** Set this to the Devflow release with the better archive lessons. */
export const ARCHIVE_LESSONS_VERSION: string = '';

export function archiveInitSetting(lessonsVersion: string) {
  return {
    id: 'archive', since: lessonsVersion || '3.33.0', label: ARCHIVE_NAME, command: `${CLI} archive --enable`,
    needsYes: true, question: true, start: false, recommended: lessonsVersion !== '',
  } as const;
}

export type ArchiveRecommendation = {
  readonly kind: 'question' | 'notice';
  readonly expected: ArchiveConsentSnapshot;
};

/** Decide whether Recommended may ask for consent or show the opt-out box. */
export function resolveArchiveRecommendation(input: {
  readonly source: InitSource['kind'];
  readonly isTTY: boolean;
  readonly recommended?: boolean;
  readonly customize: boolean;
  readonly plugin: boolean;
  readonly reset?: boolean;
  readonly override?: boolean;
  readonly consent: ArchiveConsentSnapshotRead | undefined;
  readonly available: boolean;
}, lessonsVersion: string): ArchiveRecommendation | null {
  if (!archiveInitSetting(lessonsVersion).recommended || !input.available || !input.isTTY ||
      input.source !== 'new' || input.plugin || input.customize || input.override !== undefined || !input.consent?.ok) return null;
  const expected = input.consent.value;
  if (input.reset && input.recommended) return null;
  if (expected.kind !== 'missing' && !(input.reset && Object.keys(expected.consent.projects).length === 0)) return null;
  return { kind: input.recommended ? 'notice' : 'question', expected };
}

export function resolveArchiveInitAction(input: {
  readonly override?: boolean;
  readonly ask: boolean;
  readonly available: boolean;
  readonly isTTY: boolean;
  readonly reset?: boolean;
  readonly recommended?: boolean;
  readonly recommendedAnswer?: boolean;
  readonly recommendation: ArchiveRecommendation | null;
  readonly hasConsent: boolean;
}): 'ask' | 'explicit-yes' | 'recommended-yes' | 'off' | 'keep' | 'unavailable' {
  if (input.override === false) return 'off';
  if (input.override === true) return input.available ? 'explicit-yes' : 'unavailable';
  if (input.recommendation?.kind === 'notice' ||
      (input.recommendation?.kind === 'question' && input.recommendedAnswer === true)) return 'recommended-yes';
  if (input.reset && input.hasConsent && (input.recommended || (input.isTTY && input.recommendedAnswer === true))) return 'off';
  if (!input.available) return 'unavailable';
  return input.ask ? 'ask' : 'keep';
}

export const INIT_SETTINGS = {
  archive: archiveInitSetting(ARCHIVE_LESSONS_VERSION),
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

type InitProfile = 'start' | 'recommended';

export function resolveInitProfile(input: {
  readonly source: InitSource['kind'];
  readonly recommended?: boolean;
  readonly recommendedAnswer?: boolean;
}): InitProfile {
  return input.source === 'new' && (input.recommended || input.recommendedAnswer === true)
    ? 'recommended'
    : 'start';
}

function featureDefaults(profile: InitProfile): FeatureSeed {
  return {
    ambient: INIT_SETTINGS.ambient[profile],
    memory: INIT_SETTINGS.memory[profile],
    hud: INIT_SETTINGS.hud[profile],
    knowledge: INIT_SETTINGS.knowledge[profile],
    curation: INIT_SETTINGS.curation[profile],
    rules: INIT_SETTINGS.rules[profile],
    proxy: INIT_SETTINGS.proxy[profile],
    behavior: INIT_SETTINGS.behavior[profile],
    tdd: INIT_SETTINGS.tdd[profile],
    design: INIT_SETTINGS.design[profile],
    compliance: INIT_SETTINGS.compliance[profile],
    tracker: INIT_SETTINGS.tracker[profile],
    gateLevel: undefined,
  };
}

export const FEATURE_DEFAULTS = featureDefaults('start');

export const MOVED_DEFAULT_SWITCHES = [
  { key: 'ambient', label: 'Ambient mode', disable: `${CLI} ambient --disable` },
  { key: 'curation', label: 'Curation', disable: `${CLI} curation --disable` },
] as const;

/** The complete initial state passed from the hoisted-reads block to init prompts. */
export interface InitSeed {
  features: FeatureSeed;
  /** Flag choices before the settings file can affect them. */
  requestedFlags: FlagsRecord;
  /** Flags to show in prompts after checking the current settings. */
  flags: FlagsRecord;
  workflowPlugins: string[];
  languagePlugins: string[];
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** A normalized feature value does not prove that the manifest stored it. */
export function hasStoredSwitch(features: Readonly<Record<string, unknown>> | undefined, id: string): boolean {
  if (features === undefined) return false;
  if (id === 'knowledge' || id === 'curation') return readStoredMachineFeature(features, id) !== undefined;
  return Object.hasOwn(features, id) && typeof features[id] === 'boolean';
}

/** Find new settings, default-on flags and default workflow commands from trusted registries. */
export function resolveNewInitItems(
  manifest: ManifestData | null,
  plugins: PluginDefinition[],
  options: {
    readonly flags?: readonly ClaudeCodeFlag[];
    readonly settings?: readonly InitSetting[];
    readonly storedFeatures?: Readonly<Record<string, unknown>>;
    readonly unavailableSettings?: ReadonlySet<string>;
  } = {},
) {
  const applicable = (options.settings ?? Object.values(INIT_SETTINGS)).filter(({ id }) =>
    !options.unavailableSettings?.has(id),
  );
  const knownSettings = { ...manifest?.knownSettings };
  const settings = applicable.filter(({ id, since }) => {
    if (manifest?.knownSettings !== undefined) return !isKnownSetting(since, knownSettings[id]);
    if (!isKnownSetting(since, manifest?.version)) return true;
    knownSettings[id] = since;
    return false;
  });
  const flags = (options.flags ?? FLAG_REGISTRY).filter(flag =>
    !Object.hasOwn(manifest?.features.flags ?? {}, flag.id) && !isNeutral(flag, defaultValueOf(flag)),
  );
  const knownPlugins = new Set([...PREVIOUS_COMMAND_PLUGINS, ...manifest?.knownPlugins ?? [], ...manifest?.plugins ?? []]);
  const commands = partitionSelectablePlugins(plugins).workflow.filter(plugin =>
    !plugin.optional && !knownPlugins.has(plugin.name),
  );
  const offIfUnanswered = settings.filter(({ id, since, start, recommended }) => {
    if (options.storedFeatures === undefined || hasStoredSwitch(options.storedFeatures, id)) return false;
    // The reader supplies true for these absent switches. Keep that default only
    // for an install from a version that knew the switch.
    if (id === INIT_SETTINGS.curation.id || id === INIT_SETTINGS.memory.id || id === INIT_SETTINGS.knowledge.id) {
      const release = detectUpgrade(since, manifest?.version ?? null);
      return !release.isSameVersion && !release.isDowngrade;
    }
    return start === true || recommended === true;
  }).map(({ id }) => id);
  return { settings, flags, commands, offIfUnanswered, knownSettings };
}

/** Use the same new commands for the reminder and the manifest snapshot. */
export function resolveInitCommandRecord(input: {
  readonly registry: readonly PluginDefinition[];
  readonly installed: readonly string[];
  readonly pending: readonly PluginDefinition[];
  readonly prior: readonly string[];
  readonly asked: boolean;
  readonly partial: boolean;
}) {
  const installed = new Set(input.installed);
  const pending = input.asked ? [] : input.pending.filter(plugin => !installed.has(plugin.name));
  const deferred = new Set(pending.map(plugin => plugin.name));
  const known = input.partial ? [...input.prior] : [...new Set([
    ...input.prior,
    ...input.registry.filter(plugin => !deferred.has(plugin.name)).map(plugin => plugin.name),
  ])];
  return { known, pending };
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
export function resolveSeedFeatures(manifest: ManifestData | null, profile: InitProfile = 'start'): FeatureSeed {
  const defaults = profile === 'start' ? FEATURE_DEFAULTS : featureDefaults(profile);
  const ambient = manifest?.features.ambient ?? defaults.ambient;
  const hud = manifest?.features.hud ?? defaults.hud;
  const rules = manifest?.features.rules ?? defaults.rules;
  const proxy = manifest?.features.proxy ?? defaults.proxy;
  const behavior = manifest?.features.behavior ?? defaults.behavior;
  const tdd = manifest?.features.tdd ?? defaults.tdd;
  const rawCompliance = manifest?.features.compliance ?? defaults.compliance;
  const compliance = { ...rawCompliance, frameworks: [...rawCompliance.frameworks] };
  const tracker = { ...(manifest?.features.tracker ?? defaults.tracker) };

  const memory = manifest?.features.memory ?? defaults.memory;
  const knowledge = manifest?.features.knowledge ?? defaults.knowledge;
  const curation = manifest?.features.curation ?? defaults.curation;
  // The raw stored level, with no default operator: `??` would turn a stored `null`
  // into the default, and init would then write the default over a value the
  // fold reads as the strictest level.
  const gateLevel = manifest?.features.gateLevel;

  const design = manifest === null ? defaults.design : isOptInFeatureOn(manifest, 'design');
  return { ambient, memory, hud, knowledge, curation, rules, proxy, behavior, tdd, design, compliance, tracker, gateLevel };
}

/** Keep saved flag choices. Only a fresh install takes every registry default. */
export function resolveSeedFlags(
  manifestFlags: FlagsRecord | null,
  registry: readonly ClaudeCodeFlag[] = FLAG_REGISTRY,
): FlagsRecord {
  const result: FlagsRecord = { ...manifestFlags };
  for (const flag of registry) {
    if (Object.hasOwn(result, flag.id)) continue;
    const value = defaultValueOf(flag);
    if (manifestFlags === null || isNeutral(flag, value)) result[flag.id] = value;
  }
  return result;
}

/**
 * Resolve the plugin selection buckets for the init seed.
 *
 * Null selects the starter commands. An empty saved list selects no commands.
 * The caller uses detected languages as defaults only on a fresh install.
 */
export function resolveSeedPlugins(
  manifestPlugins: readonly string[] | null,
  allPlugins: PluginDefinition[],
): { workflowPlugins: string[]; languagePlugins: string[] } {
  const { workflow, language } = partitionSelectablePlugins(allPlugins);
  const workflowNames = new Set(workflow.map(p => p.name));
  const languageNames = new Set(language.map(p => p.name));

  return {
    workflowPlugins: (manifestPlugins ?? STARTER_COMMAND_PLUGINS).filter(n => workflowNames.has(n)),
    languagePlugins: manifestPlugins?.filter(n => languageNames.has(n)) ?? [],
  };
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
  if (saved !== null) return [...saved.workflowPlugins, ...saved.languagePlugins];
  return [...resolveSeedPlugins(null, allPlugins).workflowPlugins, ...projectLanguages];
}

/**
 * The plugins an init run installs, from the selection and the ambient switch.
 *
 * No selection starts with the starter commands. An empty selection adds no commands.
 * Every install includes `devflow-core-skills`.
 *
 * D-AMBIENT-FOLLOWS-SWITCH: The default selection, wizard and re-init seed
 * exclude `devflow-ambient` so the switch controls it on each path. An explicit
 * `--plugin=ambient` selects the plugin even when ambient mode is off.
 *
 * Pure function — no I/O; returns a new array, never mutates its inputs.
 */
export function resolvePluginsToInstall(
  selectedPlugins: readonly string[] | null,
  ambientEnabled: boolean,
  allPlugins: readonly PluginDefinition[],
): PluginDefinition[] {
  const selection = selectedPlugins ?? STARTER_COMMAND_PLUGINS;
  let pluginsToInstall = allPlugins.filter(p => selection.includes(p.name));

  const coreSkillsPlugin = allPlugins.find(p => p.name === 'devflow-core-skills');
  if (coreSkillsPlugin && !pluginsToInstall.includes(coreSkillsPlugin)) {
    pluginsToInstall = [coreSkillsPlugin, ...pluginsToInstall];
  }

  const ambientPlugin = allPlugins.find(p => p.name === 'devflow-ambient');
  if (ambientEnabled && ambientPlugin && !pluginsToInstall.includes(ambientPlugin)) {
    pluginsToInstall = [...pluginsToInstall, ambientPlugin];
  }
  return pluginsToInstall;
}

/** Compose the prompt seed without changing any files. */
export function resolveInitSeed(
  seedManifest: ManifestData | null,
  settingsSnapshot: string,
  plugins: PluginDefinition[],
  ownedFlags: FlagsRecord | null = seedManifest?.features.flags ?? null,
): InitSeed {
  const requestedFlags = resolveSeedFlags(seedManifest?.features.flags ?? null);
  const flags = seedInitFlags(settingsSnapshot, requestedFlags, ownedFlags);
  const { workflowPlugins, languagePlugins } = resolveSeedPlugins(seedManifest?.plugins ?? null, plugins);
  return { features: resolveSeedFeatures(seedManifest), requestedFlags, flags, workflowPlugins, languagePlugins };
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
