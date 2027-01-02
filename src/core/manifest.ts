import { promises as fs } from 'fs';
import * as path from 'path';
import { LEGACY_PLUGIN_NAMES, DELETED_PLUGIN_NAMES } from './plugins.js';
import {
  VIEW_MODES,
  type ViewMode,
  type FlagsRecord,
  migrateLegacyFlagsToRecord,
  sanitizeFlagsRecord,
} from './flags.js';
import { normalizeComplianceFeature, type ComplianceFeatureState } from './compliance.js';
import { normalizeTrackerFeature, type TrackerFeatureState } from './tracker.js';
import { jsonFileText, writeFileAtomicExclusive } from './fs-atomic.js';
import { isMachineFeatureOn } from './feature-switch.js';
import { withManifestLock } from './manifest-lock.js';
import { MAX_PREFLIGHT_FILE_BYTES, readRegularFileBytes } from './read-file-bytes.js';

/**
 * Where the Devflow security deny list is installed.
 * 'user'    = ~/.claude/settings.json (default)
 * 'managed' = system-level managed settings
 * 'none'    = not installed
 *
 * Canonical definition — imported by post-install.ts and init.ts.
 */
export type SecurityMode = 'managed' | 'user' | 'none';

export type KnownSettings = Readonly<Record<string, string>>;

const SETTINGS_ID = /^[a-z0-9-]{1,50}$/;
const SETTINGS_VERSION = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
export const MAX_KNOWN_SETTINGS = 128;

function isSettingsVersion(value: unknown): value is string {
  return typeof value === 'string' && SETTINGS_VERSION.test(value);
}

/** A malformed record is present but knows nothing. Invalid rows do not hide valid rows. */
function parseKnownSettings(value: unknown): KnownSettings {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return {};
  const raw = value as Readonly<Record<string, unknown>>;
  const known: Record<string, string> = {};
  let count = 0;
  for (const id in raw) {
    if (!Object.hasOwn(raw, id)) continue;
    if (++count > MAX_KNOWN_SETTINGS) return {};
    if (!SETTINGS_ID.test(id) || id === 'constructor' || id === 'prototype') continue;
    const version = raw[id];
    if (isSettingsVersion(version)) known[id] = version;
  }
  return known;
}

/** Compare only exact versions in the settings record, never a release suffix. */
export function isKnownSetting(since: string, version: unknown): boolean {
  return isSettingsVersion(since) && isSettingsVersion(version) && (compareSemver(version, since) ?? -1) >= 0;
}

/**
 * Manifest data tracked for each Devflow installation.
 */
