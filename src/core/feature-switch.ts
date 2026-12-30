import { promises as fs } from 'fs';
import * as path from 'path';
import { writeFileAtomicExclusive } from './fs-atomic.js';
import { MANIFEST_LOCK_WAIT_MS, withManifestLock } from './manifest-lock.js';

/**
 * The features that are switched on or off for the WHOLE MACHINE, and that a
 * repository may only narrow.
 *
 * D-FEATURES-NARROW-ONLY (#392, superseding the machine-only rule of #378):
 * `features.knowledge` in `~/.devflow/manifest.json` is the MACHINE switch of
 * knowledge. `devflow init` and `devflow knowledge --enable/--disable` write it.
 * A repository adds two layers that can only turn it OFF, never on:
 *
 *   effective = machine AND project.json `features.knowledge` AND config.json `features.knowledge`
 *
 * where only a literal `false` narrows — absent, malformed and unreadable values
 * leave the machine switch deciding. (An unreadable repository file also fails the
 * settings line closed, so commands read `KNOWLEDGE=off` from it; the hooks never
 * read that line, and for them it narrows nothing.) The team-committed
 * `.devflow/project.json` and the personal `.devflow/config.json` are both parsed
 * by the shared lib/project-config.cjs, and the fold lives in resolve-settings.cjs
 * (`KNOWLEDGE=` on its settings line); the CLI's `--status` prints the effective
 * state only when a repo layer narrows it, or an unreadable repo file closes it.
 * No repo layer can re-enable what the machine turned off, so the #378 split — a
 * repo that kept a feature running after the user switched it off — cannot come
 * back.
 *
 * `features` is a NEW namespace. The per-repo top-level keys of the
 * per-repo-install era (`memory`, `learning`, `knowledge`, `decisions`) stay
 * retired (RETIRED_CONFIG_KEYS in feature-config.ts): no reader consults them,
 * so a stale `knowledge: false` left in an old config.json never comes back to
 * life as a switch.
 *
 * `tdd` is a machine switch only, with no repository layer: it picks which prompt files
 * and which skill this machine installs, and nothing reads it at run time. It reads an
 * absent key as ON, like knowledge (every install predates it).
 */
export type MachineFeature = 'knowledge' | 'tdd';

/**
 * Machine switches that are OPT-IN: off until the user turns them on.
 *
 * D-BEHAVIOR-OPT-IN: `features.behavior` in `~/.devflow/manifest.json` is the machine
 * switch for the behavior rule. It lives beside the {@link MachineFeature} switches and
 * shares their one write point, but it reads the opposite way: the two switches above
 * read an absent key as ON (every install predates them, and each gates a running
 * feature), while this one reads an absent key as OFF (no install has the rule until
 * `devflow init --behavior` or `devflow behavior --enable` asks for it). Only an
 * explicit boolean `true` turns it on. A repository layer cannot widen it, and there is
 * nothing to narrow: it gates a file on this machine, not a runtime feature.
 *
 * D-DESIGN-OPT-IN: only boolean `true` in `features.design` selects the design prompt
 * variants. `devflow design` sets the choice; init keeps it unless the user requests a reset.
 */
export type OptInMachineFeature = 'behavior' | 'design';

type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };

/** Why a machine-wide switch could not be written. */
export type MachineFeatureWriteError =
  /** No usable manifest: devflow is not installed on this machine (`devflow init`). */
  | 'not-installed';

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The pre-rename key a machine feature was stored under, where one exists: `knowledge` was `kb`. */
const LEGACY_KEYS: Readonly<Partial<Record<MachineFeature, string>>> = {
  knowledge: 'kb',
};

/**
 * Whether a RAW parsed manifest leaves `feature` switched on. Pure.
 *
 * Only an explicit boolean `false` switches a feature off. A missing key, a
 * non-boolean value, or anything that is not a manifest-shaped object reads as
 * ON — fail-open.
 *
 * The machine rule, identical here and in resolve-settings.cjs:
 *   1. a boolean under the feature's own name decides;
 *   2. else the pre-rename key decides if it is a boolean (`kb` for knowledge);
 *   3. else ON.
 *
 * D-KNOWLEDGE-LEGACY-KB (a sub-decision of D-FEATURES-NARROW-ONLY): the legacy
 * `features.kb` is read only when `features.knowledge` is not a boolean —
 * readManifest's migration precedence exactly, so `devflow knowledge --status`
 * reports a `kb: false` as disabled. The knowledge write-back prose gate
 * deliberately does not learn the legacy key (no prompt text for a state only an
 * un-upgraded install can hold); readManifest rewrites `kb` to `knowledge` on the
 * next CLI run that loads the manifest, after which that gate reads the healed key.
 *
 * Deliberately NOT built on readManifest(): it returns null for a manifest
 * missing any of its required fields — reported as "on" here, as the hooks read
 * it — and it writes its heals back to disk, which a read-only status must not.
 */
