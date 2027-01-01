/**
 * devflow compliance — Enable, disable, set, and check status of the compliance feature.
 *
 * CLI-layer module; pure helpers in src/core/compliance.ts,
 *   I/O orchestration in src/targets/claude-code/curation-install.ts (the one converge
 *   for both axes) and compliance-install.ts (the compliance artifacts it composes).
 * Compliance is manifest-group (like proxy), not config.json-gated.
 * Per-artifact failures are warn-not-throw, so one failed artifact never aborts the rest.
 * Every change of the switch (enable, disable, --set, interactive enable) writes the switch,
 *   runs the one converge, and only after a clean converge records which variants are installed.
 * With compliance off the command fails closed (AC-28): it exits non-zero when an installed
 *   prompt may still post, and prints no success line.
 * The evidence-policy lines (--status, and the --enable/--set suggestion) come
 *   from src/core/evidence-policy.ts, the seam onto the package's own resolvers;
 *   the CLI prints the keys to add to .devflow/project.json and never writes it
 *   (the file is team-owned).
 */

import { Command } from 'commander';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as p from '@clack/prompts';
import color from 'picocolors';

import {
  COMPLIANCE_FRAMEWORKS,
  normalizeFrameworks,
  parseFrameworkList,
  type ComplianceFeatureState,
} from '../../core/compliance.js';
import { openBackupSessionOrFail, runWithBackupReport } from './backup-session.js';
import { frameworkChoices, FRAMEWORK_SELECT_MESSAGE } from './compliance-prompts.js';
import { COMPLIANCE_SKILL_TOKENS } from '../../core/compliance-compose.js';
import {
  evidencePolicyStatusLine,
  evidencePolicySuggestion,
  formatEvidencePolicyUnavailable,
  loadEvidencePolicyModule,
  loadSettingsModule,
  repoComplianceStatusLines,
} from '../../core/evidence-policy.js';
import { postingStatus, readInstalledVariants, type PostingStatus } from '../../core/installed-variants.js';
import { withManifestLock } from '../../core/manifest-lock.js';
import { skillFolderName } from '../../core/plugins.js';
import { readManifest, writeManifest, type ManifestData } from '../../core/manifest.js';
import {
  applyVariantToggle,
  describePostingLeft,
  describeVariantConverge,
  readRunningVersion,
} from '../../targets/claude-code/curation-install.js';
import { convergeFromManifest } from '../../targets/claude-code/compliance-install.js';
import type { BackupSession } from '../../targets/claude-code/install-backup.js';
import { validateRuleShadow, validateSkillShadow } from '../../targets/claude-code/installer.js';
import { getDevFlowDirectory } from '../../targets/claude-code/claude-paths.js';
import { getInstallTarget } from '../../targets/claude-code/install-targets.js';

// ── Types ──────────────────────────────────────────────────────────────────────

export type ComplianceCliAction = 'enable' | 'disable' | 'set' | 'status';

export interface ComplianceCliActionMessage {
  level: 'info' | 'success' | 'warn' | 'error';
  text: string;
}

export interface ComplianceCliActionResult {
  nextState: ComplianceFeatureState;
  messages: ComplianceCliActionMessage[];
}

// ── Pure resolver ──────────────────────────────────────────────────────────────

/**
 * Pure resolver: maps (currentState × action) → (nextState, messages).
 *
 * D: Pure function — no I/O, fully testable without filesystem access.
 *   The I/O layer (convergeComplianceArtifacts call, manifest write) is
 *   always the caller's responsibility.
 *   Messages for `enable` include framework IDs drawn from `current.frameworks`
 *   as stored in the manifest, which may contain IDs not validated through
 *   `parseFrameworkList` (e.g. if the manifest was hand-edited). The `set` case
 *   receives `setFrameworks` which callers must pre-validate via parseFrameworkList.
 *   The `status` action produces no messages. The `disable` action produces no IDs.
 *
 * Semantics:
 *   enable  — restore: enabled:true, keep existing frameworks (bare --enable restores)
 *   disable — keep:   enabled:false, frameworks remembered for re-enable
 *   set     — replace: enabled:true, setFrameworks replaces exactly (zero allowed)
 *   status  — no-op:  returns current unchanged
 */