export interface ManifestData {
  version: string;
  /** Version of the scripts if a HUD-only run installed a different version. */
  scriptsVersion?: string;
  plugins: string[];
  /**
   * Always `'user'` (D-MANIFEST-SCOPE-PINNED): an older devflow's reader requires
   * the field, so every manifest this version writes carries it (downgrade
   * safety). {@link readManifest} ignores the value on disk — any value, or none,
   * reads with every feature intact — and {@link writeManifest} always records
   * `'user'`.
   */
  scope: 'user';
  /** Registry plugins the user has seen. Init offers new commands without installing them by default. */
  knownPlugins?: string[];
  /** Last version seen for each init setting. An empty record is not an absent record. */
  knownSettings?: KnownSettings;
  features: {
    ambient: boolean;
    memory: boolean;
    hud: boolean;
    /** Absent (with no legacy `kb`) reads as true — D-FEATURES-ABSENT-ON in readManifest */
    knowledge: boolean;
    /**
     * The curation switch, renamed from learning (and, before that, decisions).
     * Absent (with no legacy key) reads as true — D-FEATURES-ABSENT-ON. On disk it is
     * stored under TWO keys, `curation` and its pre-rename copy `learning`; a false in
     * either reads off, and {@link writeManifest} writes both equal. The data model
     * carries the one resolved value.
     */
    curation: boolean;
    rules: boolean;
    /**
     * Typed flag state record (keyed by flag id).
     * Absent key = unknown to this install (adopted on next seed).
     * Null value = known + deliberately unset (neutral).
     * Boolean value = known + explicitly enabled (true) or disabled (false).
     * Old string[] manifests are auto-migrated via migrateLegacyFlagsToRecord on read.
     */
    flags: FlagsRecord;
    /** Flag choices from an uninstall copy that init has not yet applied. */
    pendingRestoredFlags?: FlagsRecord;
    /**
     * Security deny list location. 'user' = ~/.claude/settings.json,
     * 'managed' = system-level managed settings, 'none' = not installed.
     * Absent in pre-Phase-F manifests — readManifest defaults to undefined (unknown).
     */
    security?: SecurityMode;
    /**
     * External model routing (Devflow proxy) feature flag.
     * Absent in pre-proxy manifests — readManifest self-heals to false.
     */
    proxy: boolean;
    /** Init could not apply the requested routing because it could not use user settings. */
    proxyPending?: true;
    /**
     * Compliance feature — enabled flag and selected framework IDs.
     * Absent in pre-compliance manifests — readManifest self-heals to
     * {enabled:false, frameworks:[]} via normalizeComplianceFeature.
     * Disable keeps frameworks so re-enable restores the prior selection.
     */
    compliance: ComplianceFeatureState;
    /**
     * Behavior rule switch (D-BEHAVIOR-OPT-IN): OPT-IN, default off. The feature-owned
     * rule `rules/devflow/behavior.md` is installed only while this is true AND `rules`
     * is true. Absent or malformed (anything but a boolean) in the manifest reads as
     * false — unlike knowledge and curation, whose absent key reads as on.
     *
     * NEVER add `behavior` to the hard-null validation set below: every existing install
     * lacks the key, and a manifest that fails validation reads as "no prior install".
     */
    behavior: boolean;
    /**
     * TDD switch: false installs the Code agent without the TDD text and leaves the
     * test-driven-development skill out. A machine switch only, read by the installer and
     * the converge, never at run time. Absent or malformed reads as true
     * (D-FEATURES-ABSENT-ON), exactly as {@link isMachineFeatureOn} reads it.
     *
     * NEVER add `tdd` to the hard-null validation set or the heal set: every existing
     * install lacks the key, and an absent key is the on state, not a defect.
     */
    tdd: boolean;
    /** D-DESIGN-OPT-IN: only true is on. Absent or invalid values do not cause a refusal or a heal. */
    design: boolean;
    /**
     * Issue tracker provider selection (enum github|jira|linear, default github) and the
     * optional list of tracker tool servers the Track and Setup agents may call.
     * Absent in pre-tracker manifests — readManifest self-heals to
     * {provider:'github'} via normalizeTrackerFeature; an absent `servers` is the default
     * list and an invalid one heals to it (D-TRACKER-SERVER-ALLOWLIST).
     *
     * NEVER add `tracker` to the hard-null validation set below: a pre-tracker
     * manifest — i.e. EVERY existing install — would then read as "no prior
     * install" and lose the user's seeded state on the next re-init.
     */
    tracker: TrackerFeatureState;
    /**
     * The machine default gate level, exactly as stored. Typed `unknown` on purpose:
     * this reader never narrows it, because a typo must stay on disk and read as the
     * strictest level rather than heal to the default. Only the total fold in the
     * settings resolver (`foldGateLevel`) and `src/core/gate-level.ts` read its
     * meaning. Optional: {@link readManifest} carries the key only when the stored
     * file has it, and carries a stored `null` as `null`. An absent key stays absent.
     *
     * NEVER add `gateLevel` to the hard-null validation set or the heal set: every
     * existing install lacks the key, and a heal would lower a stored value.
     */
    gateLevel?: unknown;
  };
  /**
   * The variant of each axis the installed prompts hold, one boolean per axis (`curation`,
   * `compliance`, `tdd`, and `design`), written
   * only after a converge that finished clean (AC-29). Typed `unknown` on purpose, like
   * `features.gateLevel`: this reader carries the key raw when the stored file has it and
   * never narrows it, so a hand-edited or newer-version value stays on disk. Only
   * `readInstalledVariants` (src/core/installed-variants.ts) gives it a meaning, and an
   * absent or unreadable record means the installed variant is unknown. Nothing heals it.
   *
   * NEVER add `installedVariants` to the hard-null validation set or the heal set: every
   * install made before this field lacks it, and a heal would claim a variant nobody checked.
   */
  installedVariants?: unknown;
  installedAt: string;
  updatedAt: string;
  /** The TMPDIR Devflow last wrote to user settings on Windows. */
  windowsTmpdir?: string;
}