export function isMachineFeatureOn(rawManifest: unknown, feature: MachineFeature): boolean {
  if (!isJsonObject(rawManifest)) return true;
  const features = rawManifest.features;
  if (!isJsonObject(features)) return true;
  const current = features[feature];
  if (typeof current === 'boolean') return current;
  const legacyKey = LEGACY_KEYS[feature];
  return legacyKey === undefined || features[legacyKey] !== false;
}

/**
 * Set `feature` in a RAW parsed manifest. Pure — returns a new object and never
 * mutates its input. Null when the value is not a manifest-shaped object (there
 * is no `features` record to write into).
 *
 * Only `features.<feature>` and `updatedAt` change; every other key is carried
 * verbatim. Writing `knowledge` leaves a legacy `kb` key in place, inert: the
 * boolean just written wins over it (D-KNOWLEDGE-LEGACY-KB). Going through
 * readManifest()/writeManifest() instead would refuse a manifest that reader
 * rejects, drop every key ManifestData does not model (one a newer devflow
 * wrote, say), and persist that reader's unrelated heals as a side effect of a
 * one-key toggle.
 */
export function setMachineFeature(
  rawManifest: unknown,
  feature: MachineFeature | OptInMachineFeature,
  enabled: boolean,
  now: string,
): Record<string, unknown> | null {
  if (!isJsonObject(rawManifest) || !isJsonObject(rawManifest.features)) return null;
  return {
    ...rawManifest,
    features: { ...rawManifest.features, [feature]: enabled },
    updatedAt: now,
  };
}

/**
 * Whether a RAW parsed manifest already records `feature` as exactly `enabled`. Pure.
 * Stricter than {@link isMachineFeatureOn} on purpose — an absent key, a non-boolean
 * value and a legacy key all read as a state without being recorded as it.
 */
function isMachineFeatureRecorded(
  rawManifest: unknown,
  feature: MachineFeature | OptInMachineFeature,
  enabled: boolean,
): boolean {
  if (!isJsonObject(rawManifest) || !isJsonObject(rawManifest.features)) return false;
  return rawManifest.features[feature] === enabled;
}

async function readRawManifest(devflowDir: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(path.join(devflowDir, 'manifest.json'), 'utf-8'));
  } catch {
    // ENOENT, EACCES or SyntaxError — no usable manifest.
    return undefined;
  }
}

/**
 * Read the machine-wide switch from `<devflowDir>/manifest.json`. Read-only (no
 * heal write); an absent, unreadable or malformed manifest reads as ON.
 */
export async function readMachineFeature(devflowDir: string, feature: MachineFeature): Promise<boolean> {
  return isMachineFeatureOn(await readRawManifest(devflowDir), feature);
}

/**
 * Whether a RAW parsed manifest has an opt-in `feature` switched on. Pure.
 *
 * D-BEHAVIOR-OPT-IN: only an explicit boolean `true` is on. A missing key, a
 * non-boolean value, a manifest without a `features` record and anything that is not an
 * object all read as OFF — fail-closed, the mirror of {@link isMachineFeatureOn}. Like
 * that reader it is deliberately not built on readManifest(): a read-only status must
 * not heal-write, and a manifest missing a required field is still a manifest here.
 */
export function isOptInFeatureOn(rawManifest: unknown, feature: OptInMachineFeature): boolean {
  if (!isJsonObject(rawManifest) || !isJsonObject(rawManifest.features)) return false;
  return rawManifest.features[feature] === true;
}

/**
 * Read an opt-in machine switch from `<devflowDir>/manifest.json`. Read-only (no heal
 * write); an absent, unreadable or malformed manifest reads as OFF.
 */