export function resolveComplianceCliAction(
  current: ComplianceFeatureState,
  action: ComplianceCliAction,
  setFrameworks?: string[],
): ComplianceCliActionResult {
  switch (action) {
    case 'enable': {
      if (current.enabled) {
        return {
          nextState: current,
          messages: [{ level: 'info', text: 'Compliance already enabled' }],
        };
      }
      const fwLabel = current.frameworks.length > 0
        ? current.frameworks.join(', ')
        : 'none (generic controls only)';
      return {
        nextState: { enabled: true, frameworks: current.frameworks },
        messages: [{ level: 'success', text: `Compliance enabled (frameworks: ${fwLabel})` }],
      };
    }

    case 'disable': {
      return {
        nextState: { enabled: false, frameworks: current.frameworks },
        messages: [
          {
            level: 'success',
            text: 'Compliance disabled — the rule and every posting step removed, frameworks remembered for re-enable',
          },
        ],
      };
    }

    case 'set': {
      const frameworks = setFrameworks ?? [];
      const fwLabel = frameworks.length > 0
        ? frameworks.join(', ')
        : 'none (generic controls only)';
      return {
        nextState: { enabled: true, frameworks },
        messages: [{ level: 'success', text: `Compliance enabled (frameworks: ${fwLabel})` }],
      };
    }

    case 'status': {
      return {
        nextState: current,
        messages: [],
      };
    }

    default: {
      const _exhaustive: never = action;
      void _exhaustive;
      return { nextState: current, messages: [] };
    }
  }
}

// ── Manifest classification ────────────────────────────────────────────────────

/**
 * The manifest framework IDs the registry does not know — a hand-edited or
 * newer-devflow manifest. Every install drops them (normalizeFrameworks), so
 * `--status` names them with the one remedy that removes them: `--set`.
 *
 * Installed reference files are no drift signal: every install carries all six
 * (D-COMPLIANCE-INSTALL-ALWAYS), whatever the manifest selects.
 */
export function unknownFrameworkIds(
  manifestFrameworks: readonly string[],
  registryIds: ReadonlySet<string>,
): string[] {
  return manifestFrameworks.filter(id => !registryIds.has(id));
}

// ── Status helpers ─────────────────────────────────────────────────────────────

/** Returns true if the compliance skill dir exists at the install target. */
async function skillInstalled(claudeDir: string): Promise<boolean> {
  try {
    await fs.access(path.join(claudeDir, 'skills', skillFolderName('compliance')));
    return true;
  } catch {
    return false;
  }
}

/** The installed compliance rule file. */
const complianceRuleFile = (claudeDir: string): string => path.join(claudeDir, 'rules', 'devflow', 'compliance.md');

/** Returns true if the compliance rule file exists at the install target. */
async function ruleInstalled(claudeDir: string): Promise<boolean> {
  try {
    await fs.access(complianceRuleFile(claudeDir));
    return true;
  } catch {
    return false;
  }
}

/** Returns true if a user shadow exists for the compliance rule. */
async function ruleShadowed(devflowDir: string): Promise<boolean> {
  const shadowFile = path.join(devflowDir, 'rules', 'compliance.md');
  const state = await validateRuleShadow(shadowFile);
  return state === 'valid';
}

/**
 * Returns the shadow state for the compliance skill:
 *   'none'               — no valid shadow present
 *   'shadowed'           — shadow present and contains composition tokens (composed normally)
 *   'composition-skipped'— shadow present but token-free (C1 passthrough, no per-framework sections)
 *
 * D: reported in --status so users know their shadow suppresses dynamic composition.
 */
async function skillShadowState(
  devflowDir: string,
): Promise<'none' | 'shadowed' | 'composition-skipped'> {
  const shadowDir = path.join(devflowDir, 'skills', 'compliance');
  const state = await validateSkillShadow(shadowDir);
  if (state !== 'valid') return 'none';

  try {
    const skillMd = await fs.readFile(path.join(shadowDir, 'SKILL.md'), 'utf-8');
    const hasTokens = COMPLIANCE_SKILL_TOKENS.some(tok => skillMd.includes(tok));
    return hasTokens ? 'shadowed' : 'composition-skipped';
  } catch {
    return 'none';
  }
}

