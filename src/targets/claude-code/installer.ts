import { constants, existsSync, promises as fs } from 'fs';
import * as path from 'path';
import type { PluginDefinition } from '../../core/plugins.js';
import { AXIS_GATED_SKILLS, DEVFLOW_PLUGINS, WORKFLOW_FOLDER_NAMES, buildAssetMaps, prefixSkillName, skillFolderName, skillNameOfFolder, getAllSkillNames, getAllAgentNames, getAllCommandNames, CURATION_GATED_AGENTS, FEATURE_OWNED_SKILLS, resolveSkillInstallPlan, omitGatedSkills, selectedWorkflowFolders, workflowFolderNames } from '../../core/plugins.js';
import { skillsDir, agentSourceDirs, rulesDir, commandSourceDirs, scriptsDir, compiledSkillRefsDir, skillRefsSourceDir, type AgentSourceDirs, type CommandSourceDirs } from '../../core/assets.js';
import { getPackageRoot, isContainedIn } from '../../core/paths.js';
import { installTokenmeterState } from '../../core/tokenmeter-bin.js';
import {
  ALL_SWITCHES_ON,
  VARIANT_AXES,
  VARIANT_MANIFEST_REL_PATH,
  describeVariantManifestParseError,
  parseVariantManifest,
  requiredVariantFiles,
  sameSwitches,
  type VariantSwitches,
} from '../../core/curation-variants.js';
import { sweepOrphanedAssets, mdFileName, mdEntryName, type SweepResult } from '../../core/orphan-sweep.js';
import { generatedReferenceManifest, installedReferenceManifest, PR_HOST_DESTINATION_ROOT, SKILL_REFS_SKILL_NAME, TRACKER_DESTINATION_ROOT, WORKFLOW_FOLDERS, type WorkflowFolder } from '../../core/mds-variants.js';
import { sweepOrphanedReferences, MAX_REFERENCE_SWEEP_DEPTH, type ReferenceSweepDelegate } from '../../core/reference-sweep.js';
import { copyPromptFile, installedPromptText } from './prompt-text.js';
import { complianceOffCopyExclusions, removeComplianceOffFiles } from './compliance-off-files.js';
import { discardDisplacedFolder } from './folder-swap.js';
import { carryAgentOverrides, readAppliedExternalAgents } from '../../core/agent-models.js';
import { clearLinkForWrite, directoryState, inspectDirectory, isUnrealFolder, refuseUnrealFolder, unlinkLinkAt, writeFileReplacingLink, type LinkReport } from './linked-folder.js';
import type { BackupSession, BackupSnapshot, EntryKind, PrepassTarget } from './install-backup.js';
import { installWorkflowFolder, readWorkflowFolder, type WorkflowFolderFile, type WorkflowFolderRead } from './workflow-folder-install.js';
import { SETUP_AGENT_NAME } from './tracker-install.js';
import { isTrackerStampedAgent, stripGitTrackerStamp } from './tracker-servers.js';
import { stampAgentTools } from '../../core/agent-frontmatter.js';
import { TRACK_AGENT_NAME, TRACKER_MCP_SERVERS_DEFAULT, trackerServerTools } from '../../core/tracker.js';
import { skipsForUserOwnedType } from './agent-type-owner.js';
import { restampInstalledCommands } from './language-stamp.js';
import {
  CHARTER_RELPATH,
  installRenderedCharter,
  type InstallRenderedCharterOptions,
} from './charter-render.js';

// ---------------------------------------------------------------------------
// Shadow override reporting types
// ---------------------------------------------------------------------------

export type ShadowSkipReason = 'missing-skill-md' | 'empty-shadow-file' | 'not-a-file';

export interface ShadowSkip {
  kind: 'skill' | 'rule';
  name: string;
  reason: ShadowSkipReason;
}

/**
 * Asset namespaces a registry-diff sweep can prune.
 *
 * `reference` names an entry of the generated `devflow:git` reference tree, whose
 * registry key is a relative path (`tracker/github/fetch-issue.md`) rather than a bare
 * asset name — see src/core/reference-sweep.ts.
 */
export type SweptAssetKind = 'skill' | 'command' | 'agent' | 'reference';

export interface SweepFailure {
  kind: SweptAssetKind;
  name: string;
  error: unknown;
}

/** A single entry in the swept-orphan list — name plus the asset kind for disambiguation.
 * Carrying the kind allows formatSweepSummary to emit "agent git" rather than the bare
 * name when an asset exists in multiple namespaces (e.g. both a command and an agent
 * named "git"). (F15) */
export interface SweptOrphan {
  kind: SweptAssetKind;
  name: string;
}

export interface InstallReport {
  shadowedSkills: string[];
  shadowedRules: string[];
  skippedShadows: ShadowSkip[];
  /** Registry names removed by orphan sweeps (skills, commands, agents, references). */
  sweptOrphans: SweptOrphan[];
  /** Per-item removal failures from orphan sweeps — isolates failures per item. */
  sweepFailures: SweepFailure[];
  /**
   * Manifest-relative paths of the generated `devflow:git` references this install
   * actually WROTE, e.g. `tracker/github/fetch-issue.md`.
   *
   * A reference already installed byte-for-byte is not listed — see
   * {@link ReferenceOverlayResult.unchangedRefs} — which is what makes a re-init over an
   * unchanged provider report `+0 reference(s)` instead of restating the whole manifest.
   */
  overlaidRefs: string[];
  /**
   * Manifest-relative paths this install found already installed byte-for-byte and
   * therefore did NOT write — the complement of {@link InstallReport.overlaidRefs}
   * over the units that neither failed nor were skipped.
   *
   * Carried rather than inferred from `manifest \ overlaidRefs`: that subtraction is
   * also satisfied by a unit that FAILED, and the two states are opposites — one is a
   * reference that is already correct, the other one that may be absent. No summary
   * line renders this field; it is what makes "a re-init wrote nothing" an assertable
   * outcome rather than an absence nobody can distinguish from an install that never
   * reached the overlay at all.
   */
  unchangedRefs: string[];
  /**
   * Overlay units this run did not refresh, each carrying the state it was left in —
   * see {@link OverlayFailureState}. The install still succeeds; what a unit
   * named here is now running on differs per state, which is exactly what the summary
   * has to say out loud.
   */
  overlayFailures: OverlayFailure[];
  /**
   * Paths of links the install found where it writes one of its own folders or files and replaced:
   * a command, rule, agent or skill folder, a folder inside the references skill, or a file or folder
   * below one of them. The link was unlinked; what it pointed to was left as it was, and the install
   * then wrote a real folder or file in its place. Reported because a replaced link and an untouched
   * one look the same from the filesystem. A partial install has no pre-clean, so it lists only a
   * link at a file or folder it writes.
   */
  replacedLinks: string[];
  /**
   * Paths this run would have written into or over that are a link it could not remove, or not a
   * folder: the commands, rules or agents folder, a skill folder, the references folder of
   * `devflow:git`, or a command, rule, agent or skill file or folder below one of them. `mkdir` and
   * `readdir` follow a link, so a write there would change another place. The run wrote nothing at
   * such a path and left the entry and its target as they were. A partial install has no
   * pre-clean to replace a link at a folder, so it lists every one it meets. A full install lists only a
   * link its pre-clean could not remove. Reported because a path left alone looks the same on disk as
   * one the run refreshed.
   */
  refusedFolders: string[];
  /**
   * Skill names removed because no plugin in the effective selection owns or
   * requires them — the visible cost of a deselection. Only skills that were on
   * disk and are now gone: a deselected skill that was never installed is absent.
   * Empty on a partial install, which never removes anything.
   */
  removedSkills: string[];
  /**
   * Shadowed skills that fall OUTSIDE the install set. The shadow directory is
   * user content and is never deleted; it simply applies to
   * nothing until the plugin that uses the skill is selected again. Reported
   * because "inactive" and "ignored" look identical from the filesystem, and a
   * user who wrote a shadow deserves to hear which of the two happened.
   */
  dormantShadows: string[];
  /**
   * What the run's backup session had recorded when this install returned: the files it moved
   * aside, what it could not move and the retired files it removed. A frozen copy, so it does not
   * follow later steps of the same run; the entry point prints the live session at the end.
   */
  backups: BackupSnapshot;
}

/** Discriminated outcome for a single rule installation. */
export type RuleInstallOutcome =
  | 'shadow'
  | 'source'
  | 'source-invalid-shadow:empty-shadow-file'
  | 'source-invalid-shadow:not-a-file'
  | 'skipped';

// ---------------------------------------------------------------------------
// Shadow state named types (Issue 4)
// ---------------------------------------------------------------------------

/** Return states for validateSkillShadow. */
export type SkillShadowState = 'valid' | 'missing-skill-md' | 'none';

/** Return states for validateRuleShadow. */
export type RuleShadowState = 'valid' | 'empty-shadow-file' | 'not-a-file' | 'none';

// ---------------------------------------------------------------------------
// Shadow validation helpers (exported — reused by Step 4 list commands)
// ---------------------------------------------------------------------------

/**
 * Validate a skill shadow directory at `~/.devflow/skills/{name}/`.
 *
 * Returns:
 *   'none'            — shadow dir is absent (no override configured)
 *   'valid'           — dir exists and contains a non-empty SKILL.md file
 *   'missing-skill-md'— dir exists but SKILL.md is absent, empty, or not a file
 */
export async function validateSkillShadow(shadowDir: string): Promise<SkillShadowState> {
  try {
    const dirStat = await fs.stat(shadowDir);
    if (!dirStat.isDirectory()) return 'missing-skill-md';
  } catch {
    return 'none';
  }

  try {
    const skillMd = path.join(shadowDir, 'SKILL.md');
    const stat = await fs.stat(skillMd);
    if (stat.isFile() && stat.size > 0) return 'valid';
    return 'missing-skill-md';
  } catch {
    return 'missing-skill-md';
  }
}

/**
 * Validate a rule shadow file at `~/.devflow/rules/{name}.md`.
 *
 * Returns:
 *   'none'               — shadow file is absent
 *   'valid'              — shadow file exists, is a regular file, and is non-empty
 *   'empty-shadow-file'  — shadow file exists and is a file but has size 0
 *   'not-a-file'         — path exists but is not a file (e.g. a directory)
 *
 * D: The isFile() guard is load-bearing. Without it, a directory at the shadow
 * path passes the size > 0 check but copyFile throws EISDIR inside the rules
 * Promise.all (installer.ts rules block — no per-call catch), aborting init.
 * fs.stat follows symlinks: symlink → regular file = valid; symlink → dir = not-a-file.
 */
export async function validateRuleShadow(shadowFile: string): Promise<RuleShadowState> {
  try {
    const stat = await fs.stat(shadowFile);
    if (!stat.isFile()) return 'not-a-file';
    if (stat.size === 0) return 'empty-shadow-file';
    return 'valid';
  } catch {
    return 'none';
  }
}

// ---------------------------------------------------------------------------
// Rule installer
// ---------------------------------------------------------------------------

/**
 * Install a single rule file, respecting the shadow override at
 * ~/.devflow/rules/{name}.md over the built plugin source.
 *
 * Returns the installation outcome so callers can aggregate reporting.
 *
 * D: Missing declared source is a build/packaging failure — throws rather than
 * silently returning 'skipped' (mirrors command hard-error pattern). Per-item
 * copy failures (EACCES, ENOSPC, etc.) are still isolated
 * (one bad copy does not abort the whole batch).
 * Invalid shadows still warn-and-install-source.
 *
 * A link at the target file is unlinked and replaced by a real file, never written through, and
 * recorded in `links` when given. A link that cannot be removed is recorded as refused and the
 * outcome is `skipped`.
 */
export async function installRuleFile(
  ruleName: string,
  devflowDir: string,
  rulesTarget: string,
  links?: LinkReport,
): Promise<RuleInstallOutcome> {
  const shadowFile = path.join(devflowDir, 'rules', mdFileName(ruleName));
  const targetFile = path.join(rulesTarget, mdFileName(ruleName));
  const ruleSource = path.join(rulesDir(), mdFileName(ruleName));

  // Asked once, so a link that cannot be removed is recorded once.
  let writable: boolean | undefined;
  const mayWrite = async (): Promise<boolean> => (writable ??= await clearLinkForWrite(targetFile, links));

  const shadowState = await validateRuleShadow(shadowFile);

  if (shadowState === 'valid' && await mayWrite()) {
    try {
      await fs.copyFile(shadowFile, targetFile);
      return 'shadow';
    } catch {
      // Shadow is valid but the copy failed (e.g. EACCES, EISDIR on target).
      // Fall through to install the Devflow source so init never hard-fails.
    }
  }

  // Shadow is invalid (empty or not-a-file), or valid-shadow copy failed.
  // Install the Devflow source and report the specific invalid-shadow reason.
  let invalidShadowOutcome: RuleInstallOutcome | null = null;
  if (shadowState === 'not-a-file') {
    invalidShadowOutcome = 'source-invalid-shadow:not-a-file';
  } else if (shadowState === 'empty-shadow-file') {
    invalidShadowOutcome = 'source-invalid-shadow:empty-shadow-file';
  }

  // Hard-error on missing declared source: a build/packaging failure, not a
  // per-item degradation. Matches command install behavior.
  try {
    await fs.access(ruleSource);
  } catch {
    throw new Error(
      `Rule source not found for declared rule "${ruleName}": ${ruleSource}. ` +
      `Ensure the rule file exists in src/assets/rules/.`,
    );
  }

  // Copy is isolated: a copy failure degrades to 'skipped' so one
  // bad rule does not abort the entire installAllRules Promise.all batch.
  if (!(await mayWrite())) return 'skipped';
  try {
    await fs.copyFile(ruleSource, targetFile);
    return invalidShadowOutcome ?? 'source';
  } catch {
    return 'skipped'; /* copy failed (EACCES, ENOSPC, etc.) — degrade gracefully */
  }
}

// ---------------------------------------------------------------------------
// Shared rule-install loop (Issue 3)
// ---------------------------------------------------------------------------

/**
 * Install all rules in rulesMap, returning one outcome per rule.
 * Called by installViaFileCopy (rolls up into InstallReport) and
 * `rules --enable` (renders per-rule log lines). One place computes;
 * callers present.
 */
export async function installAllRules(
  rulesMap: Map<string, string>,
  devflowDir: string,
  rulesTarget: string,
  links?: LinkReport,
): Promise<{ ruleName: string; outcome: RuleInstallOutcome }[]> {
  return Promise.all(
    [...rulesMap.keys()].map(async (ruleName) => {
      const outcome = await installRuleFile(ruleName, devflowDir, rulesTarget, links);
      return { ruleName, outcome };
    }),
  );
}

// ---------------------------------------------------------------------------
// Spinner interface
// ---------------------------------------------------------------------------

/**
 * Minimal spinner interface matching @clack/prompts spinner().
 */
export interface Spinner {
  start(msg?: string): void;
  stop(msg?: string, code?: number): void;
  message(msg?: string): void;
}

// ---------------------------------------------------------------------------
// Directory utilities
// ---------------------------------------------------------------------------

interface CopySourceVisitor {
  enterDirectory(source: string, relative: string): Promise<boolean>;
  file(source: string, relative: string): Promise<void>;
}

/** Walk the source once per operation. A link is a leaf, not a directory to enter. */
async function walkCopySource(
  src: string,
  exclude: ReadonlySet<string> | undefined,
  visitor: CopySourceVisitor,
  relative = '',
): Promise<void> {
  if (!(await visitor.enterDirectory(src, relative))) return;
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const source = path.join(src, entry.name);
    if (exclude?.has(source)) continue;
    const child = path.join(relative, entry.name);
    if (entry.isDirectory()) {
      await walkCopySource(source, exclude, visitor, child);
    } else {
      await visitor.file(source, child);
    }
  }
}

/**
 * Recursively copy a directory tree. `exclude` holds absolute SOURCE paths that the copy
 * skips (a file, or a directory with everything below it); omitted, everything is copied.
 *
 * `links` is given when `dest` is inside a Devflow install folder. The copy then checks, with
 * `lstat`, each folder and file it is about to write, and never writes through a link: the link is
 * unlinked and a real folder or file is written in its place (recorded in `links.replacedLinks`),
 * and a link that cannot be removed is skipped with everything below it (recorded in
 * `links.refusedFolders`). Omitted, the copy is the plain one, for a `dest` that is the user's own
 * content.
 */
export async function copyDirectory(
  src: string,
  dest: string,
  exclude?: ReadonlySet<string>,
  links?: LinkReport,
): Promise<void> {
  await walkCopySource(src, exclude, {
    async enterDirectory(_source, relative) {
      const target = relative === '' ? dest : path.join(dest, relative);
      if (links !== undefined && !(await clearLinkForWrite(target, links))) return false;
      await fs.mkdir(target, { recursive: true });
      return true;
    },
    async file(source, relative) {
      const target = path.join(dest, relative);
      if (links !== undefined && !(await clearLinkForWrite(target, links))) return;
      await copyPromptFile(source, target);
    },
  });
}

/**
 * Recursively chmod all files in a directory tree, bounded by the shared descent bound.
 *
 * `_depth` counts the walked root as 0 and a breach is `_depth > MAX_REFERENCE_SWEEP_DEPTH`
 * — the same comparison every other walk over this same tree already makes
 * (`sweepOrphanedReferences`, the build's `pruneOrphans`, the harness's `walkFiles`). The
 * constant is imported, never re-spelled: one tree, one bound — two walkers each
 * carrying their own literal is how a pair of them comes to disagree.
 *
 * The bound is CONSISTENCY, not an exploit closure. `Dirent.isDirectory()` is lstat-based,
 * so a symlink-to-directory is a leaf to this walk and a symlink loop — the hazard the
 * shared constant's own rationale cites — cannot be entered here in the first place. What
 * the bound buys is that the one walk over `references/` holding no explicit upper bound
 * stops holding the opposite position on a hazard its siblings document, in a codebase
 * whose standing rule is that every loop has one.
 *
 * A breach THROWS rather than returning quietly. A walk that stopped early would leave an
 * unnamed part of the tree on its source modes while the caller believed the whole tree
 * was normalised — the same "converged over ground it never covered" claim the sweep's
 * `failed` channel exists to prevent. The reference overlay — the walk this bound is for,
 * and the only one that crosses a tree the installer does not own — turns the throw into a
 * `warn(...)` line carrying the directory and the bound, through the channel it already
 * has for mode normalisation (see {@link overlayGeneratedReferences}). The other caller,
 * {@link composeScripts}, swallows it with the rest of its copy-and-chmod step; that tree
 * is three levels of shipped assets, so a breach there means the package itself grew a
 * shape no walk in this repo expects, and neither call site aborts an install over it.
 *
 * `skip` names the entries the walk leaves alone: a path it accepts keeps its mode, and a folder
 * it accepts is not entered. The reference overlay passes the backup session's `isKept`, so a file
 * of the user that stays because its move failed keeps the mode the user gave it.
 */