/**
 * Parse features.flags across the three on-disk shapes; reports whether a heal is owed.
 *
 * Case A: string[]       — legacy format, migrated to FlagsRecord (fold viewMode in).
 * Case B: object         — already a FlagsRecord, fold lingering viewMode if present.
 * Case C: missing/other  — default to empty record.
 *
 * The returned `legacy` flag is true only for Case A (array). Callers use it as the
 * flags-specific clause of needsHeal, keeping the legacy-artifact knowledge in one
 * place and letting needsHeal derive from the parse result instead of re-inspecting
 * features.flags after the fact.
 */
function parseManifestFlags(
  features: Record<string, unknown>,
  knownFlags: string[] | undefined,
): { flags: FlagsRecord; legacy: boolean } {
  const rawFlags = features.flags;

  if (Array.isArray(rawFlags)) {
    // Case A: string[] → FlagsRecord migration.
    // Filter to strings only (malformed elements are silently dropped).
    const enabledIds = (rawFlags as unknown[]).filter(e => typeof e === 'string') as string[];
    // Extract legacyViewMode for the migration fold.
    const rawViewMode = features.viewMode;
    const legacyViewMode =
      typeof rawViewMode === 'string' && (VIEW_MODES as readonly string[]).includes(rawViewMode)
        ? (rawViewMode as ViewMode)
        : undefined;
    return { flags: migrateLegacyFlagsToRecord(enabledIds, knownFlags, legacyViewMode), legacy: true };
  }

  if (rawFlags !== null && typeof rawFlags === 'object') {
    // Case B: already a FlagsRecord. Spread to avoid mutating the parsed value.
    // Single cast: rawFlags is already confirmed to be a non-null, non-array object.
    // sanitizeFlagsRecord (called by the outer readManifest) validates all values,
    // dropping invalid ones — so the double assertion is unnecessary here (applies TS-M3).
    const flagsRecord: FlagsRecord = { ...(rawFlags as FlagsRecord) };
    // Fold lingering viewMode into flags['view-mode'] when the record lacks a
    // non-default value (e.g. a manifest written by an older init that stored viewMode
    // as a separate deprecated field alongside a FlagsRecord with view-mode:null).
    const rawViewMode = features.viewMode;
    if (typeof rawViewMode === 'string' && (VIEW_MODES as readonly string[]).includes(rawViewMode)) {
      const existing = flagsRecord['view-mode'];
      if (existing === null || existing === undefined || existing === 'default') {
        flagsRecord['view-mode'] = rawViewMode as ViewMode;
      }
    }
    return { flags: flagsRecord, legacy: false };
  }

  // Case C: missing/malformed → empty record
  return { flags: {}, legacy: false };
}

/**
 * Check for a version, a plugin list, a `features` object with boolean `ambient`
 * and `memory`, and string `installedAt` and `updatedAt`.
 * Raw readers require a stored `memory` boolean. {@link readManifest} supplies
 * `true` before this check if the key is absent.
 */
export function hasRequiredManifestFields(data: Record<string, unknown>): boolean {
  const features = data.features as Record<string, unknown> | undefined;
  return !(
    !data.version ||
    !Array.isArray(data.plugins) ||
    typeof features !== 'object' ||
    features === null ||
    typeof features.ambient !== 'boolean' ||
    typeof features.memory !== 'boolean' ||
    typeof data.installedAt !== 'string' ||
    typeof data.updatedAt !== 'string'
  );
}

