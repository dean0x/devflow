import { join } from 'path';
import { writeSettingsFileAtomic } from '../../core/fs-atomic.js';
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

export function writeTargetSettings(settingsPath: string, content: string): Promise<void>;
export function writeTargetSettings(settingsPath: string, content: string, canCommit: () => boolean): Promise<boolean>;
export function writeTargetSettings(
  settingsPath: string, content: string, canCommit?: () => boolean,
): Promise<boolean | void> {
  return canCommit === undefined
    ? writeSettingsFileAtomic(settingsPath, content)
    : writeSettingsFileAtomic(settingsPath, content, canCommit);
}