export async function chmodRecursive(
  dir: string,
  mode: number,
  skip?: (entry: string) => boolean,
  _depth = 0,
): Promise<void> {
  if (_depth > MAX_REFERENCE_SWEEP_DEPTH) {
    throw new Error(
      `chmodRecursive: descent into ${dir} exceeds the bound of ` +
      `${MAX_REFERENCE_SWEEP_DEPTH} levels — that subtree keeps the modes it arrived with.`,
    );
  }

  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (skip?.(fullPath) === true) continue;
    if (entry.isDirectory()) {
      await chmodRecursive(fullPath, mode, skip, _depth + 1);
    } else if (entry.isFile()) {
      await fs.chmod(fullPath, mode);
    }
  }
}

// ---------------------------------------------------------------------------
// Generated skill-reference overlay
// ---------------------------------------------------------------------------

/**
 * Every sub-path under the references root the prune converges to the manifest.
 *
 * D-CONVERGED-SUBTREES: a directory converges exactly when EVERY file in it is
 * generated — that is the whole rule, and these two directories are the whole set that
 * satisfies it today.
 *
 * `tracker/` ({@link TRACKER_DESTINATION_ROOT}) holds the per-provider mechanics and `pr/`
 * ({@link PR_HOST_DESTINATION_ROOT}) the PR/review host bodies; the build emits both
 * wholesale, so anything inside them the manifest does not name is by construction a
 * leftover — a retired op, a provider the registry dropped, a shadow-supplied file, a
 * staging tree a crashed run stranded — and removing it is the only way the installed
 * tree can equal the manifest. Every install carries both whole
 * (D-INSTALL-ALL-PROVIDERS), so what the prune converges is each directory's CONTENTS. Both entries are the
 * registry's own constants, so a renamed destination root moves the build and the prune
 * together.
 *
 * The references ROOT is the exemption, and the reason is the inverse of the rule: it
 * holds hand-authored documents (`github-api.md`, `violations.md`, …) beside the flat
 * generated ones with no manifest of which names are hand-authored, so a prune there
 * cannot tell a retired generated document from a reference the skill has always shipped
 * (D-OVERLAY-FLAT-UNIT). The root is overlaid and never pruned; the full-install
 * pre-clean is what reaches a stale file there ({@link overlayOwnedSkillPaths}).
 *
 * An explicit list rather than "every top-level directory the manifest names", which
 * would be self-maintaining and is still the wrong rule: a subtree the manifest stops
 * naming ENTIRELY would drop out of a derived set and keep its whole installed tree,
 * which is the retirement case this prune exists for. Listed here, the same subtree
 * converges to empty. The list is also the one thing that lets the pre-clean keep a
 * nested directory whole ({@link overlayOwnedSkillPaths}), so a directory missing from
 * it fails safe — kept file by file, like the root — rather than keeping its stale files
 * forever. The cost is one entry per new wholly-generated directory, and
 * that entry is the whole edit: everything downstream reads the list.
 */
const CONVERGED_SUBTREES = [TRACKER_DESTINATION_ROOT, PR_HOST_DESTINATION_ROOT] as const;

/** One of the {@link CONVERGED_SUBTREES} — the only directories a prune may be pointed at. */
type ConvergedSubtree = (typeof CONVERGED_SUBTREES)[number];

/** Is this top-level directory under the references root one the prune converges? */
function isConvergedSubtree(top: string): top is ConvergedSubtree {
  return (CONVERGED_SUBTREES as readonly string[]).includes(top);
}

/**
 * Which document set an overlay unit covers.
 *
 * A discriminated union rather than a name string carrying a `'(cross-cutting)'`
 * sentinel: a sentinel is a value a provider directory could in principle hold, and
 * every reader would have to re-derive "is this the flat set?" by comparing against a literal.
 *
 * The provider arm carries the module's `subdir` exactly as the registry
 * (`VARIANT_MODULES` in src/core/mds-variants.ts) declares it — `tracker/github`, not
 * its trailing segment. The trailing segment is not an identity: two modules whose
 * subdirs end in the same segment are two units and would report under one name, which
 * is a live concern the moment a second provider lands beside `tracker/github`.
 *
 * Three arms, one per thing a unit can hold: a provider's mechanics (`tracker/{provider}`),
 * the PR-host mechanics (`pr/`, {@link PR_HOST_DESTINATION_ROOT}), and a cross-cutting
 * document set sharing its directory with entries it does not own (the references root,
 * `tracker/`). The first two are directories the unit owns outright and are swapped whole;
 * the third is promoted document by document (D-OVERLAY-FLAT-UNIT).
 */
export type OverlayUnitRef =
  | { readonly kind: 'provider'; readonly subdir: string }
  | { readonly kind: 'pr-host'; readonly dir: string }
  | { readonly kind: 'cross-cutting'; readonly dir: string };

/**
 * What a failed overlay unit left on disk.
 *
 * Populated from what the run actually did, because a failure does not imply a no-op.
 * One rendered sentence per arm (see `describeOverlayFailureState` in
 * src/cli/commands/install-report.ts):
 * a single shared sentence — "the previously installed files were left unchanged" — is
 * true of exactly one arm below. A flat set caught mid-promotion is part new and part
 * old, a unit whose displaced copy could not be put back has no live copy at all, and a
 * unit that was never installed is absent rather than stale; the worse the state, the
 * more a shared sentence would understate it.
 */
export type OverlayFailureState =
  /** Nothing was modified, and the unit's previously installed files are still in place. */
  | { readonly kind: 'installed-unchanged' }
  /**
   * Nothing was modified because there was nothing to modify: no copy of this unit is
   * installed, so the references it carries are absent from the skill the agent loads.
   */
  | { readonly kind: 'not-installed'; readonly absent: readonly string[] }
  /**
   * The flat set was caught mid-promotion — the gap `D-OVERLAY-FLAT-UNIT` documents.
   * `refreshed` documents carry this run's bytes, `stale` still carry the previous
   * install's; there is no directory to swap back.
   */
  | {
      readonly kind: 'partially-refreshed';
      readonly refreshed: readonly string[];
      readonly stale: readonly string[];
    }
  /**
   * A directory unit was displaced to its `.old` backup and could not be put back.
   * Nothing lives at the installed path; `recoveryPath` holds the only copy, which is
   * why this run's prune of the subtree holding it is skipped rather than converging
   * over it.
   */
  | {
      readonly kind: 'restore-failed';
      readonly recoveryPath: string;
      readonly restoreError: string;
    };

/** One overlay unit this run did not refresh — which unit, what it left, and why. */
export interface OverlayFailure {
  /** The unit that was not refreshed. */
  readonly unit: OverlayUnitRef;
  /** The state the unit's files were left in — the only claim a render site may make. */
  readonly state: OverlayFailureState;
  /** Rendered cause, already stringified so the report is serialisable. */
  readonly error: string;
}

/**
 * One spelling of a unit's name, for every message about it.
 *
 * Pure function — the installer owns the unit types, so it owns how they are named,
 * rather than leaving each render site to invent its own wording.
 */
export function overlayUnitLabel(unit: OverlayUnitRef): string {
  switch (unit.kind) {
    case 'provider':
      return `provider directory "${unit.subdir}"`;
    case 'pr-host':
      return `the PR-host mechanics in "${unit.dir}"`;
    case 'cross-cutting':
      return unit.dir === ''
        ? 'the cross-cutting document set'
        : `the cross-cutting document set in "${unit.dir}"`;
    default: {
      const _exhaustive: never = unit;
      return _exhaustive;
    }
  }
}

export interface ReferenceOverlayResult {
  /**
   * Manifest-relative paths this run actually WROTE.
   *
   * A unit whose staged tree matched what was already installed is reported in
   * {@link unchangedRefs} instead, never here — see {@link stagedUnitIsAlreadyInstalled}.
   * That is what lets a render site distinguish an install that moved something from a
   * re-run that converged onto a tree already in the right state, and it is the whole
   * basis of a re-init reporting `+0 reference(s)`.
   */
  overlaidRefs: string[];
  /**
   * Manifest-relative paths this run left exactly as it found them, because the unit
   * they belong to was already installed byte-for-byte.
   *
   * Reported rather than dropped: a caller has to be able to tell "converged, nothing to
   * do" from "did not reach this unit at all", and the latter is {@link overlayFailures}.
   */
  unchangedRefs: string[];
  /** Units this run did not refresh, each carrying the state it was left in. */
  overlayFailures: OverlayFailure[];
  /**
   * Result of converging every {@link CONVERGED_SUBTREES} directory to the manifest,
   * merged into one report. `removed` and `failed` names are relative to the references
   * ROOT (`tracker/probe-provider`, `pr/stale.md`), so a name identifies the file.
   */
  pruned: SweepResult;
}

/**
 * One atomically-swapped overlay unit.
 *
 * D-OVERLAY-FLAT-UNIT: the isolation unit is a DIRECTORY wherever the unit owns one
 * outright — each provider tree (`tracker/{provider}/`) and the PR-host tree (`pr/`) — and
 * the WHOLE FLAT SET for the cross-cutting documents, which share their directory with
 * entries they do not own — not one unit per flat file.
 *
 * The split is by what else lives in the directory. `pr/` holds nothing but its own unit's
 * documents, so it is swapped whole exactly as a provider tree is, and a failed promotion
 * leaves every document on one install's bytes. A flat set's documents land beside
 * entries the overlay must never replace or delete — the references root holds
 * hand-authored files (`github-api.md`, `violations.md`, …) and `tracker/` holds the
 * provider directories — so there is no directory to rename and no `.tmp` sibling that
 * could stand in for one. Which directory a flat set lands in is therefore part of the
 * unit (`dir`, `''` for the references root), because it is the one thing that differs
 * between them. What the flat set gets is the same DECISION rule as a directory unit —
 * build every
 * document under a staging tree first, and on any per-file failure abort the whole unit,
 * leaving all previously installed flat documents exactly as they were — promoted by one
 * `rename` per document. The promotion loop is the one place where a mid-flight I/O
 * error could leave the flat set partly refreshed; that is a property of the shared
 * directory, not a choice, and the report says so rather than glossing it —
 * {@link OverlayFailureState}'s `partially-refreshed` arm names which documents carry
 * this run's bytes and which still carry the previous install's.
 *
 * Treating each flat file as its own unit was the alternative. It was rejected because
 * documents that are always generated together and always read together would then report
 * independent outcomes, and a reader of `overlayFailures` could not tell a broken build
 * from a single unlucky file. Grouping by DIRECTORY keeps that property while giving each
 * shared directory its own outcome: the cross-cutting glossary failing says nothing about
 * the tool-call contract, and neither says anything about a provider.
 */
export type OverlayUnit = OverlayUnitRef & {
  /** Manifest-relative paths this unit owns. */
  readonly files: readonly string[];
};

/** The arms of {@link OverlayUnit} that own their directory outright and are swapped whole. */
export type DirectoryOverlayUnit = Extract<OverlayUnit, { kind: 'provider' | 'pr-host' }>;

/** The flat cross-cutting arm of {@link OverlayUnit}, for the code that renames it document by document. */
type CrossCuttingOverlayUnit = Extract<OverlayUnit, { kind: 'cross-cutting' }>;

/** The identity half of a unit, as the failure report carries it. */
function unitRef(unit: OverlayUnit): OverlayUnitRef {
  return unit.kind === 'provider'
    ? { kind: unit.kind, subdir: unit.subdir }
    : { kind: unit.kind, dir: unit.dir };
}

/** POSIX sub-path a unit's files land in under a root — `''` for the references root. */
function unitSubdir(unit: OverlayUnit): string {
  return unit.kind === 'provider' ? unit.subdir : unit.dir;
}

/**
 * Is this directory part a PROVIDER directory — a provider's mechanics, swapped whole?
 *
 * `D-OVERLAY-PROVIDER-SHAPE`. Exactly `tracker/{provider}`: the only directory the
 * reference-module registry emits INSIDE `tracker/`, and so the only one there whose
 * whole directory may be renamed into place. (`pr/` is the registry's other emitted
 * directory, and is classified by name in {@link planOverlayUnits}.)
 *
 * The distinction is load-bearing rather than cosmetic, and it is what the previous
 * "any non-empty directory part is a provider" rule got wrong the first time the
 * manifest carried a file directly under `tracker/`. That entry bucketed to the
 * directory part `tracker`, which was then treated as a provider directory — so the
 * unit's atomic swap was a rename of `tracker/` ITSELF, over a directory whose other
 * entries are every provider's mechanics. Its staging sibling (`tracker.{token}.tmp`)
 * also sat OUTSIDE the subtree the prune converges, which is what
 * {@link stagingDirFor}'s second property exists to guarantee.
 */
function isProviderSubdir(subdir: string): boolean {
  const segments = subdir.split('/');
  return segments.length === 2 && segments[0] === TRACKER_DESTINATION_ROOT && segments[1] !== '';
}

/**
 * Group a manifest into overlay units by the directory each entry lands in.
 *
 * Deterministic order — sorted by directory part — so a failure report and a loud throw
 * are reproducible run to run.
 *
 * Three kinds, decided by the directory part: a `tracker/{provider}` directory
 * ({@link isProviderSubdir}) is a provider unit and `pr/` ({@link PR_HOST_DESTINATION_ROOT})
 * is the PR-host unit — each a directory holding only its own unit's documents, swapped
 * whole. Every other directory holds a FLAT SET — documents that land beside entries this
 * overlay must never replace or delete, promoted one rename at a time. The references
 * root is one such directory (beside the hand-authored references) and `tracker/` is
 * another (beside the provider directories); both take the flat arm, which is why that
 * arm carries the directory it lands in rather than assuming the root.
 *
 * Exported for the one property no arm reading the INSTALLED tree can discriminate:
 * which KIND a directory becomes. The directory parts sort `'' < pr < tracker <
 * tracker/{provider}`, so a `tracker/` entry mis-bucketed as a provider renames the
 * whole subtree into place BEFORE the provider units promote back into it, and the
 * installed tree ends up complete under either rule. The classification itself is the
 * observation that separates them.
 */
export function planOverlayUnits(manifest: readonly string[]): OverlayUnit[] {
  const bySubdir = new Map<string, string[]>();
  for (const relPath of manifest) {
    const segments = relPath.split('/');
    const subdir = segments.slice(0, -1).join('/');
    const bucket = bySubdir.get(subdir);
    if (bucket === undefined) bySubdir.set(subdir, [relPath]);
    else bucket.push(relPath);
  }
  return [...bySubdir.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([subdir, files]): OverlayUnit => {
      if (isProviderSubdir(subdir)) return { kind: 'provider', subdir, files };
      if (subdir === PR_HOST_DESTINATION_ROOT) return { kind: 'pr-host', dir: subdir, files };
      return { kind: 'cross-cutting', dir: subdir, files };
    });
}

/** Resolve a POSIX manifest sub-path against a root, spelled for this filesystem. */
function underRoot(root: string, posixSubPath: string): string {
  return posixSubPath === '' ? root : path.join(root, ...posixSubPath.split('/'));
}

/**
 * Process-unique token every staging directory this run creates carries.
 *
 * `scripts/build-mds.ts` scopes its own staging path to the writing process for the same
 * reason and in the same idiom (`tempPathFor`: `${dest}.${process.pid}.tmp`). A FIXED
 * staging name was the one thing standing between two concurrent `devflow init` runs and a
 * PARTIAL unit promoted into an installed skill: the first thing
 * {@link buildUnitStagingTree} does to its staging path is
 * `fs.rm(stagingDir, { recursive: true, force: true })`, so under one shared name each run
 * deletes the other's half-built tree, and whichever reaches promotion second renames
 * whatever happened to survive into place — defeating the per-unit atomic swap outright.
 *
 * The pid is what makes two live runs disjoint. The timestamp is what makes a REUSED pid
 * disjoint from the run that crashed before it, so a tree stranded by that earlier run is
 * never mistaken for this one's own and adopted mid-build.
 *
 * Fixed for the life of the process so {@link stagingDirFor} stays a pure function of the
 * unit it is asked about: one path per unit, computed once and threaded from the build to
 * whichever promotion half consumes it.
 */
const STAGING_TOKEN = `${process.pid}-${Date.now().toString(36)}`;

/**
 * Staging directory for a unit — process-unique, under the subtree the prune converges.
 *
 * Both properties are about a run that is not this one:
 *
 * 1. The basename carries {@link STAGING_TOKEN}, so a concurrent run's staging tree is
 *    never the tree this one pre-cleans, builds into, or promotes.
 * 2. Both names resolve under `tracker/`, one of the {@link CONVERGED_SUBTREES}, so a
 *    staging tree stranded by a crash
 *    between `mkdir` and promotion is removed by the next run's prune. It HAS to be the
 *    prune that removes it, because (1) means no later run's pre-clean will ever look at
 *    that name again. A staging directory at the references root instead (say
 *    `references/.cross-cutting.tmp`) would sit outside that subtree and outside every
 *    other convergence this module performs, so a stranded partial copy of the
 *    cross-cutting documents would sit inside the installed skill indefinitely — and be
 *    mode-normalised by {@link chmodRecursive} on every later install, that being the one
 *    part of the overlay which does reach the whole references root.
 *
 * The provider arm inherits the property from its unit: the path is the unit's own
 * installed location plus a suffix, so it is converged exactly when the unit is, and every
 * provider subdir the reference-module registry declares is `tracker/{provider}`. Every
 * other arm is placed under the converged subtree explicitly ({@link sidecarBaseFor}): a
 * flat set has no installed location to hang a suffix on — its documents ARE the
 * directory — and `pr/`'s own sibling (`pr.{token}.tmp`) would sit at the references
 * root, outside every convergence. The name carries the kind and the directory slug, so
 * no two units share one staging path. The cost is that a manifest carrying no provider
 * would create an empty `tracker/` on its way through; the registry never produces one,
 * and an empty directory is not a partial install.
 *
 * No staging name can collide with a manifest entry, and the prune reaches them all for
 * the same reason it reaches the `.old` backups: it converges the `tracker/` subtree
 * against the manifest BY PATH, so anything under it the manifest does not name is
 * removed and no staging name has to be recognised as one. Not by spelling — a provider
 * arm's basename is `{provider}.{token}.tmp`, which is not dot-prefixed, so a rule keyed
 * on the name would reach the other arms only.
 */