/** The `Posting:` line of `--status`: the install record read against the machine's compliance switch (AC-31). */
export function postingStatusLine(record: unknown, complianceEnabled: boolean): string {
  const status: PostingStatus = postingStatus(readInstalledVariants(record), complianceEnabled);
  const shown = status === 'installed' ? color.green(status) : status === 'not installed' ? color.dim(status) : color.yellow(status);
  return `Posting:    ${shown}`;
}

// ── Applying a change ──────────────────────────────────────────────────────────

export interface ApplyComplianceChangeOptions {
  claudeDir: string;
  devflowDir: string;
  /** The manifest as read before the change. It is never mutated. */
  manifest: ManifestData;
  action: Exclude<ComplianceCliAction, 'status'>;
  /** The framework IDs of `--set` or of the interactive choice, already through `parseFrameworkList`. */
  setFrameworks?: string[];
  /** The running package's version; null when it cannot be read. */
  runningVersion: string | null;
  /** Package root the variants are read from. Injectable for a temp tree; defaults to this package. */
  packageRoot?: string;
  /** Receives each per-item warning of the converge as it happens. */
  warn: (msg: string) => void;
  /** The backup session of the command, made before any change and shared with every step of it. */
  backups: BackupSession;
}

export interface ApplyComplianceChangeResult {
  /** The state recorded in the manifest. */
  nextState: ComplianceFeatureState;
  messages: ComplianceCliActionMessage[];
  /**
   * 1 when the change leaves a compliance-off machine with an installed prompt that may still post
   * or with the compliance rule still installed, or when the switch could not be recorded; the
   * command prints no success line then (AC-28).
   * Curation-only failures stay warnings and leave this 0.
   */
  exitCode: 0 | 1;
}

/**
 * Write the switch under the manifest lock, into the manifest read inside the lock, so a field
 * that another devflow run wrote since this command first read the manifest is kept. A lock that
 * cannot be taken, or is lost before the write, writes nothing. Null when the switch is on disk,
 * otherwise the reason it is not. Never throws.
 */
async function recordComplianceSwitch(devflowDir: string, nextState: ComplianceFeatureState): Promise<string | null> {
  try {
    const locked = await withManifestLock(devflowDir, {}, async (lock): Promise<string | null> => {
      const current = await readManifest(devflowDir);
      if (current === null) return 'no readable install manifest';
      if (!(await lock.stillHeld())) return 'the install manifest lock was lost';
      await writeManifest(devflowDir, {
        ...current,
        features: { ...current.features, compliance: nextState },
        updatedAt: new Date().toISOString(),
      });
      return null;
    });
    return locked.ok ? locked.value : 'the install manifest lock could not be taken';
  } catch (err) {
    return String(err);
  }
}

/**
 * Apply one change of the compliance switch: write the switch, run the one converge for both
 * axes, and only after a clean converge record which variants are installed (the toggle helper
 * does that last step). Every change of the enabled value converges, `--set` and interactive enable
 * included, and a `--set` that only changes the frameworks converges too, so the stamp follows.
 *
 * Fail closed on the off side: with compliance off, a converge that cannot prove every installed
 * compliance-armed prompt holds the compliance-off file is an error that lists the files, a
 * toggle that cannot converge at all (a version skew, or no manifest) says that posting steps remain
 * installed until `devflow init`, and a compliance rule that is still installed is an error that
 * names the file. None of them prints the success text. A skipped prompt converge still converges
 * the compliance skill and rule, which do not depend on the installed version. On the enable side
 * the skip is a warning, and a rule that is wanted and still not installed is a second warning.
 * A reference that the converge could not refresh, a linked folder for example, is an error that
 * names it, with exit 1, and the switch stays recorded as on.
 *
 * Returns a result and never throws; the caller prints the messages and sets the exit code. The
 * record of the backup session prints once, as the change returns (an exit-1 result included),
 * ahead of the messages.
 */