/**
 * Read and parse the manifest file. Returns null if missing or corrupt.
 *
 * Self-heals the following on-disk inconsistencies:
 * - features.memory absent → true (D-FEATURES-ABSENT-ON); a non-boolean value is rejected
 * - features.kb → features.knowledge rename (both absent → true, D-FEATURES-ABSENT-ON)
 * - the curation switch (features.curation beside its pre-rename copy features.learning,
 *   and the oldest features.decisions) resolves by the machine rule — false in either
 *   current key wins, both absent → true (D-FEATURES-ABSENT-ON) — and the heal writes
 *   both current keys to the resolved value and drops `decisions`; a second read writes
 *   nothing
 * - features.flags as string[] → FlagsRecord (via migrateLegacyFlagsToRecord)
 * - features.viewMode folded into flags['view-mode'] and stripped from result
 * - features.knownFlags stripped from result (folded into FlagsRecord key-presence)
 * - features.proxy absent → false
 * - features.compliance absent/malformed → {enabled:false, frameworks:[]}
 * - features.behavior absent → false; malformed → false, healed on disk (D-BEHAVIOR-OPT-IN)
 * - features.tdd absent or malformed → true; nothing is healed on disk
 * - features.design absent or malformed → false; nothing is healed on disk
 * - features.tracker absent/malformed → {provider:'github'}
 * - features.tracker.servers absent → the default list; invalid → the default list, reported
 *   through `opts.onWarning` when the caller supplies one (this reader has no output channel)
 *
 * D39: heal-write failure returns the migrated in-memory manifest (not null).
 * The on-disk format remains unhealed; next read triggers another attempt.
 *
 * The heal is a read-modify-write and takes the manifest lock (manifest-lock.ts) like
 * the toggle write does. It never waits for it: when the lock is held, it skips the
 * write, because the next read heals. Under the lock it reads the file again and
 * writes only when those bytes are the bytes it parsed, so a toggle that landed after
 * the parse is never written over with the older snapshot.
 * Pass `heal: false` to normalize in memory without a write.
 */