export function stagingDirFor(referencesTarget: string, unit: OverlayUnit): string {
  return `${sidecarBaseFor(referencesTarget, unit)}.${STAGING_TOKEN}.tmp`;
}

/**
 * Backup a directory unit is displaced to while its replacement is renamed into place.
 *
 * Beside the staging tree, and under `tracker/` for the same reason (property 2 of
 * {@link stagingDirFor}): a backup a crash strands is removed by a later run's prune.
 */
export function backupDirFor(referencesTarget: string, unit: DirectoryOverlayUnit): string {
  return `${sidecarBaseFor(referencesTarget, unit)}.old`;
}

/**
 * The path a unit's staging tree and backup are named from, before their suffixes.
 *
 * A provider's own installed location, which already lies under `tracker/`. Every other
 * unit gets a dot-prefixed name directly under `tracker/`, keyed on kind AND directory:
 * with two flat sets (the references root, and the tool-call contract in `tracker/`) a
 * name keyed on the kind alone would give both units the SAME staging path, each deleting
 * the other's half-built tree — the collision STAGING_TOKEN prevents between runs,
 * reproduced within one.
 */
function sidecarBaseFor(referencesTarget: string, unit: OverlayUnit): string {
  if (unit.kind === 'provider') return underRoot(referencesTarget, unit.subdir);
  const slug = unit.dir === '' ? 'root' : unit.dir.split('/').join('-');
  return path.join(referencesTarget, TRACKER_DESTINATION_ROOT, `.${unit.kind}.${slug}`);
}

/**
 * Why a converged subtree's root must not be used — or `null` when it may.
 *
 * D-CONVERGED-ROOT-REAL: every write and every removal the overlay makes under a
 * converged subtree goes through that subtree's ROOT — staging trees are built under
 * `tracker/`, `pr/` is renamed into place, and each prune starts with a `readdir` of its
 * root. The per-entry symlink guards (the prune's lstat-based `isDirectory()`, the
 * build's symlink skip) protect everything BELOW a root and nothing AT it: `readdir` and
 * `mkdir` follow a link at the root itself. So a root planted as a symlink would send the
 * installer's writes and deletions into whatever it points at.
 *
 * Absent is fine — the overlay creates what it converges. Anything else that is not a
 * real directory, including a root that cannot be lstat'd, is refused (fail closed), and
 * the refusal is reported by the caller rather than repaired: the installer does not
 * delete a link it did not create.
 */
async function convergedRootFault(
  referencesTarget: string,
  subtree: ConvergedSubtree,
): Promise<string | null> {
  const root = underRoot(referencesTarget, subtree);
  let stat;
  try {
    stat = await fs.lstat(root);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    return `references/${subtree} could not be inspected (${String(err)}) — ` +
      `nothing is staged, promoted or pruned through it.`;
  }
  if (stat.isDirectory()) return null;
  const what = stat.isSymbolicLink() ? 'a symbolic link' : 'not a directory';
  return `references/${subtree} is ${what} — nothing is staged, promoted or pruned ` +
    `through it. Replace it with a real directory and re-run.`;
}

/**
 * The {@link CONVERGED_SUBTREES} a unit's build or promotion writes under.
 *
 * Read off the paths the unit actually uses — where its documents land, where it stages,
 * and where a directory unit's backup goes — rather than restated per kind, so a unit
 * that moves its staging moves this answer with it.
 */
function subtreesTouchedBy(referencesTarget: string, unit: OverlayUnit): ConvergedSubtree[] {
  const paths = [underRoot(referencesTarget, unitSubdir(unit)), stagingDirFor(referencesTarget, unit)];
  if (unit.kind !== 'cross-cutting') paths.push(backupDirFor(referencesTarget, unit));
  const tops = new Set(paths.map(p => path.relative(referencesTarget, p).split(path.sep)[0]));
  return CONVERGED_SUBTREES.filter(subtree => tops.has(subtree));
}

/**
 * Build one unit's complete replacement tree under a `.tmp` sibling.
 *
 * Returns the staging directory on success, or the rendered cause when the unit must be
 * abandoned. Throws — and only throws — when a manifest entry is ABSENT from the
 * generated tree: that is a build artifact that was never produced, not an I/O
 * degradation, and shipping an installer that silently omits the mechanics the agent is
 * told to load would move the failure to every user's first spawn.
 *
 * Builds under a `.tmp` sibling, pre-cleaning an orphan from a prior crashed run.
 * Every other failure is isolated to its unit: a copy that fails aborts this unit
 * and no other.
 */
async function buildUnitStagingTree(
  unit: OverlayUnit,
  sourceRoot: string,
  referencesTarget: string,
  warn: (msg: string) => void,
): Promise<{ ok: true; stagingDir: string } | { ok: false; error: string }> {
  const stagingDir = stagingDirFor(referencesTarget, unit);
  const subdir = unitSubdir(unit);
  const sourceDir = underRoot(sourceRoot, subdir);
  const wanted = new Map(unit.files.map(relPath => [relPath.split('/').slice(-1)[0], relPath]));
  const landed = new Set<string>();

  const discard = async (): Promise<void> => {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
  };

  try {
    await fs.rm(stagingDir, { recursive: true, force: true });
    await fs.mkdir(stagingDir, { recursive: true });
  } catch (err) {
    return { ok: false, error: String(err) };
  }

  let entries;
  try {
    entries = await fs.readdir(sourceDir, { withFileTypes: true });
  } catch (err) {
    await discard();
    return { ok: false, error: String(err) };
  }

  for (const entry of entries) {
    const relPath = subdir === '' ? entry.name : `${subdir}/${entry.name}`;

    // Symlinks are skipped, never followed. copyDirectory follows them and preserves
    // source modes, which is why the overlay does its own copying: a link planted in the
    // generated tree would otherwise pull arbitrary bytes into an installed skill.
    if (entry.isSymbolicLink()) {
      warn(`reference overlay: skipping symlink entry "${relPath}" — symlinks are never followed`);
      continue;
    }
    // A nested directory is another unit's business, and a source file the manifest does
    // not name is not installed at all: the overlay converges to the manifest, it does
    // not merge whatever happens to be lying in the generated tree.
    if (!entry.isFile()) continue;
    if (!wanted.has(entry.name)) continue;

    try {
      await fs.copyFile(path.join(sourceDir, entry.name), path.join(stagingDir, entry.name));
      landed.add(entry.name);
    } catch (err) {
      await discard();
      return { ok: false, error: String(err) };
    }
  }

  for (const [basename, relPath] of wanted) {
    if (landed.has(basename)) continue;
    await discard();
    throw new Error(
      `Generated skill reference not found for declared reference "${relPath}": ` +
      `${underRoot(sourceRoot, relPath)}. ` +
      `Run \`npm run build:mds\` to regenerate dist/skills/git/references/ before install.`,
    );
  }

  return { ok: true, stagingDir };
}

/**
 * Is this unit's freshly built staging tree already what is installed?
 *
 * Asked once per unit, between the build and the promotion, so a unit that would be
 * promoted onto an identical copy of itself is skipped and reported as unchanged
 * instead. Without it every run writes every unit, `overlaidRefs` is never empty, and
 * every render site downstream — `devflow tracker --set`'s `(unchanged)` line, init's
 * `Tracker assets: +N` summary — can only ever report movement (AC-23).
 *
 * Comparison is against what the PROMOTION would do, not merely against the bytes the
 * manifest names, and the two differ by unit kind:
 *
 *   - a DIRECTORY unit (a provider, or `pr/`) is swapped whole
 *     ({@link promoteDirectoryUnit}), so an installed entry the manifest no longer names
 *     is something this run would REMOVE. Comparing only the manifest's own files would
 *     call such a unit unchanged and leave the stray installed — converge-not-merge
 *     silently downgraded to a merge.
 *   - a CROSS-CUTTING unit is promoted one document at a time into a directory holding
 *     entries the overlay must never replace or delete (D-OVERLAY-FLAT-UNIT), so its
 *     files are exactly the comparison and the neighbours are none of its business.
 *
 * A directory unit that {@link unitStaysInPlace} is promoted file by file, like a flat set,
 * so a file of the user's that stays in its folder is no sign that the unit is stale: its
 * files are exactly the comparison there too.
 *
 * What it deliberately does NOT compare is file MODE. D-OVERLAY-MODE-SCOPE normalises the
 * whole references directory on every run regardless of which units promoted, so a unit
 * skipped here still has its modes converged — a skipped promotion can hide byte drift
 * from nothing, and mode drift from nothing either.
 *
 * Any error — an absent installed copy, an unreadable one, a directory that is not there
 * — answers "no". The fallback is always the promotion that was going to happen anyway,
 * so a failure to compare can only cost a write, never correctness.
 */
