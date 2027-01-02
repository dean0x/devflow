import { Command } from 'commander';
import { readSettingsForUpdate, readSettingsFile } from '../../core/fs-atomic.js';
import * as path from 'node:path';
import * as p from '@clack/prompts';
import color from 'picocolors';
import { getDevFlowDirectory } from '../../targets/claude-code/claude-paths.js';
import { matchesScriptCommand, scriptCommand } from '../../targets/claude-code/hooks.js';
import type { Result } from '../../core/evidence-policy.js';
import { syncManifestFeature } from '../../core/manifest.js';
import { getInstallTarget, writeTargetSettings } from '../../targets/claude-code/install-targets.js';
import { readUserDenySettings } from '../../targets/claude-code/post-install.js';
import {
  HUD_COMPONENTS,
  loadConfig,
  saveConfig,
} from '../../hud/config.js';

interface StatusLine {
  type: string;
  command: string;
}

interface Settings {
  statusLine?: StatusLine;
  [key: string]: unknown;
}

interface HudOptions {
  status?: boolean;
  detail?: boolean;
  forecast?: boolean;
  enable?: boolean;
  disable?: boolean;
}

/**
 * Add the HUD statusLine to settings JSON.
 * Idempotent — returns unchanged JSON if HUD already set.
 * Upgrades devflow's legacy statusline.sh to hud.sh automatically; a statusLine
 * that is not devflow's is returned unchanged (D-HUD-EXACT-OWNER).
 */
export function addHudStatusLine(
  settingsJson: string,
  devflowDir: string,
): string {
  const settings: Settings = JSON.parse(settingsJson);
  const hudCommand = scriptCommand(path.join(devflowDir, 'scripts', 'hud.sh'));

  // Already pointing to this exact HUD — nothing to do
  if (settings.statusLine?.command === hudCommand) {
    return settingsJson;
  }

  // If there's a non-Devflow statusLine, don't overwrite (caller should check first)
  if (settings.statusLine && !isDevFlowStatusLine(settings.statusLine)) {
    return settingsJson;
  }

  settings.statusLine = {
    type: 'command',
    command: hudCommand,
  };

  return JSON.stringify(settings, null, 2) + '\n';
}

/**
 * Remove the HUD statusLine from settings JSON.
 * Idempotent — returns unchanged JSON if statusLine not present or not Devflow.
 */
export function removeHudStatusLine(settingsJson: string, platform = process.platform, devflowDir?: string): string {
  const settings: Settings = JSON.parse(settingsJson);

  if (!settings.statusLine) {
    return settingsJson;
  }

  // Only remove if it's a Devflow HUD/statusline
  if (!isDevFlowStatusLine(settings.statusLine, platform, devflowDir)) {
    return settingsJson;
  }

  delete settings.statusLine;

  return JSON.stringify(settings, null, 2) + '\n';
}

/**
 * Check if the statusLine in settings JSON points to the Devflow HUD.
 */
export function hasHudStatusLine(settingsJson: string): boolean {
  const settings: Settings = JSON.parse(settingsJson);
  if (!settings.statusLine) return false;
  return isDevFlowStatusLine(settings.statusLine);
}

/**
 * The statusLine command endings devflow has ever written: the HUD, and the
 * pre-HUD `statusline.sh` it replaced.
 */
const DEVFLOW_STATUSLINE_SUFFIXES = [
  '/.devflow/scripts/hud.sh',
  '/.devflow/scripts/statusline.sh',
] as const;

/**
 * Check if an existing statusLine belongs to Devflow (HUD or legacy statusline).
 *
 * D-HUD-EXACT-OWNER: a statusLine is devflow's only when its command ends in
 * `/.devflow/scripts/hud.sh` or the legacy `/.devflow/scripts/statusline.sh`, under
 * any parent directory — so installs from the custom-directory and local-scope era
 * are still recognised. A bare `statusline.sh` (the Claude Code docs' own example,
 * `~/.claude/statusline.sh`) or a path that merely contains a `devflow` segment is
 * the user's (remove or replace only what devflow provably wrote).
 * A quoted Windows command uses the path check in `matchesScriptCommand` and has no arguments.
 * A hand-edited command that is not a string is the user's.
 *
 * Every caller converges through this one predicate: `addHudStatusLine` (init's
 * settings pass with the HUD on, `init --hud-only`, `hud --enable`),
 * `removeHudStatusLine` (init's settings pass with `--no-hud`, `hud --disable`,
 * uninstall's `runCleanupPhase`), and `hasHudStatusLine` / `hasNonDevFlowStatusLine`
 * (`hud --enable`, `hud --status`).
 */
