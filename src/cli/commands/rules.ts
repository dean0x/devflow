import { Command } from 'commander';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as p from '@clack/prompts';
import { clackNote } from './prompt-io.js';
import color from 'picocolors';
import { getDevFlowDirectory } from '../../targets/claude-code/claude-paths.js';
import { getInstallTarget } from '../../targets/claude-code/install-targets.js';
import { DEVFLOW_PLUGINS, buildRulesMap, getAllRuleNames, FEATURE_OWNED_RULES } from '../../core/plugins.js';
import { readManifest, writeManifest } from '../../core/manifest.js';
import { rulesDir } from '../../core/assets.js';
import { installAllRules, validateRuleShadow, type RuleInstallOutcome, type RuleShadowState } from '../../targets/claude-code/installer.js';
import { convergeFromManifest } from '../../targets/claude-code/compliance-install.js';
import { convergeBehaviorFromManifest } from '../../targets/claude-code/behavior-install.js';
import type { BackupSession } from '../../targets/claude-code/install-backup.js';
import { newLinkReport, refuseUnrealFolder, refusedFolderMessage } from '../../targets/claude-code/linked-folder.js';
import { removeRulesFolder, rulesFolderRefusedMessage } from '../../targets/claude-code/rules-folder.js';
import { openBackupSessionOrFail, runWithBackupReport } from './backup-session.js';
import { formatLinksSummary } from './install-report.js';

interface RulesOptions {
  enable?: boolean;
  disable?: boolean;
  status?: boolean;
  list?: boolean;
}

/**
 * Check whether a rule has a user shadow file at ~/.devflow/rules/{name}.md.
 */
export async function hasRuleShadow(ruleName: string, devflowDir?: string): Promise<boolean> {
  const dir = devflowDir ?? getDevFlowDirectory();
  try {
    await fs.access(path.join(dir, 'rules', `${ruleName}.md`));
    return true;
  } catch {
    return false;
  }
}

/**
 * List all rule shadow names (bare basenames without .md) from ~/.devflow/rules/.
 * Returns [] when the directory does not exist.
 */
export async function listShadowedRules(devflowDir?: string): Promise<string[]> {
  const dir = devflowDir ?? getDevFlowDirectory();
  const shadowsRoot = path.join(dir, 'rules');
  try {
    const entries = await fs.readdir(shadowsRoot);
    return entries
      .filter(e => e.endsWith('.md'))
      .map(e => path.basename(e, '.md'));
  } catch {
    return [];
  }
}

/** Render the shadow-state tag for a rule — shared by formatRuleRow and printRulesList. Exhaustive switch catches new states at compile time. */
function buildRuleShadowTag(shadowState: RuleShadowState): string {
  switch (shadowState) {
    case 'valid':
      return ' ' + color.green('shadowed');
    case 'empty-shadow-file':
      return ' ' + color.yellow('shadowed — invalid: empty file');
    case 'not-a-file':
      return ' ' + color.yellow('shadowed — invalid: not a file');
    case 'none':
      return '';
    default: {
      const _exhaustive: never = shadowState;
      void _exhaustive;
      return '';
    }
  }
}

/**
 * Resolve the short owner label for a rule.
 * Plugin-owned rules strip the 'devflow-' prefix; feature-owned rules (e.g. compliance)
 * have no plugin entry — they return 'feature'; unrecognised rules return 'unknown'.
 */
function resolveRuleOwner(name: string, ownerMap: Map<string, string>): string {
  return ownerMap.get(name)?.replace('devflow-', '') ??
    ((FEATURE_OWNED_RULES as readonly string[]).includes(name) ? 'feature' : 'unknown');
}

/**
 * Format a single rule row for display.
 * Shared by --status (no installed tag) and printRulesList (with installed tag).
 */
function formatRuleRow(
  name: string,
  shortOwner: string,
  shadowState: RuleShadowState,
  installedTag: string = '',
): string {
  return `  ${color.cyan(name.padEnd(16))} ${color.dim(shortOwner)}${installedTag}${buildRuleShadowTag(shadowState)}`;
}

