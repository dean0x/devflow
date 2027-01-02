import { Command } from 'commander';
import * as path from 'path';
import * as p from '@clack/prompts';
import color from 'picocolors';
import { getClaudeDirectory, getDevFlowDirectory, getManagedSettingsPath } from '../../targets/claude-code/claude-paths.js';
import { readManifest, syncManifestFeature } from '../../core/manifest.js';
import {
  applyUserSecurityDenyList,
  stripUserDenyList,
  detectDenyState,
  DEVFLOW_HISTORICAL_DENY,
  removeManagedSettings,
  hasDevflowDenyEntries,
  readManagedSettings,
  type ManagedRemovalApproval,
  installManagedSettings,
  loadTemplateDenyEntries,
  stripUserSecurityDenyList,
} from '../../targets/claude-code/post-install.js';
import { readSettingsForUpdate, readSettingsFile, writeSettingsFileAtomic } from '../../core/fs-atomic.js';
import { promises as fs } from 'fs';
import { getPackageRoot } from '../../core/paths.js';
import { limitHere } from '../../core/windows-limits.js';

interface SecurityOptions {
  status?: boolean;
  enable?: boolean;
  managed?: boolean;
  user?: boolean;
  disable?: boolean;
}

// ─── Pure helpers ─────────────────────────────────────────────────────────────

/**
 * Count deny entries in a parsed settings JSON string.
 * Returns 0 on parse error or when no deny array is present.
 */
export function countDenyEntries(settingsJson: string): number {
  try {
    const obj = JSON.parse(settingsJson) as Record<string, unknown>;
    const rawDeny = (obj.permissions as Record<string, unknown> | undefined)?.deny;
    return Array.isArray(rawDeny) ? rawDeny.length : 0;
  } catch {
    return 0;
  }
}

// ─── Command ──────────────────────────────────────────────────────────────────

/**
 * What removing the Devflow deny list from managed settings did. Carries the
 * path it acted on so every caller can name the file in its message.
 */
export type ManagedDenyRemoval =
  | { kind: 'removed'; path: string }
  /** No managed file, or a platform with no managed settings location. */
  | { kind: 'absent' }
  | { kind: 'unreadable'; path: string }
  /** The file holds no Devflow entry. */
  | { kind: 'no-devflow-entries'; path: string }
  /** The file holds Devflow entries and the write/delete was refused (e.g. EACCES
   *  outside a TTY, or the user declined sudo). Never thrown. */
  | { kind: 'failed'; path: string };

/**
 * Remove the Devflow deny list from the managed settings file — the ONE
 * implementation `devflow security --disable` and `devflow init --security none`
 * share, so "none" means none in every location (#378).
 *
 * Check for Devflow entries before the removal. A failed update returns `failed`
 * so the caller can report it.
 *
 * `managedPath` is the injectable seam for tests (see removeManagedSettings);
 * production callers omit it and get the platform path.
 */
export async function removeManagedDenyList(
  rootDir: string,
  verbose: boolean,
  managedPath?: string,
  approval: ManagedRemovalApproval = true,
): Promise<ManagedDenyRemoval> {
  const read = await readManagedSettings(managedPath);
  if (!read.ok) return read.error.kind === 'unsupported'
    ? { kind: 'absent' } : { kind: 'unreadable', path: read.error.path };
  const file = read.value;
  if (file.kind === 'absent') return { kind: 'absent' };
  if (!hasDevflowDenyEntries(file.settings.permissions?.deny ?? [])) {
    return { kind: 'no-devflow-entries', path: file.path };
  }
  const removed = await removeManagedSettings(rootDir, verbose, file.path, approval);
  return { kind: removed ? 'removed' : 'failed', path: file.path };
}

/**
 * The user-facing line for a ManagedDenyRemoval. Pure.
 *
 * Both commands can show this line. Name the file so the user can check it.
 */
