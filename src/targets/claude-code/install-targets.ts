import { promises as fs } from 'fs';
import { join } from 'path';
import { writeSettingsFileAtomic } from '../../core/fs-atomic.js';
import { SKILL_NAMESPACE } from '../../core/plugins.js';
import { getClaudeDirectory } from './claude-paths.js';

export interface InstallTarget {
  readonly claudeDir: string;
  readonly settingsPath: string;
  readonly agentsDir: string;
}

/** Derive paths from a known Claude folder or resolve the user folder at the call site. */
export function getInstallTarget(claudeDir = getClaudeDirectory()): InstallTarget {
  return {
    claudeDir,
    settingsPath: join(claudeDir, 'settings.json'),
    agentsDir: join(claudeDir, 'agents', 'devflow'),
  };
}

/** Detect an installed command, agent, or skill namespace. */
export async function isDevFlowInstalled(claudeDir: string): Promise<boolean> {
  const { agentsDir } = getInstallTarget(claudeDir);
  for (const dir of [join(claudeDir, 'commands', 'devflow'), agentsDir]) {
    try {
      await fs.access(dir);
      return true;
    } catch { /* not present */ }
  }
  try {
    return (await fs.readdir(join(claudeDir, 'skills'))).some(entry => entry.startsWith(SKILL_NAMESPACE));
  } catch {
    return false;
  }
}

export function writeTargetSettings(settingsPath: string, content: string): Promise<void>;
export function writeTargetSettings(settingsPath: string, content: string, canCommit: () => boolean): Promise<boolean>;
export function writeTargetSettings(
  settingsPath: string, content: string, canCommit?: () => boolean,
): Promise<boolean | void> {
  return canCommit === undefined
    ? writeSettingsFileAtomic(settingsPath, content)
    : writeSettingsFileAtomic(settingsPath, content, canCommit);
}
