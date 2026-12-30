/**
 * Direct Claude Code path sites outside the install target adapter.
 * target: Uses the Claude Code install destination selected by the caller.
 * user only: Uses user settings or machine state regardless of the install destination.
 * read only: Reports configuration or checks for an install without a write.
 * goes: Belongs to an ambient, memory or curation action or its cleanup code.
 * resolver: Selects, validates, or compares roots, or locates a source template.
 * core: Uses a Claude folder supplied by the caller, without an import from the target layer.
 */
export type SettingsCallerKind = 'resolver call' | 'settings path' | 'agents path' | 'claude folder' | 'config directory read';

export interface SettingsCaller {
  readonly file: string;
  readonly scope: string;
  readonly kind: SettingsCallerKind;
  readonly count: number;
  readonly class: 'target' | 'user only' | 'read only' | 'goes' | 'resolver' | 'core';
  readonly reason: string;
}

type Review = readonly [
  scope: string, kind: SettingsCallerKind, count: number, classification: SettingsCaller['class'], reason: string,
];

function reviewed(file: string, rows: readonly Review[]): SettingsCaller[] {
  return rows.map(([scope, kind, count, classification, reason]) => ({ file, scope, kind, count, class: classification, reason }));
}

// Indirect settings callers (not matched by the path guard):
// src/cli/commands/flags.ts: Session flags are target; machine flags are user only.
// Both use one settings write in persistFlagConfig.
// src/cli/commands/init.ts: discoverRepoRoots is user only and reads user Claude history.
export const SETTINGS_CALLERS: readonly SettingsCaller[] = [
  ...reviewed('src/cli/commands/ambient.ts', [
    ['<module>', 'resolver call', 1, 'goes', 'Locates the legacy ambient commands rule.'],
    ['createAmbientCommand.action', 'resolver call', 1, 'goes', 'Locates the folder that holds ambient hooks.'],
    ['createAmbientCommand.action', 'settings path', 1, 'goes', 'Locates the file that holds ambient hooks.'],
  ]),
  ...reviewed('src/cli/commands/curation.ts', [
    ['convergeInstalledVariants', 'resolver call', 1, 'goes', 'Locates the prompt copies for the curation switch.'],
    ['handleToggle', 'resolver call', 1, 'goes', 'Opens the backup session for the curation switch.'],
  ]),
  ...reviewed('src/cli/commands/debug.ts', [
    ['debugCommand.action', 'resolver call', 1, 'user only', 'Selects the user folder for hook trace settings.'],
    ['debugCommand.action', 'settings path', 1, 'user only', 'Reads or changes the hook trace value in user settings.'],
  ]),
  ...reviewed('src/cli/commands/init.ts', [
    ['initCommand.action', 'agents path', 2, 'target', 'Checks for a retired tracker agent and reapplies the Setup model.'],
    ['initCommand.action', 'resolver call', 1, 'resolver', 'Checks HOME and selects the user and machine roots for init.'],
    ['initCommand.action', 'settings path', 1, 'user only', 'Applies the deny list to user settings.'],
    ['reapplyAgentMappingForInit', 'agents path', 1, 'target', 'Reapplies saved model assignments to the installed agents.'],
  ]),
  ...reviewed('src/cli/commands/memory.ts', [
    ['memoryCommand.action', 'resolver call', 2, 'goes', 'Locates project history and the folder that holds memory hooks.'],
    ['memoryCommand.action', 'settings path', 1, 'goes', 'Locates the file that holds memory hooks.'],
  ]),
  ...reviewed('src/cli/commands/proxy.ts', [
    ['runDisableLocked', 'resolver call', 1, 'user only', 'Selects the user folder for proxy removal.'],
    ['runDisableLocked', 'settings path', 1, 'user only', 'Removes proxy hooks and values from user settings.'],
    ['runEnable', 'resolver call', 1, 'user only', 'Checks the user Code Mode state before it takes the lock.'],
    ['runEnableLocked', 'resolver call', 1, 'user only', 'Selects the user folder for the locked Code Mode check and proxy update.'],
    ['runEnableLocked', 'settings path', 1, 'user only', 'Checks and sets proxy values in user settings.'],
    ['runProvider', 'resolver call', 1, 'user only', 'Checks the user Code Mode state before a provider change.'],
    ['runStatus', 'resolver call', 1, 'user only', 'Selects the user folder for the proxy status check.'],
    ['runStatus', 'settings path', 1, 'user only', 'Reports the proxy values in user settings.'],
  ]),
  ...reviewed('src/cli/commands/security.ts', [
    ['securityCommand.action', 'resolver call', 1, 'user only', 'Selects the user folder for the deny list.'],
    ['securityCommand.action', 'settings path', 1, 'user only', 'Reads or changes the deny list in user settings.'],
  ]),
  ...reviewed('src/cli/commands/uninstall.ts', [
    ['enumerateDryRunExtras', 'agents path', 1, 'read only', 'Lists agent files that the selected scope can remove.'],
    ['isDevFlowInstalled', 'agents path', 1, 'read only', 'Checks if the selected folder has an install.'],
    ['legacyLocalInstallPaths', 'claude folder', 1, 'resolver', 'Locates the project folder for legacy uninstall.'],
    ['legacyLocalInstallPaths', 'resolver call', 1, 'resolver', 'Rejects a legacy root that aliases the user or machine root.'],
    ['refreshRetainedCommandsAndAgents', 'agents path', 1, 'target', 'Refreshes the agents kept by the selected scope.'],
    ['removeAllDevFlow', 'agents path', 1, 'target', 'Removes the Devflow agent namespace from the selected scope.'],
    ['removeConfirmedUserDenyList', 'resolver call', 1, 'user only', 'Finds the machine lock root for a confirmed user settings edit.'],
    ['removeSelectedPlugins', 'agents path', 1, 'target', 'Removes agent files from the selected scope for the chosen plugins.'],
    ['runCleanupPhase', 'resolver call', 1, 'user only', 'Finds the user folder after the user-scope gate.'],
    ['runCleanupPhase', 'settings path', 1, 'user only', 'Reads the user deny list before the removal prompt.'],
    ['runFullPhaseForScope', 'agents path', 1, 'target', 'Selects the agents whose overrides a full uninstall can restore.'],
    ['runSelectivePhaseForScope', 'agents path', 1, 'target', 'Selects the agents whose overrides a selective uninstall can restore.'],
    ['runSelectivePhaseForScope', 'settings path', 1, 'goes', 'Removes ambient hooks from the selected scope.'],
    ['sweepDevflowNamespaces', 'agents path', 1, 'target', 'Removes orphan agent files from the selected scope.'],
  ]),
  ...reviewed('src/core/claude-md-audit.ts', [
    ['claudeMdAuditRoots', 'claude folder', 1, 'read only', 'Finds the project CLAUDE.md file under .claude for the audit.'],
  ]),
  ...reviewed('src/core/code-mode.ts', [
    ['readCodeModeSignals', 'settings path', 1, 'user only', 'Checks user environment values for Code Mode and the proxy.'],
  ]),
  ...reviewed('src/core/provider-refresh.ts', [
    ['applyAgentEffects', 'agents path', 1, 'core', 'Updates installed models without a dependency on the CLI adapter.'],
    ['guardRuleRemoval', 'agents path', 1, 'core', 'Checks which installed agents still use a routing rule.'],
    ['refreshLocked.derive', 'agents path', 1, 'core', 'Reads the installed fallback sources to derive routing rules.'],
    ['resetRemovedRoute', 'agents path', 1, 'core', 'Resets installed agents that name a removed route before the relay update.'],
  ]),
  ...reviewed('src/core/uninstall-copy.ts', [
    ['<module>', 'settings path', 1, 'core', 'Names the saved copy of the settings file in the Devflow folder.'],
  ]),
  ...reviewed('src/hud/components/config-counts.ts', [
    ['gatherConfigCounts', 'claude folder', 1, 'read only', 'Finds the project rules to count.'],
    ['gatherConfigCounts', 'settings path', 2, 'read only', 'Counts hooks and MCP servers from user and project settings.'],
    ['userClaudeDir', 'claude folder', 1, 'read only', 'Finds the default user folder for configuration counts.'],
    ['userClaudeDir', 'config directory read', 1, 'read only', 'Keeps the copied HUD within its allowed import tree.'],
  ]),
  ...reviewed('src/targets/claude-code/claude-paths.ts', [
    ['getClaudeDirectory', 'claude folder', 1, 'resolver', 'Supplies the default user folder under HOME.'],
    ['getClaudeDirectory', 'config directory read', 1, 'resolver', 'Accepts an absolute override for the user folder.'],
    ['getInstallationPaths', 'resolver call', 1, 'resolver', 'Combines the user and machine roots.'],
    ['resolveInstallationPaths', 'resolver call', 1, 'resolver', 'Returns the roots after it validates HOME.'],
  ]),
  ...reviewed('src/targets/claude-code/curation-install.ts', [
    ['applyVariantToggle', 'agents path', 1, 'target', 'Applies the model map after an agent variant swap.'],
    ['convergePromptVariants', 'agents path', 1, 'target', 'Checks command and agent folders in the selected install before a variant update.'],
    ['installedFile', 'agents path', 1, 'target', 'Finds an installed command or agent file in the selected install.'],
  ]),
  ...reviewed('src/targets/claude-code/installer.ts', [
    ['installCommandsAndAgents', 'agents path', 1, 'target', 'Copies agents to the selected install folder.'],
    ['installViaFileCopy', 'agents path', 1, 'target', 'Checks the agent namespace before a full install.'],
  ]),
  ...reviewed('src/targets/claude-code/post-install.ts', [
    ['installSettings', 'settings path', 1, 'resolver', 'Finds the package template, not the destination settings.'],
  ]),
  ...reviewed('src/targets/claude-code/tracker-install.ts', [
    ['agentTarget', 'agents path', 1, 'target', 'Selects the installed Setup agent file.'],
  ]),
  ...reviewed('src/targets/claude-code/tracker-servers.ts', [
    ['restampTrackerAgents', 'agents path', 3, 'target', 'Checks the namespace and updates tracker tool stamps.'],
  ]),
];
