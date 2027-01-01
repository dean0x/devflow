import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { readInstallManifest, type InstallManifestRead } from '../../core/manifest.js';
import { resolveInstallationPaths } from '../../targets/claude-code/claude-paths.js';
import { isDevFlowInstalled } from '../../targets/claude-code/install-targets.js';

/** Increase this when a full init must remove more retired hooks. */
export const INSTALL_FORMAT = 2;

export const RETIRED_COMMAND_LINES = {
  memory: 'devflow memory was removed in 4.0.0. Your files stay in .devflow/memory/. To learn from sessions, run: devflow archive --enable. Then check this project: devflow archive --status',
  curation: 'devflow curation was removed in 4.0.0. Your entries stay in .devflow/curation/ or .devflow/learning/. The archive can read them if git does not track the folder. To turn it on, run: devflow archive --enable. Then check this project: devflow archive --status',
  ambient: 'devflow ambient was removed in 4.0.0. Start a workflow with its command, for example /devflow:plan',
  memoryStopped: 'Working memory was removed in 4.0.0. Your files stay in .devflow/memory/ of each project.',
  ambientStopped: 'Ambient mode was removed in 4.0.0. Start a workflow with its command, for example /devflow:plan',
  curationStopped: 'Curation was removed in 4.0.0. Your entries stay in .devflow/curation/ or .devflow/learning/ of each project.',
  version3: 'The version 3 parts still run until you run: devflow init',
  version3HudOnly: 'The version 3 parts still run until you run: devflow init --hud-only',
  initFlag: (flag: string) => `${flag} was removed in 4.0.0 and has no effect. init goes on.`,
  archiveForSessions: 'For sessions, use --archive.',
  initScope: '--scope was removed in 4.0.0. init goes on.',
  updateFacts: 'Finish or restart open Claude Code sessions. An open session holds the old command texts.\n' +
    'To go back to version 3, see https://github.com/dean0x/devflow/blob/main/docs/cli-reference.md#how-to-go-back-to-version-3',
  agent: (name: string) => `The agent ${name} was removed in 4.0.0. Nothing was changed.`,
  partialInit: 'This install is from devflow 3, or its update did not finish. Finish open devflow commands, then run devflow init one time with no --plugin or --hud-only. Nothing was changed.',
  partialUninstall: 'This install is from devflow 3, or its update did not finish. Run devflow init one time, then run this command again. Nothing was changed.',
  partialHudOnly: 'This install is from devflow 3, or its update did not finish. Run devflow init --hud-only one time, then run this command again. Nothing was changed.',
  partialUninstallLocal: 'The old install is in this project. To remove it, run: devflow uninstall --scope local. To change only the machine install, add --scope user.',
  unreadableManifest: (path: string) => `devflow can not read ${path}. Nothing was changed. Restore this file from a backup and run devflow init again. Or run devflow init --reset to start again without your old choices.`,
} as const;

type PartialOption = '--plugin' | '--hud-only';

interface InstallUpdateState {
  readonly needsUpdate: boolean;
  readonly hudOnly: boolean;
}

/** Return the refusal before a partial command can write. */
export function partialInstallRefusal(
  command: 'init' | 'uninstall',
  options: readonly PartialOption[],
  state: InstallUpdateState,
): string | null {
  if (options.length === 0 || !state.needsUpdate) return null;
  if (state.hudOnly) return options.includes('--plugin') ? RETIRED_COMMAND_LINES.partialHudOnly : null;
  return command === 'init' ? RETIRED_COMMAND_LINES.partialInit : RETIRED_COMMAND_LINES.partialUninstall;
}

export async function inspectInstallUpdate(
  paths: { readonly claudeDir: string; readonly devflowDir: string },
  manifest: InstallManifestRead,
): Promise<InstallUpdateState> {
  if (!manifest.ok) return { needsUpdate: true, hudOnly: false };
  if (manifest.value !== null) {
    return {
      needsUpdate: (manifest.value.installFormat ?? 0) < INSTALL_FORMAT || manifest.value.version === '',
      // Recovery can supply an empty plugin list that the file did not record.
      hudOnly: !manifest.recovered && manifest.value.plugins.length === 0 && !await isDevFlowInstalled(paths.claudeDir),
    };
  }
  const hasHud = existsSync(join(paths.devflowDir, 'scripts', 'hud.sh'));
  const hasPrompts = await isDevFlowInstalled(paths.claudeDir);
  return { needsUpdate: hasHud || hasPrompts, hudOnly: hasHud && !hasPrompts };
}

export function createRetiredCommand(name: 'memory' | 'ambient' | 'curation'): Command {
  return new Command(name)
    .allowUnknownOption()
    .allowExcessArguments()
    .helpOption(false)
    .action(async () => {
      console.error(RETIRED_COMMAND_LINES[name]);
      const paths = resolveInstallationPaths();
      if (paths.ok) {
        const state = await inspectInstallUpdate(paths.value, await readInstallManifest(paths.value.devflowDir));
        if (state.needsUpdate) {
          console.error(state.hudOnly ? RETIRED_COMMAND_LINES.version3HudOnly : RETIRED_COMMAND_LINES.version3);
        }
      }
      process.exitCode = 1;
    });
}