export async function readManifest(
  devflowDir: string,
  opts?: {
    readonly onWarning?: (message: string) => void;
    readonly heal?: boolean;
    /** Inspect stored values before the reader fills in defaults. */
    readonly onStoredFeatures?: (features: Readonly<Record<string, unknown>>) => void;
    readonly onReadError?: (code: string) => void;
    /** Partial init must keep the plugin list when it cannot verify the installed version. */
    readonly allowUnknownVersion?: boolean;
  },
): Promise<ManifestData | null> {
  const manifestPath = path.join(devflowDir, 'manifest.json');
  try {
    let content: string;
    if (opts?.heal === false) {
      const read = await readRegularFileBytes(manifestPath, MAX_PREFLIGHT_FILE_BYTES);
      if (!read.ok) {
        if (read.code !== 'ENOENT') opts.onReadError?.(read.code);
        return null;
      }
      content = read.bytes.toString('utf8');
    } else {
      content = await fs.readFile(manifestPath, 'utf-8');
    }
    const raw: unknown = JSON.parse(jsonFileText(content));
    if (typeof raw !== 'object' || raw === null || !('features' in raw)) return null;
    const rawFeatures = raw.features;
    if (typeof rawFeatures !== 'object' || rawFeatures === null || Array.isArray(rawFeatures)) return null;

    // Runtime gates read an absent memory key as on. Keep that state on re-init.
    // Only this reader supplies the absent key. A stored value must still be a boolean.
    const memoryMissing = !Object.hasOwn(rawFeatures, 'memory');
    const record: Record<string, unknown> = memoryMissing
      ? { ...raw, features: { ...rawFeatures, memory: true } }
      : raw;
    const data = opts?.allowUnknownVersion && (typeof record.version !== 'string' || record.version === '')
      ? { ...record, version: 'unknown' }
      : record;
    if (!hasRequiredManifestFields(data)) return null;
    const features = data.features as Record<string, unknown>;

    // Self-heal: rename features.kb → features.knowledge on disk.
    // Coalesce: features.knowledge wins; fall back to features.kb; default ON.
    // D-KNOWLEDGE-LEGACY-KB: isMachineFeatureOn applies this exact precedence,
    // so the legacy key is honoured before the heal lands.
    const knowledge = typeof features.knowledge === 'boolean' ? features.knowledge
      : typeof features.kb === 'boolean' ? features.kb as boolean
      : true;
    // Self-heal: the curation switch is stored under two current keys, `curation`
    // and its pre-rename copy `learning` (#529). A boolean false in either is off, a
    // boolean true in either is on when neither is false, and the pre-rename
    // features.decisions decides only when neither current key is a boolean;
    // default ON. isMachineFeatureOn IS that rule (D-LEARNING-LEGACY-DECISIONS),
    // and queue_read_gates and resolve-settings.cjs mirror it, so the legacy key
    // is honoured before the heal lands and a disagreeing pair reads off. The heal
    // (needsHeal below) writes the resolved value to both current keys once.
    const curation = isMachineFeatureOn(data, 'curation');

    const asStringArray = (val: unknown): string[] | undefined =>
      Array.isArray(val) && (val as unknown[]).every(e => typeof e === 'string')
        ? (val as string[])
        : undefined;
    // Keep a malformed snapshot distinct from a missing one, which can mark a HUD-only install.
    const knownPlugins = Object.hasOwn(data, 'knownPlugins') ? asStringArray(data.knownPlugins) ?? [] : undefined;
    // knownFlags is consumed here for migration; NOT carried into the returned manifest
    const knownFlags = asStringArray(features.knownFlags);

    // ── Parse flags ────────────────────────────────────────────────────────────
    // Delegates to parseManifestFlags (three cases: A=string[], B=object, C=missing).
    // `flagsWereLegacy` is true only when the on-disk shape was a string[] (Case A),
    // keeping the needsHeal predicate in lockstep with the parse branch above.
    const { flags: parsedFlags, legacy: flagsWereLegacy } = parseManifestFlags(features, knownFlags);

    // D39: sanitize all values; block prototype pollution keys.
    const sanitizedFlags = sanitizeFlagsRecord(parsedFlags);
    const pending = features.pendingRestoredFlags;
    const pendingRestoredFlags = pending !== null && typeof pending === 'object' && !Array.isArray(pending)
      ? sanitizeFlagsRecord(pending as FlagsRecord) : {};

    // needsHeal when any legacy artifact is present on disk. The curation pair is a
    // defect unless BOTH current keys are present and equal to the resolved value
    // (a disagreeing pair, one key alone and neither key all heal); once healed,
    // the pair holds and a second read writes nothing.
    const needsHeal =
      memoryMissing ||
      features.kb !== undefined ||
      features.decisions !== undefined ||
      features.curation !== curation ||
      features.learning !== curation ||
      flagsWereLegacy ||
      features.knownFlags !== undefined ||
      features.viewMode !== undefined ||
      // D-BEHAVIOR-OPT-IN: a malformed switch (present, not a boolean) is rewritten as
      // the false it reads as; an absent one is not a defect and owes no write.
      (features.behavior !== undefined && typeof features.behavior !== 'boolean');

    const SECURITY_MODES = ['none', 'user', 'managed'] as const;

    const manifest: ManifestData = {
      version: data.version as string,
      ...(typeof data.scriptsVersion === 'string' && compareSemver(data.scriptsVersion, data.scriptsVersion) !== null
        ? { scriptsVersion: data.scriptsVersion } : {}),
      plugins: data.plugins as string[],
      // D-MANIFEST-SCOPE-PINNED: the on-disk value is not consulted.
      scope: 'user',
      knownPlugins,
      ...(Object.hasOwn(data, 'knownSettings') ? { knownSettings: parseKnownSettings(data.knownSettings) } : {}),
      features: {
        ambient: features.ambient as boolean,
        memory: features.memory as boolean,
        hud: typeof features.hud === 'boolean' ? features.hud : false,
        knowledge,
        curation,
        rules: typeof features.rules === 'boolean' ? features.rules : true,
        flags: sanitizedFlags,
        ...(Object.keys(pendingRestoredFlags).length > 0 ? { pendingRestoredFlags } : {}),
        // knownFlags and viewMode are NOT carried into the result.
        // - knownFlags: its semantic (which flags are "known") is encoded in
        //   FlagsRecord key-presence (present key = known, absent = new/adopt-on-seed).
        // - viewMode: folded into flags['view-mode'] above.
        // Leaving them out prevents them from being echoed back on the next write
        // and causing a spurious needsHeal on every read.
        security: typeof features.security === 'string' && (SECURITY_MODES as readonly string[]).includes(features.security)
          ? features.security as SecurityMode
          : undefined,
        // Self-heal: absent proxy field defaults to false
        proxy: typeof features.proxy === 'boolean' ? features.proxy : false,
        ...(features.proxy === true && features.proxyPending === true ? { proxyPending: true } as const : {}),
        // Self-heal: absent/malformed compliance → {enabled:false, frameworks:[]}
        compliance: normalizeComplianceFeature(features.compliance),
        // D-BEHAVIOR-OPT-IN: absent/malformed → false (opt-in; the inverse of knowledge/curation).
        behavior: features.behavior === true,
        // D-FEATURES-ABSENT-ON: absent/malformed → true. Not in needsHeal: no write is owed.
        tdd: isMachineFeatureOn(data, 'tdd'),
        design: features.design === true,
        // Self-heal: absent/malformed/unknown tracker → {provider:'github'} (AC-3.21).
        // Deliberately NOT in the hard-null set above — see the field's doc comment.
        // Healing here is silent and emits no DEGRADED: that is the correct
        // self-heal behaviour, and a different condition from a per-repo config
        // value outside the domain (which does emit `unknown tracker provider`).
        tracker: normalizeTrackerFeature(features.tracker, opts?.onWarning),
        // The machine gate level, raw (see the field's doc comment): kept when the
        // key is present, a stored `null` included, and left out when it is absent.
        ...(Object.hasOwn(features, 'gateLevel') ? { gateLevel: features.gateLevel } : {}),
      },
      installedAt: data.installedAt as string,
      updatedAt: data.updatedAt as string,
      ...(typeof data.windowsTmpdir === 'string' && /^\/[a-z]\//.test(data.windowsTmpdir) ? { windowsTmpdir: data.windowsTmpdir } : {}),
      // The install record of the prompt variants, raw (see the field's doc comment). Last, where
      // the writer that records it puts it, so a read and a write never move the key.
      ...(Object.hasOwn(data, 'installedVariants') ? { installedVariants: data.installedVariants } : {}),
    };

    if (needsHeal && opts?.heal !== false) {
      // D39: wrap the heal-write in its own try/catch so a write failure does NOT
      // propagate to the caller. The migrated in-memory manifest is returned even
      // when the on-disk heal fails. The next read will retry the heal.
      try {
        // No wait: a held lock means a toggle is writing, and the next read heals.
        // Under the lock the write goes ahead only while the file still holds the
        // bytes parsed above and the lock directory is still this heal's own; any
        // other writer's result stands, and a skipped heal is made by the next read.
        await withManifestLock(devflowDir, { timeoutMs: 0 }, async (lock) => {
          if ((await fs.readFile(manifestPath, 'utf-8')) === content && (await lock.stillHeld())) {
            await writeManifest(devflowDir, manifest);
          }
        });
      } catch {
        // heal-write failed — return migrated in-memory manifest unchanged
      }
    }

    opts?.onStoredFeatures?.(rawFeatures as Readonly<Record<string, unknown>>);
    return manifest;
  } catch {
    return null;
  }
}

/**
 * Write manifest to disk atomically. Creates parent directory if needed.
 *
 * Uses writeFileAtomicExclusive (tmp+rename) to prevent readers from seeing
 * partial writes. Applies D34 atomic-write semantics across all manifest updates.
 */
export async function writeManifest(devflowDir: string, data: ManifestData): Promise<void> {
  await fs.mkdir(devflowDir, { recursive: true, mode: 0o700 });
  const manifestPath = path.join(devflowDir, 'manifest.json');
  // D-MANIFEST-SCOPE-PINNED: every write records 'user', whatever the caller holds.
  // The manifest mirror (#529): the pre-rename key `learning` is written equal to
  // `curation`, right after it, so every typed writer keeps the copy a 3.7.0 CLI reads.
  const pinned = { ...data, scope: 'user' as const, features: withCurationMirror(data.features) };
  await writeFileAtomicExclusive(manifestPath, JSON.stringify(pinned, null, 2) + '\n');
}

/**
 * `features` with the pre-rename key `learning` set equal to `curation`, placed right
 * after it. Pure. Any `learning` the input carried is replaced, never kept.
 */
function withCurationMirror(features: ManifestData['features']): Record<string, unknown> {
  const mirrored: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(features)) {
    if (key === 'learning') continue;
    mirrored[key] = value;
    if (key === 'curation') mirrored.learning = value;
  }
  return mirrored;
}