function isDevFlowStatusLine(statusLine: StatusLine, platform = process.platform, devflowDir?: string): boolean {
  return matchesScriptCommand(statusLine.command, DEVFLOW_STATUSLINE_SUFFIXES, platform, devflowDir);
}

/**
 * Check if an existing statusLine belongs to a non-Devflow tool.
 */
export function hasNonDevFlowStatusLine(settingsJson: string): boolean {
  const settings: Settings = JSON.parse(settingsJson);
  if (!settings.statusLine?.command) return false;
  return !isDevFlowStatusLine(settings.statusLine);
}

type CheckedSettings = Result<string | null, string>;

/** Enable adds a key, so the file must hold a JSON object. The shape of the deny list does not matter here. */
async function checkEnableSettings(settingsPath: string): Promise<CheckedSettings> {
  const read = await readUserDenySettings(settingsPath);
  if (read.ok) return { ok: true, value: read.value?.json ?? null };
  if (read.error.kind === 'invalid-settings') return { ok: true, value: read.error.json };
  return { ok: false, error: `${read.error.message} No change was made.` };
}

async function checkDisableSettings(settingsPath: string): Promise<CheckedSettings> {
  const read = await readSettingsForUpdate(settingsPath, { beforeChanges: true });
  return read.ok ? { ok: true, value: read.text } : read;
}

/**
 * Build a fresh Commander Command for the `hud` subcommand.
 * Exported for tests that need per-test isolation without resorting to
 * Commander's private `_optionValues` field.
 */
