import { Command } from 'commander';
import * as p from '@clack/prompts';
import color from 'picocolors';
import {
  allProfilePaths,
  detectPlatform,
  getSafeDeleteInfo,
  hasSafeDelete,
  safeDeleteTargets,
  type SafeDeleteTarget,
} from '../../core/safe-delete.js';
import {
  combineSafeDeleteStates,
  readSafeDeleteState,
  removeSafeDelete,
  safeDeleteBlockVersion,
  setUpSafeDelete,
  type SafeDeleteState,
} from '../../core/safe-delete-install.js';

/**
 * Status of the safe-delete block over all startup files that need it.
 *
 * - 'installed' — every file has the block at its current version
 * - 'partial'   — some files have the block and some do not
 * - 'outdated'  — every file has the block, and one or more are at an older version
 * - 'absent'    — no file has the block
 * - 'unknown'   — no shell with a known startup file was found, or no file can be read
 */
export type SafeDeleteStatus = 'installed' | 'partial' | 'outdated' | 'absent' | 'unknown';

export interface SafeDeleteProfileStatus extends SafeDeleteTarget {
  readonly state: SafeDeleteState;
}

/** Read the safe-delete block of the user's own shell and of the shell that Claude Code uses. */
export async function getSafeDeleteStatus(): Promise<{
  status: SafeDeleteStatus;
  profiles: SafeDeleteProfileStatus[];
}> {
  const profiles = await Promise.all(safeDeleteTargets().map(
    async target => ({ ...target, state: await readSafeDeleteState(target.profilePath, target.shell) }),
  ));
  return { status: overallStatus(profiles.map(profile => profile.state)), profiles };
}

function overallStatus(states: readonly SafeDeleteState[]): SafeDeleteStatus {
  if (states.every(state => state === 'unreadable')) return 'unknown';
  const combined = combineSafeDeleteStates(states);
  if (combined === 'current') return 'installed';
  if (combined === 'missing') return 'absent';
  return states.includes('missing') || states.includes('unreadable') ? 'partial' : 'outdated';
}

const STATUS_LABEL: Readonly<Record<SafeDeleteStatus, string>> = {
  installed: color.green('installed'),
  partial: color.yellow('partly installed'),
  outdated: color.yellow('outdated (upgrade available)'),
  absent: color.dim('absent'),
  unknown: color.dim('unknown'),
};

const STATE_LABEL: Readonly<Record<SafeDeleteState, string>> = {
  current: 'installed',
  outdated: 'outdated',
  missing: 'absent',
  unreadable: 'cannot read the file',
};

function readerOf(target: SafeDeleteTarget): string {
  if (!target.claudeCode) return `Your terminal (${target.shell})`;
  return target.terminal
    ? `Your terminal and Claude Code sessions (${target.shell})`
    : `Claude Code sessions (${target.shell})`;
}

/** Say it when no startup file can carry the function into a Claude Code session. */
function warnIfClaudeCodeIsNotCovered(targets: readonly SafeDeleteTarget[]): void {
  if (targets.some(target => target.claudeCode)) return;
  p.log.warn(process.platform === 'win32'
    ? 'Claude Code sessions: not covered. On Windows, safe-delete works only in your own PowerShell 7 terminal.'
    : 'Claude Code sessions: not covered. No zsh or bash was found.');
}

interface SafeDeleteOptions {
  enable?: boolean;
  disable?: boolean;
  status?: boolean;
}

export const safeDeleteCommand = new Command('safe-delete')
  .description('Enable or disable the safe-delete shell function (routes rm → trash)')
  .option('--enable', 'Install safe-delete (on Windows, only for your own PowerShell 7 terminal)')
  .option('--disable', 'Remove safe-delete shell function')
  .option('--status', 'Show current safe-delete state')
  .action(async (options: SafeDeleteOptions) => {
    const hasFlag = options.enable || options.disable || options.status;
    if (!hasFlag) {
      // No flag → show usage (matches ambient/memory/hud/decisions pattern)
      p.note(
        `${color.cyan('devflow safe-delete --enable')}   Install safe-delete shell function\n` +
        `${color.cyan('devflow safe-delete --disable')}  Remove safe-delete shell function\n` +
        `${color.cyan('devflow safe-delete --status')}   Show current safe-delete state`,
        'Usage',
      );
      return;
    }

    if (options.status) {
      const { status, profiles } = await getSafeDeleteStatus();

      p.log.info(`Safe-delete: ${STATUS_LABEL[status]}`);
      for (const profile of profiles) {
        p.log.info(`${readerOf(profile)}: ${STATE_LABEL[profile.state]} ${color.dim(profile.profilePath)}`);
      }
      warnIfClaudeCodeIsNotCovered(profiles);

      if (status === 'outdated' || status === 'partial') {
        p.log.info(color.dim('Run devflow safe-delete --enable to complete the setup'));
      }
      return;
    }

    if (options.enable) {
      const platform = detectPlatform();
      const targets = safeDeleteTargets();

      if (targets.length === 0) {
        p.log.warn('Cannot find a shell that safe-delete supports');
        p.log.info(color.dim(platform === 'windows'
          ? 'Install PowerShell 7 to use safe-delete in your own terminal.'
          : 'Set $SHELL and retry, or add the safe-delete function manually'));
        return;
      }

      // Check trash CLI availability (Windows always has Recycle Bin)
      if (platform !== 'windows' && !hasSafeDelete(platform)) {
        const info = getSafeDeleteInfo(platform);
        p.log.warn(`safe-delete requires a trash CLI — not found`);
        p.log.info(color.dim(`Install with: ${info.installHint ?? 'see your package manager'}`));
        p.log.info(color.dim('Then retry: devflow safe-delete --enable'));
        return;
      }

      const changes = await setUpSafeDelete(targets, getSafeDeleteInfo(platform).command);
      for (const change of changes) {
        const file = color.dim(change.profilePath);
        switch (change.kind) {
          case 'installed':
            p.log.success(`Safe-delete installed in ${file}`);
            break;
          case 'upgraded':
            p.log.success(`Safe-delete upgraded to v${safeDeleteBlockVersion(change.shell, process.platform)} in ${file}`);
            break;
          case 'current':
            p.log.info(`Safe-delete already installed at the current version in ${file} — no change`);
            break;
          case 'failed':
            p.log.error(`Could not change ${file}: ${change.reason}`);
            break;
          default: {
            const _exhaustive: never = change;
            return _exhaustive;
          }
        }
      }
      warnIfClaudeCodeIsNotCovered(targets);

      if (changes.some(change => change.kind === 'failed')) process.exitCode = 1;
      if (changes.some(change => change.kind === 'installed' || change.kind === 'upgraded')) {
        p.log.info(color.dim(platform === 'windows'
          ? 'Restart your PowerShell 7 terminal.'
          : 'Restart your shell, and start a new Claude Code session'));
      }
      return;
    }

    if (options.disable) {
      const removals = await removeSafeDelete(allProfilePaths());
      for (const removal of removals) {
        const file = color.dim(removal.profilePath);
        if (removal.kind === 'removed') {
          p.log.success(`Safe-delete removed from ${file}`);
        } else {
          p.log.error(`Could not change ${file}: ${removal.reason}`);
          process.exitCode = 1;
        }
      }
      if (removals.length === 0) p.log.info('Safe-delete is not installed — nothing to remove');
      return;
    }
  });
