import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { type InstallManifestRead } from '../../core/manifest.js';
import { isDevFlowInstalled } from '../../targets/claude-code/install-targets.js';

/** Increase this when a full init must remove more retired hooks. */
export const INSTALL_FORMAT = 1;

export const RETIRED_COMMAND_LINES = {
  partialInit: 'This install is from devflow 3, or its update did not finish. Finish open devflow commands, then run devflow init one time with no --plugin or --hud-only. Nothing was changed.',
  partialUninstall: 'This install is from devflow 3, or its update did not finish. Run devflow init one time, then run this command again. Nothing was changed.',
  unreadableManifest: (path: string) => `devflow can not read ${path}. Nothing was changed. Restore this file from a backup and run devflow init again. Or run devflow init --reset to start again without your old choices.`,
} as const;

type PartialOption = '--plugin' | '--hud-only';

/** Return the refusal before a partial command can write, including a manifest heal. */
export async function partialInstallRefusal(
  command: 'init' | 'uninstall',
  options: readonly PartialOption[],
  paths: { readonly claudeDir: string; readonly devflowDir: string },
  manifest: InstallManifestRead,
): Promise<string | null> {
  if (options.length === 0) return null;
  if (manifest.ok) {
    if (manifest.value !== null) {
      if ((manifest.value.installFormat ?? 0) >= INSTALL_FORMAT && manifest.value.version !== '') return null;
    } else if (!existsSync(join(paths.devflowDir, 'scripts', 'hud.sh')) && !await isDevFlowInstalled(paths.claudeDir)) {
      return null;
    }
  }
  return command === 'init' ? RETIRED_COMMAND_LINES.partialInit : RETIRED_COMMAND_LINES.partialUninstall;
}