/**
 * Build and print the enriched rules list (used by both `rules list` and `rules --list`).
 */
async function printRulesList(claudeDir: string, devflowDir: string): Promise<void> {
  const rulesTarget = path.join(claudeDir, 'rules', 'devflow');
  // Union FEATURE_OWNED_RULES (compliance) so list covers feature-managed rules
  // that left the plugin registry but still live in src/assets/rules/ (step 1.5).
  const allRules = [...getAllRuleNames(), ...FEATURE_OWNED_RULES];
  let installedNames: string[] = [];
  try {
    const entries = await fs.readdir(rulesTarget);
    installedNames = entries.filter(f => f.endsWith('.md')).map(f => path.basename(f, '.md'));
  } catch { /* dir doesn't exist */ }
  const installedSet = new Set(installedNames);
  const knownRuleSet = new Set(allRules);

  const ownerMap = buildRulesMap(DEVFLOW_PLUGINS);

  // Known rules rows — collect shadow state for the header count
  const knownResults = await Promise.all(
    allRules.map(async (name) => {
      const installedTag = installedSet.has(name) ? color.green(' ✓') : color.dim(' ✗');
      const shadowFile = path.join(devflowDir, 'rules', `${name}.md`);
      const shadowState = await validateRuleShadow(shadowFile);
      const owner = resolveRuleOwner(name, ownerMap);
      return { row: formatRuleRow(name, owner, shadowState, installedTag), shadowState };
    }),
  );

  const rows = knownResults.map(r => r.row);
  const shadowedCount = knownResults.filter(r => r.shadowState !== 'none').length;

  // Orphan shadows: in ~/.devflow/rules/ but not a known rule — mirroring skills list behavior
  const allShadowedNames = await listShadowedRules(devflowDir);
  for (const name of allShadowedNames) {
    if (!knownRuleSet.has(name)) {
      rows.push(`  ${color.yellow(name.padEnd(16))} ${color.yellow('unknown rule')}`);
    }
  }

  clackNote(rows.join('\n'), `Rules (${allRules.length} known, ${shadowedCount} shadowed)`);
}

/**
 * Seed a rule shadow file from the installed rule or the built plugin source.
 * Returns which tier seeded: 'installed' | 'source' | 'none'.
 * Creates the shadow directory before copying.
 *
 * D35 — seedRuleShadow tiers:
 *   Tier 1 — installed rule at rulesTarget/{name}.md (fastest path when rules are enabled).
 *             SKIPPED for FEATURE_OWNED_RULES: the installed file is already stamped
 *             (${DEVFLOW_COMPLIANCE_FRAMEWORKS} replaced with label text), so seeding from
 *             it destroys the placeholder and silently disables framework stamping forever.
 *   Tier 2 — flat source at src/assets/rules/{name}.md (always used for FEATURE_OWNED_RULES;
 *             fallback for plugin-owned rules when Tier 1 is absent).
 *   Tier 3 — 'none': caller emits a manual-create instruction.
 */
export async function seedRuleShadow(
  name: string,
  shadowFile: string,
  rulesTarget: string,
  devflowDir: string,
): Promise<'installed' | 'source' | 'none'> {
  await fs.mkdir(path.join(devflowDir, 'rules'), { recursive: true, mode: 0o700 });

  // Tier 1: seed from installed rule — skipped for FEATURE_OWNED_RULES because the installed
  // file is already stamped (placeholder replaced), which would permanently disable framework
  // stamping when the shadow is subsequently applied via convergeComplianceArtifacts.
  if (!(FEATURE_OWNED_RULES as readonly string[]).includes(name)) {
    try {
      await fs.copyFile(path.join(rulesTarget, `${name}.md`), shadowFile);
      return 'installed';
    } catch { /* not present — try flat source */ }
  }

  // Tier 2: seed from flat rules source (canonical, with placeholder for templated rules)
  try {
    await fs.copyFile(path.join(rulesDir(), `${name}.md`), shadowFile);
    return 'source';
  } catch { /* source not found */ }

  return 'none';
}