/**
 * Update a single feature field in the manifest. No-op when no manifest exists.
 * Reads, mutates, and writes atomically. The `updatedAt` timestamp is always refreshed.
 *
 * Use this in toggle commands (ambient, hud, memory, decisions, security) instead of
 * the repeated read → if-exists → mutate → write pattern.
 */
export async function syncManifestFeature<K extends keyof ManifestData['features']>(
  devflowDir: string,
  key: K,
  value: ManifestData['features'][K],
): Promise<void> {
  const manifest = await readManifest(devflowDir);
  if (!manifest) return;
  manifest.features[key] = value;
  manifest.updatedAt = new Date().toISOString();
  await writeManifest(devflowDir, manifest);
}

/**
 * Drop `names` from a RAW parsed manifest's `plugins` list. Pure — returns a new
 * object and never mutates its input. Null when there is nothing to write: the
 * value is not a manifest-shaped object, or none of `names` is listed.
 *
 * Only `plugins` and `updatedAt` change; every other key is carried verbatim,
 * `knownPlugins` included. Keep removed plugins in that record so init does not
 * offer them as new. Going through readManifest()/writeManifest() instead
 * would drop every key ManifestData does not model (one a newer devflow wrote,
 * say) and persist that reader's unrelated heals as a side effect of a removal.
 * Entries that are not strings are neither matched nor dropped. A legacy name matches its current plugin
 * ({@link doomedEntryTest}).
 */