export async function readOptInFeature(devflowDir: string, feature: OptInMachineFeature): Promise<boolean> {
  return isOptInFeatureOn(await readRawManifest(devflowDir), feature);
}

/**
 * Write the machine-wide switch to `<devflowDir>/manifest.json` (atomic
 * temp + rename). Refuses with `not-installed` when there is no manifest to
 * write into — a manifest is created by `devflow init`, never by a toggle,
 * because a bare `{features: {...}}` file is not a manifest any reader accepts.
 *
 * D-NOOP-TOGGLE: a toggle to the value the manifest already records writes
 * nothing. The only bytes such a write could change are `updatedAt`, and that
 * field means "the manifest's content last changed", so a no-op must not move
 * it. This is the one write point of `devflow knowledge|behavior|tdd|design
 * --enable/--disable`.
 *
 * The read and the write run under the manifest lock (manifest-lock.ts), so the
 * heal in readManifest cannot write an older snapshot over this write. The wait is
 * bounded, and longer than the stale age, so a lock left by a dead process is broken
 * inside it. A lock that is still not taken after that wait cannot be broken, and
 * the lock then protects nothing: the toggle goes ahead without it rather than refuse
 * an explicit switch. Just before its write the toggle checks that the lock directory is
 * still its own; when another caller took it, the toggle takes the lock again, at most
 * {@link MANIFEST_LOCK_ATTEMPTS} times and within the same wait, and then goes ahead
 * without it.
 */
export async function writeMachineFeature(
  devflowDir: string,
  feature: MachineFeature | OptInMachineFeature,
  enabled: boolean,
): Promise<Result<void, MachineFeatureWriteError>> {
  const deadline = Date.now() + MANIFEST_LOCK_WAIT_MS;
  for (let attempt = 0; attempt < MANIFEST_LOCK_ATTEMPTS; attempt++) {
    const timeoutMs = Math.max(0, deadline - Date.now());
    const locked = await withManifestLock(devflowDir, { timeoutMs }, (lock) => recordMachineFeature(devflowDir, feature, enabled, lock.stillHeld));
    if (!locked.ok) break;
    if (locked.value !== LOCK_LOST) return locked.value;
  }
  return recordMachineFeature(devflowDir, feature, enabled);
}

/**
 * How many times a toggle takes the lock when it finds, just before its write, that
 * another caller took the lock directory from it (manifest-lock.ts). The tries share
 * the one wait, {@link MANIFEST_LOCK_WAIT_MS}. After them the toggle goes ahead without
 * the lock, as it does when the wait ends.
 */
const MANIFEST_LOCK_ATTEMPTS = 3;

/** `recordMachineFeature` did not write: the lock was taken from this toggle first. */
const LOCK_LOST = 'lock-lost';

/**
 * Read the manifest and write the switch. With `stillHeld` (a toggle under the lock),
 * the write is preceded by that check, and the answer is {@link LOCK_LOST}, with nothing
 * written, when the lock directory is no longer the toggle's own.
 */
async function recordMachineFeature(
  devflowDir: string,
  feature: MachineFeature | OptInMachineFeature,
  enabled: boolean,
): Promise<Result<void, MachineFeatureWriteError>>;
async function recordMachineFeature(
  devflowDir: string,
  feature: MachineFeature | OptInMachineFeature,
  enabled: boolean,
  stillHeld: () => Promise<boolean>,
): Promise<Result<void, MachineFeatureWriteError> | typeof LOCK_LOST>;
async function recordMachineFeature(
  devflowDir: string,
  feature: MachineFeature | OptInMachineFeature,
  enabled: boolean,
  stillHeld?: () => Promise<boolean>,
): Promise<Result<void, MachineFeatureWriteError> | typeof LOCK_LOST> {
  const raw = await readRawManifest(devflowDir);
  if (isMachineFeatureRecorded(raw, feature, enabled)) return { ok: true, value: undefined };
  const next = setMachineFeature(raw, feature, enabled, new Date().toISOString());
  if (next === null) return { ok: false, error: 'not-installed' };
  if (stillHeld !== undefined && !(await stillHeld())) return LOCK_LOST;
  await writeFileAtomicExclusive(path.join(devflowDir, 'manifest.json'), JSON.stringify(next, null, 2) + '\n');
  return { ok: true, value: undefined };
}