async function handleRuleShadow(
  name: string | undefined,
  allRules: string[],
  devflowDir: string,
  rulesTarget: string,
): Promise<void> {
  if (!name) {
    p.log.error('Rule name required. Usage: devflow rules shadow <name>');
    p.log.info(`Available rules: ${allRules.join(', ')}`);
    process.exit(1);
  }

  if (!allRules.includes(name)) {
    p.log.error(`Unknown rule: ${name}`);
    p.log.info(`Available rules: ${allRules.join(', ')}`);
    process.exit(1);
  }

  const shadowFile = path.join(devflowDir, 'rules', `${name}.md`);
  if (await hasRuleShadow(name, devflowDir)) {
    p.log.info(`${name} is already shadowed at ${color.dim(shadowFile)}`);
    return;
  }

  const tier = await seedRuleShadow(name, shadowFile, rulesTarget, devflowDir);

  if (tier !== 'none') {
    p.log.success(`Shadowed ${color.cyan(name)}`);
    p.log.info(`Edit ${color.dim(shadowFile)} then run devflow rules --enable or devflow init to apply.`);
  } else {
    p.log.warn(`Could not seed shadow for ${name} (no installed or source file found)`);
    p.log.info(`Create ${color.dim(shadowFile)} manually then run devflow rules --enable to apply.`);
  }
}

async function handleRuleUnshadow(
  name: string | undefined,
  allRules: string[],
  devflowDir: string,
): Promise<void> {
  if (!name) {
    p.log.error('Rule name required. Usage: devflow rules unshadow <name>');
    process.exit(1);
  }

  // Mirror the shadow guard: reject unknown names before building the shadow path
  if (!allRules.includes(name)) {
    p.log.error(`Unknown rule: ${name}`);
    p.log.info(`Available rules: ${allRules.join(', ')}`);
    process.exit(1);
  }

  const shadowFile = path.join(devflowDir, 'rules', `${name}.md`);
  if (!await hasRuleShadow(name, devflowDir)) {
    p.log.info(`${name} is not shadowed`);
    return;
  }

  await fs.rm(shadowFile, { force: true });
  p.log.success(`Unshadowed ${color.cyan(name)}`);
  p.log.info('Run devflow rules --enable or devflow init to restore Devflow\'s version.');
}

/**
 * Install rules from the manifest plugins and converge compliance artifacts.
 *
 * Single production caller: the rules --enable handler (options.enable in the command action).
 * Extracted as a named export for independent unit testing.
 *
 * Compliance convergence runs unconditionally — convergeComplianceArtifacts handles the
 * disabled case by removing stale artifacts, so no enabled-gate is needed here. Running
 * converge regardless of the rules-install outcome ensures that a rules-install failure
 * cannot leave compliance artifacts in a half-converged state.
 *
 * Warn-not-throw on per-item compliance convergence failure, so a convergence
 * failure never undoes the rules install.
 *
 * The record of `backups` prints once, as the enable returns or throws.
 */
export function runRulesEnable(claudeDir: string, devflowDir: string, backups: BackupSession): Promise<void> {
  return runWithBackupReport(backups, printBackups => enableRules(claudeDir, devflowDir, backups, printBackups));
}