export function applyComplianceChange(opts: ApplyComplianceChangeOptions): Promise<ApplyComplianceChangeResult> {
  return runWithBackupReport(opts.backups, () => applyChange(opts));
}

async function applyChange(opts: ApplyComplianceChangeOptions): Promise<ApplyComplianceChangeResult> {
  const { claudeDir, devflowDir, manifest, action, setFrameworks, runningVersion, packageRoot, warn, backups } = opts;
  const resolved = resolveComplianceCliAction(manifest.features.compliance, action, setFrameworks);
  // normalizeFrameworks deduplicates (e.g. --set gdpr,GDPR → [gdpr]).
  const nextState: ComplianceFeatureState = {
    enabled: resolved.nextState.enabled,
    frameworks: normalizeFrameworks(resolved.nextState.frameworks),
  };

  // The switch comes first: whatever the converge does next, the machine's choice is on disk.
  const notRecorded = await recordComplianceSwitch(devflowDir, nextState);
  if (notRecorded !== null) {
    return {
      nextState: manifest.features.compliance,
      messages: [{ level: 'error', text: `Could not record the compliance switch, so nothing was changed: ${notRecorded}` }],
      exitCode: 1,
    };
  }

  const outcome = await applyVariantToggle({
    claudeDir,
    devflowDir,
    axis: 'compliance',
    enabled: nextState.enabled,
    runningVersion,
    warn,
    packageRoot,
    backups,
  });

  if (outcome.kind === 'skipped') {
    // The compliance skill and rule do not depend on the installed version, so they converge
    // whatever the prompt converge did. The converge warns per item and never throws.
    await convergeFromManifest({
      claudeDir,
      devflowDir,
      manifest: { features: { compliance: nextState, rules: manifest.features.rules } },
      warn,
      backups,
    });
    if (!nextState.enabled) {
      return { nextState, messages: [{ level: 'error', text: outcome.message }], exitCode: 1 };
    }
    const ruleNote: ComplianceCliActionMessage[] = manifest.features.rules && !(await ruleInstalled(claudeDir))
      ? [{ level: 'warn', text: 'The compliance rule was not installed. Run `devflow init`.' }]
      : [];
    return { nextState, messages: [...resolved.messages, ...ruleNote, { level: 'warn', text: outcome.message }], exitCode: 0 };
  }

  const { posting } = outcome.result;
  if (!nextState.enabled && posting.kind !== 'clear') {
    return {
      nextState,
      messages: [
        { level: 'error', text: 'Compliance is recorded as off, but the install may still post to GitHub or a tracker.' },
        ...describePostingLeft(posting).map((text): ComplianceCliActionMessage => ({ level: 'error', text })),
      ],
      exitCode: 1,
    };
  }

  // A failed rule removal is only a warning inside the converge. The line that says the rule is
  // removed prints only when it is gone.
  if (!nextState.enabled && (await ruleInstalled(claudeDir))) {
    return {
      nextState,
      messages: [{
        level: 'error',
        text: `Compliance is recorded as off, but the compliance rule could not be removed: ${complianceRuleFile(claudeDir)}. ` +
          'Fix the cause in the warning above, or delete the file. Then run `devflow compliance --disable` again.',
      }],
      exitCode: 1,
    };
  }

  const referenceFailures = outcome.result.references.failures;
  if (nextState.enabled && referenceFailures.length > 0) {
    return {
      nextState,
      messages: [{
        level: 'error',
        text: 'Compliance is recorded as on, but some installed references were not refreshed: ' +
          `${referenceFailures.join('; ')}. Replace any link in the cause with a real folder. Then run the command again.`,
      }],
      exitCode: 1,
    };
  }

  const messages = [...resolved.messages];
  const changed = describeVariantConverge(outcome.result, 'compliance', nextState.enabled);
  if (changed !== null) messages.push({ level: 'info', text: `Installed prompts: ${changed}` });
  return { nextState, messages, exitCode: 0 };
}