export function withoutManifestPlugins(
  rawManifest: unknown,
  names: readonly string[],
  now: string,
): Record<string, unknown> | null {
  if (typeof rawManifest !== 'object' || rawManifest === null || Array.isArray(rawManifest)) return null;
  const record = rawManifest as Record<string, unknown>;
  if (!Array.isArray(record.plugins)) return null;
  const isDoomed = doomedEntryTest(names);
  const kept = record.plugins.filter(entry => !(typeof entry === 'string' && isDoomed(entry)));
  if (kept.length === record.plugins.length) return null;
  return { ...record, plugins: kept, updatedAt: now };
}

/**
 * Whether a recorded plugin name is one of `names`, a legacy name counting as its current plugin on both sides.
 * Removing `devflow-plan` therefore also drops a record that still holds `devflow-specify`. Any other name,
 * a name the registry does not know included, matches only itself.
 *
 * The record is file content, so only a key LEGACY_PLUGIN_NAMES owns maps; one it inherits from Object,
 * such as `constructor`, is an ordinary name.
 */
function doomedEntryTest(names: readonly string[]): (entry: string) => boolean {
  const current = (name: string): string => (Object.hasOwn(LEGACY_PLUGIN_NAMES, name) ? LEGACY_PLUGIN_NAMES[name] : name);
  const doomed = new Set(names.map(current));
  return entry => doomed.has(current(entry));
}

/** What {@link removeManifestPlugins} did: the names it dropped (empty when it wrote nothing), or why it could not write. */
export type ManifestPluginRemoval =
  | { readonly ok: true; readonly removed: readonly string[] }
  | { readonly ok: false; readonly error: string };

/**
 * D-UNINSTALL-DROPS-PLUGIN: record a selective uninstall in `<devflowDir>/manifest.json`.
 *
 * The manifest is the install record init seeds from (a re-init keeps the prior
 * selection), so a plugin `devflow uninstall --plugin` removed but the manifest
 * still lists would come back on the next plain `devflow init`. This is the one
 * writer that takes a name off that list (atomic temp + rename).
 *
 * A quiet no-op, not an error, when there is nothing to record: no manifest (a
 * pre-manifest install), one that is not valid JSON or not manifest-shaped, or
 * none of `names` listed — the file is left byte-identical. Never throws: a failed
 * write comes back as `{ ok: false }` for the caller to report.
 */
