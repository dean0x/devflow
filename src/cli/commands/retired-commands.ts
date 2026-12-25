import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { readInstallManifest, type InstallManifestRead } from '../../core/manifest.js';
import { resolveInstallationPaths } from '../../targets/claude-code/claude-paths.js';
import { isDevFlowInstalled } from '../../targets/claude-code/install-targets.js';

/** Increase this when a full init must remove more retired hooks. */
export const INSTALL_FORMAT = 1;

export const RETIRED_COMMAND_LINES = {
  memory: 'devflow memory was removed in 4.0.0. Your files stay in .devflow/memory/. To learn from sessions, run: devflow archive --enable. Then check this project: devflow archive --status',
  ambient: 'devflow ambient was removed in 4.0.0. Start a workflow with its command, for example /devflow:plan',
  version3: 'The version 3 parts still run until you run: devflow init',
  initFlag: (flag: string) => `${flag} was removed in 4.0.0 and has no effect. init goes on.`,
  agent: (name: string) => `The agent ${name} was removed in 4.0.0. Nothing was changed.`,
  partialInit: 'This install is from devflow 3, or its update did not finish. Finish open devflow commands, then run devflow init one time with no --plugin or --hud-only. Nothing was changed.',
  partialUninstall: 'This install is from devflow 3, or its update did not finish. Run devflow init one time, then run this command again. Nothing was changed.',
  partialUninstallLocal: 'The old install is in this project. To remove it, run: devflow uninstall --scope local. To change only the machine install, add --scope user.',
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
  if (options.length === 0 || !await needsFullInit(paths, manifest)) return null;
  return command === 'init' ? RETIRED_COMMAND_LINES.partialInit : RETIRED_COMMAND_LINES.partialUninstall;
}

async function needsFullInit(
  paths: { readonly claudeDir: string; readonly devflowDir: string },
  manifest: InstallManifestRead,
): Promise<boolean> {
  if (!manifest.ok) return true;
  if (manifest.value !== null) {
    return (manifest.value.installFormat ?? 0) < INSTALL_FORMAT || manifest.value.version === '';
  }
  return existsSync(join(paths.devflowDir, 'scripts', 'hud.sh')) || await isDevFlowInstalled(paths.claudeDir);
}

export function createRetiredCommand(name: 'memory' | 'ambient'): Command {
  return new Command(name)
    .allowUnknownOption()
    .allowExcessArguments()
    .helpOption(false)
    .action(async () => {
      console.error(RETIRED_COMMAND_LINES[name]);
      const paths = resolveInstallationPaths();
      if (paths.ok && await needsFullInit(paths.value, await readInstallManifest(paths.value.devflowDir))) {
        console.error(RETIRED_COMMAND_LINES.version3);
      }
      process.exitCode = 1;
    });
}