export function describeManagedDenyRemoval(
  outcome: ManagedDenyRemoval,
): { level: 'info' | 'warn'; text: string } {
  switch (outcome.kind) {
    case 'removed':
      return { level: 'info', text: `Security deny list removed from managed settings (${outcome.path})` };
    case 'absent':
      return { level: 'info', text: 'No managed settings to remove' };
    case 'no-devflow-entries':
      return { level: 'warn', text: 'Managed settings file exists but contains no Devflow deny entries — skipping' };
    case 'unreadable':
      return { level: 'warn', text: `Could not check managed settings (${outcome.path}). The file stays unchanged.` };
    case 'failed':
      return {
        level: 'warn',
        text:
          `Could not remove the Devflow deny list from managed settings (${outcome.path}). ` +
          'If the file needs admin rights, run this command in an interactive terminal and accept the sudo prompt. ' +
          `An administrator can also remove the Devflow entries from permissions.deny in ${outcome.path}.`,
      };
  }
}

export const securityCommand = new Command('security')
  .description('Manage the security deny list (permissions.deny in Claude Code settings)')
  .option('--status', 'Show current deny list state and entry counts')
  .option('--enable', 'Install the deny list (use --managed or --user to select location)')
  .option('--managed', 'Target system-level managed settings (requires sudo on some platforms)')
  .option('--user', 'Target ~/.claude/settings.json (default)')
  .option('--disable', 'Remove the deny list from all locations')
  .addHelpText('after', '\nExamples:\n  $ devflow security --status\n  $ devflow security --enable\n  $ devflow security --enable --managed\n  $ devflow security --disable')
  .action(async (options: SecurityOptions) => {
    const managedLimit = limitHere('managed');
    if (managedLimit && !options.status && options.enable && options.managed) {
      p.log.error(managedLimit);
      process.exitCode = 1;
      return;
    }

    const claudeDir = getClaudeDirectory();
    const devflowDir = getDevFlowDirectory();
    const userSettingsPath = path.join(claudeDir, 'settings.json');
    const rootDir = getPackageRoot();

    // ── Load current state ──────────────────────────────────────────────────
    let userSettingsJson: string | null = null;
    if (!options.status && (options.enable || options.disable)) {
      const checkedSettings = await readSettingsForUpdate(userSettingsPath, { beforeChanges: true });
      if (!checkedSettings.ok) {
        p.log.error(checkedSettings.error);
        process.exitCode = 1;
        return;
      }
      userSettingsJson = checkedSettings.text;
    } else {
      try { userSettingsJson = await readSettingsFile(userSettingsPath); } catch { /* absent */ }
    }

    let managedPath: string | null = null;
    let managedExists = false;
    let managedContentJson: string | null = null;
    try {
      managedPath = getManagedSettingsPath();
      managedContentJson = await fs.readFile(managedPath, 'utf-8');
      managedExists = true;
    } catch { /* absent or unsupported platform */ }

    const detected = detectDenyState(userSettingsJson, managedExists, managedContentJson);

    // Default (no flag) → show Usage note (mirrors memory.ts:242-253 incumbent pattern)
    if (!options.enable && !options.disable && !options.status) {
      p.note(
        `${color.cyan('devflow security --status')}           Show current deny list state\n` +
        `${color.cyan('devflow security --enable')}           Install deny list (user settings)\n` +
        `${color.cyan('devflow security --enable --managed')} Install deny list (managed settings)\n` +
        `${color.cyan('devflow security --disable')}          Remove the deny list from all locations`,
        'Usage',
      );
      return;
    }

    // ── --status ────────────────────────────────────────────────────────────
    if (options.status) {
      if (managedLimit) p.log.info(managedLimit);
      const both = detected.user && detected.managed;

      if (!detected.user && !detected.managed) {
        p.log.info('Security deny list: ' + color.dim('none (not installed)'));
      } else {
        if (detected.user) {
          const count = userSettingsJson ? countDenyEntries(userSettingsJson) : 0;
          p.log.info(`Security deny list: ${color.green('installed')} in user settings (${count} entries)`);
          p.log.info(`  Location: ${color.dim(userSettingsPath)}`);
        }
        if (detected.managed && managedPath) {
          const count = managedContentJson ? countDenyEntries(managedContentJson) : 0;
          p.log.info(`Security deny list: ${color.green('installed')} in managed settings (${count} entries)`);
          p.log.info(`  Location: ${color.dim(managedPath)}`);
        }
        if (both) {
          p.log.warn('Deny list found in BOTH locations. Run --disable and --enable to consolidate.');
        }
      }

      if (detected.unknown) {
        p.log.warn('Could not check the deny list in one or more settings files');
      }

      // Show manifest mode if available
      const manifest = await readManifest(devflowDir);
      if (manifest?.features.security) {
        p.log.info(`Manifest mode: ${color.dim(manifest.features.security)}`);
      }

      return;
    }

    // ── --enable ────────────────────────────────────────────────────────────
    if (options.enable) {
      const useManaged = options.managed === true;
      const targetMode = useManaged ? 'managed' : 'user';

      const templateDeny = await loadTemplateDenyEntries(rootDir);
      if (templateDeny.length === 0) {
        p.log.error('Could not load deny list template — no entries to install');
        return;
      }

      if (targetMode === 'managed') {
        // Add to managed first, verify, then strip from user
        const managed = await installManagedSettings(rootDir, true);
        if (!managed) {
          p.log.error('Managed settings write failed — re-run without --managed to use user settings');
          return;
        }
        p.log.success('Security deny list written to managed settings');

        // Strip from user settings (self-heal) — adopts canonical stripUserSecurityDenyList (SF9)
        const stripResult = await stripUserSecurityDenyList(userSettingsPath);
        if (stripResult && stripResult.removed.length > 0) {
          p.log.info(`Removed ${stripResult.removed.length} entries from user settings (now in managed)`);
        }

      } else {
        // User mode: merge into ~/.claude/settings.json, converging retired entries
        const { json } = await applyUserSecurityDenyList(userSettingsPath, templateDeny);
        const count = countDenyEntries(json);
        p.log.success(`Security deny list applied to user settings (${count} entries)`);
        p.log.info(`  Location: ${color.dim(userSettingsPath)}`);
      }

      await syncManifestFeature(devflowDir, 'security', targetMode);

      return;
    }

    // ── --disable ───────────────────────────────────────────────────────────
    if (options.disable) {
      // User settings: must be parseable to strip — hard fail if not
      if (userSettingsJson !== null) {
        try {
          JSON.parse(userSettingsJson);
        } catch {
          p.log.error(
            'settings.json is unparseable — cannot safely remove the deny list. ' +
            'Fix the JSON syntax manually and re-run.',
          );
          process.exit(1);
        }

        const { json: stripped, removed } = stripUserDenyList(userSettingsJson, DEVFLOW_HISTORICAL_DENY);
        if (removed.length > 0) {
          await writeSettingsFileAtomic(userSettingsPath, stripped);
          p.log.success(`Removed ${removed.length} entries from user settings:`);
          for (const entry of removed) {
            p.log.info(`  ${color.dim(entry)}`);
          }
        } else {
          p.log.info('No Devflow deny entries found in user settings');
        }
      }

      // Managed settings: the shared removal (parse-safe gate, never throws — SF5;
      // a throw here would skip the manifest sync below after user settings were
      // already stripped).
      const managedMsg = describeManagedDenyRemoval(await removeManagedDenyList(rootDir, false));
      if (managedMsg.level === 'warn') p.log.warn(managedMsg.text);
      else p.log.info(managedMsg.text);

      await syncManifestFeature(devflowDir, 'security', 'none');

      return;
    }
  });