export async function removeManifestPlugins(
  devflowDir: string,
  names: readonly string[],
): Promise<ManifestPluginRemoval> {
  const manifestPath = path.join(devflowDir, 'manifest.json');
  let raw: unknown;
  try {
    const read = await readRegularFileBytes(manifestPath, MAX_PREFLIGHT_FILE_BYTES);
    if (!read.ok) return { ok: true, removed: [] };
    raw = JSON.parse(jsonFileText(read.bytes.toString('utf8')));
  } catch {
    // ENOENT, EACCES or SyntaxError — no usable manifest, so nothing to record.
    return { ok: true, removed: [] };
  }
  const next = withoutManifestPlugins(raw, names, new Date().toISOString());
  if (next === null) return { ok: true, removed: [] };
  try {
    await writeFileAtomicExclusive(manifestPath, JSON.stringify(next, null, 2) + '\n');
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  const isDoomed = doomedEntryTest(names);
  const before = (raw as { plugins: unknown[] }).plugins;
  return { ok: true, removed: before.filter((entry): entry is string => typeof entry === 'string' && isDoomed(entry)) };
}

/**
 * The plugin names `<devflowDir>/manifest.json` records as installed, or null when there is no usable record.
 * Read only: unlike {@link readManifest} it never heals, never takes the manifest lock and writes nothing, so
 * the file stays byte-identical. That is the property a selective uninstall needs. Its caller works from the
 * record as `removeManifestPlugins` does, and a heal would rewrite a manifest the uninstall did not mean to
 * touch (and write through a link in a legacy local install).
 *
 * A record must hold every required field, including a `memory` boolean.
 * If the record does not pass this check, return null so the caller can tell
 * "nothing recorded" from "nothing installed". Skip entries that are not strings.
 */
export async function readManifestPlugins(devflowDir: string): Promise<string[] | null> {
  let raw: unknown;
  try {
    const read = await readRegularFileBytes(path.join(devflowDir, 'manifest.json'), MAX_PREFLIGHT_FILE_BYTES);
    if (!read.ok) return null;
    raw = JSON.parse(jsonFileText(read.bytes.toString('utf8')));
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (!hasRequiredManifestFields(record)) return null;
  return (record.plugins as unknown[]).filter((entry): entry is string => typeof entry === 'string');
}

/**
 * Merge new plugins into existing plugin list (union, no duplicates).
 * Preserves order: existing plugins first, then new ones appended.
 */
export function mergeManifestPlugins(existing: string[], newPlugins: string[]): string[] {
  const merged = [...existing];
  for (const plugin of newPlugins) {
    if (!merged.includes(plugin)) {
      merged.push(plugin);
    }
  }
  return merged;
}

/**
 * Compare two semver strings. Returns -1, 0, or 1.
 * Handles simple x.y.z versions; returns null for unparseable input.
 *
 * Note: Pre-release suffixes (e.g., `-beta.1`, `-rc.2`) are silently ignored.
 * `1.0.0-beta.1` and `1.0.0` compare as equal. Build metadata is also ignored.
 */
function compareSemver(a: string, b: string): number | null {
  const parse = (v: string): number[] => {
    const match = v.match(/^v?(\d+)\.(\d+)\.(\d+)/);
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : [];
  };

  const pa = parse(a);
  const pb = parse(b);

  if (pa.length === 0 || pb.length === 0) return null;

  for (let i = 0; i < 3; i++) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

/**
 * Detect upgrade/downgrade/same version status.
 */
export interface UpgradeInfo {
  isUpgrade: boolean;
  isDowngrade: boolean;
  isSameVersion: boolean;
  previousVersion: string | null;
}

/**
 * Resolve the final plugin list for a manifest write.
 * On partial installs (--plugin flag), merge newly installed plugins into
 * the existing manifest's plugin list. On full installs, replace entirely.
 */
export function resolvePluginList(
  installedPluginNames: string[],
  existingManifest: ManifestData | null,
  isPartialInstall: boolean,
): string[] {
  if (existingManifest && isPartialInstall) {
    const deletedSet = new Set(DELETED_PLUGIN_NAMES);
    const cleaned = existingManifest.plugins
      .filter(p => !deletedSet.has(p))
      .map(p => LEGACY_PLUGIN_NAMES[p] ?? p);
    return mergeManifestPlugins(cleaned, installedPluginNames);
  }
  return installedPluginNames;
}

export function detectUpgrade(currentVersion: string, installedVersion: string | null): UpgradeInfo {
  if (!installedVersion) {
    return { isUpgrade: false, isDowngrade: false, isSameVersion: false, previousVersion: null };
  }

  const cmp = compareSemver(currentVersion, installedVersion);
  if (cmp === null) {
    return { isUpgrade: false, isDowngrade: false, isSameVersion: false, previousVersion: installedVersion };
  }
  return {
    isUpgrade: cmp > 0,
    isDowngrade: cmp < 0,
    isSameVersion: cmp === 0,
    previousVersion: installedVersion,
  };
}
