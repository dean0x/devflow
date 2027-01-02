import { Command } from 'commander';
import { promises as fs, type Dirent } from 'fs';
import * as path from 'path';
import * as p from '@clack/prompts';
import color from 'picocolors';
import { getDevFlowDirectory } from '../../targets/claude-code/claude-paths.js';
import { getInstallTarget } from '../../targets/claude-code/install-targets.js';
import { getAllSkillNames, skillFolderName, unprefixSkillName, skillOwners, FEATURE_OWNED_SKILLS, WORKFLOW_FOLDER_NAMES } from '../../core/plugins.js';
import { skillsDir } from '../../core/assets.js';
import { DEFAULT_ENTRY_CAP, escapeName } from '../../targets/claude-code/install-backup.js';
import { copyDirectory, validateSkillShadow, type SkillShadowState } from '../../targets/claude-code/installer.js';

/**
 * Check if a directory exists.
 */
async function dirExists(dirPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(dirPath);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

/**
 * Get the shadow directory for a skill.
 */
function getShadowDir(devflowDir: string, skillName: string): string {
  return path.join(devflowDir, 'skills', unprefixSkillName(skillName));
}

/**
 * The directory a new shadow of `bareName` is copied from.
 *
 * D-COMPLIANCE-SHADOW-SOURCE (mirrors seedRuleShadow's Tier-1 skip in rules.ts):
 * a FEATURE_OWNED skill always seeds from the shipped SOURCE. Its installed copy
 * is composed — every `${DEVFLOW_COMPLIANCE_*}` token already replaced with the
 * frameworks of that moment — and a token-free shadow passes through composition
 * byte-identical (C1), so seeding from it would freeze that stamp: a later
 * `devflow compliance --set` could never re-stamp the skill. Every other skill
 * seeds from its installed copy when there is one, else from source.
 */
export function shadowSeedDir(bareName: string, installedDir: string | null): string {
  const sourceDir = path.join(skillsDir(), bareName);
  if ((FEATURE_OWNED_SKILLS as readonly string[]).includes(bareName)) return sourceDir;
  return installedDir ?? sourceDir;
}

/**
 * D-WORKFLOW-SHADOW-REFUSAL: why `devflow skills shadow <name>` refuses a workflow that ships as a
 * skill folder, or null for any other name.
 *
 * A folder installs from the build tree of the machine's exact variant key, with no source
 * directory to copy and no shadow to overlay, so a shadow of its name could never apply. Refusing
 * at the command says so before the user edits a copy that does nothing; the install ignores a
 * shadow that is already there, with a warning, and keeps it.
 *
 * @param folderWorkflows - The target-layer set; the default is the real set.
 */
export function workflowFolderShadowRefusal(
  bareName: string,
  folderWorkflows: ReadonlySet<string> = WORKFLOW_FOLDER_NAMES,
): string | null {
  if (!folderWorkflows.has(bareName)) return null;
  return `${bareName} ships as a skill folder built for the machine's variant, so a shadow cannot replace it. Nothing was shadowed.`;
}

/**
 * Check if a skill has a shadow (personal override).
 */
export async function hasShadow(skillName: string, devflowDir?: string): Promise<boolean> {
  const dir = devflowDir ?? getDevFlowDirectory();
  return dirExists(getShadowDir(dir, skillName));
}

/**
 * Which plugin(s) a user must select to get a skill — rendered for a message.
 *
 * Every declarer, never the first: once install is scoped, the question this
 * answers is "which plugin do I select to keep this?", and a first-wins answer
 * names one plugin out of several that would each do (D-ALL-OWNERS).
 * FEATURE_OWNED skills have no plugin owner at all and say so, because telling
 * a user to select a plugin for `compliance` would send them looking for one
 * that does not exist. Compliance is installed on every machine
 * (D-COMPLIANCE-INSTALL-ALWAYS), so its feature is the whole answer.
 */
function describeOwners(bareName: string, owners?: readonly string[]): string {
  const declarers = owners ?? skillOwners(bareName);
  if (declarers.length === 0) {
    return (FEATURE_OWNED_SKILLS as readonly string[]).includes(bareName)
      ? 'the compliance feature (every install)'
      : 'no plugin';
  }
  return declarers.join(' or ');
}

/** Render the shadow-state display tag for a skill. Exhaustive switch catches new states at compile time. */
function buildSkillShadowTag(shadowState: SkillShadowState): string {
  switch (shadowState) {
    case 'valid':
      return color.green('shadowed');
    case 'missing-skill-md':
      return color.yellow('shadowed — invalid: no SKILL.md');
    case 'none':
      return color.dim('—');
    default: {
      const _exhaustive: never = shadowState;
      void _exhaustive;
      return color.dim('—');
    }
  }
}

/**
 * Run one `devflow skills` action: shadow, unshadow or list.
 *
 * @param folderWorkflows - The workflows that ship as skill folders; the default is the real
 *   set. They count as known skills, `shadow` refuses them, and `list` tags a leftover shadow
 *   of one as ignored. Tests pass a fixture set, because the real set is empty.
 */
export async function runSkillsAction(
  action: string,
  name: string | undefined,
  folderWorkflows: ReadonlySet<string> = WORKFLOW_FOLDER_NAMES,
): Promise<void> {
  const devflowDir = getDevFlowDirectory();
  const { claudeDir } = getInstallTarget();
  // Union FEATURE_OWNED_SKILLS (compliance) so shadow/unshadow/list cover feature-managed
  // skills that left the plugin registry but still live in src/assets/skills/ (step 1.5).
  const allSkills = [...getAllSkillNames(folderWorkflows), ...FEATURE_OWNED_SKILLS];

  if (action === 'shadow') {
    if (!name) {
      p.log.error('Skill name required. Usage: devflow skills shadow <name>');
      p.log.info(`Available skills: ${allSkills.join(', ')}`);
      process.exit(1);
    }

    // Accept both bare and prefixed input
    const bareName = unprefixSkillName(name);

    const refusal = workflowFolderShadowRefusal(bareName, folderWorkflows);
    if (refusal !== null) {
      p.log.error(refusal);
      process.exit(1);
    }

    if (!allSkills.includes(bareName)) {
      p.log.error(`Unknown skill: ${bareName}`);
      p.log.info(`Available skills: ${allSkills.join(', ')}`);
      process.exit(1);
    }

    const installedSkillDir = path.join(claudeDir, 'skills', skillFolderName(bareName));
    const installed = await dirExists(installedSkillDir);

    // A skill outside the current selection is not installed, and that is no
    // longer a reason to refuse: skills are plugin-scoped now, so "not
    // installed" is an ordinary state for a registry skill nobody selected.
    // The shadow is seeded from the shipped source instead and reported as
    // DORMANT — it exists, it is preserved by every future install, and it
    // applies to nothing until the plugin that uses it is selected.
    const seedDir = shadowSeedDir(bareName, installed ? installedSkillDir : null);
    if (!await dirExists(seedDir)) {
      p.log.error(`No source for ${bareName} — reinstall devflow, then try again.`);
      process.exit(1);
    }

    const shadowDir = getShadowDir(devflowDir, bareName);
    if (await dirExists(shadowDir)) {
      p.log.info(`${bareName} is already shadowed`);
      return;
    }

    // Create shadow directory (unprefixed) and copy original as reference backup
    await fs.mkdir(path.join(devflowDir, 'skills'), { recursive: true, mode: 0o700 });
    await copyDirectory(seedDir, shadowDir, undefined, undefined, { name: bareName, warn: message => p.log.warn(message) });

    p.log.success(`Shadowed ${color.cyan(bareName)}`);
    if (!installed) {
      p.log.warn(
        `Shadow for ${bareName} is inactive — the plugin that uses it is not selected. ` +
        `Run devflow init and select ${describeOwners(bareName)} to apply it.`,
      );
    }
    p.log.info(`Edit ${color.dim(path.join(shadowDir, 'SKILL.md'))} then run devflow init to apply.`);
  } else if (action === 'unshadow') {
    const listHint = 'Run npx devflow-kit skills list to see skill shadows.';
    if (name === undefined) {
      p.log.error('Skill name required. Usage: devflow skills unshadow <name>');
      p.log.info(listHint);
      process.exit(1);
    }

    const bareName = unprefixSkillName(name);
    // Latin-1 preserves every name byte, so an invalid UTF-8 name cannot match by substitution.
    const requested = Buffer.from(bareName).toString('latin1');
    const shadowsRoot = path.join(devflowDir, 'skills');
    let shadow: Dirent | undefined;
    let opened = false;
    try {
      const dir = await fs.opendir(shadowsRoot, { encoding: 'latin1' });
      opened = true;
      try {
        for (let count = 0; count <= DEFAULT_ENTRY_CAP; count++) {
          const entry = await dir.read();
          if (entry === null) break;
          if (count === DEFAULT_ENTRY_CAP) {
            throw Object.assign(new Error('Too many shadow entries'), { code: 'shadow-entry-limit' });
          }
          if (entry.name === requested && (entry.isDirectory() || entry.isSymbolicLink())) {
            shadow = entry;
            break;
          }
        }
      } finally {
        await dir.close();
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (opened || code !== 'ENOENT') {
        p.log.error(`Could not read skill shadows at ${escapeName(shadowsRoot)} (${code ?? 'unknown error'}).`);
        process.exit(1);
      }
    }

    if (shadow === undefined) {
      if (allSkills.includes(bareName)) {
        p.log.info(`${bareName} is not shadowed`);
        return;
      }
      p.log.error(`No skill shadow named "${escapeName(name)}". ${listHint}`);
      process.exit(1);
    }

    const shadowPath = path.join(shadowsRoot, bareName);
    if (shadow.isSymbolicLink()) {
      await fs.unlink(shadowPath);
    } else {
      await fs.rm(shadowPath, { recursive: true, force: true });
    }

    p.log.success(`Unshadowed ${color.cyan(escapeName(bareName))}`);
    p.log.info('Run devflow init to restore Devflow\'s version.');
  } else if (action === 'list') {
    const shadowsRoot = path.join(devflowDir, 'skills');

    // Collect shadow dirs that exist
    let shadowDirNames: string[] = [];
    try {
      const entries = await fs.readdir(shadowsRoot, { withFileTypes: true });
      shadowDirNames = entries.filter(e => e.isDirectory()).map(e => e.name);
    } catch { /* skills dir absent — no shadows */ }
    const shadowDirSet = new Set(shadowDirNames);
    const knownSkillSet = new Set(allSkills);

    // L3: every skill's declarers, resolved ONCE into a map before any row is
    // rendered. Calling skillOwners() inside the row loop would walk the whole
    // registry per skill for an answer that does not change between rows.
    const ownersBySkill = new Map(allSkills.map(skill => [skill, skillOwners(skill)]));

    // Build rows in parallel; short-circuit validateSkillShadow for skills with no shadow dir
    const knownResults = await Promise.all(
      allSkills.map(async (skill) => {
        const shadowState: SkillShadowState = shadowDirSet.has(skill)
          ? await validateSkillShadow(path.join(shadowsRoot, skill))
          : 'none';
        const installed = await dirExists(path.join(claudeDir, 'skills', skillFolderName(skill)));
        return { skill, shadowState, installed };
      }),
    );

    const rows: string[] = knownResults.map(({ skill, shadowState, installed }) => {
      // Skills are plugin-scoped, so "which plugin do I select to keep this?"
      // is the question the list has to answer — and for a skill that is not
      // installed it is the only useful thing the row can say.
      const provenance = installed
        ? color.dim(`installed because: ${describeOwners(skill, ownersBySkill.get(skill))}`)
        : color.dim(`not installed — provided by: ${describeOwners(skill, ownersBySkill.get(skill))}`);
      // A shadow of a skill folder is kept but never applied (D-WORKFLOW-SHADOW-REFUSAL).
      const tag = workflowFolderShadowRefusal(skill, folderWorkflows) !== null && shadowState !== 'none'
        ? color.yellow('shadow ignored — skill folder')
        : buildSkillShadowTag(shadowState);
      return `  ${color.cyan(skill.padEnd(28))} ${tag.padEnd(20)} ${provenance}`;
    });

    // Orphan shadows: in ~/.devflow/skills/ but not a known skill
    for (const dirName of shadowDirNames) {
      if (!knownSkillSet.has(dirName)) {
        rows.push(`  ${color.yellow(dirName.padEnd(28))} ${color.yellow('unknown skill')}`);
      }
    }

    const shadowedCount = knownResults.filter(r => r.shadowState !== 'none').length;
    const installedCount = knownResults.filter(r => r.installed).length;
    p.note(
      rows.join('\n'),
      `Skills (${allSkills.length} known, ${installedCount} installed, ${shadowedCount} shadowed)`,
    );
  } else {
    p.log.error(`Unknown action: ${action}`);
    p.log.info('Usage: devflow skills <shadow|unshadow|list> [name]');
    process.exit(1);
  }
}

export const skillsCommand = new Command('skills')
  .description('Manage skill overrides (shadow/unshadow/list)')
  .argument('<action>', 'Action: shadow, unshadow, or list')
  .argument('[name]', 'Skill name (required for shadow/unshadow)')
  .action((action: string, name: string | undefined) => runSkillsAction(action, name));