// ── CLI action ─────────────────────────────────────────────────────────────────

interface ComplianceOptions {
  enable?: boolean;
  disable?: boolean;
  status?: boolean;
  set?: string;
}

export const complianceCommand = new Command('compliance')
  .description('Enable, disable, or configure the compliance feature')
  .option('--enable', 'Enable compliance (restores previously selected frameworks and installs the steps that post evidence and summaries to GitHub or a tracker)')
  .option('--disable', 'Disable compliance (rule and every step that posts evidence or summaries to GitHub or a tracker removed; frameworks remembered for re-enable)')
  .option('--status', 'Show compliance state: manifest, installed artifacts, shadow presence, and the evidence policy for the current repository')
  .option('--set <list>', 'Set active frameworks (comma-separated IDs); enables compliance. Use --set "" for zero frameworks (generic controls only)')
  .action(async (options: ComplianceOptions) => {
    const { claudeDir } = getInstallTarget();
    const devflowDir = getDevFlowDirectory();

    const hasFlag = options.enable || options.disable || options.status || options.set !== undefined;
    if (!hasFlag) {
      p.intro(color.bgCyan(color.white(' Compliance ')));
      const validIds = COMPLIANCE_FRAMEWORKS.map(fw => `${fw.id} — ${fw.hint}`).join('\n  ');
      p.note(
        `${color.cyan('devflow compliance --enable')}   Enable compliance (restores prior frameworks; installs the posting steps)\n` +
        `${color.cyan('devflow compliance --disable')}  Disable compliance (removes the posting steps; frameworks remembered)\n` +
        `${color.cyan('devflow compliance --status')}   Show current state and installed artifacts\n` +
        `${color.cyan('devflow compliance --set <ids>')} Set active frameworks and enable\n\n` +
        `Valid framework IDs:\n  ${validIds}`,
        'Usage',
      );
      p.outro(color.dim('Compliance rules are stamped with the active framework labels'));
      return;
    }

    // Validate --set input before any I/O (parse-don't-validate at boundary)
    let setFrameworks: string[] | undefined;
    if (options.set !== undefined) {
      const parsed = parseFrameworkList(options.set);
      if (!parsed.ok) {
        p.log.error(parsed.error);
        process.exit(1);
      }
      setFrameworks = parsed.value;
    }

    const manifest = await readManifest(devflowDir);
    if (!manifest) {
      p.log.error('No manifest found. Run devflow init first.');
      process.exit(1);
    }

    const current = manifest.features.compliance;

    // ── Status ─────────────────────────────────────────────────────────────────
    if (options.status) {
      const enabledLabel = current.enabled ? color.green('enabled') : color.dim('disabled');
      const fwLabel = current.frameworks.length > 0
        ? current.frameworks.join(', ')
        : color.dim('none declared');

      const rulesEnabled = manifest.features.rules;
      const [skillOk, ruleOk, isRuleShadowed, skillShadow] = await Promise.all([
        skillInstalled(claudeDir),
        ruleInstalled(claudeDir),
        ruleShadowed(devflowDir),
        skillShadowState(devflowDir),
      ]);

      const invalidIds = unknownFrameworkIds(
        current.frameworks,
        new Set(COMPLIANCE_FRAMEWORKS.map(fw => fw.id)),
      );

      // The repository's own declaration (.devflow/project.json) and, while the
      // retired policy file is in the working tree, the hint to migrate it. Both come from
      // the local settings resolver — one git call, no network — and add nothing
      // when the repository declares nothing (the block is then unchanged).
      const repoLines = repoComplianceStatusLines(loadSettingsModule(), { dir: process.cwd() });

      const lines: string[] = [
        `State:      ${enabledLabel}`,
        `Frameworks: ${fwLabel}`,
        ...repoLines,
        '',
        `Skill:      ${skillOk ? color.green('installed') : color.dim('not installed')}` +
          (skillShadow === 'composition-skipped'
            ? color.yellow(' [shadowed, composition skipped — per-framework sections absent]')
            : skillShadow === 'shadowed'
              ? color.green(' [shadowed]')
              : ''),
        `Rule:       ${ruleOk ? color.green('installed') : color.dim('not installed')}` +
          (!ruleOk && current.enabled && !rulesEnabled
            ? color.yellow(' (withheld — rules disabled)')
            : '') +
          (isRuleShadowed ? color.green(' [shadowed]') : ''),
        postingStatusLine(manifest.installedVariants, current.enabled),
        '',
        // The repository in cwd, resolved by the package's own resolver with the
        // compliance state already read above (D-POLICY-CJS-SEAM). Bounded: at most
        // three `gh` calls, each with a timeout, so offline degrades to a flagged line.
        evidencePolicyStatusLine(loadEvidencePolicyModule(), { dir: process.cwd(), compliance: current }),
      ];

      if (invalidIds.length > 0) {
        lines.push('');
        for (const id of invalidIds) {
          lines.push(color.red(`  unknown framework id in manifest (ignored): ${id} — remove with --set`));
        }
      }

      p.note(lines.join('\n'), 'Compliance Status');
      return;
    }

    // ── Enable / Disable / Set ─────────────────────────────────────────────────

    if (options.enable && options.disable) {
      p.log.error('--enable and --disable are mutually exclusive: specify only one.');
      process.exit(1);
    }

    let action: ComplianceCliAction;
    if (options.set !== undefined) {
      action = 'set';
    } else if (options.enable) {
      // TTY: prompt for frameworks if no --set provided
      if (process.stdin.isTTY && current.frameworks.length === 0) {
        // Multiselect for frameworks when enabling interactively and no prior selection
        p.note(
          COMPLIANCE_FRAMEWORKS.map(fw => `${color.cyan(fw.id)} — ${fw.hint}`).join('\n'),
          'Available Frameworks',
        );
        const selected = await p.multiselect({
          message: FRAMEWORK_SELECT_MESSAGE,
          options: frameworkChoices(),
          initialValues: current.frameworks,
          required: false,
        });
        if (p.isCancel(selected)) {
          p.cancel('Cancelled');
          return;
        }
        setFrameworks = selected;
        action = 'set';
      } else {
        action = 'enable';
      }
    } else {
      action = 'disable';
    }

    // The session comes before the first change. Without a shipped set the command changes nothing.
    const backups = await openBackupSessionOrFail({ claudeDir, devflowDir });
    if (backups === null) return;

    // Write the switch, converge both axes, record the installed variants (applyComplianceChange).
    const applied = await applyComplianceChange({
      claudeDir,
      devflowDir,
      manifest,
      action,
      setFrameworks,
      runningVersion: await readRunningVersion(),
      warn: (msg: string) => p.log.warn(msg),
      backups,
    });

    // Emit messages
    for (const msg of applied.messages) {
      switch (msg.level) {
        case 'success': p.log.success(msg.text); break;
        case 'warn': p.log.warn(msg.text); break;
        case 'error': p.log.error(msg.text); break;
        default: p.log.info(msg.text); break;
      }
    }
    if (applied.exitCode !== 0) {
      process.exitCode = applied.exitCode;
      return;
    }

    if (applied.nextState.enabled && !manifest.features.rules) {
      p.log.info(
        color.dim('Note: compliance rule withheld (rules disabled) — ' +
          'run `devflow rules --enable` to install the stamped rule'),
      );
    }

    // Suggest the team file compliance now implies. Printed, never written:
    // .devflow/project.json is team-owned (D-POLICY-NO-WRITE).
    if (applied.nextState.enabled) {
      const policyModule = loadEvidencePolicyModule();
      const settingsModule = loadSettingsModule();
      if (!policyModule.ok) {
        p.log.warn(formatEvidencePolicyUnavailable(policyModule.error));
      } else if (!settingsModule.ok) {
        p.log.warn(formatEvidencePolicyUnavailable(settingsModule.error));
      } else {
        const suggestion = evidencePolicySuggestion(applied.nextState, policyModule.value, settingsModule.value);
        if (suggestion !== null) p.note(suggestion, 'Evidence policy');
      }
    }
  });