async function enableRules(
  claudeDir: string,
  devflowDir: string,
  backups: BackupSession,
  printBackups: () => void,
): Promise<void> {
  const rulesTarget = path.join(claudeDir, 'rules', 'devflow');

  const manifest = await readManifest(devflowDir);
  if (!manifest) {
    p.log.error('No manifest found. Run devflow init first.');
    printBackups();
    process.exit(1);
  }

  const installedPlugins = DEVFLOW_PLUGINS.filter(pl => manifest.plugins.includes(pl.name));
  const rulesMap = buildRulesMap(installedPlugins);

  // Clear stale rules from previously uninstalled plugins before re-installing: the files devflow did
  // not ship move to the backup folder, and the rest of the folder is removed by the session's list.
  // A rules folder that is a link is unlinked and replaced by a real folder, never emptied through,
  // and the link is reported. Something that is not a folder stays and is refused below.
  const links = newLinkReport();
  if ((await removeRulesFolder(rulesTarget, backups)) === 'unlinked') links.replacedLinks.push(rulesTarget);
  // A link that could not be removed is still there, and `mkdir` and every rule write would follow it.
  // Prove the folder first; a refused folder gets no rule, no manifest write and one refusal line.
  const rulesFolderRefused = await refuseUnrealFolder(links, rulesTarget);

  let outcomes: { ruleName: string; outcome: RuleInstallOutcome }[] = [];
  let installFailed = rulesFolderRefused;
  if (!rulesFolderRefused) {
    await fs.mkdir(rulesTarget, { recursive: true });
    try {
      outcomes = await installAllRules(rulesMap, devflowDir, rulesTarget, links);
    } catch (err) {
      p.log.error(
        `Rules installation failed — rules directory has been cleared: ${err instanceof Error ? err.message : String(err)}`,
      );
      installFailed = true;
    }
  }

  if (!installFailed) {
    const shadowedCount = outcomes.filter(o => o.outcome === 'shadow').length;
    const shadowSuffix = shadowedCount > 0 ? ` (${shadowedCount} shadowed)` : '';

    for (const { ruleName, outcome } of outcomes) {
      if (
        outcome === 'source-invalid-shadow:empty-shadow-file' ||
        outcome === 'source-invalid-shadow:not-a-file'
      ) {
        p.log.warn(`Shadow for rule:${ruleName} is invalid — Devflow's version was installed`);
      }
    }

    manifest.features.rules = true;
    manifest.updatedAt = new Date().toISOString();
    await writeManifest(devflowDir, manifest);
    p.log.success(`Installed ${rulesMap.size} rule(s) to ${color.dim(rulesTarget)}${shadowSuffix}`);
  }

  for (const { message } of formatLinksSummary(links)) p.log.warn(message);

  // Each converge below proves the rules folder again and names a refused one itself; the line above
  // has already named it, so the repeat is dropped.
  const warnConverge = (msg: string): void => {
    if (!(rulesFolderRefused && msg === refusedFolderMessage(rulesTarget))) p.log.warn(msg);
  };

  // Converge compliance artifacts unconditionally — convergeFromManifest handles the
  // disabled case itself (removes stale artifacts). Running this regardless of installFailed
  // prevents a rules-install failure from leaving the compliance rule in a stale state.
  // rulesEnabledOverride reflects the actual settled state: false when install failed so the
  // compliance rule is not installed into a wiped, rules-disabled directory.
  try {
    await convergeFromManifest({
      claudeDir,
      devflowDir,
      manifest,
      warn: warnConverge,
      rulesEnabledOverride: !installFailed,
      backups,
    });
  } catch (err) {
    // Warn-not-abort — compliance convergence failure does not undo rules install
    p.log.warn(
      `Compliance rule convergence failed — rules installed but compliance rule may be stale: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // D-BEHAVIOR-OPT-IN: the wipe above removed the opt-in behavior rule with the rest of
  // the directory, so bring it back when its switch is on. Same rulesEnabledOverride
  // reasoning as compliance: a failed install leaves no rules to add this one to.
  try {
    await convergeBehaviorFromManifest({
      claudeDir,
      devflowDir,
      manifest,
      warn: warnConverge,
      rulesEnabledOverride: !installFailed,
    });
  } catch (err) {
    p.log.warn(
      `Behavior rule convergence failed — rules installed but the behavior rule may be stale: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export const rulesCommand = new Command('rules')
  .description('Manage Devflow rules')
  .argument('[action]', 'Action: shadow, unshadow, or list')
  .argument('[name]', 'Rule name (required for shadow/unshadow)')
  .option('--enable', 'Enable rules (install from manifest plugins)')
  .option('--disable', 'Disable rules (remove rules directory)')
  .option('--status', 'Show installed rules with source and shadow status')
  .option('--list', 'List all available rules with install status and shadow state')
  .action(async (action: string | undefined, name: string | undefined, options: RulesOptions) => {
    const { claudeDir } = getInstallTarget();
    const devflowDir = getDevFlowDirectory();
    const rulesTarget = path.join(claudeDir, 'rules', 'devflow');

    // Positional actions dispatch first — flags are not checked when action is given
    if (action) {
      // Union FEATURE_OWNED_RULES (compliance) so shadow/unshadow/list cover feature-managed
      // rules that left the plugin registry but still live in src/assets/rules/ (step 1.5).
      const allRules = [...getAllRuleNames(), ...FEATURE_OWNED_RULES];

      if (action === 'shadow') {
        await handleRuleShadow(name, allRules, devflowDir, rulesTarget);
      } else if (action === 'unshadow') {
        await handleRuleUnshadow(name, allRules, devflowDir);
      } else if (action === 'list') {
        await printRulesList(claudeDir, devflowDir);
      } else {
        p.log.error(`Unknown action: ${action}`);
        p.log.info('Usage: devflow rules <shadow|unshadow|list> [name]');
        process.exit(1);
      }

      return;
    }

    // No positional action — fall through to flag-based handling

    if (options.enable) {
      const backups = await openBackupSessionOrFail({ claudeDir, devflowDir });
      if (backups === null) return;
      await runRulesEnable(claudeDir, devflowDir, backups);

    } else if (options.disable) {
      const backups = await openBackupSessionOrFail({ claudeDir, devflowDir });
      if (backups === null) return;
      const removal = await runWithBackupReport(backups, async () => {
        const outcome = await removeRulesFolder(rulesTarget, backups);

        const manifest = await readManifest(devflowDir);
        if (manifest) {
          manifest.features.rules = false;
          manifest.updatedAt = new Date().toISOString();
          await writeManifest(devflowDir, manifest);
        }
        return outcome;
      });
      switch (removal) {
        case 'kept':
          p.log.warn(`Rules disabled — ${rulesTarget} stays, because it still holds files that devflow did not remove`);
          break;
        case 'refused':
          p.log.warn(`Rules disabled. ${rulesFolderRefusedMessage(rulesTarget)}`);
          break;
        case 'absent':
        case 'removed':
        case 'unlinked':
          p.log.success('Rules disabled — removed rules directory');
          break;
        default: {
          const unreachable: never = removal;
          void unreachable;
        }
      }

    } else if (options.status) {
      let installedFiles: string[] = [];
      try {
        const entries = await fs.readdir(rulesTarget);
        installedFiles = entries.filter(f => f.endsWith('.md'));
      } catch { /* dir doesn't exist */ }

      if (installedFiles.length === 0) {
        p.log.info('No rules installed. Run devflow rules --enable to install.');
        return;
      }

      const ownerMap = buildRulesMap(DEVFLOW_PLUGINS);
      const lines = await Promise.all(
        installedFiles.map(async file => {
          const n = path.basename(file, '.md');
          const shortOwner = resolveRuleOwner(n, ownerMap);
          const shadowFile = path.join(devflowDir, 'rules', `${n}.md`);
          const shadowState = await validateRuleShadow(shadowFile);
          return formatRuleRow(n, shortOwner, shadowState);
        }),
      );
      clackNote(lines.join('\n'), `Installed rules (${installedFiles.length})`);

    } else if (options.list) {
      await printRulesList(claudeDir, devflowDir);

    } else {
      p.log.info('Usage: devflow rules <shadow|unshadow|list> | --enable | --disable | --status | --list');
    }
  });