export function createHudCommand(): Command {
  return new Command('hud')
  .description('Configure the HUD (status line)')
  .option('--status', 'Show current HUD config')
  .option('--detail', 'Show tool/agent descriptions in HUD')
  .option('--no-detail', 'Hide tool/agent descriptions')
  .option('--forecast', 'Show the week quota forecast')
  .option('--no-forecast', 'Hide the week quota forecast')
  .option('--enable', 'Enable HUD in settings')
  .option('--disable', 'Disable HUD (remove statusLine)')
  .action(async (options: HudOptions) => {
    const hasFlag =
      options.status ||
      options.enable ||
      options.disable ||
      options.detail !== undefined ||
      options.forecast !== undefined;
    if (!hasFlag) {
      p.intro(color.bgCyan(color.white(' HUD ')));
      p.note(
        `${color.cyan('devflow hud --detail')}      Show tool/agent descriptions\n` +
          `${color.cyan('devflow hud --no-detail')}   Hide tool/agent descriptions\n` +
          `${color.cyan('devflow hud --forecast')}    Show the week quota forecast\n` +
          `${color.cyan('devflow hud --no-forecast')} Hide the week quota forecast\n` +
          `${color.cyan('devflow hud --status')}      Show current config\n` +
          `${color.cyan('devflow hud --enable')}      Enable HUD in settings\n` +
          `${color.cyan('devflow hud --disable')}     Remove HUD from settings`,
        'Usage',
      );
      p.note(
        `${HUD_COMPONENTS.length} components: ${HUD_COMPONENTS.join(', ')}`,
        'Components',
      );
      p.outro(color.dim('Toggle with --enable / --disable'));
      return;
    }

    if (options.status) {
      const config = loadConfig();
      p.intro(color.bgCyan(color.white(' HUD Status ')));
      p.note(
        `${color.dim('Enabled:')}    ${config.enabled ? color.green('yes') : color.dim('no')}\n` +
          `${color.dim('Detail:')}     ${config.detail ? color.green('on') : color.dim('off')}\n` +
          `${color.dim('Forecast:')}   ${config.forecast ? color.green('on') : color.dim('off')}\n` +
          `${color.dim('Components:')} ${HUD_COMPONENTS.length}`,
        'Current config',
      );

      // Check settings.json
      const { settingsPath } = getInstallTarget();
      try {
        const content = await readSettingsFile(settingsPath);
        const enabled = hasHudStatusLine(content);
        p.log.info(
          `Status line: ${enabled ? color.green('enabled') : color.dim('disabled')}`,
        );
      } catch {
        p.log.info(`Status line: ${color.dim('no settings.json found')}`);
      }
      return;
    }

    const { settingsPath } = getInstallTarget();
    let checkedText: string | null = null;
    if (options.enable || options.disable) {
      const checkedSettings = options.enable ? await checkEnableSettings(settingsPath) : await checkDisableSettings(settingsPath);
      if (!checkedSettings.ok) {
        p.log.error(checkedSettings.error);
        process.exitCode = 1;
        return;
      }
      checkedText = checkedSettings.value;
    }

    if (options.detail !== undefined || options.forecast !== undefined) {
      const config = loadConfig();
      saveConfig({
        ...config,
        detail: options.detail ?? config.detail,
        forecast: options.forecast ?? config.forecast,
      });
      if (options.detail !== undefined) {
        p.log.success(`HUD detail ${options.detail ? 'enabled' : 'disabled'}`);
      }
      if (options.forecast !== undefined) {
        p.log.success(`HUD forecast ${options.forecast ? 'enabled' : 'disabled'}`);
      }
    }

    if (options.enable) {
      const devflowDir = getDevFlowDirectory();
      let settingsContent = checkedText ?? '{}';

      // Ensure statusLine is registered (idempotent — adds only if missing).
      // This runs unconditionally so a missing statusLine is repaired even when
      // config already says enabled (@D2 symmetric self-heal with --disable).
      if (!hasHudStatusLine(settingsContent)) {
        // Check for non-Devflow statusLine
        if (hasNonDevFlowStatusLine(settingsContent)) {
          const settings = JSON.parse(settingsContent) as Settings;
          p.log.warn(
            `Existing statusLine found: ${color.dim(settings.statusLine?.command ?? 'unknown')}`,
          );
          if (process.stdin.isTTY) {
            const overwrite = await p.confirm({
              message:
                'Replace existing statusLine with Devflow HUD?',
              initialValue: false,
            });
            if (p.isCancel(overwrite) || !overwrite) {
              p.log.info('HUD not enabled — existing statusLine preserved');
              return;
            }
            // User confirmed: clear the non-Devflow statusLine so
            // addHudStatusLine can write the Devflow HUD. The guard inside
            // addHudStatusLine protects callers that haven't confirmed yet;
            // this call site has confirmed, so clear the field first.
            const confirmed = JSON.parse(settingsContent) as Settings;
            delete confirmed.statusLine;
            settingsContent = JSON.stringify(confirmed, null, 2) + '\n';
          } else {
            p.log.info(
              'Non-interactive mode — skipping (existing statusLine would be overwritten)',
            );
            return;
          }
        }

        const updated = addHudStatusLine(settingsContent, devflowDir);
        await writeTargetSettings(settingsPath, updated);
      }

      // Always update config and sync manifest — removing the already-enabled
      // early-return makes --enable self-healing symmetric with --disable.
      // @D2 a drifted manifest (hud=false when config says enabled) is repaired
      // on --enable without requiring a disable/re-enable cycle.
      const config = loadConfig();
      const wasEnabled = config.enabled;
      if (!wasEnabled) {
        saveConfig({ ...config, enabled: true });
      }

      await syncManifestFeature(devflowDir, 'hud', true);

      if (wasEnabled) {
        p.log.info('HUD already enabled');
      } else {
        p.log.success('HUD enabled');
        p.log.info(color.dim('Restart Claude Code to see the HUD'));
      }
    }

    if (options.disable) {
      const config = loadConfig();
      const wasEnabled = config.enabled;

      const windows = process.platform === 'win32';
      if (wasEnabled && !windows) saveConfig({ ...config, enabled: false });

      // @D1 Always attempt to hard-remove the statusLine from settings.json,
      // regardless of config.enabled. This self-heals drift where hud.json says
      // disabled but a Devflow statusLine still lingers in settings.json from a
      // partial prior state (e.g. crash between config-write and settings-write).
      let statusLineRemoved = false;
      try {
        const settingsContent = checkedText ?? '{}';
        const updated = removeHudStatusLine(settingsContent);
        if (updated !== settingsContent) {
          await writeTargetSettings(settingsPath, updated);
          statusLineRemoved = true;
        }
      } catch {
        if (windows) {
          p.log.error('Could not update settings.json. Check the file and run devflow hud --disable again.');
          process.exitCode = 1;
          return;
        }
      }

      if (windows && wasEnabled) saveConfig({ ...config, enabled: false });
      if (windows && !statusLineRemoved) {
        if (wasEnabled) await syncManifestFeature(getDevFlowDirectory(), 'hud', false);
        p.log.info('No Devflow status line to remove');
        return;
      }
      if (!wasEnabled && !statusLineRemoved) {
        p.log.info('HUD already disabled');
        return;
      }

      await syncManifestFeature(getDevFlowDirectory(), 'hud', false);
      p.log.success('HUD disabled');
    }
  });
}

export const hudCommand = createHudCommand();