async function stagedUnitIsAlreadyInstalled(
  unit: OverlayUnit,
  referencesTarget: string,
  stagingDir: string,
  backups: BackupSession,
): Promise<boolean> {
  const basenameOf = (relPath: string): string => relPath.split('/').slice(-1)[0];

  if (unit.kind !== 'cross-cutting' && !unitStaysInPlace(backups, underRoot(referencesTarget, unitSubdir(unit)))) {
    const owned = new Set(unit.files.map(basenameOf));
    let installed: string[];
    try {
      installed = await fs.readdir(underRoot(referencesTarget, unitSubdir(unit)));
    } catch {
      return false;
    }
    if (installed.length !== owned.size) return false;
    if (installed.some(name => !owned.has(name))) return false;
  }

  for (const relPath of unit.files) {
    try {
      const staged = await fs.readFile(path.join(stagingDir, basenameOf(relPath)));
      const live = await fs.readFile(underRoot(referencesTarget, relPath));
      if (!staged.equals(live)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** Outcome of promoting one unit — a failure carries the state it left on disk. */
export type UnitPromotion =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: string; readonly state: OverlayFailureState };

/**
 * Put a displaced unit back, and say whether it actually went back.
 *
 * A swallowed rename error would make a failed recovery indistinguishable from a
 * successful one: the install would report the previously installed files as unchanged
 * over a directory that no longer exists, and the prune would then delete the
 * backup holding the only copy. What this returns is what the failure state is built
 * from.
 */
async function restoreDisplacedUnit(
  backup: string,
  target: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await fs.rename(backup, target);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

/**
 * How a promotion half records what its last completed step left on disk.
 *
 * Called as the promotion passes each point of no return, never reconstructed afterwards
 * — see {@link promoteUnitStagingTree}, which owns the recorded value and reports it.
 */
type RecordPromotionState = (state: OverlayFailureState) => void;

/**
 * Does a directory unit's folder hold an entry that must stay where it is?
 *
 * True when the backup session kept an entry at or below the folder (a move that failed, a
 * folder it could not scan), or kept the folder or a folder above it (one over the entry
 * cap, or a root it refused). Such a folder is never swapped out: a swap sets the whole
 * folder aside, and what the session kept in it would go with it. The unit is written into
 * the folder file by file instead, and the prune that follows leaves the kept entries alone.
 */
function unitStaysInPlace(backups: BackupSession, unitDir: string): boolean {
  return backups.isKept(unitDir) || backups.keptUnder(unitDir).length > 0;
}

/**
 * Rename the documents a staging tree holds into `destDir`, one `rename` each, and drop the
 * staging tree. Shared by the two promotions that write into a folder that stays in place.
 *
 * The directory is created rather than assumed — {@link promoteDirectoryUnit} does the same
 * for its target's parent. The two flat directories the registry emits today exist by the time
 * promotion runs for reasons that have nothing to do with the unit landing in them: the
 * references root is created by {@link overlayGeneratedReferences}, and `tracker/` as a side
 * effect of the flat arm's own staging path. A flat set landing anywhere else takes ENOENT on
 * its first rename — a unit reported as failed for where it was asked to land rather than for
 * anything wrong with the documents it carries.
 *
 * Past the first rename the set is mixed, and there is no directory to swap back
 * (D-OVERLAY-FLAT-UNIT). The documents renamed so far carry this run's bytes; the rest still
 * carry the previous install's. The state is recorded after each rename so a failure on the
 * next one names both halves instead of claiming the set is untouched.
 *
 * Throws on the first failing rename; the caller reports the state recorded by then.
 */
async function renameDocumentsInto(
  files: readonly string[],
  destDir: string,
  stagingDir: string,
  record: RecordPromotionState,
): Promise<void> {
  await fs.mkdir(destDir, { recursive: true });
  for (const [index, relPath] of files.entries()) {
    const basename = relPath.split('/').slice(-1)[0];
    await fs.rename(path.join(stagingDir, basename), path.join(destDir, basename));
    record({
      kind: 'partially-refreshed',
      refreshed: files.slice(0, index + 1),
      stale: files.slice(index + 1),
    });
  }
  await fs.rm(stagingDir, { recursive: true, force: true });
}

/**
 * Promote the flat cross-cutting set — one `rename` per document.
 *
 * There is no directory to swap. These documents land in `references/{unit.dir}` — the
 * references root itself when `dir` is empty — beside hand-authored files the overlay must
 * never replace or delete, so the unit is promoted one `rename` per document and a
 * mid-flight failure leaves it part new and part old
 * (D-OVERLAY-FLAT-UNIT, recorded on {@link OverlayUnit}). That is a weaker guarantee than
 * {@link promoteDirectoryUnit}'s whole-directory swap, which is why the recorded state
 * names which documents carry this run's bytes rather than claiming the set is untouched.
 *
 * Throws on the first failing rename; the caller reports the state recorded by then.
 */
async function promoteCrossCuttingUnit(
  unit: CrossCuttingOverlayUnit,
  referencesTarget: string,
  stagingDir: string,
  record: RecordPromotionState,
): Promise<void> {
  await renameDocumentsInto(unit.files, underRoot(referencesTarget, unit.dir), stagingDir, record);
}

/**
 * Promote a directory unit (a provider, or `pr/`) — swapped whole, or not at all.
 *
 * Displace the installed unit to its `.old` backup ({@link backupDirFor}), rename the
 * staging tree into its place, then drop the backup — so the installed directory is
 * either entirely the previous install or entirely the new one (DR-05, risk P2-g), and a
 * rename that fails half-way restores the previous one rather than leaving it empty.
 *
 * A folder that holds an entry which must stay where it is ({@link unitStaysInPlace}), or
 * that cannot be set aside because an earlier `.old` folder still stands beside it, is not
 * swapped: the unit's files are renamed into it one by one, as a flat set is
 * ({@link renameDocumentsInto}), and the prune that follows converges the rest. Nothing here
 * removes a folder with a recursive `rm`: a displaced folder goes through the backup
 * session, which moves what devflow did not ship, removes what it shipped by the list the
 * scan made and ends with a plain `rmdir` ({@link discardDisplacedFolder}).
 *
 * Throws once the state it left has been recorded; the caller reports it.
 */
async function promoteDirectoryUnit(
  unit: DirectoryOverlayUnit,
  referencesTarget: string,
  stagingDir: string,
  record: RecordPromotionState,
  backups: BackupSession,
): Promise<void> {
  const target = underRoot(referencesTarget, unitSubdir(unit));
  const backup = backupDirFor(referencesTarget, unit);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.mkdir(path.dirname(backup), { recursive: true });

  // Move the installed unit ASIDE, never delete it, before the staging tree takes
  // its place. `rm(target)` then `rename(staging, target)` destroys the only copy
  // first: a rename that then fails leaves the unit with NO mechanics at all,
  // while the report — and the summary line init.ts renders from it — still claims
  // the previously installed files were left unchanged. The backup is what makes
  // that claim true, so a failed promotion is recoverable rather than a silent
  // deletion (a reported failure must describe the state it left).
  //
  // The `.old` backup is pre-cleaned like the `.tmp` tree. A crash that strands
  // either is converged away by a later run's tracker-subtree prune (both names end
  // in neither `/` nor `.md`, so no manifest entry can collide with them) — but the
  // backup this run is still relying on is exempt from this run's prune, which is
  // what `restore-failed` carries the recovery path for. A file of the user's in a
  // stranded `.old` moves to the backup folder first; one that cannot move keeps the
  // folder standing.
  await discardDisplacedFolder(backups, backup, target);

  if ((await directoryState(target)) === 'real'
    && (unitStaysInPlace(backups, target) || (await directoryState(backup)) !== 'absent')) {
    await renameDocumentsInto(unit.files, target, stagingDir, record);
    return;
  }

  let displaced = false;
  try {
    await fs.rename(target, backup);
    displaced = true;
  } catch (err) {
    // Nothing installed yet — a first install has no unit to displace, so a failure
    // from here on leaves the unit ABSENT rather than stale.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    record({ kind: 'not-installed', absent: unit.files });
  }

  try {
    await fs.rename(stagingDir, target);
  } catch (err) {
    if (displaced) {
      const restored = await restoreDisplacedUnit(backup, target);
      if (!restored.ok) {
        record({ kind: 'restore-failed', recoveryPath: backup, restoreError: restored.error });
      }
    }
    throw err;
  }

  if (displaced) await discardDisplacedFolder(backups, backup, target).catch(() => undefined);
}

/**
 * Promote a fully built staging tree into place, dispatched on what kind of unit it is.
 *
 * The unit kinds are promoted by two different strategies with two different guarantees,
 * and each half states its own: {@link promoteDirectoryUnit} swaps a directory whole,
 * {@link promoteCrossCuttingUnit} renames the flat set document by document.
 *
 * What they share is the failure shape. A failure reports the state it left rather than a
 * state a failure is assumed to imply: `state` is advanced as the running half passes each
 * point of no return, so the catch describes the filesystem as it now is. That is the whole
 * difference between a report a user can act on and one that names a recovery copy the same
 * run went on to delete. Discarding the staging tree is shared for the same reason — an
 * abandoned unit leaves no `.tmp` residue, whichever half abandoned it.
 *
 * Exported for the sake of ONE property that cannot be driven through
 * {@link overlayGeneratedReferences}: a promotion that fails AFTER the installed unit has
 * been displaced. The overlay builds and promotes in the same breath, so there is no seam
 * at which a real filesystem failure can be injected between the two — and the behaviour
 * that failure selects (previous unit restored, not deleted) is exactly the one worth
 * pinning.
 */
export async function promoteUnitStagingTree(
  unit: OverlayUnit,
  referencesTarget: string,
  stagingDir: string,
  backups: BackupSession,
): Promise<UnitPromotion> {
  let state: OverlayFailureState = { kind: 'installed-unchanged' };
  const record: RecordPromotionState = next => { state = next; };
  try {
    switch (unit.kind) {
      case 'cross-cutting':
        await promoteCrossCuttingUnit(unit, referencesTarget, stagingDir, record);
        break;
      case 'provider':
      case 'pr-host':
        await promoteDirectoryUnit(unit, referencesTarget, stagingDir, record, backups);
        break;
      default: {
        const _exhaustive: never = unit;
        void _exhaustive;
        throw new Error('Unknown overlay unit kind');
      }
    }
    return { ok: true };
  } catch (err) {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    return { ok: false, error: String(err), state };
  }
}

/**
 * Which "nothing was modified" sentence is true for a unit whose build failed.
 *
 * A build failure touches nothing under the references root, so the unit is left in
 * whatever state it was already in — and those are two different states with two
 * different consequences. Falling back on a working previous install is a deferred
 * refresh; having no copy at all ships an agent whose mechanics pointers resolve to
 * nothing, which is the worse outcome and the one a shared sentence would describe
 * most quietly.
 *
 * One `access` per file, on the failure path only; the loop is bounded by the unit's
 * own manifest slice.
 */
async function classifyUntouchedUnit(
  unit: OverlayUnit,
  referencesTarget: string,
): Promise<OverlayFailureState> {
  const absent: string[] = [];
  for (const relPath of unit.files) {
    try {
      await fs.access(underRoot(referencesTarget, relPath));
    } catch {
      absent.push(relPath);
    }
  }
  return absent.length === unit.files.length
    ? { kind: 'not-installed', absent }
    : { kind: 'installed-unchanged' };
}

/**
 * Refuse the whole overlay when the generated tree was never produced.
 *
 * The per-entry throw in {@link buildUnitStagingTree} cannot reach this case. It is
 * raised after a successful `readdir` of a unit's source directory, so when the ROOT is
 * absent — `npm run build:cli` alone, or a build interrupted before it emitted anything —
 * no unit ever gets that far: each one degrades to a reported failure and the install
 * returns success carrying an agent whose mechanics pointers resolve to nothing. That is
 * the outcome the per-entry throw exists to prevent, arriving by the one route it does
 * not cover — and the same root cause the agent resolver in `installViaFileCopy` already
 * throws for, so the two build artifacts are guarded at the same strength.
 *
 * Deliberately ONE `stat` before the unit loop rather than a check inside it:
 * the fan-out has no per-item failure isolation, so a per-unit refusal would let one
 * unbuilt provider abort every other unit's install. A unit directory that is absent
 * under a root that exists stays a per-unit report, exactly as today.
 *
 * Only ENOENT refuses. A root that cannot be stat'd for any other reason (EACCES on a
 * parent, a filesystem in a bad way) is an I/O degradation, not a missing build
 * artifact, and belongs to the per-unit reporting path like every other one.
 */
async function requireGeneratedTree(sourceRoot: string, manifest: readonly string[]): Promise<void> {
  try {
    await fs.stat(sourceRoot);
    return;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return;
  }
  throw new Error(
    `Generated skill references not found: ${sourceRoot}. ` +
    `The whole generated tree is absent, so none of the ${manifest.length} references the ` +
    `devflow:git agent is instructed to load would be installed. ` +
    `Run \`npm run build:mds\` to regenerate ${sourceRoot} before install ` +
    `(\`npm run build:cli\` alone does not produce it).`,
  );
}

/**
 * Converge ONE subtree to the manifest — unless that would delete a recovery copy this
 * same run just created.
 *
 * A promotion whose restore failed leaves the unit's ONLY surviving copy in its `.old`
 * sibling, which sits inside the subtree this prune converges and which the manifest
 * (rightly) does not name. Pruning it destroys the backup in the same run that reported
 * it as the way back, so the path the warning names is gone before the user reads it.
 *
 * Of the three ways to stop that, this is the one that leaves the SUCCESSFUL path
 * byte-identical — the same call, the same arguments, the same position in the run.
 * Moving the prune ahead of the unit loop would also spare the backup, but it converges
 * a tree the loop has not rebuilt yet: it reports removals the promotion would have made
 * anyway, and it mutates the install before the one throw path that aborts it. Excluding
 * `.old`/`.tmp` names from the walk would mean a new exclusion option on
 * sweepOrphanedReferences, i.e. changing the shape of a module this concern does not own.
 *
 * The skip is scoped to the subtree the recovery copy is IN, which is what makes it a
 * skip rather than a blanket refusal: a backup stranded under `tracker/` says nothing
 * about whether `pr/` can be converged, and a run that stopped converging both would
 * leave orphans behind for a reason that never applied to one of them.
 *
 * The skip is not silent. The unswept subtree is reported through `failed` — the same
 * channel that module uses for its own depth-bound breach — so nothing claims
 * convergence over ground it did not cover. Orphans under that
 * subtree survive this install and the next one converges them.
 *
 * A subtree whose root is not a real directory ({@link convergedRootFault}) is skipped
 * the same way and through the same channel: a sweep's `readdir` of its root follows a
 * link planted there, so pruning it would delete inside whatever the link points at.
 *
 * Every name this returns is relative to the references ROOT, not to the subtree it
 * swept. The results of the {@link CONVERGED_SUBTREES} sweeps are merged into one
 * {@link SweepResult}, and `stale.md` removed from `pr/` and `stale.md` removed from
 * `tracker/` would otherwise reach the install report as one indistinguishable name —
 * a report naming a file the user cannot find. It also puts the removals in the same
 * coordinate system as the manifest that decided them and as the stranded-skip failure
 * below, which has always named its subtree from the root.
 */
async function prunePreservingRecoveryCopies(
  referencesTarget: string,
  subtree: ConvergedSubtree,
  manifest: readonly string[],
  overlayFailures: readonly OverlayFailure[],
  backups: BackupSession,
): Promise<SweepResult> {
  const subtreeRoot = underRoot(referencesTarget, subtree);
  const prefix = `${subtree}/`;

  // Checked here rather than trusted from the unit loop: this is the call that follows
  // the root, and the root is re-read at the moment it would be followed.
  const fault = await convergedRootFault(referencesTarget, subtree);
  if (fault !== null) {
    return { scanned: 0, removed: [], failed: [{ name: subtree, error: new Error(fault) }] };
  }

  const stranded: string[] = [];
  for (const failure of overlayFailures) {
    if (failure.state.kind !== 'restore-failed') continue;
    if (!isContainedIn(subtreeRoot, failure.state.recoveryPath)) continue;
    stranded.push(failure.state.recoveryPath);
  }

  if (stranded.length > 0) {
    return {
      scanned: 0,
      removed: [],
      failed: [{
        name: subtree,
        error: new Error(
          `${subtree}: the stale-reference prune was skipped — a promotion that ` +
          `could not be rolled back left the only surviving copy of its references in ` +
          `${stranded.join(', ')}, which this prune would delete in the same run that ` +
          `named it as the way back. Orphaned references under ${prefix} ` +
          `survive this install; the next one converges them.`,
        ),
      }],
    };
  }

  // Keyed by relative path, because `tracker/{provider}/{op}.md` is what distinguishes
  // two providers' identically named files — the reason mdEntryName cannot serve here.
  const swept = await sweepOrphanedReferences(
    subtreeRoot,
    new Set(manifest.filter(p => p.startsWith(prefix)).map(p => p.slice(prefix.length))),
    referenceSweepDelegate(backups),
  );
  return {
    scanned: swept.scanned,
    removed: swept.removed.map(rel => `${prefix}${rel}`),
    failed: swept.failed.map(f => ({ name: `${prefix}${f.name}`, error: f.error })),
  };
}

/**
 * Converge every wholly-generated subtree, as one result.
 *
 * One {@link SweepResult} rather than one per subtree because a sweep result is a
 * REPORT, and its three fields already answer the two questions any reader has —
 * "what went" (`removed`, each name rooted at `references/`) and "what was left
 * unconverged, and why" (`failed`). Splitting it per subtree would push that join onto
 * {@link recordSweep} and `devflow tracker --set`'s summary line, neither of which has
 * anything to say about which directory a reference used to live in.
 *
 * `scanned` sums, which keeps it the non-vacuity counter it is everywhere else: a run
 * that scanned nothing scanned nothing in any subtree.
 */
async function pruneConvergedSubtrees(
  referencesTarget: string,
  manifest: readonly string[],
  overlayFailures: readonly OverlayFailure[],
  backups: BackupSession,
): Promise<SweepResult> {
  let scanned = 0;
  const removed: SweepResult['removed'] = [];
  const failed: Array<SweepResult['failed'][number]> = [];

  for (const subtree of CONVERGED_SUBTREES) {
    const swept = await prunePreservingRecoveryCopies(
      referencesTarget,
      subtree,
      manifest,
      overlayFailures,
      backups,
    );
    scanned += swept.scanned;
    removed.push(...swept.removed);
    failed.push(...swept.failed);
  }

  return { scanned, removed, failed };
}

/**
 * Converge an installed `devflow:git` references directory onto the generated tree.
 *
 * Converge, not merge — for every wholly-generated subtree ({@link CONVERGED_SUBTREES}).
 * Every unit is rebuilt from the generated sources and swapped in atomically, and anything
 * under one of those subtrees that the manifest does not name is then removed: a shadow
 * that supplies its own file under `tracker/` does not keep it (AC-2.4c), a provider
 * directory the manifest stops listing is gone rather than left to rot (GAP-24), and a
 * retired `pr/{op}.md` goes the same way for the same reason.
 *
 * The references ROOT is overlaid but never pruned, and that is where the guarantee stops.
 * The flat cross-cutting documents land beside hand-authored references with no manifest of
 * which names are hand-authored to prune against (D-OVERLAY-FLAT-UNIT), so a document
 * retired from `GIT_CROSS_CUTTING_DOCS` keeps its installed copy until the skill directory
 * is replaced — the one convergence this module does not deliver, and the scope
 * CHANGELOG.md states for the shipped claim. A prunable flat root needs an allowlist of the
 * hand-authored names, which is a Phase-3 candidate rather than a Phase-2 omission.
 *
 * Runs for a shadowed and a canonical install alike: a user who overrides the git skill
 * must still receive the canonical GitHub mechanics the agent is told to load
 * (AC-2.4a / UAC-28).
 *
 * The prune runs last and yields to two things only — a recovery copy this run itself
 * created and is still relying on, and a converged root that is not a real directory
 * (see {@link prunePreservingRecoveryCopies}); a unit that would stage or land through
 * such a root is refused before it is built (D-CONVERGED-ROOT-REAL). Every unit this run
 * did not refresh reaches `overlayFailures` carrying the state it was actually left in,
 * never a blanket claim that nothing changed.
 *
 * A unit already installed byte-for-byte is neither written nor a failure: it is skipped
 * and named in `unchangedRefs` (see {@link stagedUnitIsAlreadyInstalled}), so
 * `overlaidRefs` is what this run WROTE rather than what it considered. Every run still
 * BUILDS every unit's staging tree, because that comparison is what the convergence is —
 * the saving is the promotion, not the work of deciding.
 *
 * @param opts.referencesTarget - `{claudeDir}/skills/devflow:git/references`.
 * @param opts.sourceRoot - Generated tree; defaults to `compiledSkillRefsDir()`.
 * @param opts.manifest - Manifest to converge to; defaults to the build registries.
 *   Injectable so a provider set the GitHub-only build does not produce can be exercised.
 * @param opts.warn - Receives non-fatal notices (skipped symlinks, mode normalisation).
 *
 * @throws on three conditions, each of them a build artifact that was never produced
 *   rather than an I/O degradation. Every other failure is reported, never thrown,
 *   and the three are ordered here as the function reaches them:
 *   1. `opts.manifest` omitted AND the reference-module registry does not expand —
 *      raised by {@link generatedReferenceManifest} while resolving the default. A
 *      caller that passes its own manifest cannot reach this one.
 *   2. `opts.sourceRoot` (default {@link compiledSkillRefsDir}) does not exist at all —
 *      see {@link requireGeneratedTree}. Nothing is installed and nothing is reported;
 *      the refusal is the whole outcome.
 *   3. A manifest entry is absent from a source directory that does exist — see
 *      {@link buildUnitStagingTree}. Raised mid-loop, so units planned before the
 *      failing one may already have been promoted.
 */
export async function overlayGeneratedReferences(opts: {
  referencesTarget: string;
  sourceRoot?: string;
  manifest?: readonly string[];
  warn?: (msg: string) => void;
  backups: BackupSession;
}): Promise<ReferenceOverlayResult> {
  const sourceRoot = opts.sourceRoot ?? compiledSkillRefsDir();
  const manifest = opts.manifest ?? generatedReferenceManifest();
  const warn = opts.warn ?? (() => { /* notices are optional for callers with no logger */ });

  const overlaidRefs: string[] = [];
  const unchangedRefs: string[] = [];
  const overlayFailures: OverlayFailure[] = [];

  // Before the target is touched, so a refused overlay leaves the install exactly as it
  // found it rather than a references directory it went on to abandon.
  await requireGeneratedTree(sourceRoot, manifest);

  await fs.mkdir(opts.referencesTarget, { recursive: true });

  // D-CONVERGED-ROOT-REAL, unit half: a unit whose build or promotion would pass through
  // a converged root that is not a real directory is refused before it touches anything.
  // Every unit stages under `tracker/`, so a faulted `tracker/` refuses them all.
  const rootFaults = new Map<ConvergedSubtree, string>();
  for (const subtree of CONVERGED_SUBTREES) {
    const fault = await convergedRootFault(opts.referencesTarget, subtree);
    if (fault !== null) rootFaults.set(subtree, fault);
  }

  // A unit swap deletes the folder it displaces, and the prune below sweeps what the manifest does
  // not name. What the user put in a converged subtree therefore moves aside first, before either.
  // A root that is not a real folder is not scanned; the unit refusal and the prune skip it too.
  await opts.backups.prepass(
    CONVERGED_SUBTREES.filter(subtree => !rootFaults.has(subtree)).map(subtree => underRoot(opts.referencesTarget, subtree)),
  );

  for (const unit of planOverlayUnits(manifest)) {
    const fault = subtreesTouchedBy(opts.referencesTarget, unit)
      .map(subtree => rootFaults.get(subtree))
      .find((reason): reason is string => reason !== undefined);
    if (fault !== undefined) {
      overlayFailures.push({
        unit: unitRef(unit),
        state: await classifyUntouchedUnit(unit, opts.referencesTarget),
        error: fault,
      });
      continue;
    }
    const built = await buildUnitStagingTree(unit, sourceRoot, opts.referencesTarget, warn);
    if (!built.ok) {
      overlayFailures.push({
        unit: unitRef(unit),
        state: await classifyUntouchedUnit(unit, opts.referencesTarget),
        error: built.error,
      });
      continue;
    }
    // Converged already — discard the staging tree rather than promote a copy of what is
    // installed, so `overlaidRefs` names what this run WROTE (AC-23). The discard is the
    // same one both promotion halves perform on their way out; skipping it would leave
    // the `.tmp` residue every other path is asserted not to leave.
    if (await stagedUnitIsAlreadyInstalled(unit, opts.referencesTarget, built.stagingDir, opts.backups)) {
      await fs.rm(built.stagingDir, { recursive: true, force: true }).catch(() => undefined);
      unchangedRefs.push(...unit.files);
      continue;
    }
    const promoted = await promoteUnitStagingTree(unit, opts.referencesTarget, built.stagingDir, opts.backups);
    if (!promoted.ok) {
      overlayFailures.push({ unit: unitRef(unit), state: promoted.state, error: promoted.error });
      continue;
    }
    overlaidRefs.push(...unit.files);
  }

  const pruned = await pruneConvergedSubtrees(opts.referencesTarget, manifest, overlayFailures, opts.backups);

  // D-OVERLAY-MODE-SCOPE: normalise the WHOLE references directory, not only the files
  // this run installed. copyDirectory preserves source modes, so a hand-authored
  // reference checked in with an odd mode installs with it; a reference is read-only
  // instruction text and 0644 is what every one of them should be. Best-effort: a
  // filesystem that does not honour mode bits must not fail an install.
  //
  // This is the one step that reaches a file the overlay does not own, and it is why the
  // boundary is stated as "never replace or delete" rather than "never touch": the MODE of
  // a hand-authored reference — and of whatever a shadowed skill supplied outside
  // `tracker/` — is normalised here. The prove-you-wrote-it rule permits exactly that: the
  // ownership guard protects deletion, not overwrite. A file of the user that the backup session
  // kept in place (its move failed) is the exception: its mode stays as the user set it.
  //
  // It is also the one walk that can breach chmodRecursive's descent bound. The catch is
  // that breach's reporting channel, not just an I/O guard (see {@link chmodRecursive}).
  try {
    await chmodRecursive(opts.referencesTarget, 0o644, entry => opts.backups.isKept(entry));
  } catch (err) {
    warn(`reference overlay: could not normalise reference file modes — ${String(err)}`);
  }

  return { overlaidRefs, unchangedRefs, overlayFailures, pruned };
}

/** The directory inside an installed skill that the reference overlay converges. */
const SKILL_REFERENCES_DIRNAME = 'references';

/** Whether the reference overlay may run below an installed `devflow:git` skill directory. */
export type ReferencesHostState =
  /** No skill directory is installed there. */
  | { readonly kind: 'absent' }
  /** A real skill directory whose `references` entry is absent or a real directory. */
  | { readonly kind: 'ready' }
  /** `path` (the skill directory or its `references` entry) is a link or not a directory. */
  | { readonly kind: 'refused'; readonly path: string };

/**
 * Prove, with `lstat`, that the overlay can run below `gitSkillDir`.
 *
 * The overlay stages, prunes and sets modes below the `references` entry, and the skill copy
 * before it writes there too. `mkdir` and `readdir` follow a link, so a link at either level
 * would send those writes into another directory. An absent entry is fine: the install creates it.
 * Fail closed: an entry that cannot be inspected is refused, and a link is never repaired,
 * because the installer did not create it.
 *
 * One answer for every caller that has no pre-clean to replace such a link: the converge, a
 * partial install, and a full install whose pre-clean could not remove one. `lstat` runs on
 * `references` only below a real skill directory, since through a linked one it would follow the
 * link. Never throws.
 */
export async function referencesHostState(gitSkillDir: string): Promise<ReferencesHostState> {
  const skill = await directoryState(gitSkillDir);
  if (skill === 'absent') return { kind: 'absent' };
  if (skill !== 'real') return { kind: 'refused', path: gitSkillDir };
  const referencesDir = path.join(gitSkillDir, SKILL_REFERENCES_DIRNAME);
  const references = await directoryState(referencesDir);
  return references === 'absent' || references === 'real'
    ? { kind: 'ready' }
    : { kind: 'refused', path: referencesDir };
}

/**
 * The report of an overlay refused as a whole: one failure per unit, as a refused converged
 * root reports (D-CONVERGED-ROOT-REAL), each carrying the state the unit was left in.
 * The classification reads; nothing is written.
 */
async function refusedOverlayFailures(
  refusedPath: string,
  referencesTarget: string,
  manifest: readonly string[],
): Promise<OverlayFailure[]> {
  const error =
    `${refusedPath} is not a real directory — nothing is copied, staged, pruned or set through it. ` +
    `Replace it with a real directory and re-run.`;
  const failures: OverlayFailure[] = [];
  for (const unit of planOverlayUnits(manifest)) {
    failures.push({ unit: unitRef(unit), state: await classifyUntouchedUnit(unit, referencesTarget), error });
  }
  return failures;
}

/**
 * What inside an installed skill directory the reference overlay owns, and the
 * pre-clean must therefore leave standing (D-OVERLAY-OWNERSHIP).
 *
 * Derived from the manifest the overlay is about to converge to, never a hand-typed
 * list: the two would be one edit apart from disagreeing, and the failure is silent —
 * a name the pre-clean forgot is simply force-promoted again on every run, which is the
 * defect this split exists to close.
 *
 * Paths are skill-relative, and what an entry contributes depends on whether a prune
 * converges the directory it lands in — the one thing that makes preserving a whole
 * directory safe:
 *   - an entry under a {@link CONVERGED_SUBTREES} directory (`tracker/jira/fetch-issue.md`)
 *     contributes that SUBTREE, `references/tracker`. The overlay prunes everything under
 *     it the manifest does not name, so preserving it whole cannot strand an orphan — a
 *     file the manifest lost leaves through {@link prunePreservingRecoveryCopies} on this
 *     same run.
 *   - any other entry contributes only THAT FILE: a flat one (`decision-markers.md`), and
 *     a nested one whose directory no prune converges. The references root holds
 *     hand-authored documents beside the generated ones with no manifest of which is
 *     which (D-OVERLAY-FLAT-UNIT), so the overlay never prunes there and the pre-clean
 *     must keep reaching it; a nested directory missing from the converged list is in
 *     the same position. Preserving either wholesale would make a retired generated
 *     document, and any stale file beside it, permanent.
 *
 * Deciding the subtree arm by {@link CONVERGED_SUBTREES} rather than by nesting is what
 * makes the two lists agree by construction: a directory is kept whole exactly when a
 * prune owns it, so a fan-out directory registered without a converged entry fails safe
 * instead of surviving every install.
 *
 * Pure function. Exported for the one property no installed-tree arm
 * can reach: the build emits no nested directory outside the converged list, so the
 * fail-safe arm is only observable on a manifest the registry does not produce.
 */
export function overlayOwnedSkillPaths(manifest: readonly string[]): ReadonlySet<string> {
  const owned = new Set<string>();
  for (const relPath of manifest) {
    const segments = relPath.split('/');
    if (segments[0] === '') continue;
    const keptWhole = segments.length > 1 && isConvergedSubtree(segments[0]);
    owned.add(`${SKILL_REFERENCES_DIRNAME}/${keptWhole ? segments[0] : relPath}`);
  }
  return owned;
}

/**
 * Add each link in `removed` to `report.replacedLinks` once a real file or folder stands at its
 * path. A path that is still absent, or a link again, is not a replacement and is not reported: the
 * step that should have written there failed or was refused, and it reports that failure itself.
 * Bounded by `removed`, which holds at most the kept paths of one pre-clean.
 */
async function reportLinksOnceWritten(report: Pick<LinkReport, 'replacedLinks'>, removed: readonly string[]): Promise<void> {
  for (const linkPath of removed) {
    const stat = await fs.lstat(linkPath).catch(() => undefined);
    if (stat !== undefined && !stat.isSymbolicLink()) report.replacedLinks.push(linkPath);
  }
}

// ---------------------------------------------------------------------------
// Script composer
// ---------------------------------------------------------------------------

/** Matches relative ES import/export specifiers and dynamic import() calls. */
const IMPORT_RE = /(?:import|export)[\s\S]*?from\s*['"](\.[^'"]+)['"]|import\(\s*['"](\.[^'"]+)['"]\s*\)/g;

/** Extract all relative module specifiers from compiled JS source. */
function collectRelativeImports(source: string): string[] {
  const specs: string[] = [];
  for (const match of source.matchAll(IMPORT_RE)) {
    const spec = match[1] ?? match[2];
    if (spec) specs.push(spec);
  }
  return specs;
}

/**
 * Compose the ~/.devflow/scripts/ directory from:
 *   (a) src/assets/scripts/ verbatim (hooks/ + hud.sh) with executable bits preserved
 *   (b) Transitive closure of dist/hud/index.js compiled imports, mirrored
 *       under ~/.devflow/scripts/ at the same relative-to-dist/ paths
 *   (c) ~/.devflow/scripts/package.json → {"type":"module"}
 *
 * The copy leaves out the orchestrator charter. Install the directory with
 * {@link installScripts}, which writes the charter after the copy.
 *
 * Frozen externally-referenced paths:
 *   ~/.devflow/scripts/hooks/run-hook   (hook bootstrap entry)
 *   ~/.devflow/scripts/hud.sh           (HUD entry script)
 */
export async function composeScripts(scriptsTarget: string): Promise<void> {
  await fs.mkdir(scriptsTarget, { recursive: true, mode: 0o700 });

  // (a) src/assets/scripts/ verbatim
  //
  // D-SCRIPTS-EXEC-SCOPE: only what this step copied is made executable — each of the
  // source tree's top-level entries, at its destination. A chmod over the whole target
  // would also reach what (b) and (c) wrote there on an earlier run (package.json, the
  // mirrored dist/hud/ closure), so a re-run gave package.json an exec bit the first
  // run never did and re-init stopped being a no-op on disk (#388 AC-3). Scoping the
  // chmod to the copied entries makes the first and every later run agree.
  //
  // D-CHARTER-INSTALL-RENDER: the orchestrator charter is NOT part of this verbatim copy.
  // It is installed as a render of the packaged source for the installed plugin set;
  // `installRenderedCharter` is its only writer, so no copy here can put the full source
  // charter back over a render.
  const srcScripts = scriptsDir();
  const rendered = new Set([path.join(srcScripts, CHARTER_RELPATH)]);
  try {
    await copyDirectory(srcScripts, scriptsTarget, rendered);
    if (process.platform !== 'win32') {
      for (const entry of await fs.readdir(srcScripts, { withFileTypes: true })) {
        const copied = path.join(scriptsTarget, entry.name);
        if (entry.isDirectory()) await chmodRecursive(copied, 0o755);
        else if (entry.isFile()) await fs.chmod(copied, 0o755);
      }
    }
  } catch { /* scripts dir may not exist yet during development */ }

  // (b) Walk dist/hud/ import graph and copy transitive deps
  const distRoot = path.join(getPackageRoot(), 'dist');
  const hudEntry = path.join(distRoot, 'hud', 'index.js');

  if (existsSync(hudEntry)) {
    const visited = new Set<string>();
    const queue: string[] = [hudEntry];

    while (queue.length > 0) {
      const current = queue.shift()!;
      if (visited.has(current)) continue;
      visited.add(current);

      // Copy file to target, preserving relative path from distRoot
      const rel = path.relative(distRoot, current);
      const destPath = path.join(scriptsTarget, rel);
      await fs.mkdir(path.dirname(destPath), { recursive: true });
      try {
        await fs.copyFile(current, destPath);
      } catch { /* file inaccessible — skip */ }

      // Collect imports for further walking
      let source: string;
      try {
        source = await fs.readFile(current, 'utf-8');
      } catch { continue; }

      const currentDir = path.dirname(current);
      for (const spec of collectRelativeImports(source)) {
        const resolved = path.resolve(currentDir, spec);
        if (!resolved.startsWith(distRoot + path.sep)) continue;
        if (!resolved.endsWith('.js')) continue;
        if (visited.has(resolved)) continue;
        const exists = await fs.access(resolved).then(() => true).catch(() => false);
        if (!exists) continue;
        queue.push(resolved);
      }
    }
  }

  // (c) package.json for ESM resolution
  const pkgJsonPath = path.join(scriptsTarget, 'package.json');
  try {
    await fs.writeFile(pkgJsonPath, '{"type":"module"}\n', { encoding: 'utf-8', flag: 'wx' });
  } catch { /* already exists from prior install — leave as-is */ }
}

export interface InstallScriptsOptions {
  /** The Devflow state directory. */
  readonly devflowDir: string;
  /** The installed scripts directory (`~/.devflow/scripts`). */
  readonly scriptsTarget: string;
  /** The effective selection the charter is rendered for. */
  readonly plugins: InstallRenderedCharterOptions['plugins'];
  readonly warn: (msg: string) => void;
}

/**
 * Copy the scripts, save the Codex usage tool path, and render the charter that the copy skips.
 *
 * D-CHARTER-INSTALL-RENDER: a tree from `composeScripts` alone has no charter, so every caller outside this
 * module goes through here and none pairs the two steps by hand. The render is its own step, outside the
 * copy's catch-all, so its failure handling is the writer's own: a warning, never an abort.
 */
export async function installScripts(opts: InstallScriptsOptions): Promise<void> {
  await composeScripts(opts.scriptsTarget);
  const state = await installTokenmeterState(opts.devflowDir);
  const warning = state.ok ? state.value.warning : state.error;
  if (warning !== undefined) opts.warn(warning);

  await installRenderedCharter({
    scriptsDir: opts.scriptsTarget,
    plugins: opts.plugins,
    warn: opts.warn,
    mode: 'install',
  });
}

// ---------------------------------------------------------------------------
// File copy installer
// ---------------------------------------------------------------------------

export interface FileCopyOptions {
  plugins: PluginDefinition[];
  claudeDir: string;
  devflowDir: string;
  skillsMap: Map<string, string>;
  agentsMap: Map<string, string>;
  /**
   * The plugins whose skill closure {@link FileCopyOptions.skillsMap} was built
   * from — the removal and dormancy decisions are made against these.
   *
   * Differs from `plugins` on a PARTIAL install only: `--plugin=X` installs X's
   * assets while the effective selection is the prior manifest's plugins ∪ X, so
   * the skills a previously-installed plugin contributed must survive. Defaults
   * to `plugins`, which is exactly right for a full install — where the two are
   * the same list — and for every caller that has only one.
   */
  effectivePlugins?: PluginDefinition[];
  /** Rules to install from selected plugins. Defaults to empty map (no rules). */
  rulesMap?: Map<string, string>;
  isPartialInstall: boolean;
  /** Init supplies both versions and decides whether they match. An absent check does not widen the copy. */
  versionCheck?: Readonly<{
    installedVersion: string | null;
    runningVersion: string | null;
    matches: boolean;
  }>;
  spinner: Spinner;
  /**
   * The machine's SETTLED switches, one per axis — required,
   * with no default, because a caller that forgot them would install the wrong variant
   * without any error. Built once from the machine state by machineSwitches and passed
   * down whole. `devflow init` passes the value it has already settled from its flag,
   * prompt and seed, never a raw seed or a repository's narrowing, so the files and the
   * manifest it writes afterwards cannot disagree: the variant follows the machine switch
   * alone.
   *
   * D-LEARNING-VARIANT-INSTALL: an axis that is off installs the off variant of every
   * command and agent that carries an arm on it (the trees of consultedOffKeys first, then
   * the normal order) and leaves the skills that axis gates out (omitGatedSkills:
   * apply-decisions with curation off, test-driven-development with tdd off); all on
   * installs the normal files and every skill. A repository that narrows curation off
   * (`features.curation: false` in its project.json) does not reach this option: the on
   * variant's runtime gate covers the narrowed repository.
   *
   * With any axis off, the install needs a valid variant manifest and must take each
   * required variant file. The check runs before any write. All-on reads no manifest.
   *
   * Compliance also picks the references. Off overlays the `devflow:git` references from the one
   * compliance-off source root onto the compliance-off manifest, REFUSES the install, before
   * any file is written, when that root is absent (it never falls through to the
   * compliance-on references), keeps the files of COMPLIANCE_OFF_REMOVED_SKILL_FILES out of the
   * skill copy, and removes the ones an earlier install left after it.
   */
  switches: VariantSwitches;
  /**
   * Package root the commands, agents, the variant manifest and the generated references
   * are read from. Injectable so a test installs from a temp tree instead of the live
   * build state; omitted, it is the running package. An injected
   * {@link FileCopyOptions.agentSourceDirs} still wins for the agent lookup.
   */
  packageRoot?: string;
  /**
   * Agent source directories, most-preferred first — see agentSourceDirs(),
   * which owns the ordering convention and supplies the default. Injectable so
   * tests can prove the preference order against a temp tree instead of the
   * live build state.
   */
  agentSourceDirs?: AgentSourceDirs;
  /**
   * The tracker tool servers stamped onto the installed Track agent's `tools:` line as it is
   * written (D-TRACKER-SERVER-ALLOWLIST; the Setup agent is stamped by its own converge).
   * `devflow init` passes the manifest's setting; absent means the default list, the same
   * meaning an absent manifest field has.
   */
  trackerServers?: readonly string[];
  /**
   * Receives non-fatal install notices that have no other reporting channel — today the
   * reference overlay's skipped symlinks and mode-normalisation failures. Defaults to a
   * no-op so callers with no logger are unaffected; `devflow init` passes its own.
   */
  warn?: (msg: string) => void;
  /**
   * The workflow skill folders this install knows (D-WORKFLOW-FOLDER-INSTALL). Defaults to the
   * real registry, which is empty, so a default install is the install without a folder arm.
   * A test passes a fixture registry.
   */
  workflowFolders?: readonly WorkflowFolder[];
  /** Package root the folder trees are read from. Defaults to {@link FileCopyOptions.packageRoot}. */
  workflowFoldersRoot?: string;
  /**
   * The backup session of this run, required so a removal step cannot run without one. The entry
   * point makes one session before any change and passes the same one to the converge that follows
   * the install, so one run makes at most one backup folder.
   */
  backups: BackupSession;
}

/**
 * Install one agent that carries the tracker-server stamp: the shipped source with
 * `servers` appended to its `tools:` line, written in one step so no copy of it ever sits on
 * disk unstamped (D-TRACKER-SERVER-ALLOWLIST, src/targets/claude-code/tracker-servers.ts).
 *
 * A failed read, stamp or write leaves the prior copy in place and reports a warning.
 */
async function writeStampedAgent(
  srcFile: string,
  target: string,
  servers: readonly string[],
  links: LinkReport | undefined,
  warn: (msg: string) => void,
): Promise<void> {
  try {
    const source = installedPromptText(srcFile, await fs.readFile(srcFile, 'utf-8'));
    const stamped = stampAgentTools(source, trackerServerTools(servers));
    if (!stamped.ok) {
      warn(`tracker servers: ${path.basename(target)} could not be stamped (${stamped.error}); left as it is`);
      return;
    }
    await writeFileReplacingLink(target, stamped.value.content, links);
  } catch (err) {
    warn(`tracker servers: failed to install ${target} — ${String(err)}`);
  }
}

/**
 * First path in `candidates` that exists on disk, or undefined when none do.
 * Bounded by candidates.length. The fs.access rejection is the existence probe,
 * not a failure: callers decide what an exhausted candidate list means.
 */
async function firstExisting(candidates: readonly string[]): Promise<string | undefined> {
  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch { /* not here — try the next directory in preference order */ }
  }
  return undefined;
}

/** Where a skill's files come from this run, and what became of its shadow. */
export interface ResolvedSkillSource {
  /** The directory copied to the install target: the valid shadow, else the shipped source. */
  readonly dir: string;
  /** The shadow's state: `valid` was applied, `missing-skill-md` was reported and bypassed, `none` had no shadow. */
  readonly shadow: SkillShadowState;
}

/**
 * Resolve the directory a registry skill installs from: its valid shadow, else
 * the shipped source (an invalid shadow is reported and the source is
 * installed in its place).
 *
 * The ONE spelling of that decision: the install loop and
 * convergeVariantAxes both call it, so a skill the curation toggle installs
 * later is shadowed exactly as one the install installed.
 *
 * The shipped source is stat-checked FIRST, even under a valid shadow, so an
 * absent source is a packaging failure that throws (the hard-error policy for a
 * declared source) rather than being masked by a shadow. Callers that must not
 * throw catch it.
 *
 * @param packageRoot - Package root the shipped source is read from. Injectable so
 *   a caller working on a temp tree resolves the skill from the same root as its
 *   other sources; omitted, it is the running package.
 */
export async function resolveSkillSource(
  skillName: string,
  devflowDir: string,
  packageRoot?: string,
): Promise<ResolvedSkillSource> {
  const skillSource = path.join(skillsDir(packageRoot), skillName);
  let isDir = false;
  try {
    isDir = (await fs.stat(skillSource)).isDirectory();
  } catch { /* stat failed — source absent */ }
  if (!isDir) {
    throw new Error(
      `Skill source not found for declared skill "${skillName}": ${skillSource}. ` +
      `Ensure the skill directory exists in src/assets/skills/.`,
    );
  }

  const shadowDir = path.join(devflowDir, 'skills', skillName);
  const shadow = await validateSkillShadow(shadowDir);
  return { dir: shadow === 'valid' ? shadowDir : skillSource, shadow };
}

function skillCopyExclusions(skill: string, source: string, switches: VariantSwitches): ReadonlySet<string> | undefined {
  return switches.compliance ? undefined : complianceOffCopyExclusions(skill, source);
}

function requireRegularShadowFile(stat: Awaited<ReturnType<typeof fs.stat>>): void {
  if (!stat.isFile()) {
    throw Object.assign(new Error('Not a regular file'), { code: stat.isDirectory() ? 'EISDIR' : 'EINVAL' });
  }
}

/** Read the source bytes without keeping a copy of the file in memory. */
async function readShadowFile(source: string): Promise<void> {
  requireRegularShadowFile(await fs.stat(source));
  // A pipe substituted after stat must not block the open.
  const file = await fs.open(source, constants.O_RDONLY | (constants.O_NONBLOCK || 0));
  try {
    const stat = await file.stat();
    requireRegularShadowFile(stat);
    if (!Number.isSafeInteger(stat.size) || stat.size < 0) {
      throw Object.assign(new Error('File size is out of range'), { code: 'EFBIG' });
    }
    const buffer = Buffer.alloc(Math.min(stat.size || 1, 64 * 1024));
    for (let remaining = stat.size || 1; remaining > 0;) {
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, remaining), null);
      if (bytesRead === 0) break;
      remaining -= bytesRead;
    }
  } finally {
    await file.close();
  }
}

export type SkillShadowReadResult =
  | { readonly ok: true; readonly skillsRefused: boolean }
  | { readonly ok: false; readonly kind: 'inspection'; readonly path: string; readonly code: string }
  | { readonly ok: false; readonly kind: 'read'; readonly skill: string; readonly path: string; readonly code: string }
  | { readonly ok: false; readonly kind: 'install-target'; readonly skill: string; readonly path: string };

/** Full installs replace a skill link. A partial install only replaces it for a gated skill at converge. */
async function willCopyShadow(root: string, skill: string, partial: boolean): Promise<boolean> {
  if (VARIANT_AXES.some(axis => AXIS_GATED_SKILLS[axis].includes(skill))) return true;
  const target = path.join(root, skillFolderName(skill));
  if (!partial) return (await directoryState(target)) !== 'unusable';
  if (skill === SKILL_REFS_SKILL_NAME) return (await referencesHostState(target)).kind !== 'refused';
  return !(await isUnrealFolder(target));
}

type ShadowCheckOptions = Pick<FileCopyOptions,
  'claudeDir' | 'devflowDir' | 'skillsMap' | 'agentsMap' | 'rulesMap' | 'plugins' | 'effectivePlugins' |
  'versionCheck' | 'switches' | 'isPartialInstall' | 'backups'>;

/** The command names that the copy step installs for this plugin selection. */
function commandCopyNames(plugins: readonly PluginDefinition[], folderWorkflows = WORKFLOW_FOLDER_NAMES): ReadonlySet<string> {
  return new Set(plugins.flatMap(plugin => plugin.commands.map(cmd => cmd.replace(/^\//, '')))
    .filter(name => !folderWorkflows.has(name)));
}

async function replacesFlatFile(relative: string, options: ShadowCheckOptions): Promise<boolean> {
  const [area, folder, file, ...rest] = relative.split('/');
  if (folder !== 'devflow' || rest.length > 0 || file === undefined) return false;
  const name = mdEntryName(file);
  if (name === null) return false;
  const { claudeDir, switches } = options;
  const widerPlugins = options.isPartialInstall && options.versionCheck?.matches === false
    ? options.effectivePlugins : undefined;
  if (area === 'commands') return commandCopyNames(widerPlugins ?? options.plugins).has(name);
  if (area === 'rules') return options.rulesMap?.has(name) ?? false;
  if (area !== 'agents' || name === SETUP_AGENT_NAME) return false;
  if (!switches.curation && CURATION_GATED_AGENTS.some(agent => agent === name)) return false;
  const agents = widerPlugins === undefined ? options.agentsMap : buildAssetMaps([...widerPlugins]).agentsMap;
  return agents.has(name) && !(await skipsForUserOwnedType(name, claudeDir, path.join(claudeDir, area, folder), () => undefined));
}

/** The listed files that the install's full pre-clean or its registry sweeps remove. */
function isListedCleanupTarget(relative: string, { agentsMap, skillsMap, switches, isPartialInstall }: ShadowCheckOptions): boolean {
  const [area, folder, ...rest] = relative.split('/');
  if (area === 'skills') {
    const skill = skillNameOfFolder(folder ?? '');
    if (skill === null || FEATURE_OWNED_SKILLS.some(name => name === skill)) return false;
    if (isPartialInstall) return !getAllSkillNames().includes(skill);
    return skill !== SKILL_REFS_SKILL_NAME || !skillsMap.has(skill) ||
      !isUnderOverlayOwnedPath(rest.join('/'), overlayOwnedSkillPaths(installedReferenceManifest(switches)));
  }
  if (folder !== 'devflow') return false;
  const name = mdEntryName(rest.join('/'));
  if (area === 'rules') return !isPartialInstall;
  if (area === 'commands') return !isPartialInstall || (name !== null && !getAllCommandNames().includes(name));
  if (area !== 'agents') return false;
  if (isPartialInstall) return name !== null && !getAllAgentNames().includes(name);
  return name !== SETUP_AGENT_NAME && !(name === TRACK_AGENT_NAME && agentsMap.has(TRACK_AGENT_NAME));
}

/** Check the shadows init will use, after the backup session has listed them and before any write. */
export async function checkSkillShadowReads(options: ShadowCheckOptions): Promise<SkillShadowReadResult> {
  const { claudeDir, devflowDir, skillsMap, switches, isPartialInstall, backups } = options;
  const root = path.join(claudeDir, 'skills');
  // Neither the install nor the converge writes through a link at the shared skills folder.
  const inspected = await inspectDirectory(root);
  if (!inspected.ok) return { ok: false, kind: 'inspection', path: root, code: inspected.code };
  if (inspected.state === 'link' || inspected.state === 'unusable') return { ok: true, skillsRefused: true };

  const selected = omitGatedSkills(skillsMap, switches);
  const shadowed = new Set<string>();
  const copied = new Set<string>();
  const sources: Array<{ skill: string; file: string; relative: string }> = [];
  let realClaudeDir: string | undefined;
  for (const skill of selected.keys()) {
    const shadowDir = path.join(devflowDir, 'skills', skill);
    if ((await validateSkillShadow(shadowDir)) !== 'valid') continue;
    if (!(await willCopyShadow(root, skill, isPartialInstall))) continue;

    let current = claudeDir;
    try {
      realClaudeDir ??= await fs.realpath(claudeDir);
    } catch (error) {
      return { ok: false, kind: 'inspection', path: claudeDir, code: (error as NodeJS.ErrnoException).code ?? 'unknown error' };
    }
    const realRoot = realClaudeDir;
    shadowed.add(skill);
    try {
      await walkCopySource(shadowDir, skillCopyExclusions(skill, shadowDir, switches), {
        async enterDirectory(source) {
          current = source;
          return true;
        },
        async file(source, relative) {
          current = source;
          await readShadowFile(source);
          copied.add(['skills', skillFolderName(skill), ...relative.split(path.sep)].join('/'));
          const target = await fs.realpath(source);
          if (isContainedIn(realRoot, target)) {
            sources.push({ skill, file: source, relative: path.relative(realRoot, target).split(path.sep).join('/') });
          }
        },
      });
    } catch (error) {
      return { ok: false, kind: 'read', skill, path: current, code: (error as NodeJS.ErrnoException).code ?? 'unknown error' };
    }
  }

  const listed = new Set(backups.listedFiles());
  for (const { skill, file, relative } of sources) {
    const conflict = { ok: false, kind: 'install-target', skill, path: file } as const;
    if (copied.has(relative)) return conflict;
    if (!listed.has(relative)) continue;
    if (isListedCleanupTarget(relative, options) || await replacesFlatFile(relative, options)) return conflict;

    // A partial install leaves the listed files of unselected skills in place. Check the
    // selected package sources, not the package-wide list of possible destinations.
    const [area, folder, ...parts] = relative.split('/');
    if (area !== 'skills') continue;
    const targetSkill = skillNameOfFolder(folder ?? '');
    if (targetSkill === null || !selected.has(targetSkill) || shadowed.has(targetSkill)) continue;
    if (!(await willCopyShadow(root, targetSkill, isPartialInstall))) continue;
    const dir = path.join(skillsDir(), targetSkill);
    const source = path.join(dir, ...parts);
    if (skillCopyExclusions(targetSkill, dir, switches)?.has(source)) continue;
    const kind = await entryKindAt(source);
    if (kind === 'file' || kind === 'link') return conflict;
  }
  return { ok: true, skillsRefused: false };
}

/**
 * Registry skills that have a shadow directory under `~/.devflow/skills/`.
 *
 * One readdir of the SHADOW tree, intersected with the registry. Deliberately
 * not a readdir of the installed skills directory: that tree is the thing being
 * converged, and reading it to decide what to remove is how a directory a user
 * put there by hand becomes a deselection.
 *
 * Whether a shadow is VALID is a separate question, answered per skill by
 * validateSkillShadow at install time. This only answers "did the user write
 * one?", which is what dormancy reporting turns on.
 */
async function listShadowedSkills(devflowDir: string, folderWorkflows: ReadonlySet<string>): Promise<string[]> {
  const registry = new Set(getAllSkillNames(folderWorkflows));
  let entries: string[];
  try {
    entries = await fs.readdir(path.join(devflowDir, 'skills'));
  } catch { return []; }
  return entries.filter(name => registry.has(name));
}

/**
 * Records the result of a single orphan-sweep run into the install report.
 * Shared by every sweep-recording call site so each stays a one-liner and
 * the kind tag is always populated. (F14)
 */
function recordSweep(
  report: InstallReport,
  kind: SweptOrphan['kind'],
  sweep: SweepResult,
): void {
  report.sweptOrphans.push(...sweep.removed.map(name => ({ kind, name })));
  report.sweepFailures.push(...sweep.failed.map(f => ({ kind, name: f.name, error: f.error })));
}

/**
 * Remove the named `devflow:`-prefixed skill directories from `skillsDir` and
 * report which of them were actually there to remove.
 *
 * `names` is registry arithmetic (the skills no selected plugin owns), so most of
 * it is routinely absent from disk. Only the deleter can say what it deleted: an
 * absent folder is "nothing to remove", neither a removal nor a failure. Reporting
 * the plan instead would tell the user about deletions that never happened.
 *
 * A folder goes by the entries the backup session listed, then a plain `rmdir`. The
 * pre-pass has moved every file devflow did not ship, so a folder that still holds
 * an entry (a move that failed) stays whole and is not reported as removed. A link
 * at the folder is unlinked and its target is left as it is; a path that is not a
 * folder is a failure and stays.
 *
 * Per-item failure isolation, never throws: a failure is recorded in `failed`
 * and the remaining names are still attempted.
 */
async function removeDeselectedSkills(
  skillsDir: string,
  names: Iterable<string>,
  backups: BackupSession,
): Promise<{ removed: string[]; failed: Array<{ name: string; error: unknown }> }> {
  const removed: string[] = [];
  const failed: Array<{ name: string; error: unknown }> = [];
  for (const name of names) {
    const folder = path.join(skillsDir, skillFolderName(name));
    const state = await directoryState(folder);
    switch (state) {
      case 'absent':
        break;
      case 'link':
        if ((await unlinkLinkAt(folder)) === 'unlinked') removed.push(name);
        else failed.push({ name, error: new Error('a link that could not be removed') });
        break;
      case 'unusable':
        failed.push({ name, error: new Error('not a folder, so nothing was removed') });
        break;
      case 'real': {
        const result = await backups.removeListed(folder);
        if (result.folderRemoved) removed.push(name);
        break;
      }
      default: {
        const unreachable: never = state;
        void unreachable;
      }
    }
  }
  return { removed, failed };
}

/** The kind of the entry at `entryPath`, read with `lstat` so a link is a link; null when it cannot be read. */
async function entryKindAt(entryPath: string): Promise<EntryKind | null> {
  try {
    const stat = await fs.lstat(entryPath);
    if (stat.isSymbolicLink()) return 'link';
    if (stat.isDirectory()) return 'directory';
    return stat.isFile() ? 'file' : 'special';
  } catch {
    return null;
  }
}

/**
 * The `mayRemove` check of a flat registry-diff sweep. It admits a file or link that the backup
 * session classifies as devflow's own (a retired or superseded file, a leftover of an interrupted
 * write) and nothing else. An unknown entry was moved by the pre-pass or stays where it is, and a
 * folder is never admitted: the sweep removes what this check admits with `unlink`, so an entry
 * that turns into a folder after the check is not removed. An entry the session kept, or one in a
 * folder it kept (over the entry cap, or one it could not scan), is not admitted either: the run
 * said it would leave that folder whole.
 */
function removesOnlyDevflowFiles(backups: BackupSession): (entryPath: string) => Promise<boolean> {
  return async (entryPath) => {
    if (backups.isKept(entryPath)) return false;
    const kind = await entryKindAt(entryPath);
    if (kind === null || kind === 'directory') return false;
    return backups.classifyAt(entryPath, kind) !== 'unknown';
  };
}

/**
 * The delegate the reference prune acts through: it decides, per entry the manifest does not name,
 * between keeping a file of the user's and removing one of devflow's own.
 *
 * An unknown entry moves whole to the backup folder, with one rename. An entry the session
 * classifies as devflow's own (a retired or superseded reference, a leftover of an interrupted
 * write) is removed: a file or link by `unlink`, a folder by the files the session lists and a plain
 * `rmdir`, after its unknown entries moved. A folder is never removed recursively. A failed move is
 * in the session's record and the entry stays; a failed unlink reaches the sweep as a failure.
 *
 * An entry the session kept stays as it is, with no second attempt: a move that failed earlier in
 * the run, or a folder over the entry cap or one the scan could not read, and everything in it.
 */
export function referenceSweepDelegate(backups: BackupSession): ReferenceSweepDelegate {
  return {
    async dispose(entry, isDirectory) {
      if (backups.isKept(entry)) return { outcome: 'kept' };
      const kind: EntryKind = isDirectory ? 'directory' : (await entryKindAt(entry)) ?? 'file';
      if (backups.classifyAt(entry, kind) === 'unknown') {
        const moved = await backups.moveWhole(entry);
        return { outcome: moved.status === 'moved' ? 'moved' : 'kept' };
      }
      if (kind === 'directory') {
        await backups.prepass([entry]);
        const removal = await backups.removeListed(entry);
        return { outcome: removal.folderRemoved ? 'removed' : 'kept' };
      }
      try {
        await fs.unlink(entry);
        return { outcome: 'removed' };
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { outcome: 'kept' };
        return { outcome: 'failed', error: err };
      }
    },
  };
}

/**
 * Whether the run may move and remove below `root`: it is a real folder. An absent root has nothing
 * to scan. A link at a root the pre-clean replaces (`replaceLink`) is unlinked and reported, as the
 * pre-clean always did, and its target is not walked. A link that stays, or a path that is not a
 * folder, is a refused root: no move and no removal below it, and `refuseUnrealFolder` names it
 * later in the run.
 */
async function mayChangeBelow(root: string, report: Pick<LinkReport, 'replacedLinks'>, replaceLink: boolean): Promise<boolean> {
  const state = await directoryState(root);
  if (state === 'real') return true;
  if (state === 'link' && replaceLink && (await unlinkLinkAt(root)) === 'unlinked') report.replacedLinks.push(root);
  return false;
}

/** Whether `relative` (a path below a skill folder) is an overlay-owned path or lies below one. */
function isUnderOverlayOwnedPath(relative: string, owned: ReadonlySet<string>): boolean {
  for (const ownedPath of owned) {
    if (relative === ownedPath || relative.startsWith(`${ownedPath}/`)) return true;
  }
  return false;
}

/**
 * Whether the top-level entry that `relative` starts with is a `devflow:*` skill folder outside the
 * registry: the folders the skill registry-diff sweep would remove.
 */
function isUnregisteredSkillFolder(relative: string, registry: ReadonlySet<string>): boolean {
  const top = relative.split('/', 1)[0];
  const skill = skillNameOfFolder(top);
  return skill !== null && !registry.has(skill);
}

/**
 * Unlink a link that stands at an overlay-owned path or above one, inside the references skill
 * `skillDir`. The overlay writes and prunes through those paths, so a link left there would hand it
 * another folder. Each unlinked link is returned for {@link reportLinksOnceWritten}, since it is
 * replaced only once the overlay has written a real entry. Bounded by the owned set.
 */
async function unlinkOverlayOwnedLinks(skillDir: string, owned: ReadonlySet<string>): Promise<string[]> {
  const paths = new Set<string>();
  for (const rel of owned) {
    const segments = rel.split('/');
    for (let depth = 1; depth <= segments.length; depth++) paths.add(segments.slice(0, depth).join('/'));
  }
  const unlinked: string[] = [];
  for (const rel of [...paths].sort((a, b) => a.split('/').length - b.split('/').length || (a < b ? -1 : 1))) {
    const entry = path.join(skillDir, ...rel.split('/'));
    if ((await unlinkLinkAt(entry)) === 'unlinked') unlinked.push(entry);
  }
  return unlinked;
}

/** Put the model lines of the earlier file into the new one. A mismatch stays on the shipped model. */
async function carryAppliedModel(agentTarget: string, applied: string, links: LinkReport | undefined): Promise<void> {
  const shipped = await fs.readFile(agentTarget, 'utf-8');
  const carried = carryAgentOverrides(shipped, applied);
  if (carried !== shipped) await writeFileReplacingLink(agentTarget, carried, links);
}

/** What {@link installCommandsAndAgents} needs. */
export interface CommandsAndAgentsOptions {
  /** The plugins whose commands and agents are written. */
  plugins: PluginDefinition[];
  /** Agent name to owning plugin for `plugins` (buildAssetMaps), so a shared agent is copied once. */
  agentsMap: Map<string, string>;
  claudeDir: string;
  /** The machine's settled switches. The copy must take each required variant; see {@link FileCopyOptions.switches}. */
  switches: VariantSwitches;
  /** Package root to read from; see {@link FileCopyOptions.packageRoot}. */
  packageRoot?: string;
  /** The tracker tool servers stamped onto the Track agent's `tools:` line (D-TRACKER-SERVER-ALLOWLIST). */
  trackerServers: readonly string[];
  /** Agent source directories, most-preferred first; see {@link FileCopyOptions.agentSourceDirs}. */
  agentSourceDirs?: AgentSourceDirs;
  /** Agent files that held their saved external model before this install (readAppliedExternalAgents). The copy keeps that model. */
  appliedAgents?: ReadonlyMap<string, string>;
  /**
   * Folders the caller proved are a link or not a folder (`refuseUnrealFolder`). Nothing is written
   * into a skipped folder. Omitted, both folders are written.
   */
  skip?: { readonly commands?: boolean; readonly agents?: boolean };
  /**
   * Where the copy records a file link it replaced or could not remove at a command or agent file.
   * Such a link is never written through, whether or not this is given.
   */
  links?: LinkReport;
  /**
   * The target-layer set: workflows that ship as skill folders and have no command file, so the
   * copy skips them. Defaults to the real set, which is empty.
   */
  folderWorkflows?: ReadonlySet<string>;
  warn: (msg: string) => void;
}

/** The most variant files a refusal names; the count says how many more there are. */
const MAX_REPORTED_MISSING_VARIANTS = 5;

/** The names a refusal lists: at most {@link MAX_REPORTED_MISSING_VARIANTS}, then a count of the rest. */
function namedVariantFiles(items: readonly string[]): string {
  const named = items.slice(0, MAX_REPORTED_MISSING_VARIANTS).join(', ');
  const more = items.length > MAX_REPORTED_MISSING_VARIANTS ? ` and ${items.length - MAX_REPORTED_MISSING_VARIANTS} more` : '';
  return `${named}${more}`;
}

/**
 * The source lists the copy reads, most-preferred first. The check in
 * {@link requireVariantFiles} and the copy in {@link installCommandsAndAgents}
 * both take their lists from here, so the check looks at the files the copy takes.
 * An injected agent list wins as given.
 */
function copySourceDirs(opts: {
  switches: VariantSwitches;
  packageRoot: string;
  agentSourceDirs?: AgentSourceDirs;
}): { commands: CommandSourceDirs; agents: AgentSourceDirs } {
  const { switches, packageRoot } = opts;
  return {
    commands: commandSourceDirs(switches, packageRoot),
    agents: opts.agentSourceDirs ?? agentSourceDirs(packageRoot, switches),
  };
}

/**
 * D-EXACT-VARIANT-INSTALL: check each required variant against the copy's source order.
 * If any axis is off, the build manifest tells the check which hosts have off variants.
 * Refuse if the manifest is unavailable or invalid, or the copy would not take an exact file.
 * Like {@link requireGeneratedTree}, this check runs before any write and names the build step.
 */
async function requireVariantFiles(opts: {
  switches: VariantSwitches;
  packageRoot: string;
  agentSourceDirs?: AgentSourceDirs;
}): Promise<void> {
  const { switches, packageRoot } = opts;
  if (sameSwitches(switches, ALL_SWITCHES_ON)) return;

  const manifestFile = path.join(packageRoot, ...VARIANT_MANIFEST_REL_PATH.split('/'));
  const remedy =
    `Run \`npm run build:mds\` to regenerate ${VARIANT_MANIFEST_REL_PATH} and the variant trees before install ` +
    `(\`npm run build:cli\` alone does not produce them).`;

  let text: string;
  try {
    text = await fs.readFile(manifestFile, 'utf-8');
  } catch (err) {
    const reason = (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'does not exist' : `cannot be read (${String(err)})`;
    throw new Error(
      `Variant manifest ${reason}: ${manifestFile}. ` +
      `The installer needs it to select the required variants, so no file was written. ${remedy}`,
    );
  }

  const parsed = parseVariantManifest(text);
  if (!parsed.ok) {
    throw new Error(
      `Variant manifest is not valid: ${manifestFile} (${describeVariantManifestParseError(parsed.error)}). ` +
      `No file was written. ${remedy}`,
    );
  }

  const sourceDirs = copySourceDirs({ switches, packageRoot, agentSourceDirs: opts.agentSourceDirs });
  const machine = VARIANT_AXES.map(axis => `${axis} ${switches[axis] ? 'on' : 'off'}`).join(', ');
  const missing: string[] = [];
  const shadowed: string[] = [];
  for (const host of parsed.value) {
    const [rel] = requiredVariantFiles(switches, [host]);
    if (rel === undefined) continue;

    const required = path.join(packageRoot, ...rel.split('/'));
    let present = false;
    try {
      present = (await fs.stat(required)).isFile();
    } catch { /* absent — reported below */ }
    if (!present) {
      missing.push(rel);
      continue;
    }

    const dirs = host.kind === 'commands' ? sourceDirs.commands : sourceDirs.agents;
    const taken = await firstExisting(dirs.map(dir => path.join(dir, mdFileName(host.name))));
    if (taken === undefined) {
      missing.push(`${rel} (no file in the copy source list)`);
    } else if (path.resolve(taken) !== path.resolve(required)) {
      shadowed.push(`${rel} (the copy would take ${path.relative(packageRoot, taken).split(path.sep).join('/')})`);
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `Variant file not found for ${missing.length} prompt(s) on a machine with ` +
      `${machine}: ${namedVariantFiles(missing)}. ` +
      `Another variant of the same prompt would carry the wrong text, so no file was written. ${remedy}`,
    );
  }
  if (shadowed.length > 0) {
    throw new Error(
      `Another file comes first for ${shadowed.length} prompt(s) on a machine with ` +
      `${machine}: ${namedVariantFiles(shadowed)}. ` +
      `The install would carry the wrong text, so no file was written. ${remedy}`,
    );
  }
}

/**
 * Write the commands and the agents of `plugins` into `claudeDir`, and nothing else:
 * no sweep, no stamp, no skills. The one copy path shared by `installViaFileCopy` and
 * the selective uninstall, which rewrites the files of the plugins that stay installed
 * after it removed a retired agent.
 *
 * Commands come from dist/commands/{name}.md, or — with an axis off — the off variant of
 * the host when it has one, such as dist/curation-off/commands/{name}.md
 * (D-LEARNING-VARIANT-INSTALL; commandSourceDirs owns the order). A declared command
 * with no compiled source file is a hard error, not a skip. The copy checks that it will
 * take the exact file for each prompt with an arm on an off axis. If not, it refuses before
 * any write ({@link requireVariantFiles}).
 *
 * Agents resolve dist-first with a src fallback: dist/agents/{name}.md (compiled from an
 * .mds generator host) wins over src/assets/agents/{name}.md. A declared agent absent from
 * BOTH is a build/packaging failure and throws rather than silently skipping (matches the
 * command pattern); the message names the build step as well as the tree.
 *
 * D-TRACKER-AGENT-OWNER: only `convergeTrackerArtifacts` writes the Setup agent
 * (plan A3). It runs after the install in init and
 * reports whether this run wrote it. Copying it here too would make every install do the
 * work twice, and a fresh install would never report `installed` because converge would
 * find this loop's byte-identical copy already in place. The name is skipped from the COPY
 * set only. It stays declared in `devflow-core-skills.agents`, so the agent sweep — which
 * keys on the full registry via getAllAgentNames() — still treats a converged setup.md as
 * known and leaves it alone.
 */
export async function installCommandsAndAgents(opts: CommandsAndAgentsOptions): Promise<void> {
  const { plugins, agentsMap, claudeDir, switches, trackerServers, warn } = opts;
  const skip = opts.skip ?? {};
  const packageRoot = opts.packageRoot ?? getPackageRoot();

  // Before the first write. installViaFileCopy checks earlier still, ahead of its pre-clean;
  // this call covers the caller that reaches the copy alone (the selective uninstall).
  await requireVariantFiles({ switches, packageRoot, agentSourceDirs: opts.agentSourceDirs });

  const { commands: commandDirs, agents: agentDirs } = copySourceDirs({
    switches,
    packageRoot,
    agentSourceDirs: opts.agentSourceDirs,
  });
  const commandsTarget = path.join(claudeDir, 'commands', 'devflow');
  const folderWorkflows = opts.folderWorkflows ?? WORKFLOW_FOLDER_NAMES;
  const commandsSourceNames = commandCopyNames(plugins, folderWorkflows);
  if (commandsSourceNames.size > 0 && skip.commands !== true) {
    await fs.mkdir(commandsTarget, { recursive: true });
    for (const name of commandsSourceNames) {
      const srcFile = await firstExisting(commandDirs.map(dir => path.join(dir, mdFileName(name))));
      if (srcFile === undefined) {
        // The error names the curation-ON path: that file exists for every declared
        // command, while a curation-off file exists only for a host with an arm.
        throw new Error(
          `Command source not found for declared command "${name}": ${path.join(commandSourceDirs(ALL_SWITCHES_ON, packageRoot)[0], mdFileName(name))}. ` +
          `Ensure build:mds ran successfully before install.`,
        );
      }
      const commandTarget = path.join(commandsTarget, mdFileName(name));
      if (await clearLinkForWrite(commandTarget, opts.links)) await copyPromptFile(srcFile, commandTarget);
    }
  }

  const agentsTarget = path.join(claudeDir, 'agents', 'devflow');
  const allAgentNames = new Set<string>();
  for (const plugin of plugins) {
    for (const agent of plugin.agents) {
      if (agent === SETUP_AGENT_NAME) continue;
      if (!switches.curation && CURATION_GATED_AGENTS.some(name => name === agent)) continue;
      if (!allAgentNames.has(agent) && agentsMap.get(agent) === plugin.name) {
        allAgentNames.add(agent);
      }
    }
  }
  if (allAgentNames.size > 0 && skip.agents !== true) {
    await fs.mkdir(agentsTarget, { recursive: true });
    for (const agentName of allAgentNames) {
      if (await skipsForUserOwnedType(agentName, claudeDir, agentsTarget, warn)) continue;
      const candidates = agentDirs.map(dir => path.join(dir, mdFileName(agentName)));
      const srcFile = await firstExisting(candidates);
      if (srcFile === undefined) {
        throw new Error(
          `Agent source not found for declared agent "${agentName}": ${path.join(opts.agentSourceDirs?.[0] ?? agentSourceDirs(packageRoot)[0], mdFileName(agentName))}. ` +
          `Run \`npm run build:mds\` if it is compiled from an .mds generator host, otherwise ` +
          `ensure the agent file exists in src/assets/agents/ (searched: ${candidates.join(', ')}).`,
        );
      }
      const agentTarget = path.join(agentsTarget, mdFileName(agentName));
      if (isTrackerStampedAgent(agentName)) {
        await writeStampedAgent(srcFile, agentTarget, trackerServers, opts.links, warn);
      } else if (await clearLinkForWrite(agentTarget, opts.links)) {
        await copyPromptFile(srcFile, agentTarget);
      }
      const applied = opts.appliedAgents?.get(agentName);
      if (applied !== undefined) await carryAppliedModel(agentTarget, applied, opts.links);
    }
  }
}

/**
 * Install plugins via manual file copy.
 * Handles cleanup of old monolithic structure, deduplication of shared assets,
 * and script installation with executable permissions.
 *
 * Returns an InstallReport describing which shadows were applied and which were skipped.
 */
export async function installViaFileCopy(options: FileCopyOptions): Promise<InstallReport> {
  const {
    plugins,
    claudeDir,
    devflowDir,
    skillsMap,
    agentsMap,
    rulesMap = new Map<string, string>(),
    isPartialInstall,
    spinner,
    switches,
    trackerServers = TRACKER_MCP_SERVERS_DEFAULT,
    warn = () => { /* no-op: callers without a logger still get the full InstallReport */ },
    backups,
  } = options;
  const packageRoot = options.packageRoot ?? getPackageRoot();

  // D-WORKFLOW-FOLDER-INSTALL: the workflows that ship as skill folders. The default registry is
  // empty, and with it every folder step below is a no-op over an empty set.
  const folderRegistry = options.workflowFolders ?? WORKFLOW_FOLDERS;
  const folderWorkflows = workflowFolderNames(folderRegistry);
  const folderFiles = new Map<string, readonly WorkflowFolderFile[]>();
  /** The files of one registered folder, read once. A failed read is a reason and never a throw. */
  const readFolder = async (folder: WorkflowFolder): Promise<WorkflowFolderRead> => {
    const cached = folderFiles.get(folder.name);
    if (cached !== undefined) return { ok: true, files: cached };
    const read = await readWorkflowFolder(folder, switches, options.workflowFoldersRoot ?? packageRoot);
    if (read.ok) folderFiles.set(folder.name, read.files);
    return read;
  };
  const readFolders = async (names: ReadonlySet<string>): Promise<void> => {
    for (const folder of folderRegistry) {
      if (!names.has(folder.name)) continue;
      const read = await readFolder(folder);
      if (!read.ok) throw new Error(read.reason);
    }
  };

  // Check variants before the pre-clean so a refusal leaves the installed tree unchanged.
  await requireVariantFiles({ switches, packageRoot, agentSourceDirs: options.agentSourceDirs });
  // The folders this run installs are read from the exact-key tree before the pre-clean for the
  // same reason, so a build that lacks one refuses the install and leaves the installed tree alone.
  await readFolders(selectedWorkflowFolders(plugins, folderWorkflows));

  // The references the machine's compliance switch installs: the manifest, and the ONE source
  // root they are overlaid from. With compliance off the root is the compliance-off tree, and its
  // absence refuses the install here, before the pre-clean, so a refused install leaves the
  // installed tree as it found it and never falls through to the compliance-on references (AC-50).
  const refsManifest = installedReferenceManifest({ compliance: switches.compliance });
  const refsSourceRoot = skillRefsSourceDir(switches.compliance, packageRoot);
  if (omitGatedSkills(skillsMap, switches).has(SKILL_REFS_SKILL_NAME)) {
    await requireGeneratedTree(refsSourceRoot, refsManifest);
  }

  const report: InstallReport = {
    shadowedSkills: [],
    shadowedRules: [],
    skippedShadows: [],
    sweptOrphans: [],
    sweepFailures: [],
    overlaidRefs: [],
    unchangedRefs: [],
    overlayFailures: [],
    replacedLinks: [],
    refusedFolders: [],
    removedSkills: [],
    dormantShadows: [],
    backups: backups.snapshot(),
  };

  // The skill decision, made in full before anything is touched — which skills
  // this selection installs, which it removes, and which shadows it leaves inert.
  // Pure and registry-driven: the removal set is `skillsOf(all) \ skillsOf(selected)
  // \ FEATURE_OWNED`, never a readdir of the installed skills directory, so an
  // unrelated `devflow:` directory a user put there by hand is not swept as a
  // deselection.
  //
  // Computed BEFORE shadows are resolved: a shadow is applied only to a skill the
  // selection installs, so the install set is the question that has to be settled
  // first. Resolving shadows first would mean probing shadow directories for
  // skills this run is about to remove.
  const skillPlan = resolveSkillInstallPlan({
    effectivePlugins: options.effectivePlugins ?? plugins,
    isPartialInstall,
    shadowedSkills: await listShadowedSkills(devflowDir, folderWorkflows),
    folderWorkflows,
  });
  report.dormantShadows = [...skillPlan.dormantShadows];
  // D-WORKFLOW-SHADOW-REFUSAL, install half: a folder installs from the build and has no source to
  // overlay, so a shadow of its name is ignored and kept. The warning says so; it is not dormant.
  for (const name of skillPlan.ignoredFolderShadows) {
    warn(`The shadow of skill "${name}" is ignored: it ships as a skill folder from the build, which a shadow cannot replace. The shadow was kept.`);
  }

  // Links the pre-clean removed at a path that a later step of this install writes. Each is reported
  // as replaced only once a real file or folder stands there (reportLinksOnceWritten).
  const awaitingWrite: string[] = [];

  const skillsRoot = path.join(claudeDir, 'skills');
  const commandsTarget = path.join(claudeDir, 'commands', 'devflow');
  const agentsTarget = path.join(claudeDir, 'agents', 'devflow');
  const rulesTarget = path.join(claudeDir, 'rules', 'devflow');
  // Read before the pre-clean removes the files. An install must not put a saved external model back on the shipped one.
  const appliedAgents = await readAppliedExternalAgents(agentsTarget, devflowDir);
  const skillFolder = (name: string): string => path.join(skillsRoot, skillFolderName(name));
  const registrySkills = new Set([...getAllSkillNames(folderWorkflows), ...FEATURE_OWNED_SKILLS]);
  const overlayOwned = overlayOwnedSkillPaths(refsManifest);
  const keptAgents = new Set([mdFileName(SETUP_AGENT_NAME)]);
  if (agentsMap.has(TRACK_AGENT_NAME)) keptAgents.add(mdFileName(TRACK_AGENT_NAME));

  // Every root this run would change is checked first, with the same link checks the install uses
  // for its writes, and before the first move or removal. A refused root (a link that stays, or a
  // path that is not a folder) and everything below it get no move and no removal; the other roots
  // go on. A full install replaces a link at a root, as its pre-clean always did, and does not walk
  // the folder the link points to.
  const wipedFolders: string[] = [];
  const prepassTargets: PrepassTarget[] = [];
  const skillsRootState = await directoryState(skillsRoot);
  const mayChangeSkills = skillsRootState === 'real';
  // A skills root that is a link or not a folder is refused once, for every step below it: the
  // pre-pass, the sweeps, the skill copies and the overlay, the exact-name removals and the
  // replacement of a link at a workflow folder. Each of them would move, remove or write inside the
  // folder the link points to. The refusal is named in `refusedFolders`, and the install summary says
  // that nothing was written there. An absent root is fine: the skill copies create it.
  const skillsRefused = skillsRootState === 'link' || skillsRootState === 'unusable';
  if (skillsRefused) report.refusedFolders.push(skillsRoot);

  if (!isPartialInstall) {
    // Commands and agents are plugin-scoped — only wipe on full install.
    // On partial installs the registry-diff sweeps below handle stale entries
    // without discarding assets from plugins not included in this run.
    for (const dir of [commandsTarget, rulesTarget]) {
      if (!(await mayChangeBelow(dir, report, true))) continue;
      prepassTargets.push({ folder: dir });
      wipedFolders.push(dir);
    }

    // D-TRACKER-AGENT-OWNER, pre-clean half — the same split the reference tree
    // needed (D-OVERLAY-OWNERSHIP), for the same reason. The agent directory is
    // emptied AROUND the one file `convergeTrackerArtifacts` owns: taking it
    // would leave converge with nothing to byte-compare against, so a
    // steady-state re-init would re-copy the agent and announce
    // `Setup agent installed` on every run. The scan leaves that file out, and
    // the file is still converged on this run — drift in it is restored, so
    // preserving it strands nothing.
    //
    // A link at that file is left standing: the converge replaces it with a real file and reports it
    // once it has written, so the install does not claim a replacement the converge may not make.
    if (await mayChangeBelow(agentsTarget, report, true)) {
      prepassTargets.push({ folder: agentsTarget, include: relative => !keptAgents.has(relative) });
      wipedFolders.push(agentsTarget);
    }

    // The skill folders this run reinstalls, and the ones it removes. The references skill is
    // scanned around the paths the overlay owns (D-OVERLAY-OWNERSHIP): the overlay converges them
    // and moves what the user put in them, so the scan leaves them out.
    if (mayChangeSkills) {
      for (const skill of skillsMap.keys()) {
        const target = skillFolder(skill);
        if (!(await mayChangeBelow(target, report, true))) continue;
        if (skill === SKILL_REFS_SKILL_NAME) {
          awaitingWrite.push(...await unlinkOverlayOwnedLinks(target, overlayOwned));
          prepassTargets.push({ folder: target, include: relative => !isUnderOverlayOwnedPath(relative, overlayOwned) });
        } else {
          prepassTargets.push({ folder: target });
        }
        wipedFolders.push(target);
      }
      for (const name of [...skillPlan.remove, ...skillPlan.removeFolders]) {
        const target = skillFolder(name);
        if ((await directoryState(target)) === 'real') prepassTargets.push({ folder: target });
      }
    }
  } else {
    // Only what the registry-diff sweeps below would remove: the unknown .md files of the commands
    // and agents folders. Files of other kinds stay, as they always did on a partial install.
    for (const dir of [commandsTarget, agentsTarget]) {
      if (await mayChangeBelow(dir, report, false)) {
        prepassTargets.push({ folder: dir, include: relative => mdEntryName(relative) !== null });
      }
    }
  }
  // The devflow:* folders outside the registry, on every shape: a retired folder goes by its listed
  // files and anything else moves whole.
  if (mayChangeSkills) {
    prepassTargets.push({ folder: skillsRoot, include: relative => isUnregisteredSkillFolder(relative, registrySkills) });
  }

  const prepass = await backups.prepass(prepassTargets);
  const movedFromAgents = prepass.moved.some(unit => isContainedIn(agentsTarget, unit.original));

  // Clean old Devflow files before installing: each folder loses the entries the pre-pass listed as
  // devflow's own, then a plain rmdir. A folder that still holds a file the pre-pass could not move stays.
  spinner.message('Cleaning old files...');
  for (const folder of wipedFolders) await backups.removeListed(folder);

  // The commands, agents and rules folders, each proved a real folder (or absent) before any write
  // below. A full install's pre-clean replaced a link at each of them. A partial install has no
  // pre-clean, and a link the pre-clean could not remove is still standing, so every write below
  // would go through it into another directory: the sweeps, the copies and the restamp. A refused
  // folder is skipped by all of them and reported in `refusedFolders`. The rules folder is written
  // only when the selection has a rule, so only then is it proved.
  const commandsRefused = await refuseUnrealFolder(report, commandsTarget);
  const agentsRefused = await refuseUnrealFolder(report, agentsTarget);
  if (isPartialInstall && !agentsRefused && !agentsMap.has('git')) {
    await stripGitTrackerStamp(agentsTarget, report, warn);
  }
  const rulesRefused = rulesMap.size > 0 && await refuseUnrealFolder(report, rulesTarget);

  // Sweep stale devflow:* skill dirs — ungated: runs on every install shape,
  // including partial installs, so renamed/deleted skills are pruned promptly.
  // knownNames spans ALL plugins (getAllSkillNames) so skills from uninstalled
  // plugins survive a partial run. Bare (pre-namespace) dirs are intentionally
  // untouched — they are handled by the frozen LEGACY_SKILLS_* lists in legacy.ts
  // (those lists are deletion manifests for pre-namespace paths and
  // must not be modified). Shadow dirs (~/.devflow/skills/) are keyed by bare
  // registry name and are unaffected by this sweep.
  // knownNames unions FEATURE_OWNED_SKILLS so feature-owned skills (e.g. devflow:compliance)
  // are never swept here. Their lifecycle is managed by convergeComplianceArtifacts, which
  // runs after installViaFileCopy in init.ts. Before I09 the compliance skill was swept and
  // then re-materialized by converge, creating a false-orphan report on every install.
  //
  // The pre-pass has already moved every devflow:* folder outside the registry that holds a file of
  // the user's, so this sweep removes nothing itself: a retired folder goes by the files the session
  // listed, and a folder the pre-pass could not move stays where it is.
  if (mayChangeSkills) {
    recordSweep(report, 'skill', await sweepOrphanedAssets(
      skillsRoot,
      registrySkills,
      (entry) => skillNameOfFolder(entry),
      async (entryPath) => {
        await backups.removeListed(entryPath);
        return false;
      },
    ));
  }

  // The prefixed install targets were pre-cleaned above, before re-copying, so stale content never
  // bleeds into a fresh install. Bare pre-namespace dirs at ~/.claude/skills/{name} are owned
  // solely by the frozen LEGACY_SKILL_NAMES pass in init.ts (runs immediately after this call). A
  // bare dir whose name matches a current registry skill is by construction foreign to Devflow and
  // must not be touched here.
  //
  // The pre-clean is SCOPED to what this run reinstalls and the orphan sweep
  // above is UNSCOPED (the full registry). The opposite scoping is deliberate,
  // not an inconsistency waiting to be simplified away:
  //   - the sweep removes names the registry no longer has at all, which is true
  //     regardless of selection, so a partial install must still prune them;
  //   - the pre-clean empties a directory this run is about to rewrite, so
  //     widening it past the install set would delete a selected plugin's skill
  //     and never put it back.
  // Gated on a full install for the same reason: `--plugin=X` rewrites X's
  // skills only, and a pre-clean over the whole registry would wipe every other
  // plugin's skills on an add-one run.
  //
  // ONE skill is pre-cleaned around a hole rather than emptied: the skill hosting the
  // generated references, whose overlay-owned subtree belongs to
  // {@link overlayGeneratedReferences} and to nothing else (D-OVERLAY-OWNERSHIP). The
  // two mechanisms are not alternatives — the overlay is a CONVERGER and the pre-clean
  // is not, so handing it the subtree loses what the converger is for:
  //   - the overlay compares each unit against what is installed and skips the ones
  //     already correct ({@link stagedUnitIsAlreadyInstalled}). A pre-clean that deletes
  //     the installed copy first leaves it nothing to compare against, so every unit is
  //     force-promoted and a re-init that changed nothing still reports the whole
  //     manifest as written (QA S2);
  //   - the overlay PRUNES every wholly-generated subtree (`tracker/`, `pr/`) down to the
  //     manifest and swaps each unit atomically, so drift and orphans under those subtrees
  //     are converged away without the pre-clean reaching them at all.
  // Everything else in the directory is still emptied, so a stale hand-authored skill
  // file — including a reference at the references ROOT, which the overlay may replace
  // but never delete (D-OVERLAY-FLAT-UNIT) — does not survive a full install.
  //
  // A target that is a link is unlinked and reported in `replacedLinks`, never emptied
  // through: the folder it points to is not Devflow's, and the install below writes a real
  // folder in its place.
  if (!isPartialInstall && !skillsRefused) {
    // A folder is replaced whole by its install, so the pre-clean only unlinks a link at it, as it does
    // for a skill. A link it cannot remove is refused by the install below.
    for (const name of selectedWorkflowFolders(plugins, folderWorkflows)) {
      const target = skillFolder(name);
      if ((await unlinkLinkAt(target)) === 'unlinked') report.replacedLinks.push(target);
    }
  }

  // Remove the skills no selected plugin owns or requires — the deselection half
  // of the scoped install. Empty on a partial install by construction
  // (resolveSkillInstallPlan gates it), so `--plugin=X` adds and never subtracts
  // (AC-22). Failures are per-item and non-fatal. `removedSkills` lists only what
  // was on disk and is now gone: the plan is registry arithmetic and mostly names
  // skills that were never installed.
  if (mayChangeSkills) {
    const deselected = await removeDeselectedSkills(skillsRoot, [...skillPlan.remove, ...skillPlan.removeFolders], backups);
    report.removedSkills.push(...deselected.removed);
    for (const failure of deselected.failed) {
      warn(`Could not remove deselected skill "${prefixSkillName(failure.name)}" — ${String(failure.error)}`);
    }
  }

  // Retired agents. The sweep runs BEFORE the copy so the copy can see what it found:
  // an agent file whose name left the registry means a previous release is installed
  // here, and every command of that release still spawns the retired name. Sweeping
  // alone would then strand the plugins that stay installed without their agents.
  //
  // Ungated: runs on every install shape. knownNames spans ALL plugins
  // (getAllAgentNames) so agents from uninstalled plugins survive a partial run. Only
  // names absent from the full registry are removed.
  //
  // The sweep removes only what the backup session classifies as devflow's own (a retired name, a
  // leftover of an interrupted write): an unknown file was moved by the pre-pass or stays.
  const agentSweep: SweepResult = agentsRefused
    ? { scanned: 0, removed: [], failed: [] }
    : await sweepOrphanedAssets(
      agentsTarget,
      new Set(getAllAgentNames()),
      mdEntryName,
      removesOnlyDevflowFiles(backups),
      'unlink',
    );
  recordSweep(report, 'agent', agentSweep);

  // Refresh commands and agents for every installed plugin when an agent was removed or
  // moved, or the versions do not match. Other plugins' commands can name an agent from an
  // earlier release. Keep the copy scoped on a same-version run with no agent file changes.
  const versionsMatch = options.versionCheck?.matches ?? true;
  const widenToInstalled = isPartialInstall && (agentSweep.removed.length > 0 || movedFromAgents || !versionsMatch);
  const commandAgentPlugins = widenToInstalled ? (options.effectivePlugins ?? plugins) : plugins;
  const commandAgentMap = widenToInstalled ? buildAssetMaps(commandAgentPlugins).agentsMap : agentsMap;

  // Install commands and agents (D-TRACKER-AGENT-OWNER and the source-resolution rules
  // are documented on installCommandsAndAgents).
  spinner.message('Installing commands and agents...');
  await installCommandsAndAgents({
    plugins: commandAgentPlugins,
    agentsMap: commandAgentMap,
    claudeDir,
    switches,
    packageRoot,
    trackerServers,
    agentSourceDirs: options.agentSourceDirs,
    appliedAgents,
    skip: { commands: commandsRefused, agents: agentsRefused },
    links: report,
    folderWorkflows,
    warn,
  });

  // Sweep stale command files — ungated: runs on every install shape.
  // knownNames spans ALL plugins (getAllCommandNames) so commands from uninstalled
  // plugins survive a partial run. Only names absent from the full registry are removed.
  // A workflow that ships as a skill folder is not in the set, so its stale command file is swept.
  if (!commandsRefused) {
    recordSweep(report, 'command', await sweepOrphanedAssets(
      commandsTarget,
      new Set(getAllCommandNames(folderWorkflows)),
      mdEntryName,
      removesOnlyDevflowFiles(backups),
      'unlink',
    ));
  }

  // D-LANGUAGE-FOCUS-STAMP: record the language focuses the EFFECTIVE selection installs on the
  // installed /code-review, on every install shape. This is the language gate the command reads
  // (no run-time probe of Claude Code's directory), so it runs after the copy and the sweep and
  // whether or not code-review's own plugin is in this run: `--plugin=devflow-typescript` copies no
  // command, yet must update a code-review an earlier run installed. The copy above wrote the shipped
  // `(none)` line; the rewrite compares against what is on disk now, so neither that copy nor the
  // pre-clean can defeat it. A failure is a warning, never an abort. A refused commands folder is not
  // restamped: the rewrite would go through the link.
  if (!commandsRefused) {
    await restampInstalledCommands({
      claudeDir,
      effectivePlugins: options.effectivePlugins ?? plugins,
      warn,
    });
  }

  // Install skills from ALL plugins (skillsMap covers all plugins, not just selected).
  // Resolved from flat src/assets/skills/{name}/ (no per-plugin subdirectory).
  // A declared skill whose source directory is absent is a build/packaging failure
  // and throws rather than silently skipping (matches command pattern).
  //
  // D-LEARNING-VARIANT-INSTALL: a machine with an axis off skips the skills that axis
  // gates here (omitGatedSkills). The pre-clean above walked the UNFILTERED map, so on a full
  // install a leftover copy is already gone; a partial install leaves removal to
  // convergeVariantAxes, which init runs straight after this call.
  //
  // A refused skills root (a link or not a folder) gets no skill: every copy, and the overlay
  // below it, would write into the folder the link points to.
  spinner.message('Installing skills...');
  const skillsToInstall = skillsRefused ? [] : [...omitGatedSkills(skillsMap, switches).keys()];
  for (const skillName of skillsToInstall) {
    const skillTarget = path.join(claudeDir, 'skills', skillFolderName(skillName));

    // A full install's pre-clean replaced a link at the skill or its references entry. A partial
    // install has no pre-clean, and a link the pre-clean could not remove is still standing, so the
    // copy and the overlay below would write through such a link into another directory: the whole
    // skill is refused instead and listed in `refusedFolders`. The references skill is also reported
    // like a refused overlay, one failure for each unit.
    if (skillName === SKILL_REFS_SKILL_NAME) {
      const host = await referencesHostState(skillTarget);
      if (host.kind === 'refused') {
        report.refusedFolders.push(host.path);
        report.overlayFailures.push(
          ...await refusedOverlayFailures(host.path, path.join(skillTarget, SKILL_REFERENCES_DIRNAME), refsManifest),
        );
        continue;
      }
    } else if (await refuseUnrealFolder(report, skillTarget)) {
      continue;
    }

    // With compliance off the copy leaves out the posting files of COMPLIANCE_OFF_REMOVED_SKILL_FILES.
    // They are named below the source the copy reads, shadow or shipped, so the posting text is never
    // on the machine, even when the install stops or a removal is refused later. With compliance on
    // nothing is excluded.
    const resolved = await resolveSkillSource(skillName, devflowDir);
    await copyDirectory(
      resolved.dir,
      skillTarget,
      skillCopyExclusions(skillName, resolved.dir, switches),
      report,
    );
    if (resolved.shadow === 'valid') {
      report.shadowedSkills.push(skillName);
    } else if (resolved.shadow === 'missing-skill-md') {
      report.skippedShadows.push({ kind: 'skill', name: skillName, reason: 'missing-skill-md' });
    }

    // Converge the generated references onto the skill that was just installed. One call
    // site downstream of all three branches above, so a shadowed devflow:git receives the
    // canonical GitHub mechanics exactly as a canonical install does — AC-2.4a / UAC-28,
    // which is a release blocker, not merely an acceptance criterion.
    if (skillName === SKILL_REFS_SKILL_NAME) {
      const overlay = await overlayGeneratedReferences({
        referencesTarget: path.join(skillTarget, 'references'),
        // Every provider's mechanics (D-INSTALL-ALL-PROVIDERS). The overlay
        // converges rather than merges, so a retired generated document is pruned.
        // The manifest and the source root follow the machine compliance switch together.
        sourceRoot: refsSourceRoot,
        manifest: refsManifest,
        warn,
        backups,
      });
      report.overlaidRefs.push(...overlay.overlaidRefs);
      report.unchangedRefs.push(...overlay.unchangedRefs);
      report.overlayFailures.push(...overlay.overlayFailures);
      recordSweep(report, 'reference', overlay.pruned);
    }
  }

  // The skill copy and the overlay have written. A link the pre-clean removed at a path they write is
  // reported now if a real file or folder stands there, and not at all if a unit failed or was refused.
  await reportLinksOnceWritten(report, awaitingWrite);

  // With compliance off, the flat skill files that only the posting steps load are removed by
  // exact name (COMPLIANCE_OFF_REMOVED_SKILL_FILES), on every install shape. The copy above wrote
  // none of them; this step removes the ones an earlier compliance-on install left, which a partial
  // install copies over without clearing. A removal that was refused is a reported failure and
  // never an abort; the compliance converge that init runs next fails closed on the same files.
  // A refused skills root is not entered: the removal would reach files in the folder a link points to.
  if (!switches.compliance && !skillsRefused) {
    const removal = await removeComplianceOffFiles(path.join(claudeDir, 'skills'));
    for (const refusal of removal.refused) {
      report.sweepFailures.push({ kind: 'reference', name: refusal.entry, error: refusal.reason });
    }
  }

  // D-WORKFLOW-FOLDER-INSTALL: the workflow skill folders of the plugins whose commands this run
  // writes, each from the exact-key tree read above. Before the scripts step, so the hand-off
  // sentinel that step installs never stands without the folder it names. A widened run may add a
  // folder the early read did not cover. Each folder is read, installed and reported on its own, and
  // a read failure is a warning, since the pre-clean has run: one broken folder never hides the next.
  const foldersToInstall = selectedWorkflowFolders(commandAgentPlugins, folderWorkflows);
  if (foldersToInstall.size > 0) spinner.message('Installing workflow skills...');
  for (const folder of folderRegistry) {
    if (!foldersToInstall.has(folder.name)) continue;
    const read = await readFolder(folder);
    if (!read.ok) {
      warn(`workflow skill folder: ${read.reason}`);
      continue;
    }
    const installed = await installWorkflowFolder({ claudeDir, name: folder.name, files: read.files, links: report, backups });
    if (installed.outcome === 'failed') {
      warn(`workflow skill folder: could not install ${prefixSkillName(folder.name)} (${installed.reason ?? 'unknown error'})`);
    }
  }

  // Install rules from selected plugins (rulesMap covers selected plugins only).
  // Rules are flat .md files resolved from src/assets/rules/{name}.md (no per-plugin subdir).
  spinner.message('Installing rules...');
  if (rulesMap.size > 0 && !rulesRefused) {
    await fs.mkdir(rulesTarget, { recursive: true });
    const outcomes = await installAllRules(rulesMap, devflowDir, rulesTarget, report);
    for (const { ruleName, outcome } of outcomes) {
      if (outcome === 'shadow') {
        report.shadowedRules.push(ruleName);
      } else if (outcome === 'source-invalid-shadow:empty-shadow-file') {
        report.skippedShadows.push({ kind: 'rule', name: ruleName, reason: 'empty-shadow-file' });
      } else if (outcome === 'source-invalid-shadow:not-a-file') {
        report.skippedShadows.push({ kind: 'rule', name: ruleName, reason: 'not-a-file' });
      }
    }
  }

  // Install scripts via composer — keeps only what is needed at runtime
  // (no dev tooling, no raw TypeScript).
  spinner.message('Installing scripts...');
  const scriptsTarget = path.join(devflowDir, 'scripts');
  // The charter renders from the EFFECTIVE selection (a partial install
  // keeps what earlier runs installed).
  await installScripts({
    devflowDir,
    scriptsTarget,
    plugins: options.effectivePlugins ?? plugins,
    warn,
  });

  spinner.stop('Components installed via file copy');
  report.backups = backups.snapshot();
  return report;
}
